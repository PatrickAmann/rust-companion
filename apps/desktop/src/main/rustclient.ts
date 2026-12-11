// Lokale Dateien des Rust-Clients (RCP-0037): nur lesen. Zerlegt `output_log.txt`, `libraryfolders.vdf` und
// `menu_data.json` und findet den Rust-Ordner. Aus diesen Dateien geht nichts ins Log der App; in die Datenbank nur,
// was die Ansicht „Kämpfe“ (RCP-0048) bei eingeschalteter Auswertung aus Todesmeldung und Kampf-Log übernimmt.
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import {
  looksLikeCombatHeader,
  looksLikeCombatRow,
  parseCombatHeader,
  parseCombatRow,
  parseDeath,
  splitStamp,
  type CombatColumns,
  type CombatRow,
  type DeathLine,
} from './combatlog.js';

/**
 * Dateizugriff hinter einem Port: nur Größe/Änderungszeit und Lesen eines Bereichs, kein Schreiben. Asynchron, damit
 * ein langsames Laufwerk den Hauptprozess nicht anhält.
 */
export interface ClientFiles {
  /** `undefined`: fehlt oder nicht lesbar */
  stat(file: string): Promise<{ size: number; mtimeMs: number; dir: boolean } | undefined>;
  /** Bytes ab `from`, höchstens `length`; `undefined`: fehlt, gesperrt oder nicht lesbar */
  read(file: string, from: number, length: number): Promise<Buffer | undefined>;
}

/** Echtes Dateisystem; öffnet ausschließlich zum Lesen */
export function nodeClientFiles(): ClientFiles {
  return {
    async stat(file) {
      try {
        const s = await stat(file);
        return { size: s.size, mtimeMs: s.mtimeMs, dir: s.isDirectory() };
      } catch {
        return undefined;
      }
    },
    async read(file, from, length) {
      let handle;
      try {
        handle = await open(file, 'r');
        const want = Math.max(0, Math.min(length, (await handle.stat()).size - from));
        const buf = Buffer.alloc(want);
        let got = 0;
        while (got < want) {
          const { bytesRead } = await handle.read(buf, got, want - got, from + got);
          if (bytesRead <= 0) break;
          got += bytesRead;
        }
        return buf.subarray(0, got);
      } catch {
        return undefined;
      } finally {
        await handle?.close().catch(() => undefined);
      }
    },
  };
}

/**
 * Darf die App diesen Pfad anfassen? Unter Windows nur Laufwerkspfade (`C:\…`): kein UNC (`\\host\share`, `//host`),
 * kein `\\?\`, kein `\\.\`. Ein `stat` auf einen UNC-Pfad baute sonst eine SMB-Verbindung samt Anmeldung zu einem
 * fremden Rechner auf. Unter anderen Systemen ein absoluter Pfad.
 */
export function isLocalPath(file: string, platform: string): boolean {
  if (platform === 'win32') return /^[A-Za-z]:[\\/]/.test(file) && !/^[A-Za-z]:[\\/]{2}/.test(file);
  return path.posix.isAbsolute(file);
}

export const LOG_FILE = 'output_log.txt';
/** Liegt eine dieser Dateien im Ordner, gilt er als Ordner des Rust-Clients */
export const RUST_MARKERS = [LOG_FILE, 'RustClient.exe'];
const VDF_MAX_BYTES = 1_000_000;
export const MENU_MAX_BYTES = 2_000_000;
export const MENU_MAX_ENTRIES = 1000;
const LIBRARIES_MAX = 32;
export const DIR_INPUT_MAX = 400;

export interface Address {
  ip: string;
  port: number;
}

export const addressKey = (a: Address): string => `${a.ip}:${a.port}`;

function address(ip: string, port: string | number): Address | undefined {
  const parts = ip.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d{1,3}$/.test(p) || Number(p) > 255)) return undefined;
  const n = typeof port === 'number' ? port : /^\d{1,5}$/.test(port) ? Number(port) : Number.NaN;
  if (!Number.isInteger(n) || n < 1 || n > 65535) return undefined;
  return { ip: parts.map(Number).join('.'), port: n };
}

