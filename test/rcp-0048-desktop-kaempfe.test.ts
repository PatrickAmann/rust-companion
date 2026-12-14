// RCP-0048: Ansicht „Kämpfe“ aus dem Log des Rust-Clients (nur lesen) und die Ordnerauswahl für den Rust-Ordner.
// Alle Log-Inhalte sind selbst geschrieben: erfundene Namen, erfundene SteamIDs (7656119000000xxxx), Adressen aus
// 192.0.2.0/24. Keine echte Datei des Clients dient als Vorlage.
// RCP-0061: „Tracken“ setzt die Anmeldung am Companion-Server voraus (kein eigener Battlemetrics-Token mehr).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAutoServer, PENDING_MS, SEARCH_RETRY_MS } from '../apps/desktop/src/main/autoserver.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  looksLikeCombatHeader,
  parseCombatHeader,
  parseCombatRow,
  parseDeath,
  splitStamp,
} from '../apps/desktop/src/main/combatlog.js';
import { createFakeRustLog, FAKE_FIGHT_ENEMY } from '../apps/desktop/src/main/fake.js';
import {
  createFights,
  DEATHS_MAX,
  FIGHT_GAP_MS,
  HITS_MAX,
  KEEP_MS,
  NAME_MAX_MS,
  type FightsSource,
} from '../apps/desktop/src/main/fights.js';
import {
  COMBAT_ROWS_MAX,
  createLogTail,
  findRustDir,
  parseConnecting,
  TAIL_MAX_BYTES,
  type ClientFiles,
  type LogEntry,
} from '../apps/desktop/src/main/rustclient.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { ammoLabel, areaLabel, causeLabel, weaponLabel, zoneOf } from '../apps/desktop/src/shared/fights.js';
import { openDb } from '../packages/core/src/db/index.js';
import {
  fightDeaths,
  fightHits,
  fightOpponents,
  statsDeaths,
  statsMembers,
  statsWipes,
} from '../packages/core/src/db/schema.js';

const T0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const ENEMY = '76561190000000042';
const OTHER = '76561190000000077';
const SELF = '76561190000000001';

const stamp = (at: number) => `${new Date(at).toISOString()}|0x1e24|`;
const connect = (at: number, ip = '192.0.2.10') => `${stamp(at)}Connecting: ${ip}:28015\n`;
const death = (at: number, name = 'Buelo', id = ENEMY) => `${stamp(at)}You died: killed by ${name} (${id})\n`;

type Row = [
  ago: number,
  attacker: string,
  target: string,
  weapon: string,
  area: string,
  oldHp: number,
  newHp: number,
  info?: string,
  distance?: string,
];
const HEAD = ['time', 'attacker', 'target', 'weapon', 'ammo', 'area', 'distance', 'old_hp', 'new_hp', 'info'];
const TAIL_HEAD = ['hits', 'integrity', 'travel', 'mismatch', 'desync'];

/** Ein Kampf-Log wie im Spiel: Kopfzeile mit Zeitstempel, Datenzeilen ohne, Spaltenbreite nach dem längsten Eintrag */
function combatlog(at: number, rows: Row[], extraWidth = 0): string {
  const cells = [
    [...HEAD, ...TAIL_HEAD],
    ...rows.map((r) => [
      `${r[0].toFixed(2)}s`,
      r[1],
      r[2],
      r[3],
      r[3] === 'N/A' ? 'N/A' : 'pistolbullet',
      r[4],
      r[8] ?? '20.0m',
      r[5].toFixed(1),
      r[6].toFixed(1),
      r[7] ?? '',
      '0',
      '1.00',
      '0.10s',
      '0.00m',
      '91',
    ]),
  ];
  const widths = cells[0]!.map((_, c) => Math.max(...cells.map((r) => r[c]!.length)) + 1 + extraWidth);
  const text = cells.map((r) => r.map((v, c) => v.padEnd(widths[c]!)).join('')).join('\n');
  return `${stamp(at)}${text}\nUnityEngine.DebugLogHandler:Internal_Log(LogType, LogOption, String, Object)\n\n`;
}

function memFiles() {
  const files = new Map<string, { data: Buffer; mtimeMs: number }>();
  const dirs = new Set<string>();
  const calls: string[] = [];
  let failFrom: number | undefined;
  const port: ClientFiles = {
    async stat(file) {
      calls.push(`stat ${file}`);
      if (dirs.has(file)) return { size: 0, mtimeMs: 0, dir: true };
      const f = files.get(file);
      return f && { size: f.data.length, mtimeMs: f.mtimeMs, dir: false };
    },
    async read(file, from, length) {
      calls.push(`read ${file} ${from}+${length}`);
      const f = files.get(file);
      if (!f) return undefined;
      if (failFrom !== undefined && from >= failFrom) {
        failFrom = undefined;
        return undefined;
      }
      return f.data.subarray(from, from + length);
    },
  };
  let tick = 0;
  return {
    port,
    calls,
    dirs,
    put: (file: string, text: string) => void files.set(file, { data: Buffer.from(text, 'utf8'), mtimeMs: ++tick }),
    append: (file: string, text: string) =>
      void files.set(file, {
        data: Buffer.concat([files.get(file)?.data ?? Buffer.alloc(0), Buffer.from(text, 'utf8')]),
        mtimeMs: ++tick,
      }),
    failReadFrom: (from: number) => void (failFrom = from),
  };
}

describe('RCP-0048 Zeilen des Logs', () => {
  it('[AK Zeitstempel] `<ISO>Z|0x<thread>|<Text>` wird zerlegt; Zeilen ohne Präfix nicht', () => {
    expect(splitStamp('2026-12-11T12:49:11.969Z|0x1e24|You died: x')).toEqual({
      at: Date.UTC(2026, 11, 11, 12, 49, 11, 969),
      text: 'You died: x',
    });
    expect(splitStamp('2026-12-11T12:49:11Z|0x1|a|b')).toEqual({ at: Date.UTC(2026, 11, 11, 12, 49, 11), text: 'a|b' });
    for (const line of [
      '',
      'You died: killed by X (76561190000000042)',
      '2141.41s player_1 you',
      '2026-12-11T12:49:11.969Z|1e24|x',
      '2026-12-11 12:49:11.969Z|0x1e24|x',
      '2026-13-41T99:99:99.969Z|0x1e24|x',
      'UnityEngine.DebugLogHandler:Internal_Log(LogType, LogOption, String, Object)',
    ]) {
      expect(splitStamp(line), line).toBeUndefined();
    }
  });

  it('[AK Todesmeldung] Name mit Leerzeichen, Klammern und Unicode; die SteamID steht am Ende', () => {
    expect(parseDeath('You died: killed by Buelo (76561190000000042)')).toEqual({ name: 'Buelo', steamId: ENEMY });
    expect(parseDeath('You died: killed by Dresh Fumbledore (TV) (76561190000000042)\r')).toEqual({
      name: 'Dresh Fumbledore (TV)',
      steamId: ENEMY,
    });
    expect(parseDeath('You died: killed by 名前 ☠ (x) (76561190000000077)')).toEqual({
      name: '名前 ☠ (x)',
      steamId: OTHER,
    });
    // ein Name, der selbst wie eine SteamID in Klammern aussieht: es zählt die letzte Klammer
    expect(parseDeath('You died: killed by (76561190000000077) (76561190000000042)')).toEqual({
      name: '(76561190000000077)',
      steamId: ENEMY,
    });
    // Steuerzeichen im Namen verschwinden, überlange Namen werden gekürzt
    expect(parseDeath(`You died: killed by A\u0007B${'x'.repeat(200)} (${ENEMY})`)!.name).toHaveLength(64);
  });

  it('[AK Todesmeldung] andere Todesarten bleiben Text ohne Gegner; nichts wird geraten', () => {
    expect(parseDeath('You died: fell from a great height')).toEqual({ cause: 'fell from a great height' });
    expect(parseDeath('You died: killed by Bear')).toEqual({ cause: 'killed by Bear' });
    // keine 17-stellige SteamID64: kein Spieler
    expect(parseDeath('You died: killed by X (1234)')).toEqual({ cause: 'killed by X (1234)' });
    expect(parseDeath(`You died: ${'y'.repeat(300)}`)!.cause).toHaveLength(80);
    expect(parseDeath('You died: ')).toBeUndefined();
    expect(parseDeath('Someone: You died: killed by X (76561190000000042)')).toBeUndefined();
    expect(parseDeath('you died: killed by X (76561190000000042)')).toBeUndefined();
  });

  const SAMPLE_HEAD =
    'time     attacker        target         weapon            ammo         area    distance old_hp new_hp info                    hits integrity travel mismatch desync ';
  const SAMPLE = [
    '2141.41s player_31916853 you            jackhammer.entity N/A          stomach 1.1m     66.6   58.4                           0    0.00      0.00s  0.00m    0      ',
    '2138.53s player_31916853 you            jackhammer.entity N/A          stomach 1.1m     0.3    0.0    killed                  0    0.00      0.00s  0.00m    0      ',
    '267.84s  you             roof.triangle  mp5.entity        pistolbullet generic 21.0m    1000.0 1000.0                         0    1.00      0.08s  0.00m    75     ',
    '44.05s   you             N/A            mp5.entity        pistolbullet generic 52.1m    0.0    0.0    projectile_los_detailed 0    1.00      0.20s  0.00m    113    ',
  ];

  it('[AK Kampf-Log] Spalten nach der Kopfzeile; leere Spalte `info` bleibt leer', () => {
    expect(looksLikeCombatHeader(SAMPLE_HEAD)).toBe(true);
    const cols = parseCombatHeader(SAMPLE_HEAD)!;
    expect(cols.names.slice(0, 10)).toEqual(HEAD);
    expect(SAMPLE.map((l) => parseCombatRow(cols, l))).toEqual([
      {
        ago: 2141.41,
        attacker: 'player_31916853',
        target: 'you',
        weapon: 'jackhammer.entity',
        ammo: 'N/A',
        area: 'stomach',
        distance: 1.1,
        oldHp: 66.6,
        newHp: 58.4,
        info: '',
      },
      expect.objectContaining({ ago: 2138.53, oldHp: 0.3, newHp: 0, info: 'killed' }),
      expect.objectContaining({ attacker: 'you', target: 'roof.triangle', oldHp: 1000, newHp: 1000, info: '' }),
      expect.objectContaining({ target: 'N/A', info: 'projectile_los_detailed', distance: 52.1 }),
    ]);
  });

  it('[Echtes Log 2026-12-11] `info` mit mehreren Wörtern und Klammern; andere Angreifer als Spieler', () => {
    // Form wie im echten Log gesehen (Werte nachgestellt): Schüsse nach dem eigenen Tod, Selbstschussanlage, Tier
    const cols = parseCombatHeader(
      'time   attacker             target weapon       ammo area    distance old_hp new_hp info                    hits integrity travel mismatch desync ',
    )!;
    expect(
      parseCombatRow(
        cols,
        '46.13s you                  N/A    N/A          N/A  generic 0.0m     358.0  0.0    you died first ()       0    0.00      0.00s  0.00m    0      \r',
      ),
    ).toMatchObject({ ago: 46.13, attacker: 'you', target: 'N/A', info: 'you died first ()' });
    expect(
      parseCombatRow(
        cols,
        '46.13s you                  N/A    N/A          N/A  generic 0.1m     150.0  0.0    you died first (killed) 0    0.00      0.00s  0.00m    0      ',
      ),
    ).toMatchObject({ info: 'you died first (killed)', newHp: 0 });
    expect(
      parseCombatRow(
        cols,
        '51.02s guntrap.deployed     you    N/A          N/A  generic 2.1m     40.0   12.5                           0    0.00      0.00s  0.00m    0      ',
      ),
    ).toMatchObject({ attacker: 'guntrap.deployed', target: 'you', info: '' });
    // Leerzeichen in einer anderen Spalte als `info` bleiben unlesbar
    expect(
      parseCombatRow(
        cols,
        '51.02s gun trap             you    N/A          N/A  generic 2.1m     40.0   12.5                           0    0.00      0.00s  0.00m    0      ',
      ),
    ).toBeUndefined();
  });

  it('[AK Kampf-Log] andere Spaltenbreiten je Aufruf: es gelten die Stellen der eigenen Kopfzeile', () => {
    for (const extra of [0, 3, 9]) {
      const text = combatlog(
        T0,
        [
          [14.56, 'you', 'player_2706766', 'mp5.entity', 'arm', 23.8, 12.6],
          [12, 'player_2706766', 'you', 'm16a2.entity', 'head', 99.1, 72.2, 'wounded'],
        ],
        extra,
      );
      const [head, ...rows] = text.split('\n');
      const cols = parseCombatHeader(splitStamp(head!)!.text)!;
      expect(parseCombatRow(cols, rows[0]!), String(extra)).toMatchObject({ ago: 14.56, area: 'arm', info: '' });
      expect(parseCombatRow(cols, rows[1]!), String(extra)).toMatchObject({
        attacker: 'player_2706766',
        info: 'wounded',
      });
    }
  });

  it('[AK Kampf-Log] verrutschte Zeile: ersatzweise nach Leerraum getrennt, mit und ohne `info`', () => {
    const cols = parseCombatHeader(SAMPLE_HEAD)!;
    expect(
      parseCombatRow(
        cols,
        '46.70s player_2706766 you m16a2.entity riflebullet head 49.2m 99.1 72.2 0 1.00 0.10s 0.00m 91',
      ),
    ).toMatchObject({ ago: 46.7, weapon: 'm16a2.entity', ammo: 'riflebullet', info: '', newHp: 72.2 });
    expect(
      parseCombatRow(
        cols,
        '46.70s\tyou\tplayer_1\tmp5.entity\tpistolbullet\thead\t49.2m\t99.1\t0.0\tkilled\t0\t1.00\t0.10s\t0.00m\t91',
      ),
    ).toMatchObject({ target: 'player_1', info: 'killed' });
  });

  it('[AK Kampf-Log] kaputte, abgeschnittene und fremde Zeilen ergeben nichts', () => {
    const cols = parseCombatHeader(SAMPLE_HEAD)!;
    for (const line of [
      '',
      '2141.41s player_31916853 you',
      '2141.41s player_31916853 you            jackhammer.entity N/A          stomach 1.1m     abc    58.4',
      'xx.41s   player_31916853 you            jackhammer.entity N/A          stomach 1.1m     66.6   58.4',
      '12.00s   <b>fett</b>     you            jackhammer.entity N/A          stomach 1.1m     66.6   58.4',
      `12.00s   ${'a'.repeat(60)} you jackhammer.entity N/A stomach 1.1m 66.6 58.4 0 0.00 0.00s 0.00m 0`,
      `1.00s ${'you '.repeat(400)}`,
    ]) {
      expect(parseCombatRow(cols, line), line.slice(0, 60)).toBeUndefined();
    }
  });

  it('[AK Format] eine Kopfzeile ohne die bekannten Spalten ist kein Kampf-Log', () => {
    expect(looksLikeCombatHeader('time to connect: 3s')).toBe(false);
    expect(looksLikeCombatHeader('timeattacker')).toBe(false);
    expect(parseCombatHeader('time attacker target weapon ammo area distance info')).toBeUndefined();
    expect(parseCombatHeader('time attacker target weapon area old_hp new_hp time')).toBeUndefined();
    // zusätzliche und umgestellte Spalten stören nicht
    const cols = parseCombatHeader('time new_hp old_hp attacker target weapon area neu')!;
    expect(parseCombatRow(cols, '3.00s 10.0 20.0 you player_5 sks.entity head x')).toMatchObject({
      oldHp: 20,
      newHp: 10,
      target: 'player_5',
      ammo: '',
      distance: null,
    });
  });

  it('[RCP-0037] `Connecting:` gilt auch mit dem Zeitstempel-Präfix neuerer Clients, sonst wie bisher', () => {
    expect(parseConnecting(`${stamp(T0)}Connecting: 192.0.2.10:28015`)).toEqual({ ip: '192.0.2.10', port: 28015 });
    expect(parseConnecting('Connecting: 192.0.2.10:28015')).toEqual({ ip: '192.0.2.10', port: 28015 });
    expect(parseConnecting(`${stamp(T0)}[chat] Erfundener Spieler: Connecting: 192.0.2.10:28015`)).toBeUndefined();
    expect(parseConnecting(`${stamp(T0)}Connecting: beispiel.invalid:28015`)).toBeUndefined();
  });

  it('[AK Namen] nur am Log gesehene Bezeichnungen haben eigene Namen; Unbekanntes bleibt der bereinigte technische Name', () => {
    expect(weaponLabel('mp5.entity')).toBe('MP5');
    expect(weaponLabel('jackhammer.entity')).toBe('Presslufthammer');
    expect(weaponLabel('neue_waffe.entity')).toBe('neue waffe');
    expect(weaponLabel('N/A')).toBe('');
    expect(ammoLabel('riflebullet')).toBe('Gewehrkugel');
    expect(ammoLabel('ammo_x')).toBe('ammo x');
    expect(areaLabel('stomach')).toBe('Bauch');
    expect(areaLabel('tail')).toBe('tail');
    expect([zoneOf('head'), zoneOf('hand'), zoneOf('arm'), zoneOf('leg'), zoneOf('generic')]).toEqual([
      'head',
      'arm',
      'arm',
      'leg',
      'other',
    ]);
  });
});

