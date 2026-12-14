// Neue Tabellen kommen mit den Specs, die sie brauchen. Danach `pnpm db:generate` und die Migration in drizzle/ einchecken.
import { blob, index, integer, primaryKey, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

/** Gekoppelte Rust+-Accounts; enthält Geheimnisse (Token, Push-Zugangsdaten), nur im Datenordner. */
export const accounts = sqliteTable('accounts', {
  /** Piscord-Fingerprint des Mitglieds */
  fingerprint: text('fingerprint').primaryKey(),
  steamId: text('steam_id').notNull().unique(),
  steamName: text('steam_name').notNull(),
  token: text('token').notNull(),
  /** ms seit Epoche */
  expiresAt: integer('expires_at').notNull(),
  push: text('push', { mode: 'json' }).$type<Record<string, unknown>>().notNull(),
  status: text('status', { enum: ['active', 'expired'] })
    .notNull()
    .default('active'),
  /** zuletzt empfangene Push-IDs (höchstens 200), damit Google sie nach einem Neustart nicht erneut zustellt */
  pushIds: text('push_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
  reminded: integer('reminded', { mode: 'boolean' }).notNull().default(false),
  /** Zeitpunkt der Account-Kopplung (ms seit Epoche); bestimmt den Haupt-Account */
  linkedAt: integer('linked_at').notNull().default(0),
});

/** Ausdrückliche Kanalzuordnung je Rolle (Rolle -> Piscord-Kanal-ID); höchstens ein Kanal je Rolle. */
export const channelRoles = sqliteTable('channel_roles', {
  role: text('role').primaryKey(),
  channelId: integer('channel_id').notNull(),
});

/** Gekoppelte Rust-Server; die Reihenfolge der `id` ist die Nummerierung in `!rust server`. */
export const servers = sqliteTable('servers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** ID des Facepunch-Relays (`body.id` der Pairing-Pushes) */
  relayId: text('relay_id').notNull().unique(),
  name: text('name').notNull(),
  /** zuletzt gekoppelt (RCP-0057): Zeitpunkt des jüngsten Pairing-Pushs bzw. Verlaufseintrags, ms seit Epoche */
  pairedAt: integer('paired_at'),
});

/** Spieler-Token eines Accounts für einen Server; `id` hält die Reihenfolge der Kopplung. Enthält Geheimnisse. */
export const serverPlayers = sqliteTable(
  'server_players',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fingerprint: text('fingerprint').notNull(),
    relayId: text('relay_id').notNull(),
    playerId: text('player_id').notNull(),
    playerToken: text('player_token').notNull(),
  },
  (t) => [unique().on(t.fingerprint, t.relayId)],
);

/** Gekoppelte Geräte (Smart Switch, Smart Alarm, Storage Monitor). */
export const devices = sqliteTable(
  'devices',
  {
    relayId: text('relay_id').notNull(),
    entityId: text('entity_id').notNull(),
    type: text('type').notNull(),
    name: text('name').notNull(),
    /** Name im Bot (`!rust geraet <n> name`) */
    alias: text('alias'),
    /** ms seit Epoche: letzte Auslösung eines Smart Alarms */
    lastTriggered: integer('last_triggered'),
    /** Karte im Kanal `geraete` */
    channelId: integer('channel_id'),
    messageId: integer('message_id'),
    /** Darstellungsmodus der Karte (`cards+buttons`, `cards`, `text`, `text+buttons`) */
    display: text('display'),
  },
  (t) => [primaryKey({ columns: [t.relayId, t.entityId] })],
);

/** Zuordnung Rust-Server (Relay-ID) -> Battlemetrics-Server. */
export const bmServers = sqliteTable('bm_servers', {
  relayId: text('relay_id').primaryKey(),
  bmId: text('bm_id').notNull(),
  name: text('name').notNull(),
});

