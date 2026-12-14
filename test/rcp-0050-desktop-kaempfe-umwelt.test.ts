// RCP-0050: Kämpfe mit Fallen, Tieren, NPCs und Feuer; Zuweisen von Spielern zu Kennungen `player_<Zahl>` samt Belegen.
// Alle Log-Inhalte sind selbst geschrieben: erfundene Namen, erfundene SteamIDs (7656119000000xxxx), Adressen aus
// 192.0.2.0/24. Keine echte Datei des Clients dient als Vorlage.
// RCP-0061: getrackte Spieler nur aus der Liste des Companion-Servers (Anmeldung per Steam).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createAutoServer } from '../apps/desktop/src/main/autoserver.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import { createFakeRustLog } from '../apps/desktop/src/main/fake.js';
import {
  ASSIGN_NAME_MAX,
  createFights,
  STABLE_MIN_SPAN_MS,
  type FightsSource,
} from '../apps/desktop/src/main/fights.js';
import type { ClientFiles } from '../apps/desktop/src/main/rustclient.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS, type FightsState } from '../apps/desktop/src/shared/api.js';
import { causeLabel, causeSource, ENV_SOURCES, envSource, isBuildingPart } from '../apps/desktop/src/shared/fights.js';
import { openDb } from '../packages/core/src/db/index.js';
import { fightAssignments, fightHits } from '../packages/core/src/db/schema.js';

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
    tracked: [
      { id: '900001', name: 'Getrackt Eins' },
      { id: '900002', name: 'Getrackt Zwei' },
    ],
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
      tracked: () => (state.trackable ? state.tracked : undefined),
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

const H = 3_600_000;
/** Tod durch `who` mit Todesmeldung und Kampf-Log, das den tödlichen Treffer enthält (ein Beleg) */
const killedBy = (at: number, who: string, name = 'Buelo', id = ENEMY) =>
  death(at, name, id) + combatlog(at + 20_000, [[20.1, who, 'you', 'sks.entity', 'arm', 30, 0, 'killed']]);
/** Ein Kampf ohne Tod: ich treffe `who` */
const skirmish = (at: number, who: string) => combatlog(at + 15_000, [[15, 'you', who, 'mp5.entity', 'arm', 100, 80]]);
const who = (s: FightsState) => s.fights.map((f) => [f.opponent, f.named, f.assignment?.state ?? null]);

