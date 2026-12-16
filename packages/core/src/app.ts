import { randomBytes } from 'node:crypto';
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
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
import {
  apiTokens,
  apiUsers,
  bmTracked,
  channelRoles,
  accounts,
  serverPlayers,
  servers as serverTable,
  rustState,
} from './db/schema.js';
import { createInfo } from './info.js';
import { createPlayers } from './players.js';
import { createLog } from './log.js';
import { APP_OWNER_PREFIX, createServerLink, isAppOwner, mainSteamId } from './servers.js';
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
  sameDevice,
  type PushNotification,
  type RustPlusAuth,
  type RustPlusPush,
  type RustPlusRelay,
} from './rustplus/ports.js';
import { createLinkLock, waitText, type LinkLockState } from './rustplus/linklock.js';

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
   * RCP-0059: auch als Funktion, die bei jedem Gebrauch gefragt wird (Piscord zur Laufzeit an- und abschaltbar).
   */
  withoutChat?: boolean | (() => boolean);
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
   * Nutzer des Haupt-Accounts (`api_users.id`, RCP-0053) für den aktiven Server; legt ihn ohne weitere Prüfung an und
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

/** Ein gekoppelter Rust+-Account in der Einrichtung (RCP-0057); ohne Geheimnisse */
export interface SetupAccount {
  /** Kennung der Kopplung (`rowid` in `accounts`; bleibt beim Erneuern desselben Accounts) */
  id: number;
  steamId: string;
  steamName: string;
  status: 'active' | 'expired';
  expiresAt: number;
  linkedAt: number;
  /** gilt als Haupt-Account für den aktiven Server (gesetzt oder am frühesten gekoppelt) */
  main: boolean;
  /** `app`: über die App gekoppelt (RCP-0057); `piscord`: früher per `!rust link` */
  via: 'app' | 'piscord';
  /** Server (`servers.id`), für die der Account ein Spieler-Token hat */
  servers: number[];
}

/** Ein gekoppelter Rust-Server in der Einrichtung (RCP-0057) */
export interface SetupServer {
  id: number;
  name: string;
  active: boolean;
  /** zuletzt gekoppelt (ms seit Epoche); `null` bei Servern von vor RCP-0057 */
  pairedAt: number | null;
  /** Kopplungen (`SetupAccount.id`) mit Spieler-Token für diesen Server */
  accounts: number[];
}

/** Stand der Verbindung des Servers zu Rust+ (RCP-0057) */
export interface SetupStatus {
  server: { id: number; name: string } | null;
  connected: boolean;
  /** verbunden seit (ms seit Epoche) */
  since: number | null;
  /** warum keine Verbindung besteht (Text wie in `!rust status`); verbunden `null` */
  reason: string | null;
  /** Haupt-Account für den aktiven Server (`SetupAccount.id`) */
  main: number | null;
}

/** RCP-0069: Sperre der Kopplung nach einer Ablehnung durch Facepunch (`rust_state`) */
export const LINK_LOCK_KEY = 'linkLock';

export type SetupLinkOutcome =
  | { code: 'linked'; renewal: boolean; account: SetupAccount }
  /** Code ungültig, abgelaufen oder schon benutzt */
  | { code: 'code_invalid' }
  /** Facepunch nicht erreichbar */
  | { code: 'unavailable' }
  /** Push-Registrierung gescheitert (der Code ist verbraucht) */
  | { code: 'push_failed' }
  /** RCP-0069: Facepunch hat abgelehnt (HTTP 423/429); bis `until` (ms seit Epoche) kein neuer Versuch */
  | { code: 'locked'; until: number }
  /** `accept` hat die SteamID des angemeldeten Accounts abgelehnt; nichts registriert */
  | { code: 'other_account' }
  /** nur mit `owner`: die SteamID gehört schon einem anderen Besitzer */
  | { code: 'conflict' };

/**
 * Einrichtung des Servers ohne Chat (RCP-0057, Wege `/api/v1/setup…` der API): Koppeln, Entkoppeln, Haupt-Account und
 * aktiver Server. Dieselbe Kernlogik, die früher `!rust link`/`unlink`/`main`/`server use` nutzten.
 */
