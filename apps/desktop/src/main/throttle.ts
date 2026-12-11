// Gemeinsame Drossel für alle Anfragen der App an Rust+ (RCP-0045): eine Hülle um `ServerLink.request` des Kerns.
//
// Jeder Spieler hat beim Spielserver ein Kontingent; öffentlich bekannt (nicht am Server nachgemessen) sind ein
// Vorrat von 25 und ein Nachschub von 3 je Sekunde, `getMap` kostet 5, `sendTeamMessage` 2, `cameraInput` 0,01,
// alles Übrige 1. Die App rechnet vorsichtiger (Vorrat 15, Nachschub 2 je Sekunde) und ordnet nach Vorrang:
//   1  Schalten (Nutzer, Szenen, Regeln) samt Nachlesen, Kamera abbestellen
//   2  Team, Serverinfo, Uhrzeit, Kamera-Abo und -Steuerung, Teamchat
//   3  Geräterunde, Marker, Kartenbild
// Klasse 1 wird nie verworfen, nur kurz verzögert (danach ein klarer Fehler); Klasse 2 und 3 verfallen, wenn sie zu
// lange warten (die Module fragen im nächsten Takt wieder). Für höhere Klassen bleibt ein Rest des Vorrats frei.
// Anfragen einer früheren Verbindung gehen nie an die neue: sie enden mit einem Fehler.
import type { Log } from '@rust-companion/core/log.js';
import { RustPlusError } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';

export type Priority = 1 | 2 | 3;

/** Vorrat und Nachschub, mit denen die App rechnet (bewusst unter den bekannten 25 und 3 je Sekunde) */
export const BUCKET_MAX = 15;
export const REFILL_PER_S = 2;
/** So viel vom Vorrat lässt eine Klasse für die höheren übrig */
export const RESERVE: Record<Priority, number> = { 1: 0, 2: 2, 3: 4 };
/** Längste Wartezeit je Klasse; danach endet die Anfrage mit `ThrottleError('busy')` */
export const MAX_WAIT_MS: Record<Priority, number> = { 1: 3_000, 2: 10_000, 3: 15_000 };
/** Eine Kamerabewegung, die so lange wartet, ist überholt */
export const INPUT_WAIT_MS = 1_000;
/** Mehr Anfragen der Klassen 2 und 3 warten nie zugleich (je Klasse); weitere enden sofort mit `busy` */
export const QUEUE_MAX = 30;
/** Verworfene Anfragen stehen höchstens so oft im Log */
const LOG_EVERY_MS = 30_000;

/** `busy`: zu lange gewartet oder Warteschlange voll; `changed`: andere Verbindung; `stopped`: die App endet */
export class ThrottleError extends RustPlusError {
  constructor(
    readonly reason: 'busy' | 'changed' | 'stopped',
    message: string,
  ) {
    super('UNAVAILABLE', message);
  }
}
export const isThrottled = (e: unknown): e is ThrottleError => e instanceof ThrottleError;

/** `ServerLink`, dessen Anfragen durch die Drossel gehen; ein gewöhnlicher `ServerLink` passt ebenfalls (Tests) */
export interface ThrottledLink extends ServerLink {
  /** `priority`: ohne Angabe nach der Art der Anfrage (`priorityOf`) */
  request(body: Record<string, unknown>, priority?: Priority): Promise<Record<string, unknown>>;
}

/** Art der Anfrage: der Schlüssel des `AppRequest` (ohne `entityId`) */
export const kindOf = (body: Record<string, unknown>): string =>
  Object.keys(body).find((k) => k !== 'entityId') ?? 'unbekannt';

export function costOf(body: Record<string, unknown>): number {
  const kind = kindOf(body);
  return kind === 'getMap' ? 5 : kind === 'sendTeamMessage' ? 2 : kind === 'cameraInput' ? 0.01 : 1;
}

