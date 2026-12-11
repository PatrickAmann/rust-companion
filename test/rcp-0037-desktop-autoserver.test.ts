// RCP-0037: aktiven Server automatisch erkennen (Dateien des Rust-Clients nur lesen) und „zuletzt gespielt“.
// Alle Dateiinhalte sind erfunden (Adressen aus 192.0.2.0/24, erfundene Namen); keine echten Logzeilen.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import {
  createAutoServer,
  FRESH_MS,
  PENDING_MS,
  lastPlayedBy,
  matchServer,
  SEARCH_RETRY_MS,
  type PairedServer,
} from '../apps/desktop/src/main/autoserver.js';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import {
  checkRustDir,
  createLogTail,
  findRustDir,
  isLocalPath,
  isRustDir,
  menuDataFile,
  MENU_MAX_BYTES,
  nodeClientFiles,
  normalizeName,
  parseConnecting,
  parseLibraryFolders,
  parseMenuData,
  parseWhen,
  TAIL_MAX_BYTES,
  type ClientFiles,
  type MenuData,
} from '../apps/desktop/src/main/rustclient.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { eventLog, rustState, servers } from '../packages/core/src/db/schema.js';

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const A = { ip: '192.0.2.10', port: 28015 };
const B = { ip: '192.0.2.20', port: 28015 };

/** Dateisystem im Speicher; zählt jeden Zugriff */
function memFiles() {
  const files = new Map<string, { data: Buffer; mtimeMs: number }>();
  const dirs = new Set<string>();
  const calls: string[] = [];
  let locked = false;
  /** Lesen ab dieser Stelle der Datei scheitert (einmal) */
  let failFrom: number | undefined;
  let broken = false;
  const port: ClientFiles = {
    async stat(file) {
      calls.push(`stat ${file}`);
      if (broken) throw new Error(`EIO: ${file}`);
      if (dirs.has(file)) return { size: 0, mtimeMs: 0, dir: true };
      const f = files.get(file);
      return f && { size: f.data.length, mtimeMs: f.mtimeMs, dir: false };
    },
    async read(file, from, length) {
      calls.push(`read ${file} ${from}+${length}`);
      const f = files.get(file);
      if (!f || locked) return undefined;
      if (failFrom !== undefined && from >= failFrom) {
        failFrom = undefined;
        return undefined;
      }
      return f.data.subarray(from, from + length);
    },
  };
  return {
    port,
    calls,
    dirs,
    put: (file: string, text: string | Buffer, mtimeMs: number) =>
      void files.set(file, { data: Buffer.isBuffer(text) ? text : Buffer.from(text, 'utf8'), mtimeMs }),
    append: (file: string, text: string, mtimeMs: number) =>
      void files.set(file, {
        data: Buffer.concat([files.get(file)?.data ?? Buffer.alloc(0), Buffer.from(text, 'utf8')]),
        mtimeMs,
      }),
    remove: (file: string) => void files.delete(file),
    lock: (on: boolean) => void (locked = on),
    failReadFrom: (from: number) => void (failFrom = from),
    breakAll: (on: boolean) => void (broken = on),
    reads: () => calls.filter((c) => c.startsWith('read ')),
  };
}

const menu = (
  list: { Name: string; IP: string; Port: number; LastConnected?: unknown }[],
  extra: Record<string, unknown> = {},
) => JSON.stringify({ ...extra, SavedServers: list });

describe('RCP-0037 Logzeilen', () => {
  it('[AK Parser] `Connecting: <ip>:<port>` ergibt die Adresse', async () => {
    expect(parseConnecting('Connecting: 192.0.2.10:28015')).toEqual(A);
    expect(parseConnecting('Connecting: 192.0.2.10:28015\r')).toEqual(A);
    // Form des echten Logs (geprüft 2026-12-11): Zeitstempel davor, Art der Verbindung in Klammern dahinter
    expect(parseConnecting('2026-12-11T13:58:12.931Z|0x6d4c|Connecting: 192.0.2.10:28015 (Raknet)')).toEqual(A);
    expect(parseConnecting('Connecting: 192.0.2.10:28015 (Raknet)\r')).toEqual(A);
    expect(parseConnecting('Connecting: 192.0.2.10:28015 (Raknet) und mehr')).toBeUndefined();
    // RCP-0048 Nacharbeit: jeder kurze Zusatz in Klammern am Zeilenende gilt, entscheidend ist die Adresse davor
    expect(parseConnecting('Connecting: 192.0.2.10:28015 (retry)')).toEqual(A);
    expect(parseConnecting('Connecting: 192.0.2.10:28015 (Steam Networking)')).toEqual(A);
    expect(parseConnecting('  Connecting: 192.0.2.010:1 ')).toEqual({ ip: '192.0.2.10', port: 1 });
  });

  it('[AK Parser] alles andere zählt nicht', async () => {
    for (const line of [
      '',
      'Connecting: 192.0.2.10',
      'Connecting: 192.0.2.10:0',
      'Connecting: 192.0.2.10:70000',
      'Connecting: 192.0.2.999:28015',
      'Connecting: beispiel.invalid:28015',
      'Connecting: 192.0.2.10:28015 (retry) und mehr',
      'Connecting: 192.0.2.10:28015 (1)',
      'Connecting: 192.0.2.10:28015 (ein viel zu langer Zusatz in Klammern)',
      'Connecting: 192.0.2.10:28015 retry',
      'Reconnecting: 192.0.2.10:28015',
      '[chat] Erfundener Spieler: Connecting: 192.0.2.10:28015',
      'connecting: 192.0.2.10:28015',
      '[CrashSessionMarker] {"serverAddress":"192.0.2.10:28015"}',
    ]) {
      expect(parseConnecting(line), line).toBeUndefined();
    }
  });
});

describe('RCP-0037 libraryfolders.vdf', () => {
  it('[AK Parser] neues Format: Pfade der Bibliotheken, Rückstriche aufgelöst', async () => {
    const vdf = `"libraryfolders"
{
\t"0"
\t{
\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"
\t\t"label"\t\t""
\t\t"apps"
\t\t{
\t\t\t"252490"\t\t"123"
\t\t}
\t}
\t"1"
\t{
\t\t"path"\t\t"D:\\\\Spiele\\\\Bibliothek"
\t}
}`;
    expect(parseLibraryFolders(vdf)).toEqual(['C:\\Program Files (x86)\\Steam', 'D:\\Spiele\\Bibliothek']);
  });

  it('[AK Parser] altes Format mit nummerierten Schlüsseln; App-Nummern sind keine Pfade', async () => {
    const vdf = `"LibraryFolders"\n{\n\t"TimeNextStatsReport"\t\t"1700000000"\n\t"1"\t\t"E:\\\\Steam Zwei"\n}`;
    // der Zeitstempel hat einen Wortschlüssel und zählt nicht; `"1"` ist eine Bibliothek
    expect(parseLibraryFolders(vdf)).toEqual(['E:\\Steam Zwei']);
    // Zahlen als Schlüssel ohne Pfad als Wert (App-Nummern) sind keine Bibliotheken
    expect(parseLibraryFolders('\t"252490"\t\t"123"')).toEqual([]);
    // im neuen Format zählt nur `path`, auch wenn eine Bibliothek sehr viele Apps aufführt
    const apps = Array.from({ length: 200 }, (_, i) => `\t\t\t"${1000 + i}"\t\t"D:\\\\kein\\\\Pfad${i}"`).join('\n');
    expect(parseLibraryFolders(`\t\t"path"\t\t"C:\\\\A"\n${apps}\n\t\t"path"\t\t"D:\\\\B"`)).toEqual([
      'C:\\A',
      'D:\\B',
    ]);
  });

  it('[AK Parser] kaputt, leer oder riesig: keine Pfade, kein Fehler', async () => {
    expect(parseLibraryFolders('')).toEqual([]);
    expect(parseLibraryFolders('{{{{ "path" ')).toEqual([]);
    expect(parseLibraryFolders('"path"\t"C:\\\\x"\n'.repeat(200_000))).toEqual([]);
    expect(parseLibraryFolders('"path"\t"C:\\\\x"\n'.repeat(100))).toEqual(['C:\\x']);
  });
});

