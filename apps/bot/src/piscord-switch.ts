// Piscord zur Laufzeit an- und abschalten (RCP-0059). Der Kern bekommt einen `ChatPort`, der an die jeweils laufende
// Verbindung zu Piscord (`PiscordChat`) weiterreicht und ohne sie wie `NullChat` nichts tut; `withoutChat` des Kerns
// fragt `active()`. So bleibt der Kern unverändert bis auf `withoutChat` als Funktion.
//
// Ein Bot-Code aus der App wird mit einer neuen Identität eingelöst (Piscord nimmt einen Code nur von einer ihm
// unbekannten Identität an): neuer Schlüssel in `bot.key.new`, Verbindung mit dem Code; gelingt sie, ersetzt die Datei
// `bot.key` und die laufende Verbindung beginnt neu mit ihr. Der Code ist ein Geheimnis: er steht nur in diesem Aufruf
// und geht nur an das Paket `@piscord/bot` (das ihn genau einmal im Login an Piscord schickt); nie im Log, nie in der
// Datenbank, nie in einer Antwort. Der Schalter steht in `rust_state` `piscordEnabled` (`1`/`0`; fehlt er, gilt aktiv,
// sobald `RC_PISCORD_URL` gesetzt ist: so bleibt eine bestehende Installation, wie sie war).
import { existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import type { ChatChannel, ChatMessage, ChatPort, Interaction, MemberRole } from '@rust-companion/core/chat.js';
import type { Db } from '@rust-companion/core/db/index.js';
import { rustState } from '@rust-companion/core/db/schema.js';
import { NullChat } from './null-chat.js';
import { failureOf, PiscordChat } from './piscord-chat.js';

/** Schlüssel des Schalters in `rust_state` */
export const PISCORD_STATE_KEY = 'piscordEnabled';
/** Form eines Bot-Codes, wie die App ihn schicken darf (Piscord: höchstens 128 Zeichen, base64url) */
export const BOT_CODE_RE = /^[A-Za-z0-9_-]{8,128}$/;
/** So lange wartet ein Aufruf aus der App höchstens auf das Ergebnis der Verbindung */
export const PISCORD_WAIT_MS = 15_000;

/**
 * `unavailable`: keine Piscord-Adresse auf dem Host; `off`: ausgeschaltet; `needs_code`: keine Identität für dieses
 * Piscord und kein Code; `failed`: endgültig gescheitert (siehe `error`)
 */
export type PiscordStatus =
  'unavailable' | 'off' | 'connecting' | 'connected' | 'reconnecting' | 'needs_code' | 'failed';
export type PiscordError = 'code_invalid' | 'bot_removed' | 'banned' | 'rejected' | 'protocol' | 'internal';

export interface PiscordState {
  /** `RC_PISCORD_URL` ist gesetzt */
  available: boolean;
  /** Schalter */
  enabled: boolean;
  /** `bot.key` ist bei mindestens einem Piscord registriert */
  identity: boolean;
  status: PiscordStatus;
  error: PiscordError | null;
  /** verbunden seit (ms seit Epoche) */
  since: number | null;
  /** ein Bot-Code wird gerade eingelöst */
  redeeming: boolean;
}

export type PiscordSetOutcome =
  | { code: 'ok'; result: 'enabled' | 'disabled' | 'redeemed'; state: PiscordState }
  | { code: 'unavailable' }
  | { code: 'busy' }
  | { code: 'code_invalid' }
  | { code: 'refused'; error: PiscordError }
  | { code: 'unreachable' };

export interface PiscordFailure {
  error: PiscordError | 'needs_code';
  /** der Code aus `RC_BOT_CODE` ging beim Start an Piscord (Weg über die env-Datei) */
  envCode: boolean;
}

export interface PiscordControl {
  state(): PiscordState;
  /** Piscord eingeschaltet und nicht endgültig gescheitert: die Module dürfen in Kanäle senden */
  active(): boolean;
  /** Schalter setzen, mit `code` einen Bot-Code einlösen (nur mit `enabled`) */
  set(enabled: boolean, code?: string): Promise<PiscordSetOutcome>;
  /** nach jeder neuen Verbindung (`connected`) */
  onConnected(cb: () => void): void;
  /** die laufende Verbindung ist endgültig gescheitert */
  onFailure(cb: (f: PiscordFailure) => void): void;
}

/** Was der Schalter von einer Verbindung braucht (`PiscordChat`; Tests reichen Ersatz) */
export interface InnerChat extends ChatPort {
  lastFailure?(): { code: string; botRemoved: boolean; message: string } | undefined;
}

const NONE: ReadonlySet<string> = new Set();

/** Fehler des Pakets → Kennung der API */
export function piscordError(f: { code: string; botRemoved: boolean; message: string }): PiscordError | 'needs_code' {
  if (f.botRemoved) return 'bot_removed';
  if (f.code === 'BOT_CODE_INVALID')
    return /Bot-Code n.tig|Unbekannter Server/i.test(f.message) ? 'needs_code' : 'code_invalid';
  if (f.code === 'BANNED') return 'banned';
  if (f.code === 'PROTOCOL_MISMATCH') return 'protocol';
  if (f.code === 'INTERNAL') return 'internal';
  return 'rejected';
}

export function createPiscordSwitch(opts: {
  /** `RC_PISCORD_URL`; ohne sie ist Piscord nicht verfügbar */
  url?: string;
  /** `bot.key` im Datenordner */
  keyFile: string;
  /** `RC_BOT_CODE` (Weg über die env-Datei) */
  envCode?: string;
  db: Db;
  log: (area: string, text: string) => void;
  now?: () => number;
  create?: (o: { url: string; keyFile: string; botCode?: string }) => InnerChat;
  waitMs?: number;
}): { chat: ChatPort; control: PiscordControl } {
  const { url, keyFile, db, log } = opts;
  const now = opts.now ?? Date.now;
  const waitMs = opts.waitMs ?? PISCORD_WAIT_MS;
  const create = opts.create ?? ((o) => new PiscordChat({ ...o, log }));
  const idle = new NullChat();

  let inner: InnerChat | undefined;
  let innerStatus = 'off';
  let failure: PiscordError | 'needs_code' | undefined;
  let since: number | null = null;
  let busy = false;
  let redeeming = false;
  /** wartet auf das erste Ergebnis der laufenden Verbindung */
  let settle: ((r: 'connected' | 'failed' | 'stopped') => void) | undefined;

  const messageListeners: ((m: ChatMessage) => void)[] = [];
  const interactionListeners: ((i: Interaction) => void)[] = [];
  const channelListeners: (() => void)[] = [];
  const statusListeners: ((s: string) => void)[] = [];
  const connectedListeners: (() => void)[] = [];
  const failureListeners: ((f: PiscordFailure) => void)[] = [];

  const stored = (): boolean | undefined => {
    const v = db.select().from(rustState).where(eq(rustState.key, PISCORD_STATE_KEY)).get()?.value;
    return v === undefined ? undefined : v === '1';
  };
  const store = (on: boolean) => {
    const value = on ? '1' : '0';
    db.insert(rustState)
      .values({ key: PISCORD_STATE_KEY, value })
      .onConflictDoUpdate({ target: rustState.key, set: { value } })
      .run();
  };
  const enabled = () => url !== undefined && (stored() ?? true);

  /** Identität vorhanden: `bot.key` lesbar und bei mindestens einem Piscord registriert (der Schlüssel bleibt hier) */
  function identity(): boolean {
    try {
      const file = JSON.parse(readFileSync(keyFile, 'utf8')) as { registered?: unknown };
      return Array.isArray(file.registered) && file.registered.length > 0;
    } catch {
      return false;
    }
  }

  const emitStatus = (s: string) => {
    for (const cb of statusListeners) cb(s);
  };

  function fail(c: InnerChat, e: unknown, envCode: boolean): void {
    if (inner !== c || innerStatus === 'failed') return;
    innerStatus = 'failed';
    since = null;
    const f = c.lastFailure?.() ?? failureOf(e);
    failure = piscordError(f);
    settle?.('failed');
    settle = undefined;
    for (const cb of failureListeners) cb({ error: failure, envCode });
  }

  /** Neue Verbindung mit `bot.key`; liefert das erste Ergebnis (verbunden, gescheitert, ausgeschaltet) */
  function startInner(startup: boolean): Promise<'connected' | 'failed' | 'stopped'> {
    stopInner(false);
    // der Code aus der env-Datei geht nur an ein Piscord, bei dem die Identität noch nicht registriert ist
    const envCode = startup && opts.envCode !== undefined && !identity();
    const c = create({ url: url!, keyFile, ...(opts.envCode !== undefined && { botCode: opts.envCode }) });
    inner = c;
    innerStatus = 'connecting';
    failure = undefined;
    const result = new Promise<'connected' | 'failed' | 'stopped'>((resolve) => (settle = resolve));
    c.onMessage((m) => {
      if (inner === c) for (const cb of messageListeners) cb(m);
    });
    c.onInteraction?.((i) => {
      if (inner === c) for (const cb of interactionListeners) cb(i);
    });
    c.onChannels(() => {
      if (inner === c) for (const cb of channelListeners) cb();
    });
    c.onStatus((s) => {
      if (inner !== c) return;
      if (s === 'failed') {
        emitStatus(s);
        return fail(c, undefined, envCode);
      }
      if (innerStatus === 'failed') return;
      innerStatus = s;
      if (s === 'connected') {
        since = now();
        failure = undefined;
        settle?.('connected');
        settle = undefined;
      } else since = null;
      emitStatus(s);
      if (s === 'connected') for (const cb of connectedListeners) cb();
    });
    c.connect().then(
      () => {
        // `connected` kommt sonst über den Status; ohne ihn (Ersatz in Tests) hier
        if (inner === c && innerStatus !== 'connected' && innerStatus !== 'failed') {
          innerStatus = 'connected';
          since = now();
          settle?.('connected');
          settle = undefined;
          emitStatus('connected');
          for (const cb of connectedListeners) cb();
        }
      },
      (e: unknown) => fail(c, e, envCode),
    );
    return result;
  }

  function stopInner(announce = true): void {
    const c = inner;
    inner = undefined;
    innerStatus = 'off';
    failure = undefined;
    since = null;
    settle?.('stopped');
    settle = undefined;
    if (!c) return;
    void c.close().catch(() => undefined);
    if (announce) emitStatus('off');
  }

  const waitFor = <T>(p: Promise<T>, fallback: T): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    return Promise.race([
      p,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), waitMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
  };

  function state(): PiscordState {
    const on = enabled();
    let status: PiscordStatus;
    if (url === undefined) status = 'unavailable';
    else if (!on) status = 'off';
    else if (!inner) status = 'connecting';
    else if (innerStatus === 'failed') status = failure === 'needs_code' ? 'needs_code' : 'failed';
    else if (innerStatus === 'connected') status = 'connected';
    else if (innerStatus === 'reconnecting') status = 'reconnecting';
    else status = 'connecting';
    return {
      available: url !== undefined,
      enabled: on,
      identity: identity(),
      status,
      error: status === 'failed' && failure !== undefined && failure !== 'needs_code' ? failure : null,
      since: status === 'connected' ? since : null,
      redeeming,
    };
  }

  /** Bot-Code mit neuer Identität einlösen; der Code steht nur hier */
  async function redeem(code: string): Promise<PiscordSetOutcome> {
    const temp = `${keyFile}.new`;
    rmSync(temp, { force: true });
    const c = create({ url: url!, keyFile: temp, botCode: code });
    let result: 'connected' | 'failed' | 'timeout';
    let error: unknown;
    try {
      result = await waitFor(
        c.connect().then(() => 'connected' as const),
        'timeout' as const,
      );
    } catch (e) {
      result = 'failed';
      error = e;
    }
    const f = result === 'failed' ? (c.lastFailure?.() ?? failureOf(error)) : undefined;
    await c.close().catch(() => undefined);
    if (result !== 'connected') {
      rmSync(temp, { force: true });
      if (result === 'timeout') {
        log('piscord', 'Bot-Code: Piscord nicht erreichbar, nichts geändert');
        return { code: 'unreachable' };
      }
      const kind = piscordError(f!);
      log('piscord', `Bot-Code abgelehnt (${f!.code}), nichts geändert`);
      if (kind === 'code_invalid' || kind === 'needs_code') return { code: 'code_invalid' };
      return { code: 'refused', error: kind };
    }
    // Die bisherige Identität bleibt als `bot.key.old` liegen (eine Fassung): ein versehentlich eingelöster Code
    // lässt sich so von Hand zurücknehmen
    if (existsSync(keyFile)) renameSync(keyFile, `${keyFile}.old`);
    renameSync(temp, keyFile);
    store(true);
    log('piscord', 'Bot-Code eingelöst: neue Identität des Bots gespeichert (bot.key, bisherige als bot.key.old)');
    await waitFor(startInner(false), 'stopped');
    return { code: 'ok', result: 'redeemed', state: state() };
  }

  const control: PiscordControl = {
    state,
    active() {
      if (!enabled() || !inner) return false;
      return innerStatus !== 'failed' && innerStatus !== 'off' && innerStatus !== 'closed';
    },
    async set(on, code) {
      if (url === undefined) return { code: 'unavailable' };
      if (busy) return { code: 'busy' };
      busy = true;
      try {
        if (!on) {
          store(false);
          stopInner();
          log('piscord', 'vom Betreiber ausgeschaltet');
          return { code: 'ok', result: 'disabled', state: state() };
        }
        if (code !== undefined) {
          redeeming = true;
          return await redeem(code);
        }
        const was = stored() ?? true;
        store(true);
        if (!was) log('piscord', 'vom Betreiber eingeschaltet');
        if (!inner || innerStatus === 'failed') await waitFor(startInner(false), 'stopped');
        return { code: 'ok', result: 'enabled', state: state() };
      } finally {
        busy = false;
        redeeming = false;
      }
    },
    onConnected: (cb) => void connectedListeners.push(cb),
    onFailure: (cb) => void failureListeners.push(cb),
  };

  const cur = (): ChatPort => inner ?? idle;
  const chat: ChatPort = {
    /** Start des Dienstes: wartet auf die erste Verbindung (wie bisher), ausgeschaltet sofort */
    async connect() {
      if (!enabled()) return;
      await startInner(true);
    },
    async close() {
      stopInner(false);
    },
    send: (channelId, content, extra) => cur().send(channelId, content, extra),
    upload: (channelId, file) => cur().upload(channelId, file),
    edit: (messageId, content, extra) => cur().edit(messageId, content, extra),
    delete: (messageId) => cur().delete(messageId),
    onInteraction: (cb) => void interactionListeners.push(cb),
    respond: async (id, text) => {
      await cur().respond?.(id, text);
    },
    capabilities: () => cur().capabilities?.() ?? NONE,
    openDm: (fingerprint) => cur().openDm(fingerprint),
    memberName: (fingerprint): string | undefined => cur().memberName(fingerprint),
    channels: (): ChatChannel[] => cur().channels(),
    memberRole: (fingerprint): MemberRole | undefined => cur().memberRole(fingerprint),
    onChannels: (cb) => void channelListeners.push(cb),
    onMessage: (cb) => void messageListeners.push(cb),
    onStatus: (cb) => void statusListeners.push(cb),
  };
  return { chat, control };
}