export function priorityOf(body: Record<string, unknown>): Priority {
  const kind = kindOf(body);
  if (kind === 'setEntityValue' || kind === 'cameraUnsubscribe') return 1;
  if (kind === 'getEntityInfo' || kind === 'getMapMarkers' || kind === 'getMap') return 3;
  return 2;
}

interface Entry {
  kind: string;
  cost: number;
  priority: Priority;
  /** Verbindung, für die die Anfrage gestellt wurde; `undefined`: an keine gebunden */
  conn: number | undefined;
  at: number;
  maxWait: number;
  send: () => Promise<unknown>;
  resolve: (v: unknown) => void;
  reject: (e: unknown) => void;
}

export interface Throttle {
  /**
   * Der `ServerLink` für alle Module der App. Wechselt die App Server oder Kopplung (`use`, `reselect`, `forget`,
   * `store`), enden Wartende der alten Verbindung sofort; nach einem Abbruch durch das Relay spätestens beim
   * nächsten Wecker und nie durch Senden an die neue Verbindung.
   */
  link: ThrottledLink;
  /** Neue Verbindung steht: die Anfrage `getInfo` des Kerns zählt mit, Wartende der alten Verbindung enden */
  connected(): void;
  /** Beendet alle Wartenden; danach geht nichts mehr hinaus */
  stop(): void;
  /** Stand für Tests: Vorrat und Wartende je Klasse */
  state(): { tokens: number; queued: [number, number, number] };
}