export interface AppSetup {
  accounts(): SetupAccount[];
  servers(): SetupServer[];
  status(): SetupStatus;
  /**
   * Koppelt mit einem Code der Facepunch-Anmeldung (`input`: Code oder Adresse mit `#code=`): Token holen, `accept`
   * fragen (vor jeder Registrierung), Push registrieren, Verlauf lesen, Server und Geräte übernehmen. Besitzer: der
   * bisherige derselben SteamID (Erneuerung, auch für Kopplungen aus Piscord), sonst ein neuer `app:…`. `owner` setzt
   * den Besitzer ausdrücklich (nur für Bestandsdaten und Tests; die API setzt ihn nie): dann wie früher `!rust link`
   * eines Mitglieds, eine SteamID eines anderen Besitzers ergibt `conflict`.
   */
  link(input: string, opts?: { accept?: (steamId: string) => boolean; owner?: string }): Promise<SetupLinkOutcome>;
  /** Entkoppelt wie früher `!rust unlink`: Token, Spieler-Token löschen, Push abmelden */
  unlink(id: number): Promise<{ code: 'unlinked'; steamName: string; unregistered: boolean } | { code: 'not_found' }>;
  /** Setzt den Haupt-Account; `no_player`: ohne gültige Kopplung mit Spieler-Token für den aktiven Server */
  setMain(id: number): { code: 'main'; account: SetupAccount } | { code: 'not_found' } | { code: 'no_player' };
  /** Setzt den aktiven Server */
  useServer(id: number): { code: 'active'; server: { id: number; name: string } } | { code: 'not_found' };
}

export interface App {
  /** Tracker ohne Chat (RCP-0051, API des Servers) */
  readonly tracker: AppTracker;
  /** Einrichtung ohne Chat (RCP-0057, API des Servers) */
  readonly setup: AppSetup;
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
/** RCP-0057 (Ort in der App seit RCP-0059 „Piscord“): Antwort auf `!rust link`, `!rust unlink`, `!rust server use`, `!rust main` und auf Codes per DM */
export const SETUP_IN_APP =
  'Rust+-Accounts koppeln, entkoppeln, den aktiven Server und den Haupt-Account wählen geschieht jetzt in der App durch einen Betreiber des Companion-Servers (Einstellungen, Companion-Server, Piscord); der aktive Server folgt dem Haupt-Account auch von selbst. Piscord zeigt sie nur an.';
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
  /** RCP-0059: ohne Chat, fest oder zur Laufzeit umschaltbar */
  const withoutChat = (): boolean =>
    typeof opts.withoutChat === 'function' ? opts.withoutChat() : opts.withoutChat === true;

  const servers = createServerLink({
    db,
    auth,
    relay,
    now,
    log,
    // RCP-0057: über die App gekoppelte Accounts gehören keinem Mitglied: Steam-Name mit Hinweis
    memberName: (fingerprint) => (isAppOwner(fingerprint) ? appOwnerName(fingerprint) : chat.memberName(fingerprint)),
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
   * Nutzer des Haupt-Accounts (RCP-0053). Nacharbeit: Zulassung ohne weitere Prüfung (`admitted_by = 'main'`) und
   * Übernahme der alten Liste nur bei gültiger Kopplung; ein früherer Haupt-Account ohne andere Zulassung verliert die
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
      // RCP-0057: Betreiber verlieren die Zulassung nie durch einen Wechsel des Haupt-Accounts
      const former = db
        .select()
        .from(apiUsers)
        .where(and(eq(apiUsers.admittedBy, 'main'), ne(apiUsers.steamId, main.steamId), eq(apiUsers.operator, false)))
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

  /** Name eines über die App gekoppelten Accounts für Anzeigen (RCP-0057): Steam-Name mit Hinweis */
  function appOwnerName(fingerprint: string): string {
    const row = db.select().from(accounts).where(eq(accounts.fingerprint, fingerprint)).get();
    return `${row?.steamName ?? 'Rust+-Account'} (über die App)`;
  }

  function onPush(account: Account, entry: { stopped: boolean }, p: PushNotification): void {
    if (entry.stopped) return;
    const row = db.select().from(accounts).where(eq(accounts.fingerprint, account.fingerprint)).get();
    if (!row || row.steamId !== account.steamId || row.pushIds.includes(p.id)) return;
    const pushIds = [...row.pushIds, p.id].slice(-PUSH_ID_LIMIT);
    db.update(accounts).set({ pushIds }).where(eq(accounts.fingerprint, account.fingerprint)).run();
    log('rustplus', `Push ${p.channel}`);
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
    // RCP-0057: über die App gekoppelte Accounts haben kein Mitglied, an das eine DM ginge
    if (!isAppOwner(account.fingerprint)) sendDm(account.fingerprint, text).catch(failed('Pairing-DM'));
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
          log('rustplus', 'Push-Empfang gestartet');
        },
        (e: unknown) => log('rustplus', `Push-Empfang fehlgeschlagen: ${String(e)}`),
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
      log('rustplus', `Abmeldung bei Facepunch fehlgeschlagen: ${String(e)}`);
      return false;
    }
  }