/**
 * Getrackte Spieler je Gruppe (Battlemetrics-Spieler-ID); `groupKey` ist der Gruppenname in Kleinbuchstaben.
 * RCP-0053: Jeder Eintrag gehört einem Nutzer (`ownerId` = `api_users.id`) und gilt für einen Rust-Server
 * (`relayId`). `ownerId` 0 und `relayId` leer: Eintrag ohne Besitzer und Server (lokale Liste der Desktop-App;
 * am Server die Liste des Bots vor RCP-0053, bis zur Übernahme durch den Nutzer des Haupt-Accounts).
 */
export const bmTracked = sqliteTable(
  'bm_tracked',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    bmPlayerId: text('bm_player_id').notNull(),
    groupKey: text('group_key').notNull(),
    groupName: text('group_name').notNull(),
    /** letzter bekannter Name */
    name: text('name').notNull(),
    /** ms seit Epoche, `null` = unbekannt */
    lastSeen: integer('last_seen'),
    /** Besitzer (`api_users.id`); 0 = ohne (RCP-0053) */
    ownerId: integer('owner_id').notNull().default(0),
    /** Rust-Server (Relay-ID); leer = ohne (RCP-0053) */
    relayId: text('relay_id').notNull().default(''),
    /** angelegt über: `app` (Gerät eines Nutzers), `cli` (Token der Kommandozeile), `bot` (Liste des Bots vor RCP-0053), `local` (Desktop-App) */
    origin: text('origin').notNull().default('bot'),
    /**
     * angelegt am (ms seit Epoche; Nacharbeit RCP-0053): Verlauf und Summen liefert der Server erst ab dem frühesten
     * sichtbaren Eintrag eines Spielers. 0 = „schon immer“: die Liste des Bots von vor RCP-0053 (und die lokale Liste
     * der Desktop-App); Zeilen mit Besitzer, die vor der Migration entstanden, tragen deren Zeitpunkt.
     */
    createdAt: integer('created_at').notNull().default(0),
  },
  (t) => [
    unique('bm_tracked_owner_relay_player_group_unique').on(t.ownerId, t.relayId, t.bmPlayerId, t.groupKey),
    index('bm_tracked_relay_idx').on(t.relayId, t.ownerId),
  ],
);

/** Zustand: `activeServer` (Relay-ID) und `mainAccount` (Fingerprint). */
export const rustState = sqliteTable('rust_state', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

/**
 * Ereignisprotokoll je Server (RCP-0032, Desktop-App; der Bot nutzt es nicht): Alarme, Team, Geräte, Verbindung, Timer.
 * `data` trägt die strukturierten Angaben zur Art (z. B. wer beim Alarm online war).
 */
export const eventLog = sqliteTable(
  'event_log',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    /** ms seit Epoche */
    at: integer('at').notNull(),
    kind: text('kind').notNull(),
    text: text('text').notNull(),
    data: text('data', { mode: 'json' }).$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [index('event_log_relay_idx').on(t.relayId, t.id)],
);

/** Laufende eigene Timer (RCP-0032, Desktop-App); abgelaufene und abgebrochene Timer werden gelöscht. */
export const timers = sqliteTable('timers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Server, der beim Anlegen aktiv war */
  relayId: text('relay_id').notNull(),
  name: text('name').notNull(),
  /** ms seit Epoche */
  createdAt: integer('created_at').notNull(),
  endsAt: integer('ends_at').notNull(),
  /** Wer ihn angelegt hat: `null` = in der App, sonst der Name aus dem Teamchat */
  by: text('by'),
});

/**
 * Eigene Marker und Zonen der Karte (RCP-0033, Desktop-App; der Bot nutzt sie nicht), je Server und Wipe
 * (`wipe` = Seed, Kartengröße und Wipe-Zeitpunkt): Einträge früherer Wipes bleiben stehen, werden aber nicht gezeigt.
 */
export const mapItems = sqliteTable(
  'map_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    wipe: text('wipe').notNull(),
    /** `marker`, `circle` oder `rect` */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    note: text('note').notNull().default(''),
    /** Schlüssel der festen Palette bzw. Symbolauswahl der App */
    color: text('color').notNull(),
    icon: text('icon').notNull(),
    /** Spielkoordinaten in Metern: Position, Mittelpunkt (Kreis) oder eine Ecke (Rechteck) */
    x: real('x').notNull(),
    y: real('y').notNull(),
    /** Rechteck: gegenüberliegende Ecke */
    x2: real('x2'),
    y2: real('y2'),
    /** Kreis: Radius in Metern */
    radius: real('radius'),
    /** `own` (nur ich) oder `team` (vorgesehen für den Companion-Server) */
    visibility: text('visibility').notNull().default('own'),
    /** ms seit Epoche */
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('map_items_relay_idx').on(t.relayId, t.wipe)],
);

