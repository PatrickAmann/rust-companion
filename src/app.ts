import { eq } from 'drizzle-orm';
import type { ChatMessage, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import { accounts } from './db/schema.js';
import { createLog } from './log.js';
import { RustPlusError, type RustPlusAuth, type RustPlusPush } from './rustplus/ports.js';

export interface AppOptions {
  chat: ChatPort;
  db: Db;
  auth: RustPlusAuth;
  push: RustPlusPush;
  version: string;
  now?: () => number;
  /** bekommt fertige Zeilen `<ISO-Zeitstempel> <bereich>: <text>` */
  log?: (line: string) => void;
}

export interface App {
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Prüft die Abläufe der Kopplungen (Erinnerung, Ablauf); `main.ts` ruft sie alle 10 min auf */
  tick(): Promise<void>;
}

type Account = typeof accounts.$inferSelect;

const STATUS_COMMAND = /^!rust status(?!\S)/i;
const LINK_COMMAND = /^!rust link(?!\S)/i;
const UNLINK_COMMAND = /^!rust unlink(?!\S)/i;
const ACCOUNTS_COMMAND = /^!rust accounts(?!\S)/i;
const BARE_CODE = /^[A-Za-z0-9_-]{20,}$/;
const REMINDER_MS = 3 * 24 * 3_600_000;

export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

function formatDate(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}`;
}

export function createApp(opts: AppOptions): App {
  const { chat, db, auth, push, version } = opts;
  const now = opts.now ?? Date.now;
  const log = createLog(opts.log ?? ((line: string) => process.stdout.write(`${line}\n`)), now);

  let status = 'connecting';
  let startedAt = now();
  const listeners = new Map<string, { stop(): Promise<void> }>();
  // Kopplungsvorgänge nacheinander abarbeiten, damit sich zwei Nachrichten nicht überholen
  let queue: Promise<void> = Promise.resolve();

  const failed = (what: string) => (e: unknown) => log('app', `${what} fehlgeschlagen: ${String(e)}`);

  async function reply(channelId: number, text: string): Promise<void> {
    await chat.send(channelId, text).catch(failed('Antwort'));
  }

  async function sendDm(fingerprint: string, text: string): Promise<void> {
    await chat.send(await chat.openDm(fingerprint), text);
  }

  const linkInstructions = () =>
    [
      'Rust+-Account koppeln:',
      `1. Diese Adresse im Browser öffnen und mit Steam anmelden: ${auth.loginUrl()}`,
      '2. Du landest auf app.playrust.com (eine JSON-Datei). Kopiere die komplette Adresse aus der Adresszeile (sie enthält #code=…).',
      '3. Schicke mir die Adresse (oder nur den Code) hier in dieser DM, möglichst sofort: der Code gilt nur einmal und kurz.',
    ].join('\n');

  async function startListen(account: Account): Promise<void> {
    try {
      const handle = await push.listen(account.push, (p) =>
        log('rustplus', `Push ${p.channel} für ${account.steamId}`),
      );
      listeners.set(account.fingerprint, handle);
      log('rustplus', `Push-Empfang für ${account.steamId} gestartet`);
    } catch (e) {
      log('rustplus', `Push-Empfang für ${account.steamId} fehlgeschlagen: ${String(e)}`);
    }
  }

  async function stopListen(fingerprint: string): Promise<void> {
    const handle = listeners.get(fingerprint);
    listeners.delete(fingerprint);
    await handle?.stop().catch(failed('Push-Empfang beenden'));
  }

  /** Entfernt die Kopplung samt Push-Empfang; Abmeldung bei Facepunch best effort. Liefert, ob sie dort geklappt hat. */
  async function removeAccount(account: Account): Promise<boolean> {
    await stopListen(account.fingerprint);
    let unregistered = true;
    try {
      await push.unregister(account.token, account.push);
    } catch (e) {
      unregistered = false;
      log('rustplus', `Abmeldung von ${account.steamId} fehlgeschlagen: ${String(e)}`);
    }
    db.delete(accounts).where(eq(accounts.fingerprint, account.fingerprint)).run();
    return unregistered;
  }

  async function handleLink(m: ChatMessage): Promise<void> {
    if (m.dm) return reply(m.channelId, linkInstructions());
    try {
      await sendDm(m.author, linkInstructions());
    } catch (e) {
      log('rustplus', `DM an ${m.author} fehlgeschlagen: ${String(e)}`);
      return reply(m.channelId, 'DM nicht möglich, Link konnte nicht gesendet werden');
    }
    await reply(m.channelId, 'Link per DM geschickt');
  }

  async function handleCode(m: ChatMessage): Promise<void> {
    let login;
    try {
      login = await auth.exchange(m.content);
    } catch (e) {
      if (e instanceof RustPlusError && e.code === 'CODE_INVALID') {
        return reply(
          m.channelId,
          'Code ungültig, abgelaufen oder schon benutzt. Hole mit `!rust link` einen neuen Link.',
        );
      }
      log('rustplus', `Login fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      return reply(m.channelId, 'Facepunch ist nicht erreichbar, bitte später erneut versuchen.');
    }
    const owner = db.select().from(accounts).where(eq(accounts.steamId, login.steamId)).get();
    if (owner && owner.fingerprint !== m.author) {
      return reply(
        m.channelId,
        `Dieser Steam-Account ist bereits mit einem anderen Mitglied gekoppelt (${login.steamId}).`,
      );
    }
    let creds;
    try {
      creds = await push.register(login.token);
    } catch (e) {
      log('rustplus', `Push-Registrierung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      return reply(m.channelId, 'Push-Registrierung bei Facepunch nicht erreichbar, bitte später erneut versuchen.');
    }
    const steamName = (await auth.steamName(login.steamId)) ?? login.steamId;
    const previous = db.select().from(accounts).where(eq(accounts.fingerprint, m.author)).get();
    if (previous) await removeAccount(previous);
    const row: Account = {
      fingerprint: m.author,
      steamId: login.steamId,
      steamName,
      token: login.token,
      expiresAt: login.expiresAt,
      push: creds,
      status: 'active',
      reminded: false,
    };
    db.insert(accounts).values(row).run();
    await startListen(row);
    log('rustplus', `${login.steamId} gekoppelt`);
    await reply(
      m.channelId,
      `Gekoppelt: ${steamName} (SteamID ${login.steamId}), gültig bis ${formatDate(login.expiresAt)}`,
    );
  }

  async function handleUnlink(m: ChatMessage): Promise<void> {
    const account = db.select().from(accounts).where(eq(accounts.fingerprint, m.author)).get();
    if (!account) return reply(m.channelId, 'Du bist nicht gekoppelt.');
    const unregistered = await removeAccount(account);
    log('rustplus', `${account.steamId} entfernt`);
    await reply(
      m.channelId,
      unregistered
        ? 'Kopplung entfernt.'
        : 'Kopplung entfernt (die Abmeldung bei Facepunch ist fehlgeschlagen, der Push-Empfang läuft dort bis zum Ablauf).',
    );
  }

  async function handleAccounts(m: ChatMessage): Promise<void> {
    const rows = db.select().from(accounts).all();
    if (rows.length === 0) return reply(m.channelId, 'keine Kopplungen');
    const lines = rows.map((a) => {
      const until = a.status === 'active' ? `gültig bis ${formatDate(a.expiresAt)}` : 'abgelaufen';
      return `${chat.memberName(a.fingerprint) ?? a.fingerprint}: ${a.steamName}, ${until}`;
    });
    await reply(m.channelId, lines.join('\n'));
  }

  function dispatch(m: ChatMessage): (() => Promise<void>) | undefined {
    const text = m.content.trim();
    if (STATUS_COMMAND.test(text)) {
      return () =>
        reply(
          m.channelId,
          `rust-companion ${version}, läuft seit ${formatDuration(now() - startedAt)}, Piscord: ${status}`,
        );
    }
    if (LINK_COMMAND.test(text)) return () => handleLink(m);
    if (UNLINK_COMMAND.test(text)) return () => handleUnlink(m);
    if (ACCOUNTS_COMMAND.test(text)) return () => handleAccounts(m);
    if (m.dm && (/code=/i.test(text) || BARE_CODE.test(text))) return () => handleCode(m);
    return undefined;
  }

  chat.onStatus((s) => {
    status = s;
    log('piscord', s);
  });

  chat.onMessage((m) => {
    const task = dispatch(m);
    if (!task) return;
    queue = queue.then(task).catch(failed('Befehl'));
  });

  return {
    async start() {
      startedAt = now();
      await chat.connect();
      for (const account of db.select().from(accounts).where(eq(accounts.status, 'active')).all()) {
        await startListen(account);
      }
    },
    async stop() {
      await Promise.all([...listeners.keys()].map(stopListen));
      await chat.close();
    },
    async tick() {
      const t = now();
      for (const account of db.select().from(accounts).where(eq(accounts.status, 'active')).all()) {
        if (account.expiresAt <= t) {
          db.update(accounts).set({ status: 'expired' }).where(eq(accounts.fingerprint, account.fingerprint)).run();
          await stopListen(account.fingerprint);
          log('rustplus', `Kopplung ${account.steamId} abgelaufen`);
          await sendDm(
            account.fingerprint,
            `Deine Rust+-Kopplung (${account.steamName}) ist abgelaufen. Mit \`!rust link\` koppelst du neu.`,
          ).catch(failed('Ablauf-DM'));
        } else if (account.expiresAt - t <= REMINDER_MS && !account.reminded) {
          try {
            await sendDm(
              account.fingerprint,
              `Deine Rust+-Kopplung (${account.steamName}) läuft am ${formatDate(account.expiresAt)} ab. Zum Erneuern:\n${linkInstructions()}`,
            );
            db.update(accounts).set({ reminded: true }).where(eq(accounts.fingerprint, account.fingerprint)).run();
          } catch (e) {
            failed('Erinnerung')(e);
          }
        }
      }
    },
  };
}