describe('RCP-0037 menu_data.json', () => {
  it('[AK Parser] gespeicherte Server mit Name, Adresse und Zeitpunkt', async () => {
    const text = menu([
      { Name: 'Erfundener Server | Monthly', IP: '192.0.2.10', Port: 28015, LastConnected: 1_796_900_000 },
      { Name: '  Zweiter\tServer  ', IP: '192.0.2.20', Port: 28015 },
    ]);
    expect(parseMenuData(text, T0)).toEqual({
      saved: [
        { name: 'Erfundener Server | Monthly', address: A, lastConnected: 1_796_900_000_000 },
        { name: 'Zweiter Server', address: B, lastConnected: undefined },
      ],
      orphans: [],
      truncated: false,
    });
  });

  it('[AK Parser] Schlüssel in anderer Schreibweise, Port als Text', async () => {
    const text = JSON.stringify({ savedServers: [{ name: 'X', ip: '192.0.2.10', port: '28015' }] });
    expect(parseMenuData(text, T0).saved).toEqual([{ name: 'X', address: A, lastConnected: undefined }]);
  });

  it('[AK Parser] Felder des echten Clients: Address, ConnectionPort, LastConnected in Sekunden', async () => {
    const at = Date.UTC(2026, 11, 9, 20, 0, 0);
    const text = JSON.stringify({
      SavedServers: [{ Address: '192.0.2.10', ConnectionPort: 28015, LastConnected: at / 1000, Name: 'X' }],
      ReadNotifications: [],
    });
    expect(parseMenuData(text, T0)).toEqual({
      saved: [{ name: 'X', address: A, lastConnected: at }],
      orphans: [],
      truncated: false,
    });
  });

  it('[Review] beide Feldnamen im selben Eintrag: ConnectionPort und Address gehen vor, egal in welcher Reihenfolge', async () => {
    const text = JSON.stringify({
      SavedServers: [{ Name: 'X', Port: 28016, ConnectionPort: 28015, Address: '192.0.2.10', IP: '192.0.2.99' }],
    });
    expect(parseMenuData(text, T0).saved).toEqual([{ name: 'X', address: A, lastConnected: undefined }]);
  });

  it('[AK Parser] Zeitpunkt als Sekunden, Millisekunden, .NET-Ticks oder Datumstext; Unglaubwürdiges entfällt', async () => {
    const at = Date.UTC(2026, 11, 9, 20, 0, 0);
    expect(parseWhen(at / 1000, T0)).toBe(at);
    expect(parseWhen(at, T0)).toBe(at);
    expect(parseWhen(String(at / 1000), T0)).toBe(at);
    expect(parseWhen(621_355_968_000_000_000 + at * 10_000, T0)).toBe(at);
    expect(parseWhen('2026-12-09T20:00:00Z', T0)).toBe(at);
    for (const bad of [0, -5, 12, Number.NaN, Infinity, null, undefined, {}, 'gestern', T0 + 3 * 86_400_000]) {
      expect(parseWhen(bad, T0), String(bad)).toBeUndefined();
    }
  });

  it('[AK Parser] kaputt, falsche Form oder riesig: leere Liste, kein Fehler', async () => {
    for (const text of ['', '{', 'null', '[]', '"x"', '{"SavedServers":5}', '{"SavedServers":{"a":1}}']) {
      expect(parseMenuData(text, T0), text).toEqual({ saved: [], orphans: [], truncated: false });
    }
    const big = menu([{ Name: 'X', IP: '192.0.2.10', Port: 28015 }], { pad: 'x'.repeat(MENU_MAX_BYTES) });
    expect(parseMenuData(big, T0).saved).toEqual([]);
    // unbrauchbare Einträge fallen weg; hat einer einen Namen, aber keine verwertbare Adresse, bleibt der Name
    // als möglicher Widerspruch stehen (Nacharbeit, Fund 3)
    const mixed = JSON.stringify({
      SavedServers: [
        null,
        7,
        [],
        { Name: 'ohne Adresse' },
        { Name: 5, IP: '192.0.2.10', Port: 1 },
        { Name: 'kein IPv4', IP: 'beispiel.invalid', Port: 28015 },
        { Name: 'Port', IP: '192.0.2.10', Port: 99999 },
        { Name: '\u0000\u0007', IP: '192.0.2.10', Port: 28015 },
        { Name: 'gut', IP: '192.0.2.20', Port: 28015 },
      ],
    });
    expect(parseMenuData(mixed, T0)).toEqual({
      saved: [{ name: 'gut', address: B, lastConnected: undefined }],
      orphans: ['ohne Adresse', 'kein IPv4', 'Port'],
      truncated: false,
    });
  });

  it('[AK Parser] sehr viele Einträge und überlange Namen werden begrenzt', async () => {
    const many = menu(
      Array.from({ length: 3000 }, (_, i) => ({ Name: `S${i} ${'n'.repeat(300)}`, IP: '192.0.2.10', Port: 1 + i })),
    );
    const parsed = parseMenuData(many, T0);
    expect(parsed.saved.length).toBe(1000);
    expect(parsed.saved[0]!.name.length).toBe(100);
    // die Liste ist nicht vollständig gelesen: das steht dabei
    expect(parsed.truncated).toBe(true);
    expect(
      parseMenuData(
        menu(Array.from({ length: 1000 }, (_, i) => ({ Name: `S${i}`, IP: '192.0.2.10', Port: 1 + i }))),
        T0,
      ).truncated,
    ).toBe(false);
  });
});

describe('RCP-0037 Zuordnung', () => {
  const paired: PairedServer[] = [
    { relayId: 'r-1', name: 'Erfundener Server | Monthly', active: true },
    { relayId: 'r-2', name: 'Zweiter Server', active: false },
  ];
  const saved = (list: [string, { ip: string; port: number }, number?][], orphans: string[] = []): MenuData => ({
    saved: list.map(([name, address, lastConnected]) => ({ name, address, lastConnected })),
    orphans,
    truncated: false,
  });

  it('[AK Zuordnung] Vergleich der Namen: gekürzt wie bei der Kopplung, NFKC, klein, einfache Leerzeichen', async () => {
    expect(normalizeName('  ZWEITER\u00a0\u00a0Server\t')).toBe('zweiter server');
    expect(normalizeName('Ｓｅｒｖｅｒ ①')).toBe('server 1');
    expect(normalizeName(`${'a'.repeat(100)}B`)).toBe('a'.repeat(100));
  });

  it('[AK Zuordnung] eindeutig: Adresse → Eintrag des Clients → gleichnamiger gekoppelter Server', async () => {
    const list = saved([
      ['Erfundener Server | Monthly', A],
      ['ZWEITER  server', B],
    ]);
    expect(matchServer(B, list, paired)?.relayId).toBe('r-2');
    expect(matchServer(A, list, paired)?.relayId).toBe('r-1');
  });

  it('[AK Zuordnung] keiner: Adresse unbekannt oder kein gekoppelter Server heißt so', async () => {
    expect(matchServer(B, saved([]), paired)).toBeUndefined();
    expect(matchServer(B, saved([['Zweiter Server', A]]), paired)).toBeUndefined();
    expect(matchServer(B, saved([['Fremder Server', B]]), paired)).toBeUndefined();
    // gleiche IP, anderer Port ist ein anderer Server
    expect(matchServer({ ...B, port: 28016 }, saved([['Zweiter Server', B]]), paired)).toBeUndefined();
  });

  it('[AK Zuordnung] mehrdeutig: nichts wird gewählt', async () => {
    // zwei verschiedene Namen unter derselben Adresse
    expect(
      matchServer(
        B,
        saved([
          ['Zweiter Server', B],
          ['Erfundener Server | Monthly', B],
        ]),
        paired,
      ),
    ).toBeUndefined();
    // derselbe Name unter einer zweiten Adresse (widersprechender Eintrag)
    expect(
      matchServer(
        B,
        saved([
          ['Zweiter Server', B],
          ['Zweiter Server', A],
        ]),
        paired,
      ),
    ).toBeUndefined();
    // zwei gekoppelte Server mit gleichem Namen
    expect(
      matchServer(B, saved([['Zweiter Server', B]]), [
        ...paired,
        { relayId: 'r-3', name: 'zweiter server', active: false },
      ]),
    ).toBeUndefined();
    // derselbe Eintrag doppelt ist kein Widerspruch
    expect(
      matchServer(
        B,
        saved([
          ['Zweiter Server', B],
          ['Zweiter Server', B],
        ]),
        paired,
      )?.relayId,
    ).toBe('r-2');
  });

  it('[AK zuletzt gespielt] über dieselbe Zuordnung, nur bei eindeutigem Namen', async () => {
    const list = saved([
      ['Erfundener Server | Monthly', A, 1000],
      ['Erfundener Server | Monthly', A, 3000],
      ['Zweiter Server', B],
    ]);
    expect([...lastPlayedBy(list, paired)]).toEqual([['r-1', 3000]]);
    // derselbe Name unter zwei Adressen: kein Wert
    const twice = { ...list, saved: [...list.saved, ...saved([['Erfundener Server | Monthly', B, 9000]]).saved] };
    expect([...lastPlayedBy(twice, paired)]).toEqual([]);
    // zwei gekoppelte Server mit gleichem Namen: kein Wert
    expect([
      ...lastPlayedBy(list, [...paired, { relayId: 'r-3', name: 'Erfundener Server | Monthly', active: false }]),
    ]).toEqual([]);
  });
});