/**
 * Adresse aus einer Zeile `Connecting: <ip>:<port>` des Client-Logs, sonst `undefined`.
 * Nur IPv4 und nur, wenn die Zeile genau so aussieht; alles andere im Log bleibt ungelesen. Seit RCP-0048 darf
 * davor das Präfix `<ISO-Zeit>Z|0x<thread>|` stehen, das neuere Clients jeder Zeile voranstellen.
 */
export function parseConnecting(line: string): Address | undefined {
  const body = splitStamp(line)?.text ?? line;
  if (!body.includes('Connecting: ')) return undefined;
  // Am echten Log (2026-12-11) folgt die Art der Verbindung in Klammern: `Connecting: <ip>:<port> (Raknet)`. Jeder
  // kurze Zusatz in Klammern am Zeilenende gilt (entscheidend ist die Adresse davor); mehr Text dahinter nicht.
  const m = /^\s*Connecting: (\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})(?: \([A-Za-z][A-Za-z0-9 _-]{1,23}\))?\s*$/.exec(body);
  return m ? address(m[1]!, m[2]!) : undefined;
}

/**
 * Bibliotheksordner aus Steams `libraryfolders.vdf`, in der Reihenfolge der Datei, ohne Doppelte. Neues Format:
 * die Werte von `"path"`. Altes Format (ohne `"path"`): nummerierte Schlüssel, deren Wert wie ein Pfad aussieht.
 */
export function parseLibraryFolders(text: string): string[] {
  if (text.length > VDF_MAX_BYTES) return [];
  const pairs = [...text.matchAll(/^[ \t]*"([^"\r\n]{1,40})"[ \t]+"((?:[^"\\\r\n]|\\.)*)"[ \t]*\r?$/gm)].map((m) => ({
    key: m[1]!.toLowerCase(),
    value: m[2]!.replace(/\\(.)/g, '$1').trim(),
  }));
  const modern = pairs.filter((p) => p.key === 'path');
  const found = modern.length > 0 ? modern : pairs.filter((p) => /^\d+$/.test(p.key) && /[\\/]/.test(p.value));
  const out: string[] = [];
  for (const { value } of found) {
    if (!value || value.length > DIR_INPUT_MAX || out.includes(value)) continue;
    out.push(value);
    if (out.length >= LIBRARIES_MAX) break;
  }
  return out;
}

export interface SavedServer {
  /** Name wie im Client gespeichert, mit `printable` gekürzt */
  name: string;
  address: Address;
  /** ms seit Epoche; `undefined`, wenn unbekannt oder unglaubwürdig */
  lastConnected?: number;
}

/** Was die App aus `menu_data.json` des Clients verwertet */
export interface MenuData {
  saved: SavedServer[];
  /**
   * Namen von Einträgen ohne verwertbare Adresse (Hostname, IPv6, ungültiger Port). Sie lassen sich keiner Adresse
   * zuordnen, können einer Zuordnung über den Namen aber widersprechen.
   */
  orphans: string[];
  /** Die Liste war länger als die Obergrenze: dann ordnet die App nichts zu */
  truncated: boolean;
}

export const EMPTY_MENU: MenuData = { saved: [], orphans: [], truncated: false };

/** .NET-Ticks (100 ns seit 0001-01-01) des 1.1.1970 */
const TICKS_EPOCH = 621_355_968_000_000_000;
const YEAR_2013 = Date.UTC(2013, 0, 1);

/** Zeitpunkt aus Sekunden, Millisekunden, .NET-Ticks oder einem Datumstext; nur zwischen 2013 und morgen */
export function parseWhen(raw: unknown, now: number): number | undefined {
  let ms: number;
  if (typeof raw === 'string' && /^\d{9,19}$/.test(raw.trim())) raw = Number(raw.trim());
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 6e17) ms = (raw - TICKS_EPOCH) / 10_000;
    else if (raw >= 1e11) ms = raw;
    else ms = raw * 1000;
  } else if (typeof raw === 'string' && raw.length <= 40) ms = Date.parse(raw);
  else return undefined;
  if (!Number.isFinite(ms) || ms < YEAR_2013 || ms > now + 86_400_000) return undefined;
  return Math.round(ms);
}