/**
 * Session-Statistik (RCP-0035, Desktop-App; der Bot nutzt sie nicht): ein Eintrag je Server und Wipe
 * (`wipe` = Seed, Kartengröße und Wipe-Zeitpunkt wie bei `map_items`).
 */
export const statsWipes = sqliteTable(
  'stats_wipes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    wipe: text('wipe').notNull(),
    /** Wipe-Zeitpunkt laut Server (ms seit Epoche); 0, wenn unbekannt */
    wipeAt: integer('wipe_at').notNull(),
    mapSize: integer('map_size').notNull(),
    /** Erster und letzter erfasster Team-Stand (ms seit Epoche) */
    firstAt: integer('first_at').notNull(),
    lastAt: integer('last_at').notNull(),
  },
  (t) => [unique('stats_wipes_key').on(t.relayId, t.wipe)],
);

/**
 * Teammitglied in einem Wipe (Schlüssel ist die SteamID). Der Eintrag mit leerer SteamID steht für die App selbst:
 * seine Stunden-Einträge sagen, wann die App Team-Stände erfasst hat (Abdeckung).
 */
export const statsMembers = sqliteTable(
  'stats_members',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    wipeId: integer('wipe_id').notNull(),
    steamId: text('steam_id').notNull(),
    name: text('name').notNull(),
    firstAt: integer('first_at').notNull(),
    lastAt: integer('last_at').notNull(),
    /** `deathTime` und `spawnTime` aus dem letzten Team-Stand (ms seit Epoche; 0: unbekannt) */
    lastDeathAt: integer('last_death_at').notNull().default(0),
    lastSpawnAt: integer('last_spawn_at').notNull().default(0),
    alive: integer('alive', { mode: 'boolean' }).notNull().default(false),
    online: integer('online', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [unique('stats_members_key').on(t.wipeId, t.steamId)],
);

/** Summen je Mitglied und Stunde (`hour` = ms seit Epoche / 3 600 000, abgerundet) */
export const statsBuckets = sqliteTable(
  'stats_buckets',
  {
    memberId: integer('member_id').notNull(),
    hour: integer('hour').notNull(),
    /** Erfasste Zeit: das Mitglied stand in zwei aufeinanderfolgenden Team-Ständen */
    seenMs: integer('seen_ms').notNull().default(0),
    onlineMs: integer('online_ms').notNull().default(0),
    afkMs: integer('afk_ms').notNull().default(0),
    meters: real('meters').notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.memberId, t.hour] })],
);

/** Wegpunkte je Mitglied, ausgedünnt (Spielkoordinaten in ganzen Metern); `brk`: beginnt einen neuen Linienzug */
export const statsTrack = sqliteTable(
  'stats_track',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id').notNull(),
    /** ms seit Epoche */
    at: integer('at').notNull(),
    x: integer('x').notNull(),
    y: integer('y').notNull(),
    brk: integer('brk', { mode: 'boolean' }).notNull().default(false),
  },
  (t) => [index('stats_track_member_idx').on(t.memberId, t.at)],
);

/** Tode je Mitglied; `at` ist `deathTime` des Servers, sonst der Zeitpunkt der Beobachtung */
export const statsDeaths = sqliteTable(
  'stats_deaths',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    memberId: integer('member_id').notNull(),
    at: integer('at').notNull(),
    /** Ort in Spielkoordinaten; `null`, wenn unbekannt */
    x: real('x'),
    y: real('y'),
    /** Dauer des beendeten Lebens (Spawn bis Tod); `null`, wenn unbekannt */
    lifeMs: integer('life_ms'),
  },
  (t) => [unique('stats_deaths_key').on(t.memberId, t.at)],
);