  // --- Einrichtung (RCP-0057): früher `!rust link`/`unlink`/`main`/`server use`, jetzt über die API des Servers ---

  /** Kopplungen mit Kennung (`rowid`), früheste zuerst */
  const accountRows = () =>
    db
      .select({ id: sql<number>`${accounts}.rowid`, account: accounts })
      .from(accounts)
      .orderBy(asc(accounts.linkedAt), sql`${accounts}.rowid`)
      .all();
  const accountRow = (id: number) =>
    db
      .select({ id: sql<number>`${accounts}.rowid`, account: accounts })
      .from(accounts)
      .where(sql`${accounts}.rowid = ${id}`)
      .get();
  const idOf = (fingerprint: string) => accountRows().find((r) => r.account.fingerprint === fingerprint)?.id;

  function setupAccounts(): SetupAccount[] {
    const t = now();
    const main = mainSteamId(db, t);
    const serverIds = new Map(
      db
        .select()
        .from(serverTable)
        .all()
        .map((s) => [s.relayId, s.id]),
    );
    const players = db.select().from(serverPlayers).orderBy(asc(serverPlayers.id)).all();
    return accountRows().map(({ id, account: a }) => ({
      id,
      steamId: a.steamId,
      steamName: a.steamName,
      status: a.status === 'active' && a.expiresAt > t ? 'active' : 'expired',
      expiresAt: a.expiresAt,
      linkedAt: a.linkedAt,
      main: main?.steamId === a.steamId,
      via: isAppOwner(a.fingerprint) ? 'app' : 'piscord',
      servers: players
        .filter((p) => p.fingerprint === a.fingerprint)
        .flatMap((p) => {
          const sid = serverIds.get(p.relayId);
          return sid === undefined ? [] : [sid];
        }),
    }));
  }

  function setupServers(): SetupServer[] {
    const active = db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value;
    const list = setupAccounts();
    return db
      .select()
      .from(serverTable)
      .orderBy(asc(serverTable.id))
      .all()
      .map((s) => ({
        id: s.id,
        name: s.name,
        active: s.relayId === active,
        pairedAt: s.pairedAt ?? null,
        accounts: list.filter((a) => a.servers.includes(s.id)).map((a) => a.id),
      }));
  }

  function setupStatus(): SetupStatus {
    const active = servers.active();
    const row = active && db.select().from(serverTable).where(eq(serverTable.relayId, active.relayId)).get();
    const since = servers.connectedSince();
    const connected = servers.connected() && since !== undefined;
    return {
      server: row ? { id: row.id, name: row.name } : null,
      connected,
      since: connected ? since : null,
      reason: connected ? null : servers.reason(),
      main: setupAccounts().find((a) => a.main)?.id ?? null,
    };
  }

  /** laufende Kopplungen; `stop()` wartet höchstens 5 s auf sie */
  const linking = new Set<Promise<unknown>>();