describe('RCP-0050 Umweltquellen', () => {
  it('[AK Tabelle] belegte Bezeichner mit Namen und Kategorie; Muster; Tiere, Feuer und Unbekanntes zählen nicht', () => {
    expect(Object.keys(ENV_SOURCES).sort()).toEqual(
      [
        'autoturret_deployed',
        'bradleyapc',
        'guntrap.deployed',
        'industrial_autoturret_deployed',
        'scientistnpc_bradley',
      ].sort(),
    );
    expect(envSource('autoturret_deployed')).toEqual({
      id: 'autoturret_deployed',
      label: 'Geschützturm',
      category: 'trap',
    });
    expect(envSource('guntrap.deployed')).toMatchObject({ label: 'Selbstschussanlage', category: 'trap' });
    expect(envSource('bradleyapc')).toMatchObject({ label: 'Bradley', category: 'npc' });
    expect(envSource('scientistnpc_bradley')).toMatchObject({ label: 'Wissenschaftler (Bradley)', category: 'npc' });
    // Muster
    expect(envSource('scientistnpc_heavy')).toMatchObject({ label: 'Wissenschaftler', category: 'npc' });
    expect(envSource('autoturret_x')).toMatchObject({ label: 'Geschützturm', category: 'trap' });
    expect(envSource('sam_site_turret_deployed')).toMatchObject({ label: 'SAM-Stellung', category: 'trap' });
    expect(envSource('sentry.scientist.static')).toMatchObject({ label: 'Geschütz (Monument)', category: 'trap' });
    expect(envSource('patrolhelicopter')).toMatchObject({ label: 'Patrouillenhubschrauber', category: 'npc' });
    expect(envSource('ch47scientists.entity')).toMatchObject({ label: 'Chinook', category: 'npc' });
    expect(envSource('npc_tunneldweller')).toMatchObject({ label: 'Tunnelbewohner', category: 'npc' });
    expect(envSource('npc_tunnel_x')).toMatchObject({ label: 'NPC', category: 'npc' });
    expect(envSource('bandit_guard')).toMatchObject({ category: 'npc' });
    expect(envSource('sam_static')).toMatchObject({ label: 'SAM-Stellung', category: 'trap' });
    expect(envSource('PatrolHelicopter')).toMatchObject({ category: 'npc' });
    // kein Gegner: Spieler, Bauteile, Tiere, Feuer (auch mit Verursacher im Namen), alles Unbekannte
    for (const t of [
      '',
      'N/A',
      'you',
      'player_123',
      'wall',
      'wall.external.high.stone',
      'roof.triangle',
      'floor',
      'wolf2',
      'bear',
      'boar_x.entity',
      'oilfireballsmall',
      'fireball_small_shotgun',
      'fireball_bradley_npc',
      'sleepingbag_x',
      'box.wooden.large',
    ]) {
      expect(envSource(t), t).toBeUndefined();
    }
    expect(isBuildingPart('wallpaper_x')).toBe(false);
    expect(isBuildingPart('door.hinged.metal')).toBe(true);
    // Todesarten
    expect(causeSource('killed by GunTrap')).toMatchObject({ id: 'guntrap.deployed', label: 'Selbstschussanlage' });
    expect(causeSource('killed by entity')).toMatchObject({ id: 'entity', category: 'other' });
    expect(causeLabel('killed by entity')).toBe('Objekt/Tier/NPC (nicht näher benannt)');
    expect(causeSource('killed by Bear')).toBeUndefined();
    expect(causeSource('fell from a great height')).toBeUndefined();
  });

  it('[AK Bauteile] Bauteile, Objekte, Tiere, Feuer, `N/A` und `you died first` zählen nicht', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      combatlog(at, [
        [60, 'you', 'wall.external.high.stone', 'mp5.entity', 'generic', 500, 480],
        [59, 'you', 'roof.triangle', 'mp5.entity', 'generic', 1000, 1000],
        [58, 'you', 'box.wooden.large', 'mp5.entity', 'generic', 300, 280],
        [57, 'you', 'sleepingbag_x', 'mp5.entity', 'generic', 100, 80],
        [56, 'you', 'sleepingbag_x', 'mp5.entity', 'generic', 80, 60],
        [55, 'you', 'N/A', 'N/A', 'generic', 358, 0, 'you died first ()'],
        [54, 'you', 'N/A', 'N/A', 'generic', 150, 0, 'you died first (killed)'],
        // Tiere und Feuer zählen nicht, in beiden Richtungen
        [50, 'you', 'boar_x', 'mp5.entity', 'generic', 80, 60],
        [49, 'wolf2', 'you', 'N/A', 'leg', 80, 70],
        [48, 'oilfireballsmall', 'you', 'N/A', 'generic', 70, 65],
        // zählen: Bradley (1000 Lebenspunkte), Geschütz auf mich
        [40, 'you', 'bradleyapc', 'mp5.entity', 'generic', 1000, 990],
        [30, 'autoturret_deployed', 'you', 'python.entity', 'generic', 56.6, 36.5],
      ]),
    );
    const stored = s.db
      .select()
      .from(fightHits)
      .all()
      .map((h) => h.opponent);
    expect(stored.sort()).toEqual(['e:autoturret_deployed', 'e:bradleyapc']);
  });

  it('[AK Kampfbildung] Umwelt-Gegner bilden Kämpfe wie Spieler; Liste, Quellen und Abzeichen je Kategorie', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      combatlog(at, [
        [120, 'autoturret_deployed', 'you', 'python.entity', 'generic', 100, 80],
        [110, 'autoturret_deployed', 'you', 'python.entity', 'generic', 80, 60],
        [100, 'you', 'scientistnpc_bradley', 'mp5.entity', 'generic', 80, 40],
        [99, 'scientistnpc_bradley', 'you', 'N/A', 'leg', 60, 50],
        [98, 'you', 'scientistnpc_bradley', 'mp5.entity', 'head', 40, 0, 'killed'],
        // mehr als 30 s später: ein neuer Kampf mit einem Wissenschaftler
        [30, 'scientistnpc_bradley', 'you', 'N/A', 'leg', 50, 40],
        [20, 'you', E, 'mp5.entity', 'arm', 100, 80],
      ]),
    );
    const env = s.fights.read({ scope: 'env' });
    expect(env.fights.map((f) => [f.opponent, f.kind, f.source?.category, f.kills, f.hitsIn, f.hitsOut])).toEqual([
      ['Wissenschaftler (Bradley)', 'env', 'npc', 0, 1, 0],
      ['Wissenschaftler (Bradley)', 'env', 'npc', 1, 1, 2],
      ['Geschützturm', 'env', 'trap', 0, 2, 0],
    ]);
    expect(env.fights.every((f) => f.opponentKey === null && !f.canTrack && !f.canAssign)).toBe(true);
    expect(env.totals).toMatchObject({ kills: 1, deaths: 0, taken: 60, dealt: 80 });
    expect(env.sources.map((r) => [r.label, r.taken, r.dealt, r.kills, r.deaths])).toEqual([
      ['Wissenschaftler (Bradley)', 20, 80, 1, 0],
      ['Geschützturm', 40, 0, 0, 0],
    ]);
    expect(env.opponents).toEqual([]);
    expect(env.scopeCounts).toEqual({ players: 1, env: 3, all: 4 });
    // „Spieler“: nur der Spieler; „Alle“: alles
    const players = s.fights.read();
    expect(players.scope).toBe('players');
    expect(players.fights.map((f) => f.opponent)).toEqual(['Unbekannt #1']);
    expect(players.sources).toEqual([]);
    expect(players.totals).toMatchObject({ kills: 0, taken: 0, dealt: 20 });
    const all = s.fights.read({ scope: 'all' });
    expect(all.fightCount).toBe(4);
    expect(all.totals).toMatchObject({ kills: 1, taken: 60, dealt: 100 });
    expect(s.fights.read({ scope: 'unsinn' }).scope).toBe('players');
    // aufgeklappt: die Gegenseite heißt wie die Quelle
    expect(s.fights.hits(env.fights[1]!.id, 'wipe')).toMatchObject({ opponent: 'Wissenschaftler (Bradley)', total: 3 });
  });

  it('[AK Tod] `killed by GunTrap` und `killed by entity` werden mit dem passenden Kampf ein Tod; unpassend nicht doppelt', async () => {
    const s = setup();
    s.time.t = T0 + 5 * H;
    const at = T0 + 600_000;
    await s.append(
      `${stamp(at)}You died: killed by GunTrap\n` +
        combatlog(at + 20_000, [
          [22, 'guntrap.deployed', 'you', 'N/A', 'generic', 40, 12.5],
          [20.2, 'guntrap.deployed', 'you', 'N/A', 'generic', 12.5, 0, 'killed'],
        ]) +
        `${stamp(at + H)}You died: killed by entity\n` +
        combatlog(at + H + 20_000, [
          [20.1, 'autoturret_deployed', 'you', 'python.entity', 'generic', 30, 0, 'killed'],
        ]) +
        // GunTrap gemeldet, aber ein Geschützturm im Log: kein Zusammenführen, der Tod zählt trotzdem einmal
        `${stamp(at + 2 * H)}You died: killed by GunTrap\n` +
        combatlog(at + 2 * H + 20_000, [
          [20.1, 'autoturret_deployed', 'you', 'python.entity', 'generic', 30, 0, 'killed'],
        ]),
    );
    const env = s.fights.read({ scope: 'env' });
    expect(env.fights.map((f) => [f.opponent, f.death, f.hasHits, f.cause])).toEqual([
      ['Selbstschussanlage', true, false, 'killed by GunTrap'],
      ['Geschützturm', true, true, null],
      ['Geschützturm', true, true, 'killed by entity'],
      ['Selbstschussanlage', true, true, 'killed by GunTrap'],
    ]);
    expect(env.totals.deaths).toBe(3);
    expect(env.sources.map((r) => [r.label, r.deaths])).toEqual([
      ['Selbstschussanlage', 2],
      ['Geschützturm', 1],
    ]);
    expect(s.fights.read().totals.deaths).toBe(0);
    // eine unbekannte Todesart bleibt, wie bisher, unter „Spieler“
    await s.append(`${stamp(at + 3 * H)}You died: fell from a great height\n`);
    expect(s.fights.read().fights.map((f) => [f.kind, f.cause])).toEqual([['none', 'fell from a great height']]);
  });

  it('[AK Regression] „Spieler“ zeigt mit den Daten aus RCP-0048 dasselbe wie bisher; die Umwelt steht daneben', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      death(at - 100_000) +
        combatlog(at, [
          [103, E, 'you', 'jackhammer.entity', 'stomach', 66.6, 58.4, '', '1.1m'],
          [100.1, E, 'you', 'jackhammer.entity', 'stomach', 58.4, 0, 'killed', '1.1m'],
          [80, 'you', 'roof.triangle', 'mp5.entity', 'generic', 1000, 1000],
          [79, 'fireball_small_shotgun', 'you', 'N/A', 'generic', 50, 45],
          [46.7, F, 'you', 'm16a2.entity', 'head', 99.1, 72.2, '', '49.2m'],
          [44.74, 'you', F, 'mp5.entity', 'arm', 95.2, 84.2, '', '49.1m'],
          [44.05, 'you', 'N/A', 'mp5.entity', 'generic', 0, 0, 'projectile_los_detailed', '52.1m'],
          [20, 'you', F, 'mp5.entity', 'head', 84.2, 4, 'wounded', '47.5m'],
          [14.56, 'you', F, 'mp5.entity', 'arm', 4, 0, 'killed', '47.1m'],
        ]),
    );
    const state = s.fights.read();
    // dieselben Zahlen wie im Test „[AK Kampf]“ von RCP-0048
    expect(state.fights.map((f) => [f.opponent, f.kills, f.death, f.hitsOut, f.hitsIn])).toEqual([
      ['Unbekannt #2', 1, false, 3, 1],
      ['Buelo', 0, true, 0, 2],
    ]);
    expect(state.fights[0]).toMatchObject({ cover: 1, dealt: 95.2, taken: 26.9 });
    expect(state.totals).toEqual({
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
      woundedIn: 0,
    });
    expect(state.weapons).toEqual([{ weapon: 'mp5.entity', hits: 3, damage: 95.2, headHits: 1, avgDistance: 47.9 }]);
    expect(state.opponents.map((o) => [o.name, o.kills, o.deaths, o.dealt, o.taken])).toEqual([
      ['Unbekannt #2', 1, 0, 95.2, 26.9],
      ['Buelo', 0, 1, 0, 66.6],
    ]);
    // das Brandschrot auf mich zählt nirgends (Feuer ist keine Umweltquelle)
    expect(s.fights.read({ scope: 'env' }).fights).toEqual([]);
    expect(s.fights.read({ scope: 'all' }).totals).toMatchObject({ taken: 93.5, deaths: 1 });
  });

  it('[AK Bestand] das laufende Log noch einmal gelesen (Neustart nach dem Update): Spieler-Treffer nicht doppelt, Umwelt kommt dazu', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(
      combatlog(at, [
        [40, 'you', E, 'mp5.entity', 'arm', 100, 88],
        [39, 'autoturret_deployed', 'you', 'python.entity', 'generic', 100, 80],
        [30, E, 'you', 'm16a2.entity', 'head', 99, 72],
        [20, 'bradleyapc', 'you', 'N/A', 'leg', 80, 70],
      ]),
    );
    // so stünde es nach RCP-0048 in der Datenbank: ohne Umwelt
    s.db.$client.prepare("delete from fight_hits where opponent like 'e:%'").run();
    expect(s.db.select().from(fightHits).all()).toHaveLength(2);
    const again = s.create();
    await again.auto.tick();
    const opponents = s.db
      .select()
      .from(fightHits)
      .all()
      .map((h) => h.opponent)
      .sort();
    expect(opponents).toEqual(['31916853', '31916853', 'e:autoturret_deployed', 'e:bradleyapc']);
  });

  it('[AK Bestand] früher gespeicherte Tiere und Feuer erscheinen nicht mehr', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(combatlog(at, [[39, 'autoturret_deployed', 'you', 'python.entity', 'generic', 100, 80]]));
    // so stand es vor der Einschränkung in der Datenbank
    s.db.$client
      .prepare(
        'insert into fight_hits (relay_id, at, epoch, opponent, out, weapon, ammo, area, distance, old_hp, new_hp, info) ' +
          "select relay_id, at + 1000, epoch, 'e:wolf2', out, 'N/A', ammo, area, distance, old_hp, new_hp, info from fight_hits",
      )
      .run();
    const env = s.create().fights.read({ scope: 'env' });
    expect(env.fights.map((f) => f.opponent)).toEqual(['Geschützturm']);
    expect(env.sources.map((r) => r.label)).toEqual(['Geschützturm']);
    expect(env.totals).toMatchObject({ taken: 20 });
  });
});

