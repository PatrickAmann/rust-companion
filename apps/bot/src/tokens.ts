// Geräte-Token der API (RCP-0051): anlegen, auflisten, widerrufen, prüfen. Gespeichert wird nur der SHA-256 des
// Tokens; das Token selbst steht nur einmal in der Ausgabe von `token add`, nie im Log und nie in der Datenbank.
// RCP-0052: Geräte per Steam angemeldeter Nutzer stehen in derselben Tabelle mit `user_id`; `token add|list|revoke`
// betrifft nur Token von der Kommandozeile (ohne Nutzer), Geräte der Nutzer verwaltet `users.ts`.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { openDb, type Db } from '@rust-companion/core/db/index.js';
import { apiTokens, apiUsers } from '@rust-companion/core/db/schema.js';

/** Name eines Geräte-Tokens: steht im Log, deshalb nur einfache Zeichen */
export const TOKEN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const TOKEN_PREFIX = 'rc_';
/** „zuletzt benutzt“ höchstens so oft schreiben */
const TOUCH_MS = 60_000;

export interface TokenInfo {
  name: string;
  createdAt: number;
  lastUsed: number | null;
  revokedAt: number | null;
}

export interface TokenStore {
  /** Legt ein Token der Kommandozeile an; liefert es genau hier im Klartext */
  add(name: string): { ok: true; token: string } | { ok: false; text: string };
  /** Token der Kommandozeile (ohne Nutzer) */
  list(): TokenInfo[];
  /** Widerruft das nicht widerrufene Token der Kommandozeile dieses Namens */
  revoke(name: string): boolean;
  /** Legt ein Geräte-Token für einen Nutzer an (RCP-0052); liefert es genau hier im Klartext */
  issue(userId: number, name: string): { id: number; token: string };
  /**
   * Prüft ein vorgelegtes Token gegen alle nicht widerrufenen, immer mit derselben Arbeit (Hash, Vergleich in
   * konstanter Zeit mit jedem gespeicherten Hash, kein frühes Ende). Liefert den Namen oder `undefined`.
   * `userId` ist der Nutzer des Geräts (RCP-0052), `null` bei Token der Kommandozeile; Geräte gesperrter Nutzer gelten nie.
   */
  verify(presented: string): { id: number; name: string; userId: number | null } | undefined;
  /** Schreibt vorgemerkte „zuletzt benutzt“ sofort (sonst kurz nach der Anfrage, außerhalb des Anfragepfads) */
  flushUsage(): void;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();

/** Neues Geräte-Token: `rc_` plus 32 Zufallsbytes (base64url) und sein gespeicherter Hash (hex) */
export function newToken(): { token: string; hash: string } {
  const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
  return { token, hash: sha256(token).toString('hex') };
}

export function createTokenStore(db: Db, now: () => number = Date.now): TokenStore {
  const lastTouch = new Map<number, number>();
  /** vorgemerkte „zuletzt benutzt“ je Token-ID */
  const pending = new Map<number, number>();
  /** Nutzer je vorgemerktem Token (RCP-0052: „zuletzt gesehen“ des Nutzers geht mit) */
  const pendingUser = new Map<number, number>();
  let scheduled = false;

  /**
   * Schreibt `last_used` außerhalb des Anfragepfads und ohne auf eine Schreibsperre zu warten (`busy_timeout` 0 nur
   * für diese Anweisung): hält gerade ein anderer Prozess (die Kommandozeile) die Sperre, bleibt der Wert vorgemerkt
   * und geht beim nächsten Mal mit. Fehler blockieren nie eine Antwort und führen nie zu 500.
   */
  function flushUsage(): void {
    scheduled = false;
    if (pending.size === 0) return;
    const client = db.$client;
    let before: unknown;
    try {
      before = client.pragma('busy_timeout', { simple: true });
      client.pragma('busy_timeout = 0');
      for (const [id, t] of [...pending]) {
        db.update(apiTokens).set({ lastUsed: t }).where(eq(apiTokens.id, id)).run();
        const userId = pendingUser.get(id);
        if (userId !== undefined) db.update(apiUsers).set({ lastSeen: t }).where(eq(apiUsers.id, userId)).run();
        pending.delete(id);
        pendingUser.delete(id);
        lastTouch.set(id, t);
      }
    } catch {
      // gesperrt oder geschlossen: beim nächsten Mal
    } finally {
      try {
        if (typeof before === 'number') client.pragma(`busy_timeout = ${before}`);
      } catch {
        // Datenbank geschlossen
      }
    }
  }
  /** nicht widerrufene Token; die Geräte gesperrter Nutzer zählen nicht (sie sind beim Sperren ohnehin widerrufen) */
  const active = () =>
    db
      .select({ id: apiTokens.id, name: apiTokens.name, hash: apiTokens.hash, userId: apiTokens.userId })
      .from(apiTokens)
      .leftJoin(apiUsers, eq(apiUsers.id, apiTokens.userId))
      .where(and(isNull(apiTokens.revokedAt), isNull(apiUsers.blockedAt)))
      .orderBy(asc(apiTokens.id))
      .all();
  const cliOnly = isNull(apiTokens.userId);

  return {
    add(name) {
      if (!TOKEN_NAME_RE.test(name)) {
        return { ok: false, text: 'Name: 1 bis 32 Zeichen aus Buchstaben, Ziffern, „.“, „_“ und „-“' };
      }
      if (active().some((t) => t.userId === null && t.name === name)) {
        return { ok: false, text: `Ein Token mit dem Namen „${name}“ gibt es schon (vorher widerrufen)` };
      }
      const { token, hash } = newToken();
      db.insert(apiTokens).values({ name, hash, createdAt: now() }).run();
      return { ok: true, token };
    },

    issue(userId, name) {
      const { token, hash } = newToken();
      const row = db
        .insert(apiTokens)
        .values({ name, hash, createdAt: now(), userId })
        .returning({ id: apiTokens.id })
        .get();
      return { id: row.id, token };
    },

    list() {
      return db
        .select({
          name: apiTokens.name,
          createdAt: apiTokens.createdAt,
          lastUsed: apiTokens.lastUsed,
          revokedAt: apiTokens.revokedAt,
        })
        .from(apiTokens)
        .where(cliOnly)
        .orderBy(asc(apiTokens.id))
        .all();
    },

    revoke(name) {
      const done = db
        .update(apiTokens)
        .set({ revokedAt: now() })
        .where(and(eq(apiTokens.name, name), isNull(apiTokens.revokedAt), cliOnly))
        .run();
      return done.changes > 0;
    },

    verify(presented) {
      // jede Anfrage liest die Tabelle neu: ein Widerruf von der Kommandozeile gilt ab der nächsten Anfrage
      const digest = sha256(presented);
      let found: { id: number; name: string; userId: number | null } | undefined;
      for (const row of active()) {
        const stored = Buffer.from(row.hash, 'hex');
        const same = stored.length === digest.length && timingSafeEqual(stored, digest);
        if (same && !found) found = { id: row.id, name: row.name, userId: row.userId };
      }
      if (found) {
        const t = now();
        const last = lastTouch.get(found.id);
        if (last === undefined || t - last >= TOUCH_MS || t < last) {
          pending.set(found.id, t);
          if (found.userId !== null) pendingUser.set(found.id, found.userId);
          if (!scheduled) {
            scheduled = true;
            setTimeout(flushUsage, 0).unref();
          }
        }
      }
      return found;
    },

    flushUsage,
  };
}

const USAGE = [
  'Aufruf:',
  '  node dist/main.js token add <Name>     legt ein Geräte-Token an und zeigt es einmal',
  '  node dist/main.js token list           listet die Token (ohne Token selbst)',
  '  node dist/main.js token revoke <Name>  widerruft ein Token',
  'Datenordner: RC_DATA_DIR',
].join('\n');

const iso = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'));

/**
 * Kommandozeile `token add|list|revoke` gegen eine offene Datenbank. `out` bekommt bei `add` nur das Token (eine
 * Zeile, für Skripte) und bei `list` die Tabelle, `err` alle Hinweise. Liefert den Exit-Code: 0 ok, 1 Fehler, 2 Aufruf falsch.
 */
export function runTokenCli(
  args: string[],
  store: TokenStore,
  out: (line: string) => void,
  err: (line: string) => void,
): number {
  const [command, name, ...rest] = args;
  if (command === 'add' && name !== undefined && rest.length === 0) {
    const r = store.add(name);
    if (!r.ok) {
      err(r.text);
      return 1;
    }
    err(`Token „${name}“ angelegt. Es wird nur jetzt angezeigt; gespeichert ist nur sein Hash:`);
    out(r.token);
    return 0;
  }
  if (command === 'list' && name === undefined) {
    const rows = store.list();
    if (rows.length === 0) {
      err('keine Token');
      return 0;
    }
    out(['Name', 'angelegt', 'zuletzt benutzt', 'Status'].join('\t'));
    for (const r of rows) {
      const status = r.revokedAt === null ? 'aktiv' : `widerrufen ${iso(r.revokedAt)}`;
      out([r.name, iso(r.createdAt), iso(r.lastUsed), status].join('\t'));
    }
    return 0;
  }
  if (command === 'revoke' && name !== undefined && rest.length === 0) {
    if (!store.revoke(name)) {
      err(`Kein aktives Token „${name}“`);
      return 1;
    }
    err(`Token „${name}“ widerrufen`);
    return 0;
  }
  err(USAGE);
  return 2;
}

/**
 * `node dist/main.js token …`: öffnet die Datenbank im Datenordner `RC_DATA_DIR` (ohne Piscord, ohne den Dienst zu
 * starten; läuft der Dienst, gilt die Änderung ab seiner nächsten Anfrage). Liefert den Exit-Code.
 */
export function tokenCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
  out: (line: string) => void,
  err: (line: string) => void,
  /** Benutzer-ID des Aufrufers (Tests); Standard `process.getuid()` */
  uid: number | undefined = process.getuid?.(),
): number {
  return withDataDb(env, err, uid, (db) => runTokenCli(args, createTokenStore(db), out, err));
}

