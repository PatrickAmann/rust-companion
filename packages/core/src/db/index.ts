import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import * as schema from './schema.js';

export type Db = BetterSQLite3Database<typeof schema> & { $client: Database.Database };

// src/db/index.ts und dist/db/index.js liegen gleich tief: ../../drizzle
const defaultMigrationsFolder = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../drizzle');

/**
 * Öffnet (oder legt an) die SQLite-Datenbank im WAL-Modus und wendet offene Migrationen an.
 * `migrationsFolder`: nur nötig, wenn der Kern gebündelt läuft und `drizzle/` nicht neben ihm liegt (Desktop-App).
 */
export function openDb(file: string, opts: { migrationsFolder?: string } = {}): Db {
  const sqlite = new Database(file);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('synchronous = NORMAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.pragma('busy_timeout = 5000');
  const db = drizzle(sqlite, { schema }) as Db;
  migrate(db, { migrationsFolder: opts.migrationsFolder ?? defaultMigrationsFolder });
  return db;
}

export { schema };
