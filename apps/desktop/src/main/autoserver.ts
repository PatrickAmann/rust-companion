// Aktiven Server automatisch erkennen (RCP-0037): folgt dem Log des Rust-Clients und ordnet die Adresse, auf die der
// Client verbindet, über dessen gespeicherte Serverliste einem gekoppelten Server zu. Liest nur, und nur wenn die
// Einstellung an ist. Aus den Dateien des Clients verlässt nichts dieses Modul außer der Wahl eines gekoppelten
// Servers und dem Zeitpunkt „zuletzt gespielt“.
import type { Log } from '@rust-companion/core/log.js';
import type { AutoServerResult, AutoServerState } from '../shared/api.js';
import {
  addressKey,
  checkRustDir,
  createLogTail,
  DIR_INPUT_MAX,
  findRustDir,
  isRustDir,
  LOG_FILE,
  MENU_MAX_BYTES,
  menuDataFile,
  normalizeName,
  parseMenuData,
  type Address,
  type ClientEnv,
  type ClientFiles,
  type LogTail,
  type MenuData,
} from './rustclient.js';
import type { Store } from './settings.js';

/** Takt, in dem der Hauptprozess `tick()` ruft */
export const AUTO_TICK_MS = 10_000;
/** Beim ersten Lesen zählt die letzte Verbindung nur, wenn das Log so frisch ist */
export const FRESH_MS = 15 * 60_000;
/** Ohne gefundenen Ordner sucht die App höchstens so oft neu */
export const SEARCH_RETRY_MS = 5 * 60_000;
/** „Zuletzt gespielt“ sieht höchstens so oft nach, ob sich die Serverliste des Clients geändert hat */
export const MENU_CHECK_MS = 60_000;
/** So lange versucht die App eine nicht zugeordnete Adresse erneut, wenn sich die Serverliste des Clients ändert */
export const PENDING_MS = 60_000;
const KEY = 'desktopAutoServer';

interface Prefs {
  enabled: boolean;
  /** von Hand eingetragener Rust-Ordner; leer: suchen */
  rustDir: string;
  /**
   * Kennung der letzten Verbindung aus dem Log, die die App schon bewertet hat (gekürzter Hash, siehe `LogRead.id`).
   * Dieselbe Zeile wird nie zweimal angewendet, auch nicht nach einem Neustart: ein Wechsel von Hand bleibt.
   */
  seen: string;
}

function cleanPrefs(raw: unknown): Prefs {
  const o = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    // Standard aus: die Funktion liest Dateien außerhalb des Datenordners
    enabled: o.enabled === true,
    rustDir: typeof o.rustDir === 'string' && o.rustDir.length <= DIR_INPUT_MAX ? o.rustDir : '',
    seen: typeof o.seen === 'string' && /^[0-9a-f]{16}$/.test(o.seen) ? o.seen : '',
  };
}

export interface PairedServer {
  relayId: string;
  name: string;
  active: boolean;
}

export interface AutoServer {
  state(): AutoServerState;
  /** Übernimmt `enabled` (Wahrheitswert) und `rustDir` (Text, leer = suchen); ein eingetragener Ordner wird geprüft */
  set(patch: unknown): Promise<AutoServerResult>;
  /**
   * Sieht nach neuen Verbindungen des Clients; ohne Wirkung und ohne Dateizugriff, solange die Einstellung aus ist.
   * Läuft noch ein Takt (langsames Laufwerk), geschieht nichts. Wirft nie.
   */
  tick(): Promise<void>;
  /**
   * „Zuletzt gespielt“ je gekoppeltem Server (Relay-ID → ms seit Epoche) aus dem letzten gelesenen Stand der
   * Serverliste; ohne Dateizugriff. Leer, solange die Einstellung aus ist.
   */
  lastPlayed(): Map<string, number>;
}

/**
 * Welcher gekoppelte Server gehört zu dieser Adresse? Nur bei genau einem Treffer: alle Einträge des Clients mit der
 * Adresse tragen denselben Namen, kein Eintrag mit diesem Namen hat eine andere oder keine verwertbare Adresse, die
 * Liste ist vollständig gelesen, und genau ein gekoppelter Server heißt so.
 */