describe('RCP-0050 Zuweisen', () => {
  it('[AK Zuweisen] Auswahl, freier Name, ändern, aufheben; gekennzeichnet; „Tracken“ übergibt den Namen', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(killedBy(at, F, 'Buelo') + skirmish(at + 60_000, E));
    const before = s.fights.read();
    const fight = before.fights.find((f) => f.opponent === 'Unbekannt #2')!;
    expect(fight).toMatchObject({ canAssign: true, named: null, assignment: null });
    expect(before.fights.find((f) => f.opponent === 'Buelo')!.canAssign).toBe(false);
    const info = s.fights.assignInfo(fight.id, 'wipe')!;
    expect(info).toMatchObject({
      label: 'Unbekannt #2',
      kennungen: 1,
      current: null,
      evidence: { pairings: 0, stable: false, contradiction: false },
      tracked: [
        { id: '900001', name: 'Getrackt Eins' },
        { id: '900002', name: 'Getrackt Zwei' },
      ],
    });
    expect(info.opponents).toEqual([{ key: expect.stringMatching(/^n\d+$/), name: 'Buelo' }]);
    expect(info.server).toMatchObject({ pairings: 1, contradictions: 0 });
    expect(JSON.stringify(info)).not.toContain(ENEMY);

    // freier Name: gekürzt, ohne Steuerzeichen
    expect(s.fights.assign(fight.id, 'wipe', { kind: 'name', name: `  Kla\u0007us ${'x'.repeat(60)}` })).toMatchObject({
      ok: true,
    });
    let state = s.fights.read();
    let f = state.fights.find((x) => x.id === fight.id)!;
    expect(f.opponent).toHaveLength(ASSIGN_NAME_MAX);
    expect(f).toMatchObject({ named: 'assigned', assignment: { state: 'active' }, canAssign: true, canTrack: true });
    expect(f.opponentKey).toMatch(/^a\d+$/);
    expect(state.opponents.find((o) => o.key === f.opponentKey)).toMatchObject({ assigned: true, anon: false });
    expect(s.fights.trackInput(f.opponentKey)).toEqual({ ok: true, input: f.opponent });
    expect(s.db.select().from(fightAssignments).all()).toMatchObject([
      { refKind: null, refId: null, opponent: '31916853' },
    ]);

    // ändern: auf den bekannten Gegner → eine Zeile mit ihm, „Tracken“ wie dort
    expect(s.fights.assign(f.opponentKey, 'wipe', { kind: 'opponent', key: info.opponents[0]!.key }).ok).toBe(true);
    state = s.fights.read();
    f = state.fights.find((x) => x.id === fight.id)!;
    expect(f).toMatchObject({ opponent: 'Buelo', named: 'assigned' });
    expect(state.opponents.map((o) => [o.name, o.deaths, o.assigned])).toEqual([['Buelo', 1, true]]);
    expect(s.db.select().from(fightAssignments).all()).toHaveLength(1);
    // ändern: getrackter Spieler → nur der Name, nichts zu tracken
    expect(s.fights.assign(fight.id, 'wipe', { kind: 'tracked', id: '900002' }).ok).toBe(true);
    f = s.fights.read().fights.find((x) => x.id === fight.id)!;
    expect(f).toMatchObject({ opponent: 'Getrackt Zwei', opponentKey: 't900002', canTrack: false });
    expect(s.fights.assignInfo(fight.id, 'wipe')!.current).toMatchObject({ name: 'Getrackt Zwei', via: 'tracked' });
    // aufheben
    expect(s.fights.unassign(fight.id, 'wipe')).toEqual({ ok: true, text: 'Zuweisung aufgehoben.' });
    expect(s.fights.read().fights.find((x) => x.id === fight.id)).toMatchObject({
      opponent: 'Unbekannt #2',
      named: null,
    });
    expect(s.fights.unassign(fight.id, 'wipe').ok).toBe(false);
  });

  it('[AK Zuweisen] zwei Kennungen, derselbe Spieler: eine Zeile in der Gegnerliste', async () => {
    const s = setup();
    const at = T0 + 600_000;
    await s.append(skirmish(at, E) + skirmish(at + 60_000, F) + skirmish(at + 120_000, 'player_77'));
    const ids = s.fights.read().fights.map((f) => f.id);
    s.fights.assign(ids[0], 'wipe', { kind: 'name', name: 'Klaus' });
    s.fights.assign(ids[1], 'wipe', { kind: 'name', name: 'klaus' });
    s.fights.assign(ids[2], 'wipe', { kind: 'tracked', id: '900001' });
    const state = s.fights.read();
    expect(state.opponents.map((o) => [o.name, o.dealt])).toEqual([
      ['Klaus', 40],
      ['Getrackt Eins', 20],
    ]);
    // Aufheben an der Zeile gilt für beide Kennungen
    const row = state.opponents.find((o) => o.name === 'Klaus')!;
    expect(s.fights.assignInfo(row.key, 'wipe')).toMatchObject({ kennungen: 2 });
    expect(s.fights.unassign(row.key, 'wipe').ok).toBe(true);
    expect(s.fights.read().opponents.map((o) => o.name)).toEqual(['Unbekannt #3', 'Unbekannt #2', 'Getrackt Eins']);
  });

  it('[AK Belege] zwei Belege aus zwei Verbindungen, über 30 min auseinander: der Name gilt im ganzen Wipe', async () => {
    const s = setup();
    s.time.t = T0 + 10 * H;
    await s.append(
      killedBy(T0 + 600_000, E) +
        connect(T0 + H) +
        killedBy(T0 + H + 600_000, E) +
        connect(T0 + 5 * H) +
        skirmish(T0 + 5 * H + 60_000, E),
    );
    const state = s.fights.read();
    expect(state.ids).toMatchObject({ pairings: 2, repeated: 1, stable: 1, contradictions: 0 });
    expect(state.fights[0]).toMatchObject({ opponent: 'Buelo', named: 'stable', canAssign: false });
    expect(state.opponents.map((o) => [o.name, o.stable])).toEqual([['Buelo', true]]);
    expect(s.fights.assignInfo(state.fights[0]!.id, 'wipe')).toBeNull();
  });

  it('[AK Belege] unter der Schwelle nicht: zwei Belege in einer Verbindung, oder weniger als 30 min auseinander', async () => {
    const one = setup();
    one.time.t = T0 + 10 * H;
    await one.append(
      killedBy(T0 + 600_000, E) + killedBy(T0 + H, E) + connect(T0 + 5 * H) + skirmish(T0 + 5 * H + 60_000, E),
    );
    expect(one.fights.read().ids).toMatchObject({ pairings: 2, repeated: 1, stable: 0 });
    expect(one.fights.read().fights[0]).toMatchObject({ named: null, canAssign: true });
    const short = setup();
    short.time.t = T0 + 10 * H;
    const gap = STABLE_MIN_SPAN_MS - 120_000;
    await short.append(
      killedBy(T0 + 600_000, E) +
        connect(T0 + 600_000 + 60_000) +
        killedBy(T0 + 600_000 + gap, E) +
        connect(T0 + 5 * H) +
        skirmish(T0 + 5 * H + 60_000, E),
    );
    expect(short.fights.read().ids).toMatchObject({ pairings: 2, stable: 0 });
    expect(short.fights.read().fights[0]!.named).toBeNull();
  });

  it('[AK Widerspruch] die Kennung gehört später jemand anderem: enge Regel, Zuweisung nur im eigenen Abschnitt, gekennzeichnet', async () => {
    const s = setup();
    s.time.t = T0 + 10 * H;
    // Verbindung 1: ein Kampf ohne Namen, dem der Nutzer „Klaus“ zuweist
    await s.append(skirmish(T0 + 600_000, E));
    const x = s.fights.read().fights[0]!;
    s.fights.assign(x.id, 'wipe', { kind: 'name', name: 'Klaus' });
    expect(s.fights.read().fights[0]).toMatchObject({ opponent: 'Klaus', assignment: { state: 'active' } });
    // Verbindung 2: Beleg Buelo; Verbindung 3: Beleg „Zweiter“ (Widerspruch); Verbindung 4: Kampf ohne Tod
    await s.append(
      connect(T0 + H) +
        killedBy(T0 + H + 600_000, E) +
        connect(T0 + 2 * H) +
        killedBy(T0 + 2 * H + 600_000, E, 'Zweiter', OTHER) +
        connect(T0 + 3 * H) +
        skirmish(T0 + 3 * H + 60_000, E),
    );
    const state = s.fights.read();
    expect(state.ids).toMatchObject({ pairings: 2, contradictions: 1, stable: 0, assignments: 1 });
    expect(who(state)).toEqual([
      ['Unbekannt #4', null, 'suspended'],
      ['Zweiter', 'death', 'suspended'],
      ['Buelo', 'death', 'overridden'],
      ['Klaus', 'assigned', 'uncertain'],
    ]);
    expect(state.opponents.find((o) => o.name === 'Klaus')).toMatchObject({ assigned: true, uncertain: true });
    const info = s.fights.assignInfo(state.fights[0]!.id, 'wipe')!;
    expect(info.evidence).toMatchObject({ pairings: 2, connections: 2, contradiction: true, stable: false });
    // eine neue Zuweisung im späteren Abschnitt lässt die frühere stehen
    s.fights.assign(state.fights[0]!.id, 'wipe', { kind: 'name', name: 'Dritter' });
    expect(who(s.fights.read())).toEqual([
      ['Dritter', 'assigned', 'uncertain'],
      ['Zweiter', 'death', 'overridden'],
      ['Buelo', 'death', 'overridden'],
      ['Klaus', 'assigned', 'uncertain'],
    ]);
    expect(s.db.select().from(fightAssignments).all()).toHaveLength(2);
  });

  it('[AK Vorrang] eine Todesmeldung geht der Zuweisung vor und wird angezeigt; derselbe Spieler: bestätigt', async () => {
    const s = setup();
    s.time.t = T0 + 10 * H;
    await s.append(skirmish(T0 + 600_000, E));
    const x = s.fights.read().fights[0]!;
    s.fights.assign(x.id, 'wipe', { kind: 'name', name: 'Klaus' });
    // dieselbe Verbindung: E tötet mich, die Meldung nennt Buelo
    await s.append(killedBy(T0 + 900_000, E));
    expect(who(s.fights.read())).toEqual([
      ['Buelo', 'death', 'overridden'],
      ['Buelo', 'earlier', 'overridden'],
    ]);
    // die Zuweisung bleibt änderbar: auf den bekannten Gegner Buelo, dann bestätigt
    const info = s.fights.assignInfo(x.id, 'wipe')!;
    expect(info.current).toMatchObject({ name: 'Klaus', via: 'name' });
    expect(info.evidence).toMatchObject({ pairings: 1, name: 'Buelo', contradiction: false });
    expect(s.fights.assign(x.id, 'wipe', { kind: 'opponent', key: info.opponents[0]!.key }).ok).toBe(true);
    expect(who(s.fights.read())).toEqual([
      ['Buelo', 'death', 'confirmed'],
      ['Buelo', 'earlier', 'confirmed'],
    ]);
  });

  it('[AK Wipe] eine Zuweisung gilt nur im Wipe, in dem sie gesetzt wurde; danach räumt die App sie weg', async () => {
    const s = setup({ wipeAt: T0 - H });
    s.time.t = T0 + 10 * H;
    await s.append(skirmish(T0 + 600_000, E));
    s.fights.tick();
    const x = s.fights.read().fights[0]!;
    s.fights.assign(x.id, 'wipe', { kind: 'name', name: 'Klaus' });
    expect(s.db.select().from(fightAssignments).all()).toMatchObject([{ wipeAt: T0 - H }]);
    expect(s.fights.read({ period: 'session' }).fights[0]!.opponent).toBe('Klaus');
    // neuer Wipe: der alte Kampf steht unter „Diese Sitzung“ noch da, aber ohne die Zuweisung
    s.state.wipeAt = T0 + 2 * H;
    s.time.t += 2 * H;
    s.fights.tick();
    expect(s.fights.read({ period: 'session' }).fights[0]).toMatchObject({
      opponent: 'Unbekannt #1',
      assignment: null,
    });
    expect(s.db.select().from(fightAssignments).all()).toEqual([]);
  });

  it('[AK Löschen] „Kampf-Daten löschen“ löscht auch die Zuweisungen; Belege gehen mit den Todesmeldungen', async () => {
    const s = setup();
    await s.append(killedBy(T0 + 600_000, F) + skirmish(T0 + 700_000, E));
    s.fights.assign(s.fights.read().fights[0]!.id, 'wipe', { kind: 'name', name: 'Klaus' });
    expect(s.fights.read().ids).toMatchObject({ pairings: 1, assignments: 1 });
    expect(s.fights.clear().ok).toBe(true);
    expect(s.db.select().from(fightAssignments).all()).toEqual([]);
    expect(s.fights.read().ids).toEqual({ pairings: 0, repeated: 0, stable: 0, contradictions: 0, assignments: 0 });
  });

  it('[AK Eingaben] Schlüssel anderer Server, unbekannte Verweise, leere und überlange Namen, Modul aus', async () => {
    const s = setup();
    await s.append(killedBy(T0 + 600_000, F) + skirmish(T0 + 700_000, E));
    const id = s.fights.read().fights[0]!.id;
    const bad = [
      [id, { kind: 'name', name: '' }],
      [id, { kind: 'name', name: ' \u0000 ' }],
      [id, { kind: 'name', name: 'x'.repeat(201) }],
      [id, { kind: 'name', name: 7 }],
      [id, { kind: 'opponent', key: 'n999' }],
      [id, { kind: 'opponent', key: 'x1' }],
      [id, { kind: 'tracked', id: '123' }],
      [id, { kind: 'steam', steamId: ENEMY }],
      [id, null],
      ['h999999', { kind: 'name', name: 'Klaus' }],
      ['gibt es nicht', { kind: 'name', name: 'Klaus' }],
      [7, { kind: 'name', name: 'Klaus' }],
    ] as const;
    for (const [key, choice] of bad)
      expect(s.fights.assign(key, 'wipe', choice).ok, JSON.stringify(choice)).toBe(false);
    expect(s.db.select().from(fightAssignments).all()).toEqual([]);
    expect(s.fights.assignInfo('h999999', 'wipe')).toBeNull();
    // anderer Server aktiv: der Schlüssel gilt dort nicht
    s.state.active = 'r-2';
    expect(s.fights.assign(id, 'wipe', { kind: 'name', name: 'Klaus' }).ok).toBe(false);
    s.state.active = 'r-1';
    // ohne Anmeldung am Companion-Server keine getrackten Spieler
    s.state.trackable = false;
    expect(s.fights.assignInfo(id, 'wipe')!.tracked).toBeNull();
    expect(s.fights.assign(id, 'wipe', { kind: 'tracked', id: '900001' })).toEqual({
      ok: false,
      text: 'Nicht am Companion-Server angemeldet.',
    });
  });

  it('[AK Datenschutz] Namen und SteamIDs nie im Log der App; die Auswahl nennt keine SteamID; keine erfundene SteamID', async () => {
    const s = setup();
    await s.append(killedBy(T0 + 600_000, F) + skirmish(T0 + 700_000, E));
    const id = s.fights.read().fights[0]!.id;
    const info = s.fights.assignInfo(id, 'wipe')!;
    s.fights.assign(id, 'wipe', { kind: 'name', name: 'Geheimer Klaus' });
    s.fights.assign(id, 'wipe', { kind: 'opponent', key: info.opponents[0]!.key });
    s.fights.assign(id, 'wipe', { kind: 'tracked', id: '900001' });
    // ein Fehler beim Speichern loggt nur die Art
    s.db.$client.exec(
      "create trigger rcp50_fail before insert on fight_assignments begin select raise(abort, 'gesperrt'); end",
    );
    expect(s.fights.assign(id, 'wipe', { kind: 'name', name: 'Geheimer Klaus' }).ok).toBe(false);
    const logged = s.logs.join('\n');
    for (const secret of ['Buelo', 'Klaus', 'Getrackt', ENEMY, '900001', '31916853']) {
      expect(logged, secret).not.toContain(secret);
    }
    for (const out of [JSON.stringify(info), JSON.stringify(s.fights.read({ scope: 'all' }))]) {
      expect(out).not.toContain(ENEMY);
    }
  });

  it('[AK Datenschutz] Zuweisungen speichern nie eine erfundene SteamID; der Tracker gibt nur ID und Name', () => {
    const src = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/main/fights.ts'), 'utf8');
    // `refId` ist die SteamID aus `fight_deaths` oder die BM-ID aus der Liste des Trackers, sonst `null`
    expect(src).toMatch(/refKind: 'opponent', refId: row\.steamId/);
    expect(src).toMatch(/refKind: 'tracked', refId: t\.id/);
    expect(src).toMatch(/refKind: null, refId: null/);
    const core = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/main/core.ts'), 'utf8');
    // RCP-0061: getrackte Spieler kommen aus der Liste des Companion-Servers, nur ID und Name
    expect(core).toMatch(/tracked: \(\) => \(companion\.configured\(\) \? companion\.trackedPlayers\(\) : undefined\)/);
    const companion = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/main/companion.ts'), 'utf8');
    expect(companion).toMatch(/return \[\.\.\.seen\]\.map\(\(\[id, name\]\) => \(\{ id, name \}\)\)/);
  });
});

