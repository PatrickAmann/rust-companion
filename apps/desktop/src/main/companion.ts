// Companion-Server in der App (RCP-0051, Abschnitt D): Adresse und Geräte-Token hinterlegen, prüfen, ersetzen,
// entfernen; mit hinterlegtem Server gilt in „Spieler & Tracker“ die Liste des Servers (Abruf alle 60 s, beim Öffnen
// der Ansicht und nach jeder eigenen Änderung), der Verlauf kommt vom Server, und Tracken, Entfernen und Gruppe ändern
// gehen an den Server. Die lokale Liste und der eigene Verlauf der App bleiben gespeichert und unangetastet.
//
// Das Geräte-Token ist ein Geheimnis wie der Battlemetrics-Token: nur in der Datenbank (`rust_state`
// `desktopServerToken`, zusammen mit der Adresse), nie im Log, nie in einer Antwort an die Oberfläche; Löschen mit
// `secure_delete` und geleertem WAL. Ins Log gehen nur feste Texte mit Art und Statuscode, keine Adresse, keine Namen.
import { eq, inArray } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { rustState } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import type {
  ActionResult,
  BmSearchResult,
  CompanionState,
  TrackerAddResult,
  TrackerHistory,
  TrackerOnline,
  TrackerState,
} from '../shared/api.js';
import {
  COMPANION_TOKEN_RE,
  CompanionError,
  MAX_ENTRIES,
  parseCompanionAddress,
  infoToWire,
  parseInfo,
  parseList,
  type CompanionApi,
  type CompanionChange,
  type CompanionInfo,
  type CompanionList,
} from './companion-api.js';
import { scrubWal, secureDelete, type Store } from './settings.js';
import {
  aggregate,
  KEEP_DAYS,
  type DesktopTracker,
  type Offset,
  type TrackerEvent,
  type TrackerRemote,
} from './tracker.js';

/** Adresse und Geräte-Token (Geheimnis) */
const SECRET_KEY = 'desktopServerToken';
/** Letzte Antworten des Servers (Info, Trackerliste), damit nach einem Neustart der letzte Stand bleibt; kein Geheimnis */
const CACHE_KEY = 'desktopServerCache';
/** Takt der Trackerliste wie die eigenen Abrufe (RCP-0041) */
export const POLL_MS = 60_000;
/** Beim Öffnen der Ansicht fragt die App den Server, wenn der letzte Abruf so lange her ist */
export const OPEN_MIN_MS = 10_000;
/** Die Angaben über den Server (`/info`) fragt die App seltener */
export const INFO_MS = 10 * 60_000;
/** Ab diesem Alter ist der Stand „Letzter Stand“; Login/Logout meldet die App nur zwischen Abrufen mit kürzerem Abstand */
export const STALE_MS = 5 * 60_000;
const RECENT_LOGIN_MS = 30 * 60_000;

const OFF = 'Kein Companion-Server hinterlegt.';
const CHANGED = 'Der Companion-Server wurde inzwischen geändert. Bitte erneut versuchen.';
const NOT_HERE =
  'Mit Companion-Server gilt dessen Trackerliste: Gruppen umbenennen oder entfernen geht dort nicht (nur Gruppe je Spieler ändern).';

type Config = { address: string; token: string };
type Cache = {
  address: string;
  info: CompanionInfo | null;
  infoAt: number | null;
  list: CompanionList | null;
  listAt: number | null;
};

