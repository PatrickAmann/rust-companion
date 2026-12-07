// Neue Tabellen kommen mit den Specs, die sie brauchen. Danach `pnpm db:generate` und die Migration in drizzle/ einchecken.
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core';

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
});

/** Ausdrückliche Kanalzuordnung je Rolle (Rolle -> Piscord-Kanal-ID); höchstens ein Kanal je Rolle. */
export const channelRoles = sqliteTable('channel_roles', {
  role: text('role').primaryKey(),
  channelId: integer('channel_id').notNull(),
});
