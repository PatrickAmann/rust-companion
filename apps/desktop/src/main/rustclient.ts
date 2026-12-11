// Lokale Dateien des Rust-Clients (RCP-0037): nur lesen. Zerlegt `output_log.txt`, `libraryfolders.vdf` und
// `menu_data.json` und findet den Rust-Ordner. Aus diesen Dateien geht nichts ins Log und nichts in die Datenbank.
import { createHash } from 'node:crypto';
import { open, stat } from 'node:fs/promises';
import path from 'node:path';
import { printable } from '@rust-companion/core/rustplus/ports.js';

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
 * Nur IPv4 und nur, wenn die Zeile genau so aussieht; alles andere im Log bleibt ungelesen.
 */
export function parseConnecting(line: string): Address | undefined {
  const m = /^\s*Connecting: (\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})\s*$/.exec(line);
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
function field(o: Record<string, unknown>, ...names: string[]): unknown {
  for (const [k, v] of Object.entries(o)) if (names.includes(k.toLowerCase())) return v;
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
    const ip = field(o, 'ip', 'address');
    const port = field(o, 'port');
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

/**
 * Sucht den Ordner des Rust-Clients: `RC_DESKTOP_RUST_DIR` (Tests), sonst unter Windows über Steams
 * `libraryfolders.vdf` (`<Steam>\\steamapps\\`), jede Bibliothek nach `steamapps\\common\\Rust`. Unter anderen Systemen
 * gibt es keine Suche. Pfade, die nicht auf einem Laufwerk liegen (UNC), werden nie angefasst.
 */
export async function findRustDir(files: ClientFiles, e: ClientEnv): Promise<string | undefined> {
  const forced = e.env.RC_DESKTOP_RUST_DIR?.trim();
  // auch der erzwungene Ordner nur lokal (kein UNC); `isRustDir` prüft das ebenfalls, hier steht es ausdrücklich
  if (forced)
    return isLocalPath(forced, e.platform) && (await isRustDir(files, forced, e.platform)) ? forced : undefined;
  if (e.platform !== 'win32') return undefined;
  const p = path.win32;
  const local = (v: string | undefined): v is string => !!v && isLocalPath(v, 'win32');
  const roots = [e.env['ProgramFiles(x86)'], e.env.ProgramFiles].filter(local).map((v) => p.join(v, 'Steam'));
  const libraries: string[] = [];
  for (const steam of roots) {
    const vdf = p.join(steam, 'steamapps', 'libraryfolders.vdf');
    const size = (await files.stat(vdf))?.size;
    if (size === undefined) continue;
    libraries.push(steam);
    if (size > VDF_MAX_BYTES) continue;
    const text = (await files.read(vdf, 0, size))?.toString('utf8');
    if (text) libraries.push(...parseLibraryFolders(text).filter(local));
  }
  for (const lib of libraries) {
    const dir = p.join(lib, 'steamapps', 'common', 'Rust');
    if (await isRustDir(files, dir, e.platform)) return dir;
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
/** So viele Bytes vor einer Zeile gehen in ihre Kennung ein */
const CONTEXT = 256;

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
}

export interface LogTail {
  /**
   * Liest, was seit dem letzten Aufruf dazugekommen ist. `undefined`: Datei fehlt oder ist nicht lesbar; scheitert
   * das Lesen mittendrin, gilt der ganze Durchgang als nicht geschehen (kein Treffer geht verloren).
   */
  poll(): Promise<LogRead | undefined>;
}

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
}

const EMPTY = Buffer.alloc(0);
const freshTail = (): TailState => ({
  started: false,
  offset: 0,
  size: -1,
  mtimeMs: -1,
  probe: EMPTY,
  carry: EMPTY,
  skipping: false,
});

/**
 * Folgt `output_log.txt`: prüft Größe und Änderungszeit, liest nur neue Bytes in Blöcken und erkennt, wenn der
 * Client die Datei neu angelegt hat (kleiner geworden oder die zuletzt gelesenen Bytes stehen nicht mehr da).
 */
export function createLogTail(files: ClientFiles, file: string): LogTail {
  let st = freshTail();

  /** Zerlegt `chunk` (beginnt in der Datei bei `at`) in Zeilen; Treffer mit der Lage des Zeilenanfangs */
  function lines(chunk: Buffer, at: number, out: { address: Address; at: number }[]): void {
    const data = st.carry.length ? Buffer.concat([st.carry, chunk]) : chunk;
    const start = at - st.carry.length;
    let pos = 0;
    for (;;) {
      const nl = data.indexOf(0x0a, pos);
      if (nl < 0) break;
      if (!st.skipping && nl - pos <= LINE_MAX) {
        const found = parseConnecting(data.subarray(pos, nl).toString('utf8'));
        if (found) out.push({ address: found, at: start + pos });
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
      if (!first && s.size === st.size && s.mtimeMs === st.mtimeMs) return { first, mtimeMs: s.mtimeMs, connects: [] };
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
      }
      const found: { address: Address; at: number }[] = [];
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
      const last = found.at(-1);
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
      return { first, mtimeMs: s.mtimeMs, connects: found.map((f) => f.address), id };
    },
  };
}