describe('RCP-0037 Nacharbeit: Einträge ohne verwertbare Adresse widersprechen (Fund 3)', () => {
  const paired: PairedServer[] = [
    { relayId: 'r-1', name: 'Erfundener Server | Monthly', active: true },
    { relayId: 'r-2', name: 'Zweiter Server', active: false },
  ];
  const parse = (list: Record<string, unknown>[]) => parseMenuData(JSON.stringify({ SavedServers: list }), T0);
  const good = { Name: 'Zweiter Server', IP: B.ip, Port: B.port, LastConnected: (T0 - 3_600_000) / 1000 };

  it('[Fund 3] gleichnamiger Eintrag mit Hostname, IPv6, ungültigem Port oder ohne Adresse: kein Wechsel, kein „zuletzt gespielt“', async () => {
    expect(matchServer(B, parse([good]), paired)?.relayId).toBe('r-2');
    expect([...lastPlayedBy(parse([good]), paired)]).toEqual([['r-2', T0 - 3_600_000]]);
    for (const other of [
      { Name: 'zweiter  SERVER', IP: 'spiel.beispiel.invalid', Port: 28015 },
      { Name: 'Zweiter Server', IP: '2001:db8::20', Port: 28015 },
      { Name: 'Zweiter Server', IP: '192.0.2.30', Port: 99999 },
      { Name: 'Zweiter Server', IP: '192.0.2.30' },
      { Name: 'Zweiter Server' },
      { Name: 'Zweiter Server', IP: 7, Port: 28015 },
    ]) {
      const data = parse([good, other]);
      expect(matchServer(B, data, paired), JSON.stringify(other)).toBeUndefined();
      expect([...lastPlayedBy(data, paired)], JSON.stringify(other)).toEqual([]);
    }
    // ein anderer Name ohne Adresse stört nicht
    expect(matchServer(B, parse([good, { Name: 'Ganz anderer', IP: 'x.invalid', Port: 1 }]), paired)?.relayId).toBe(
      'r-2',
    );
  });

  it('[Fund 3] mehr als 1000 Einträge: nichts wird zugeordnet (der Widerspruch könnte dahinter stehen)', async () => {
    const filler = Array.from({ length: 1000 }, (_, i) => ({ Name: `Füller ${i}`, IP: '192.0.2.200', Port: 1 + i }));
    const data = parse([good, ...filler, { Name: 'Zweiter Server', IP: '192.0.2.30', Port: 28015 }]);
    expect(data.truncated).toBe(true);
    expect(matchServer(B, data, paired)).toBeUndefined();
    expect([...lastPlayedBy(data, paired)]).toEqual([]);
    // genau 1000 Einträge sind noch vollständig
    expect(matchServer(B, parse([good, ...filler.slice(1)]), paired)?.relayId).toBe('r-2');
  });
});

describe('RCP-0037 Rust-Ordner', () => {
  const win = (env: Record<string, string> = {}) => ({
    platform: 'win32',
    env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)', ProgramFiles: 'C:\\Program Files', ...env },
    home: 'C:\\Users\\probe',
  });
  const VDF = 'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf';

  it('[AK Pfad] unter Windows über libraryfolders.vdf: die Bibliothek, in der Rust liegt', async () => {
    const fs = memFiles();
    fs.put(
      VDF,
      `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"C:\\\\Program Files (x86)\\\\Steam"\n\t\t"apps"\n\t\t{\n\t\t\t"252490"\t\t"5"\n\t\t}\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\Spiele"\n\t}\n}`,
      T0,
    );
    fs.dirs.add('D:\\Spiele\\steamapps\\common\\Rust');
    fs.put('D:\\Spiele\\steamapps\\common\\Rust\\RustClient.exe', 'x', T0);
    expect(await findRustDir(fs.port, win())).toBe('D:\\Spiele\\steamapps\\common\\Rust');
    // nur gelesen wurde die vdf-Datei
    expect(fs.reads().every((c) => c.includes('libraryfolders.vdf'))).toBe(true);
  });

  it('[AK Pfad] Rust in der Steam-Bibliothek selbst; ohne vdf oder ohne Rust: nichts', async () => {
    const fs = memFiles();
    expect(await findRustDir(fs.port, win())).toBeUndefined();
    fs.put(VDF, '"libraryfolders"\n{\n}', T0);
    expect(await findRustDir(fs.port, win())).toBeUndefined();
    fs.dirs.add('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Rust');
    fs.put('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Rust\\output_log.txt', '', T0);
    expect(await findRustDir(fs.port, win())).toBe('C:\\Program Files (x86)\\Steam\\steamapps\\common\\Rust');
  });

  it('[AK Pfad] unter Linux keine Suche; nur `RC_DESKTOP_RUST_DIR` (Tests) gilt, und nur ein echter Rust-Ordner', async () => {
    const fs = memFiles();
    expect(await findRustDir(fs.port, { platform: 'linux', env: {}, home: '/home/probe' })).toBeUndefined();
    expect(fs.calls).toEqual([]);
    const env = { platform: 'linux', env: { RC_DESKTOP_RUST_DIR: '/t/rust' }, home: '/home/probe' };
    expect(await findRustDir(fs.port, env)).toBeUndefined();
    fs.dirs.add('/t/rust');
    expect(await findRustDir(fs.port, env)).toBeUndefined();
    fs.put('/t/rust/output_log.txt', '', T0);
    expect(await findRustDir(fs.port, env)).toBe('/t/rust');
  });

  it('[AK Pfad] menu_data.json: unter Windows im Benutzerordner, sonst nur über `RC_DESKTOP_RUST_MENU`', async () => {
    expect(menuDataFile(win())).toBe(
      'C:\\Users\\probe\\AppData\\LocalLow\\Facepunch Studios LTD\\Rust\\menu_data.json',
    );
    expect(menuDataFile({ platform: 'linux', env: {}, home: '/home/probe' })).toBeUndefined();
    expect(menuDataFile({ platform: 'linux', env: { RC_DESKTOP_RUST_MENU: '/t/m.json' }, home: '' })).toBe('/t/m.json');
  });

  it('[AK Pfad] eingetragener Ordner: muss existieren und die erwartete Datei enthalten', async () => {
    const fs = memFiles();
    fs.dirs.add('D:\\Rust');
    fs.dirs.add('D:\\Leer');
    fs.put('D:\\Rust\\output_log.txt', '', T0);
    expect(await checkRustDir(fs.port, ' "D:\\Rust\\" ', 'win32')).toEqual({ ok: true, dir: 'D:\\Rust' });
    expect(await checkRustDir(fs.port, 'D:\\Leer', 'win32')).toMatchObject({ ok: false });
    expect(await checkRustDir(fs.port, 'D:\\Fehlt', 'win32')).toEqual({
      ok: false,
      text: 'Diesen Ordner gibt es nicht.',
    });
    expect(await checkRustDir(fs.port, 'Rust', 'win32')).toMatchObject({ ok: false });
    expect(await checkRustDir(fs.port, '', 'win32')).toMatchObject({ ok: false });
    expect(await checkRustDir(fs.port, `D:\\${'x'.repeat(500)}`, 'win32')).toMatchObject({ ok: false });
    expect(await checkRustDir(fs.port, 'D:\\Ru\u0000st', 'win32')).toMatchObject({ ok: false });
  });
});