/** Wert eines Felds ohne Rücksicht auf Groß- und Kleinschreibung des Schlüssels */
/** Wert zum ersten der Namen, den es gibt (Vorrang in der Reihenfolge der Namen, Schreibweise egal) */
function field(o: Record<string, unknown>, ...names: string[]): unknown {
  const entries = Object.entries(o);
  for (const name of names) {
    const hit = entries.find(([k]) => k.toLowerCase() === name);
    if (hit) return hit[1];
  }
  return undefined;
}

/** `SavedServers` aus `menu_data.json` des Clients; kaputte oder zu große Dateien ergeben eine leere Liste */
export function parseMenuData(text: string, now: number): MenuData {
  if (text.length > MENU_MAX_BYTES) return EMPTY_MENU;
  let root: unknown;
  try {
    root = JSON.parse(text);
  } catch {
    return EMPTY_MENU;
  }
  if (!root || typeof root !== 'object' || Array.isArray(root)) return EMPTY_MENU;
  const list = field(root as Record<string, unknown>, 'savedservers');
  if (!Array.isArray(list)) return EMPTY_MENU;
  const out: MenuData = { saved: [], orphans: [], truncated: list.length > MENU_MAX_ENTRIES };
  for (const raw of list.slice(0, MENU_MAX_ENTRIES)) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
    const o = raw as Record<string, unknown>;
    const name = field(o, 'name');
    if (typeof name !== 'string') continue;
    const clean = printable(name, 100);
    if (!clean) continue;
    const ip = field(o, 'address', 'ip');
    // der echte Client schreibt `ConnectionPort`
    const port = field(o, 'connectionport', 'port');
    const addr =
      typeof ip === 'string' && (typeof port === 'number' || typeof port === 'string')
        ? address(ip.trim(), typeof port === 'string' ? port.trim() : port)
        : undefined;
    if (!addr) out.orphans.push(clean);
    else out.saved.push({ name: clean, address: addr, lastConnected: parseWhen(field(o, 'lastconnected'), now) });
  }
  return out;
}

