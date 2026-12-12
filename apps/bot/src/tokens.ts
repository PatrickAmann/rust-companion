// Geräte-Token der API (RCP-0051): anlegen, auflisten, widerrufen, prüfen. Gespeichert wird nur der SHA-256 des
// Tokens; das Token selbst steht nur einmal in der Ausgabe von `token add`, nie im Log und nie in der Datenbank.
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, mkdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { openDb, type Db } from '@rust-companion/core/db/index.js';
import { apiTokens } from '@rust-companion/core/db/schema.js';

/** Name eines Geräte-Tokens: steht im Log, deshalb nur einfache Zeichen */
export const TOKEN_NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
const TOKEN_PREFIX = 'rc_';
/** „zuletzt benutzt“ höchstens so oft schreiben */
const TOUCH_MS = 60_000;

export interface TokenInfo {
  name: string;
  createdAt: number;
  lastUsed: number | null;
  revokedAt: number | null;
}

export interface TokenStore {
  /** Legt ein Token an; liefert es genau hier im Klartext */
  add(name: string): { ok: true; token: string } | { ok: false; text: string };
  list(): TokenInfo[];
  /** Widerruft das nicht widerrufene Token dieses Namens */
  revoke(name: string): boolean;
  /**
   * Prüft ein vorgelegtes Token gegen alle nicht widerrufenen, immer mit derselben Arbeit (Hash, Vergleich in
   * konstanter Zeit mit jedem gespeicherten Hash, kein frühes Ende). Liefert den Namen oder `undefined`.
   */
  verify(presented: string): { id: number; name: string } | undefined;
}

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest();

export function createTokenStore(db: Db, now: () => number = Date.now): TokenStore {
  const lastTouch = new Map<number, number>();
  const active = () => db.select().from(apiTokens).where(isNull(apiTokens.revokedAt)).orderBy(asc(apiTokens.id)).all();

  return {
    add(name) {
      if (!TOKEN_NAME_RE.test(name)) {
        return { ok: false, text: 'Name: 1 bis 32 Zeichen aus Buchstaben, Ziffern, „.“, „_“ und „-“' };
      }
      if (active().some((t) => t.name === name)) {
        return { ok: false, text: `Ein Token mit dem Namen „${name}“ gibt es schon (vorher widerrufen)` };
      }
      const token = TOKEN_PREFIX + randomBytes(32).toString('base64url');
      db.insert(apiTokens)
        .values({ name, hash: sha256(token).toString('hex'), createdAt: now() })
        .run();
      return { ok: true, token };
    },

    list() {
      return db
        .select({
          name: apiTokens.name,
          createdAt: apiTokens.createdAt,
          lastUsed: apiTokens.lastUsed,
          revokedAt: apiTokens.revokedAt,
        })
        .from(apiTokens)
        .orderBy(asc(apiTokens.id))
        .all();
    },

    revoke(name) {
      const done = db
        .update(apiTokens)
        .set({ revokedAt: now() })
        .where(and(eq(apiTokens.name, name), isNull(apiTokens.revokedAt)))
        .run();
      return done.changes > 0;
    },

    verify(presented) {
      // jede Anfrage liest die Tabelle neu: ein Widerruf von der Kommandozeile gilt ab der nächsten Anfrage
      const digest = sha256(presented);
      let found: { id: number; name: string } | undefined;
      for (const row of active()) {
        const stored = Buffer.from(row.hash, 'hex');
        const same = stored.length === digest.length && timingSafeEqual(stored, digest);
        if (same && !found) found = { id: row.id, name: row.name };
      }
      if (found) {
        const t = now();
        const last = lastTouch.get(found.id);
        if (last === undefined || t - last >= TOUCH_MS || t < last) {
          lastTouch.set(found.id, t);
          db.update(apiTokens).set({ lastUsed: t }).where(eq(apiTokens.id, found.id)).run();
        }
      }
      return found;
    },
  };
}

const USAGE = [
  'Aufruf:',
  '  node dist/main.js token add <Name>     legt ein Geräte-Token an und zeigt es einmal',
  '  node dist/main.js token list           listet die Token (ohne Token selbst)',
  '  node dist/main.js token revoke <Name>  widerruft ein Token',
  'Datenordner: RC_DATA_DIR',
].join('\n');

const iso = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z'));

/**
 * Kommandozeile `token add|list|revoke` gegen eine offene Datenbank. `out` bekommt bei `add` nur das Token (eine
 * Zeile, für Skripte) und bei `list` die Tabelle, `err` alle Hinweise. Liefert den Exit-Code: 0 ok, 1 Fehler, 2 Aufruf falsch.
 */
export function runTokenCli(
  args: string[],
  store: TokenStore,
  out: (line: string) => void,
  err: (line: string) => void,
): number {
  const [command, name, ...rest] = args;
  if (command === 'add' && name !== undefined && rest.length === 0) {
    const r = store.add(name);
    if (!r.ok) {
      err(r.text);
      return 1;
    }
    err(`Token „${name}“ angelegt. Es wird nur jetzt angezeigt; gespeichert ist nur sein Hash:`);
    out(r.token);
    return 0;
  }
  if (command === 'list' && name === undefined) {
    const rows = store.list();
    if (rows.length === 0) {
      err('keine Token');
      return 0;
    }
    out(['Name', 'angelegt', 'zuletzt benutzt', 'Status'].join('\t'));
    for (const r of rows) {
      const status = r.revokedAt === null ? 'aktiv' : `widerrufen ${iso(r.revokedAt)}`;
      out([r.name, iso(r.createdAt), iso(r.lastUsed), status].join('\t'));
    }
    return 0;
  }
  if (command === 'revoke' && name !== undefined && rest.length === 0) {
    if (!store.revoke(name)) {
      err(`Kein aktives Token „${name}“`);
      return 1;
    }
    err(`Token „${name}“ widerrufen`);
    return 0;
  }
  err(USAGE);
  return 2;
}

/**
 * `node dist/main.js token …`: öffnet die Datenbank im Datenordner `RC_DATA_DIR` (ohne Piscord, ohne den Dienst zu
 * starten; läuft der Dienst, gilt die Änderung ab seiner nächsten Anfrage). Liefert den Exit-Code.
 */
export function tokenCommand(
  args: string[],
  env: NodeJS.ProcessEnv,
  out: (line: string) => void,
  err: (line: string) => void,
): number {
  const dataDir = env.RC_DATA_DIR?.trim();
  if (!dataDir) {
    err('Konfigurationsfehler: RC_DATA_DIR fehlt (Datenordner mit rust-companion.sqlite)');
    return 2;
  }
  try {
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    chmodSync(dataDir, 0o700);
  } catch (e) {
    err(`Konfigurationsfehler: RC_DATA_DIR "${dataDir}" ist nicht nutzbar: ${(e as Error).message}`);
    return 2;
  }
  // als anderer Benutzer (etwa root) angelegte Dateien der Datenbank könnte der Dienst nicht mehr öffnen
  const uid = process.getuid?.();
  if (uid !== undefined && statSync(dataDir).uid !== uid) {
    err(
      `Konfigurationsfehler: RC_DATA_DIR "${dataDir}" gehört einem anderen Benutzer; bitte als dessen Besitzer ausführen (z. B. sudo -u rust-companion …)`,
    );
    return 2;
  }
  const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
  try {
    return runTokenCli(args, createTokenStore(db), out, err);
  } finally {
    db.$client.close();
  }
}