export function createThrottle(opts: {
  servers: ServerLink;
  now: () => number;
  log: Log;
  /** Ruft `fn` nach `ms` auf und liefert das Abbrechen (Tests ersetzen es) */
  later?: (fn: () => void, ms: number) => () => void;
}): Throttle {
  const { servers, now, log } = opts;
  const later =
    opts.later ??
    ((fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });
  const queues: Record<Priority, Entry[]> = { 1: [], 2: [], 3: [] };
  const ORDER: Priority[] = [1, 2, 3];
  let tokens = BUCKET_MAX;
  let filledAt = now();
  let cancel: (() => void) | undefined;
  let stopped = false;
  let dropped = 0;
  let loggedAt: number | undefined;

  function refill(): void {
    const t = now();
    // eine zurückgestellte Uhr füllt nichts nach
    if (t > filledAt) tokens = Math.min(BUCKET_MAX, tokens + ((t - filledAt) / 1000) * REFILL_PER_S);
    filledAt = t;
  }

  function drop(e: Entry, reason: 'busy' | 'changed' | 'stopped'): void {
    e.reject(
      new ThrottleError(
        reason,
        reason === 'busy'
          ? 'Rust+ ausgelastet, Anfrage verworfen'
          : reason === 'changed'
            ? 'Verbindung gewechselt'
            : 'die App wird beendet',
      ),
    );
    if (reason !== 'busy') return;
    dropped++;
    const t = now();
    if (loggedAt !== undefined && t >= loggedAt && t - loggedAt < LOG_EVERY_MS) return;
    loggedAt = t;
    log('rustplus', `Drossel: ${dropped} Anfrage(n) verworfen, zuletzt ${e.kind} (Klasse ${e.priority})`);
    dropped = 0;
  }

  function send(e: Entry): void {
    tokens -= e.cost;
    let sent: Promise<unknown>;
    try {
      sent = e.send();
    } catch (err) {
      return e.reject(err);
    }
    sent.then(e.resolve, e.reject);
  }

  /** Schickt, was der Vorrat hergibt (höchste Klasse zuerst, je Klasse der Reihe nach), und stellt den Wecker */
  function pump(): void {
    cancel?.();
    cancel = undefined;
    if (stopped) return;
    const all = () => ORDER.reduce((n, p) => n + queues[p].length, 0);
    if (all() === 0) return;
    refill();
    const t = now();
    let conn: number | undefined;
    try {
      conn = servers.connectionId();
    } catch {
      // die Verbindung lässt sich nicht mehr bestimmen (Datenbank zu): Wartende enden wie bei einem Wechsel
      conn = undefined;
    }
    for (const p of ORDER) {
      queues[p] = queues[p].filter((e) => {
        if (e.conn !== undefined && e.conn !== conn) return (drop(e, 'changed'), false);
        if (t - e.at >= e.maxWait) return (drop(e, 'busy'), false);
        return true;
      });
    }
    let missing = 0;
    outer: for (const p of ORDER) {
      for (let head = queues[p][0]; head; head = queues[p][0]) {
        const need = head.cost + RESERVE[p];
        if (tokens < need) {
          // eine niedrigere Klasse überholt nie eine wartende höhere
          missing = need - tokens;
          break outer;
        }
        queues[p].shift();
        send(head);
      }
    }
    if (all() === 0) return;
    let wait = (missing / REFILL_PER_S) * 1000;
    for (const p of ORDER) for (const e of queues[p]) wait = Math.min(wait, e.maxWait - (t - e.at));
    cancel = later(pump, Math.min(1_000, Math.max(5, Math.ceil(wait))));
  }

  function schedule<T>(
    kind: string,
    cost: number,
    priority: Priority,
    conn: number | undefined,
    maxWait: number,
    run: () => Promise<T>,
  ): Promise<T> {
    if (stopped) return Promise.reject(new ThrottleError('stopped', 'die App wird beendet'));
    return new Promise<T>((resolve, reject) => {
      const entry: Entry = {
        kind,
        cost,
        priority,
        conn,
        at: now(),
        maxWait,
        send: run,
        resolve: resolve as (v: unknown) => void,
        reject,
      };
      // Klasse 1 wird nie abgewiesen; ihre Menge begrenzen die Wartezeit und die Grenzen der Module
      if (priority !== 1 && queues[priority].length >= QUEUE_MAX) return drop(entry, 'busy');
      queues[priority].push(entry);
      pump();
    });
  }

  const link: ThrottledLink = {
    ...servers,
    request(body, priority) {
      const conn = servers.connectionId();
      // ohne Verbindung meldet der Kern selbst den Fehler; das kostet nichts
      if (conn === undefined) return servers.request(body);
      const kind = kindOf(body);
      const p = priority ?? priorityOf(body);
      return schedule(kind, costOf(body), p, conn, kind === 'cameraInput' ? INPUT_WAIT_MS : MAX_WAIT_MS[p], () =>
        servers.request(body),
      );
    },
    // fragt `getTeamInfo` (auch über eine Kurzzeitverbindung zu einem anderen Server): zählt wie eine Anfrage
    team: (relayId) => schedule('getTeamInfo', 1, 2, undefined, MAX_WAIT_MS[2], () => servers.team(relayId)),
    // alles, was Server oder Verbindung wechseln kann: Wartende der alten Verbindung enden sofort
    store(account, body) {
      const stored = servers.store(account, body);
      pump();
      return stored;
    },
    importHistory: (account) => servers.importHistory(account).finally(pump),
    use(n) {
      const name = servers.use(n);
      pump();
      return name;
    },
    setMain(fingerprint) {
      const done = servers.setMain(fingerprint);
      pump();
      return done;
    },
    forget(fingerprint) {
      servers.forget(fingerprint);
      pump();
    },
    reselect() {
      servers.reselect();
      pump();
    },
  };

  return {
    link,
    connected() {
      refill();
      tokens -= 1;
      pump();
    },
    stop() {
      stopped = true;
      cancel?.();
      cancel = undefined;
      for (const p of ORDER) {
        const open = queues[p];
        queues[p] = [];
        for (const e of open) drop(e, 'stopped');
      }
    },
    state() {
      refill();
      return { tokens, queued: [queues[1].length, queues[2].length, queues[3].length] };
    },
  };
}