/**
 * Beobachtete Zeiten getrackter Spieler (RCP-0041, Desktop-App): je Spieler und Battlemetrics-Server aneinander
 * anschließende Abschnitte „online“ oder „offline“, nur aus den eigenen Abrufen. Zeiten ohne Abruf fehlen.
 */
export const bmObserved = sqliteTable(
  'bm_observed',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    bmId: text('bm_id').notNull(),
    bmPlayerId: text('bm_player_id').notNull(),
    online: integer('online', { mode: 'boolean' }).notNull(),
    /** ms seit Epoche */
    start: integer('start').notNull(),
    end: integer('end').notNull(),
  },
  (t) => [index('bm_observed_player_idx').on(t.bmPlayerId, t.bmId, t.end)],
);

/**
 * Basen der Desktop-App (RCP-0043): je Server und Wipe ein Name, eine freie Notiz, optional ein eigener
 * Kartenmarker (`map_items.id`) und Verweise auf Geräte (Entity-IDs) und Kameras (Kennungen).
 */
export const bases = sqliteTable(
  'bases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    wipe: text('wipe').notNull(),
    name: text('name').notNull(),
    note: text('note').notNull().default(''),
    /** Eigener Marker der Karte; gibt es ihn nicht mehr, gilt die Basis als nicht verknüpft */
    markerId: integer('marker_id'),
    devices: text('devices', { mode: 'json' }).$type<string[]>().notNull().default([]),
    cameras: text('cameras', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** `own` (nur ich) oder `team` (geteilt am Companion-Server, RCP-0055: dann ist die Zeile ein Anker, siehe `remoteId`) */
    visibility: text('visibility').notNull().default('own'),
    /**
     * RCP-0055: Basis am Companion-Server (`api_bases.id`), wenn diese eigene Basis geteilt ist. Die lokale Zeile ist dann
     * nur noch ein Anker: Name (letzter bekannter), Geräte, Kameras und private Türcodes bleiben hier, Notiz und Marker
     * stehen am Server. `null`: private Basis.
     */
    remoteId: integer('remote_id'),
    /**
     * Nacharbeit RCP-0055: Zugang, zu dem der Anker gehört (Hash aus Adresse des Companion-Servers und angemeldeter
     * SteamID); zugeordnet wird nur bei Gleichheit. `null`: Altzeile vor der Nacharbeit.
     */
    remoteKey: text('remote_key'),
    /** ms seit Epoche */
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
  },
  (t) => [index('bases_relay_idx').on(t.relayId, t.wipe)],
);

/** Türcodes einer Basis (RCP-0043). `code` ist ein Geheimnis: nur hier, nie im Log oder in Meldungen. */
export const baseCodes = sqliteTable(
  'base_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    baseId: integer('base_id')
      .notNull()
      .references(() => bases.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    code: text('code').notNull(),
    /** ms seit Epoche */
    createdAt: integer('created_at').notNull(),
  },
  (t) => [index('base_codes_base_idx').on(t.baseId)],
);

/**
 * Kämpfe aus dem Log des Rust-Clients (RCP-0048, Desktop-App; der Bot nutzt sie nicht): je Zeile des Kampf-Logs
 * zwischen dem Nutzer und einem anderen Spieler ein Treffer. Der Gegner ist nur eine Kennung des Spiels
 * (`player_<Zahl>`), gültig innerhalb einer Verbindung des Clients (`epoch` = deren Beginn, ms seit Epoche).
 */
export const fightHits = sqliteTable(
  'fight_hits',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    /** ms seit Epoche (Zeitstempel der Kopfzeile minus „Sekunden her“) */
    at: integer('at').notNull(),
    epoch: integer('epoch').notNull(),
    /**
     * Kennung des Gegners ohne `player_`; leer bei einem Schuss „durch Deckung“ ohne Ziel; seit RCP-0050 `e:<Bezeichnung
     * des Spiels>` für Fallen, Geschütze und NPCs (früher auch Tiere und Feuer; die zählt die App nicht mehr)
     */
    opponent: text('opponent').notNull(),
    /** `true`: der Nutzer hat getroffen, `false`: er wurde getroffen */
    out: integer('out', { mode: 'boolean' }).notNull(),
    weapon: text('weapon').notNull(),
    ammo: text('ammo').notNull(),
    area: text('area').notNull(),
    /** Meter; `null`, wenn nicht lesbar */
    distance: real('distance'),
    oldHp: real('old_hp').notNull(),
    newHp: real('new_hp').notNull(),
    info: text('info').notNull(),
  },
  (t) => [index('fight_hits_at_idx').on(t.at), index('fight_hits_relay_idx').on(t.relayId, t.at)],
);

