// Alarme, Ereignisse, Timer und Benachrichtigungen der App: nimmt die Meldungen der Quellen (Push, Geräte, Team,
// Verbindung, Timer, Teamchat) entgegen, schreibt das Protokoll und benachrichtigt.
import { eq } from 'drizzle-orm';
import type { Db } from '@rust-companion/core/db/index.js';
import { devices as deviceTable, servers as serverTable } from '@rust-companion/core/db/schema.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ServerLink } from '@rust-companion/core/servers.js';
import {
  EVENT_KINDS,
  type ActionResult,
  type AlarmsState,
  type EventEntry,
  type EventKind,
  type EventPage,
  type NotifySettings,
  type TeamMemberSummary,
  type TimerSummary,
} from '../shared/api.js';
import { createChatCommands } from './chatcommands.js';
import type { DeviceSignal } from './devices.js';
import { createJournal, type JournalEntry } from './journal.js';
import { linkState, type LinkState } from './link.js';
import { createNotifications, type Notifier } from './notify.js';
import { createPushGate } from './rules.js';
import { createSettings, createStore } from './settings.js';
import { diffTeam } from './teamwatch.js';
import { createTimers, TIMER_MINUTES_MAX } from './timers.js';

/** Push und Broadcast bzw. wiederholtes Auslösen in dieser Zeit sind ein Alarm (wie im Bot) */
export const ALARM_MERGE_MS = 10_000;
/** So lange steht ein ungelesener Alarm als Leiste in der Übersicht */
export const ALARM_FRESH_MS = 10 * 60_000;
/** Erst nach dieser Zeit ohne Verbindung steht „getrennt“ im Protokoll */
export const CONNECTION_DEBOUNCE_MS = 30_000;
/** Höchstalter des Team-Stands der Übersicht, der als Kontext eines Alarms gilt */
const TEAM_CONTEXT_MS = 60_000;
const WIPE_KEY = 'desktopWipe';
const SEEN_KEY = 'desktopAlarmsSeen';
const WIPE_MAX_MS = 400 * 24 * 3_600_000;
const PAGE_DEFAULT = 50;
const PAGE_MAX = 200;

/** Aufrufe der Oberfläche (über die Brücke) */
export interface ActivityApi {
  state(): AlarmsState;
  events(query: unknown): EventPage;
  markRead(): void;
  createTimer(name: string, minutes: number): ActionResult;
  cancelTimer(id: number): ActionResult;
  setWipe(relayId: string, at: number | null): ActionResult;
  settings(): NotifySettings;
  setSettings(patch: unknown): NotifySettings;
  testNotification(): ActionResult;
}

export interface Activity {
  api: ActivityApi;
  /** Stellt die Timer (auch die aus der Zeit vor dem Start) */
  start(): void;
  stop(): void;
  /** Alarm-Push eines beliebigen gekoppelten Servers */
  pushAlarm(relayId: string, title: string, message: string): void;
  device(s: DeviceSignal): void;
  /** Neuer Team-Stand des aktiven Servers; der erste je Verbindung wird nur übernommen */
  team(relayId: string, connectionId: number, members: TeamMemberSummary[]): void;
  /** Broadcast der Verbindung zum aktiven Server (Befehle im Teamchat) */
  broadcast(b: Record<string, unknown>): void;
  connected(): void;
  /** Die App hat diesen Server selbst zum aktiven gemacht (RCP-0037); steht im Protokoll des Servers */
  serverDetected(relayId: string): void;
  /** Beobachtet die Verbindung (entprellt); der Hauptprozess ruft es regelmäßig auf */
  watch(): void;
  /** Login, Logout oder Namenswechsel eines getrackten Spielers (Liste des Companion-Servers) */
  tracker(e: { relayId: string; type: string; text: string }): void;
  /** Legt einen Timer mit beliebiger Dauer an (Probe-Modus, Tests) */
  startTimer(name: string, ms: number, by: string | null): ActionResult;
  /** Schreibt ein Ereignis ins Protokoll (Szenen, Regeln, Oil-Rig-Timer: RCP-0042) */
  note(e: { relayId: string; kind: EventKind; text: string; data: Record<string, unknown> }): void;
  /** Laufende Timer (ohne den übrigen Stand der Ansicht „Alarme & Timer“) */
  timers(): TimerSummary[];
}