  // RCP-0069: nach HTTP 423/429 von Facepunch eine Zeit lang kein Kopplungsversuch (übersteht den Neustart)
  const linkLock = createLinkLock({
    now,
    load: () => {
      const raw = db.select().from(rustState).where(eq(rustState.key, LINK_LOCK_KEY)).get()?.value;
      return raw === undefined ? null : (JSON.parse(raw) as LinkLockState | null);
    },
    save: (state) => {
      const value = JSON.stringify(state);
      db.insert(rustState)
        .values({ key: LINK_LOCK_KEY, value })
        .onConflictDoUpdate({ target: rustState.key, set: { value } })
        .run();
    },
  });
  /** Sperrt nach einer Ablehnung durch Facepunch und sagt es im Log (nur Wartezeit, nie Antworttext) */
  const lockAfter = (e: unknown): SetupLinkOutcome | null => {
    const until = linkLock.rejected(e);
    if (until === null) return null;
    log(
      'rustplus',
      `Facepunch nimmt keine Registrierung an: nächster Kopplungsversuch frühestens ${waitText(until - now())}`,
    );
    return { code: 'locked', until };
  };

  async function linkAccount(
    input: string,
    o: { accept?: (steamId: string) => boolean; owner?: string } = {},
  ): Promise<SetupLinkOutcome> {
    if (!CODE_PATTERN.test(codeFromInput(input))) return { code: 'code_invalid' };
    // RCP-0069: während der Sperre wird der Code nicht eingelöst
    const lockedUntil = linkLock.until();
    if (lockedUntil !== null) return { code: 'locked', until: lockedUntil };
    const ownerOf = (steamId: string) => db.select().from(accounts).where(eq(accounts.steamId, steamId)).get();
    let login;
    try {
      login = await auth.exchange(input);
    } catch (e) {
      if (e instanceof RustPlusError && e.code === 'CODE_INVALID') return { code: 'code_invalid' };
      log('rustplus', `Login fehlgeschlagen: ${e instanceof RustPlusError ? e.message : 'Fehler'}`);
      return lockAfter(e) ?? { code: 'unavailable' };
    }
    // vor jeder Registrierung: für einen abgelehnten oder fremden Steam-Account wird nichts registriert
    if (o.accept && !o.accept(login.steamId)) {
      log('rustplus', 'Kopplung abgelehnt: angemeldet ist ein anderer Steam-Account');
      return { code: 'other_account' };
    }
    const prior = ownerOf(login.steamId);
    if (o.owner !== undefined && prior && prior.fingerprint !== o.owner) return { code: 'conflict' };
    let creds;
    try {
      // RCP-0069: ist der Account schon gekoppelt, sein Gerät neu anmelden statt ein neues anzulegen
      creds = await push.register(login.token, prior?.push);
    } catch (e) {
      log('rustplus', `Push-Registrierung fehlgeschlagen: ${e instanceof RustPlusError ? e.message : 'Fehler'}`);
      return lockAfter(e) ?? { code: 'push_failed' };
    }
    linkLock.cleared();
    const looked = await auth.steamName(login.steamId).catch(() => null);
    const row: Account = {
      fingerprint: '',
      steamId: login.steamId,
      steamName: looked ?? login.steamId,
      token: login.token,
      expiresAt: login.expiresAt,
      push: creds,
      status: 'active',
      pushIds: [],
      reminded: false,
      linkedAt: now(),
    };
    // DB-Phase: Besitzer neu lesen, denn während der Netzaufrufe kann sich die Kopplung geändert haben
    const result = await global(() => {
      const current = ownerOf(login.steamId);
      if (o.owner !== undefined && current && current.fingerprint !== o.owner) {
        return { conflict: true as const, shared: sameDevice(creds, current.push) };
      }
      const fingerprint = o.owner ?? current?.fingerprint ?? `${APP_OWNER_PREFIX}${randomBytes(8).toString('hex')}`;
      row.fingerprint = fingerprint;
      const previous = db.select().from(accounts).where(eq(accounts.fingerprint, fingerprint)).get();
      const renewal = previous?.steamId === login.steamId;
      if (renewal) row.linkedAt = previous.linkedAt;
      // Scheitert die Namensabfrage beim Erneuern, bleibt der bekannte Name (nicht die SteamID an seiner Stelle)
      if (renewal && looked === null) row.steamName = previous.steamName;
      // RCP-0069: dasselbe Gerät behält die gemerkten Push-IDs (sonst stellt Google alte Pushes erneut zu)
      const reused = renewal && sameDevice(creds, previous.push);
      if (reused) row.pushIds = previous.pushIds;
      db.transaction((tx) => {
        // Eine Erneuerung desselben Steam-Accounts behält Zeile (Kennung), Spieler-Token und Kopplungszeitpunkt
        if (renewal) tx.update(accounts).set(row).where(eq(accounts.fingerprint, fingerprint)).run();
        else {
          tx.delete(accounts).where(eq(accounts.fingerprint, fingerprint)).run();
          tx.insert(accounts).values(row).run();
          tx.delete(serverPlayers).where(eq(serverPlayers.fingerprint, fingerprint)).run();
        }
      });
      servers.reselect();
      stopListen(fingerprint);
      startListen(row);
      return { conflict: false as const, previous, renewal, reused };
    });
    if (result.conflict) {
      // das Gerät des anderen Besitzers bleibt angemeldet
      if (!result.shared) void unregister(row);
      return { code: 'conflict' };
    }
    // dasselbe Gerät ist gerade neu angemeldet worden: nicht abmelden
    if (result.previous && !result.reused) await unregister(result.previous);
    const id = idOf(row.fingerprint);
    log('rustplus', `Account #${id ?? '?'} ${result.renewal ? 'erneuert' : 'gekoppelt'}`);
    await servers.importHistory(row);
    void devicesTick().catch(failed('Geräte'));
    const account = setupAccounts().find((a) => a.id === id);
    // während des Verlaufs entkoppelt: gilt trotzdem als gekoppelt gewesen, die Liste sagt den Stand
    return account ? { code: 'linked', renewal: result.renewal, account } : { code: 'unavailable' };
  }