/**
 * Eigene Tode aus der Todesmeldung des Client-Logs (RCP-0048). `name` und `steam_id` nennen den Spieler, der den
 * Nutzer getötet hat: Angaben über Dritte, nur hier, nie im Log der App. `opponent` ist dessen Kennung, sobald ein
 * Kampf-Log sie eindeutig zuordnet.
 */
export const fightDeaths = sqliteTable(
  'fight_deaths',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    /** ms seit Epoche (Zeitstempel der Zeile) */
    at: integer('at').notNull(),
    epoch: integer('epoch').notNull(),
    /** `null`: kein Spieler erkannt (dann steht der Text der Meldung in `cause`) */
    name: text('name'),
    steamId: text('steam_id'),
    cause: text('cause'),
    opponent: text('opponent'),
  },
  (t) => [unique('fight_deaths_at').on(t.at), index('fight_deaths_relay_idx').on(t.relayId, t.at)],
);

/** Laufende Nummer je Gegner-Kennung („Unbekannt #n“), je Server fortlaufend (RCP-0048) */
export const fightOpponents = sqliteTable(
  'fight_opponents',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    epoch: integer('epoch').notNull(),
    opponent: text('opponent').notNull(),
    nr: integer('nr').notNull(),
  },
  (t) => [unique('fight_opponents_key').on(t.relayId, t.epoch, t.opponent)],
);

/**
 * Zuweisungen von Hand (RCP-0050, Desktop-App; der Bot nutzt sie nicht): der Nutzer gibt einer Kennung
 * `player_<Zahl>` aus dem Kampf-Log einen Namen. Eine Zeile gilt für ihre Kennung auf ihrem Server im Wipe, in
 * dem sie gesetzt wurde (`wipe_at`, sonst `at`), und nur im Abschnitt zwischen zwei Widersprüchen, in dem `anchor_at`
 * liegt (je Abschnitt höchstens eine).
 * `ref_kind`/`ref_id` verweisen optional auf einen bekannten Gegner (`opponent`: dessen SteamID aus `fight_deaths`)
 * oder einen getrackten Spieler (`tracked`: Battlemetrics-Spieler-ID); eine SteamID wird nie erfunden.
 */
export const fightAssignments = sqliteTable(
  'fight_assignments',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    relayId: text('relay_id').notNull(),
    /** Kennung ohne `player_` */
    opponent: text('opponent').notNull(),
    name: text('name').notNull(),
    refKind: text('ref_kind'),
    refId: text('ref_id'),
    /** Zeitpunkt des Kampfes, an dem zugewiesen wurde (ms seit Epoche) */
    anchorAt: integer('anchor_at').notNull(),
    /** Wipe-Zeit des Servers beim Zuweisen; `null`: damals unbekannt */
    wipeAt: integer('wipe_at'),
    /** Zeitpunkt der Zuweisung (ms seit Epoche) */
    at: integer('at').notNull(),
  },
  (t) => [index('fight_assignments_relay_idx').on(t.relayId, t.opponent)],
);

/**
 * Geräte-Token der API des Servers (RCP-0051, Bot): nur der SHA-256 des Tokens (hex), nie das Token selbst.
 * Widerrufene Token bleiben mit `revokedAt` stehen; Namen sind unter den nicht widerrufenen eindeutig.
 */
