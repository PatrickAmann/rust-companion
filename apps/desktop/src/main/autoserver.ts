// Aktiven Server automatisch erkennen (RCP-0037): folgt dem Log des Rust-Clients und ordnet die Adresse, auf die der
// Client verbindet, über dessen gespeicherte Serverliste einem gekoppelten Server zu. Liest nur, und nur wenn die
// Einstellung an ist. Aus den Dateien des Clients verlässt nichts dieses Modul außer der Wahl eines gekoppelten
// Servers und dem Zeitpunkt „zuletzt gespielt“. Seit RCP-0048 ist dieses Modul der eine Leser des Logs für zwei
// Abnehmer: die Server-Erkennung hier und die Ansicht „Kämpfe“ (`fights.ts`), die Todesmeldungen und Kampf-Logs über
// `opts.fights.feed` bekommt. Hauptschalter `enabled` („Log des Rust-Clients lesen“), darunter `detect` und `fights`.
import type { Log } from '@rust-companion/core/log.js';
import type { AutoServerResult, AutoServerState, RustDirPickResult } from '../shared/api.js';
import {
  addressKey,
  checkRustDir,
  createLogTail,
  DIR_INPUT_MAX,
  findRustDir,
  isLocalPath,
  isRustDir,
  LOG_FILE,
  MENU_MAX_BYTES,
  menuDataFile,
  normalizeName,
  parseMenuData,
  type Address,
  type ClientEnv,
  type ClientFiles,
  type LogRead,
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
  /** Hauptschalter „Log des Rust-Clients lesen“ */
  enabled: boolean;
  /** „Aktiven Server automatisch erkennen“; nur mit `enabled` */
  detect: boolean;
  /** „Kämpfe auswerten“ (RCP-0048); nur mit `enabled` */
  fights: boolean;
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
    // wer RCP-0037 schon eingeschaltet hatte (Eintrag ohne diese Felder), behält die Erkennung
    detect: o.detect !== false,
    // „Kämpfe auswerten“ schaltet der Nutzer selbst ein, auch nach einem Update
    fights: o.fights === true,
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
  /**
   * Übernimmt `enabled`, `detect`, `fights` (Wahrheitswerte) und `rustDir` (Text, leer = suchen); ein eingetragener
   * Ordner wird geprüft
   */
  set(patch: unknown): Promise<AutoServerResult>;
  /**
   * „Ordner wählen …“ (RCP-0048): öffnet die Ordnerauswahl und übernimmt den gewählten Ordner nach derselben Prüfung
   * wie `set`. Nie zwei Dialoge zugleich; Abbrechen ändert nichts. Geht auch bei ausgeschalteter Einstellung.
   */
  choose(): Promise<RustDirPickResult>;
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
  /**
   * Abnehmer für die Ansicht „Kämpfe“ (RCP-0048): bekommt nur bei eingeschaltetem „Kämpfe auswerten“ jeden
   * Durchgang des Lesers. `relayOf` ordnet eine Adresse über die Serverliste des Clients einem gekoppelten Server zu
   * (nur mit eingeschalteter Erkennung, sonst `undefined`).
   */
  /** Ordnerauswahl des Systems; `undefined`: abgebrochen. Ohne Angabe lehnt `choose` ab */
  pickFolder?: (start: string | undefined) => Promise<string | undefined>;
  fights?: { feed(read: LogRead, relayOf: (addr: Address) => string | undefined): void };
  log?: Log;
}): AutoServer {
  const { store, files, env, now } = opts;
  const sep = env.platform === 'win32' ? '\\' : '/';
  let prefs = cleanPrefs(store.read<unknown>(KEY, {}));
  /** Liest die App das Log überhaupt (Hauptschalter und mindestens ein Zweck)? */
  const reading = () => prefs.enabled && (prefs.detect || wantFights());
  const wantFights = () => prefs.enabled && prefs.fights && !!opts.fights;
  let status: AutoServerState['status'] = reading() ? 'no-folder' : 'off';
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
    if (!reading()) return;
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
      if (tail?.file !== file) tail = { file, tail: createLogTail(files, file, { entries: wantFights }) };
      const read = await tail.tail.poll();
      if (!read) {
        status = 'no-log';
        // der gefundene Ordner kann verschwunden sein: beim nächsten Takt neu suchen
        if (!prefs.rustDir && !(await isRustDir(files, dir, env.platform))) searched = undefined;
        return;
      }
      // die Serverliste des Clients liest die App nur für die Erkennung
      status = !prefs.detect || (await savedServers(MENU_CHECK_MS)) ? 'ok' : 'no-menu';
      const last = prefs.detect ? read.connects.at(-1) : undefined;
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
      if (read.entries && wantFights()) {
        const data = prefs.detect ? menu?.data : undefined;
        opts.fights?.feed(read, (addr) => (data ? matchServer(addr, data, opts.servers())?.relayId : undefined));
      }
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
    detect: prefs.detect,
    fights: prefs.fights,
    rustDir: prefs.rustDir,
    found: reading() ? (dir ?? null) : null,
    status: reading() ? status : 'off',
  });

  /** Die Ordnerauswahl ist offen */
  let picking = false;
  const WRONG_DIR =
    'Das ist nicht der Ordner des Rust-Clients. Bitte den Ordner „Rust“ wählen, der RustClient.exe enthält (meist …\\steamapps\\common\\Rust).';

  /**
   * Der Rust-Ordner zum gewählten Ordner: er selbst, sonst (versehentlich Steam, eine Bibliothek, `steamapps` oder
   * `common` gewählt) der eine feste Ort darunter, sonst (Unterordner von Rust gewählt) höchstens drei Ebenen darüber.
   * Je Kandidat nur die Prüfung von `checkRustDir`, kein Durchsuchen.
   */
  async function rustDirNear(picked: string): Promise<{ dir: string; moved: boolean } | { text: string }> {
    const exact = await checkRustDir(files, picked, env.platform);
    if (exact.ok) return { dir: exact.dir, moved: false };
    // Netzwerkpfad oder kein gültiger Pfad: dieselbe Meldung wie beim Textfeld, kein weiterer Zugriff
    if (!isLocalPath(picked.trim(), env.platform)) return { text: exact.text };
    const base = picked.trim().replace(/[\\/]+$/, '');
    const below = [['steamapps', 'common', 'Rust'], ['common', 'Rust'], ['Rust']].map((p) => [base, ...p].join(sep));
    const above: string[] = [];
    let up = base;
    for (let i = 0; i < 3; i++) {
      const cut = Math.max(up.lastIndexOf('/'), up.lastIndexOf('\\'));
      if (cut <= 0) break;
      up = up.slice(0, cut);
      above.push(up);
    }
    for (const candidate of [...below, ...above]) {
      if (!isLocalPath(candidate, env.platform)) continue;
      if (await isRustDir(files, candidate, env.platform)) {
        const checked = await checkRustDir(files, candidate, env.platform);
        if (checked.ok) return { dir: checked.dir, moved: true };
      }
    }
    return { text: WRONG_DIR };
  }

  async function apply(patch: unknown): Promise<AutoServerResult> {
    return enqueue(async (): Promise<AutoServerResult> => {
      const o = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
      const next = { ...prefs };
      if (typeof o.enabled === 'boolean') next.enabled = o.enabled;
      if (typeof o.detect === 'boolean') next.detect = o.detect;
      if (typeof o.fights === 'boolean') next.fights = o.fights;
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
      const changed =
        next.enabled !== prefs.enabled ||
        next.detect !== prefs.detect ||
        next.fights !== prefs.fights ||
        next.rustDir !== prefs.rustDir;
      prefs = next;
      if (changed) {
        save();
        // von vorn: anderer Ordner oder gerade eingeschaltet (die gemerkte Kennung bleibt)
        tail = undefined;
        searched = undefined;
        menu = undefined;
        pending = undefined;
        dir = undefined;
        status = reading() ? 'no-folder' : 'off';
        await runTick();
        notify();
      }
      return { ok: true, state: state() };
    });
  }

  return {
    state,
    set: apply,
    async choose() {
      if (!opts.pickFolder) return { ok: false, text: 'Die Ordnerauswahl gibt es hier nicht.' };
      if (picking) return { ok: false, text: 'Die Ordnerauswahl ist schon offen.' };
      picking = true;
      try {
        const picked = await opts.pickFolder(prefs.rustDir || dir || undefined);
        if (picked === undefined) return { ok: false, cancelled: true, text: '' };
        if (typeof picked !== 'string' || picked.length > DIR_INPUT_MAX)
          return { ok: false, text: 'Kein gültiger Ordner.' };
        const near = await rustDirNear(picked);
        if ('text' in near) return { ok: false, text: near.text };
        const r = await apply({ rustDir: near.dir });
        if (!r.ok) return r;
        return {
          ok: true,
          state: r.state,
          text: near.moved ? `Rust-Ordner übernommen: ${near.dir}` : 'Rust-Ordner übernommen.',
        };
      } catch {
        return { ok: false, text: 'Der Ordner lässt sich gerade nicht prüfen.' };
      } finally {
        picking = false;
      }
    },
    tick() {
      if (ticking || !reading()) return Promise.resolve();
      ticking = true;
      return enqueue(runTick).finally(() => void (ticking = false));
    },
    lastPlayed() {
      if (!prefs.enabled || !prefs.detect || !menu) return new Map();
      return lastPlayedBy(menu.data, opts.servers());
    },
  };
}