describe('RCP-0050 Brücke', () => {
  function bridge(opts: { viewer?: string; trusted?: boolean } = {}) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      activity: {} as never,
      map: {} as never,
      minimap: {} as never,
      stats: {} as never,
      cameras: {} as never,
      autoServer: { state: () => ({}), set: () => ({}) } as never,
      fights: {
        read: () => ({}),
        hits: () => null,
        trackInput: () => ({ ok: false, text: '' }),
        clear: () => ({ ok: true }),
        assignInfo: (...args: unknown[]) => (calls.push(['info', ...args]), null),
        assign: (...args: unknown[]) => (calls.push(['assign', ...args]), { ok: true }),
        unassign: (...args: unknown[]) => (calls.push(['unassign', ...args]), { ok: true }),
      } as never,
      update: {} as never,
      automation: {} as never,
      openRelease: () => false,
      viewer: () => opts.viewer ?? 'main',
      trusted: () => opts.trusted ?? true,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    return { calls, call };
  }

  it('[AK Brücke] Zuweisen nur aus dem Hauptfenster; die Eingaben gehen ungeprüft nur an `fights.ts`', () => {
    const main = bridge();
    main.call(CHANNELS.fightAssignInfo, 'h1', 'wipe');
    main.call(CHANNELS.fightAssign, 'h1', 'wipe', { kind: 'name', name: 'X' });
    main.call(CHANNELS.fightUnassign, 'h1', 'wipe');
    expect(main.calls).toEqual([
      ['info', 'h1', 'wipe'],
      ['assign', 'h1', 'wipe', { kind: 'name', name: 'X' }],
      ['unassign', 'h1', 'wipe'],
    ]);
    const mini = bridge({ viewer: 'minimap' });
    expect(() => mini.call(CHANNELS.fightAssignInfo, 'h1', 'wipe')).toThrow('Aufruf nicht erlaubt');
    expect(mini.call(CHANNELS.fightAssign, 'h1', 'wipe', {})).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(mini.call(CHANNELS.fightUnassign, 'h1', 'wipe')).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(mini.calls).toEqual([]);
    const foreign = bridge({ trusted: false });
    for (const channel of [CHANNELS.fightAssignInfo, CHANNELS.fightAssign, CHANNELS.fightUnassign]) {
      expect(() => foreign.call(channel), channel).toThrow('Aufruf nicht erlaubt');
    }
    expect(foreign.calls).toEqual([]);
  });
});

describe('RCP-0050 Probe-Log', () => {
  it('die Probe schreibt ein Kampf-Log mit Geschützturm, Wissenschaftler, Wolf und einem unbekannten Spieler', async () => {
    const s = setup();
    const probe = createFakeRustLog();
    s.time.t = T0 + 2 * H;
    await s.append(probe.lines('env', T0 + H));
    const env = s.fights.read({ scope: 'env' });
    expect(env.sources.map((r) => r.label).sort()).toEqual(['Geschützturm', 'Wissenschaftler (Bradley)']);
    expect(s.fights.read().fights.map((f) => f.opponent)).toEqual(['Unbekannt #1']);
  });
});