export const apiTokens = sqliteTable('api_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  hash: text('hash').notNull().unique(),
  /** ms seit Epoche */
  createdAt: integer('created_at').notNull(),
  lastUsed: integer('last_used'),
  revokedAt: integer('revoked_at'),
  /** Nutzer des Geräts (`api_users.id`, RCP-0052); `null`: Token von der Kommandozeile (RCP-0051) */
  userId: integer('user_id'),
});

/**
 * Per Steam angemeldete, zugelassene Nutzer des Companion-Servers (RCP-0052, Bot; RCP-0060: Zulassung über das Team).
 * `steamId` ist die von Steam bestätigte SteamID64 des Nutzers selbst.
 */
export const apiUsers = sqliteTable('api_users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  steamId: text('steam_id').notNull().unique(),
  /** zugelassen am (ms seit Epoche) */
  admittedAt: integer('admitted_at').notNull(),
  /** zuletzt gesehen: Anmeldung, Anfrage eines Geräts (höchstens einmal je Minute geschrieben) */
  lastSeen: integer('last_seen'),
  /** gesperrt seit; `null`: nicht gesperrt */
  blockedAt: integer('blocked_at'),
  /**
   * zugelassen durch (Nacharbeit RCP-0053): `code` früher mit Beitrittscode (RCP-0052, nur Bestand), `main` als
   * Haupt-Account des Bots, `revoked` früherer Haupt-Account (braucht bei der nächsten Anmeldung eine Zulassung),
   * `operator` als Betreiber (RCP-0057: `RC_API_OPERATORS` oder `user operator`); RCP-0060: `team` über das Team im
   * Spiel, `first` erster Nutzer (zugleich Betreiber). Der Standard `code` bleibt für Bestandszeilen.
   */
  admittedBy: text('admitted_by').notNull().default('code'),
  /**
   * Betreiber (RCP-0057): darf den Server einrichten (`/api/v1/setup…`). Gesetzt über `user operator <SteamID>` oder
   * `RC_API_OPERATORS`; zugelassen sind Betreiber dann mit `admitted_by = 'operator'` (nie durch den Haupt-Account).
   */
  operator: integer('operator', { mode: 'boolean' }).notNull().default(false),
});

/**
 * Letzte Team-Meldung je Nutzer und Rust-Server (RCP-0052, Bot). `members` enthält die SteamIDs aller gemeldeten
 * Mitglieder nur als HMAC-SHA-256 (hex) mit dem Schlüssel des Servers (`team.key` im Datenordner), nie im Klartext;
 * Namen fremder Mitglieder stehen nirgends, nur der eigene Name des Meldenden (`selfName`).
 */
export const apiTeamReports = sqliteTable(
  'api_team_reports',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    relayId: text('relay_id').notNull(),
    serverName: text('server_name').notNull(),
    /** ms seit Epoche */
    reportedAt: integer('reported_at').notNull(),
    members: text('members', { mode: 'json' }).$type<string[]>().notNull(),
    /** HMAC des Leaders; `null`: kein Leader gemeldet */
    leader: text('leader'),
    selfName: text('self_name').notNull(),
  },
  (t) => [unique().on(t.userId, t.relayId), index('api_team_reports_relay_idx').on(t.relayId)],
);

/**
 * Im Team geteilte Marker und Zonen der Karte am Companion-Server (RCP-0054, Bot): je Besitzer (`api_users.id`),
 * Rust-Server (Relay-ID) und Wipe-Kennung (`Seed:Größe:Wipe-Zeit`, von der App gemeldet). `id` wird nie wieder
 * vergeben (AUTOINCREMENT): Basen (RCP-0055) können sich dauerhaft auf einen Eintrag beziehen. `note` ist Freitext
 * des Teams und steht nie im Log.
 */
export const apiMapItems = sqliteTable(
  'api_map_items',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: integer('owner_id').notNull(),
    relayId: text('relay_id').notNull(),
    wipe: text('wipe').notNull(),
    /** `marker`, `circle` oder `rect` */
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    note: text('note').notNull().default(''),
    color: text('color').notNull(),
    icon: text('icon').notNull(),
    /** Spielkoordinaten in Metern wie `map_items` */
    x: real('x').notNull(),
    y: real('y').notNull(),
    x2: real('x2'),
    y2: real('y2'),
    radius: real('radius'),
    /** ms seit Epoche */
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /** Nutzer der letzten Änderung (`api_users.id`) */
    updatedBy: integer('updated_by').notNull(),
  },
  (t) => [
    index('api_map_items_relay_idx').on(t.relayId, t.wipe),
    index('api_map_items_owner_idx').on(t.ownerId, t.relayId),
  ],
);