export function matchServer(addr: Address, menu: MenuData, paired: PairedServer[]): PairedServer | undefined {
  if (menu.truncated) return undefined;
  const key = addressKey(addr);
  const names = new Set(menu.saved.filter((s) => addressKey(s.address) === key).map((s) => normalizeName(s.name)));
  if (names.size !== 1) return undefined;
  const name = [...names][0]!;
  if (!name) return undefined;
  if (menu.saved.some((s) => normalizeName(s.name) === name && addressKey(s.address) !== key)) return undefined;
  if (menu.orphans.some((o) => normalizeName(o) === name)) return undefined;
  const hits = paired.filter((p) => normalizeName(p.name) === name);
  return hits.length === 1 ? hits[0] : undefined;
}

/** „Zuletzt gespielt“ über dieselbe Zuordnung: Name bei den gekoppelten Servern und beim Client je eindeutig */
export function lastPlayedBy(menu: MenuData, paired: PairedServer[]): Map<string, number> {
  const out = new Map<string, number>();
  if (menu.truncated) return out;
  for (const p of paired) {
    const name = normalizeName(p.name);
    if (!name || paired.filter((q) => normalizeName(q.name) === name).length !== 1) continue;
    if (menu.orphans.some((o) => normalizeName(o) === name)) continue;
    const entries = menu.saved.filter((s) => normalizeName(s.name) === name);
    if (new Set(entries.map((s) => addressKey(s.address))).size !== 1) continue;
    const at = Math.max(...entries.map((s) => s.lastConnected ?? 0));
    if (at > 0) out.set(p.relayId, at);
  }
  return out;
}