/**
 * Öffnet die Datenbank im Datenordner `RC_DATA_DIR` für eine Kommandozeile (`token …`, `user …`) mit denselben
 * Prüfungen (Besitzer, als root nichts anlegen) und ruft `run`. Liefert den Exit-Code.
 */
export function withDataDb(
  env: NodeJS.ProcessEnv,
  err: (line: string) => void,
  uid: number | undefined,
  run: (db: Db) => number,
): number {
  const dataDir = env.RC_DATA_DIR?.trim();
  if (!dataDir) {
    err('Konfigurationsfehler: RC_DATA_DIR fehlt (Datenordner mit rust-companion.sqlite)');
    return 2;
  }
  const asOwner = 'bitte als Besitzer des Datenordners ausführen (z. B. sudo -u rust-companion …)';
  let owner: number | undefined;
  try {
    owner = statSync(dataDir).uid;
  } catch (e) {
    if ((e as { code?: unknown }).code !== 'ENOENT') {
      err(`Konfigurationsfehler: RC_DATA_DIR "${dataDir}" ist nicht lesbar (${codeOf(e)})`);
      return 2;
    }
  }
  // als root keinen Datenordner und keine Datenbank anlegen: der Dienst-Benutzer könnte sie nicht öffnen
  if (owner === undefined && uid === 0) {
    err(
      `Konfigurationsfehler: RC_DATA_DIR "${dataDir}" fehlt; als root wird er nicht angelegt. Dienst einmal starten oder ${asOwner}`,
    );
    return 2;
  }
  // als anderer Benutzer (etwa root) angelegte Dateien der Datenbank könnte der Dienst nicht mehr öffnen
  if (owner !== undefined && uid !== undefined && owner !== uid) {
    err(`Konfigurationsfehler: RC_DATA_DIR "${dataDir}" gehört einem anderen Benutzer; ${asOwner}`);
    return 2;
  }
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
  } catch (e) {
    err(`Konfigurationsfehler: RC_DATA_DIR "${dataDir}" ist nicht nutzbar (${codeOf(e)})`);
    return 2;
  }
  let db: Db;
  try {
    db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
  } catch (e) {
    err(`Datenbank nicht nutzbar (${codeOf(e)}); später erneut versuchen`);
    return 1;
  }
  try {
    return run(db);
  } catch (e) {
    err(`Datenbank nicht nutzbar (${codeOf(e)}); später erneut versuchen`);
    return 1;
  } finally {
    db.$client.close();
  }
}

/** Kurze Fehlerart ohne Meldungstext (Pfade, Inhalte) */
function codeOf(e: unknown): string {
  const code = (e as { code?: unknown }).code;
  return typeof code === 'string' ? code : e instanceof Error ? e.name : 'Fehler';
}