/**
 * Zuletzt gemeldete Wipe-Kennung je Nutzer und Rust-Server (RCP-0054, Bot): `since` = seit wann sie gilt, `seenAt` =
 * letzter Abruf. Grundlage für das Aufräumen eigener Einträge früherer Wipes (nie die anderer Nutzer).
 */
export const apiMapWipes = sqliteTable(
  'api_map_wipes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    userId: integer('user_id').notNull(),
    relayId: text('relay_id').notNull(),
    wipe: text('wipe').notNull(),
    since: integer('since').notNull(),
    seenAt: integer('seen_at').notNull(),
    /**
     * Nacharbeit RCP-0055: erste Meldung dieser Kennung über die Basen (nicht über die Karte); erst eine zweite Meldung
     * mindestens 60 s später bestätigt den Wipe für das Löschen geteilter Codes früherer Wipes. `null`: noch keine.
     */
    basesFirst: integer('bases_first'),
  },
  (t) => [unique().on(t.userId, t.relayId)],
);

/**
 * Im Team geteilte Basen am Companion-Server (RCP-0055, Bot): je Besitzer (`api_users.id`), Rust-Server und
 * Wipe-Kennung wie `api_map_items`. `note` ist Freitext des Teams und steht nie im Log. `markerId` verweist auf einen
 * geteilten Karteneintrag (`api_map_items.id`, nie wieder vergeben); fehlt er oder ist er unsichtbar, gilt die Basis
 * als nicht verknüpft.
 */
export const apiBases = sqliteTable(
  'api_bases',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    ownerId: integer('owner_id').notNull(),
    relayId: text('relay_id').notNull(),
    wipe: text('wipe').notNull(),
    name: text('name').notNull(),
    note: text('note').notNull().default(''),
    markerId: integer('marker_id'),
    /** ms seit Epoche */
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    /** Nutzer der letzten Änderung (`api_users.id`) */
    updatedBy: integer('updated_by').notNull(),
  },
  (t) => [index('api_bases_relay_idx').on(t.relayId, t.wipe), index('api_bases_owner_idx').on(t.ownerId, t.relayId)],
);

/**
 * Geteilte Türcodes einer geteilten Basis (RCP-0055, Bot). Der Code steht nur verschlüsselt in `secret`
 * (AES-256-GCM: Nonce 12 Byte, Prüfwert 16 Byte, Geheimtext; zusätzliche Daten binden an Code-ID und Basis-ID), der
 * Schlüssel liegt in einer eigenen Datei (`codes.key`), nie in der Datenbank. Nie im Log, nie in einer Listenantwort.
 */
export const apiBaseCodes = sqliteTable(
  'api_base_codes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    baseId: integer('base_id')
      .notNull()
      .references(() => apiBases.id, { onDelete: 'cascade' }),
    label: text('label').notNull(),
    secret: blob('secret', { mode: 'buffer' }).notNull(),
    /** ms seit Epoche */
    createdAt: integer('created_at').notNull(),
    updatedAt: integer('updated_at').notNull(),
    updatedBy: integer('updated_by').notNull(),
  },
  (t) => [index('api_base_codes_base_idx').on(t.baseId)],
);

/** Abrufe geteilter Türcodes im Klartext (RCP-0055, Bot): wer, wann, welcher Code; nie der Code. Je Code die letzten 20. */
export const apiBaseCodeViews = sqliteTable(
  'api_base_code_views',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    codeId: integer('code_id')
      .notNull()
      .references(() => apiBaseCodes.id, { onDelete: 'cascade' }),
    userId: integer('user_id').notNull(),
    /** ms seit Epoche */
    at: integer('at').notNull(),
  },
  (t) => [index('api_base_code_views_code_idx').on(t.codeId)],
);