describe('RCP-0048 Leser des Logs', () => {
  const FILE = '/t/rust/output_log.txt';
  const entries = async (fs: ReturnType<typeof memFiles>, on = true) => {
    const tail = createLogTail(fs.port, FILE, { entries: () => on, now: () => T0 + 3_600_000 });
    return { tail, read: await tail.poll() };
  };

  it('[AK ein Leser] ohne den Abnehmer „Kämpfe“ hebt der Leser nichts aus den Zeilen und liest nichts zusätzlich', async () => {
    const fs = memFiles();
    fs.put(FILE, `${stamp(T0)}Start\n${connect(T0 + 1)}${death(T0 + 2)}`);
    const plain = await createLogTail(fs.port, FILE).poll();
    expect(plain).toMatchObject({ first: true, connects: [{ ip: '192.0.2.10', port: 28015 }] });
    expect(plain!.entries).toBeUndefined();
    expect(plain!.startedAt).toBeUndefined();
    const off = (await entries(fs, false)).read!;
    expect(off.entries).toBeUndefined();
    // derselbe Durchgang bedient beide Abnehmer: die Datei wird nicht doppelt gelesen
    fs.calls.length = 0;
    const both = (await entries(fs)).read!;
    expect(both.connects).toHaveLength(1);
    expect(both.entries!.map((e) => e.kind)).toEqual(['connect', 'death']);
    expect(both.startedAt).toBe(T0);
    const reads = fs.calls.filter((c) => c.startsWith('read '));
    // Anfang der Datei (Start des Clients), der Inhalt einmal, der Kontext der Verbindung (Kennung, RCP-0037)
    expect(reads.filter((c) => /\d+\+\d+$/.test(c) && !c.endsWith(' 0+96'))).toHaveLength(2);
  });

  it('[AK Kampf-Log] Kopfzeile, Datenzeilen, Ende an der ersten fremden Zeile; höchstens 64 Zeilen je Kopf', async () => {
    const fs = memFiles();
    const many: Row[] = Array.from({ length: 80 }, (_, i) => [
      200 - i,
      'you',
      'player_9',
      'mp5.entity',
      'arm',
      100,
      99,
    ]);
    fs.put(
      FILE,
      `${stamp(T0)}Start\n` +
        combatlog(T0 + 60_000, [
          [20, 'you', 'player_1', 'mp5.entity', 'head', 50, 20],
          [19, 'player_1', 'you', 'sks.entity', 'leg', 100, 60, 'wounded'],
        ]) +
        // Zeilen, die wie Daten aussehen, aber zu keinem Kopf gehören
        '5.00s you player_1 mp5.entity pistolbullet head 1.0m 50.0 20.0\n' +
        combatlog(T0 + 120_000, many),
    );
    const { read } = await entries(fs);
    const hits = read!.entries!.filter((e): e is Extract<LogEntry, { kind: 'hits' }> => e.kind === 'hits');
    expect(hits.map((h) => [h.at, h.rows.length])).toEqual([
      [T0 + 60_000, 2],
      [T0 + 120_000, COMBAT_ROWS_MAX],
    ]);
    expect(hits[0]!.rows[1]).toMatchObject({ attacker: 'player_1', info: 'wounded' });
  });

  it('[AK Kampf-Log] ein Kampf-Log, das über zwei Takte ankommt, geht nicht verloren', async () => {
    const fs = memFiles();
    const text = combatlog(T0, [
      [20, 'you', 'player_1', 'mp5.entity', 'head', 50, 20],
      [19, 'you', 'player_1', 'mp5.entity', 'arm', 20, 5],
      [18, 'you', 'player_1', 'mp5.entity', 'arm', 5, 0, 'killed'],
    ]);
    const cut = text.indexOf('\n', text.indexOf('\n') + 1) + 1;
    fs.put(FILE, `${stamp(T0 - 5)}Start\n${text.slice(0, cut)}`);
    const { tail, read } = await entries(fs);
    expect(read!.entries).toMatchObject([{ kind: 'hits', at: T0, rows: [{ ago: 20 }] }]);
    fs.append(FILE, text.slice(cut));
    const next = await tail.poll();
    expect(next!.entries).toMatchObject([{ kind: 'hits', at: T0, rows: [{ ago: 19 }, { ago: 18, info: 'killed' }] }]);
  });

  it('[AK Robustheit] überlange Zeilen, eine abgeschnittene letzte Zeile und ein Lesefehler mittendrin', async () => {
    const fs = memFiles();
    const long = `${stamp(T0)}You died: killed by ${'n'.repeat(6000)} (${ENEMY})\n`;
    fs.put(FILE, `${stamp(T0)}Start\n${long}${death(T0 + 1000)}${stamp(T0 + 2000)}You died: killed by Halb`);
    const { tail, read } = await entries(fs);
    // die überlange Zeile zählt nicht, die angefangene letzte noch nicht
    expect(read!.entries).toEqual([{ kind: 'death', at: T0 + 1000, death: { name: 'Buelo', steamId: ENEMY } }]);
    fs.append(FILE, ` Fertig (${OTHER})\n${death(T0 + 3000, 'Dritter', OTHER)}`);
    // scheitert das Lesen, gilt der Durchgang als nicht geschehen: der nächste liefert beide Zeilen
    fs.failReadFrom(1);
    expect(await tail.poll()).toBeUndefined();
    const again = await tail.poll();
    expect(again!.entries!.map((e) => (e.kind === 'death' ? e.death.name : e.kind))).toEqual([
      'Halb Fertig',
      'Dritter',
    ]);
  });

  it('[AK Format] unlesbare Kopf- oder Datenzeilen melden nur „unbekannt“, ohne Inhalt', async () => {
    const fs = memFiles();
    fs.put(
      FILE,
      `${stamp(T0)}time attacker target neu\n1.00s a b c\n${stamp(T0 + 1)}time     attacker target weapon area old_hp new_hp\n3.00s    kaputt\n`,
    );
    const { read } = await entries(fs);
    expect(read!.entries).toEqual([{ kind: 'unknown' }, { kind: 'unknown' }]);
  });

  it('[AK Sitzung] neu angelegtes Log: `recreated`, neuer Start des Clients', async () => {
    const fs = memFiles();
    fs.put(FILE, `${stamp(T0)}Start\n${death(T0 + 1000)}`);
    const { tail, read } = await entries(fs);
    expect(read).toMatchObject({ first: true, recreated: false, startedAt: T0 });
    fs.put(FILE, `${stamp(T0 + 3_600_000)}Neu\n`);
    expect(await tail.poll()).toMatchObject({ first: false, recreated: true, startedAt: T0 + 3_600_000, entries: [] });
  });
});