interface RecentAlarm {
  id: number;
  relayId: string;
  /** Gerät, das sich per Broadcast gemeldet hat */
  entityId?: string;
  /** Smart Alarms, zu deren Namen der Titel des Pushs passt; leer bei frei gewähltem Titel oder ohne Push */
  candidates: Set<string>;
  /** Titel des Pushs */
  title?: string;
  sources: Set<'push' | 'broadcast'>;
  /** Auslösungen je Quelle; gezählt wird die Quelle, die öfter gemeldet hat (Push und Broadcast zählen nicht doppelt) */
  counts: { push: number; broadcast: number };
  at: number;
}

type AlarmSignal =
  { source: 'push'; title: string; message: string } | { source: 'broadcast'; entityId: string; label: string };

const clockText = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
};

const hours = (ms: number): string => {
  if (ms < 60_000) return `${Math.max(1, Math.round(ms / 1000))} s`;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes} min`;
  return minutes % 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${Math.floor(minutes / 60)} h`;
};

export function createActivity(opts: {
  db: Db;
  servers: ServerLink;
  now: () => number;
  log: Log;
  onChange: () => void;
  notifier: Notifier;
  speak: (text: string) => void;
  /** Antwort auf `!time` */
  time: () => Promise<string>;
  /** Letzter Team-Stand des Servers aus der Übersicht, höchstens `maxAge` alt */
  lastTeam: (relayId: string, maxAge: number) => TeamMemberSummary[] | undefined;
  /** Zeilen der Trackerliste des Companion-Servers zu einem Alarm („Getrackte Gegner online“); ohne Angabe keine */
  enemies?: (relayId: string, at: number) => string[];
  /**
   * Smart Alarm, dessen Auslösung kein Raid-Alarm ist (Oil-Rig-Empfänger, RCP-0042). Still ist nur sein Broadcast und
   * ein Push, der zeitlich zu diesem Broadcast gehört (siehe `createPushGate`); nie ein Push allein wegen seines Titels.
   */
  quietAlarm?: (relayId: string, entityId: string) => boolean;
  /** Bestätigte Verbindung (siehe `link.ts`); ohne Angabe führt das Modul sie über `connected()` selbst */
  link?: LinkState;
  /** Wartezeit vor einer Antwort im Teamchat (RCP-0056); Standard zufällig 0,3 bis 1,5 s, Tests: 0 */
  answerDelay?: () => number;
}): Activity {
  const { db, servers, now, log, onChange, lastTeam } = opts;
  const store = createStore(db);
  const settings = createSettings(store);
  const journal = createJournal({ db, now });
  const notifications = createNotifications({
    settings: settings.get,
    notifier: opts.notifier,
    speak: opts.speak,
    self: () => servers.playerId(),
  });
  let stopped = false;
  const pushGate = createPushGate({ now });
  let recent: RecentAlarm[] = [];
  /** Voriger Team-Stand; gehört zu genau einer Verbindung */
  let teamSnap: { key: string; members: TeamMemberSummary[] } | undefined;
  /** Gemeldeter Stand der Verbindung zum aktiven Server */
  let link: { relayId: string; reported?: 'up' | 'down'; downSince?: number } | undefined;
  /** Verbindung (`connectionId`), für die `onConnected` kam; nur ohne `opts.link` (Tests einzelner Module) */
  let confirmedId: number | undefined;
  /** Bestätigte Verbindung: eine Fassung für die ganze App (`link.ts`) */
  const confirmedLink = opts.link ?? linkState(servers, () => confirmedId);
  const up = () => confirmedLink.connected();

  const serverName = (relayId: string): string =>
    printable(db.select().from(serverTable).where(eq(serverTable.relayId, relayId)).get()?.name ?? '', 100) ||
    printable(relayId, 100);

  /** Schreibt ein Ereignis, benachrichtigt und lässt die Oberfläche neu laden */
  function record(e: { relayId: string; kind: EventKind; text: string; data: Record<string, unknown>; at?: number }) {
    const entry = journal.add(e);
    try {
      notifications.event(entry, serverName(e.relayId));
    } catch (err) {
      log('app', `Benachrichtigung fehlgeschlagen: ${String(err)}`);
    }
    onChange();
    return entry;
  }

  // --- Alarme ---

  /** Wer online war: sofort aus dem Stand der Übersicht, sonst über eine eigene Abfrage (wie der Bot je Alarm) */
  function teamContext(id: number, relayId: string): void {
    const fill = (online: string[], total: number) => {
      journal.patch(id, { data: { teamOnline: online, teamTotal: total } });
      onChange();
    };
    const known = servers.active()?.relayId === relayId ? lastTeam(relayId, TEAM_CONTEXT_MS) : undefined;
    if (known) {
      return fill(
        known.filter((m) => m.online).map((m) => m.name),
        known.length,
      );
    }
    servers.team(relayId).then(
      (team) => {
        if (stopped || !team) return;
        fill(
          team.filter((m) => m.online).map((m) => printable(m.name, 60) || m.steamId),
          team.length,
        );
      },
      (e: unknown) => log('app', `Team zum Alarm nicht lesbar: ${String(e)}`),
    );
  }

  /** Smart Alarms des Servers, deren Kopplungsname oder eigener Name dem Titel des Pushs entspricht */
  function alarmDevices(relayId: string, title: string): Set<string> {
    const rows = db.select().from(deviceTable).where(eq(deviceTable.relayId, relayId)).all();
    return new Set(
      rows
        .filter((r) => r.type === 'Smart Alarm' && [r.name, r.alias].some((n) => n && printable(n, 60) === title))
        .map((r) => r.entityId),
    );
  }

  /**
   * Der laufende Alarm (letzte 10 s, gleicher Server), zu dem das Signal gehört.
   * Broadcasts erkennt die Entity-ID; zwei Geräte sind nie derselbe Alarm, auch wenn sie gleich heißen.
   * Ein Push gehört zu dem Gerät, dessen Name seinem Titel entspricht; bei frei gewähltem Titel zum jüngsten
   * Alarm, dem der Push noch fehlt.
   */
  function findAlarm(near: RecentAlarm[], s: AlarmSignal, candidates: Set<string>): RecentAlarm | undefined {
    if (s.source === 'broadcast') {
      return (
        near.find((r) => r.entityId === s.entityId) ??
        near.findLast((r) => r.entityId === undefined && r.candidates.has(s.entityId)) ??
        near.findLast((r) => r.entityId === undefined && r.candidates.size === 0)
      );
    }
    if (candidates.size > 0) {
      const mine = (r: RecentAlarm) => (r.entityId !== undefined ? candidates.has(r.entityId) : r.title === s.title);
      return near.findLast((r) => mine(r) && !r.sources.has('push')) ?? near.findLast(mine);
    }
    return near.findLast((r) => !r.sources.has('push')) ?? near.findLast((r) => r.title === s.title);
  }

  function alarm(relayId: string, s: AlarmSignal): void {
    if (stopped) return;
    const t = now();
    const name = s.source === 'push' ? s.title : s.label;
    const candidates = s.source === 'push' ? alarmDevices(relayId, s.title) : new Set<string>();
    // ein Alarm, dessen Eintrag die Aufbewahrung schon gelöscht hat, läuft nicht mehr
    recent = recent.filter((r) => t - r.at <= ALARM_MERGE_MS && journal.get(r.id) !== undefined);
    const match = findAlarm(
      recent.filter((r) => r.relayId === relayId),
      s,
      candidates,
    );
    if (match) {
      const old = journal.get(match.id);
      const again = match.sources.has(s.source);
      match.sources.add(s.source);
      match.at = again ? t : match.at;
      match.counts[s.source] += 1;
      if (s.source === 'broadcast') match.entityId = s.entityId;
      else {
        match.title = s.title;
        for (const c of candidates) match.candidates.add(c);
      }
      const count = Math.max(match.counts.push, match.counts.broadcast);
      // der Name des Geräts (Broadcast) ist genauer als der Titel des Pushs
      const label = s.source === 'broadcast' && !again ? name : undefined;
      journal.patch(match.id, {
        ...(label !== undefined && { text: `Raid-Alarm „${label}“` }),
        data: {
          sources: [...match.sources],
          ...(label !== undefined && { name: label }),
          ...(s.source === 'push' && s.message && { message: s.message }),
          ...(count > Number(old?.data.count ?? 1) && { count, last: t }),
        },
      });
      onChange();
      return;
    }
    let enemies: string[] = [];
    try {
      enemies = opts.enemies?.(relayId, t) ?? [];
    } catch (e) {
      log('app', `Gegner zum Alarm nicht lesbar: ${String(e)}`);
    }
    const entry = record({
      relayId,
      kind: 'alarm',
      text: `Raid-Alarm „${name}“`,
      data: {
        type: 'alarm',
        name,
        ...(enemies.length > 0 && { enemies }),
        message: s.source === 'push' ? s.message : '',
        sources: [s.source],
        count: 1,
        last: t,
      },
      at: t,
    });
    recent.push({
      id: entry.id,
      relayId,
      ...(s.source === 'broadcast' ? { entityId: s.entityId } : { title: s.title }),
      candidates,
      sources: new Set([s.source]),
      counts: { push: 0, broadcast: 0, [s.source]: 1 },
      at: t,
    });
    teamContext(entry.id, relayId);
  }

  const seen = () => store.read<number>(SEEN_KEY, 0);

  // --- Timer ---

  const timers = createTimers({
    db,
    now,
    onExpire(timer, late) {
      record({
        relayId: timer.relayId,
        kind: 'timer',
        text: `Timer „${timer.name}“ ist abgelaufen`,
        data: { type: 'expired', name: timer.name, late, ...(timer.by !== null && { chat: true }) },
        at: timer.endsAt,
      });
      // Ansage nur für Timer aus `!timer`, deren Anlegen diese App bestätigt hat (RCP-0056)
      if (!late && servers.active()?.relayId === timer.relayId)
        chat.expired(timer.id, `Timer „${timer.name}“ ist abgelaufen`);
    },
    onError: (e) => log('app', `Timer melden fehlgeschlagen: ${String(e)}`),
  });

  function startTimer(rawName: string, ms: number, by: string | null): ActionResult {
    const result = createTimer(rawName, ms, by);
    return result.ok ? { ok: true } : result;
  }

  function createTimer(
    rawName: string,
    ms: number,
    by: string | null,
  ): { ok: false; text: string } | { ok: true; id: number } {
    const active = servers.active();
    if (!active) return { ok: false, text: 'Kein aktiver Server.' };
    const result = timers.create(active.relayId, rawName, ms, by);
    if (!result.ok) return result;
    const { timer } = result;
    record({
      relayId: active.relayId,
      kind: 'timer',
      text: `Timer „${timer.name}“ gestartet (${hours(ms)})${by ? ` von ${by}` : ''}`,
      data: { type: 'started', name: timer.name, timerId: timer.id },
    });
    return { ok: true, id: timer.id };
  }

  const chat = createChatCommands({
    servers,
    enabled: () => settings.get().teamChat,
    time: opts.time,
    now,
    connected: up,
    delay: opts.answerDelay,
    timer(cmd, by) {
      if ('list' in cmd) {
        const list = timers.list();
        const t = now();
        return {
          text:
            list.length > 0
              ? `Timer: ${list.map((x) => `${x.name} ${clockText(x.endsAt - t)}`).join(', ')}`
              : 'Keine Timer. Anlegen: !timer <Name> <Minuten>',
        };
      }
      if (cmd.minutes < 1 || cmd.minutes > TIMER_MINUTES_MAX) {
        return { text: `Timer: 1 bis ${TIMER_MINUTES_MAX} Minuten` };
      }
      const result = createTimer(cmd.name, cmd.minutes * 60_000, by);
      log('teamchat', result.ok ? 'Timer über den Teamchat angelegt' : 'Timer über den Teamchat abgelehnt');
      if (!result.ok) return { text: `Timer: ${result.text}` };
      return { text: `Timer „${printable(cmd.name, 40)}“ läuft: ${cmd.minutes} min`, timerId: result.id };
    },
    log,
  });

  // --- Antworten an die Oberfläche ---

  function toEntry(e: JournalEntry, activeRelay: string | undefined): EventEntry {
    const d = e.data;
    return {
      id: e.id,
      relayId: e.relayId,
      server: e.relayId === activeRelay ? null : serverName(e.relayId),
      at: e.at,
      kind: e.kind,
      type: typeof d.type === 'string' ? d.type : '',
      text: e.text,
      alarm:
        e.kind === 'alarm'
          ? {
              message: typeof d.message === 'string' ? d.message : '',
              count: Number(d.count ?? 1),
              last: Number(d.last ?? e.at),
              teamOnline: Array.isArray(d.teamOnline) ? d.teamOnline.map(String) : null,
              teamTotal: typeof d.teamTotal === 'number' ? d.teamTotal : null,
              enemies: Array.isArray(d.enemies) ? d.enemies.slice(0, 4).map((x) => printable(String(x), 400)) : [],
            }
          : null,
    };
  }

  const api: ActivityApi = {
    state() {
      const active = servers.active();
      const last = journal.latest('alarm');
      const fresh =
        last && last.id > seen() && now() - Number(last.data.last ?? last.at) <= ALARM_FRESH_MS ? last : undefined;
      return {
        relayId: active?.relayId ?? null,
        server: active?.name ?? null,
        timers: timers.list(),
        wipeAt: active ? (store.read<Record<string, number>>(WIPE_KEY, {})[active.relayId] ?? null) : null,
        unread: journal.countAfter('alarm', seen()),
        alarm: fresh ? toEntry(fresh, active?.relayId) : null,
      };
    },
    events(raw) {
      const q = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
      const active = servers.active()?.relayId;
      const kinds = Array.isArray(q.kinds) ? EVENT_KINDS.filter((k) => (q.kinds as unknown[]).includes(k)) : undefined;
      const limit =
        typeof q.limit === 'number' && Number.isInteger(q.limit)
          ? Math.min(PAGE_MAX, Math.max(1, q.limit))
          : PAGE_DEFAULT;
      const before = typeof q.before === 'number' && Number.isInteger(q.before) && q.before > 0 ? q.before : undefined;
      const all = q.scope === 'all';
      if (!all && !active) return { relayId: null, events: [], more: false };
      const page = journal.list({ relayId: all ? undefined : active, kinds, before, limit });
      return { relayId: active ?? null, events: page.entries.map((e) => toEntry(e, active)), more: page.more };
    },
    markRead() {
      const last = journal.latest('alarm');
      if (!last || last.id <= seen()) return;
      store.write(SEEN_KEY, last.id);
      onChange();
    },
    createTimer(name, minutes) {
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > TIMER_MINUTES_MAX) {
        return { ok: false, text: `Dauer: 1 bis ${TIMER_MINUTES_MAX} Minuten.` };
      }
      return startTimer(name, minutes * 60_000, null);
    },
    cancelTimer(id) {
      const timer = timers.cancel(id);
      if (!timer) return { ok: false, text: 'Der Timer läuft nicht mehr.' };
      chat.forget(timer.id);
      record({
        relayId: timer.relayId,
        kind: 'timer',
        text: `Timer „${timer.name}“ abgebrochen`,
        data: { type: 'cancelled', name: timer.name, timerId: timer.id },
      });
      return { ok: true };
    },
    setWipe(relayId, at) {
      if (!db.select().from(serverTable).where(eq(serverTable.relayId, relayId)).get()) {
        return { ok: false, text: 'Server unbekannt.' };
      }
      const all = store.read<Record<string, number>>(WIPE_KEY, {});
      if (at === null) delete all[relayId];
      else if (!Number.isFinite(at) || at <= now() || at > now() + WIPE_MAX_MS) {
        return { ok: false, text: 'Der Zeitpunkt muss in der Zukunft liegen (höchstens 400 Tage).' };
      } else all[relayId] = Math.round(at);
      store.write(WIPE_KEY, all);
      onChange();
      return { ok: true };
    },
    settings: () => settings.get(),
    setSettings(patch) {
      const next = settings.set(patch);
      // gerade eingeschaltet: den Teamchat der bestehenden Verbindung anmelden
      chat.subscribe();
      onChange();
      return next;
    },
    testNotification() {
      notifications.test();
      return { ok: true };
    },
  };

  function watch(): void {
    if (stopped) return;
    // Sicherheitsnetz für den Wecker der Timer (Ruhezustand, gesprungene Uhr)
    timers.check();
    const active = servers.active();
    if (active?.relayId !== link?.relayId) link = active && { relayId: active.relayId };
    if (!active || !link) return;
    const t = now();
    if (up()) {
      if (link.reported === 'down') {
        record({
          relayId: active.relayId,
          kind: 'connection',
          text: `Wieder verbunden (nach ${hours(t - (link.downSince ?? t))})`,
          data: { type: 'restored' },
        });
      }
      link.reported = 'up';
      link.downSince = undefined;
      return;
    }
    link.downSince ??= t;
    // nur nach einer bestehenden Verbindung und erst nach der Entprellzeit
    if (link.reported === 'up' && t - link.downSince >= CONNECTION_DEBOUNCE_MS) {
      link.reported = 'down';
      record({
        relayId: active.relayId,
        kind: 'connection',
        // steht nur der WebSocket zum Relay, hat der Spielserver nicht geantwortet
        text: `Verbindung getrennt: ${servers.connected() ? 'Server antwortet nicht' : printable(servers.reason(), 80)}`,
        data: { type: 'lost' },
        at: link.downSince,
      });
    }
  }

  return {
    api,
    start: () => timers.start(),
    stop() {
      // zurückgehaltene Pushes zuerst freigeben: sie stehen dann noch als Raid-Alarm im Protokoll
      pushGate.stop();
      stopped = true;
      timers.stop();
    },
    startTimer,
    note: (e) => void (stopped || record(e)),
    pushAlarm(relayId, title, message) {
      // nur gekoppelte Server: ein Push mit fremder ID legt kein Protokoll an
      if (!db.select().from(serverTable).where(eq(serverTable.relayId, relayId)).get()) {
        return log('app', 'Alarm-Push für einen unbekannten Server verworfen');
      }
      const signal: AlarmSignal = {
        source: 'push',
        title: printable(title, 60) || 'Alarm',
        message: printable(message, 200),
      };
      // Zurückhalten (höchstens 2 s) lohnt nur, wenn der Broadcast eines stillen Empfängers überhaupt kommen kann:
      // bestätigte Verbindung zu genau diesem Server und dort ein solcher Empfänger. Sonst ist jeder Push ein Raid-Alarm.
      const canHold =
        !!opts.quietAlarm &&
        up() &&
        servers.active()?.relayId === relayId &&
        db
          .select()
          .from(deviceTable)
          .where(eq(deviceTable.relayId, relayId))
          .all()
          .some((r) => r.type === 'Smart Alarm' && opts.quietAlarm!(relayId, r.entityId));
      // Trägt der Push den Namen eines gewöhnlichen Smart Alarms (und keines stillen), ist er sicher ein Raid-Alarm:
      // der Name macht einen Push nie still, wohl aber sofort laut
      const named = [...alarmDevices(relayId, signal.title)];
      if (named.length > 0 && !named.some((id) => opts.quietAlarm?.(relayId, id))) return alarm(relayId, signal);
      pushGate.push(relayId, canHold, (quiet) => void (quiet || alarm(relayId, signal)));
    },
    device(s) {
      if (stopped) return;
      if (s.type === 'alarm') {
        if (opts.quietAlarm?.(s.relayId, s.entityId)) return pushGate.broadcast(s.relayId);
        return alarm(s.relayId, { source: 'broadcast', entityId: s.entityId, label: printable(s.name, 60) || 'Alarm' });
      }
      const base = { relayId: s.relayId, kind: 'device' as const };
      const data = { type: s.type, entityId: s.entityId, name: s.name };
      if (s.type === 'switch') {
        record({
          ...base,
          text: `${s.name} ${s.on ? 'eingeschaltet' : 'ausgeschaltet'}${s.byApp ? ' (App)' : ''}`,
          data: { ...data, on: s.on, byApp: s.byApp },
        });
      } else if (s.type === 'upkeep') {
        record({
          ...base,
          text: s.left > 0 ? `Upkeep von ${s.name} reicht nur noch ${hours(s.left)}` : `Upkeep von ${s.name} verfällt`,
          data: { ...data, left: s.left },
        });
      } else {
        record({
          ...base,
          text: s.type === 'unreachable' ? `${s.name} ist nicht erreichbar` : `${s.name} ist wieder erreichbar`,
          data,
        });
      }
    },
    team(relayId, connectionId, members) {
      if (stopped) return;
      const key = `${relayId}:${connectionId}`;
      const prev = teamSnap;
      teamSnap = { key, members };
      // erster Stand dieser Verbindung (Start, neue Verbindung, Serverwechsel): nur übernehmen
      if (!prev || prev.key !== key) return;
      for (const c of diffTeam(prev.members, members)) {
        record({
          relayId,
          kind: 'team',
          text: c.text,
          data: {
            type: c.type,
            steamId: c.steamId,
            name: c.name,
            ...(c.grid !== undefined && { grid: c.grid }),
          },
        });
      }
    },
    broadcast: (b) => void (stopped || chat.broadcast(b)),
    connected() {
      confirmedId = servers.connectionId();
      chat.subscribe();
      watch();
    },
    serverDetected(relayId) {
      if (stopped) return;
      // der Name kommt aus der eigenen Tabelle der gekoppelten Server, nicht aus den Dateien des Clients
      record({
        relayId,
        kind: 'connection',
        text: `Server automatisch erkannt: ${serverName(relayId)}`,
        data: { type: 'auto' },
      });
    },
    tracker(e) {
      if (stopped) return;
      // nur gekoppelte Server, wie beim Alarm-Push
      if (!db.select().from(serverTable).where(eq(serverTable.relayId, e.relayId)).get()) return;
      record({ relayId: e.relayId, kind: 'tracker', text: e.text, data: { type: e.type } });
    },
    watch,
    timers: () => timers.list(),
  };
}