describe('RCP-0037 Log schonend lesen', () => {
  const FILE = '/t/rust/output_log.txt';

  it('[AK inkrementell] liest nur neue Bytes; ohne Änderung gar nichts', async () => {
    const fs = memFiles();
    fs.put(FILE, 'Start\nConnecting: 192.0.2.10:28015\nLaden\n', T0);
    const tail = createLogTail(fs.port, FILE);
    expect(await tail.poll()).toMatchObject({ first: true, mtimeMs: T0, connects: [A] });
    // der Inhalt und danach die Bytes vor der Zeile für ihre Kennung
    expect(fs.reads()).toEqual([`read ${FILE} 0+41`, `read ${FILE} 0+6`]);

    fs.calls.length = 0;
    expect(await tail.poll()).toMatchObject({ first: false, mtimeMs: T0, connects: [] });
    // unverändert: ein `stat`, kein Lesen
    expect(fs.calls).toEqual([`stat ${FILE}`]);

    fs.calls.length = 0;
    fs.append(FILE, 'mehr\nConnecting: 192.0.2.20:28015\n', T0 + 5000);
    expect(await tail.poll()).toMatchObject({ first: false, mtimeMs: T0 + 5000, connects: [B] });
    // die Probe der letzten Bytes (Neuanlage?), dann nur der neue Teil ab der alten Größe, dann die Bytes vor der Zeile
    expect(fs.reads()).toEqual([`read ${FILE} 0+41`, `read ${FILE} 41+34`, `read ${FILE} 0+46`]);
  });

  it('[AK inkrementell] eine angefangene Zeile zählt erst, wenn sie fertig ist', async () => {
    const fs = memFiles();
    fs.put(FILE, 'Start\nConnecting: 192.0.2.2', T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([]);
    fs.append(FILE, '0:28015', T0 + 1);
    expect((await tail.poll())?.connects).toEqual([]);
    fs.append(FILE, '\n', T0 + 2);
    expect((await tail.poll())?.connects).toEqual([B]);
  });

  it('[AK inkrementell] in Blöcken von 64 KiB; eine Zeile über die Blockgrenze bleibt ganz', async () => {
    const fs = memFiles();
    const pad = `${'x'.repeat(99)}\n`.repeat(655) + 'y'.repeat(20);
    // die Zeile beginnt 16 Byte vor der Blockgrenze
    expect(pad.length).toBe(65_520);
    fs.put(FILE, `${pad}\nConnecting: 192.0.2.20:28015\nEnde\n`, T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([B]);
    expect(fs.reads().map((c) => c.split(' ')[2])).toEqual(['0+65536', '65536+19', '65265+256']);
  });

  it('[AK inkrementell] überlange Zeilen werden verworfen, auch wenn sie wie ein Treffer enden', async () => {
    const fs = memFiles();
    fs.put(
      FILE,
      `${'z'.repeat(10_000)}\nConnecting: 192.0.2.10:28015\n${'q'.repeat(200_000)}Connecting: 192.0.2.20:28015\n`,
      T0,
    );
    expect((await createLogTail(fs.port, FILE).poll())?.connects).toEqual([A]);
  });

  it('[AK inkrementell] ein sehr langes Log: beim ersten Lesen nur das Ende, ohne die angeschnittene Zeile', async () => {
    const fs = memFiles();
    const line = 'Connecting: 192.0.2.10:28015\n';
    const other = 'Connecting: 192.0.2.20:28015\n';
    // gelesen wird ab genau dem Anfang der zweiten Zeile; ob dort eine Zeile beginnt, ist nicht zu wissen: sie zählt nicht
    const filler = `${`${'a'.repeat(99)}\n`.repeat(TAIL_MAX_BYTES / 100).slice(0, TAIL_MAX_BYTES - 59)}\n`;
    const data = Buffer.from(line + other + filler + line);
    expect(data.length - TAIL_MAX_BYTES).toBe(line.length);
    fs.put(FILE, data, T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([A]);
    expect(fs.reads()[0]).toBe(`read ${FILE} ${data.length - TAIL_MAX_BYTES}+65536`);
    // 64 Blöcke und einmal die Bytes vor dem Treffer
    expect(fs.reads().length).toBe(65);
  });

  it('[AK Neuanlage] kleinere Datei: von vorn, die neue Verbindung zählt', async () => {
    const fs = memFiles();
    fs.put(FILE, `${'alt\n'.repeat(100)}Connecting: 192.0.2.10:28015\n`, T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([A]);
    fs.put(FILE, 'neu\nConnecting: 192.0.2.20:28015\n', T0 + 60_000);
    expect(await tail.poll()).toMatchObject({ first: false, mtimeMs: T0 + 60_000, connects: [B] });
  });

  it('[AK Neuanlage] neue Datei, die schon länger ist als der alte Stand: an den geänderten Bytes erkannt', async () => {
    const fs = memFiles();
    fs.put(FILE, 'kurzes altes Log\n', T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([]);
    fs.put(FILE, `Connecting: 192.0.2.20:28015\n${'neu\n'.repeat(50)}`, T0 + 60_000);
    expect((await tail.poll())?.connects).toEqual([B]);
  });

  it('[AK Neuanlage] Datei fehlt zwischendurch (Spielstart): danach von vorn', async () => {
    const fs = memFiles();
    fs.put(FILE, 'Connecting: 192.0.2.10:28015\n', T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([A]);
    fs.remove(FILE);
    expect(await tail.poll()).toBeUndefined();
    fs.put(FILE, 'Connecting: 192.0.2.10:28015\n', T0 + 1);
    // die Zeile wird wieder gemeldet; ob sie schon angewendet wurde, entscheidet die Erkennung an der Kennung
    expect(await tail.poll()).toMatchObject({ first: false, mtimeMs: T0 + 1, connects: [A] });
  });

  it('[AK Fehler] gesperrte Datei: still, später geht es an derselben Stelle weiter', async () => {
    const fs = memFiles();
    fs.put(FILE, 'a\n', T0);
    const tail = createLogTail(fs.port, FILE);
    expect((await tail.poll())?.connects).toEqual([]);
    fs.append(FILE, 'Connecting: 192.0.2.20:28015\n', T0 + 1);
    fs.lock(true);
    expect(await tail.poll()).toBeUndefined();
    expect(await tail.poll()).toBeUndefined();
    fs.lock(false);
    expect((await tail.poll())?.connects).toEqual([B]);
    expect((await tail.poll())?.connects).toEqual([]);
  });

  it('[AK Port] das echte Dateisystem liest einen Bereich und meldet Fehlendes ohne Fehler', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0037-'));
    try {
      const file = path.join(dir, 'output_log.txt');
      writeFileSync(file, 'abcdefghij');
      const real = nodeClientFiles();
      expect(await real.stat(file)).toMatchObject({ size: 10, dir: false });
      expect((await real.stat(dir))?.dir).toBe(true);
      expect((await real.read(file, 2, 3))?.toString()).toBe('cde');
      expect((await real.read(file, 8, 100))?.toString()).toBe('ij');
      expect((await real.read(file, 50, 10))?.length).toBe(0);
      expect(await real.stat(path.join(dir, 'fehlt'))).toBeUndefined();
      expect(await real.read(path.join(dir, 'fehlt'), 0, 10)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RCP-0037 Erkennung', () => {
  const DIR = '/t/rust';
  const LOG = `${DIR}/output_log.txt`;
  const MENU = '/t/menu_data.json';
  const MENU_TEXT = menu([
    { Name: 'Erfundener Server | Monthly', IP: A.ip, Port: A.port, LastConnected: (T0 - 3 * 86_400_000) / 1000 },
    { Name: 'Zweiter Server', IP: B.ip, Port: B.port, LastConnected: (T0 - 3_600_000) / 1000 },
  ]);

  function setup(opts: { enabled?: boolean; log?: string; logAge?: number } = {}) {
    const time = { t: T0 };
    const fs = memFiles();
    fs.dirs.add(DIR);
    if (opts.log !== undefined) fs.put(LOG, opts.log, T0 - (opts.logAge ?? 0));
    fs.put(MENU, MENU_TEXT, T0 - 86_400_000);
    const db = openDb(':memory:');
    const store = createStore(db);
    if (opts.enabled ?? true) store.write('desktopAutoServer', { enabled: true, rustDir: '' });
    const paired: PairedServer[] = [
      { relayId: 'r-1', name: 'Erfundener Server | Monthly', active: true },
      { relayId: 'r-2', name: 'Zweiter Server', active: false },
    ];
    const detected: string[] = [];
    const logs: string[] = [];
    let changes = 0;
    const use = (relayId: string) => {
      for (const p of paired) p.active = p.relayId === relayId;
      return true;
    };
    /** Eine (weitere) Erkennung auf demselben Datenordner und denselben Dateien: wie ein Neustart der App */
    const create = () =>
      createAutoServer({
        store,
        files: fs.port,
        env: { platform: 'linux', env: { RC_DESKTOP_RUST_DIR: DIR, RC_DESKTOP_RUST_MENU: MENU }, home: '/home/probe' },
        now: () => time.t,
        servers: () => paired,
        activate: use,
        onDetected: (relayId, name) => void detected.push(`${relayId} ${name}`),
        onChange: () => void changes++,
        log: (area, text) => void logs.push(`${area}: ${text}`),
      });
    const auto = create();
    const active = () => paired.find((p) => p.active)?.relayId;
    return { auto, create, fs, time, paired, detected, logs, active, use, store, db, changes: () => changes };
  }

  it('[AK aus] Standard aus: kein einziger Dateizugriff, kein Wechsel, kein „zuletzt gespielt“', async () => {
    const s = setup({ enabled: false, log: 'Connecting: 192.0.2.20:28015\n' });
    expect(s.auto.state()).toEqual({
      enabled: false,
      detect: true,
      fights: false,
      rustDir: '',
      found: null,
      status: 'off',
    });
    for (let i = 0; i < 5; i++) await s.auto.tick();
    expect(s.auto.lastPlayed().size).toBe(0);
    s.auto.state();
    expect(s.fs.calls).toEqual([]);
    expect(s.active()).toBe('r-1');
    expect(s.detected).toEqual([]);
  });

  it('[AK Wechsel] eine neue `Connecting:`-Zeile macht den zugeordneten Server aktiv und meldet ihn', async () => {
    const s = setup({ log: 'Start\n' });
    await s.auto.tick();
    expect(s.auto.state()).toEqual({
      enabled: true,
      detect: true,
      fights: false,
      rustDir: '',
      found: DIR,
      status: 'ok',
    });
    expect(s.active()).toBe('r-1');
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 10_000);
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    expect(s.detected).toEqual(['r-2 Zweiter Server']);
  });

  it('[AK Wechsel] mehrere neue Zeilen in einem Takt: die letzte gilt', async () => {
    const s = setup({ log: '' });
    await s.auto.tick();
    s.use('r-2');
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\nx\nConnecting: 192.0.2.10:28015\n', T0 + 1);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected).toEqual(['r-1 Erfundener Server | Monthly']);
  });

  it('[AK Wechsel] schon aktiv: kein Wechsel und keine Meldung', async () => {
    const s = setup({ log: '' });
    await s.auto.tick();
    s.fs.append(LOG, 'Connecting: 192.0.2.10:28015\n', T0 + 1);
    await s.auto.tick();
    expect(s.detected).toEqual([]);
  });

  it('[AK manuell] ein Wechsel von Hand bleibt: ohne neue Zeile schaltet kein Takt zurück', async () => {
    const s = setup({ log: 'Connecting: 192.0.2.20:28015\n' });
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    s.use('r-1');
    for (let i = 0; i < 20; i++) {
      s.time.t += 10_000;
      await s.auto.tick();
    }
    expect(s.active()).toBe('r-1');
    expect(s.detected.length).toBe(1);
    // auch geänderte Zeit oder neue andere Zeilen lösen nichts aus
    s.fs.append(LOG, 'Laden fertig\n', s.time.t);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    // erst eine neue Verbindung des Spiels
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', s.time.t);
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
  });

  it('[AK erstes Lesen] der letzte Treffer zählt nur, wenn das Log in den letzten 15 Minuten geändert wurde', async () => {
    const fresh = setup({
      log: 'Connecting: 192.0.2.10:28015\nConnecting: 192.0.2.20:28015\n',
      logAge: FRESH_MS - 1000,
    });
    await fresh.auto.tick();
    expect(fresh.active()).toBe('r-2');

    const old = setup({ log: 'Connecting: 192.0.2.20:28015\n', logAge: FRESH_MS + 1000 });
    await old.auto.tick();
    expect(old.active()).toBe('r-1');
    expect(old.detected).toEqual([]);
    // die alte Zeile wird auch später nicht nachgeholt
    old.fs.append(LOG, 'weiter\n', T0 + 1);
    await old.auto.tick();
    expect(old.active()).toBe('r-1');
  });

  it('[AK Zuordnung] unbekannte Adresse oder mehrdeutige Liste: kein Wechsel', async () => {
    const s = setup({ log: '' });
    await s.auto.tick();
    s.fs.append(LOG, 'Connecting: 192.0.2.99:28015\n', T0 + 1);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    // der Name von r-2 steht jetzt unter zwei Adressen
    s.fs.put(
      MENU,
      menu([
        { Name: 'Zweiter Server', IP: B.ip, Port: B.port },
        { Name: 'Zweiter Server', IP: '192.0.2.30', Port: 28015 },
      ]),
      T0 + 2,
    );
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 3);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected).toEqual([]);
  });

  it('[AK Fehler] fehlendes Log, fehlende oder kaputte Serverliste: still, Stand sagt warum', async () => {
    const s = setup();
    // Rust ist installiert, aber noch nie gestartet: der Ordner gilt, das Log fehlt
    s.fs.put(`${DIR}/RustClient.exe`, 'x', T0);
    await s.auto.tick();
    expect(s.auto.state().status).toBe('no-log');
    expect(s.auto.state().found).toBe(DIR);
    s.fs.put(LOG, '', T0);
    s.fs.remove(MENU);
    await s.auto.tick();
    expect(s.auto.state().status).toBe('no-menu');
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 1);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    s.fs.put(MENU, '{kaputt', T0 + 2);
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 3);
    s.time.t += 61_000;
    await s.auto.tick();
    expect(s.auto.state().status).toBe('ok');
    expect(s.active()).toBe('r-1');
  });

  it('[AK Fehler] ohne Rust-Ordner: neu gesucht wird höchstens alle 5 Minuten', async () => {
    const s = setup({ log: '' });
    s.fs.dirs.delete(DIR);
    await s.auto.tick();
    expect(s.auto.state()).toMatchObject({ found: null, status: 'no-folder' });
    const after = s.fs.calls.length;
    for (let i = 0; i < 10; i++) {
      s.time.t += 10_000;
      await s.auto.tick();
    }
    expect(s.fs.calls.length).toBe(after);
    s.fs.dirs.add(DIR);
    s.time.t += SEARCH_RETRY_MS;
    await s.auto.tick();
    expect(s.auto.state()).toMatchObject({ found: DIR, status: 'ok' });
  });

  it('[AK schonend] ein ruhiger Takt kostet ein `stat` des Logs; die Serverliste höchstens alle 60 s', async () => {
    const s = setup({ log: 'Start\n' });
    await s.auto.tick();
    s.fs.calls.length = 0;
    for (let i = 0; i < 5; i++) {
      s.time.t += 10_000;
      await s.auto.tick();
    }
    expect(s.fs.calls).toEqual(Array.from({ length: 5 }, () => `stat ${LOG}`));
    s.time.t += 20_000;
    await s.auto.tick();
    expect(s.fs.calls.slice(5)).toEqual([`stat ${LOG}`, `stat ${MENU}`]);
    expect(s.fs.reads()).toEqual([]);
  });

  it('[AK Einstellung] einschalten liest sofort; ausschalten beendet jeden Zugriff; der Stand übersteht einen Neustart', async () => {
    const s = setup({ enabled: false, log: 'Connecting: 192.0.2.20:28015\n' });
    expect(await s.auto.set({ enabled: true })).toEqual({
      ok: true,
      state: { enabled: true, detect: true, fights: false, rustDir: '', found: DIR, status: 'ok' },
    });
    expect(s.active()).toBe('r-2');
    expect(s.store.read('desktopAutoServer', null)).toEqual({
      enabled: true,
      detect: true,
      fights: false,
      rustDir: '',
      // nur eine gekürzte Kennung der zuletzt bewerteten Zeile, keine Adresse
      seen: expect.stringMatching(/^[0-9a-f]{16}$/),
    });
    expect(s.changes()).toBeGreaterThan(0);

    await s.auto.set({ enabled: false });
    s.fs.calls.length = 0;
    s.use('r-1');
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 1);
    await s.auto.tick();
    expect(s.fs.calls).toEqual([]);
    expect(s.active()).toBe('r-1');
    // unbekannte Felder und falsche Typen ändern nichts
    for (const bad of [null, 5, 'an', { enabled: 'ja' }, { rustDir: 7 }, { fremd: true }]) {
      expect(await s.auto.set(bad)).toMatchObject({ ok: true, state: { enabled: false, rustDir: '' } });
    }
    expect(s.fs.calls).toEqual([]);
  });

  it('[AK Einstellung] eingetragener Ordner wird geprüft, gilt vor der Suche und lässt sich wieder leeren', async () => {
    const s = setup({ log: '' });
    s.fs.dirs.add('/anders/Rust');
    s.fs.put('/anders/Rust/output_log.txt', 'Connecting: 192.0.2.20:28015\n', T0);
    expect(await s.auto.set({ rustDir: '/gibt/es/nicht' })).toEqual({
      ok: false,
      text: 'Diesen Ordner gibt es nicht.',
    });
    expect(s.auto.state().rustDir).toBe('');
    expect(await s.auto.set({ rustDir: '/anders/Rust' })).toMatchObject({
      ok: true,
      state: { rustDir: '/anders/Rust', found: '/anders/Rust', status: 'ok' },
    });
    // der neue Ordner wird sofort gelesen
    expect(s.active()).toBe('r-2');
    expect(await s.auto.set({ rustDir: '  ' })).toMatchObject({ ok: true, state: { rustDir: '', found: DIR } });
  });

  it('[AK zuletzt gespielt] je gekoppeltem Server aus der Serverliste des Clients, nur mit eingeschalteter Erkennung', async () => {
    const s = setup({ log: '' });
    // vor dem ersten Takt ist nichts gelesen
    expect(s.auto.lastPlayed().size).toBe(0);
    await s.auto.tick();
    expect([...s.auto.lastPlayed()]).toEqual([
      ['r-1', T0 - 3 * 86_400_000],
      ['r-2', T0 - 3_600_000],
    ]);
    // aus dem gelesenen Stand, ohne eigenen Dateizugriff
    s.fs.calls.length = 0;
    s.auto.lastPlayed();
    expect(s.fs.calls).toEqual([]);
    await s.auto.set({ enabled: false });
    expect(s.auto.lastPlayed().size).toBe(0);
  });

  // --- Nacharbeit nach Review ---

  it('[Fund 2] Serverliste im Moment des Treffers gesperrt: der nächste Takt ordnet zu', async () => {
    const s = setup({ log: '' });
    await s.auto.tick();
    // die Liste hat sich geändert und ist gerade nicht lesbar
    s.fs.put(MENU, MENU_TEXT + ' ', T0 + 1);
    s.fs.lock(true);
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 2);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    s.fs.lock(false);
    s.time.t += 10_000;
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    expect(s.detected).toEqual(['r-2 Zweiter Server']);
  });

  it('[Fund 2] halb geschriebene Liste bzw. Server landet erst nach dem Verbinden dort: Zuordnung, sobald sich die Datei ändert', async () => {
    const s = setup({ log: '' });
    const onlyFirst = menu([{ Name: 'Erfundener Server | Monthly', IP: A.ip, Port: A.port }]);
    s.fs.put(MENU, onlyFirst, T0);
    await s.auto.tick();
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 1);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    // halb geschrieben
    s.fs.put(MENU, MENU_TEXT.slice(0, 40), T0 + 2);
    s.time.t += 10_000;
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    // unverändert: ein `stat` der Liste, kein neues Lesen
    s.fs.calls.length = 0;
    s.time.t += 10_000;
    await s.auto.tick();
    expect(s.fs.calls).toEqual([`stat ${LOG}`, `stat ${MENU}`]);
    // fertig geschrieben, 30 s nach dem Treffer
    s.fs.put(MENU, MENU_TEXT, T0 + 3);
    s.time.t += 10_000;
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    expect(s.detected).toEqual(['r-2 Zweiter Server']);
    // danach ist die Adresse erledigt: ein Wechsel von Hand bleibt, auch wenn sich die Liste wieder ändert
    s.use('r-1');
    s.fs.put(MENU, MENU_TEXT + '\n', T0 + 4);
    s.time.t += 10_000;
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
  });

  it('[Fund 2] nach 60 s wird eine nicht zugeordnete Adresse nicht mehr nachgeholt', async () => {
    const s = setup({ log: '' });
    s.fs.put(MENU, menu([]), T0);
    await s.auto.tick();
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 1);
    await s.auto.tick();
    s.time.t += PENDING_MS + 1000;
    s.fs.put(MENU, MENU_TEXT, T0 + 2);
    await s.auto.tick();
    s.time.t += 10_000;
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected).toEqual([]);
  });

  it('[Hinweis Wechsel von Hand] Neustart der App bei laufendem Spiel wendet dieselbe Zeile nicht noch einmal an', async () => {
    const s = setup({ log: 'Start\nConnecting: 192.0.2.20:28015\n' });
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    s.use('r-1');
    // Neustart: neues Modul, derselbe Datenordner, dasselbe (frische) Log
    const again = s.create();
    await again.tick();
    s.time.t += 10_000;
    await again.tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected.length).toBe(1);
    // das Log wächst ohne neue Verbindung: weiter nichts
    s.fs.append(LOG, 'Laden fertig\n', s.time.t);
    await again.tick();
    expect(s.active()).toBe('r-1');
    // eine neue Verbindung des Spiels (andere Zeile) gilt wieder
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', s.time.t);
    await again.tick();
    expect(s.active()).toBe('r-2');
    // auch ein Treffer, der nichts geändert hat (Server war schon aktiv), wird nach einem Neustart nicht nachgeholt
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', s.time.t + 1);
    await again.tick();
    s.use('r-1');
    await s.create().tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected.length).toBe(2);
  });

  it('[Hinweis Wechsel von Hand] Änderungen an Schalter oder Ordner wenden die alte Zeile nicht noch einmal an', async () => {
    const s = setup({ log: 'Connecting: 192.0.2.20:28015\n' });
    s.fs.put(`${DIR}/RustClient.exe`, 'x', T0);
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    s.use('r-1');
    await s.auto.set({ enabled: false });
    await s.auto.set({ enabled: true });
    expect(s.active()).toBe('r-1');
    // denselben Ordner von Hand eintragen und wieder leeren
    await s.auto.set({ rustDir: DIR });
    await s.auto.set({ rustDir: '' });
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected.length).toBe(1);
  });

  it('[Hinweis Wechsel von Hand] ein einzelner Fehler beim Zugriff auf das Log wendet die alte Zeile nicht noch einmal an', async () => {
    const s = setup({ log: 'Connecting: 192.0.2.20:28015\n' });
    s.fs.put(`${DIR}/RustClient.exe`, 'x', T0);
    await s.auto.tick();
    s.use('r-1');
    // ein Takt lang ist die Datei nicht zu sehen, danach unverändert wieder da
    s.fs.remove(LOG);
    await s.auto.tick();
    expect(s.auto.state().status).toBe('no-log');
    s.fs.put(LOG, 'Connecting: 192.0.2.20:28015\n', T0);
    await s.auto.tick();
    expect(s.auto.state().status).toBe('ok');
    expect(s.active()).toBe('r-1');
    // ebenso nach einer gesperrten Datei
    s.fs.append(LOG, 'x\n', T0 + 1);
    s.fs.lock(true);
    await s.auto.tick();
    s.fs.lock(false);
    await s.auto.tick();
    expect(s.active()).toBe('r-1');
    expect(s.detected.length).toBe(1);
  });

  it('[Fund 6] ein werfender Takt endet still mit einer Log-Zeile ohne Pfad; der nächste läuft wieder', async () => {
    const s = setup({ log: '' });
    await s.auto.tick();
    s.fs.breakAll(true);
    s.fs.append(LOG, 'Connecting: 192.0.2.20:28015\n', T0 + 1);
    await expect(s.auto.tick()).resolves.toBeUndefined();
    await expect(s.auto.tick()).resolves.toBeUndefined();
    // eine Zeile, nur die Art des Fehlers
    expect(s.logs).toEqual(['app: Erkennung des Servers fehlgeschlagen: Error']);
    expect(s.logs.join()).not.toContain(DIR);
    s.fs.breakAll(false);
    await s.auto.tick();
    expect(s.active()).toBe('r-2');
    // auch `set` wirft nicht nach außen durch den Takt
    s.fs.breakAll(true);
    await expect(s.auto.set({ enabled: false })).resolves.toMatchObject({ ok: true });
    // und ein werfender Rückruf (z. B. Datenbank) beendet nichts
    s.fs.breakAll(false);
    const bad = createAutoServer({
      store: s.store,
      files: s.fs.port,
      env: { platform: 'linux', env: { RC_DESKTOP_RUST_DIR: DIR, RC_DESKTOP_RUST_MENU: MENU }, home: '' },
      now: () => s.time.t,
      servers: () => {
        throw new Error('kaputt');
      },
      activate: () => true,
      onDetected: () => {},
      onChange: () => {
        throw new Error('auch kaputt');
      },
    });
    await bad.set({ enabled: true });
    s.fs.append(LOG, 'Connecting: 192.0.2.10:28015\n', T0 + 2);
    await expect(bad.tick()).resolves.toBeUndefined();
  });

  it('[Fund 1] ein langsames Laufwerk hält nichts an: läuft ein Takt noch, beginnt kein zweiter', async () => {
    const s = setup({ log: '' });
    await s.auto.tick();
    let release: (() => void) | undefined;
    const slow = s.fs.port.stat;
    s.fs.port.stat = async (file) => {
      await new Promise<void>((r) => (release = r));
      return slow(file);
    };
    s.fs.calls.length = 0;
    const first = s.auto.tick();
    const second = s.auto.tick();
    const third = s.auto.tick();
    await Promise.all([second, third]);
    // die späteren Aufrufe kehren sofort zurück, ohne eigenen Zugriff
    expect(s.fs.calls).toEqual([]);
    await new Promise((r) => setTimeout(r, 0));
    release!();
    await first;
    expect(s.fs.calls).toEqual([`stat ${LOG}`]);
    s.fs.port.stat = slow;
    await s.auto.tick();
    expect(s.fs.calls.length).toBe(2);
  });
});