export function createAutoServer(opts: {
  store: Store;
  files: ClientFiles;
  env: ClientEnv;
  now: () => number;
  /** Gekoppelte Server */
  servers: () => PairedServer[];
  /** Macht den Server zum aktiven; `false`, wenn das nicht ging */
  activate: (relayId: string) => boolean;
  /** Ein Server wurde automatisch zum aktiven gemacht */
  onDetected: (relayId: string, name: string) => void;
  onChange: () => void;
  log?: Log;
}): AutoServer {
  const { store, files, env, now } = opts;
  const sep = env.platform === 'win32' ? '\\' : '/';
  let prefs = cleanPrefs(store.read<unknown>(KEY, {}));
  let status: AutoServerState['status'] = prefs.enabled ? 'no-folder' : 'off';
  /** Ergebnis der Suche nach dem Rust-Ordner (ohne eingetragenen Ordner) */
  let searched: { dir: string | undefined; at: number } | undefined;
  let dir: string | undefined;
  let tail: { file: string; tail: LogTail } | undefined;
  let menu: { size: number; mtimeMs: number; data: MenuData; checkedAt: number } | undefined;
  /** Zählt jedes neue Einlesen der Serverliste (auch ihr Verschwinden) */
  let menuVersion = 0;
  /** Adresse der letzten Verbindung, die sich noch nicht zuordnen ließ */
  let pending: { addr: Address; until: number; tried: number } | undefined;
  /** Ein Takt läuft noch */
  let ticking = false;
  /** Der letzte Takt ist gescheitert (dann nur eine Log-Zeile, bis wieder einer gelingt) */
  let failing = false;
  /** Takte und Änderungen laufen nacheinander, nie gleichzeitig */
  let queue: Promise<unknown> = Promise.resolve();
  const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
    const p = queue.then(fn, fn);
    queue = p.catch(() => undefined);
    return p;
  };
  const save = () => store.write(KEY, prefs);
  const notify = () => {
    try {
      opts.onChange();
    } catch {
      // die Oberfläche erfährt es beim nächsten Abruf
    }
  };

  async function rustDir(): Promise<string | undefined> {
    if (prefs.rustDir) return (await isRustDir(files, prefs.rustDir, env.platform)) ? prefs.rustDir : undefined;
    const t = now();
    if (searched && (searched.dir !== undefined || t - searched.at < SEARCH_RETRY_MS)) return searched.dir;
    searched = { dir: await findRustDir(files, env), at: t };
    return searched.dir;
  }

  /** Serverliste des Clients; liest nur neu, wenn sich Größe oder Änderungszeit geändert haben */
  async function savedServers(maxAge: number): Promise<MenuData | undefined> {
    const t = now();
    if (menu && t - menu.checkedAt < maxAge) return menu.data;
    const file = menuDataFile(env);
    const s = file === undefined ? undefined : await files.stat(file);
    if (file === undefined || !s || s.dir) {
      if (menu) menuVersion++;
      menu = undefined;
      return undefined;
    }
    if (menu && menu.size === s.size && menu.mtimeMs === s.mtimeMs) {
      menu.checkedAt = t;
      return menu.data;
    }
    const text = s.size > MENU_MAX_BYTES ? '' : (await files.read(file, 0, s.size))?.toString('utf8');
    // gesperrt: beim alten Stand bleiben und beim nächsten Mal neu versuchen
    if (text === undefined) return menu?.data;
    menu = { size: s.size, mtimeMs: s.mtimeMs, data: parseMenuData(text, t), checkedAt: t };
    menuVersion++;
    return menu.data;
  }

  /** Ordnet die offene Adresse zu, wenn es etwas Neues gibt; sie bleibt offen, bis es gelingt oder die Frist endet */
  async function resolve(): Promise<void> {
    if (!pending) return;
    if (now() > pending.until) return void (pending = undefined);
    const data = await savedServers(0);
    if (!data || pending.tried === menuVersion) return;
    pending.tried = menuVersion;
    const hit = matchServer(pending.addr, data, opts.servers());
    if (!hit) return;
    pending = undefined;
    if (!hit.active && opts.activate(hit.relayId)) opts.onDetected(hit.relayId, hit.name);
  }

  async function runTick(): Promise<void> {
    if (!prefs.enabled) return;
    const before = status;
    const beforeDir = dir;
    try {
      dir = await rustDir();
      if (!dir) {
        status = 'no-folder';
        tail = undefined;
        return;
      }
      const file = `${dir.replace(/[\\/]+$/, '')}${sep}${LOG_FILE}`;
      if (tail?.file !== file) tail = { file, tail: createLogTail(files, file) };
      const read = await tail.tail.poll();
      if (!read) {
        status = 'no-log';
        // der gefundene Ordner kann verschwunden sein: beim nächsten Takt neu suchen
        if (!prefs.rustDir && !(await isRustDir(files, dir, env.platform))) searched = undefined;
        return;
      }
      status = (await savedServers(MENU_CHECK_MS)) ? 'ok' : 'no-menu';
      const last = read.connects.at(-1);
      // dieselbe Zeile nie zweimal: nach Neustart, geänderter Einstellung oder einem Lesefehler liest die App das
      // Log von vorn und sähe sonst eine alte Verbindung als neu
      if (last && read.id && read.id !== prefs.seen) {
        prefs = { ...prefs, seen: read.id };
        save();
        // alter Stand beim ersten Lesen: das Spiel lief irgendwann, sagt aber nichts über jetzt
        if (!(read.first && now() - read.mtimeMs > FRESH_MS)) {
          pending = { addr: last, until: now() + PENDING_MS, tried: -1 };
        }
      }
      await resolve();
      failing = false;
    } catch (e) {
      // ohne Pfad und ohne Inhalt: nur die Art des Fehlers, und nur einmal, bis wieder ein Takt gelingt
      if (!failing)
        opts.log?.('app', `Erkennung des Servers fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
      failing = true;
    } finally {
      if (status !== before || dir !== beforeDir) notify();
    }
  }

  const state = (): AutoServerState => ({
    enabled: prefs.enabled,
    rustDir: prefs.rustDir,
    found: prefs.enabled ? (dir ?? null) : null,
    status: prefs.enabled ? status : 'off',
  });

  return {
    state,
    set: (patch) =>
      enqueue(async (): Promise<AutoServerResult> => {
        const o = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
        const next = { ...prefs };
        if (typeof o.enabled === 'boolean') next.enabled = o.enabled;
        if (typeof o.rustDir === 'string') {
          if (o.rustDir.trim() === '') next.rustDir = '';
          else {
            const checked = await checkRustDir(files, o.rustDir, env.platform).catch(() => ({
              ok: false as const,
              text: 'Der Ordner lässt sich gerade nicht prüfen.',
            }));
            if (!checked.ok) return checked;
            next.rustDir = checked.dir;
          }
        }
        const changed = next.enabled !== prefs.enabled || next.rustDir !== prefs.rustDir;
        prefs = next;
        if (changed) {
          save();
          // von vorn: anderer Ordner oder gerade eingeschaltet (die gemerkte Kennung bleibt)
          tail = undefined;
          searched = undefined;
          menu = undefined;
          pending = undefined;
          dir = undefined;
          status = prefs.enabled ? 'no-folder' : 'off';
          await runTick();
          notify();
        }
        return { ok: true, state: state() };
      }),
    tick() {
      if (ticking || !prefs.enabled) return Promise.resolve();
      ticking = true;
      return enqueue(runTick).finally(() => void (ticking = false));
    },
    lastPlayed() {
      if (!prefs.enabled || !menu) return new Map();
      return lastPlayedBy(menu.data, opts.servers());
    },
  };
}
