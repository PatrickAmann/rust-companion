import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { CHANNEL_ROLES, channelByName, isChannelRole, type ChannelRole } from './channels.js';
import type { Card, ChatMessage, ChatPort } from './chat.js';
import type { Db } from './db/index.js';
import type { A2s } from './a2s.js';
import { createAlarms } from './alarms.js';
import { cardModes, fitCards, lineField } from './cards.js';
import { helpCards, helpText } from './help.js';
import type { Battlemetrics } from './battlemetrics/ports.js';
import {
  BM_ENTRIES_MAX,
  BM_USER_SERVERS_MAX,
  createBm,
  type BmScope,
  type BmScoped,
  type BmServers,
  type BmTrackedState,
  type BmTrackOutcome,
} from './bm.js';
import { CONFIRM_MS, createBmHistory, weekStart, type BmSection, type BmSummary } from './bmhistory.js';
import { apiTokens, apiUsers, bmTracked, channelRoles, accounts, serverPlayers } from './db/schema.js';
import { createInfo } from './info.js';
import { createPlayers } from './players.js';
import { createLog } from './log.js';
import { createServerLink, mainSteamId } from './servers.js';
import { createDevices } from './devices.js';
import { createEvents } from './events.js';
import { createMap, type MapRenderer } from './map.js';
import { createGameTime } from './gametime.js';
import { createTeam } from './team.js';
import { createTeamChat } from './teamchat.js';
import {
  CODE_PATTERN,
  codeFromInput,
  neutral,
  printable,
  RustPlusError,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from './rustplus/ports.js';

export interface AppOptions {
  chat: ChatPort;
  db: Db;
  auth: RustPlusAuth;
  push: RustPlusPush;
  relay: RustPlusRelay;
  /** Battlemetrics; ohne sie ist das Modul aus */
  bm?: Battlemetrics;
  /** Steam-Server-Abfrage für FPS und Entities der Info-Karte (mit Battlemetrics-Adresse) */
  a2s?: A2s;
  /** Zeichner des Kartenbilds; ohne ihn gibt es kein Kartenbild (`mapTick` ohne Wirkung, `!rust karte` antwortet mit dem Grund) */
  renderMap?: MapRenderer;
  version: string;
  now?: () => number;
  /** Zeitzone der Uhrzeiten in Alarmen (Standard `Europe/Berlin`) */
  timeZone?: string;
  /** bekommt fertige Zeilen `<ISO-Zeitstempel> <bereich>: <text>` */
  log?: (line: string) => void;
  /**
   * Betrieb ohne Chat (RCP-0051, Server ohne Piscord): `channelFor` liefert nie einen Kanal, also sendet, bearbeitet
   * und löscht kein Modul Nachrichten in Kanälen und keines fasst gemerkte Nachrichten an; gemerkte Kanalzuordnungen
   * bleiben stehen. Erinnerungen vor dem Ablauf einer Kopplung gelten nicht als zugestellt. Standard: aus.
   */
  withoutChat?: boolean;
  /**
   * Teilnehmer, mit denen ein Nutzer des Companion-Servers auf einem Rust-Server gerade in einer Team-Beziehung steht
   * (RCP-0052/0053, `Teams.teammates` des Bots; nur solche mit eigenem Nutzer). Ohne: niemand (jeder sieht nur seine
   * eigenen Einträge).
   */
  teammates?: (userId: number, relayId: string, opts?: { fresh?: boolean }) => { userId: number; name: string }[];
  /**
   * Nacharbeit RCP-0053: hat dieser Nutzer gerade eine gültige Team-Meldung für den Rust-Server (und ist nicht
   * gesperrt)? Nur dann zählen seine Einträge für die Beobachtung. Ohne: immer. Der Haupt-Account auf dem aktiven
   * Server zählt immer.
   */
  ownerValid?: (userId: number, relayId: string) => boolean;
  /**
   * Läuft die API des Companion-Servers (RCP-0053)? Ohne sie lässt sich nichts tracken: `!rust tracked` sagt das, wenn
   * es keine Einträge gibt. Standard: aus.
   */
  trackerApi?: boolean;
}

/** Zugriff auf Tracker und Verlauf ohne Chat, für die API des Servers (RCP-0051) */
export interface AppTracker {
  /** Battlemetrics-Modul eingerichtet (`bm` angegeben) */
  readonly enabled: boolean;
  /** aktiver Server (Relay-ID nur für die Sicht, nie in Antworten), `undefined` ohne */
  active(): { relayId: string; name: string } | undefined;
  /**
   * Nutzer des Haupt-Accounts (`api_users.id`, RCP-0053) für den aktiven Server; legt ihn ohne Beitrittscode an und
   * übernimmt die Liste des Bots von vor RCP-0053. `undefined` ohne aktiven Server oder ohne gültige Kopplung.
   */
  mainUser(): number | undefined;
  /** Sicht eines Nutzers auf einem Rust-Server: eigene Einträge und die seiner Teammitglieder (RCP-0053) */
  scope(userId: number, relayId: string, opts: { origin: string; serverName?: string }): BmScope;
  /** Sicht des Haupt-Accounts auf dem aktiven Server (Piscord, Token der Kommandozeile); `undefined` ohne */
  mainScope(origin: string): BmScope | undefined;
  /** Trackerliste in einer Sicht (RCP-0053) */
  scoped(scope: BmScope): BmScoped;
  /** Zuordnung und Online-Liste je Rust-Server (RCP-0053) */
  readonly servers: BmServers;
  /** Abschnitte eines Spielers auf einem Battlemetrics-Server (RCP-0053) */
  sections(playerId: string, bmId: string, from: number, max: number): { sections: BmSection[]; truncated: boolean };
  /** Letzter Login und Online-Zeit seit `from` je Spieler aus dem Verlauf (RCP-0053) */
  summary(ids: string[], bmId: string, from: number, floors?: Map<string, number>): Map<string, BmSummary>;
  /** Beginn der laufenden Woche (Montag 0 Uhr in der Zeitzone der App) */
  weekStart(): number;
  /** Zuordnung des aktiven Servers zu einem Battlemetrics-Server */
  mapping(): { bmId: string; name: string } | undefined;
  state(): BmTrackedState;
  /** Abschnitte eines getrackten Spielers auf dem zugeordneten BM-Server; `undefined`, wenn er nicht getrackt ist */
  history(
    playerId: string,
    from: number,
    max: number,
  ):
    | { name: string; bm: { bmId: string; name: string } | undefined; sections: BmSection[]; truncated: boolean }
    | undefined;
  track(ref: string, group: string): Promise<BmTrackOutcome>;
  untrack(playerId: string): BmTrackOutcome;
  regroup(playerId: string, group: string): BmTrackOutcome;
}

/** Team des Haupt-Accounts auf dem aktiven Server, nur lesend (RCP-0052, Bot als Teilnehmer am Companion-Server) */
export interface AppTeam {
  /**
   * Letzter Stand von `getTeamInfo`/`teamChanged` (`teamTick`), wenn er zum aktiven Server gehört; `steamId` ist der
   * Account der Verbindung, über die er kam (Haupt-Account). Ohne Stand `undefined`. Der Stand bleibt nach einem
   * Abbruch der Verbindung stehen, bis der nächste kommt oder der Server gewechselt wird: das Alter sagt `at`.
   */
  current():
    | {
        relayId: string;
        serverName: string;
        steamId: string;
        at: number;
        leader: string;
        members: { steamId: string; name: string }[];
      }
    | undefined;
}

export interface App {
  /** Tracker ohne Chat (RCP-0051, API des Servers) */
  readonly tracker: AppTracker;
  /** Team des Haupt-Accounts (RCP-0052) */
  readonly team: AppTeam;
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Prüft die Abläufe der Kopplungen (Erinnerung, Ablauf); `main.ts` ruft sie alle 10 min auf */
  tick(): Promise<void>;
  /** Holt einmal die Battlemetrics-Daten des aktiven Servers. Ohne `bm` oder aktiven Server ohne Wirkung. */
  bmPoll(): Promise<void>;
  /**
   * Fragt höchstens einen fälligen Battlemetrics-Server ab (RCP-0053: alle mit Einträgen und der des aktiven Servers,
   * je Server höchstens einmal je Minute); `service.ts` ruft es alle 2 s auf, so verteilen sich die Abrufe.
   */
  bmTick(): Promise<void>;
  /** Aktualisiert die Karte „Server“ im Kanal `info`; `main.ts` ruft es beim Start und alle 60 s auf */
  infoTick(): Promise<void>;
  /** Verfolgt das Team (Karte „Team“ im Kanal `info`, Ereignisse im Kanal `team`); `main.ts` ruft es beim Start und alle 15 s auf */
  teamTick(): Promise<void>;
  /** Aktualisiert die Karte „Spieler online“ im Kanal `info`; `bmPoll`, `connected`, Serverwechsel und `!rust bm` rufen es auf. Ohne `bm` ohne Wirkung. */
  playersTick(): Promise<void>;
  /** Meldet Ereignisse der Kartenmarker (Cargo Ship, Heli, Chinook, Oil-Rig-Kisten) im Kanal `events`; `main.ts` ruft es alle 15 s auf */
  eventsTick(): Promise<void>;
  /** Hält im Kanal `info` ein Kartenbild aktuell (neu senden, altes löschen); `main.ts` ruft es alle 5 min auf, die App nach `connected` und Serverwechsel */
  mapTick(): Promise<void>;
  /** Misst die Geschwindigkeit von Tag und Nacht im Spiel; `main.ts` ruft es alle 30 s auf */
  timeTick(): Promise<void>;
  /** Hält im Kanal `geraete` je Gerät des aktiven Servers eine Karte aktuell; `main.ts` ruft es alle 60 s auf, die App nach `connected`, Serverwechsel und Geräte-Kopplung */
  devicesTick(): Promise<void>;
  /** Kanal der Rolle: ausdrückliche Zuordnung, sonst sichtbarer Kanal `rust-<rolle>`, sonst `undefined` */
  channelFor(role: ChannelRole): number | undefined;
}

type Account = typeof accounts.$inferSelect;

const HELP_COMMAND = /^!rust(?:\s+(?:help|hilfe))?\s*$/i;
const STATUS_COMMAND = /^!rust status(?!\S)/i;
const LINK_COMMAND = /^!rust link(?!\S)/i;
const UNLINK_COMMAND = /^!rust unlink(?!\S)/i;
const ACCOUNTS_COMMAND = /^!rust accounts(?!\S)/i;
const SETUP_COMMAND = /^!rust setup(?!\S)/i;
const SERVER_COMMAND = /^!rust server(?!\S)/i;
const MAIN_COMMAND = /^!rust main(?!\S)/i;
const ALARM_COMMAND = /^!rust alarm(?!\S)/i;
const BM_COMMAND = /^!rust bm(?!\S)/i;
const PLAYERS_COMMAND = /^!rust players(?!\S)/i;
const TRACK_COMMAND = /^!rust track(?!\S)/i;
const UNTRACK_COMMAND = /^!rust untrack(?!\S)/i;
const TRACKED_COMMAND = /^!rust tracked(?!\S)/i;
/** RCP-0053: Antwort auf `!rust track`, `!rust untrack` und `!rust bm` */
export const TRACK_IN_APP =
  'Tracken, Entfernen und die Battlemetrics-Zuordnung geschehen jetzt in der App (Spieler & Tracker); Piscord zeigt sie nur an.';
/** RCP-0053: `!rust tracked` ohne Einträge, wenn die API des Companion-Servers nicht läuft */
export const TRACK_NEEDS_API =
  'keine Spieler getrackt. Tracken geschieht in der App und braucht die API des Companion-Servers (RC_API_LISTEN).';
/** RCP-0056: Antwort auf `!rust geraet …` und auf Buttons alter Geräte-Karten */
export const DEVICES_IN_APP =
  'Geräte schalten, umbenennen und entfernen geschieht jetzt in der App (Geräte & Kameras); Piscord zeigt sie nur an.';
const MAP_COMMAND = /^!rust karte(?!\S)/i;
const TIME_COMMAND = /^!time$/i;
const DEVICES_COMMAND = /^!rust geraete(?!\S)/i;
const DEVICE_COMMAND = /^!rust geraet(?!\S)/i;
const INVALID_CODE_TEXT = 'Code ungültig, abgelaufen oder schon benutzt. Hole mit `!rust link` einen neuen Link.';
const PUSH_ID_LIMIT = 200;
const STOP_WAIT_MS = 5_000;
const REMINDER_MS = 3 * 24 * 3_600_000;

export function formatDuration(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  const hours = Math.floor(minutes / 60);
  return hours > 0 ? `${hours} h ${minutes % 60} min` : `${minutes} min`;
}

const DATE_FORMAT = new Intl.DateTimeFormat('de-DE', {
  timeZone: 'Europe/Berlin',
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});
const formatDate = (ms: number) => DATE_FORMAT.format(ms);

export function createApp(opts: AppOptions): App {
  const { chat, db, auth, push, relay, version } = opts;
  const now = opts.now ?? Date.now;
  const log = createLog(opts.log ?? ((line: string) => process.stdout.write(`${line}\n`)), now);

  const servers = createServerLink({
    db,
    auth,
    relay,
    now,
    log,
    memberName: (fingerprint) => chat.memberName(fingerprint),
    formatDuration,
    onConnected: () => {
      team.connected();
      events.connected();
      teamchat.connected();
      void infoTick().catch(failed('Info-Karte'));
      void teamTick().catch(failed('Team'));
      void playersTick().catch(failed('Spieler-Karte'));
      void devicesTick().catch(failed('Geräte'));
      void mapTick().catch(failed('Karte'));
    },
    onBroadcast: (b) => {
      devices.broadcast(b);
      team.broadcast(b);
      teamchat.broadcast(b);
    },
  });

  const alarms = createAlarms({
    db,
    chat,
    servers,
    channelFor: () => channelFor('alarme'),
    now,
    log,
    timeZone: opts.timeZone ?? 'Europe/Berlin',
    enemies: opts.bm ? (relayId, at, hhmm) => battlemetrics.alarmLines(relayId, at, hhmm) : undefined,
  });

  // Verlauf der getrackten Spieler bei jedem erfolgreichen Abruf (RCP-0051, gleiche Fassung wie die Desktop-App)
  // dauerhaft laufend: nach einer langen Pause gilt die neue Zeit, sobald Abrufe sie einen Tag lang bestätigen
  const history = opts.bm ? createBmHistory({ db, now, confirmMs: CONFIRM_MS }) : undefined;

  /** Liste des Bots von vor RCP-0053 noch nicht übernommen (einmal je Lauf, sobald Haupt-Account und Server bekannt) */
  let legacy = true;
  /**
   * Nutzer des Haupt-Accounts (RCP-0053). Nacharbeit: Zulassung ohne Beitrittscode (`admitted_by = 'main'`) und
   * Übernahme der alten Liste nur bei gültiger Kopplung; ein früherer Haupt-Account ohne Beitrittscode verliert die
   * Zulassung (`revoked`, Geräte widerrufen), sobald ein anderer gültiger Haupt-Account gilt. Ist keine Kopplung
   * gültig, zeigt Piscord weiter die Liste des zuletzt zugelassenen Haupt-Accounts (bestehende Zeile), ohne neue
   * Zulassung: eine abgelaufene Kopplung soll die Liste nicht verschwinden lassen.
   */
  function mainUser(): { id: number; relayId: string; serverName: string } | undefined {
    const main = mainSteamId(db, now());
    const server = servers.active();
    if (!main || !server || server.relayId !== main.relayId) return undefined;
    if (main.valid) {
      db.insert(apiUsers)
        .values({ steamId: main.steamId, admittedAt: now(), lastSeen: null, admittedBy: 'main' })
        .onConflictDoNothing()
        .run();
      db.update(apiUsers)
        .set({ admittedBy: 'main' })
        .where(and(eq(apiUsers.steamId, main.steamId), eq(apiUsers.admittedBy, 'revoked')))
        .run();
      const former = db
        .select()
        .from(apiUsers)
        .where(and(eq(apiUsers.admittedBy, 'main'), ne(apiUsers.steamId, main.steamId)))
        .all();
      for (const f of former) {
        db.update(apiUsers).set({ admittedBy: 'revoked' }).where(eq(apiUsers.id, f.id)).run();
        db.update(apiTokens)
          .set({ revokedAt: now() })
          .where(and(eq(apiTokens.userId, f.id), isNull(apiTokens.revokedAt)))
          .run();
        log('bm', `Nutzer #${f.id}: Zulassung als Haupt-Account zurückgenommen, Geräte widerrufen`);
      }
    }
    const user = db.select().from(apiUsers).where(eq(apiUsers.steamId, main.steamId)).get();
    if (!user) return undefined;
    if (legacy && main.valid) {
      legacy = false;
      // Einträge ohne Besitzer gehen auf den Haupt-Account und den aktiven Server über; gleiche Einträge, die er
      // dort schon hat, ersetzen sie (Konflikt mit dem eindeutigen Schlüssel). `created_at` bleibt 0 (schon immer):
      // der Verlauf dieser Liste entstand für sie
      const moved = db.run(
        sql`update or ignore bm_tracked set owner_id = ${user.id}, relay_id = ${main.relayId} where owner_id = 0 and relay_id = ''`,
      );
      db.delete(bmTracked)
        .where(and(eq(bmTracked.ownerId, 0), eq(bmTracked.relayId, '')))
        .run();
      if (moved.changes > 0)
        log('bm', `${moved.changes} Einträge der bisherigen Liste übernommen (Server ${server.name})`);
    }
    return { id: user.id, relayId: main.relayId, serverName: server.name };
  }
  function scopeOf(userId: number, relayId: string, o: { origin: string; serverName?: string }): BmScope {
    const mates = opts.teammates?.(userId, relayId).filter((m) => m.userId !== userId) ?? [];
    const names = new Map(mates.map((m) => [m.userId, m.name]));
    // Nacharbeit RCP-0053: fremde Einträge ändern nur bei frischer Beziehung (höchstens 24 h)
    const fresh = opts.teammates?.(userId, relayId, { fresh: true }).map((m) => m.userId) ?? [];
    return {
      relayId,
      owners: [userId, ...names.keys()],
      owner: userId,
      origin: o.origin,
      ...(o.serverName !== undefined && { serverName: o.serverName }),
      ownerName: (id) => (id === userId ? undefined : (names.get(id) ?? undefined)),
      max: BM_ENTRIES_MAX,
      maxServers: BM_USER_SERVERS_MAX,
      writable: [userId, ...fresh.filter((id) => names.has(id))],
    };
  }
  function mainScope(origin: string): BmScope | undefined {
    const main = mainUser();
    return main && scopeOf(main.id, main.relayId, { origin, serverName: main.serverName });
  }

  const battlemetrics = createBm({
    db,
    bm: opts.bm,
    chat,
    active: () => servers.active(),
    isStaff: (fingerprint) => isStaff(fingerprint),
    channelFor: () => channelFor('events'),
    formatDuration,
    now,
    log,
    // RCP-0053: Piscord zeigt die Sicht des Haupt-Accounts; beobachtet werden alle Server mit Einträgen
    scope: () => mainScope('bot'),
    servers: 'all',
    ownerValid: (ownerId, relayId) => {
      const main = mainUser();
      if (main && main.id === ownerId && main.relayId === relayId) return true;
      return opts.ownerValid ? opts.ownerValid(ownerId, relayId) : true;
    },
    onSnapshot: (s) => {
      try {
        history?.record(s);
      } catch (e) {
        log('bm', `Verlauf nicht geschrieben: ${e instanceof Error ? e.name : 'Fehler'}`);
      }
    },
  });
  /** Aufbewahrung (90 Tage, höchstens einmal am Tag) und Verlauf nicht mehr getrackter Spieler */
  function keepHistory(): void {
    try {
      if (history?.prune()) history.dropOrphans();
    } catch (e) {
      log('bm', `Verlauf nicht aufgeräumt: ${e instanceof Error ? e.name : 'Fehler'}`);
    }
  }
  const timeZone = opts.timeZone ?? 'Europe/Berlin';
  const tracker: AppTracker = {
    enabled: opts.bm !== undefined,
    active: () => {
      const server = servers.active();
      return server ? { relayId: server.relayId, name: server.name } : undefined;
    },
    mainUser: () => mainUser()?.id,
    scope: scopeOf,
    mainScope,
    scoped: (scope) => battlemetrics.scoped(scope),
    servers: battlemetrics.servers,
    sections: (playerId, bmId, from, max) =>
      history ? history.sections(playerId, bmId, from, max) : { sections: [], truncated: false },
    summary: (ids, bmId, from, floors) => (history ? history.summary(ids, bmId, from, floors) : new Map()),
    weekStart: () => weekStart(now(), timeZone),
    mapping: () => battlemetrics.mapping(),
    state: () => battlemetrics.trackedState(),
    history(playerId, from, max) {
      const member = battlemetrics
        .trackedState()
        .groups.flatMap((g) => g.members)
        .find((m) => m.id === playerId);
      if (!member) return undefined;
      const bm = battlemetrics.mapping();
      if (!bm || !history) return { name: member.name, bm, sections: [], truncated: false };
      return { name: member.name, bm, ...history.sections(playerId, bm.bmId, from, max) };
    },
    track: (ref, group) => battlemetrics.trackRef(ref, group),
    untrack: (playerId) => battlemetrics.untrackId(playerId),
    regroup: (playerId, group) => battlemetrics.regroup(playerId, group),
  };

  const info = createInfo({
    db,
    chat,
    servers,
    bm: { address: (relayId) => battlemetrics.address(relayId) },
    a2s: opts.a2s,
    channelFor: () => channelFor('info'),
    formatDuration,
    now,
    timeZone: opts.timeZone ?? 'Europe/Berlin',
    log,
  });
  const infoTick = () => (closing ? Promise.resolve() : info.tick());

  const players = createPlayers({
    db,
    chat,
    bm: { onlineList: () => battlemetrics.onlineList(), listReason: () => battlemetrics.listReason() },
    active: () => servers.active(),
    channelFor: () => channelFor('info'),
    now,
    timeZone: opts.timeZone ?? 'Europe/Berlin',
    log,
  });
  const playersTick = () => (closing || !opts.bm ? Promise.resolve() : players.tick());

  const team = createTeam({
    db,
    chat,
    servers,
    channelFor: (role) => channelFor(role),
    formatDuration,
    now,
    timeZone: opts.timeZone ?? 'Europe/Berlin',
    log,
  });
  const gameTime = createGameTime({ db, servers, now, log });
  const teamchat = createTeamChat({
    chat,
    servers,
    channelFor: () => channelFor('team'),
    log,
  });
  const teamTick = () => (closing ? Promise.resolve() : team.tick());
  const events = createEvents({
    db,
    chat,
    servers,
    channelFor: () => channelFor('events'),
    now,
    timeZone: opts.timeZone ?? 'Europe/Berlin',
    log,
  });
  const devices = createDevices({
    db,
    chat,
    servers,
    channelFor: () => channelFor('geraete'),
    formatDuration,
    now,
    timeZone: opts.timeZone ?? 'Europe/Berlin',
    log,
  });
  const devicesTick = () => (closing ? Promise.resolve() : devices.tick());
  const mapModule = opts.renderMap
    ? createMap({
        db,
        chat,
        servers,
        renderMap: opts.renderMap,
        channelFor: () => channelFor('info'),
        now,
        timeZone: opts.timeZone ?? 'Europe/Berlin',
        log,
      })
    : undefined;
  const mapTick = () => (closing || !mapModule ? Promise.resolve() : mapModule.tick());
  const timeTick = () => (closing ? Promise.resolve() : gameTime.tick());
  const eventsTick = () => (closing ? Promise.resolve() : events.tick());

  let status = 'connecting';
  let startedAt = now();
  const listeners = new Map<string, { stopped: boolean; handle?: { stop(): Promise<void> } }>();
  let closing = false;
  // Zwei Ebenen: Die Befehle eines Mitglieds laufen samt Netzaufrufen nacheinander in dessen Kette;
  // die globale Warteschlange ordnet nur die DB-Phasen (better-sqlite3 ist synchron, kein await zwischen Lesen und
  // Schreiben) und `tick`. Kein Netzaufruf läuft in ihr, ein hängender Port hält also nur ein Mitglied auf.
  let queue: Promise<void> = Promise.resolve();
  function global<T>(task: () => T | Promise<T>): Promise<T> {
    const result = queue.then(task);
    queue = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  const chains = new Map<string, Promise<void>>();
  function inMemberChain(fingerprint: string, task: () => Promise<void>): void {
    const next = (chains.get(fingerprint) ?? Promise.resolve()).then(task).catch(failed('Befehl'));
    chains.set(fingerprint, next);
    void next.then(() => {
      if (chains.get(fingerprint) === next) chains.delete(fingerprint);
    });
  }

  const failed = (what: string) => (e: unknown) => log('app', `${what} fehlgeschlagen: ${String(e)}`);

  async function reply(channelId: number, text: string): Promise<void> {
    await chat.send(channelId, text).catch(failed('Antwort'));
  }

  async function replyCards(channelId: number, cards: Card[]): Promise<void> {
    await chat.send(channelId, '', { cards: fitCards(cards) }).catch(failed('Antwort'));
  }

  /** Karte `rust-companion <version>` für `!rust status`; die Zeilen `<Name>: <Wert>` werden Felder */
  function statusCard(): Card {
    const lines = [...servers.statusLines(), battlemetrics.statusLine()];
    const fields = [
      { name: 'Laufzeit', value: formatDuration(now() - startedAt) },
      { name: 'Piscord', value: status },
      ...lines.map((l) => {
        const since = /^verbunden seit (.+)$/.exec(l);
        return since ? { name: 'Verbunden seit', value: since[1]! } : lineField(l);
      }),
    ];
    const tone = servers.connected() ? 'success' : servers.active() ? 'warning' : 'neutral';
    return { title: `rust-companion ${version}`, fields, tone };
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

  function onPush(account: Account, entry: { stopped: boolean }, p: PushNotification): void {
    if (entry.stopped) return;
    const row = db.select().from(accounts).where(eq(accounts.fingerprint, account.fingerprint)).get();
    if (!row || row.steamId !== account.steamId || row.pushIds.includes(p.id)) return;
    const pushIds = [...row.pushIds, p.id].slice(-PUSH_ID_LIMIT);
    db.update(accounts).set({ pushIds }).where(eq(accounts.fingerprint, account.fingerprint)).run();
    log('rustplus', `Push ${p.channel} für ${account.steamId}`);
    if (p.channel === 'alarm') {
      alarms.onPush(account, p);
      if (typeof p.body.id === 'string') devices.alarmed(p.body.id, printable(p.title, 100), now());
      return;
    }
    if (p.channel !== 'pairing') return;
    const pairing = servers.store(account, p.body);
    if (!pairing) return;
    const text =
      pairing.kind === 'server'
        ? `Server gekoppelt: ${pairing.name}`
        : `${pairing.type} gekoppelt: ${pairing.name} (Server ${pairing.server})`;
    if (pairing.kind === 'device') void devicesTick().catch(failed('Geräte'));
    sendDm(account.fingerprint, text).catch(failed('Pairing-DM'));
  }

  /** Startet den Push-Empfang im Hintergrund, ohne auf den Port zu warten. */
  function startListen(account: Account): void {
    const entry: { stopped: boolean; handle?: { stop(): Promise<void> } } = { stopped: false };
    listeners.set(account.fingerprint, entry);
    push
      .listen(account.push, { persistentIds: account.pushIds }, (p) => onPush(account, entry, p))
      .then(
        (handle) => {
          if (entry.stopped) return handle.stop().catch(failed('Push-Empfang beenden'));
          entry.handle = handle;
          log('rustplus', `Push-Empfang für ${account.steamId} gestartet`);
        },
        (e: unknown) => log('rustplus', `Push-Empfang für ${account.steamId} fehlgeschlagen: ${String(e)}`),
      );
  }

  /** Beendet den Push-Empfang, ohne auf den Port zu warten. */
  function stopListen(fingerprint: string): void {
    const entry = listeners.get(fingerprint);
    listeners.delete(fingerprint);
    if (!entry) return;
    entry.stopped = true;
    entry.handle?.stop().catch(failed('Push-Empfang beenden'));
  }

  /** Meldet bei Facepunch ab (best effort). Liefert, ob die Abmeldung geklappt hat. */
  async function unregister(account: Account): Promise<boolean> {
    try {
      await push.unregister(account.token, account.push);
      return true;
    } catch (e) {
      log('rustplus', `Abmeldung von ${account.steamId} fehlgeschlagen: ${String(e)}`);
      return false;
    }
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
    if (!CODE_PATTERN.test(codeFromInput(m.content))) return reply(m.channelId, INVALID_CODE_TEXT);
    const ownerOf = (steamId: string) => db.select().from(accounts).where(eq(accounts.steamId, steamId)).get();
    const alreadyText = (steamId: string) =>
      `Dieser Steam-Account ist bereits mit einem anderen Mitglied gekoppelt (${steamId}).`;
    let login;
    try {
      login = await auth.exchange(m.content);
    } catch (e) {
      if (e instanceof RustPlusError && e.code === 'CODE_INVALID') {
        return reply(m.channelId, INVALID_CODE_TEXT);
      }
      log('rustplus', `Login fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      return reply(m.channelId, 'Facepunch ist nicht erreichbar, bitte später erneut versuchen.');
    }
    // Vorabprüfung, damit für einen fremden Steam-Account nichts registriert wird
    const owner = ownerOf(login.steamId);
    if (owner && owner.fingerprint !== m.author) return reply(m.channelId, alreadyText(login.steamId));
    let creds;
    try {
      creds = await push.register(login.token);
    } catch (e) {
      log('rustplus', `Push-Registrierung fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
      // Der Code ist verbraucht: neu anmelden
      return reply(
        m.channelId,
        'Push-Registrierung bei Facepunch nicht erreichbar. Der Code ist verbraucht, hole mit `!rust link` einen neuen Link.',
      );
    }
    const steamName = (await auth.steamName(login.steamId).catch(() => null)) ?? login.steamId;
    const row: Account = {
      fingerprint: m.author,
      steamId: login.steamId,
      steamName,
      token: login.token,
      expiresAt: login.expiresAt,
      push: creds,
      status: 'active',
      pushIds: [],
      reminded: false,
      linkedAt: now(),
    };
    // DB-Phase: Besitzer neu lesen, denn während der Netzaufrufe kann ein anderes Mitglied den Account gekoppelt haben
    const result = await global(() => {
      const current = ownerOf(login.steamId);
      if (current && current.fingerprint !== m.author) return { conflict: true as const };
      const previous = db.select().from(accounts).where(eq(accounts.fingerprint, m.author)).get();
      const renewal = previous?.steamId === login.steamId;
      if (renewal) row.linkedAt = previous.linkedAt;
      db.transaction((tx) => {
        tx.delete(accounts).where(eq(accounts.fingerprint, m.author)).run();
        tx.insert(accounts).values(row).run();
        // Eine Erneuerung desselben Steam-Accounts behält Spieler-Token und Kopplungszeitpunkt
        if (!renewal) tx.delete(serverPlayers).where(eq(serverPlayers.fingerprint, m.author)).run();
      });
      servers.reselect();
      stopListen(m.author);
      startListen(row);
      return { conflict: false as const, previous };
    });
    if (result.conflict) {
      void unregister(row);
      return reply(m.channelId, alreadyText(login.steamId));
    }
    if (result.previous) await unregister(result.previous);
    log('rustplus', `${login.steamId} gekoppelt`);
    await reply(
      m.channelId,
      `Gekoppelt: ${steamName} (SteamID ${login.steamId}), gültig bis ${formatDate(login.expiresAt)}`,
    );
    await servers.importHistory(row);
    void devicesTick().catch(failed('Geräte'));
  }

  async function handleUnlink(m: ChatMessage): Promise<void> {
    const account = await global(() => {
      const found = db.select().from(accounts).where(eq(accounts.fingerprint, m.author)).get();
      if (!found) return undefined;
      db.delete(accounts).where(eq(accounts.fingerprint, found.fingerprint)).run();
      servers.forget(found.fingerprint);
      stopListen(found.fingerprint);
      return found;
    });
    if (!account) return reply(m.channelId, 'Du bist nicht gekoppelt.');
    const unregistered = await unregister(account);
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

  const isStaff = (fingerprint: string) => {
    const role = chat.memberRole(fingerprint);
    return role === 'admin' || role === 'moderator';
  };

  async function handleServer(m: ChatMessage): Promise<void> {
    const words = m.content.trim().slice('!rust server'.length).trim().split(/\s+/).filter(Boolean);
    if (words[0]?.toLowerCase() === 'use') {
      if (!isStaff(m.author)) return reply(m.channelId, 'Den Server wechseln dürfen nur Admins und Moderatoren.');
      const n = /^\d+$/.test(words[1] ?? '') ? Number(words[1]) : 0;
      const name = servers.use(n);
      if (!name) return reply(m.channelId, 'Server unbekannt. Die Nummern stehen in `!rust server`.');
      log('app', `Server ${name} aktiv`);
      team.switched();
      events.switched();
      infoTick().catch(failed('Info-Karte'));
      teamTick().catch(failed('Team'));
      playersTick().catch(failed('Spieler-Karte'));
      devicesTick().catch(failed('Geräte'));
      mapTick().catch(failed('Karte'));
      return reply(m.channelId, `Server ${name} ist jetzt aktiv`);
    }
    const list = servers.list();
    if (list.length === 0) return reply(m.channelId, 'keine Server');
    await reply(m.channelId, list.map((s, i) => `${i + 1}. ${s.name}${s.active ? ' (aktiv)' : ''}`).join('\n'));
  }

  const deviceLine = (d: { number: number; type: string; name: string }) => `${d.number}. ${d.type} ${d.name}`;

  async function handleDevices(m: ChatMessage): Promise<void> {
    const list = devices.list();
    await reply(m.channelId, list.length === 0 ? 'Keine Geräte gekoppelt.' : list.map(deviceLine).join('\n'));
  }

  async function handleMain(m: ChatMessage): Promise<void> {
    if (!isStaff(m.author)) return reply(m.channelId, 'Den Haupt-Account setzen dürfen nur Admins und Moderatoren.');
    const target = /<@([^>\s]+)>/.exec(m.content)?.[1];
    if (!target) return reply(m.channelId, 'Aufruf: `!rust main @Mitglied`');
    if (!servers.setMain(target)) {
      return reply(m.channelId, 'keine Kopplung: das Mitglied hat keine aktive Kopplung für den aktiven Server.');
    }
    log('app', `Haupt-Account ${target}`);
    await reply(m.channelId, `Haupt-Account: ${chat.memberName(target) ?? target}`);
  }

  async function handleAlarm(m: ChatMessage): Promise<void> {
    const word = m.content.trim().slice('!rust alarm'.length).trim().toLowerCase();
    if (word !== 'test') return reply(m.channelId, 'Aufruf: `!rust alarm test`');
    if (!isStaff(m.author)) return reply(m.channelId, 'Den Test-Alarm dürfen nur Admins und Moderatoren auslösen.');
    const server = servers.active();
    if (!server) return reply(m.channelId, 'kein Server gekoppelt');
    const { channelId, delivered } = await alarms.test(server.relayId, server.name);
    if (delivered === 0) return reply(m.channelId, 'niemand zu erreichen: kein Kanal `alarme` und kein Teammitglied');
    if (channelId !== m.channelId) await reply(m.channelId, 'Test-Alarm gesendet');
  }

  function channelFor(role: ChannelRole): number | undefined {
    if (opts.withoutChat) return undefined;
    const row = db.select().from(channelRoles).where(eq(channelRoles.role, role)).get();
    const channels = chat.channels();
    if (row && (!welcomed || channels.some((c) => c.id === row.channelId))) return row.channelId;
    return channelByName(role, channels)?.id;
  }

  async function handleHelp(m: ChatMessage): Promise<void> {
    const channels = chat.channels();
    const help = {
      bm: opts.bm !== undefined,
      trackerApi: opts.trackerApi === true,
      channels: CHANNEL_ROLES.map((role) => {
        const id = channelFor(role);
        const name = channels.find((c) => c.id === id)?.name;
        return { role, name: name === undefined ? undefined : neutral(name, 64) };
      }),
    };
    return cardModes(chat).cards ? replyCards(m.channelId, helpCards(help)) : reply(m.channelId, helpText(help));
  }

  async function handleSetup(m: ChatMessage): Promise<void> {
    if (m.dm) return reply(m.channelId, '`!rust setup` geht nur in einem Kanal, nicht in einer DM.');
    const words = m.content.trim().slice('!rust setup'.length).toLowerCase().split(/\s+/).filter(Boolean);
    if (words.length === 0) {
      const channels = chat.channels();
      const assigned = new Map(
        db
          .select()
          .from(channelRoles)
          .all()
          .map((r) => [r.role, r.channelId]),
      );
      const lines = CHANNEL_ROLES.map((role) => {
        const explicit = channels.find((c) => c.id === assigned.get(role));
        if (explicit) return `${role}: #${explicit.name}`;
        const byName = channelByName(role, channels);
        return byName ? `${role}: #${byName.name} (über Namen)` : `${role}: fehlt`;
      });
      return reply(m.channelId, lines.join('\n'));
    }
    const memberRole = chat.memberRole(m.author);
    if (memberRole !== 'admin' && memberRole !== 'moderator') {
      return reply(m.channelId, 'Kanäle zuordnen dürfen nur Admins und Moderatoren.');
    }
    const roles = words.filter(isChannelRole);
    if (roles.length !== words.length) {
      return reply(m.channelId, `unbekannte Rolle. Gültige Rollen: ${CHANNEL_ROLES.join(', ')}`);
    }
    const saved = await global(() => {
      if (!chat.channels().some((c) => c.id === m.channelId)) return false;
      for (const role of roles) {
        db.insert(channelRoles)
          .values({ role, channelId: m.channelId })
          .onConflictDoUpdate({ target: channelRoles.role, set: { channelId: m.channelId } })
          .run();
      }
      return true;
    });
    if (!saved) return reply(m.channelId, 'Dieser Kanal ist für den Bot nicht sichtbar, nichts zugeordnet.');
    log('app', `Kanal ${m.channelId} zugeordnet: ${roles.join(', ')}`);
    await reply(m.channelId, `Kanal zugeordnet: ${[...new Set(roles)].join(', ')}`);
  }

  /** Läuft in der globalen Warteschlange: verschwundene Zuordnungen löschen, beim ersten Mal fehlende Rollen melden. */
  let firstChannelCheck = true;
  let welcomed = false;
  function checkChannels(): string[] {
    const channels = chat.channels();
    const gone: string[] = [];
    const rows = db.select().from(channelRoles).all();
    for (const row of rows) {
      if (channels.some((c) => c.id === row.channelId)) continue;
      db.delete(channelRoles).where(eq(channelRoles.role, row.role)).run();
      log('app', `Kanal ${row.channelId} für ${row.role} nicht mehr sichtbar, Zuordnung gelöscht`);
      gone.push(row.role);
    }
    const notices: string[] = [];
    if (gone.length > 0) {
      notices.push(
        `Der Kanal für ${gone.map((r) => `\`${r}\``).join(', ')} ist weg. Ordne einen neuen zu mit \`!rust setup ${gone.join(' ')}\` in dem Kanal.`,
      );
    }
    if (firstChannelCheck) {
      firstChannelCheck = false;
      const assigned = new Set(
        db
          .select()
          .from(channelRoles)
          .all()
          .map((r) => r.role),
      );
      const missing = CHANNEL_ROLES.filter((r) => !assigned.has(r) && !gone.includes(r) && !channelByName(r, channels));
      if (missing.length > 0) {
        notices.push(
          `Kanal fehlt für: ${missing.join(', ')}. Lege Kanäle an und ordne sie mit \`!rust setup <rolle>\` zu (oder nenne sie \`rust-<rolle>\`).`,
        );
      }
    }
    return notices;
  }

  /** Befehle eines Mitglieds mit Netzaufrufen laufen in dessen Kette; Status und Konten lesen nur. */
  function dispatch(m: ChatMessage): { task: () => Promise<void>; ownChain: boolean } | undefined {
    const text = m.content.trim();
    if (STATUS_COMMAND.test(text)) {
      return {
        ownChain: false,
        task: () =>
          cardModes(chat).cards
            ? replyCards(m.channelId, [statusCard()])
            : reply(
                m.channelId,
                [
                  `rust-companion ${version}, läuft seit ${formatDuration(now() - startedAt)}, Piscord: ${status}`,
                  ...servers.statusLines(),
                  battlemetrics.statusLine(),
                ].join('\n'),
              ),
      };
    }
    if (MAP_COMMAND.test(text)) {
      if (!mapModule) {
        return { ownChain: false, task: () => reply(m.channelId, 'Keine Karte: Kartenbild nicht verfügbar') };
      }
      return { ownChain: false, task: () => mapModule.command(m.channelId).catch(failed('Karte')) };
    }
    if (TIME_COMMAND.test(text)) {
      return { ownChain: false, task: async () => reply(m.channelId, await gameTime.command()) };
    }
    if (HELP_COMMAND.test(text)) return { ownChain: false, task: () => handleHelp(m) };
    if (LINK_COMMAND.test(text)) return { ownChain: true, task: () => handleLink(m) };
    if (UNLINK_COMMAND.test(text)) return { ownChain: true, task: () => handleUnlink(m) };
    if (ACCOUNTS_COMMAND.test(text)) return { ownChain: false, task: () => handleAccounts(m) };
    if (SETUP_COMMAND.test(text)) return { ownChain: false, task: () => handleSetup(m) };
    if (SERVER_COMMAND.test(text)) return { ownChain: false, task: () => handleServer(m) };
    if (MAIN_COMMAND.test(text)) return { ownChain: false, task: () => handleMain(m) };
    if (ALARM_COMMAND.test(text)) return { ownChain: false, task: () => handleAlarm(m) };
    if (DEVICES_COMMAND.test(text)) return { ownChain: false, task: () => handleDevices(m) };
    // RCP-0056: Geräte verwalten geschieht in der App
    if (DEVICE_COMMAND.test(text)) return { ownChain: false, task: () => reply(m.channelId, DEVICES_IN_APP) };
    // RCP-0053: Piscord zeigt nur an; Tracken und Zuordnen geschehen in der App
    if (BM_COMMAND.test(text) || TRACK_COMMAND.test(text) || UNTRACK_COMMAND.test(text)) {
      return { ownChain: false, task: () => reply(m.channelId, TRACK_IN_APP) };
    }
    if (PLAYERS_COMMAND.test(text)) {
      return {
        ownChain: false,
        task: async () => {
          const card = cardModes(chat).cards ? battlemetrics.playersCard() : undefined;
          return card ? replyCards(m.channelId, [card]) : reply(m.channelId, battlemetrics.players());
        },
      };
    }
    if (TRACKED_COMMAND.test(text)) {
      return {
        ownChain: false,
        task: async () => {
          if (opts.bm && !mainUser()) return reply(m.channelId, 'kein Server gekoppelt');
          if (opts.bm && !opts.trackerApi && battlemetrics.trackedState().groups.length === 0) {
            return reply(m.channelId, TRACK_NEEDS_API);
          }
          const cards = cardModes(chat).cards ? battlemetrics.trackedCards() : undefined;
          return cards ? replyCards(m.channelId, cards) : reply(m.channelId, battlemetrics.tracked());
        },
      };
    }
    if (m.dm && (/code=/i.test(text) || CODE_PATTERN.test(text))) return { ownChain: true, task: () => handleCode(m) };
    return undefined;
  }

  chat.onStatus((s) => {
    status = s;
    log('piscord', s);
  });

  chat.onMessage((m) => {
    if (closing) return;
    const command = dispatch(m);
    if (!command) return;
    if (command.ownChain) inMemberChain(m.author, command.task);
    else void command.task().catch(failed('Befehl'));
  });

  chat.onInteraction?.((i) => {
    if (!closing) void devices.press(i, DEVICES_IN_APP).catch(failed('Button'));
  });

  chat.onChannels(() => {
    if (closing) return;
    welcomed = true;
    global(checkChannels)
      .then(async (notices) => {
        const target = chat.channels().find((c) => c.kind === 'text');
        if (target && notices.length > 0) await reply(target.id, notices.join('\n'));
      })
      .catch(failed('Kanalprüfung'));
  });

  /** Läuft in der globalen Warteschlange: Statuswechsel synchron, danach die DMs. */
  async function tick(): Promise<void> {
    const t = now();
    const messages: (() => Promise<void>)[] = [];
    for (const account of db.select().from(accounts).where(eq(accounts.status, 'active')).all()) {
      const same = and(
        eq(accounts.fingerprint, account.fingerprint),
        eq(accounts.steamId, account.steamId),
        eq(accounts.expiresAt, account.expiresAt),
      );
      if (account.expiresAt <= t) {
        db.update(accounts).set({ status: 'expired' }).where(same).run();
        stopListen(account.fingerprint);
        servers.reselect();
        log('rustplus', `Kopplung ${account.steamId} abgelaufen`);
        messages.push(() =>
          sendDm(
            account.fingerprint,
            `Deine Rust+-Kopplung (${account.steamName}) ist abgelaufen. Mit \`!rust link\` koppelst du neu.`,
          ).catch(failed('Ablauf-DM')),
        );
      } else if (account.expiresAt - t <= REMINDER_MS && !account.reminded && !opts.withoutChat) {
        messages.push(async () => {
          try {
            await sendDm(
              account.fingerprint,
              `Deine Rust+-Kopplung (${account.steamName}) läuft am ${formatDate(account.expiresAt)} ab. Zum Erneuern:\n${linkInstructions()}`,
            );
            db.update(accounts).set({ reminded: true }).where(same).run();
          } catch (e) {
            failed('Erinnerung')(e);
          }
        });
      }
    }
    for (const send of messages) await send();
  }

  const appTeam: AppTeam = {
    current() {
      const server = servers.active();
      const stand = team.current();
      if (!server || !stand?.steamId || stand.relayId !== server.relayId) return undefined;
      return { ...stand, serverName: server.name, steamId: stand.steamId };
    },
  };

  return {
    tracker,
    team: appTeam,
    async start() {
      startedAt = now();
      await chat.connect();
      const since = alarms.lastAlive();
      alarms.holdPushes();
      const active = db
        .select()
        .from(accounts)
        .where(eq(accounts.status, 'active'))
        .all()
        .filter((a) => a.expiresAt > now());
      servers.reselect();
      for (const account of active) startListen(account);
      const histories = await Promise.all(
        active.map(async (account) => ({ account, entries: await servers.importHistory(account) })),
      );
      // Lebendmarke erst nach der Meldung: ein Absturz davor verliert keine verpassten Alarme
      void alarms
        .reportMissed(since, histories)
        .catch(failed('Meldung verpasster Alarme'))
        .finally(() => alarms.startAlive())
        .catch(failed('Lebendmarke'));
      await global(tick).catch(failed('Prüfung der Kopplungen'));
    },
    async stop() {
      closing = true;
      // Laufende Kopplungen höchstens 5 s abwarten, bevor `main` die Datenbank schließt
      let timer: NodeJS.Timeout | undefined;
      await Promise.race([
        Promise.all([...chains.values(), battlemetrics.settled()]),
        new Promise((resolve) => {
          timer = setTimeout(resolve, STOP_WAIT_MS);
        }),
      ]);
      clearTimeout(timer);
      alarms.stopAlive();
      servers.stop();
      for (const fingerprint of [...listeners.keys()]) stopListen(fingerprint);
      await chat.close();
    },
    tick: () => global(tick),
    bmPoll: () =>
      battlemetrics.poll().finally(() => {
        keepHistory();
        return playersTick().catch(failed('Spieler-Karte'));
      }),
    bmTick: async () => {
      if (!opts.bm || closing) return;
      const activePolled = await battlemetrics.tick();
      keepHistory();
      if (activePolled) await playersTick().catch(failed('Spieler-Karte'));
    },
    infoTick,
    teamTick,
    playersTick,
    eventsTick,
    devicesTick,
    mapTick,
    timeTick,
    channelFor,
  };
}