describe('RCP-0037 Nacharbeit: nur Laufwerkspfade (Fund 1)', () => {
  const UNC = [
    '\\\\fremder-host\\freigabe\\Rust',
    '//fremder-host/freigabe/Rust',
    '\\\\?\\C:\\Spiele\\Rust',
    '\\\\.\\C:\\Spiele\\Rust',
    '\\\\?\\UNC\\fremder-host\\freigabe\\Rust',
    'C:Rust',
    'C:\\\\fremder-host\\Rust',
    '\\Rust',
    'Rust',
  ];

  it('[Fund 1] `isLocalPath`: unter Windows nur `X:\\…`', async () => {
    for (const ok of ['C:\\Spiele\\Rust', 'd:/Spiele/Rust', 'Z:\\']) expect(isLocalPath(ok, 'win32'), ok).toBe(true);
    for (const bad of UNC) expect(isLocalPath(bad, 'win32'), bad).toBe(false);
    expect(isLocalPath('/t/rust', 'linux')).toBe(true);
    expect(isLocalPath('rust', 'linux')).toBe(false);
  });

  it('[Fund 1] eingetragener Ordner: UNC- und Gerätepfade werden ohne einen einzigen Dateizugriff abgelehnt', async () => {
    const fs = memFiles();
    for (const bad of UNC) expect(await checkRustDir(fs.port, bad, 'win32'), bad).toMatchObject({ ok: false });
    expect(await isRustDir(fs.port, UNC[0]!, 'win32')).toBe(false);
    expect(fs.calls).toEqual([]);
  });

  it('[Fund 1] `rc:auto-server-set` mit Netzwerkpfad bei ausgeschalteter Erkennung: kein Zugriff, nichts gespeichert', async () => {
    const fs = memFiles();
    const db = openDb(':memory:');
    const auto = createAutoServer({
      store: createStore(db),
      files: fs.port,
      env: { platform: 'win32', env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, home: 'C:\\Users\\probe' },
      now: () => T0,
      servers: () => [],
      activate: () => false,
      onDetected: () => {},
      onChange: () => {},
    });
    for (const bad of UNC) expect(await auto.set({ rustDir: bad }), bad).toMatchObject({ ok: false });
    expect(fs.calls).toEqual([]);
    expect(auto.state().rustDir).toBe('');
    expect(createStore(db).read('desktopAutoServer', null)).toBe(null);
  });

  it('[Fund 1] Suche: Netzwerkpfade aus der vdf, aus der Umgebung und ein manipulierter Datenordner werden nie angefasst', async () => {
    const fs = memFiles();
    const VDF = 'C:\\Program Files (x86)\\Steam\\steamapps\\libraryfolders.vdf';
    fs.put(
      VDF,
      `"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"\\\\\\\\fremder-host\\\\freigabe"\n\t}\n\t"1"\n\t{\n\t\t"path"\t\t"D:\\\\Spiele"\n\t}\n}`,
      T0,
    );
    fs.dirs.add('D:\\Spiele\\steamapps\\common\\Rust');
    fs.put('D:\\Spiele\\steamapps\\common\\Rust\\RustClient.exe', 'x', T0);
    const env = (e: Record<string, string>, home = 'C:\\Users\\probe') => ({ platform: 'win32', env: e, home });
    expect(await findRustDir(fs.port, env({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }))).toBe(
      'D:\\Spiele\\steamapps\\common\\Rust',
    );
    expect(fs.calls.some((c) => c.includes('fremder-host'))).toBe(false);
    // Umgebungsvariablen mit Netzwerkpfaden
    fs.calls.length = 0;
    expect(
      await findRustDir(fs.port, env({ RC_DESKTOP_RUST_DIR: '\\\\fremder-host\\freigabe\\Rust' })),
    ).toBeUndefined();
    expect(
      await findRustDir(
        fs.port,
        env({ 'ProgramFiles(x86)': '\\\\fremder-host\\prog', ProgramFiles: '//fremder-host/p' }),
      ),
    ).toBeUndefined();
    // seit RCP-0048 sieht die Suche nach, welche Laufwerke es gibt (je ein `stat` auf `C:\\` bis `Z:\\`); sonst nichts
    expect(fs.calls.filter((c) => !/^stat [C-Z]:\\$/.test(c))).toEqual([]);
    expect(menuDataFile(env({}, '\\\\fremder-host\\profile\\probe'))).toBeUndefined();
    expect(menuDataFile(env({ RC_DESKTOP_RUST_MENU: '\\\\fremder-host\\x\\menu_data.json' }))).toBeUndefined();
    // ein Netzwerkpfad, der an der Prüfung vorbei in den Einstellungen steht
    const db = openDb(':memory:');
    createStore(db).write('desktopAutoServer', { enabled: true, rustDir: '\\\\fremder-host\\freigabe\\Rust' });
    const auto = createAutoServer({
      store: createStore(db),
      files: fs.port,
      env: env({}, '\\\\fremder-host\\profile\\probe'),
      now: () => T0,
      servers: () => [],
      activate: () => false,
      onDetected: () => {},
      onChange: () => {},
    });
    await auto.tick();
    expect(auto.state().status).toBe('no-folder');
    expect(fs.calls.filter((c) => !/^stat [C-Z]:\\$/.test(c))).toEqual([]);
  });
});