/** Erkennung und Auswertung zusammen, auf einem Dateisystem im Speicher */
function setup(
  opts: {
    prefs?: Record<string, unknown>;
    log?: string;
    active?: string | null;
    wipeAt?: number;
    trackable?: boolean;
    menu?: string;
  } = {},
) {
  const DIR = '/t/rust';
  const LOG = `${DIR}/output_log.txt`;
  const MENU = '/t/menu_data.json';
  const time = { t: T0 + 3_600_000 };
  const fs = memFiles();
  fs.dirs.add(DIR);
  fs.put(LOG, opts.log ?? `${stamp(T0)}Start\n${connect(T0 + 1000)}`);
  if (opts.menu) fs.put(MENU, opts.menu);
  const db = openDb(':memory:');
  const store = createStore(db);
  store.write('desktopAutoServer', opts.prefs ?? { enabled: true, detect: false, fights: true, rustDir: '' });
  const state = {
    active: opts.active === undefined ? 'r-1' : opts.active,
    wipeAt: opts.wipeAt as number | undefined,
    trackable: opts.trackable ?? true,
  };
  const logs: string[] = [];
  let changes = 0;
  const paired = [
    { relayId: 'r-1', name: 'Erfundener Server' },
    { relayId: 'r-2', name: 'Zweiter Server' },
  ];
  const create = () => {
    const fights = createFights({
      db,
      store,
      now: () => time.t,
      log: (area, text) => void logs.push(`${area}: ${text}`),
      active: () => {
        const p = paired.find((x) => x.relayId === state.active);
        return p && { relayId: p.relayId, name: p.name };
      },
      wipeAt: () => state.wipeAt,
      self: () => SELF,
      source: (): FightsSource => auto.state(),
      trackable: () => state.trackable,
      onChange: () => void changes++,
    });
    const auto = createAutoServer({
      store,
      files: fs.port,
      env: { platform: 'linux', env: { RC_DESKTOP_RUST_DIR: DIR, RC_DESKTOP_RUST_MENU: MENU }, home: '/home/probe' },
      now: () => time.t,
      servers: () => paired.map((p) => ({ ...p, active: p.relayId === state.active })),
      activate: (relayId) => {
        state.active = relayId;
        return true;
      },
      onDetected: () => {},
      onChange: () => void changes++,
      fights,
      log: (area, text) => void logs.push(`${area}: ${text}`),
    });
    return { fights, auto };
  };
  const made = create();
  const append = async (text: string) => {
    fs.append(LOG, text);
    await made.auto.tick();
  };
  return { ...made, create, fs, time, db, store, logs, state, append, LOG, changes: () => changes };
}

const E = 'player_31916853';
const F = 'player_2706766';