/** Vergleichsform eines Servernamens: wie bei der Kopplung gekürzt, dann NFKC, klein, einfache Leerzeichen */
export function normalizeName(name: string): string {
  return printable(name, 100).normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

export interface ClientEnv {
  platform: string;
  env: Record<string, string | undefined>;
  /** Benutzerordner (`os.homedir()`) */
  home: string;
}

const pathFor = (platform: string) => (platform === 'win32' ? path.win32 : path.posix);

/** Ist das ein Ordner des Rust-Clients (existiert und enthält `output_log.txt` oder `RustClient.exe`)? */
export async function isRustDir(files: ClientFiles, dir: string, platform: string): Promise<boolean> {
  // vor jedem Zugriff: nur Pfade, die die App anfassen darf
  if (!isLocalPath(dir, platform)) return false;
  if (!(await files.stat(dir))?.dir) return false;
  const p = pathFor(platform);
  for (const f of RUST_MARKERS) {
    const s = await files.stat(p.join(dir, f));
    if (s && !s.dir) return true;
  }
  return false;
}

/** Prüft einen von Hand eingetragenen Ordner; liefert den bereinigten Pfad oder den Grund der Ablehnung */
export async function checkRustDir(
  files: ClientFiles,
  input: string,
  platform: string,
): Promise<{ ok: true; dir: string } | { ok: false; text: string }> {
  const dir = input.trim().replace(/^"(.*)"$/, '$1');
  // Steuerzeichen haben in einem Pfad nichts verloren
  if (!dir || dir.length > DIR_INPUT_MAX || /[\u0000-\u001f]/.test(dir)) {
    return { ok: false, text: 'Kein gültiger Ordner.' };
  }
  const p = pathFor(platform);
  // abgelehnt wird vor jedem Dateizugriff
  if (!isLocalPath(dir, platform)) {
    return {
      ok: false,
      text:
        platform === 'win32'
          ? 'Bitte den vollständigen Pfad auf einem Laufwerk angeben (z. B. D:\\…\\Rust); Netzwerkpfade gehen nicht.'
          : 'Bitte den vollständigen Pfad des Rust-Ordners angeben.',
    };
  }
  // ohne abschließenden Trenner (außer bei einem Laufwerk wie `C:\\`)
  const normal = p.normalize(dir);
  const clean = normal.length > 3 ? normal.replace(/[\\/]+$/, '') : normal;
  if (!isLocalPath(clean, platform)) return { ok: false, text: 'Kein gültiger Ordner.' };
  if (!(await files.stat(clean))?.dir) return { ok: false, text: 'Diesen Ordner gibt es nicht.' };
  if (!(await isRustDir(files, clean, platform))) {
    return { ok: false, text: 'Das ist nicht der Ordner des Rust-Clients (weder output_log.txt noch RustClient.exe).' };
  }
  return { ok: true, dir: clean };
}

/** Frist je Dateizugriff der Suche nach dem Rust-Ordner */
export const SEARCH_STAT_MS = 2_000;
/** Laufwerke, auf denen die App Steam an den üblichen Stellen sucht */
const DRIVES = 'CDEFGHIJKLMNOPQRSTUVWXYZ';
/** Übliche Orte von Steam und seinen Bibliotheken auf einem Laufwerk (ohne Registry) */
const STEAM_PLACES = ['Steam', 'SteamLibrary', 'Program Files (x86)\\Steam', 'Program Files\\Steam'];

/**
 * Sucht den Ordner des Rust-Clients: `RC_DESKTOP_RUST_DIR` (Tests), sonst unter Windows über Steams
 * `libraryfolders.vdf` (`<Steam>\\steamapps\\`), jede Bibliothek nach `steamapps\\common\\Rust`. Steam selbst sucht die
 * App erst unter `%ProgramFiles(x86)%` und `%ProgramFiles%`, dann (RCP-0048) an wenigen festen Stellen je
 * vorhandenem Laufwerk C bis Z (`<Laufwerk>:\\Steam`, `\\SteamLibrary`, `\\Program Files (x86)\\Steam`,
 * `\\Program Files\\Steam`): je Stelle ein `stat`, kein Durchsuchen von Ordnern, keine Registry. Unter anderen
 * Systemen gibt es keine Suche. Pfade, die nicht auf einem Laufwerk liegen (UNC), werden nie angefasst.
 */
export async function findRustDir(
  input: ClientFiles,
  e: ClientEnv,
  statMs = SEARCH_STAT_MS,
): Promise<string | undefined> {
  // Ein getrenntes Netzlaufwerk mit Laufwerksbuchstaben kann einen Zugriff lange aufhalten: jeder Zugriff der Suche
  // hat eine Frist; läuft sie ab, gilt die Stelle als nicht vorhanden (der Zugriff selbst lässt sich nicht abbrechen).
  const limited = <T>(p: Promise<T | undefined>): Promise<T | undefined> =>
    new Promise((resolve) => {
      const timer = setTimeout(() => resolve(undefined), statMs);
      p.then(
        (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        () => {
          clearTimeout(timer);
          resolve(undefined);
        },
      );
    });
  const files: ClientFiles = {
    stat: (file) => limited(input.stat(file)),
    read: (file, from, length) => limited(input.read(file, from, length)),
  };
  const forced = e.env.RC_DESKTOP_RUST_DIR?.trim();
  // auch der erzwungene Ordner nur lokal (kein UNC); `isRustDir` prüft das ebenfalls, hier steht es ausdrücklich
  if (forced)
    return isLocalPath(forced, e.platform) && (await isRustDir(files, forced, e.platform)) ? forced : undefined;
  if (e.platform !== 'win32') return undefined;
  const p = path.win32;
  const local = (v: string | undefined): v is string => !!v && isLocalPath(v, 'win32');
  const tried = new Set<string>();
  /** Sieht in einer Steam-Installation oder Bibliothek nach: sie selbst und was ihre `libraryfolders.vdf` nennt */
  const look = async (steam: string): Promise<string | undefined> => {
    const libraries: string[] = [];
    const vdf = p.join(steam, 'steamapps', 'libraryfolders.vdf');
    const size = (await files.stat(vdf))?.size;
    if (size !== undefined) {
      libraries.push(steam);
      if (size <= VDF_MAX_BYTES) {
        const text = (await files.read(vdf, 0, size))?.toString('utf8');
        if (text) libraries.push(...parseLibraryFolders(text).filter(local));
      }
    } else if ((await files.stat(p.join(steam, 'steamapps')))?.dir) libraries.push(steam);
    for (const lib of libraries) {
      const dir = p.join(lib, 'steamapps', 'common', 'Rust');
      const key = dir.toLowerCase();
      if (tried.has(key)) continue;
      tried.add(key);
      if (await isRustDir(files, dir, e.platform)) return dir;
    }
    return undefined;
  };
  const roots = [e.env['ProgramFiles(x86)'], e.env.ProgramFiles].filter(local).map((v) => p.join(v, 'Steam'));
  const seen = new Set<string>();
  for (const steam of roots) {
    seen.add(steam.toLowerCase());
    const dir = await look(steam);
    if (dir) return dir;
  }
  // Steam liegt oft auf einem anderen Laufwerk (z. B. `D:\\Steam`): nur vorhandene Laufwerke, je vier feste Stellen
  for (const letter of DRIVES) {
    const drive = `${letter}:\\`;
    if (!(await files.stat(drive))?.dir) continue;
    for (const place of STEAM_PLACES) {
      const steam = p.join(drive, place);
      if (seen.has(steam.toLowerCase())) continue;
      seen.add(steam.toLowerCase());
      if (!(await files.stat(steam))?.dir) continue;
      const dir = await look(steam);
      if (dir) return dir;
    }
  }
  return undefined;
}

/** Pfad von `menu_data.json`: `RC_DESKTOP_RUST_MENU` (Tests), sonst unter Windows im Benutzerordner; nie ein Netzwerkpfad */
export function menuDataFile(e: ClientEnv): string | undefined {
  const forced = e.env.RC_DESKTOP_RUST_MENU?.trim();
  if (forced) return isLocalPath(forced, e.platform) ? forced : undefined;
  if (e.platform !== 'win32' || !isLocalPath(e.home, 'win32')) return undefined;
  return path.win32.join(e.home, 'AppData', 'LocalLow', 'Facepunch Studios LTD', 'Rust', 'menu_data.json');
}

const BLOCK = 64 * 1024;
/** Höchstens so viel liest ein Takt; ein größerer Rückstand wird beim ersten Lesen übersprungen */
export const TAIL_MAX_BYTES = 4 * 1024 * 1024;
const LINE_MAX = 4096;
const PROBE = 64;
/** So viele Bytes vom Anfang der Datei genügen für den Zeitstempel ihrer ersten Zeile */
const STARTED_PROBE = 96;
/** So viele Bytes vor einer Zeile gehen in ihre Kennung ein */
const CONTEXT = 256;

/** Was der Leser für die Ansicht „Kämpfe“ aus dem Log hebt (RCP-0048), in der Reihenfolge der Datei */
export type LogEntry =
  /** Der Client verbindet auf einen Server; `at` fehlt bei Zeilen ohne Zeitstempel */
  | { kind: 'connect'; at: number | undefined; address: Address }
  /** Todesmeldung `You died: …` */
  | { kind: 'death'; at: number; death: DeathLine }
  /** Datenzeilen eines Kampf-Logs; `at` ist der Zeitstempel seiner Kopfzeile */
  | { kind: 'hits'; at: number; rows: CombatRow[] }
  /** Eine Kopf- oder Datenzeile des Kampf-Logs, die die App nicht lesen konnte (ohne Inhalt) */
  | { kind: 'unknown' };

export interface LogRead {
  /** Der erste vollständige Durchgang für diese Datei (ein gescheiterter erster Durchgang zählt nicht) */
  first: boolean;
  mtimeMs: number;
  /** Adressen neuer `Connecting:`-Zeilen in der Reihenfolge der Datei */
  connects: Address[];
  /**
   * Kennung der letzten dieser Zeilen: gekürzter Hash aus Adresse, Lage der Zeile und den 256 Byte davor. Dieselbe
   * Zeile derselben Datei ergibt immer dieselbe Kennung, auch nach einem Neustart; die Kennung verrät nichts vom Inhalt.
   */
  id?: string;
  /** Der Client hat die Datei seit dem letzten Durchgang neu angelegt (Neustart des Spiels) */
  recreated: boolean;
  /**
   * Nur mit `entries` in den Optionen des Lesers und nur, solange diese `true` liefert: Todesmeldungen, Kampf-Logs
   * und Verbindungen aus den neu gelesenen Zeilen.
   */
  entries?: LogEntry[];
  /** Wie `entries`: Zeitstempel der ersten Zeile der Datei (Start des Clients), wenn sie einen trägt */
  startedAt?: number;
}

export interface LogTail {
  /**
   * Liest, was seit dem letzten Aufruf dazugekommen ist. `undefined`: Datei fehlt oder ist nicht lesbar; scheitert
   * das Lesen mittendrin, gilt der ganze Durchgang als nicht geschehen (kein Treffer geht verloren).
   */
  poll(): Promise<LogRead | undefined>;
}

/** Höchstens so viele Datenzeilen nimmt die App je Kopfzeile eines Kampf-Logs (das Spiel zeigt 30) */
export const COMBAT_ROWS_MAX = 64;

interface TailState {
  started: boolean;
  offset: number;
  size: number;
  mtimeMs: number;
  /** Die letzten Bytes vor `offset`, zum Erkennen einer neu angelegten Datei */
  probe: Buffer;
  /** Angefangene letzte Zeile */
  carry: Buffer;
  /** Der Rest einer überlangen Zeile wird verworfen */
  skipping: boolean;
  /** Offenes Kampf-Log: die nächsten Zeilen ohne Zeitstempel sind seine Datenzeilen (nie verändert, nur ersetzt) */
  table?: { at: number; cols: CombatColumns; rows: number };
  /** Zeitstempel der ersten Zeile der Datei; `null`: nachgesehen, keiner da */
  startedAt?: number | null;
  /** Der Leser hat am Anfang der Datei begonnen (nicht mitten in einem sehr langen Log) */
  fromStart: boolean;
  /** Jüngster angenommener Zeitstempel einer Zeile */
  lastStamp?: number;
  /** Zeilen, deren Zeitstempel vor `lastStamp` zurückspringt: der letzte und wie viele in Folge (nie verändert) */
  back?: { at: number; n: number };
}

/** So weit darf der Zeitstempel einer Zeile vor dem der vorigen liegen (Zeilen verschiedener Threads) */
export const STAMP_BACK_MS = 5_000;
/** So weit darf er vor der Uhr des PCs liegen */
export const STAMP_AHEAD_MS = 120_000;
/** Nach so vielen Zeilen in Folge mit zurückgesprungener, unter sich stimmiger Zeit gilt die neue Zeit (Uhr gestellt) */
export const STAMP_RESYNC = 3;

const EMPTY = Buffer.alloc(0);
const freshTail = (): TailState => ({
  started: false,
  offset: 0,
  size: -1,
  mtimeMs: -1,
  probe: EMPTY,
  carry: EMPTY,
  skipping: false,
  fromStart: true,
});

interface Found {
  connects: { address: Address; at: number }[];
  /** `undefined`: die Auswertung der Kämpfe ist aus, dann hebt der Leser nichts weiter aus den Zeilen */
  entries: LogEntry[] | undefined;
  /** Eintrag, an den weitere Datenzeilen des offenen Kampf-Logs gehen */
  open?: Extract<LogEntry, { kind: 'hits' }>;
}

/**
 * Folgt `output_log.txt`: prüft Größe und Änderungszeit, liest nur neue Bytes in Blöcken und erkennt, wenn der
 * Client die Datei neu angelegt hat (kleiner geworden oder die zuletzt gelesenen Bytes stehen nicht mehr da).
 * Der eine Leser bedient beide Abnehmer (RCP-0048): die Server-Erkennung (`connects`) und, nur solange
 * `opts.entries()` `true` liefert, die Ansicht „Kämpfe“ (`entries`). Die Datei wird nie doppelt gelesen.
 */
export function createLogTail(
  files: ClientFiles,
  file: string,
  opts: { entries?: () => boolean; now?: () => number } = {},
): LogTail {
  let st = freshTail();
  const clock = opts.now ?? Date.now;

  /**
   * Ist der Zeitstempel einer Zeile glaubhaft? Text, den ein Server in die Konsole schreibt, kann Zeilen enthalten,
   * die wie gestempelte Zeilen des Clients aussehen. Ganz verhindern lässt sich das nicht; angenommen wird aber nur,
   * was zur Uhr des PCs und zur vorigen Zeile passt: nicht in der Zukunft, nicht mehr als wenige Sekunden zurück.
   * Springt die Zeit dauerhaft zurück (Uhr gestellt), gilt sie nach drei stimmigen Zeilen in Folge wieder.
   */
  function plausible(at: number): boolean {
    if (at > clock() + STAMP_AHEAD_MS) return false;
    if (st.lastStamp !== undefined && at < st.lastStamp - STAMP_BACK_MS) {
      const b = st.back;
      st.back = b && at >= b.at - STAMP_BACK_MS ? { at: Math.max(at, b.at), n: b.n + 1 } : { at, n: 1 };
      if (st.back.n < STAMP_RESYNC) return false;
      st.lastStamp = st.back.at;
      st.back = undefined;
      return true;
    }
    st.back = undefined;
    st.lastStamp = Math.max(st.lastStamp ?? at, at);
    return true;
  }

  /** Todesmeldung, Kopf- und Datenzeilen des Kampf-Logs aus einer Zeile (nur bei eingeschalteter Auswertung) */
  function scan(line: string, out: Found): void {
    const entries = out.entries;
    if (!entries) return;
    const text = line.endsWith('\r') ? line.slice(0, -1) : line;
    const stamped = splitStamp(text);
    if (!stamped) {
      // Folgezeile: Datenzeile des offenen Kampf-Logs, sonst ist es zu Ende
      const table = st.table;
      if (!table) return;
      if (table.rows >= COMBAT_ROWS_MAX || !looksLikeCombatRow(text)) return void (st.table = undefined);
      st.table = { ...table, rows: table.rows + 1 };
      const row = parseCombatRow(table.cols, text);
      if (!row) return void entries.push({ kind: 'unknown' });
      if (!out.open || out.open.at !== table.at) {
        out.open = { kind: 'hits', at: table.at, rows: [] };
        entries.push(out.open);
      }
      out.open.rows.push(row);
      return;
    }
    st.table = undefined;
    out.open = undefined;
    if (!plausible(stamped.at)) return;
    // erste Zeile der Datei ohne Zeitstempel: ersatzweise beginnt die Sitzung mit der ersten gestempelten Zeile
    if (st.startedAt === null && st.fromStart) st.startedAt = stamped.at;
    const death = parseDeath(stamped.text);
    if (death) return void entries.push({ kind: 'death', at: stamped.at, death });
    if (!looksLikeCombatHeader(stamped.text)) return;
    const cols = parseCombatHeader(stamped.text);
    if (cols) st.table = { at: stamped.at, cols, rows: 0 };
    else entries.push({ kind: 'unknown' });
  }

  /** Zerlegt `chunk` (beginnt in der Datei bei `at`) in Zeilen; Treffer mit der Lage des Zeilenanfangs */
  function lines(chunk: Buffer, at: number, out: Found): void {
    const data = st.carry.length ? Buffer.concat([st.carry, chunk]) : chunk;
    const start = at - st.carry.length;
    let pos = 0;
    for (;;) {
      const nl = data.indexOf(0x0a, pos);
      if (nl < 0) break;
      if (!st.skipping && nl - pos <= LINE_MAX) {
        const line = data.subarray(pos, nl).toString('utf8');
        const found = parseConnecting(line);
        if (found) out.connects.push({ address: found, at: start + pos });
        if (out.entries && found) {
          // eine Verbindung trennt die Verbindungen des Clients (auch ohne Zeitstempel, älteres Format)
          st.table = undefined;
          out.open = undefined;
          const at = splitStamp(line)?.at;
          // mit unglaubhaftem Zeitstempel zählt die Zeile für die Kämpfe nicht (die Erkennung prüft die Adresse selbst)
          if (at === undefined || plausible(at)) out.entries.push({ kind: 'connect', at, address: found });
        } else if (out.entries) scan(line, out);
      } else if (out.entries) {
        // eine überlange Zeile beendet ein offenes Kampf-Log
        st.table = undefined;
        out.open = undefined;
      }
      st.skipping = false;
      pos = nl + 1;
    }
    if (data.length - pos > LINE_MAX) {
      st.skipping = true;
      st.carry = EMPTY;
    } else st.carry = Buffer.from(data.subarray(pos));
  }

  return {
    async poll() {
      const s = await files.stat(file);
      if (!s || s.dir) {
        // weg (Spiel wird gerade gestartet oder Ordner falsch): beim nächsten Mal von vorn lesen
        if (st.started) st = { ...freshTail(), started: true };
        return undefined;
      }
      const first = !st.started;
      if (!first && s.size === st.size && s.mtimeMs === st.mtimeMs) {
        return { first, mtimeMs: s.mtimeMs, connects: [], recreated: false };
      }
      // scheitert etwas, gilt wieder dieser Stand: nichts halb Gelesenes, kein verlorener Treffer
      const before = { ...st };
      const fail = () => {
        st = before;
        return undefined;
      };
      let recreated = s.size < st.offset;
      if (!recreated && st.probe.length > 0) {
        const again = await files.read(file, st.offset - st.probe.length, st.probe.length);
        if (!again) return fail();
        recreated = !again.equals(st.probe);
      }
      if (recreated) st = { ...freshTail(), started: true };
      if (first && s.size > TAIL_MAX_BYTES) {
        // sehr langes Log: nur das Ende; die angeschnittene erste Zeile zählt nicht
        st.offset = s.size - TAIL_MAX_BYTES;
        st.skipping = true;
        st.fromStart = false;
      }
      const collect = opts.entries?.() === true;
      if (collect && st.startedAt === undefined) {
        // Start des Clients: Zeitstempel der ersten Zeile der Datei (ein kleiner Lesezugriff je Datei)
        const head = await files.read(file, 0, Math.min(STARTED_PROBE, s.size));
        if (!head) return fail();
        const text = head.toString('utf8');
        const nl = text.indexOf('\n');
        // erst wenn die erste Zeile vollständig da ist (sonst sieht der nächste Durchgang noch einmal nach)
        if (nl >= 0 || head.length >= STARTED_PROBE) {
          const at = splitStamp(nl >= 0 ? text.slice(0, nl) : text)?.at;
          st.startedAt = at !== undefined && at <= clock() + STAMP_AHEAD_MS ? at : null;
        }
      }
      const found: Found = { connects: [], entries: collect ? [] : undefined };
      const end = Math.min(s.size, st.offset + TAIL_MAX_BYTES);
      while (st.offset < end) {
        const chunk = await files.read(file, st.offset, Math.min(BLOCK, end - st.offset));
        if (!chunk) return fail();
        if (chunk.length === 0) break;
        lines(chunk, st.offset, found);
        st.offset += chunk.length;
        st.probe = Buffer.from(Buffer.concat([st.probe, chunk]).subarray(-PROBE));
      }
      let id: string | undefined;
      const last = found.connects.at(-1);
      if (last) {
        const from = Math.max(0, last.at - CONTEXT);
        const context = await files.read(file, from, last.at - from);
        if (!context) return fail();
        id = createHash('sha256')
          .update(context)
          .update(`|${last.at}|${addressKey(last.address)}`)
          .digest('hex')
          .slice(0, 16);
      }
      st.started = true;
      // nur wenn alles gelesen ist, gilt der Stand als gesehen; sonst liest der nächste Takt weiter
      st.size = st.offset >= s.size ? s.size : -1;
      st.mtimeMs = s.mtimeMs;
      return {
        first,
        mtimeMs: s.mtimeMs,
        connects: found.connects.map((f) => f.address),
        id,
        recreated,
        ...(collect ? { entries: found.entries, startedAt: st.startedAt ?? undefined } : {}),
      };
    },
  };
}