  async function unlinkAccount(
    id: number,
  ): Promise<{ code: 'unlinked'; steamName: string; unregistered: boolean } | { code: 'not_found' }> {
    const account = await global(() => {
      const found = accountRow(id)?.account;
      if (!found) return undefined;
      db.delete(accounts).where(eq(accounts.fingerprint, found.fingerprint)).run();
      servers.forget(found.fingerprint);
      stopListen(found.fingerprint);
      return found;
    });
    if (!account) return { code: 'not_found' };
    const unregistered = await unregister(account);
    log('rustplus', `Account #${id} entfernt`);
    return { code: 'unlinked', steamName: account.steamName, unregistered };
  }

  /** Nach einem Wechsel des aktiven Servers: Module neu aufsetzen (wie früher `!rust server use`) */
  function switched(name: string): void {
    log('app', `Server ${name} aktiv`);
    team.switched();
    events.switched();
    infoTick().catch(failed('Info-Karte'));
    teamTick().catch(failed('Team'));
    playersTick().catch(failed('Spieler-Karte'));
    devicesTick().catch(failed('Geräte'));
    mapTick().catch(failed('Karte'));
  }

  const setup: AppSetup = {
    accounts: setupAccounts,
    servers: setupServers,
    status: setupStatus,
    link(input, o) {
      const task = linkAccount(input, o);
      linking.add(task);
      void task.finally(() => linking.delete(task)).catch(() => {});
      return task;
    },
    unlink: unlinkAccount,
    setMain(id) {
      const found = accountRow(id)?.account;
      if (!found) return { code: 'not_found' };
      if (!servers.setMain(found.fingerprint)) return { code: 'no_player' };
      log('app', `Haupt-Account: Account #${id}`);
      const account = setupAccounts().find((a) => a.id === id);
      return account ? { code: 'main', account } : { code: 'not_found' };
    },
    useServer(id) {
      const row = db.select().from(serverTable).where(eq(serverTable.id, id)).get();
      const name = row && servers.select(row.relayId);
      if (!row || name === undefined) return { code: 'not_found' };
      switched(name);
      return { code: 'active', server: { id: row.id, name } };
    },
  };