describe('RCP-0048 Auswertung', () => {
  it('[AK aus] Standard aus: „Kämpfe auswerten“ ist nach dem Update aus; ohne es entsteht nichts', async () => {
    // wer RCP-0037 eingeschaltet hatte, behält die Erkennung; die Kämpfe sind aus
    const old = setup({
      prefs: { enabled: true, rustDir: '' },
      log: `${stamp(T0)}Start\n${connect(T0)}${death(T0 + 5)}`,
    });
    expect(old.auto.state()).toMatchObject({ enabled: true, detect: true, fights: false });
    await old.auto.tick();
    expect(old.db.select().from(fightDeaths).all()).toEqual([]);
    expect(old.fights.read().source).toBe('off');
    // Hauptschalter aus: kein einziger Dateizugriff, auch wenn „Kämpfe“ darunter an ist
    const off = setup({ prefs: { enabled: false, fights: true }, log: death(T0) });
    off.fs.calls.length = 0;
    for (let i = 0; i < 3; i++) await off.auto.tick();
    expect(off.fs.calls).toEqual([]);
    expect(off.fights.read()).toMatchObject({ source: 'off', fightCount: 0 });
    // beide Zwecke aus: ebenfalls kein Zugriff
    const none = setup({ prefs: { enabled: true, detect: false, fights: false } });
    none.fs.calls.length = 0;
    await none.auto.tick();
    expect(none.fs.calls).toEqual([]);
    expect(none.auto.state().status).toBe('off');
  });

  it('[AK aus] nur „Kämpfe“ an: die Serverliste des Clients (menu_data.json) wird nie angefasst', async () => {
    const s = setup({ menu: '{"SavedServers":[]}' });
    await s.append(death(T0 + 60_000));
    expect(s.auto.state().status).toBe('ok');
    expect(s.fs.calls.some((c) => c.includes('menu_data'))).toBe(false);
    expect(s.fights.read().totals.deaths).toBe(1);
  });

  it('[AK Tod] eine Todesmeldung erscheint von selbst, mit Namen, als Kampf ohne Treffer; die SteamID bleibt im Hauptprozess', async () => {
    const s = setup();
    await s.auto.tick();
    await s.append(death(T0 + 60_000, 'Dresh Fumbledore (TV)'));
    const state = s.fights.read();
    expect(state).toMatchObject({
      source: 'reading',
      server: 'Erfundener Server',
      fightCount: 1,
      totals: { kills: 0, deaths: 1, deathsNamed: 1, dealt: 0, taken: 0 },
    });
    expect(state.fights[0]).toMatchObject({
      opponent: 'Dresh Fumbledore (TV)',
      named: 'death',
      death: true,
      hasHits: false,
      canTrack: true,
      start: T0 + 60_000,
    });
    expect(state.opponents).toMatchObject([{ name: 'Dresh Fumbledore (TV)', anon: false, deaths: 1, kills: 0 }]);
    expect(JSON.stringify(state)).not.toContain(ENEMY);
    expect(JSON.stringify(s.fights.hits(state.fights[0]!.id, 'wipe'))).not.toContain(ENEMY);
    // nur „Tracken“ liefert sie
    expect(s.fights.trackInput(state.fights[0]!.opponentKey)).toEqual({ ok: true, input: ENEMY });
  });

  it('[AK Tod] unbekannte Todesart: „Tod: <Text>“ ohne Gegner, nicht trackbar', async () => {
    const s = setup();
    await s.append(`${stamp(T0 + 60_000)}You died: fell from a great height\n`);
    const f = s.fights.read().fights[0]!;
    expect(f).toMatchObject({
      opponent: '',
      opponentKey: null,
      cause: 'fell from a great height',
      death: true,
      canTrack: false,
    });
    expect(s.fights.read().totals).toMatchObject({ deaths: 1, deathsNamed: 0 });
    expect(s.fights.read().opponents).toEqual([]);
  });

  it('[AK Zeit] Zeitpunkt eines Treffers = Zeitstempel der Kopfzeile minus „Sekunden her“', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(combatlog(at, [[2141.41, E, 'you', 'jackhammer.entity', 'stomach', 66.6, 58.4]]));
    expect(s.db.select().from(fightHits).all()).toMatchObject([
      { at: at - 2_141_410, out: false, opponent: '31916853', relayId: 'r-1', oldHp: 66.6, newHp: 58.4 },
    ]);
  });

  it('[AK Kampf] Kill, Tod und „überlebt“; Bauteile zählen nicht, „durch Deckung“ wird vermerkt, `wounded` gezählt', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      death(at - 100_000) +
        combatlog(at, [
          // Tod durch E vor 100 s
          [103, E, 'you', 'jackhammer.entity', 'stomach', 66.6, 58.4, '', '1.1m'],
          [100.1, E, 'you', 'jackhammer.entity', 'stomach', 58.4, 0, 'killed', '1.1m'],
          // Bauteil und fremdes Objekt: kein Kampf
          [80, 'you', 'roof.triangle', 'mp5.entity', 'generic', 1000, 1000],
          [79, 'fireball_small_shotgun', 'you', 'N/A', 'generic', 50, 45],
          // Kampf mit F: getroffen, am Boden, getötet; ein Schuss an Deckung
          [46.7, F, 'you', 'm16a2.entity', 'head', 99.1, 72.2, '', '49.2m'],
          [44.74, 'you', F, 'mp5.entity', 'arm', 95.2, 84.2, '', '49.1m'],
          [44.05, 'you', 'N/A', 'mp5.entity', 'generic', 0, 0, 'projectile_los_detailed', '52.1m'],
          [20, 'you', F, 'mp5.entity', 'head', 84.2, 4, 'wounded', '47.5m'],
          [14.56, 'you', F, 'mp5.entity', 'arm', 4, 0, 'killed', '47.1m'],
        ]),
    );
    const state = s.fights.read();
    expect(state.fights.map((f) => [f.opponent, f.kills, f.death, f.hitsOut, f.hitsIn])).toEqual([
      ['Unbekannt #2', 1, false, 3, 1],
      ['Buelo', 0, true, 0, 2],
    ]);
    expect(state.fights[0]).toMatchObject({
      named: null,
      dealt: 95.2,
      taken: 26.9,
      durationMs: 32_140,
      weapon: 'mp5.entity',
      area: 'arm',
      distance: 47.1,
      maxDistance: 49.2,
      cover: 1,
      woundedOut: 1,
      canTrack: false,
    });
    expect(state.fights[1]).toMatchObject({
      named: 'death',
      taken: 66.6,
      weapon: 'jackhammer.entity',
      area: 'stomach',
    });
    expect(state.totals).toMatchObject({
      kills: 1,
      killsNamed: 0,
      deaths: 1,
      deathsNamed: 1,
      dealt: 95.2,
      taken: 93.5,
      hitsOut: 3,
      hitsIn: 3,
      headOut: 1,
      woundedOut: 1,
    });
    expect(state.weapons).toEqual([{ weapon: 'mp5.entity', hits: 3, damage: 95.2, headHits: 1, avgDistance: 47.9 }]);
    expect(Object.fromEntries(state.zones.map((z) => [z.zone, [z.out, z.in]]))).toMatchObject({
      head: [1, 1],
      arm: [2, 0],
      stomach: [0, 2],
    });
    expect(state.opponents.map((o) => [o.name, o.kills, o.deaths, o.dealt, o.taken, o.weapons])).toEqual([
      ['Unbekannt #2', 1, 0, 95.2, 26.9, ['m16a2.entity']],
      ['Buelo', 0, 1, 0, 66.6, ['jackhammer.entity']],
    ]);
    // aufgeklappt: die Treffer des Kampfes in zeitlicher Folge
    const hits = s.fights.hits(state.fights[0]!.id, 'wipe')!;
    expect(hits).toMatchObject({ total: 4, opponent: 'Unbekannt #2', end: at - 14_560 });
    expect(hits.hits.map((h) => [h.out, h.info])).toEqual([
      [false, ''],
      [true, ''],
      [true, 'wounded'],
      [true, 'killed'],
    ]);
    expect(s.fights.hits('gibt-es-nicht', 'wipe')).toBeNull();
    expect(s.fights.hits(7, 'wipe')).toBeNull();
  });

  it('[AK Entdoppeln] überlappende Kampf-Logs (andere „Sekunden her“, schwankender Zeitstempel) zählen jeden Treffer einmal', async () => {
    const s = setup();
    const at = T0 + 600_000;
    const first: Row[] = [
      [40, 'you', F, 'mp5.entity', 'arm', 100, 88],
      [39.9, 'you', F, 'mp5.entity', 'arm', 88, 76],
      [20, F, 'you', 'm16a2.entity', 'head', 99, 72],
    ];
    await s.append(combatlog(at, first));
    // 25 s später noch einmal aufgerufen: dieselben Treffer, 25,3 s älter (Schwankung 0,3 s), dazu ein neuer
    await s.append(
      combatlog(at + 25_000, [
        ...first.map((r): Row => [r[0] + 25.3, r[1], r[2], r[3], r[4], r[5], r[6]]),
        [15, 'you', F, 'mp5.entity', 'head', 76, 40],
      ]),
    );
    expect(s.db.select().from(fightHits).all()).toHaveLength(4);
    // dasselbe Log noch einmal von vorn (Neustart der App): nichts kommt dazu
    const again = s.create();
    await again.auto.tick();
    expect(s.db.select().from(fightHits).all()).toHaveLength(4);
    expect(again.fights.read().totals).toMatchObject({ hitsOut: 3, hitsIn: 1, dealt: 60 });
  });

  it('[AK Entdoppeln] gleiche Zeilen innerhalb eines Logs sind verschiedene Treffer (Schrot)', async () => {
    const s = setup();
    const at = T0 + 600_000;
    const pellets: Row[] = Array.from({ length: 12 }, () => [30, 'you', F, 'm4_shotgun.entity', 'arm', 100, 100]);
    await s.append(combatlog(at, pellets));
    expect(s.db.select().from(fightHits).all()).toHaveLength(12);
    await s.append(
      combatlog(
        at + 5000,
        pellets.map((r): Row => [35, r[1], r[2], r[3], r[4], r[5], r[6]]),
      ),
    );
    expect(s.db.select().from(fightHits).all()).toHaveLength(12);
  });

  it('[AK Kampf] Schrot-Flut ist ein Kampf; zwei Gegner gleichzeitig sind zwei; mehr als 30 s Pause trennt', async () => {
    const s = setup();
    const at = T0 + 600_000;
    const flood: Row[] = Array.from({ length: 30 }, (_, i) => [
      200 - i * 0.01,
      'you',
      F,
      'm4_shotgun.entity',
      'arm',
      100 - i,
      99 - i,
    ]);
    await s.append(combatlog(at, flood));
    expect(s.fights.read()).toMatchObject({ fightCount: 1, totals: { hitsOut: 30, dealt: 30 } });
    await s.append(
      combatlog(at + 1000, [
        [150, 'you', E, 'mp5.entity', 'arm', 100, 90],
        [149, F, 'you', 'sks.entity', 'leg', 100, 80],
        [148, E, 'you', 'sks.entity', 'leg', 80, 60],
        // genau 30 s nach dem letzten Treffer mit E: noch derselbe Kampf; 30,01 s später: ein neuer
        [118, 'you', E, 'mp5.entity', 'arm', 90, 80],
        [87.99, 'you', E, 'mp5.entity', 'arm', 80, 70],
      ]),
    );
    const fights = s.fights.read().fights;
    expect(fights.map((f) => [f.opponent, f.hitsOut + f.hitsIn])).toEqual([
      ['Unbekannt #2', 1],
      ['Unbekannt #2', 3],
      ['Unbekannt #1', 1],
      ['Unbekannt #1', 30],
    ]);
    expect(FIGHT_GAP_MS).toBe(30_000);
  });

  it('[AK Zusammenführen] Todesmeldung und späteres Kampf-Log mit dem Tod sind ein Kampf, ein Tod', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(death(at));
    expect(s.fights.read()).toMatchObject({ fightCount: 1, totals: { deaths: 1 } });
    const before = s.fights.read().fights[0]!;
    expect(before.hasHits).toBe(false);
    await s.append(
      combatlog(at + 20_000, [
        [26, 'you', E, 'mp5.entity', 'arm', 100, 80],
        [21, E, 'you', 'sks.entity', 'head', 90, 30],
        [20.4, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed'],
      ]),
    );
    const state = s.fights.read();
    expect(state).toMatchObject({ fightCount: 1, totals: { deaths: 1, deathsNamed: 1, taken: 90, dealt: 20 } });
    expect(state.fights[0]).toMatchObject({
      opponent: 'Buelo',
      named: 'death',
      death: true,
      hasHits: true,
      area: 'arm',
    });
    expect(s.db.select().from(fightDeaths).all()).toMatchObject([{ opponent: '31916853', steamId: ENEMY }]);
  });

  it('[AK Namen] der Name gilt für dieselbe Kennung davor und danach („Name aus früherem Tod“), mit gemeinsamer Zeile in der Gegnerliste', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      death(at - 200_000) +
        combatlog(at, [
          [400, 'you', E, 'mp5.entity', 'arm', 100, 80],
          [200.2, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed'],
          [60, 'you', E, 'mp5.entity', 'head', 80, 0, 'killed'],
          [50, 'you', F, 'mp5.entity', 'head', 80, 70],
        ]),
    );
    const state = s.fights.read();
    expect(state.fights.map((f) => [f.opponent, f.named, f.kills, f.death])).toEqual([
      ['Unbekannt #2', null, 0, false],
      ['Buelo', 'earlier', 1, false],
      ['Buelo', 'death', 0, true],
      ['Buelo', 'earlier', 0, false],
    ]);
    expect(state.totals).toMatchObject({ kills: 1, killsNamed: 1 });
    expect(state.opponents.map((o) => [o.name, o.kills, o.deaths, o.canTrack])).toEqual([
      ['Unbekannt #2', 0, 0, false],
      ['Buelo', 1, 1, true],
    ]);
  });

  it('[AK Namen] mehrdeutig wird nicht zugeordnet: zwei tödliche Kennungen oder zwei Tode im selben Fenster', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      death(at - 100_000) +
        combatlog(at, [
          [100.5, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed'],
          [99.5, F, 'you', 'sks.entity', 'arm', 30, 0, 'killed'],
        ]) +
        // zwei Todesmeldungen binnen 5 s, ein tödlicher Treffer
        death(at + 100_000, 'Erster') +
        death(at + 102_000, 'Zweiter', OTHER) +
        combatlog(at + 130_000, [[29, 'player_55', 'you', 'sks.entity', 'arm', 30, 0, 'killed']]) +
        // zu weit weg: 9 s zwischen Meldung und Treffer
        death(at + 300_000, 'Weit') +
        combatlog(at + 330_000, [[39, 'player_66', 'you', 'sks.entity', 'arm', 30, 0, 'killed']]),
    );
    expect(
      s.db
        .select()
        .from(fightDeaths)
        .all()
        .map((d) => d.opponent),
    ).toEqual([null, null, null, null]);
    const names = s.fights.read().fights.map((f) => f.opponent);
    expect(names.filter((n) => n.startsWith('Unbekannt'))).toHaveLength(4);
  });

  it('[AK Namen] über die Grenze hinweg nicht: neue Verbindung des Clients, neues Log, mehr als sechs Stunden', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(death(at) + combatlog(at + 20_000, [[20.1, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed']]));
    // dieselbe Kennung nach einer neuen Verbindung auf denselben Server: ein Unbekannter
    await s.append(connect(at + 60_000) + combatlog(at + 120_000, [[10, 'you', E, 'mp5.entity', 'arm', 100, 80]]));
    // dieselbe Verbindung, aber mehr als sechs Stunden nach dem Tod
    const s2 = setup({ log: `${stamp(T0 - 8 * 3_600_000)}Start\n${connect(T0 - 8 * 3_600_000 + 1)}` });
    await s2.append(
      death(T0 - 7 * 3_600_000) +
        combatlog(T0 - 7 * 3_600_000 + 20_000, [[20.1, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed']]) +
        combatlog(T0, [
          [10, 'you', E, 'mp5.entity', 'arm', 100, 80],
          [NAME_MAX_MS / 1000 + 20, 'you', E, 'mp5.entity', 'arm', 100, 80],
        ]),
    );
    expect(s.fights.read().fights.map((f) => [f.opponent, f.named])).toEqual([
      ['Unbekannt #2', null],
      ['Buelo', 'death'],
    ]);
    expect(s2.fights.read().fights.map((f) => [f.opponent, f.named])).toEqual([
      ['Unbekannt #1', null],
      ['Buelo', 'earlier'],
      ['Buelo', 'death'],
    ]);
    // „Unbekannt #n“ bleibt je Kennung und Verbindung dieselbe Nummer
    expect(
      s.db
        .select()
        .from(fightOpponents)
        .all()
        .map((o) => [o.opponent, o.nr]),
    ).toEqual([
      ['31916853', 1],
      ['31916853', 2],
    ]);
  });

  it('[AK Zeitraum] dieser Wipe, heute, diese Sitzung', async () => {
    const day = 86_400_000;
    const start = T0 - 3 * day;
    const s = setup({ log: `${stamp(start)}Start\n${connect(start + 1000)}`, wipeAt: T0 - 2 * day });
    s.time.t = T0 + 3_600_000;
    await s.append(
      death(start + 60_000, 'Vor dem Wipe', '76561190000000055') +
        death(T0 - day, 'Gestern', OTHER) +
        death(T0 + 60_000, 'Heute'),
    );
    s.fights.tick();
    const names = (period: string) => s.fights.read({ period }).fights.map((f) => f.opponent);
    expect(names('wipe')).toEqual(['Heute', 'Gestern']);
    expect(s.fights.read({ period: 'wipe' }).from).toBe(T0 - 2 * day);
    expect(names('today')).toEqual(['Heute']);
    expect(names('session')).toEqual(['Heute', 'Gestern', 'Vor dem Wipe']);
    expect(names('unsinn')).toEqual(['Heute', 'Gestern']);
    // der Client startet neu: die Sitzung beginnt mit dem neuen Log
    s.fs.put(
      s.LOG,
      `${stamp(T0 + 120_000)}Start\n${connect(T0 + 121_000)}${death(T0 + 180_000, 'Neu', '76561190000000066')}`,
    );
    await s.auto.tick();
    expect(names('session')).toEqual(['Neu']);
    expect(s.fights.read({ period: 'session' }).from).toBe(T0 + 120_000);
    expect(names('wipe')).toEqual(['Neu', 'Heute', 'Gestern']);
    // die Wipe-Zeit überdauert einen Neustart ohne Verbindung
    s.state.wipeAt = undefined;
    const again = s.create();
    expect(again.fights.read({ period: 'wipe' }).from).toBe(T0 - 2 * day);
    // ohne gelesenes Log ist die Sitzung unbekannt und leer
    expect(again.fights.read({ period: 'session' })).toMatchObject({ from: null, fightCount: 0 });
  });

  it('[AK Zeitraum] ohne bekannte Wipe-Zeit zählt alles Gespeicherte; „mehr laden“ über `limit`', async () => {
    const s = setup();
    let text = '';
    for (let i = 0; i < 25; i++)
      text += death(T0 + 60_000 + i * 60_000, `Gegner ${i}`, `765611900000001${String(i).padStart(2, '0')}`);
    await s.append(text);
    const state = s.fights.read();
    expect(state).toMatchObject({ from: null, fightCount: 25 });
    expect(state.fights).toHaveLength(20);
    expect(s.fights.read({ limit: 40 }).fights).toHaveLength(25);
    expect(s.fights.read({ limit: -3 }).fights).toHaveLength(1);
    expect(s.fights.read({ limit: 'viele' }).fights).toHaveLength(20);
  });

  it('[Festlegung Server] ohne Erkennung gilt der aktive Server, aber nur für Verbindungen auf die Adresse der jüngsten', async () => {
    const s = setup({
      log:
        `${stamp(T0)}Start\n${connect(T0 + 1000, '192.0.2.20')}${death(T0 + 60_000, 'Anderswo')}` +
        `${connect(T0 + 120_000, '192.0.2.10')}${death(T0 + 180_000, 'Hier')}` +
        `${connect(T0 + 240_000, '192.0.2.10')}${death(T0 + 300_000, 'Wieder hier', OTHER)}`,
    });
    await s.auto.tick();
    expect(
      s.db
        .select()
        .from(fightDeaths)
        .all()
        .map((d) => [d.name, d.relayId]),
    ).toEqual([
      ['Hier', 'r-1'],
      ['Wieder hier', 'r-1'],
    ]);
    // ohne aktiven Server wird verworfen, nicht geraten
    const none = setup({ active: null });
    await none.append(death(T0 + 60_000));
    expect(none.db.select().from(fightDeaths).all()).toEqual([]);
    expect(none.fights.read()).toMatchObject({ server: null, fightCount: 0 });
  });

  it('[Festlegung Server] mit Erkennung: der gekoppelte Server zur Adresse, auch wenn ein anderer aktiv ist', async () => {
    const menu = JSON.stringify({
      SavedServers: [
        { Name: 'Erfundener Server', IP: '192.0.2.10', Port: 28015 },
        { Name: 'Zweiter Server', IP: '192.0.2.20', Port: 28015 },
      ],
    });
    const s = setup({
      prefs: { enabled: true, detect: true, fights: true, rustDir: '', seen: '' },
      menu,
      log:
        `${stamp(T0)}Start\n${connect(T0 + 1000, '192.0.2.20')}${death(T0 + 60_000, 'Auf Zwei')}` +
        `${connect(T0 + 120_000, '192.0.2.10')}${death(T0 + 180_000, 'Auf Eins', OTHER)}`,
    });
    // das Log ist alt (erster Durchgang): die Erkennung wechselt nicht, die Zuordnung der Kämpfe stimmt trotzdem
    s.time.t = T0 + 86_400_000;
    await s.auto.tick();
    expect(
      s.db
        .select()
        .from(fightDeaths)
        .all()
        .map((d) => [d.name, d.relayId]),
    ).toEqual([
      ['Auf Zwei', 'r-2'],
      ['Auf Eins', 'r-1'],
    ]);
    // ein Server-Wechsel danach verdoppelt nichts (entdoppelt wird über alle Server)
    s.state.active = 'r-2';
    const again = s.create();
    await again.auto.tick();
    expect(s.db.select().from(fightDeaths).all()).toHaveLength(2);
  });

  it('[AK Aufbewahrung] älter als 90 Tage und mehr als die Obergrenze je Server fallen weg', async () => {
    const s = setup();
    expect([KEEP_MS, HITS_MAX, DEATHS_MAX]).toEqual([90 * 86_400_000, 50_000, 5_000]);
    const old = s.time.t - KEEP_MS - 1000;
    s.db
      .insert(fightHits)
      .values(
        [old, s.time.t - 1000].map((at) => ({
          relayId: 'r-1',
          at,
          epoch: 1,
          opponent: '5',
          out: true,
          weapon: 'x',
          ammo: '',
          area: 'arm',
          distance: null,
          oldHp: 2,
          newHp: 1,
          info: '',
        })),
      )
      .run();
    s.db
      .insert(fightDeaths)
      .values([{ relayId: 'r-1', at: old, epoch: 1, name: 'Alt', steamId: ENEMY }])
      .run();
    s.db
      .insert(fightOpponents)
      .values([{ relayId: 'r-1', epoch: old - NAME_MAX_MS - 5, opponent: '5', nr: 1 }])
      .run();
    s.fights.tick();
    expect(
      s.db
        .select()
        .from(fightHits)
        .all()
        .map((h) => h.at),
    ).toEqual([s.time.t - 1000]);
    expect(s.db.select().from(fightDeaths).all()).toEqual([]);
    expect(s.db.select().from(fightOpponents).all()).toEqual([]);
    // Obergrenze: die ältesten Tode fallen weg
    const rows = Array.from({ length: DEATHS_MAX + 3 }, (_, i) => ({
      relayId: 'r-1',
      at: s.time.t - 500_000 + i,
      epoch: 1,
      cause: 'x',
    }));
    for (let i = 0; i < rows.length; i += 500)
      s.db
        .insert(fightDeaths)
        .values(rows.slice(i, i + 500))
        .run();
    s.time.t += 3_600_001;
    s.fights.tick();
    const left = s.db.select().from(fightDeaths).all();
    expect(left).toHaveLength(DEATHS_MAX);
    expect(Math.min(...left.map((d) => d.at))).toBe(rows[3]!.at);
    // ein Eintrag im Log, der älter ist als die Aufbewahrung, wird gar nicht erst übernommen
    await s.append(death(s.time.t - KEEP_MS - 5000, 'Uralt', OTHER));
    expect(
      s.db
        .select()
        .from(fightDeaths)
        .all()
        .some((d) => d.name === 'Uralt'),
    ).toBe(false);
  });

  it('[AK Löschen] „Kampf-Daten löschen“ leert alles; was noch im Log steht, kommt nach einem Neustart nicht wieder', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(death(at) + combatlog(at + 20_000, [[20.1, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed']]));
    expect(s.fights.read().stored).toEqual({ hits: 1, deaths: 1 });
    expect(s.fights.clear()).toEqual({ ok: true, text: 'Kampf-Daten gelöscht.' });
    expect(s.fights.read()).toMatchObject({ fightCount: 0, stored: { hits: 0, deaths: 0 }, lastLogAt: null });
    for (const table of [fightHits, fightDeaths, fightOpponents]) expect(s.db.select().from(table).all()).toEqual([]);
    const again = s.create();
    await again.auto.tick();
    expect(again.fights.read().fightCount).toBe(0);
    // Neues danach zählt wieder
    s.time.t += 60_000;
    s.fs.append(s.LOG, death(s.time.t - 1000, 'Danach', OTHER));
    await again.auto.tick();
    expect(again.fights.read().fights.map((f) => f.opponent)).toEqual(['Danach']);
  });

  it('[AK Ausschalten] vorhandene Kampf-Daten bleiben; Neues kommt nicht dazu', async () => {
    const s = setup();
    await s.append(death(T0 + 60_000));
    await s.auto.set({ fights: false });
    s.fs.calls.length = 0;
    await s.append(death(T0 + 120_000, 'Später', OTHER));
    expect(s.fs.calls).toEqual([]);
    expect(s.fights.read()).toMatchObject({ source: 'off', fightCount: 1 });
    // wieder ein: das Log wird von vorn gelesen, der schon bekannte Tod nicht verdoppelt
    await s.auto.set({ fights: true });
    expect(s.fights.read().fights.map((f) => f.opponent)).toEqual(['Später', 'Buelo']);
  });

  it('[AK Quelle] Zustand der Quelle und Zeitpunkt des letzten Kampf-Logs', async () => {
    const s = setup();
    await s.auto.tick();
    expect(s.fights.read()).toMatchObject({ source: 'reading', lastLogAt: null });
    await s.append(combatlog(T0 + 600_000, [[20, 'you', 'roof.triangle', 'mp5.entity', 'generic', 1000, 1000]]));
    // nur ein Bauteil: kein Kampf, aber ein gelesenes Kampf-Log
    expect(s.fights.read()).toMatchObject({ fightCount: 0, lastLogAt: T0 + 600_000 });
    const noLog = setup();
    noLog.fs.put(noLog.LOG, '');
    (noLog.fs as unknown as { dirs: Set<string> }).dirs.delete('/t/rust');
    await noLog.auto.set({ rustDir: '' });
    expect(noLog.fights.read().source).toBe('no-folder');
  });

  it('[AK Format] unbekanntes Format: nichts gespeichert, eine Log-Zeile ohne Inhalt, auch bei Wiederholung', async () => {
    const s = setup();
    const bad = `${stamp(T0 + 60_000)}time attacker target schaden\n1.00s geheim_a geheim_b 5\n`;
    await s.append(bad);
    await s.append(bad.replace('schaden', 'anders'));
    expect(s.logs).toEqual(['app: Kämpfe: Format des Kampf-Logs nicht erkannt']);
    expect(s.db.select().from(fightHits).all()).toEqual([]);
  });

  it('[AK Datenschutz] Name, SteamID, Adresse und andere Zeilen des Logs stehen nie im Log der App; aus dem Log gelangt sonst nichts in die Datenbank', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      `${stamp(at - 5)}Eigener Name: Geheimer Nutzer 76561190000000099\n` +
        `${stamp(at - 4)}[CHAT] Jemand: You died: killed by Fälschung (${OTHER})\n` +
        death(at, 'Buelo (Clan)') +
        combatlog(at + 20_000, [[20.1, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed']]),
    );
    s.fights.tick();
    s.fights.clear();
    s.fs.failReadFrom(0);
    await s.append('x\n');
    const logged = s.logs.join('\n');
    for (const secret of ['Buelo', ENEMY, OTHER, '192.0.2', 'Geheimer', '31916853', 'Fälschung']) {
      expect(logged, secret).not.toContain(secret);
    }
    const s2 = setup();
    await s2.append(
      `${stamp(at - 5)}Eigener Name: Geheimer Nutzer 76561190000000099\n${stamp(at - 4)}[CHAT] Jemand: You died: killed by Fälschung (${OTHER})\n${death(at)}`,
    );
    const dump =
      JSON.stringify(s2.db.$client.prepare('select * from fight_deaths').all()) +
      JSON.stringify(s2.db.$client.prepare('select * from fight_hits').all()) +
      JSON.stringify(s2.db.$client.prepare("select * from rust_state where key like 'desktopFights%'").all());
    for (const secret of ['192.0.2', 'Geheimer', '76561190000000099', 'Fälschung', OTHER]) {
      expect(dump, secret).not.toContain(secret);
    }
    // der Quelltext des Moduls loggt nur feste Texte und kennt weder Benachrichtigungen noch Protokoll
    const src = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/main/fights.ts'), 'utf8');
    const logCalls = [...src.matchAll(/log\('app', ([^)]*)\)/g)].map((m) => m[1]!);
    expect(logCalls.length).toBeGreaterThan(0);
    for (const call of logCalls)
      expect(call).toMatch(/^('[^']*'|`[^`$]*\$\{e instanceof Error \? e\.name : 'Fehler'\}`)$/);
    expect(src).not.toMatch(/notifier|\.show\(|activity|journal|event_log|eventLog/i);
  });

  it('[AK Verknüpfung] „Tracken“ nur angemeldet am Companion-Server und nur für Gegner mit Namen dieses Servers', async () => {
    const s = setup({ trackable: false });
    await s.append(death(T0 + 60_000) + combatlog(T0 + 600_000, [[10, 'you', F, 'mp5.entity', 'arm', 100, 80]]));
    let state = s.fights.read();
    expect(state.fights.map((f) => f.canTrack)).toEqual([false, false]);
    const key = state.fights[1]!.opponentKey!;
    expect(s.fights.trackInput(key)).toEqual({ ok: false, text: 'Nicht am Companion-Server angemeldet.' });
    s.state.trackable = true;
    state = s.fights.read();
    expect(state.fights.map((f) => f.canTrack)).toEqual([false, true]);
    expect(s.fights.trackInput(key)).toEqual({ ok: true, input: ENEMY });
    const gone = { ok: false, text: 'Diesen Gegner gibt es nicht mehr.' };
    for (const bad of [state.fights[0]!.opponentKey, 'n999', 'n1; drop', ENEMY, null, 7, { key }]) {
      expect(s.fights.trackInput(bad), String(bad)).toEqual(gone);
    }
    // ein Tod eines anderen Servers lässt sich nicht erfragen
    s.state.active = 'r-2';
    expect(s.fights.trackInput(key)).toEqual(gone);
  });

  it('[AK Verknüpfung] „Auf der Karte“ nur mit Todesort der Session-Statistik zur selben Zeit im laufenden Wipe', async () => {
    const wipeAt = T0 - 86_400_000;
    const s = setup({ wipeAt });
    s.fights.tick();
    const at = T0 + 600_000;
    await s.append(death(at) + death(at + 900_000, 'Ohne Ort', OTHER));
    const wipe = s.db
      .insert(statsWipes)
      .values({ relayId: 'r-1', wipe: 'w', wipeAt, mapSize: 4000, firstAt: at, lastAt: at })
      .returning()
      .get();
    const me = s.db
      .insert(statsMembers)
      .values({ wipeId: wipe.id, steamId: SELF, name: 'Ich', firstAt: at, lastAt: at })
      .returning()
      .get();
    const mate = s.db
      .insert(statsMembers)
      .values({ wipeId: wipe.id, steamId: OTHER, name: 'Kollege', firstAt: at, lastAt: at })
      .returning()
      .get();
    s.db
      .insert(statsDeaths)
      .values([
        { memberId: me.id, at: at + 40_000, x: 1200.5, y: -300 },
        { memberId: me.id, at: at + 100_000, x: 1, y: 1 },
        // Tod eines Teamkollegen zur selben Zeit: zählt nicht
        { memberId: mate.id, at: at + 900_000, x: 5, y: 5 },
        { memberId: me.id, at: at + 900_000 + 130_000, x: 9, y: 9 },
      ])
      .run();
    s.time.t += 20_000;
    const fights = s.fights.read().fights;
    expect(fights.map((f) => [f.opponent, f.place])).toEqual([
      ['Ohne Ort', null],
      ['Buelo', { x: 1200.5, y: -300 }],
    ]);
  });
});

describe('RCP-0048 Rust-Ordner finden und wählen', () => {
  const win = (env: Record<string, string> = {}) => ({ platform: 'win32', env, home: 'C:\\Users\\probe' });

  it('[AK Suche] Steam auf einem anderen Laufwerk (`D:\\Steam`): gefunden ohne Eintrag; je Laufwerk nur feste Stellen', async () => {
    const fs = memFiles();
    fs.dirs.add('C:\\');
    fs.dirs.add('D:\\');
    fs.dirs.add('D:\\Steam');
    fs.dirs.add('D:\\Steam\\steamapps');
    fs.dirs.add('D:\\Steam\\steamapps\\common\\Rust');
    fs.put('D:\\Steam\\steamapps\\common\\Rust\\RustClient.exe', 'x');
    expect(await findRustDir(fs.port, win({ 'ProgramFiles(x86)': 'C:\\Program Files (x86)' }))).toBe(
      'D:\\Steam\\steamapps\\common\\Rust',
    );
    // nur `stat`, nur Laufwerkspfade, nichts außerhalb der festen Stellen
    expect(fs.calls.every((c) => /^(stat|read) [C-Z]:\\/.test(c))).toBe(true);
    const places =
      /^stat [C-Z]:\\(Steam|SteamLibrary|Program Files \(x86\)\\Steam|Program Files\\Steam)?(\\steamapps.*)?$/;
    expect(fs.calls.filter((c) => !places.test(c))).toEqual([]);
    expect(fs.calls.length).toBeLessThan(60);
  });

  it('[AK Suche] Bibliothek `E:\\SteamLibrary` und die `libraryfolders.vdf` einer gefundenen Installation', async () => {
    const lib = memFiles();
    for (const d of [
      'E:\\',
      'E:\\SteamLibrary',
      'E:\\SteamLibrary\\steamapps',
      'E:\\SteamLibrary\\steamapps\\common\\Rust',
    ])
      lib.dirs.add(d);
    lib.put('E:\\SteamLibrary\\steamapps\\common\\Rust\\output_log.txt', '');
    expect(await findRustDir(lib.port, win())).toBe('E:\\SteamLibrary\\steamapps\\common\\Rust');
    const vdf = memFiles();
    for (const d of ['D:\\', 'D:\\Steam', 'F:\\Spiele\\steamapps\\common\\Rust']) vdf.dirs.add(d);
    vdf.put(
      'D:\\Steam\\steamapps\\libraryfolders.vdf',
      '"libraryfolders"\n{\n\t"0"\n\t{\n\t\t"path"\t\t"F:\\\\Spiele"\n\t}\n}',
    );
    vdf.put('F:\\Spiele\\steamapps\\common\\Rust\\RustClient.exe', 'x');
    expect(await findRustDir(vdf.port, win())).toBe('F:\\Spiele\\steamapps\\common\\Rust');
    // nichts gefunden: `undefined`, und die Erkennung sucht frühestens nach 5 Minuten wieder
    const none = memFiles();
    none.dirs.add('C:\\');
    expect(await findRustDir(none.port, win())).toBeUndefined();
    expect(SEARCH_RETRY_MS).toBe(300_000);
  });

  function picker(opts: { platform?: string; dirs?: string[]; files?: string[] } = {}) {
    const fs = memFiles();
    for (const d of opts.dirs ?? []) fs.dirs.add(d);
    for (const f of opts.files ?? []) fs.put(f, 'x');
    const db = openDb(':memory:');
    const store = createStore(db);
    const pick = {
      result: undefined as string | undefined,
      starts: [] as (string | undefined)[],
      hold: undefined as Promise<void> | undefined,
    };
    const auto = createAutoServer({
      store,
      files: fs.port,
      env: { platform: opts.platform ?? 'win32', env: {}, home: 'C:\\Users\\probe' },
      now: () => T0,
      servers: () => [],
      activate: () => false,
      onDetected: () => {},
      onChange: () => {},
      pickFolder: async (start) => {
        pick.starts.push(start);
        await pick.hold;
        return pick.result;
      },
    });
    return { auto, fs, pick, store };
  }
  const RUST = 'D:\\Steam\\steamapps\\common\\Rust';
  const TREE = {
    dirs: [
      'D:\\Steam',
      'D:\\Steam\\steamapps',
      'D:\\Steam\\steamapps\\common',
      RUST,
      `${RUST}\\cfg`,
      `${RUST}\\Bundles\\shared`,
      'D:\\Anderes',
    ],
    files: [`${RUST}\\RustClient.exe`],
  };

  it('[AK Ordner wählen] gültiger Ordner wird nach derselben Prüfung übernommen; auch bei ausgeschalteter Einstellung', async () => {
    const p = picker(TREE);
    p.pick.result = `${RUST}\\`;
    expect(await p.auto.choose()).toEqual({
      ok: true,
      state: { enabled: false, detect: true, fights: false, rustDir: RUST, found: null, status: 'off' },
      text: 'Rust-Ordner übernommen.',
    });
    expect(p.store.read('desktopAutoServer', null)).toMatchObject({ enabled: false, rustDir: RUST });
    // der Dialog beginnt beim bisher eingetragenen Ordner
    await p.auto.choose();
    expect(p.pick.starts).toEqual([undefined, RUST]);
  });

  it('[AK Ordner wählen] abgebrochen ändert nichts und fasst keine Datei an', async () => {
    const p = picker(TREE);
    p.fs.calls.length = 0;
    expect(await p.auto.choose()).toEqual({ ok: false, cancelled: true, text: '' });
    expect(p.fs.calls).toEqual([]);
    expect(p.store.read('desktopAutoServer', null)).toBe(null);
  });

  it('[AK Ordner wählen] Netzwerkpfad und falscher Ordner werden mit verständlicher Meldung abgelehnt', async () => {
    const p = picker(TREE);
    p.fs.calls.length = 0;
    p.pick.result = '\\\\fremder-host\\freigabe\\Rust';
    expect(await p.auto.choose()).toEqual({
      ok: false,
      text: 'Bitte den vollständigen Pfad auf einem Laufwerk angeben (z. B. D:\\…\\Rust); Netzwerkpfade gehen nicht.',
    });
    // abgelehnt vor jedem Zugriff
    expect(p.fs.calls).toEqual([]);
    p.pick.result = 'D:\\Anderes';
    const wrong = await p.auto.choose();
    expect(wrong).toMatchObject({ ok: false });
    expect(wrong.text).toContain('Bitte den Ordner „Rust“ wählen, der RustClient.exe enthält');
    expect(p.fs.calls.some((c) => c.includes('fremder-host'))).toBe(false);
    p.pick.result = 'x'.repeat(500);
    expect(await p.auto.choose()).toEqual({ ok: false, text: 'Kein gültiger Ordner.' });
    expect(p.auto.state().rustDir).toBe('');
  });

  it('[Festlegung Ordner wählen] Steam-Ordner, `steamapps`, `common` oder ein Unterordner von Rust gewählt: der Rust-Ordner wird übernommen und genannt', async () => {
    for (const chosen of [
      'D:\\Steam',
      'D:\\Steam\\steamapps',
      'D:\\Steam\\steamapps\\common',
      `${RUST}\\cfg`,
      `${RUST}\\Bundles\\shared`,
    ]) {
      const p = picker(TREE);
      p.pick.result = chosen;
      expect(await p.auto.choose(), chosen).toMatchObject({
        ok: true,
        state: { rustDir: RUST },
        text: `Rust-Ordner übernommen: ${RUST}`,
      });
    }
  });

  it('[AK Ordner wählen] nie zwei Dialoge gleichzeitig', async () => {
    const p = picker(TREE);
    let release!: () => void;
    p.pick.hold = new Promise((r) => (release = r));
    p.pick.result = RUST;
    const first = p.auto.choose();
    expect(await p.auto.choose()).toEqual({ ok: false, text: 'Die Ordnerauswahl ist schon offen.' });
    expect(p.pick.starts).toHaveLength(1);
    release();
    expect(await first).toMatchObject({ ok: true });
    // danach geht es wieder
    p.pick.hold = undefined;
    expect(await p.auto.choose()).toMatchObject({ ok: true });
  });
});

describe('RCP-0048 Brücke', () => {
  function bridge(opts: { viewer?: string; trusted?: boolean } = {}) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      activity: {} as never,
      map: {} as never,
      minimap: {} as never,
      stats: {} as never,
      cameras: {} as never,
      autoServer: {
        state: () => ({}),
        set: () => ({}),
        choose: (...args: unknown[]) => (calls.push(['choose', ...args]), { ok: false, cancelled: true, text: '' }),
      } as never,
      fights: {
        read: (q: unknown) => (calls.push(['read', q]), { fights: [] }),
        hits: (id: unknown, p: unknown) => (calls.push(['hits', id, p]), null),
        trackInput: (key: unknown) => (calls.push(['track', key]), { ok: true, input: ENEMY }),
        clear: () => (calls.push(['clear']), { ok: true }),
      } as never,
      update: {} as never,
      automation: {} as never,
      openRelease: () => false,
      viewer: () => opts.viewer ?? 'main',
      trusted: () => opts.trusted ?? true,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    return { calls, call, handlers };
  }

  it('[AK Brücke] die SteamID geht nur über „Tracken“ hinaus, und nur an das Hauptfenster', () => {
    const main = bridge();
    expect(main.call(CHANNELS.fightTrack, 'n1')).toEqual({ ok: true, input: ENEMY });
    expect(main.call(CHANNELS.clearFights)).toEqual({ ok: true });
    const mini = bridge({ viewer: 'minimap' });
    const refused = { ok: false, text: 'Nur im Hauptfenster.' };
    expect(mini.call(CHANNELS.fightTrack, 'n1')).toEqual(refused);
    expect(mini.call(CHANNELS.clearFights)).toEqual(refused);
    expect(mini.calls).toEqual([]);
    const foreign = bridge({ trusted: false });
    for (const channel of [
      CHANNELS.fights,
      CHANNELS.fightHits,
      CHANNELS.fightTrack,
      CHANNELS.clearFights,
      CHANNELS.pickRustDir,
    ]) {
      expect(() => foreign.call(channel), channel).toThrow('Aufruf nicht erlaubt');
    }
    expect(foreign.calls).toEqual([]);
  });

  it('[AK Ordner wählen] der Kanal nimmt keinen Pfad aus der Oberfläche; aus der Minimap abgelehnt', () => {
    const main = bridge();
    expect(main.call(CHANNELS.pickRustDir, '\\\\fremder-host\\x', { path: 'C:\\' })).toEqual({
      ok: false,
      cancelled: true,
      text: '',
    });
    expect(main.calls).toEqual([['choose']]);
    const mini = bridge({ viewer: 'minimap' });
    expect(mini.call(CHANNELS.pickRustDir)).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(mini.calls).toEqual([]);
  });

  it('[AK EAC] die App gibt nichts ins Spiel ein: kein Tastendruck, kein Prozessstart, kein Schreiben außerhalb der Probe', () => {
    const dir = path.join(import.meta.dirname, '../apps/desktop/src/main');
    for (const file of ['fights.ts', 'combatlog.ts', 'rustclient.ts', 'autoserver.ts']) {
      const src = readFileSync(path.join(dir, file), 'utf8');
      expect(src, file).not.toMatch(
        /child_process|sendInput|robotjs|writeFile|appendFile|globalShortcut|node:net|fetch\(/,
      );
    }
    // `combatlog` tippt die App nie selbst: das Wort steht in der Oberfläche nur als Text für den Nutzer
    const index = readFileSync(path.join(dir, 'index.ts'), 'utf8');
    expect(index).toMatch(/const probeRust =\s+fake && /);
    expect(index.match(/appendFileSync|writeFileSync\(/g)).toHaveLength(3);
  });
});

describe('RCP-0048 Probe-Log', () => {
  it('die Probe schreibt Zeilen im Format des Spiels: Tod mit Namen, danach ein Kampf-Log mit dem Tod und einem Kill', async () => {
    const fs = memFiles();
    const FILE = '/p/output_log.txt';
    const probe = createFakeRustLog();
    const now = T0 + 600_000;
    fs.put(FILE, probe.lines('start', now) + probe.lines('death', now) + probe.lines('log', now + 7000));
    const read = await createLogTail(fs.port, FILE, { entries: () => true, now: () => now + 8000 }).poll();
    expect(read!.entries!.map((e) => e.kind)).toEqual(['connect', 'death', 'hits']);
    const hits = read!.entries![2] as Extract<LogEntry, { kind: 'hits' }>;
    expect(hits.rows).toHaveLength(9);
    const db = openDb(':memory:');
    const fights = createFights({
      db,
      store: createStore(db),
      now: () => now + 8000,
      log: () => {},
      active: () => ({ relayId: 'r-1', name: 'Probe' }),
      wipeAt: () => undefined,
      self: () => undefined,
      source: () => ({ enabled: true, fights: true, status: 'ok' }),
      trackable: () => true,
      onChange: () => {},
    });
    fights.feed(read!, () => undefined);
    const state = fights.read();
    expect(state.fights.map((f) => [f.opponent, f.kills, f.death, f.cover])).toEqual([
      [FAKE_FIGHT_ENEMY.name, 0, true, 1],
      ['Unbekannt #1', 1, false, 0],
    ]);
    expect(state.totals).toMatchObject({ kills: 1, deaths: 1, hitsOut: 4, hitsIn: 3 });
  });
});

describe('RCP-0048 Nacharbeit nach Review', () => {
  const FILE = '/t/rust/output_log.txt';
  const CLOCK = T0 + 3_600_000;
  const tailOf = (fs: ReturnType<typeof memFiles>, clock = CLOCK) =>
    createLogTail(fs.port, FILE, { entries: () => true, now: () => clock });

  it('[Fund 1] die SteamID gelangt nie über `cause` oder einen leeren Namen an die Oberfläche', async () => {
    // leerer oder unsichtbarer Name: trotzdem ein Spieler
    expect(parseDeath(`You died: killed by  (${ENEMY})`)).toEqual({ name: 'Unbekannt', steamId: ENEMY });
    expect(parseDeath(`You died: killed by \u200b\u0007 (${ENEMY})`)).toEqual({ name: 'Unbekannt', steamId: ENEMY });
    // unbekannte Fassungen mit einer SteamID: die Ziffernfolge steht nie im Text
    for (const text of [
      `You died: killed by X [${ENEMY}]`,
      `You died: ${ENEMY}`,
      `You died: slain by X (${ENEMY}) today`,
      `You died: killed by X (99${ENEMY}99)`,
    ]) {
      expect(JSON.stringify(parseDeath(text)) ?? '', text).not.toContain(ENEMY);
    }
    expect(parseDeath(`You died: ${ENEMY}`)).toBeUndefined();
    const s = setup();
    await s.append(
      death(T0 + 60_000, '\u200b', '76561190000000055') +
        `${stamp(T0 + 120_000)}You died: slain by X [${OTHER}]\n` +
        death(T0 + 180_000),
    );
    const state = JSON.stringify(s.fights.read());
    expect(state).toContain('Unbekannt');
    for (const id of [ENEMY, OTHER, '76561190000000055']) expect(state).not.toContain(id);
    const stored = s.db.select().from(fightDeaths).all();
    expect(stored.map((d) => d.cause)).toEqual([null, 'slain by X [ ]', null]);
  });

  it('[Fund 1] der Stand und die Treffer gehen nur an das Hauptfenster, nicht an die Minimap', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: string[] = [];
    let viewer = 'minimap';
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      autoServer: {} as never,
      fights: {
        read: () => (calls.push('read'), { fights: [] }),
        hits: () => (calls.push('hits'), null),
        trackInput: () => ({ ok: false, text: '' }),
        clear: () => ({ ok: true }),
      } as never,
      update: {} as never,
      viewer: () => viewer,
      trusted: () => true,
    } as unknown as BridgeDeps);
    expect(() => handlers.get(CHANNELS.fights)!({}, {})).toThrow('Aufruf nicht erlaubt');
    expect(() => handlers.get(CHANNELS.fightHits)!({}, 'h1', 'wipe')).toThrow('Aufruf nicht erlaubt');
    expect(calls).toEqual([]);
    viewer = 'main';
    handlers.get(CHANNELS.fights)!({}, {});
    handlers.get(CHANNELS.fightHits)!({}, 'h1', 'wipe');
    expect(calls).toEqual(['read', 'hits']);
  });

  it('[Fund 2] Log über 4 MiB und Neustart der App: dieselbe Verbindung, derselbe Gegner, der Tod zählt einmal', async () => {
    const at = T0 + 600_000;
    const s = setup();
    await s.append(
      death(at) +
        combatlog(at + 20_000, [
          [22, 'you', E, 'mp5.entity', 'arm', 100, 80],
          [20.1, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed'],
        ]),
    );
    expect(s.fights.read().fights.map((f) => [f.opponent, f.named, f.death])).toEqual([['Buelo', 'death', true]]);
    // das Log wächst über 4 MiB; die `Connecting:`-Zeile und der Tod liegen danach vor dem gelesenen Ausschnitt
    const filler = `${stamp(at + 30_000)}${'x'.repeat(200)}\n`.repeat(Math.ceil(TAIL_MAX_BYTES / 230) + 10);
    s.fs.append(
      s.LOG,
      filler +
        combatlog(at + 120_000, [
          // noch einmal der tödliche Treffer (überlappendes Kampf-Log) und ein neuer Treffer danach
          [120.1, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed'],
          [10, 'you', E, 'mp5.entity', 'head', 80, 40],
        ]),
    );
    const again = s.create();
    await again.auto.tick();
    const state = again.fights.read();
    expect(state.fights.map((f) => [f.opponent, f.named, f.death, f.hitsOut + f.hitsIn])).toEqual([
      ['Buelo', 'earlier', false, 1],
      ['Buelo', 'death', true, 2],
    ]);
    expect(state.totals).toMatchObject({ deaths: 1, hitsOut: 2, hitsIn: 1 });
    expect(state.opponents).toHaveLength(1);
    // eine Verbindung, eine Nummer; gemerkt ist der Beginn der Verbindung, keine Adresse
    expect(
      new Set(
        s.db
          .select()
          .from(fightHits)
          .all()
          .map((h) => h.epoch),
      ),
    ).toEqual(new Set([T0 + 1000]));
    const memo = JSON.stringify(s.store.read('desktopFights', null));
    expect(memo).toContain(String(T0 + 1000));
    expect(memo).not.toContain('192.0.2');
  });

  it('[Fund 2/5] ein allein stehender Tod zählt nicht zusätzlich, wenn ein Kampf mit tödlichem Treffer daneben steht', async () => {
    const s = setup();
    const at = s.time.t - 600_000;
    const hit = (t: number, epoch: number, opponent: string) => ({
      relayId: 'r-1',
      at: t,
      epoch,
      opponent,
      out: false,
      weapon: 'sks.entity',
      ammo: '',
      area: 'arm',
      distance: null,
      oldHp: 30,
      newHp: 0,
      info: 'killed',
    });
    // Tod und tödlicher Treffer mit verschieden erkannter Verbindung: eindeutig, also ein Kampf mit Namen
    s.db.insert(fightDeaths).values({ relayId: 'r-1', at, epoch: 1, name: 'Buelo', steamId: ENEMY }).run();
    s.db
      .insert(fightHits)
      .values(hit(at + 400, 2, '5'))
      .run();
    // zwei Tode binnen 5 s mit zwei tödlichen Treffern: nicht zuzuordnen, aber es bleiben zwei Tode (nicht vier)
    s.db
      .insert(fightDeaths)
      .values([
        { relayId: 'r-1', at: at + 60_000, epoch: 2, name: 'Erster', steamId: OTHER },
        { relayId: 'r-1', at: at + 62_000, epoch: 2, name: 'Zweiter', steamId: '76561190000000055' },
      ])
      .run();
    s.db
      .insert(fightHits)
      .values([hit(at + 60_300, 2, '6'), hit(at + 61_900, 2, '7')])
      .run();
    const state = s.create().fights.read();
    expect(state.totals).toMatchObject({ deaths: 3, deathsNamed: 3 });
    expect(state.fights.map((f) => [f.opponent, f.death, f.hasHits])).toEqual([
      ['Zweiter', true, false],
      ['Unbekannt', true, true],
      ['Unbekannt', true, true],
      ['Erster', true, false],
      ['Buelo', true, true],
    ]);
    expect(state.opponents.reduce((n, o) => n + o.deaths, 0)).toBe(3);
  });

  it('[Fund 3] mit Erkennung: Kämpfe von einem nicht zuordenbaren Server werden verworfen, nicht dem aktiven zugeschlagen', async () => {
    const menu = JSON.stringify({ SavedServers: [{ Name: 'Erfundener Server', IP: '192.0.2.10', Port: 28015 }] });
    const prefs = { enabled: true, detect: true, fights: true, rustDir: '', seen: '' };
    const s = setup({
      prefs,
      menu,
      log:
        `${stamp(T0)}Start\n${connect(T0 + 1000, '192.0.2.99')}${death(T0 + 60_000, 'Fremder Server')}` +
        `${connect(T0 + 120_000, '192.0.2.10')}${death(T0 + 180_000, 'Gekoppelt', OTHER)}`,
    });
    s.time.t = T0 + 86_400_000;
    await s.auto.tick();
    expect(
      s.db
        .select()
        .from(fightDeaths)
        .all()
        .map((d) => [d.name, d.relayId]),
    ).toEqual([['Gekoppelt', 'r-1']]);
    // alte verworfene Zeilen meldet die Ansicht nicht
    expect(s.fights.read().droppedAt).toBeNull();
    // auch die jüngste Verbindung auf einen fremden Server: nichts
    const droppedAt = s.time.t - 1000;
    await s.append(connect(s.time.t - 5000, '192.0.2.77') + death(droppedAt, 'Wieder fremd'));
    s.time.t += PENDING_MS + 1000;
    await s.auto.tick();
    expect(s.db.select().from(fightDeaths).all()).toHaveLength(1);
    // [Review RCP-0050] das Verwerfen ist sichtbar: die Ansicht bekommt den Zeitpunkt
    expect(s.fights.read()).toMatchObject({ droppedAt, lastLogAt: null });
  });

  it('[Fund 3] Serverliste noch nicht da: zurückhalten und zuordnen, sobald sie gelesen ist; bleibt sie aus, verwerfen', async () => {
    const prefs = { enabled: true, detect: true, fights: true, rustDir: '', seen: '' };
    const menu = JSON.stringify({ SavedServers: [{ Name: 'Zweiter Server', IP: '192.0.2.10', Port: 28015 }] });
    const s = setup({ prefs });
    s.time.t = T0 + 86_400_000;
    await s.append(death(T0 + 60_000));
    expect(s.db.select().from(fightDeaths).all()).toEqual([]);
    expect(s.fights.read().source).toBe('no-menu');
    // die Liste erscheint: der zurückgehaltene Tod geht an den Server der Adresse (nicht an den aktiven r-1)
    s.fs.put('/t/menu_data.json', menu);
    s.time.t += 61_000;
    await s.auto.tick();
    expect(
      s.db
        .select()
        .from(fightDeaths)
        .all()
        .map((d) => d.relayId),
    ).toEqual(['r-2']);
    // ohne Liste: nach der Frist verworfen
    const none = setup({ prefs });
    none.time.t = T0 + 86_400_000;
    await none.append(death(T0 + 60_000));
    none.time.t += PENDING_MS + 1000;
    await none.auto.tick();
    await none.auto.tick();
    expect(none.db.select().from(fightDeaths).all()).toEqual([]);
  });

  it('[Fund 4] vorgetäuschte gestempelte Zeilen: Zukunft, Rücksprung und falscher Thread-Teil zählen nicht', async () => {
    expect(splitStamp('2026-12-11T12:49:11.969Z|0xzz|You died: x')).toBeUndefined();
    expect(splitStamp('2026-12-11T12:49:11.969Z|0x1e 24|You died: x')).toBeUndefined();
    expect(splitStamp('2026-12-11T12:49:11.969Z|0x|You died: x')).toMatchObject({ text: 'You died: x' });
    const fs = memFiles();
    fs.put(
      FILE,
      `${stamp(T0)}Start\n` +
        death(T0 + 60_000, 'Echt') +
        // Folgezeilen eines mehrzeiligen Konsolentexts, die wie Zeilen des Clients aussehen
        death(T0 - 3_600_000, 'Rückwärts') +
        death(CLOCK + 600_000, 'Zukunft') +
        `2026-12-11T12:01:30.000Z|0xnein|You died: killed by Thread (${ENEMY})\n` +
        // wenige Sekunden zurück ist üblich (Zeilen verschiedener Threads)
        death(T0 + 57_000, 'Knapp davor', OTHER) +
        `${stamp(T0 - 1000)}time attacker target weapon ammo area distance old_hp new_hp info\n` +
        '1.00s player_9 you sks.entity riflebullet head 5.0m 50.0 0.0 killed\n' +
        death(T0 + 90_000, 'Danach'),
    );
    const read = await tailOf(fs).poll();
    expect(read!.entries!.map((e) => (e.kind === 'death' ? e.death.name : e.kind))).toEqual([
      'Echt',
      'Knapp davor',
      'Danach',
    ]);
    // die Uhr des PCs wurde zurückgestellt: nach drei stimmigen Zeilen in Folge gilt die neue Zeit
    const back = memFiles();
    back.put(
      FILE,
      `${stamp(T0)}Start\n${death(T0 + 60_000, 'Vorher')}` +
        [1, 2, 3, 4].map((i) => death(T0 - 3_600_000 + i * 1000, `Neu ${i}`)).join(''),
    );
    const names = (await tailOf(back).poll())!.entries!.map((e) => (e.kind === 'death' ? e.death.name : e.kind));
    expect(names).toEqual(['Vorher', 'Neu 3', 'Neu 4']);
  });

  it('[Fund 6] „Diese Sitzung“: neue Datei unter 24 Byte, erste Zeile ohne Zeitstempel, Neuanlage', async () => {
    const fs = memFiles();
    fs.put(FILE, `${stamp(T0)}Start\n`);
    const tail = tailOf(fs);
    expect((await tail.poll())!.startedAt).toBe(T0);
    // neu angelegt, die erste Zeile ist erst angefangen: der alte Start gilt nicht weiter
    fs.put(FILE, '2026-12-11T13:0');
    const short = await tail.poll();
    expect(short).toMatchObject({ recreated: true });
    expect(short!.startedAt).toBeUndefined();
    fs.put(FILE, `${stamp(T0 + 3_600_000 - 5000)}Start\n`);
    expect(await tail.poll()).toMatchObject({ startedAt: T0 + 3_600_000 - 5000 });
    // erste Zeile ohne Zeitstempel: ersatzweise die erste gestempelte Zeile
    const plain = memFiles();
    plain.put(FILE, `Mono path[0] = irgendwas\n${stamp(T0 + 5000)}Zweite Zeile\n`);
    expect((await tailOf(plain).poll())!.startedAt).toBe(T0 + 5000);
    // im Modul: nach einer Neuanlage ohne lesbaren Start ist die Sitzung unbekannt statt die alte
    const s = setup();
    await s.append(death(T0 + 60_000));
    expect(s.fights.read({ period: 'session' })).toMatchObject({ from: T0, fightCount: 1 });
    s.fs.put(s.LOG, '2026-12-11T13:0');
    await s.auto.tick();
    expect(s.fights.read({ period: 'session' })).toMatchObject({ from: null, fightCount: 0 });
  });

  it('[Fund 7] gleiche Zeilen über zwei Logs: der Versatz aus eindeutigen Zeilen trennt einen späteren gleichen Treffer', async () => {
    const s = setup();
    const at = T0 + 600_000;
    // Log 1: a1 (Treffer ohne Schaden) und zwei eindeutige Zeilen; a2 fällt 1 s später und steht noch nicht darin
    await s.append(
      combatlog(at, [
        [30, 'you', F, 'mp5.entity', 'arm', 100, 100],
        [28, 'you', F, 'mp5.entity', 'head', 100, 70],
        [27, F, 'you', 'sks.entity', 'leg', 90, 60],
      ]),
    );
    // Log 2 (20,2 s später): a1 ist aus dem Fenster gerutscht, a2 steht darin; die eindeutigen Zeilen überlappen
    await s.append(
      combatlog(at + 20_200, [
        [48, 'you', F, 'mp5.entity', 'head', 100, 70],
        [47, F, 'you', 'sks.entity', 'leg', 90, 60],
        [49, 'you', F, 'mp5.entity', 'arm', 100, 100],
      ]),
    );
    const zero = s.db
      .select()
      .from(fightHits)
      .all()
      .filter((h) => h.oldHp === 100 && h.newHp === 100);
    expect(zero.map((h) => h.at).sort()).toEqual([at - 30_000, at + 20_200 - 49_000]);
    expect(s.db.select().from(fightHits).all()).toHaveLength(4);
    // ohne eindeutige Zeilen bleibt die weite Toleranz (derselbe Treffer mit schwankendem Zeitstempel)
    await s.append(combatlog(at + 300_000, [[10, 'you', E, 'mp5.entity', 'arm', 50, 50]]));
    await s.append(combatlog(at + 305_400, [[15, 'you', E, 'mp5.entity', 'arm', 50, 50]]));
    expect(s.db.select().from(fightHits).all()).toHaveLength(5);
  });

  it('[Fund 8] ein über zwei Takte geteiltes Kampf-Log verliert keine gleichen Zeilen', async () => {
    const s = setup();
    const at = T0 + 600_000;
    const text = combatlog(
      at,
      Array.from({ length: 6 }, (): Row => [30, 'you', F, 'm4_shotgun.entity', 'arm', 100, 100]),
    );
    // nach der Kopfzeile und drei Datenzeilen ist der erste Takt zu Ende
    let cut = 0;
    for (let i = 0; i < 4; i++) cut = text.indexOf('\n', cut) + 1;
    await s.append(text.slice(0, cut));
    expect(s.db.select().from(fightHits).all()).toHaveLength(3);
    await s.append(text.slice(cut));
    expect(s.db.select().from(fightHits).all()).toHaveLength(6);
    // dasselbe Log nach einem Neustart am Stück: nichts kommt dazu
    const again = s.create();
    await again.auto.tick();
    expect(s.db.select().from(fightHits).all()).toHaveLength(6);
  });

  it('[Fund 9] ein `stat`, das nie zurückkehrt (getrenntes Netzlaufwerk), hält weder die Suche noch die Einstellung auf', async () => {
    const calls: string[] = [];
    const never = new Promise<undefined>(() => {});
    const files: ClientFiles = {
      stat: (file) => {
        calls.push(file);
        if (file.startsWith('E:')) return never;
        if (
          ['C:\\', 'F:\\', 'F:\\Steam', 'F:\\Steam\\steamapps', 'F:\\Steam\\steamapps\\common\\Rust'].includes(file)
        ) {
          return Promise.resolve({ size: 0, mtimeMs: 0, dir: true });
        }
        return Promise.resolve(
          file.endsWith('RustClient.exe') && file.startsWith('F:') ? { size: 1, mtimeMs: 0, dir: false } : undefined,
        );
      },
      read: async () => undefined,
    };
    const env = { platform: 'win32', env: {}, home: 'C:\\Users\\probe' };
    const started = Date.now();
    // die Frist läuft je Zugriff: das hängende Laufwerk wird übergangen, das nächste gefunden
    expect(await findRustDir(files, env, 40)).toBe('F:\\Steam\\steamapps\\common\\Rust');
    expect(Date.now() - started).toBeLessThan(1500);
    expect(calls.filter((c) => c.startsWith('E:'))).toEqual(['E:\\']);

    // in der Erkennung: `set` kehrt zurück, bevor die Suche fertig ist; das Ergebnis folgt beim nächsten Takt
    const hang: ClientFiles = { stat: () => never, read: async () => undefined };
    const db = openDb(':memory:');
    const auto = createAutoServer({
      store: createStore(db),
      files: hang,
      env,
      now: () => T0,
      servers: () => [],
      activate: () => false,
      onDetected: () => {},
      onChange: () => {},
      searchStatMs: 5_000,
    });
    const before = Date.now();
    expect(await auto.set({ enabled: true })).toMatchObject({
      ok: true,
      state: { enabled: true, status: 'no-folder' },
    });
    expect(Date.now() - before).toBeLessThan(1500);
    // auch weitere Änderungen warten nicht auf die hängende Suche
    expect(await auto.set({ fights: true })).toMatchObject({ ok: true, state: { fights: true } });
    expect(Date.now() - before).toBeLessThan(2500);
  });

  it('[Fund 10] die eigene SteamID in der Todesmeldung: kein Gegner, kein gespeicherter Name, keine SteamID', async () => {
    const s = setup();
    await s.append(death(T0 + 60_000, 'Ich Selbst', SELF));
    expect(s.db.select().from(fightDeaths).all()).toMatchObject([{ name: null, steamId: null, cause: 'Selbsttötung' }]);
    const state = s.fights.read();
    expect(state.fights[0]).toMatchObject({ opponent: '', opponentKey: null, cause: 'Selbsttötung', canTrack: false });
    expect(state.opponents).toEqual([]);
    expect(JSON.stringify(s.db.$client.prepare('select * from fight_deaths').all())).not.toContain('Ich Selbst');
  });

  it('[Fund 11] voller Bestand (50 000 Treffer, 5 000 Tode): der Stand entsteht zügig und wird bis zur nächsten Änderung gemerkt', async () => {
    const s = setup({ wipeAt: T0 - 80 * 86_400_000 });
    s.fights.tick();
    const base = s.time.t - 70 * 86_400_000;
    const insertHit = s.db.$client.prepare(
      "insert into fight_hits (relay_id, at, epoch, opponent, out, weapon, ammo, area, distance, old_hp, new_hp, info) values ('r-1', ?, ?, ?, ?, 'mp5.entity', 'pistolbullet', ?, 30, ?, ?, ?)",
    );
    const insertDeath = s.db.$client.prepare(
      "insert into fight_deaths (relay_id, at, epoch, name, steam_id, opponent) values ('r-1', ?, ?, ?, ?, ?)",
    );
    s.db.$client.transaction(() => {
      // 5 000 Kämpfe mit je 10 Treffern (einer davon „durch Deckung“), jeder endet mit meinem Tod; 200 Kennungen
      for (let f = 0; f < HITS_MAX / 10; f++) {
        const start = base + f * 600_000;
        const epoch = base + Math.floor(f / 50) * 30_000_000;
        const opponent = String(1000 + (f % 200));
        for (let i = 0; i < 8; i++) insertHit.run(start + i * 1000, epoch, opponent, i % 2, 'arm', 100 - i, 99 - i, '');
        insertHit.run(start + 4500, epoch, '', 1, 'generic', 0, 0, 'projectile_los_detailed');
        insertHit.run(start + 9000, epoch, opponent, 0, 'head', 20, 0, 'killed');
        // jeder zweite Tod ist der Kennung schon zugeordnet, die anderen müssen ihren Kampf über die Zeit finden
        insertDeath.run(
          start + 9300,
          epoch,
          `Gegner ${f % 200}`,
          `76561190000${String(100000 + (f % 200))}`,
          f % 2 ? opponent : null,
        );
      }
    })();
    const fresh = s.create().fights;
    const t0 = performance.now();
    const state = fresh.read({ limit: 500 });
    const first = performance.now() - t0;
    expect(state.fightCount).toBe(HITS_MAX / 10);
    expect(state.totals).toMatchObject({ deaths: DEATHS_MAX, hitsOut: 20_000, hitsIn: 25_000 });
    expect(state.fights.every((f) => f.death && f.cover === 1)).toBe(true);
    const t1 = performance.now();
    for (let i = 0; i < 20; i++) fresh.read({ limit: 20 });
    const cached = (performance.now() - t1) / 20;
    // grobe Grenzen (gemessen auf dem Entwicklungsrechner: erster Stand rund 0,2 s, gemerkt unter 0,1 ms)
    expect(first).toBeLessThan(5000);
    expect(cached).toBeLessThan(50);
    console.info(`RCP-0048 Zeittest: erster Stand ${first.toFixed(0)} ms, gemerkt ${cached.toFixed(2)} ms`);
  }, 60_000);

  it('[Fund 13] die Kennung eines Kampfes bleibt, wenn ein weiteres Kampf-Log frühere Treffer nachliefert', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(combatlog(at, [[20, 'you', F, 'mp5.entity', 'arm', 80, 60]]));
    const id = s.fights.read().fights[0]!.id;
    expect(id).toMatch(/^h\d+$/);
    await s.append(
      combatlog(at + 5000, [
        [35, F, 'you', 'sks.entity', 'leg', 100, 70],
        [25, 'you', F, 'mp5.entity', 'arm', 80, 60],
        [12, 'you', F, 'mp5.entity', 'head', 60, 20],
      ]),
    );
    const fights = s.fights.read().fights;
    expect(fights).toHaveLength(1);
    expect(fights[0]).toMatchObject({ id, hitsOut: 2, hitsIn: 1, start: at + 5000 - 35_000 });
    expect(s.fights.hits(id, 'wipe')!.total).toBe(3);
    // mit Todesmeldung trägt der Kampf deren Kennung, vor und nach dem Kampf-Log
    await s.append(death(at + 100_000));
    const dead = s.fights.read().fights[0]!.id;
    expect(dead).toMatch(/^d\d+$/);
    await s.append(combatlog(at + 120_000, [[20.2, E, 'you', 'sks.entity', 'arm', 30, 0, 'killed']]));
    expect(s.fights.read().fights[0]).toMatchObject({ id: dead, hasHits: true });
  });

  it('[Zusatz] belegte Todesart ohne Spieler: `killed by GunTrap` bekommt einen lesbaren Namen, alles andere bleibt Rohtext', async () => {
    expect(parseDeath('You died: killed by GunTrap')).toEqual({ cause: 'killed by GunTrap' });
    expect(causeLabel('killed by GunTrap')).toBe('Selbstschussanlage (Shotgun Trap)');
    expect(causeLabel('killed by Bear')).toBe('killed by Bear');
    const s = setup();
    await s.append(`${stamp(T0 + 60_000)}You died: killed by GunTrap\n`);
    // seit RCP-0050 eine Umweltquelle: unter „Umwelt“ und „Alle“, nicht mehr unter „Spieler“
    expect(s.fights.read({ scope: 'all' }).fights[0]).toMatchObject({
      cause: 'killed by GunTrap',
      opponent: 'Selbstschussanlage',
      kind: 'env',
      death: true,
    });
    expect(s.fights.read().fights).toEqual([]);
  });
});