describe('RCP-0037 Nacharbeit: Lesefehler und Kennung der Zeile (Fund 4)', () => {
  const FILE = '/t/rust/output_log.txt';
  const line = 'Connecting: 192.0.2.20:28015\n';

  it('[Fund 4] Lesefehler mitten im ersten Durchgang (unter 4 MiB): nichts gilt als gelesen, der Treffer kommt beim nächsten Mal', async () => {
    const fs = memFiles();
    fs.put(FILE, `${line}${`${'x'.repeat(99)}\n`.repeat(2000)}`, T0);
    const tail = createLogTail(fs.port, FILE);
    // der Treffer steht im ersten Block, der zweite Block scheitert
    fs.failReadFrom(65_536);
    expect(await tail.poll()).toBeUndefined();
    const read = await tail.poll();
    expect(read).toMatchObject({ first: true, connects: [B] });
    expect(read!.id).toMatch(/^[0-9a-f]{16}$/);
    expect(await tail.poll()).toMatchObject({ first: false, connects: [] });
  });

  it('[Fund 4] dasselbe über 4 MiB (nur das Ende wird gelesen)', async () => {
    const fs = memFiles();
    const data = Buffer.concat([
      Buffer.alloc(1000, 'a'),
      Buffer.from(`\n${line}`),
      Buffer.from(`${'x'.repeat(99)}\n`.repeat(TAIL_MAX_BYTES / 100 - 5)),
    ]);
    expect(data.length).toBeGreaterThan(TAIL_MAX_BYTES);
    fs.put(FILE, data, T0);
    const tail = createLogTail(fs.port, FILE);
    fs.failReadFrom(2_000_000);
    expect(await tail.poll()).toBeUndefined();
    expect(await tail.poll()).toMatchObject({ first: true, connects: [B] });
  });

  it('[Fund 4] auch später: scheitert ein Block oder das Lesen der Bytes vor dem Treffer, geht kein Treffer verloren', async () => {
    const fs = memFiles();
    fs.put(FILE, 'Start\n', T0);
    const tail = createLogTail(fs.port, FILE);
    await tail.poll();
    fs.append(FILE, `${line}${`${'x'.repeat(99)}\n`.repeat(1000)}`, T0 + 1);
    fs.failReadFrom(65_536);
    expect(await tail.poll()).toBeUndefined();
    expect(await tail.poll()).toMatchObject({ first: false, connects: [B] });
  });

  it('[Hinweis] Kennung: dieselbe Zeile derselben Datei immer gleich, andere Lage oder anderer Vorlauf anders; kein Inhalt darin', async () => {
    const id = async (text: string) => {
      const fs = memFiles();
      fs.put(FILE, text, T0);
      return (await createLogTail(fs.port, FILE).poll())?.id;
    };
    const base = await id(`Start\n${line}`);
    expect(base).toMatch(/^[0-9a-f]{16}$/);
    expect(await id(`Start\n${line}`)).toBe(base);
    // weiteres Wachstum der Datei ändert die Kennung der Zeile nicht
    expect(await id(`Start\n${line}Laden\nfertig\n`)).toBe(base);
    expect(await id(`Start!\n${line}`)).not.toBe(base);
    expect(await id(`Stopp\n${line}`)).not.toBe(base);
    expect(await id('Start\nConnecting: 192.0.2.10:28015\n')).not.toBe(base);
    // ohne Treffer keine Kennung
    expect(await id('Start\n')).toBeUndefined();
    // unabhängig davon, wo das Lesen begann: einmal als langes Log nur vom Ende her, einmal mitgelesen
    const long = `${'x'.repeat(99)}\n`.repeat(TAIL_MAX_BYTES / 100 + 10);
    const grown = memFiles();
    grown.put(FILE, long, T0);
    const tail = createLogTail(grown.port, FILE);
    await tail.poll();
    grown.append(FILE, line, T0 + 1);
    expect((await tail.poll())?.id).toBe(await id(long + line));
    // gleiche Lage und gleiche 256 Byte davor ergeben dieselbe Kennung
    const pad = 'p'.repeat(5000 - 256);
    expect(await id(`${pad}${'q'.repeat(255)}\n${line}`)).toBe(
      await id(`${'r'.repeat(5000 - 256)}${'q'.repeat(255)}\n${line}`),
    );
  });
});

