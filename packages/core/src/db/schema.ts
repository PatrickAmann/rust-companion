// Neue Tabellen kommen mit den Specs, die sie brauchen. Danach `pnpm db:generate` und die Migration in drizzle/ einchecken.
import { index, integer, primaryKey, real, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';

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

/** Getrackte Spieler je Gruppe (Battlemetrics-Spieler-ID); `groupKey` ist der Gruppenname in Kleinbuchstaben. */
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
  },
  (t) => [unique().on(t.bmPlayerId, t.groupKey)],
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