const upper = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);
const span = (ms: number): string => {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 60)} h`;
};
const hhmm = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
};

/** Text für einen Fehler beim Abruf; nie Adresse oder Token */
export function problemText(e: unknown): string {
  if (!(e instanceof CompanionError)) return 'Die Anfrage an den Companion-Server ist fehlgeschlagen.';
  switch (e.kind) {
    case 'unauthorized':
      return 'Der Companion-Server lehnt das Geräte-Token ab (falsch oder widerrufen).';
    case 'limited':
      return 'Der Companion-Server begrenzt gerade die Anfragen dieses Geräts.';
    case 'unreachable':
      return 'Der Companion-Server ist nicht erreichbar.';
    case 'timeout':
      return 'Der Companion-Server antwortet nicht rechtzeitig.';
    case 'incompatible':
      return `Der Companion-Server spricht eine andere Version der API (${e.detail.code ?? '?'}). Bitte App oder Server aktualisieren.`;
    case 'refused':
      return e.detail.text ? `Companion-Server: ${upper(e.detail.text)}` : 'Der Companion-Server lehnt die Anfrage ab.';
    default:
      return 'Die Antwort des Companion-Servers ist unlesbar (kein Companion-Server unter dieser Adresse?).';
  }
}

/** Art des Fehlers fürs Log: feste Texte und Statuscode */
const kindOf = (e: unknown): string =>
  e instanceof CompanionError ? `${e.kind}${e.detail.status ? ` (HTTP ${e.detail.status})` : ''}` : 'Fehler';

export interface DesktopCompanion {
  /** Ist ein Server hinterlegt? Ohne Anfrage */
  configured(): boolean;
  state(): CompanionState;
  /** Prüft Adresse und Token mit einer Anfrage (`/api/v1/info`) und hinterlegt sie; das Token steht nie in der Antwort */
  set(address: string, token: string): Promise<ActionResult>;
  remove(): ActionResult;
  /** Fragt Info und Trackerliste sofort */
  check(): Promise<ActionResult>;
  /** Fälliger Abruf der Trackerliste (60 s); `force`: sofort */
  tick(force?: boolean): Promise<void>;
  /** Für `tracker.ts`: Server hinterlegt?, seine BM-Zuordnung, Tracken am Server */
  remote: TrackerRemote;
  /** Stand für „Spieler & Tracker“ aus der Liste des Servers; `open`: Ansicht gerade geöffnet */
  trackerState(local: TrackerState, open: boolean): TrackerState;
  history(playerId: string): Promise<TrackerHistory | null>;
  track(ref: string, group: string): Promise<ActionResult>;
  /** Entfernt den Spieler am Server aus allen Gruppen */
  untrack(playerId: string): Promise<ActionResult>;
  /** Setzt den Spieler am Server in genau diese Gruppe */
  regroup(playerId: string, group: string): Promise<ActionResult>;
  /** Gegner-Zeilen für einen Raid-Alarm aus der Liste des Servers (wie im Bot) */
  alarmLines(relayId: string, at: number): string[];
  /** Getrackte Spieler des Servers (nur BM-ID und Name), für „Zuweisen …“ in den Kämpfen */
  trackedPlayers(): { id: string; name: string }[];
  stop(): void;
}

export function createCompanion(opts: {
  db: Db;
  store: Store;
  now: () => number;
  log: Log;
  /** Zugang zum Server; ohne Angabe gibt es den Companion-Server nicht (Tests ohne Netz) */
  api?: (address: string, token: string) => CompanionApi;
  active: () => { relayId: string; name: string } | undefined;
  /** Login, Logout, Namenswechsel aus dem Vergleich zweier Listen des Servers */
  onEvent: (e: TrackerEvent) => void;
  onChange: () => void;
  offset?: Offset;
}): DesktopCompanion {
  const { db, store, now, log, onChange } = opts;
  let stopped = false;
  let busy = false;
  let again = false;
  let checking = false;
  /** Zählt Hinterlegen und Entfernen: Antworten eines früheren Servers bleiben ohne Wirkung */
  let generation = 0;
  let lastFetch = -Infinity;
  let pausedUntil = -Infinity;
  let problem: string | null = null;
  let problemKind: string | null = null;
  let rejected = false;
  /** Vorige Liste dieses Laufs (für Login/Logout); nach einem Neustart erst ab dem zweiten Abruf */
  let previous: { list: CompanionList; at: number } | undefined;
  secureDelete(db, log);
  const scrub = () => scrubWal(db, log, 'companion');
  const bad = (text: string): { ok: false; text: string } => ({ ok: false, text });

  function config(): Config | undefined {
    if (!opts.api) return undefined;
    const raw = store.read<unknown>(SECRET_KEY, null);
    if (!raw || typeof raw !== 'object') return undefined;
    const { address, token } = raw as Record<string, unknown>;
    if (typeof address !== 'string' || typeof token !== 'string') return undefined;
    const parsed = parseCompanionAddress(address);
    if (!parsed.ok || parsed.address !== address || !COMPANION_TOKEN_RE.test(token)) return undefined;
    return { address, token };
  }

  /** Letzte Antworten; was nicht (mehr) zur Adresse passt oder unlesbar ist, gilt als nicht vorhanden */
  function readCache(address: string): Cache {
    const empty: Cache = { address, info: null, infoAt: null, list: null, listAt: null };
    const raw = store.read<unknown>(CACHE_KEY, null) as Partial<Cache> | null;
    if (!raw || typeof raw !== 'object' || raw.address !== address) return empty;
    const out = { ...empty };
    try {
      if (raw.info && typeof raw.infoAt === 'number') {
        // gespeichert in der Form der API (`infoToWire`): dieselbe Prüfung wie für eine Antwort des Servers
        out.info = parseInfo(raw.info);
        out.infoAt = raw.infoAt;
      }
    } catch {
      // unlesbar: ohne
    }
    try {
      if (raw.list && typeof raw.listAt === 'number') {
        out.list = parseList(raw.list);
        out.listAt = raw.listAt;
      }
    } catch {
      // unlesbar: ohne
    }
    return out;
  }
  let cache: Cache | undefined;
  const current = (): Cache | undefined => {
    const c = config();
    if (!c) return undefined;
    if (!cache || cache.address !== c.address) cache = readCache(c.address);
    return cache;
  };
  const saveCache = () => {
    if (cache) store.write(CACHE_KEY, { ...cache, info: cache.info ? infoToWire(cache.info) : null });
  };

  /** Merkt einen gescheiterten Abruf; ins Log nur, wenn sich die Art ändert */
  function failed(e: unknown): void {
    problem = problemText(e);
    rejected = e instanceof CompanionError && e.kind === 'unauthorized';
    if (e instanceof CompanionError && e.kind === 'limited') {
      pausedUntil = Math.max(pausedUntil, now() + (e.detail.retryMs ?? POLL_MS));
    }
    const kind = kindOf(e);
    if (kind !== problemKind) log('companion', `Abruf fehlgeschlagen: ${kind}`);
    problemKind = kind;
  }

  function recovered(): void {
    if (problemKind !== null) log('companion', 'Server wieder erreichbar');
    problem = null;
    problemKind = null;
    rejected = false;
  }

  /**
   * Der aktive Server der App, wenn der Companion-Server denselben Rust-Server beobachtet (gleicher Name); sonst
   * gehören seine Spieler nicht zum Server der App (Alarm-Zeilen, Login/Logout).
   */
  function sameServer(): { relayId: string; name: string } | undefined {
    const server = opts.active();
    const info = cache?.info;
    return server && info?.server && info.server === server.name ? server : undefined;
  }

  /**
   * Login, Logout, Namenswechsel zwischen zwei aufeinanderfolgenden Listen desselben Battlemetrics-Servers; nur, wenn
   * der Companion-Server denselben Rust-Server beobachtet wie die App (sonst nur `previous` fortschreiben).
   */
  function announce(next: CompanionList, at: number): void {
    const prev = previous;
    previous = { list: next, at };
    const server = sameServer();
    if (!prev || !server || next.stale || prev.list.stale || at - prev.at > STALE_MS) return;
    const bm = next.battlemetrics.server?.id;
    if (!bm || bm !== prev.list.battlemetrics.server?.id) return;
    if (next.at === null || prev.list.at === null || next.at <= prev.list.at) return;
    const before = new Map(prev.list.groups.flatMap((g) => g.members.map((m) => [m.id, m] as const)));
    const label = (id: string) =>
      next.groups
        .filter((g) => g.members.some((m) => m.id === id))
        .map((g) => g.name)
        .join(', ');
    const seen = new Set<string>();
    for (const m of next.groups.flatMap((g) => g.members)) {
      if (seen.has(m.id)) continue;
      seen.add(m.id);
      const old = before.get(m.id);
      if (!old) continue;
      const send = (type: TrackerEvent['type'], text: string) => opts.onEvent({ relayId: server.relayId, type, text });
      if (old.name !== m.name) send('rename', `Namenswechsel: ${old.name} → ${m.name} (${label(m.id)})`);
      if (!old.online && m.online) send('login', `Login: ${m.name} (${label(m.id)})`);
      if (old.online && !m.online) {
        const length = old.since !== null && m.lastSeen !== null ? ` nach ${span(m.lastSeen - old.since)}` : '';
        send('logout', `Logout: ${m.name} (${label(m.id)})${length}`);
      }
    }
  }

  async function tick(force = false): Promise<void> {
    const c = config();
    const make = opts.api;
    if (stopped || !c || !make) return;
    if (busy) {
      if (force) again = true;
      return;
    }
    const t = now();
    if (t < pausedUntil) return;
    if (!force && t >= lastFetch && t - lastFetch < POLL_MS) return;
    busy = true;
    lastFetch = t;
    const mine = generation;
    const api = make(c.address, c.token);
    try {
      const cached = current()!;
      if (cached.infoAt === null || t - cached.infoAt >= INFO_MS || t < cached.infoAt) {
        const info = await api.info();
        if (mine !== generation || stopped) return;
        cached.info = info;
        cached.infoAt = now();
      }
      const list = await api.tracker();
      if (mine !== generation || stopped) return;
      const at = now();
      cached.list = list;
      cached.listAt = at;
      saveCache();
      recovered();
      announce(list, at);
    } catch (e) {
      if (mine === generation && !stopped) failed(e);
    } finally {
      busy = false;
      if (!stopped) onChange();
      if (again) {
        again = false;
        void tick(true);
      }
    }
  }

  /** Eine Änderung am Server; danach gleich die Liste neu */
  async function change(run: (api: CompanionApi) => Promise<CompanionChange>, notFound: string): Promise<ActionResult> {
    const c = config();
    const make = opts.api;
    if (!c || !make) return bad(OFF);
    if (now() < pausedUntil) return bad(problemText(new CompanionError('limited')));
    const mine = generation;
    try {
      const r = await run(make(c.address, c.token));
      if (mine !== generation || stopped) return bad(CHANGED);
      log('companion', `Änderung am Server: ${r.result}`);
      void tick(true);
      return { ok: true, text: upper(r.text) };
    } catch (e) {
      if (mine !== generation || stopped) return bad(CHANGED);
      if (e instanceof CompanionError && e.kind === 'refused') {
        void tick(true);
        return bad(e.detail.code === 'not_found' && notFound ? notFound : problemText(e));
      }
      // Grenze für Änderungen (eigener Eimer am Server): der Abruf der Liste ist davon nicht betroffen
      if (e instanceof CompanionError && e.kind === 'limited') {
        return bad('Der Companion-Server nimmt gerade keine weiteren Änderungen an. Bitte kurz warten.');
      }
      // Tracken per Name oder ID fragt am Server Battlemetrics und kann länger dauern als die Frist der App
      if (e instanceof CompanionError && e.kind === 'timeout') {
        void tick(true);
        return bad(
          'Der Companion-Server hat nicht rechtzeitig geantwortet. Ob die Änderung angekommen ist, zeigt die Liste nach dem nächsten Abruf.',
        );
      }
      failed(e);
      onChange();
      return bad(problemText(e));
    }
  }

  const remote: TrackerRemote = {
    on: () => config() !== undefined,
    bmId: () => current()?.list?.battlemetrics.server?.id ?? current()?.info?.battlemetrics.server?.id ?? null,
    track: (ref, group) => change((api) => api.track(ref, group), ''),
  };

  /** Liste des Servers mit Zeiten in der eigenen Uhr (der Stand des Servers zählt ab unserer Antwort) */
  function listState(): { list: CompanionList; at: number | null; fetchedAt: number } | undefined {
    const c = current();
    if (!c?.list || c.listAt === null) return undefined;
    const at = c.list.at === null ? null : c.listAt - (c.list.ageMs ?? 0);
    return { list: c.list, at, fetchedAt: c.listAt };
  }

  return {
    configured: () => config() !== undefined,

    state(): CompanionState {
      const c = config();
      const cached = current();
      const info = cached?.info ?? null;
      return {
        available: opts.api !== undefined,
        configured: c !== undefined,
        address: c?.address ?? null,
        device: info?.device ?? null,
        version: info?.version ?? null,
        piscord: info?.piscord ?? null,
        server: info?.server ?? null,
        bm: info ? info.battlemetrics : null,
        missing: info?.missing ?? [],
        checkedAt:
          cached && (cached.infoAt !== null || cached.listAt !== null)
            ? Math.max(cached.infoAt ?? 0, cached.listAt ?? 0)
            : null,
        problem: c ? problem : null,
        rejected: c !== undefined && rejected,
      };
    },

    async set(rawAddress, rawToken) {
      const make = opts.api;
      if (!make) return bad('Der Companion-Server steht in dieser App nicht zur Verfügung.');
      const parsed = parseCompanionAddress(rawAddress);
      if (!parsed.ok) return bad(parsed.text);
      const token = rawToken.trim();
      if (!COMPANION_TOKEN_RE.test(token)) {
        return bad('Das ist kein Geräte-Token: 16 bis 400 Zeichen ohne Leerzeichen, so wie „token add“ es ausgibt.');
      }
      if (checking) return bad('Eine Prüfung läuft bereits.');
      checking = true;
      const before = generation;
      let info: CompanionInfo;
      try {
        info = await make(parsed.address, token).info();
      } catch (e) {
        log('companion', `Server nicht übernommen: ${kindOf(e)}`);
        if (e instanceof CompanionError && e.kind === 'unauthorized') {
          return bad('Der Companion-Server lehnt das Geräte-Token ab. Bitte das Token prüfen; nichts gespeichert.');
        }
        if (e instanceof CompanionError && e.kind === 'refused') {
          return bad('Unter dieser Adresse antwortet kein passender Companion-Server. Nichts gespeichert.');
        }
        return bad(`${problemText(e)} Nichts gespeichert.`);
      } finally {
        checking = false;
      }
      if (stopped) return bad('Die App wird beendet.');
      if (generation !== before) return bad('Der Server wurde inzwischen geändert und deshalb nicht gespeichert.');
      generation++;
      store.write(SECRET_KEY, { address: parsed.address, token });
      // ein ersetztes Token soll nicht im WAL stehen bleiben
      scrub();
      cache = {
        address: parsed.address,
        info,
        infoAt: now(),
        list: null,
        listAt: null,
      };
      saveCache();
      previous = undefined;
      problem = null;
      problemKind = null;
      rejected = false;
      pausedUntil = -Infinity;
      lastFetch = -Infinity;
      log('companion', 'Server hinterlegt');
      void tick(true);
      onChange();
      return {
        ok: true,
        text: `Companion-Server geprüft und hinterlegt (Gerät „${info.device}“, Version ${info.version}).`,
      };
    },

    remove() {
      // auch ohne hinterlegten Server: eine laufende Prüfung speichert danach nichts mehr
      generation++;
      const rows = db
        .select()
        .from(rustState)
        .where(inArray(rustState.key, [SECRET_KEY, CACHE_KEY]))
        .all();
      if (rows.length === 0) return bad(OFF);
      // die Zeilen löschen (nicht nur leeren) und das WAL leeren, damit der Klartext nicht in der Datei bleibt
      db.delete(rustState).where(eq(rustState.key, SECRET_KEY)).run();
      db.delete(rustState).where(eq(rustState.key, CACHE_KEY)).run();
      scrub();
      cache = undefined;
      previous = undefined;
      problem = null;
      problemKind = null;
      rejected = false;
      pausedUntil = -Infinity;
      log('companion', 'Server entfernt');
      onChange();
      return {
        ok: true,
        text: 'Companion-Server entfernt. Die App zeigt wieder ihre eigene Trackerliste und fragt Battlemetrics selbst (mit eigenem Token).',
      };
    },

    async check() {
      const c = current();
      if (!c) return bad(OFF);
      c.infoAt = null;
      pausedUntil = Math.min(pausedUntil, now());
      await tick(true);
      return problem ? bad(problem) : { ok: true, text: 'Companion-Server erreichbar.' };
    },

    tick,
    remote,

    trackerState(local, open) {
      const c = config();
      if (!c) return local;
      const t = now();
      if (open && (t < lastFetch || t - lastFetch >= OPEN_MIN_MS)) void tick(true);
      const s = listState();
      const info = current()?.info ?? null;
      const list = s?.list;
      const groups = (list?.groups ?? []).map((g) => ({
        key: g.key,
        name: g.name,
        members: g.members.map((m) => ({
          id: m.id,
          name: m.name,
          online: m.online,
          since: m.online ? m.since : null,
          known: m.sinceKnown,
          lastSeen: m.lastSeen,
          lastLogin: m.online ? m.since : null,
          weekMs: 0,
          steamId: null,
        })),
      }));
      const online = new Map<string, TrackerOnline>();
      for (const g of list?.groups ?? []) {
        for (const m of g.members) {
          if (!m.online || m.since === null) continue;
          const known = online.get(m.id);
          if (known) known.groups.push(g.name);
          else online.set(m.id, { id: m.id, name: m.name, since: m.since, known: m.sinceKnown, groups: [g.name] });
        }
      }
      const at = s?.at ?? null;
      const bm = list?.battlemetrics.server ?? info?.battlemetrics.server ?? null;
      return {
        ...local,
        mapping: bm ? { bmId: bm.id, name: bm.name } : null,
        at,
        stale: (list?.stale ?? false) || (at !== null && t - at > STALE_MS),
        reason: list ? list.reason : null,
        online: [...online.values()].sort((a, b) => a.since - b.since),
        groups,
        tracked: new Set(groups.flatMap((g) => g.members.map((m) => m.id))).size,
        maxTracked: MAX_ENTRIES,
        remote: {
          address: c.address,
          fetchedAt: s?.fetchedAt ?? null,
          serverAt: list?.at ?? null,
          problem,
          rejected,
          server: info?.server ?? null,
          missing: info?.missing ?? [],
          truncated: list?.truncated ?? false,
        },
      };
    },

    async history(playerId) {
      const c = config();
      const make = opts.api;
      if (!c || !make) return null;
      const t = now();
      const known = listState()
        ?.list.groups.flatMap((g) => g.members)
        .find((m) => m.id === playerId);
      // Antwort eines inzwischen ersetzten oder entfernten Servers: zeigt nichts davon und berührt den neuen nicht
      const mine = generation;
      const gone = () => mine !== generation || stopped;
      const unavailable = (text: string): TrackerHistory => ({
        id: playerId,
        name: known?.name ?? `Spieler ${playerId}`,
        keepDays: KEEP_DAYS,
        source: 'server',
        problem: text,
        ...aggregate([], t, opts.offset),
      });
      try {
        const h = await make(c.address, c.token).history(playerId);
        if (gone()) return unavailable(CHANGED);
        const reason = h.sections.length === 0 && h.reason ? { problem: `Companion-Server: ${upper(h.reason)}` } : {};
        return {
          id: playerId,
          name: h.name,
          keepDays: h.keepDays,
          source: 'server',
          ...reason,
          ...aggregate(h.sections, now(), opts.offset),
        };
      } catch (e) {
        if (gone()) return unavailable(CHANGED);
        if (e instanceof CompanionError && e.kind === 'refused' && e.detail.code === 'not_found') return null;
        if (e instanceof CompanionError && e.kind === 'unauthorized') {
          failed(e);
          onChange();
        }
        return unavailable(`Verlauf nicht geladen: ${problemText(e)}`);
      }
    },

    track: (ref, group) => change((api) => api.track(ref, group), ''),
    untrack: (playerId) =>
      change((api) => api.untrack(playerId), 'Der Spieler ist am Companion-Server nicht (mehr) getrackt.'),
    regroup: (playerId, group) =>
      change((api) => api.regroup(playerId, group), 'Der Spieler ist am Companion-Server nicht (mehr) getrackt.'),

    alarmLines(relayId, at) {
      current();
      const server = sameServer();
      const s = listState();
      // nur, wenn der Server denselben Rust-Server beobachtet (Name gleich), sonst passen die Gegner nicht
      if (!server || server.relayId !== relayId || !s) return [];
      if (!s.list.battlemetrics.server) return [];
      if (s.at === null || s.list.stale || now() - s.at > STALE_MS) return ['Battlemetrics: keine aktuellen Daten'];
      const parts: string[] = [];
      for (const g of s.list.groups) {
        const here = g.members.filter((m) => m.online && m.since !== null).sort((a, b) => a.since! - b.since!);
        if (here.length === 0) continue;
        const names = here.map((m) => `${m.name} (${m.sinceKnown ? '' : 'mind. '}${span(at - m.since!)})`).join(', ');
        parts.push(`${g.name} ${here.length} von ${g.total}: ${names}`);
      }
      const lines = [`Getrackte Gegner online: ${parts.length ? parts.join('; ') : 'keine'}`];
      const recent = new Map<string, { name: string; since: number }>();
      for (const m of s.list.groups.flatMap((g) => g.members)) {
        if (m.online && m.sinceKnown && m.since !== null && m.since >= at - RECENT_LOGIN_MS && m.since <= at) {
          recent.set(m.id, { name: m.name, since: m.since });
        }
      }
      const sorted = [...recent.values()].sort((a, b) => b.since - a.since);
      if (sorted.length > 0)
        lines.push(`Zuletzt eingeloggt: ${sorted.map((p) => `${p.name} ${hhmm(p.since)}`).join(', ')}`);
      return lines;
    },

    trackedPlayers() {
      const seen = new Map<string, string>();
      for (const m of listState()?.list.groups.flatMap((g) => g.members) ?? [])
        if (!seen.has(m.id)) seen.set(m.id, m.name);
      return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    },

    stop() {
      stopped = true;
    },
  };
}

/** Was die Brücke vom Tracker braucht; mit Companion-Server gehen die Aufrufe an den Server (RCP-0051) */
export interface TrackerBridge {
  state(open?: boolean): TrackerState;
  history(playerId: string): TrackerHistory | null | Promise<TrackerHistory | null>;
  setToken(token: string): Promise<ActionResult>;
  removeToken(): ActionResult;
  search(query: string): Promise<BmSearchResult>;
  assign(ref: string): Promise<ActionResult>;
  track(ref: string, group: string): Promise<ActionResult>;
  add?(input: string, group: string): Promise<TrackerAddResult>;
  pick?(playerId: string, group: string): Promise<ActionResult>;
  untrack(playerId: string, groupKey: string | null): ActionResult | Promise<ActionResult>;
  removeGroup(groupKey: string): ActionResult | Promise<ActionResult>;
  renameGroup(groupKey: string, name: string): ActionResult | Promise<ActionResult>;
  move(playerId: string, groupKey: string, toGroup: string): ActionResult | Promise<ActionResult>;
}

/**
 * Verteilt die Aufrufe der Ansicht: ohne Companion-Server an den Tracker der App (unverändert), mit Server an den
 * Server. Der Battlemetrics-Token der App bleibt in beiden Fällen bedienbar (er löst SteamIDs auf).
 */
export function trackerBridge(local: DesktopTracker, companion: DesktopCompanion): TrackerBridge {
  const on = () => companion.configured();
  const NO_MAPPING =
    'Mit Companion-Server ordnet der Server den Battlemetrics-Server zu (in Piscord mit !rust bm), nicht die App.';
  return {
    state: (open) => (on() ? companion.trackerState(local.state(), open === true) : local.state()),
    history: (playerId) => (on() ? companion.history(playerId) : local.history(playerId)),
    setToken: (token) => local.setToken(token),
    removeToken: () => local.removeToken(),
    search: async (query) => (on() ? { ok: false, text: NO_MAPPING } : local.search(query)),
    assign: async (ref) => (on() ? { ok: false, text: NO_MAPPING } : local.assign(ref)),
    // mit Server nimmt dieser Kanal nur eine BM-Spieler-ID (Tracken aus einer Liste); Namen und SteamIDs gehen nur
    // über „Spieler hinzufügen“ (`add`), wo `tracker.ts` eine SteamID selbst auflöst
    track: async (ref, group) =>
      on()
        ? /^\d{1,12}$/.test(ref)
          ? companion.track(ref, group)
          : { ok: false, text: 'Mit Companion-Server nimmt dieser Weg nur eine Battlemetrics-Spieler-ID.' }
        : local.track(ref, group),
    add: (input, group) => local.add(input, group),
    pick: (playerId, group) => local.pick(playerId, group),
    untrack: (playerId, groupKey) => (on() ? companion.untrack(playerId) : local.untrack(playerId, groupKey)),
    removeGroup: (groupKey) => (on() ? { ok: false, text: NOT_HERE } : local.removeGroup(groupKey)),
    renameGroup: (groupKey, name) => (on() ? { ok: false, text: NOT_HERE } : local.renameGroup(groupKey, name)),
    move: (playerId, groupKey, toGroup) =>
      on() ? companion.regroup(playerId, toGroup) : local.move(playerId, groupKey, toGroup),
  };
}