describe('RCP-0037 im Kern der App', () => {
  const dirs: string[] = [];
  afterAll(() => {
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  function setup() {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0037-'));
    dirs.push(dir);
    const rust = path.join(dir, 'Rust');
    mkdirSync(rust);
    const log = path.join(rust, 'output_log.txt');
    const menuFile = path.join(dir, 'menu_data.json');
    writeFileSync(log, 'Start\n');
    writeFileSync(
      menuFile,
      menu([
        {
          Name: 'Erfundener Server | Monthly',
          IP: A.ip,
          Port: A.port,
          LastConnected: Math.floor(Date.now() / 1000) - 7200,
        },
        { Name: 'Zweiter Server', IP: B.ip, Port: B.port },
      ]),
    );
    const db = openDb(':memory:');
    db.insert(servers)
      .values([
        { relayId: 'r-1', name: 'Erfundener Server | Monthly' },
        { relayId: 'r-2', name: 'Zweiter Server' },
      ])
      .run();
    db.insert(rustState).values({ key: 'activeServer', value: 'r-1' }).run();
    const logs: string[] = [];
    const core = createDesktopCore({
      db,
      auth: {} as never,
      push: {} as never,
      relay: {} as never,
      log: (area, text) => void logs.push(`${area}: ${text}`),
      onChange: () => {},
      client: {
        files: nodeClientFiles(),
        env: { platform: 'linux', env: { RC_DESKTOP_RUST_DIR: rust, RC_DESKTOP_RUST_MENU: menuFile }, home: dir },
      },
    });
    return { core, db, log, logs, rust };
  }
  const active = (core: ReturnType<typeof setup>['core']) => core.state().servers.find((s) => s.active)?.relayId;

  it('[AK Protokoll] der automatische Wechsel steht als Ereignis im Protokoll und im Log, sonst nichts aus den Dateien', async () => {
    const { core, db, log, logs } = setup();
    expect(core.state().servers.some((s) => 'lastPlayed' in s)).toBe(false);
    expect(await core.autoServer.set({ enabled: true })).toMatchObject({ ok: true, state: { status: 'ok' } });
    expect(active(core)).toBe('r-1');
    writeFileSync(log, 'Start\nErfundener Spieler 76561190000000099 meldet sich an\nConnecting: 192.0.2.20:28015\n');
    await core.autoServer.tick();
    expect(active(core)).toBe('r-2');
    const rows = db.select().from(eventLog).all();
    expect(rows.map((r) => [r.relayId, r.kind, r.text, r.data])).toEqual([
      ['r-2', 'connection', 'Server automatisch erkannt: Zweiter Server', { type: 'auto' }],
    ]);
    expect(logs).toEqual(['app: Server Zweiter Server aktiv (automatisch erkannt)']);
    // nichts aus dem Log des Clients in Log, Protokoll oder Einstellungen
    const stored = JSON.stringify(db.select().from(rustState).all()) + JSON.stringify(rows) + logs.join('\n');
    for (const secret of ['192.0.2', '76561190000000099', 'Erfundener Spieler', 'Connecting']) {
      expect(stored).not.toContain(secret);
    }
    // „zuletzt gespielt“ an der Kachel
    const tiles = core.state().servers;
    expect(tiles[0]!.lastPlayed).toBeGreaterThan(Date.now() - 3 * 3_600_000);
    expect('lastPlayed' in tiles[1]!).toBe(false);
    // von Hand zurück: bleibt
    expect(core.useServer(tiles[0]!.id)).toBe(true);
    await core.autoServer.tick();
    expect(active(core)).toBe('r-1');
    await core.stop();
  });

  it('[AK aus] ohne Einstellung liest der Kern keine Datei des Clients', async () => {
    const calls: string[] = [];
    const db = openDb(':memory:');
    db.insert(servers).values({ relayId: 'r-1', name: 'X' }).run();
    const core = createDesktopCore({
      db,
      auth: {} as never,
      push: {} as never,
      relay: {} as never,
      log: () => {},
      onChange: () => {},
      client: {
        files: {
          stat: async (f) => void calls.push(f),
          read: async (f) => void calls.push(f),
        },
        env: { platform: 'win32', env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, home: 'C:\\Users\\probe' },
      },
    });
    await core.autoServer.tick();
    core.state();
    core.autoServer.state();
    expect(calls).toEqual([]);
    await core.stop();
  });

  it('[Fund 6] im Hauptprozess läuft der erste Takt erst nach dem Fenster und kann weder Start noch Takt beenden', async () => {
    const index = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/main/index.ts'), 'utf8');
    // seit RCP-0045 öffnet das Fenster vor dem Start des Kerns (`assemble`), die Takte folgen danach
    const start = index.indexOf('  createWindow();\n', index.indexOf('async function assemble'));
    expect(start).toBeGreaterThan(0);
    // nach dem Fenster, und nirgends davor
    expect(index.indexOf('autoTick();')).toBeGreaterThan(start);
    expect(index.indexOf('updateTick();')).toBeGreaterThan(start);
    expect(index.match(/autoServer\.tick\(\)/g)?.length).toBe(1);
    const body = /const autoTick = \(\) => \{([\s\S]*?)\n {2}\};/.exec(index)![1]!;
    expect(body).toContain('try {');
    expect(body).toContain('.catch(');
    // im Log nur die Art des Fehlers, nie seine Meldung (sie enthielte Pfade)
    expect(body).not.toMatch(/message|String\(e\)/);
    // `every` stellt den Zeitgeber (ohne den Prozess zu halten) und merkt ihn fürs Beenden
    expect(index).toContain('every(AUTO_TICK_MS, autoTick);');
    expect(index).toMatch(/const every = [\s\S]*?setInterval\(run, ms\);\s+timer\.unref\(\);/);
  });

  it('[Nacharbeit Brücke] `rc:auto-server-set` gegen das echte Modul: überlanger Text, Zahl, `null` ändern nichts und lesen nichts', async () => {
    const calls: string[] = [];
    const db = openDb(':memory:');
    const auto = createAutoServer({
      store: createStore(db),
      files: { stat: async (f) => void calls.push(f), read: async (f) => void calls.push(f) },
      env: { platform: 'win32', env: { 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }, home: 'C:\\Users\\probe' },
      now: () => T0,
      servers: () => [],
      activate: () => false,
      onDetected: () => {},
      onChange: () => {},
    });
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, { autoServer: auto, trusted: () => true } as never);
    const set = (patch: unknown) => handlers.get(CHANNELS.setAutoServer)!({}, patch);
    const off = { enabled: false, detect: true, fights: false, rustDir: '', found: null, status: 'off' };
    for (const bad of [
      null,
      undefined,
      7,
      'an',
      [],
      { enabled: 1 },
      { enabled: null },
      { rustDir: 7 },
      { rustDir: null },
    ]) {
      expect(await set(bad)).toEqual({ ok: true, state: off });
    }
    // überlanger Text: abgelehnt vor jedem Zugriff
    expect(await set({ rustDir: `C:\\${'x'.repeat(100_000)}` })).toEqual({ ok: false, text: 'Kein gültiger Ordner.' });
    expect(await set({ rustDir: 'x'.repeat(5_000_000) })).toMatchObject({ ok: false });
    expect(calls).toEqual([]);
    expect(handlers.get(CHANNELS.autoServer)!({})).toEqual(off);
    expect(createStore(db).read('desktopAutoServer', null)).toBe(null);
  });

  it('[AK Brücke] Stand und Ändern gehen an das Modul; fremde Fenster bekommen keine Antwort', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const seen: unknown[] = [];
    let trusted = true;
    const state = { enabled: false, detect: true, fights: false, rustDir: '', found: null, status: 'off' as const };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, {
      autoServer: { state: () => state, set: (patch: unknown) => (seen.push(patch), { ok: true, state }) },
      trusted: () => trusted,
    } as never);
    expect(handlers.get(CHANNELS.autoServer)!({})).toBe(state);
    expect(handlers.get(CHANNELS.setAutoServer)!({}, { enabled: true })).toEqual({ ok: true, state });
    expect(seen).toEqual([{ enabled: true }]);
    trusted = false;
    expect(() => handlers.get(CHANNELS.autoServer)!({})).toThrow('Aufruf nicht erlaubt');
    expect(() => handlers.get(CHANNELS.setAutoServer)!({}, { enabled: true })).toThrow('Aufruf nicht erlaubt');
    expect(seen.length).toBe(1);
  });
});