  async function handleAccounts(m: ChatMessage): Promise<void> {
    const rows = db.select().from(accounts).all();
    if (rows.length === 0) return reply(m.channelId, 'keine Kopplungen');
    const lines = rows.map((a) => {
      const until = a.status === 'active' ? `gültig bis ${formatDate(a.expiresAt)}` : 'abgelaufen';
      // RCP-0057: über die App gekoppelte Accounts gehören keinem Mitglied
      const owner = isAppOwner(a.fingerprint) ? 'über die App' : (chat.memberName(a.fingerprint) ?? a.fingerprint);
      return `${owner}: ${a.steamName}, ${until}`;
    });
    await reply(m.channelId, lines.join('\n'));
  }

  const isStaff = (fingerprint: string) => {
    const role = chat.memberRole(fingerprint);
    return role === 'admin' || role === 'moderator';
  };

  async function handleServer(m: ChatMessage): Promise<void> {
    const words = m.content.trim().slice('!rust server'.length).trim().split(/\s+/).filter(Boolean);
    // RCP-0057: den aktiven Server wählt ein Betreiber in der App
    if (words[0]?.toLowerCase() === 'use') return reply(m.channelId, SETUP_IN_APP);
    const list = servers.list();
    if (list.length === 0) return reply(m.channelId, 'keine Server');
    await reply(m.channelId, list.map((s, i) => `${i + 1}. ${s.name}${s.active ? ' (aktiv)' : ''}`).join('\n'));
  }

  const deviceLine = (d: { number: number; type: string; name: string }) => `${d.number}. ${d.type} ${d.name}`;

  async function handleDevices(m: ChatMessage): Promise<void> {
    const list = devices.list();
    await reply(m.channelId, list.length === 0 ? 'Keine Geräte gekoppelt.' : list.map(deviceLine).join('\n'));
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
    if (withoutChat()) return undefined;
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
    // RCP-0057: Koppeln, Entkoppeln und den Haupt-Account wählen geschieht in der App durch einen Betreiber
    if (LINK_COMMAND.test(text) || UNLINK_COMMAND.test(text) || MAIN_COMMAND.test(text)) {
      return { ownChain: false, task: () => reply(m.channelId, SETUP_IN_APP) };
    }
    if (ACCOUNTS_COMMAND.test(text)) return { ownChain: false, task: () => handleAccounts(m) };
    if (SETUP_COMMAND.test(text)) return { ownChain: false, task: () => handleSetup(m) };
    if (SERVER_COMMAND.test(text)) return { ownChain: false, task: () => handleServer(m) };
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
    // RCP-0057: ein Code per DM wird nicht mehr eingelöst
    if (m.dm && (/code=/i.test(text) || CODE_PATTERN.test(text))) {
      return { ownChain: false, task: () => reply(m.channelId, SETUP_IN_APP) };
    }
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
      // RCP-0057: über die App gekoppelte Accounts haben kein Mitglied; ihren Ablauf zeigt die App des Betreibers
      const member = !isAppOwner(account.fingerprint);
      if (account.expiresAt <= t) {
        db.update(accounts).set({ status: 'expired' }).where(same).run();
        stopListen(account.fingerprint);
        servers.reselect();
        log('rustplus', `Kopplung Account #${idOf(account.fingerprint) ?? '?'} abgelaufen`);
        if (member) {
          messages.push(() =>
            sendDm(
              account.fingerprint,
              `Deine Rust+-Kopplung (${account.steamName}) ist abgelaufen. Neu koppeln geschieht jetzt in der App durch einen Betreiber des Companion-Servers.`,
            ).catch(failed('Ablauf-DM')),
          );
        }
      } else if (member && account.expiresAt - t <= REMINDER_MS && !account.reminded && !withoutChat()) {
        messages.push(async () => {
          try {
            await sendDm(
              account.fingerprint,
              `Deine Rust+-Kopplung (${account.steamName}) läuft am ${formatDate(account.expiresAt)} ab. Erneuern geschieht jetzt in der App: ein Betreiber des Companion-Servers koppelt den Account dort neu (Einstellungen, Companion-Server, Piscord).`,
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
    setup,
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
        Promise.all([...chains.values(), ...linking, battlemetrics.settled()]),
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
