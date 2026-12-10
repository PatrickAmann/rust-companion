// RCP-0033: Karte der Desktop-App (Koordinaten, Raster, Kartenbild mit Zwischenspeicher, Marker, eigene Einträge).
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { createFakePorts, FAKE_MAP, FAKE_MONUMENTS, FAKE_STEAM_ID } from '../apps/desktop/src/main/fake.js';
import {
  cleanMeta,
  createMap,
  DEFAULT_LAYERS,
  fileMapCache,
  imageType,
  MAP_RELOAD_MS,
  MAP_RETRY_MS,
  MARKERS_MS,
  parseMap,
  parseMarkers,
  wipeKey,
} from '../apps/desktop/src/main/map.js';
import { createMapItems } from '../apps/desktop/src/main/mapitems.js';
import { createOverview, parseTeam } from '../apps/desktop/src/main/overview.js';
import { probeMapImage } from '../apps/desktop/src/main/probe-image.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { isOwnSender, sendToWindows } from '../apps/desktop/src/main/windows.js';
import { diffTeam } from '../apps/desktop/src/main/teamwatch.js';
import { CHANNELS, type MapState, type Overview } from '../apps/desktop/src/shared/api.js';
import {
  columnName,
  distance,
  gridCell,
  gridCount,
  gridLabel,
  insideMap,
  pixelToWorld,
  worldToPixel,
} from '../apps/desktop/src/shared/mapgeo.js';
import {
  cleanText,
  ITEMS_MAX,
  NAME_MAX,
  NOTE_MAX,
  parseItemInput,
  RADIUS_MAX,
  type MapItemInput,
} from '../apps/desktop/src/shared/mapitems.js';
import { monumentName } from '../apps/desktop/src/shared/monuments.js';
import { openDb } from '../packages/core/src/db/index.js';
import { eventLog, mapItems } from '../packages/core/src/db/schema.js';
import type { ServerLink } from '../packages/core/src/servers.js';
import { gridLabel as coreGridLabel } from '../packages/core/src/team.js';

const T0 = Date.parse('2026-12-10T12:00:00Z');
const DAY = 24 * 3_600_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean | Promise<boolean>, what: string): Promise<void> {
  const t0 = Date.now();
  while (!(await cond())) {
    if (Date.now() - t0 > 3_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(5);
  }
}
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});
const tmp = () => {
  const d = mkdtempSync(path.join(tmpdir(), 'rc-desk-map-'));
  dirs.push(d);
  return d;
};

describe('RCP-0033 Koordinaten und Raster', () => {
  const SIZES = [1000, 1500, 2000, 3000, 3500, 3750, 4000, 4250, 4500, 5000, 6000];

  it('[AK Raster] Planquadrate stimmen für jede Kartengröße mit `gridLabel` des Kerns überein', () => {
    // fester Zufall, damit ein Fehler wiederholbar ist
    let seed = 12345;
    const random = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff), seed / 0x7fffffff);
    for (const size of SIZES) {
      for (let i = 0; i < 2000; i++) {
        const x = random() * size * 1.1 - size * 0.05;
        const y = random() * size * 1.1 - size * 0.05;
        expect(gridLabel(x, y, size), `${x}/${y} bei ${size}`).toBe(coreGridLabel(x, y, size));
      }
      // Ränder und Ecken
      for (const [x, y] of [
        [0, 0],
        [0, size - 0.001],
        [size - 0.001, 0],
        [size, size],
        [-0.001, 10],
        [10, size],
      ] as const) {
        expect(gridLabel(x, y, size)).toBe(coreGridLabel(x, y, size));
      }
    }
    // Unterkante: bei genau y = 0 nennt der Kern die Zeile `n`, die es im Raster nicht gibt (25 Zeilen: 0 bis 24).
    // Die App bleibt dazu gleich, statt es still anders zu machen (siehe Spec, „Offen“).
    expect(coreGridLabel(10, 0, 3750)).toBe('A25');
    expect(gridLabel(10, 0, 3750)).toBe('A25');
    expect(gridLabel(10, 0.001, 3750)).toBe('A24');
    // rechter Rand: knapp unter `mapSize` ist die letzte Spalte, genau `mapSize` liegt außerhalb
    expect(gridLabel(3749.999, 100, 3750)).toBe(coreGridLabel(3749.999, 100, 3750));
    expect(gridLabel(3749.999, 100, 3750)).toMatch(/^Y\d+$/);
    expect(gridLabel(3750, 100, 3750)).toBeUndefined();
    expect(gridLabel(10, 10, 0)).toBeUndefined();
    expect(gridLabel(10, 10, Number.NaN)).toBeUndefined();
  });

  it('[AK Raster] die gezeichneten Zellen (Spalte von links, Zeile von oben) tragen die Namen des Kerns', () => {
    for (const size of SIZES) {
      const n = gridCount(size);
      const cell = gridCell(size);
      expect(n).toBe(Math.floor(size / 146.3));
      expect(cell * n).toBeCloseTo(size, 6);
      for (let i = 0; i < n; i++) {
        for (let j = 0; j < n; j++) {
          // Mitte der Zelle, wie die Oberfläche sie beschriftet
          expect(`${columnName(i)}${j}`).toBe(coreGridLabel((i + 0.5) * cell, size - (j + 0.5) * cell, size));
        }
      }
    }
    expect([0, 25, 26, 27, 51, 52].map(columnName)).toEqual(['A', 'Z', 'AA', 'AB', 'AZ', 'BA']);
  });

  it('[AK Koordinaten] Spielkoordinaten ↔ Bildpixel mit Meeresrand, y im Bild nach unten', () => {
    const geo = { width: 2000, height: 2400, oceanMargin: 250, mapSize: 3000 };
    // Ursprung unten links
    expect(worldToPixel(geo, 0, 0)).toEqual({ x: 250, y: 2150 });
    expect(worldToPixel(geo, 3000, 3000)).toEqual({ x: 1750, y: 250 });
    expect(worldToPixel(geo, 1500, 1500)).toEqual({ x: 1000, y: 1200 });
    for (const [x, y] of [
      [0, 0],
      [1234.5, 87.25],
      [3000, 3000],
      [-100, 3100],
    ] as const) {
      const p = worldToPixel(geo, x, y);
      const back = pixelToWorld(geo, p.x, p.y);
      expect(back.x).toBeCloseTo(x, 6);
      expect(back.y).toBeCloseTo(y, 6);
    }
    // dieselbe Rechnung wie das Kartenbild des Bots (`apps/bot/src/mapimage.ts`: Quellpixel je Meter ab dem Meeresrand)
    const sx = (geo.width - 2 * geo.oceanMargin) / geo.mapSize;
    const sy = (geo.height - 2 * geo.oceanMargin) / geo.mapSize;
    expect(worldToPixel(geo, 700, 900)).toEqual({ x: 250 + 700 * sx, y: 2400 - 250 - 900 * sy });
    expect(distance({ x: 0, y: 0 }, { x: 300, y: 400 })).toBe(500);
    expect(insideMap(0, 3000, 3000)).toBe(true);
    expect(insideMap(-1, 5, 3000)).toBe(false);
    expect(insideMap(Number.NaN, 5, 3000)).toBe(false);
  });
});

const MARKER: MapItemInput = {
  kind: 'marker',
  name: 'Basis',
  note: 'Airlock Nord',
  color: 'red',
  icon: 'home',
  x: 1800,
  y: 2300,
  x2: null,
  y2: null,
  radius: null,
  visibility: 'own',
};

describe('RCP-0033 Eingabeprüfung eigener Marker und Zonen', () => {
  it('[AK Eingaben] feste Auswahl, Längen, Koordinaten im Kartenbereich, Radius-Grenzen', () => {
    const ok = parseItemInput(MARKER, 3750);
    expect(ok).toEqual({ ok: true, item: MARKER });
    const bad = (patch: Record<string, unknown>) => parseItemInput({ ...MARKER, ...patch }, 3750).ok;
    expect(bad({ color: '#ff0000' })).toBe(false);
    expect(bad({ color: 'constructor' })).toBe(false);
    expect(bad({ icon: 'bomb' })).toBe(false);
    expect(bad({ kind: 'polygon' })).toBe(false);
    expect(bad({ visibility: 'all' })).toBe(false);
    expect(bad({ name: '   ' })).toBe(false);
    expect(bad({ name: 42 })).toBe(false);
    expect(bad({ name: 'x'.repeat(10 * NAME_MAX + 1) })).toBe(false);
    expect(bad({ note: 'x'.repeat(10 * NOTE_MAX + 1) })).toBe(false);
    expect(bad({ x: -1 })).toBe(false);
    expect(bad({ y: 3750.5 })).toBe(false);
    expect(bad({ x: Number.NaN })).toBe(false);
    expect(bad({ x: '100' })).toBe(false);
    expect(parseItemInput(null, 3750).ok).toBe(false);
    expect(parseItemInput('marker', 3750).ok).toBe(false);
    // Namen und Notizen: druckbar, gekürzt; Notiz darf Zeilen haben
    const cut = parseItemInput(
      { ...MARKER, name: `  A\u0000\nB ${'x'.repeat(100)}`, note: 'eins\r\nzwei\u0007' },
      3750,
    );
    expect(cut.ok && cut.item.name).toHaveLength(NAME_MAX);
    expect(cut.ok && cut.item.name.startsWith('A B x')).toBe(true);
    expect(cut.ok && cut.item.note).toBe('eins\nzwei');
    expect(cleanText('a'.repeat(500), NOTE_MAX, true)).toHaveLength(NOTE_MAX);
    // ein Marker trägt weder Radius noch zweite Ecke
    const stripped = parseItemInput({ ...MARKER, radius: 50, x2: 5, y2: 5 }, 3750);
    expect(stripped.ok && stripped.item).toMatchObject({ radius: null, x2: null, y2: null });
  });

  it('[AK Zonen] Kreis mit Radius in Grenzen, Rechteck mit geordneten Ecken und Mindestgröße', () => {
    const circle = { ...MARKER, kind: 'circle', radius: 150 };
    expect(parseItemInput(circle, 3750)).toMatchObject({ ok: true, item: { kind: 'circle', radius: 150, x2: null } });
    expect(parseItemInput({ ...circle, radius: 9 }, 3750).ok).toBe(false);
    expect(parseItemInput({ ...circle, radius: RADIUS_MAX + 1 }, 3750).ok).toBe(false);
    expect(parseItemInput({ ...circle, radius: null }, 3750).ok).toBe(false);
    const rect = { ...MARKER, kind: 'rect', x: 500, y: 900, x2: 200, y2: 400 };
    expect(parseItemInput(rect, 3750)).toMatchObject({
      ok: true,
      item: { x: 200, y: 400, x2: 500, y2: 900, radius: null },
    });
    expect(parseItemInput({ ...rect, x2: 495 }, 3750).ok).toBe(false);
    expect(parseItemInput({ ...rect, x2: 4000 }, 3750).ok).toBe(false);
    expect(parseItemInput({ ...rect, y2: null }, 3750).ok).toBe(false);
    // keine Zahlen
    for (const v of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, '5', null, undefined]) {
      expect(parseItemInput({ ...circle, radius: v }, 3750).ok, `radius ${String(v)}`).toBe(false);
      expect(parseItemInput({ ...rect, x2: v }, 3750).ok, `x2 ${String(v)}`).toBe(false);
      expect(parseItemInput({ ...rect, y2: v }, 3750).ok, `y2 ${String(v)}`).toBe(false);
    }
    // genau auf dem Rand der Karte ist erlaubt
    expect(parseItemInput({ ...MARKER, x: 3750, y: 0 }, 3750).ok).toBe(true);
    expect(parseItemInput({ ...rect, x: 3740, x2: 3750, y: 0, y2: 10 }, 3750)).toMatchObject({
      ok: true,
      item: { x: 3740, x2: 3750, y: 0, y2: 10 },
    });
    // unter 10 m, auch wenn es erst das Runden auf Dezimeter so aussehen ließe
    expect(parseItemInput({ ...rect, x: 0.04, x2: 10.03 }, 3750).ok).toBe(false);
    expect(parseItemInput({ ...rect, x: 0.15, x2: 10.14 }, 3750).ok).toBe(false);
    const edge = parseItemInput({ ...rect, x: 0.04, x2: 10.04 }, 3750);
    expect(edge.ok && edge.item.x2! - edge.item.x).toBeGreaterThanOrEqual(10);
  });
});

describe('RCP-0033 eigene Marker und Zonen in der Datenbank', () => {
  const scope = { relayId: 'relay-1', wipe: '1:3750:100', mapSize: 3750 };

  it('[AK Marker] anlegen, ändern, löschen; je Server und Wipe getrennt, alte Wipes bleiben gespeichert', () => {
    const db = openDb(':memory:');
    let t = T0;
    const items = createMapItems({ db, now: () => t });
    const made = items.save(scope, null, MARKER);
    expect(made).toMatchObject({ ok: true, item: { name: 'Basis', grid: gridLabel(1800, 2300, 3750), createdAt: T0 } });
    const id = made.ok ? made.item.id : 0;
    t += 1000;
    const changed = items.save(scope, id, { ...MARKER, name: 'Hauptbasis', x: 100, y: 100 });
    expect(changed).toMatchObject({
      ok: true,
      item: { id, name: 'Hauptbasis', x: 100, createdAt: T0, updatedAt: T0 + 1000 },
    });
    // die Art bleibt
    expect(items.save(scope, id, { ...MARKER, kind: 'circle', radius: 50 }).ok).toBe(false);
    expect(items.save(scope, 999, MARKER)).toEqual({ ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' });
    const zone = items.save(scope, null, { ...MARKER, kind: 'rect', name: 'Farm', x: 0, y: 0, x2: 300, y2: 200 });
    expect(zone).toMatchObject({ ok: true, item: { kind: 'rect', grid: gridLabel(150, 100, 3750) } });
    expect(items.list(scope).map((i) => i.name)).toEqual(['Hauptbasis', 'Farm']);

    // anderer Wipe und anderer Server sehen nichts davon und können es nicht ändern oder löschen
    const next = { ...scope, wipe: '2:3750:200' };
    const other = { ...scope, relayId: 'relay-2' };
    expect(items.list(next)).toEqual([]);
    expect(items.list(other)).toEqual([]);
    expect(items.save(next, id, MARKER).ok).toBe(false);
    expect(items.remove(other, id).ok).toBe(false);
    expect(items.save(next, null, { ...MARKER, name: 'Neu' }).ok).toBe(true);
    expect(items.list(scope)).toHaveLength(2);
    expect(db.select().from(mapItems).all()).toHaveLength(3);

    expect(items.remove(scope, id)).toEqual({ ok: true });
    expect(items.remove(scope, id).ok).toBe(false);
    expect(items.list(scope).map((i) => i.name)).toEqual(['Farm']);
  });

  it('[Nacharbeit M1] ändern nur auf dem Stand, den die Oberfläche bearbeitet hat; sonst „inzwischen geändert“', () => {
    const db = openDb(':memory:');
    const items = createMapItems({ db, now: () => T0 });
    const made = items.save(scope, null, MARKER);
    const item = made.ok ? made.item : undefined;
    // ein anderes Fenster verschiebt den Eintrag
    const moved = items.save(scope, item!.id, { ...MARKER, x: 500 }, item!.updatedAt);
    expect(moved).toMatchObject({ ok: true, item: { x: 500 } });
    // jede Änderung hat einen neuen Stand, auch in derselben Millisekunde
    expect(moved.ok && moved.item.updatedAt).toBeGreaterThan(item!.updatedAt);
    // das Formular mit dem alten Stand speichert: abgelehnt, die neue Lage bleibt
    const late = items.save(scope, item!.id, { ...MARKER, name: 'umbenannt' }, item!.updatedAt);
    expect(late).toMatchObject({ ok: false, stale: true, text: expect.stringContaining('inzwischen geändert') });
    expect(items.list(scope)).toMatchObject([{ name: 'Basis', x: 500 }]);
    // mit dem neuen Stand geht es; ohne Angabe eines Stands (ältere Aufrufer) auch
    const fresh = items.list(scope)[0]!;
    expect(items.save(scope, fresh.id, { ...MARKER, name: 'umbenannt', x: 500 }, fresh.updatedAt).ok).toBe(true);
    expect(items.save(scope, fresh.id, { ...MARKER, name: 'noch einmal' }).ok).toBe(true);
    expect(items.save(scope, fresh.id, { ...MARKER, name: 'und wieder' }, null).ok).toBe(true);
  });

  it('[AK Obergrenze] höchstens 200 Einträge je Server und Wipe; ungültige Eingaben legen nichts an', () => {
    const db = openDb(':memory:');
    const items = createMapItems({ db, now: () => T0 });
    for (let i = 0; i < ITEMS_MAX; i++) expect(items.save(scope, null, { ...MARKER, name: `M${i}` }).ok).toBe(true);
    expect(items.save(scope, null, MARKER)).toMatchObject({ ok: false, text: expect.stringContaining('200') });
    // ändern geht weiter, ein anderer Wipe hat seine eigene Grenze
    expect(items.save(scope, items.list(scope)[0]!.id, { ...MARKER, name: 'geändert' }).ok).toBe(true);
    expect(items.save({ ...scope, wipe: 'x' }, null, MARKER).ok).toBe(true);
    expect(items.save({ ...scope, wipe: 'y' }, null, { ...MARKER, x: 9999 }).ok).toBe(false);
    expect(items.list({ ...scope, wipe: 'y' })).toEqual([]);
  });

  it('[AK Marker] Zeilen mit unbekannter Farbe oder Art (fremde Hand an der Datenbank) stören die Liste nicht', () => {
    const db = openDb(':memory:');
    const items = createMapItems({ db, now: () => T0 });
    const row = { relayId: scope.relayId, wipe: scope.wipe, name: 'x', x: 1, y: 1, createdAt: 1, updatedAt: 1 };
    db.insert(mapItems)
      .values([
        { ...row, kind: 'marker', color: 'pink', icon: 'ufo' },
        { ...row, kind: 'blob', color: 'red', icon: 'pin' },
        { ...row, kind: 'circle', color: 'red', icon: 'pin' },
      ])
      .run();
    expect(items.list(scope)).toMatchObject([{ kind: 'marker', color: 'red', icon: 'pin' }]);
  });
});

/** Was `createMap` von der Verbindung braucht, mit zählbaren Anfragen */
function fakeLink() {
  const state = {
    active: { relayId: 'relay-1', name: 'Server Eins' } as { relayId: string; name: string } | undefined,
    connected: true,
    connectionId: 1,
    requests: [] as string[],
    map: (): Record<string, unknown> => ({
      width: 400,
      height: 400,
      oceanMargin: 50,
      jpgImage: new Uint8Array(probeMapImage(8, 1)),
      monuments: [
        { token: 'launchsite', x: 2900, y: 2800 },
        { token: 'mystery_place_display_name\n', x: 10, y: 20 },
      ],
    }),
    mapError: undefined as string | undefined,
    /** Hält die Antwort auf `getMap` bzw. `getMapMarkers` an, bis es aufgelöst wird */
    mapGate: undefined as Promise<void> | undefined,
    markersGate: undefined as Promise<void> | undefined,
    /** `false`: der WebSocket steht, der Spielserver hat aber noch nicht geantwortet (siehe `link.ts`) */
    confirmed: true,
    markers: [
      { id: 1, type: 'Player', x: 1, y: 1 },
      { id: 2, type: 'VendingMachine', x: 100, y: 200, name: 'Shop\n<b>x</b>' },
      { id: 3, type: 9, x: 5, y: 5 },
      { id: 4, type: 'GenericRadius', x: 50, y: 60, radius: 120 },
      { id: 5, type: 'SomethingNew', x: 5, y: 5 },
    ] as Record<string, unknown>[],
  };
  const servers = {
    active: () => state.active,
    connected: () => state.connected,
    connectionId: () => (state.connected ? state.connectionId : undefined),
    reason: () => 'Server nicht erreichbar',
    async request(body: Record<string, unknown>) {
      const kind = Object.keys(body)[0]!;
      state.requests.push(kind);
      if (!state.connected) throw new Error('nicht verbunden');
      if (kind === 'getMap') {
        if (state.mapError) throw new Error(state.mapError);
        const answer = { map: state.map() };
        await state.mapGate;
        return answer;
      }
      if (kind === 'getInfo') return { info: { mapSize: 3750, seed: 42, wipeTime: 1000, players: 1, maxPlayers: 2 } };
      if (kind === 'getMapMarkers') {
        await state.markersGate;
        return { mapMarkers: { markers: state.markers } };
      }
      return {};
    },
  } as unknown as ServerLink;
  return { state, servers, count: (kind: string) => state.requests.filter((r) => r === kind).length };
}

function setupMap(opts: { cacheDir?: string; db?: ReturnType<typeof openDb> } = {}) {
  const time = { t: T0 };
  const now = () => time.t;
  const db = opts.db ?? openDb(':memory:');
  const link = fakeLink();
  const info = { players: 1, maxPlayers: 10, queued: 0, mapSize: 3750, seed: 42, wipeAt: T0 - 5 * DAY };
  const ov = {
    info: info as Overview['info'],
    /** Stammt die Serverinfo aus der bestehenden Verbindung? */
    current: true,
    team: parseTeam(
      {
        leaderSteamId: '2',
        members: [
          { steamId: '1', name: 'Alice', x: 1800, y: 2300, isOnline: true, isAlive: true },
          { steamId: '2', name: 'Bob', x: 2100, y: 2200, isOnline: true, isAlive: false },
          { steamId: '3', name: 'Carl', x: 0, y: 0, isOnline: false, isAlive: true },
        ],
      },
      3750,
    ),
  };
  let changes = 0;
  const map = createMap({
    db,
    servers: link.servers,
    now,
    log: () => {},
    overview: async () => ({
      server: link.state.active?.name ?? null,
      connection: {
        connected: link.state.connected && link.state.confirmed,
        text: !link.state.connected ? 'Server nicht erreichbar' : link.state.confirmed ? 'verbunden' : 'verbindet',
      },
      at: null,
      info: ov.info,
      time: null,
      team: ov.team,
      devices: [],
    }),
    infoCurrent: () => ov.current,
    self: () => '1',
    store: createStore(db),
    cache: opts.cacheDir ? fileMapCache(opts.cacheDir, () => {}) : undefined,
    onChange: () => void changes++,
  });
  /** Liest, bis die Karte da ist */
  const loaded = async (): Promise<MapState> => {
    await until(async () => (await map.read()).status !== 'loading', 'Karte geladen');
    // die Marker kommen, ohne dass `read` auf sie wartet: einen Augenblick später stehen sie im Stand
    await sleep(2);
    return map.read();
  };
  return { map, link, time, db, ov, info, loaded, changes: () => changes };
}

describe('RCP-0033 Kartenbild und Stand', () => {
  it('[AK Kartenbild] `getMap` einmal je Server und Wipe; Stand ohne Bild, Bild getrennt abrufbar', async () => {
    const s = setupMap();
    const first = await s.map.read();
    expect(first).toMatchObject({ status: 'loading', map: null, server: 'Server Eins', relayId: 'relay-1' });
    const state = await s.loaded();
    expect(s.changes()).toBeGreaterThan(0);
    expect(state.status).toBe('ok');
    expect(state.map).toMatchObject({
      wipe: wipeKey(s.info),
      width: 400,
      height: 400,
      oceanMargin: 50,
      mapSize: 3750,
      loadedAt: T0,
      current: true,
    });
    // der Stand trägt keine Bilddaten
    expect(JSON.stringify(state)).not.toContain('jpgImage');
    expect(JSON.stringify(state).length).toBeLessThan(3000);
    const image = s.map.image(state.map!.id)!;
    expect(image.type).toBe('image/png');
    expect(image.bytes.length).toBeGreaterThan(50);
    expect(s.map.image('anderes-bild')).toBeNull();
    // weitere Abrufe fragen `getMap` nicht noch einmal
    for (let i = 0; i < 5; i++) {
      s.time.t += 10 * 60_000;
      await s.map.read();
    }
    expect(s.link.count('getMap')).toBe(1);
  });

  it('[AK Monumente] lesbare Namen aus der Tabelle, unbekannte Tokens bereinigt', async () => {
    const s = setupMap();
    expect((await s.loaded()).map!.monuments).toEqual([
      { name: 'Launch Site', minor: false, x: 2900, y: 2800 },
      { name: 'Mystery Place', minor: false, x: 10, y: 20 },
    ]);
    expect(monumentName('train_tunnel_display_name')).toEqual({ name: 'Tunnel', minor: true });
    expect(monumentName('AbandonedMilitaryBase').name).toBe('Abandoned Military Base');
    expect(monumentName('<b>x</b>_monument_name').name).toBe('B X B');
    expect(monumentName('').name).toBe('Monument');
  });

  it('[AK Team] Team mit Position aus dem Stand der Übersicht, ohne eigene Abfrage; eigener Spieler benannt', async () => {
    const s = setupMap();
    const state = await s.loaded();
    expect(state.self).toBe('1');
    expect(state.team).toEqual([
      {
        steamId: '1',
        name: 'Alice',
        online: true,
        alive: true,
        leader: false,
        x: 1800,
        y: 2300,
        grid: gridLabel(1800, 2300, 3750),
      },
      {
        steamId: '2',
        name: 'Bob',
        online: true,
        alive: false,
        leader: true,
        x: 2100,
        y: 2200,
        grid: gridLabel(2100, 2200, 3750),
      },
    ]);
    expect(s.link.count('getTeamInfo')).toBe(0);
    expect(s.link.count('getInfo')).toBe(0);
  });

  it('[AK Marker von Rust+] höchstens alle 15 s und nur bei Abruf; unbekannte Arten und Player fallen weg', async () => {
    const s = setupMap();
    expect(s.link.count('getMapMarkers')).toBe(0);
    const state = await s.loaded();
    expect(state.markers).toEqual([
      { id: 2, type: 'VendingMachine', label: 'Automat', name: 'Shop <b>x</b>', x: 100, y: 200, radius: null },
      { id: 4, type: 'GenericRadius', label: 'Zone', name: null, x: 50, y: 60, radius: 120 },
    ]);
    const asked = s.link.count('getMapMarkers');
    expect(asked).toBe(1);
    s.time.t += MARKERS_MS - 1;
    await s.map.read();
    await s.map.read();
    expect(s.link.count('getMapMarkers')).toBe(1);
    s.time.t += 1;
    await Promise.all([s.map.read(), s.map.read()]);
    expect(s.link.count('getMapMarkers')).toBe(2);
    // der Takt hängt am Server, nicht an der Verbindung: ein Neuverbinden fragt nicht öfter
    s.link.state.connectionId = 2;
    await s.map.read();
    expect(s.link.count('getMapMarkers')).toBe(2);
    // ohne Abruf der Karte (keine Karte offen) fragt niemand
    s.time.t += 10 * MARKERS_MS;
    expect(s.link.count('getMapMarkers')).toBe(2);
    expect(parseMarkers(undefined)).toEqual([]);
    expect(parseMarkers({ markers: 'x' })).toEqual([]);
    expect(parseMarkers({ markers: Array.from({ length: 500 }, (_, id) => ({ id, type: 'Crate' })) })).toHaveLength(
      300,
    );
  });

  it('[AK Zwischenspeicher] das Bild liegt im Datenordner; ein Neustart fragt `getMap` nicht erneut', async () => {
    const cacheDir = tmp();
    const a = setupMap({ cacheDir });
    const first = await a.loaded();
    expect(
      readdirSync(cacheDir)
        .sort()
        .map((f) => f.replace(/^[0-9a-f]+/, '')),
    ).toEqual(['.img', '.json']);
    // der Dateiname verrät die Relay-ID nicht
    expect(readdirSync(cacheDir).join()).not.toContain('relay-1');

    const b = setupMap({ cacheDir });
    const again = await b.loaded();
    expect(b.link.count('getMap')).toBe(0);
    expect(again.map).toMatchObject({ id: first.map!.id, wipe: first.map!.wipe, current: true });
    expect(b.map.image(again.map!.id)!.bytes).toEqual(a.map.image(first.map!.id)!.bytes);

    // ohne Verbindung: letzter Stand aus dem Zwischenspeicher, als nicht abgeglichen gekennzeichnet, ohne Team und Marker
    const c = setupMap({ cacheDir });
    c.link.state.connected = false;
    c.ov.info = null;
    const offline = await c.map.read();
    expect(offline).toMatchObject({ status: 'ok', map: { current: false }, team: [], markers: [] });
    expect(c.link.state.requests).toEqual([]);
  });

  it('[AK Wipe] anderer Seed, andere Größe oder neuer Wipe: Bild neu, Einträge des alten Wipes nicht mehr gezeigt', async () => {
    const cacheDir = tmp();
    const s = setupMap({ cacheDir });
    const old = await s.loaded();
    const ctx = { relayId: 'relay-1', wipe: old.map!.wipe };
    expect(s.map.saveItem(ctx, null, MARKER).ok).toBe(true);
    expect((await s.map.read()).items).toHaveLength(1);

    s.time.t += DAY;
    s.ov.info = { ...s.info, seed: 43, wipeAt: s.time.t };
    // sofort nach dem Erkennen: kein Bild und keine Einträge des alten Wipes
    const during = await s.map.read();
    expect(during).toMatchObject({ status: 'loading', map: null, items: [] });
    expect(s.map.image(old.map!.id)).toBeNull();
    expect(s.map.saveItem(ctx, null, MARKER)).toMatchObject({ ok: false, text: expect.stringContaining('gewechselt') });
    const fresh = await s.loaded();
    expect(s.link.count('getMap')).toBe(2);
    expect(fresh.map!.wipe).not.toBe(old.map!.wipe);
    expect(fresh.map!.id).not.toBe(old.map!.id);
    expect(fresh.items).toEqual([]);
    // gespeichert bleibt der alte Eintrag
    expect(s.db.select().from(mapItems).all()).toHaveLength(1);
    expect(wipeKey({ seed: 1, mapSize: 3000, wipeAt: 5000 })).not.toBe(
      wipeKey({ seed: 1, mapSize: 3500, wipeAt: 5000 }),
    );
    expect(wipeKey({ seed: 1, mapSize: 3000, wipeAt: 5000 })).not.toBe(
      wipeKey({ seed: 1, mapSize: 3000, wipeAt: 9000 }),
    );

    // auch der Zwischenspeicher trägt jetzt den neuen Wipe
    const restarted = setupMap({ cacheDir });
    restarted.ov.info = s.ov.info;
    expect((await restarted.loaded()).map!.wipe).toBe(fresh.map!.wipe);
    expect(restarted.link.count('getMap')).toBe(0);
  });

  it('[AK Serverwechsel] kein Bild, keine Marker und keine Einträge des alten Servers', async () => {
    const s = setupMap();
    const one = await s.loaded();
    const ctx = { relayId: 'relay-1', wipe: one.map!.wipe };
    expect(s.map.saveItem(ctx, null, MARKER).ok).toBe(true);
    s.link.state.active = { relayId: 'relay-2', name: 'Server Zwei' };
    s.link.state.connectionId = 2;
    s.link.state.markers = [];
    expect(s.map.image(one.map!.id)).toBeNull();
    expect(s.map.saveItem(ctx, null, MARKER).ok).toBe(false);
    expect(s.map.deleteItem(ctx, 1).ok).toBe(false);
    const two = await s.loaded();
    expect(two).toMatchObject({ server: 'Server Zwei', relayId: 'relay-2', items: [], markers: [] });
    expect(two.map!.id).not.toBe(one.map!.id);
    expect(s.link.count('getMap')).toBe(2);
    // ohne aktiven Server
    s.link.state.active = undefined;
    expect(await s.map.read()).toMatchObject({ status: 'none', map: null, server: null, items: [] });
  });

  it('[AK Fehler] gescheitertes oder unbrauchbares `getMap`: Meldung, neuer Versuch frühestens nach 60 s', async () => {
    const s = setupMap();
    s.link.state.mapError = 'Zeitüberschreitung';
    const failed = await s.loaded();
    expect(failed).toMatchObject({ status: 'error', map: null, text: 'Karte nicht geladen: Zeitüberschreitung' });
    s.time.t += MAP_RETRY_MS - 1;
    await s.map.read();
    expect(s.link.count('getMap')).toBe(1);
    s.time.t += 1;
    s.link.state.mapError = undefined;
    s.link.state.map = () => ({ width: 400, height: 400, oceanMargin: 50, jpgImage: new Uint8Array([1, 2, 3]) });
    expect(await s.loaded()).toMatchObject({ status: 'error', text: 'Karte nicht geladen: Kartendaten unvollständig' });
    expect(s.link.count('getMap')).toBe(2);
    // ohne Verbindung und ohne gemerktes Bild
    s.link.state.connected = false;
    expect(await s.map.read()).toMatchObject({ status: 'none', text: 'Keine Karte: Server nicht erreichbar' });
  });

  it('[AK Kartenbild] nur JPEG oder PNG mit brauchbaren Maßen gelten', () => {
    const png = new Uint8Array(probeMapImage(4, 1));
    const jpg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    expect(imageType(png)).toBe('image/png');
    expect(imageType(jpg)).toBe('image/jpeg');
    expect(imageType(new TextEncoder().encode('<svg onload=alert(1)>'))).toBeUndefined();
    const raw = { width: 100, height: 100, oceanMargin: 10, jpgImage: jpg };
    expect(parseMap(raw, 'r', 'w', 3000, 1)?.meta).toMatchObject({ type: 'image/jpeg', width: 100, mapSize: 3000 });
    expect(parseMap({ ...raw, oceanMargin: 50 }, 'r', 'w', 3000, 1)).toBeUndefined();
    expect(parseMap({ ...raw, width: 0 }, 'r', 'w', 3000, 1)).toBeUndefined();
    expect(parseMap({ ...raw, width: 50_000 }, 'r', 'w', 3000, 1)).toBeUndefined();
    expect(parseMap({ ...raw, jpgImage: 'abc' }, 'r', 'w', 3000, 1)).toBeUndefined();
    expect(parseMap(raw, 'r', 'w', 0, 1)).toBeUndefined();
    expect(parseMap(undefined, 'r', 'w', 3000, 1)).toBeUndefined();
  });

  it('[AK Neu laden] der Knopf holt das Bild neu, aber nicht öfter als alle 30 s und nur mit Verbindung', async () => {
    const s = setupMap();
    const first = await s.loaded();
    expect(await s.map.reload()).toEqual({ ok: false, text: 'Die Karte wurde gerade erst geladen.' });
    s.time.t += MAP_RELOAD_MS;
    expect(await s.map.reload()).toEqual({ ok: true });
    expect(s.link.count('getMap')).toBe(2);
    const second = await s.map.read();
    expect(second.map!.id).not.toBe(first.map!.id);
    expect(second.map!.wipe).toBe(first.map!.wipe);
    s.time.t += MAP_RELOAD_MS;
    s.link.state.connected = false;
    expect(await s.map.reload()).toMatchObject({ ok: false, text: 'Keine Verbindung: Server nicht erreichbar' });
    expect(s.link.count('getMap')).toBe(2);
  });

  it('[AK Todesorte] Tode mit Ort aus dem Ereignisprotokoll, nur dieser Server und seit dem Wipe', async () => {
    const s = setupMap();
    const row = (relayId: string, at: number, data: Record<string, unknown>) => ({
      relayId,
      at,
      kind: 'team',
      text: 't',
      data,
    });
    s.db
      .insert(eventLog)
      .values([
        row('relay-1', T0 - DAY, { type: 'death', name: 'Alice', x: 500, y: 600 }),
        // vor dem Wipe, ohne Ort, anderer Server, andere Art, außerhalb der Karte
        row('relay-1', T0 - 9 * DAY, { type: 'death', name: 'Alt', x: 1, y: 1 }),
        row('relay-1', T0 - DAY, { type: 'death', name: 'Ohne Ort', grid: null }),
        row('relay-2', T0 - DAY, { type: 'death', name: 'Fremd', x: 1, y: 1 }),
        row('relay-1', T0 - DAY, { type: 'online', name: 'Alice', x: 1, y: 1 }),
        row('relay-1', T0 - DAY, { type: 'death', name: 'Draußen', x: -50, y: 1 }),
      ])
      .run();
    expect((await s.loaded()).deaths).toEqual([
      { id: 1, name: 'Alice', at: T0 - DAY, x: 500, y: 600, grid: gridLabel(500, 600, 3750) },
    ]);
  });

  it('[AK Todesorte] ein Tod trägt den Ort ins Ereignis: die letzte Position vor dem Tod bzw. die des Toten', () => {
    const [a, b] = parseTeam(
      {
        members: [
          { steamId: '1', name: 'Alice', x: 100, y: 200, isOnline: true, isAlive: true },
          { steamId: '2', name: 'Bob', x: 300, y: 400, isOnline: true, isAlive: true },
        ],
      },
      3750,
    )!;
    expect([a!.x, a!.y]).toEqual([100, 200]);
    // tot gemeldet mit neuer Position: dort; schon wieder am Leben (deathTime gestiegen): der vorige Stand
    const dead = { ...a!, alive: false, x: 150, y: 250 };
    const respawned = { ...b!, deathAt: 5000, spawnAt: 6000, x: 3000, y: 3000 };
    const changes = diffTeam([a!, b!], [dead, respawned]).filter((c) => c.type === 'death');
    expect(changes).toMatchObject([
      { name: 'Alice', x: 150, y: 250 },
      { name: 'Bob', x: 300, y: 400 },
    ]);
    // ohne Position (0/0) bleibt der Ort weg
    const unknown = parseTeam({ members: [{ steamId: '1', name: 'Alice', isAlive: false }] }, 3750)!;
    expect(unknown[0]).toMatchObject({ x: null, y: null });
    const lost = diffTeam([{ ...a!, x: null, y: null, grid: null }], unknown).find((c) => c.type === 'death')!;
    expect(lost.name).toBe('Alice');
    expect('x' in lost).toBe(false);
  });

  it('[AK Ebenen] einzeln schaltbar und gemerkt; unbekannte Ebenen und falsche Typen fallen weg', async () => {
    const s = setupMap();
    expect(s.map.layers()).toEqual(DEFAULT_LAYERS);
    expect(s.map.setLayers({ grid: false, deaths: 'nein', hack: true })).toEqual({ ...DEFAULT_LAYERS, grid: false });
    expect(s.map.setLayers(null)).toEqual({ ...DEFAULT_LAYERS, grid: false });
    expect((await s.loaded()).layers.grid).toBe(false);
    // gemerkt in der Datenbank: ein neues Modul liest denselben Stand
    expect(setupMap({ db: s.db }).map.layers()).toEqual({ ...DEFAULT_LAYERS, grid: false });
  });

  it('[AK Marker] anlegen, ändern und löschen über die Karte melden jede Änderung', async () => {
    const s = setupMap();
    const state = await s.loaded();
    const ctx = { relayId: 'relay-1', wipe: state.map!.wipe };
    const before = s.changes();
    const made = s.map.saveItem(ctx, null, { ...MARKER, name: 'Loot <b>x</b>' });
    expect(made).toMatchObject({ ok: true, item: { name: 'Loot <b>x</b>' } });
    expect(s.changes()).toBe(before + 1);
    const id = made.ok ? made.item.id : 0;
    expect(s.map.saveItem(ctx, id, { ...MARKER, x: 99999 }).ok).toBe(false);
    expect(s.changes()).toBe(before + 1);
    expect((await s.map.read()).items).toMatchObject([{ id, name: 'Loot <b>x</b>', x: 1800 }]);
    expect(s.map.deleteItem(ctx, id)).toEqual({ ok: true });
    expect(s.changes()).toBe(before + 2);
    expect((await s.map.read()).items).toEqual([]);
  });
});

describe('RCP-0033 Nacharbeit nach Review', () => {
  const gate = () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => (open = r));
    return { wait, open };
  };

  it('[Fehlende Tests] Serverwechsel, während `getMap` läuft: das Bild des alten Servers gilt nicht für den neuen', async () => {
    const s = setupMap();
    const g = gate();
    s.link.state.mapGate = g.wait;
    expect((await s.map.read()).status).toBe('loading');
    expect(s.link.count('getMap')).toBe(1);
    s.link.state.active = { relayId: 'relay-2', name: 'Server Zwei' };
    s.link.state.connectionId = 2;
    s.link.state.mapGate = undefined;
    g.open();
    const two = await s.loaded();
    expect(two).toMatchObject({ status: 'ok', relayId: 'relay-2' });
    // ein eigenes `getMap` für den neuen Server; die späte Antwort für den alten wurde verworfen
    expect(s.link.count('getMap')).toBe(2);
    expect(s.map.saveItem({ relayId: 'relay-1', wipe: two.map!.wipe }, null, MARKER).ok).toBe(false);
  });

  it('[Fehlende Tests] zwei gleichzeitige Abrufe: genau ein `getMap` und ein `getMapMarkers`', async () => {
    const s = setupMap();
    const g = gate();
    s.link.state.mapGate = g.wait;
    await Promise.all([s.map.read(), s.map.read(), s.map.read()]);
    g.open();
    await s.loaded();
    await Promise.all([s.map.read(), s.map.read()]);
    expect(s.link.count('getMap')).toBe(1);
    expect(s.link.count('getMapMarkers')).toBe(1);
  });

  it('[N3] eine hängende Marker-Abfrage hält den Stand nicht auf; der neue Stand meldet sich danach', async () => {
    const s = setupMap();
    const g = gate();
    s.link.state.markersGate = g.wait;
    const state = await s.loaded();
    expect(state).toMatchObject({ status: 'ok', markers: [] });
    // weitere Abrufe stellen keine zweite Abfrage neben die hängende, auch nach Ablauf des Takts
    s.time.t += 2 * MARKERS_MS;
    await s.map.read();
    expect(s.link.count('getMapMarkers')).toBe(1);
    const before = s.changes();
    g.open();
    await until(() => s.changes() > before, 'Meldung nach den Markern');
    expect((await s.map.read()).markers).toHaveLength(2);
    // gleicher Stand beim nächsten Mal: keine Meldung
    s.link.state.markersGate = undefined;
    s.time.t += MARKERS_MS;
    const quiet = s.changes();
    await s.map.read();
    await sleep(5);
    expect(s.link.count('getMapMarkers')).toBe(2);
    expect(s.changes()).toBe(quiet);
  });

  it('[Fehlende Tests] keine Abfrage, solange die Verbindung nicht bestätigt ist (nur der WebSocket steht)', async () => {
    const cacheDir = tmp();
    await setupMap({ cacheDir }).loaded();
    const s = setupMap({ cacheDir });
    s.link.state.confirmed = false;
    const state = await s.map.read();
    await sleep(5);
    expect(state).toMatchObject({ status: 'ok', team: [], markers: [], connection: { connected: false } });
    expect(s.link.state.requests).toEqual([]);
    expect(await s.map.reload()).toMatchObject({ ok: false });
    expect(s.link.state.requests).toEqual([]);
  });

  it('[Fehlende Tests] Serverinfo fehlt, Bild gemerkt: gezeigt als nicht abgeglichen, ohne `getMap`', async () => {
    const cacheDir = tmp();
    await setupMap({ cacheDir }).loaded();
    const s = setupMap({ cacheDir });
    s.ov.info = null;
    const state = await s.loaded();
    expect(state).toMatchObject({ status: 'ok', map: { current: false } });
    expect(state.team).toHaveLength(2);
    expect(s.link.count('getMap')).toBe(0);
    expect(await s.map.reload()).toEqual({ ok: false, text: 'Die Serverinfo fehlt noch.' });
  });

  it('[N1] nach Wipe und Neuverbindung gilt die alte Serverinfo nicht: kein Abgleich, kein Neuladen unter alter Kennung', async () => {
    const s = setupMap();
    const old = await s.loaded();
    const ctx = { relayId: 'relay-1', wipe: old.map!.wipe };
    expect(s.map.saveItem(ctx, null, MARKER).ok).toBe(true);
    // neue Verbindung; die Übersicht trägt noch die Serverinfo der alten
    s.time.t += MAP_RELOAD_MS;
    s.link.state.connectionId = 2;
    s.ov.current = false;
    const between = await s.map.read();
    expect(between.map).toMatchObject({ id: old.map!.id, current: false });
    expect(await s.map.reload()).toEqual({ ok: false, text: 'Die Serverinfo fehlt noch.' });
    expect(s.link.count('getMap')).toBe(1);
    // die Serverinfo der neuen Verbindung meldet den Wipe: neues Bild unter neuer Kennung, alte Einträge weg
    s.ov.info = { ...s.info, seed: 99, wipeAt: s.time.t };
    s.ov.current = true;
    const fresh = await s.loaded();
    expect(s.link.count('getMap')).toBe(2);
    expect(fresh.map).toMatchObject({ current: true, wipe: wipeKey({ ...s.info, seed: 99, wipeAt: s.time.t }) });
    expect(fresh.items).toEqual([]);
  });

  it('[N1] Übersicht: eine neue Verbindung fragt die Serverinfo sofort neu, vorher gilt sie nicht als aktuell', async () => {
    const link = fakeLink();
    const overview = createOverview({ db: openDb(':memory:'), servers: link.servers, now: () => T0, log: () => {} });
    expect(overview.infoCurrent()).toBe(false);
    expect((await overview.read()).info).toMatchObject({ mapSize: 3750, seed: 42 });
    expect(overview.infoCurrent()).toBe(true);
    await overview.read();
    expect(link.count('getInfo')).toBe(1);
    // neue Verbindung (z. B. nach einem Wipe): der alte Stand bleibt sichtbar, zählt aber nicht mehr als aktuell
    link.state.connectionId = 2;
    expect(overview.infoCurrent()).toBe(false);
    await overview.read();
    expect(link.count('getInfo')).toBe(2);
    expect(overview.infoCurrent()).toBe(true);
    // danach wieder der gewohnte Takt (60 s)
    await overview.read();
    expect(link.count('getInfo')).toBe(2);
    // ohne Verbindung ist sie nie aktuell
    link.state.connected = false;
    expect(overview.infoCurrent()).toBe(false);
  });

  it('[N2] ein Zwischenspeicher, der beim Lesen wirft, gilt als leer', async () => {
    const link = fakeLink();
    const db = openDb(':memory:');
    const map = createMap({
      db,
      servers: link.servers,
      now: () => T0,
      log: () => {},
      overview: async () => ({
        server: 'Server Eins',
        connection: { connected: true, text: 'verbunden' },
        at: null,
        info: { players: 1, maxPlayers: 10, queued: 0, mapSize: 3750, seed: 42, wipeAt: 1000 },
        time: null,
        team: [],
        devices: [],
      }),
      self: () => undefined,
      store: createStore(db),
      cache: {
        load: () => {
          throw new Error('Platte kaputt');
        },
        save: () => {},
      },
      onChange: () => {},
    });
    await map.read();
    await until(async () => (await map.read()).status === 'ok', 'trotzdem geladen');
    expect(link.count('getMap')).toBe(1);
  });

  it('[N2] gemerkte Angaben werden geprüft und in Form gebracht; Unpassendes gilt als nichts gemerkt', async () => {
    const png = new Uint8Array(probeMapImage(8, 1));
    const good = parseMap({ width: 400, height: 400, oceanMargin: 50, jpgImage: png }, 'relay-1', 'w', 3750, 5)!.meta;
    expect(cleanMeta(good, 'relay-1', png)).toEqual(good);
    expect(cleanMeta({ ...good, extra: 1 }, 'relay-1', png)).toEqual(good);
    // Maße als Zeichenketten werden Zahlen; Monumente wie aus `getMap` bereinigt
    const odd = cleanMeta(
      { ...good, width: '400', monuments: [null, 5, 'x', { token: 7, x: 'a', y: 3 }, { token: 'a\nb'.repeat(40) }] },
      'relay-1',
      png,
    )!;
    expect(odd.width).toBe(400);
    expect(odd.monuments).toEqual([
      { token: '7', x: 0, y: 3 },
      { token: expect.stringMatching(/^a b/), x: 0, y: 0 },
    ]);
    expect(odd.monuments[1]!.token.length).toBeLessThanOrEqual(60);
    expect(cleanMeta({ ...good, monuments: 'keine' }, 'relay-1', png)!.monuments).toEqual([]);
    for (const bad of [
      null,
      'x',
      { ...good, relayId: 'relay-2' },
      { ...good, width: 0 },
      { ...good, width: 99_999 },
      { ...good, oceanMargin: 300 },
      { ...good, mapSize: '3750' },
      { ...good, wipe: 7 },
      { ...good, loadedAt: 'gestern' },
      { ...good, type: 'image/jpeg' },
      { ...good, bytes: good.bytes - 1 },
      { ...good, sha256: 'ab'.repeat(32) },
    ]) {
      expect(cleanMeta(bad, 'relay-1', png), JSON.stringify(bad)?.slice(0, 80)).toBeUndefined();
    }
    // die Angaben gehören zu genau diesem Bild: abgeschnitten oder ein anderes Bild passt nicht
    expect(cleanMeta(good, 'relay-1', png.subarray(0, png.length - 4))).toBeUndefined();
    expect(cleanMeta(good, 'relay-1', new Uint8Array(probeMapImage(9, 1)))).toBeUndefined();
  });

  it('[N2] kaputte Dateien im Zwischenspeicher lassen den Abruf nie scheitern: verwerfen und neu laden', async () => {
    const breakers: [string, (img: string, json: string) => void][] = [
      ['Angaben sind kein JSON', (_img, json) => writeFileSync(json, '{ kaputt')],
      ['Bild abgeschnitten', (img) => writeFileSync(img, readFileSync(img).subarray(0, 20))],
      ['Bild ist kein Bild', (img) => writeFileSync(img, 'kein Bild')],
      ['Bild fehlt', (img) => rmSync(img)],
      [
        'fremde Relay-ID',
        (_img, json) => writeFileSync(json, readFileSync(json, 'utf8').replace('relay-1', 'relay-9')),
      ],
      ['neues Bild, alte Angaben', (img) => writeFileSync(img, probeMapImage(9, 1))],
    ];
    for (const [what, damage] of breakers) {
      const cacheDir = tmp();
      await setupMap({ cacheDir }).loaded();
      const files = readdirSync(cacheDir).map((f) => path.join(cacheDir, f));
      damage(
        files.find((f) => f.endsWith('.img'))!,
        files.find((f) => f.endsWith('.json'))!,
      );
      const s = setupMap({ cacheDir });
      const state = await s.loaded();
      expect(state.status, what).toBe('ok');
      expect(s.link.count('getMap'), what).toBe(1);
      // danach ist der Zwischenspeicher wieder heil
      const again = setupMap({ cacheDir });
      await again.loaded();
      expect(again.link.count('getMap'), what).toBe(0);
    }
    // kaputte Monumente in sonst passenden Angaben: der Stand kommt trotzdem
    const cacheDir = tmp();
    await setupMap({ cacheDir }).loaded();
    const json = path.join(
      cacheDir,
      readdirSync(cacheDir).find((f) => f.endsWith('.json'))!,
    );
    const meta = JSON.parse(readFileSync(json, 'utf8')) as Record<string, unknown>;
    writeFileSync(json, JSON.stringify({ ...meta, monuments: [null, 3, { token: null }] }));
    const s = setupMap({ cacheDir });
    const state = await s.loaded();
    expect(state.map!.monuments).toEqual([{ name: 'Monument', minor: false, x: 0, y: 0 }]);
    expect(s.link.count('getMap')).toBe(0);
  });

  it('[N8] Tokens wie `constructor` treffen keine geerbten Eigenschaften', () => {
    expect(monumentName('constructor')).toEqual({ name: 'Constructor', minor: false });
    expect(monumentName('__proto__')).toEqual({ name: 'Proto', minor: false });
    expect(monumentName('toString').name).toBe('ToString');
    expect(monumentName('hasOwnProperty').minor).toBe(false);
  });

  it('[Fehlende Tests] nur die eigenen, bestehenden Fenster sind vertraut, auch nach Schließen und Neuöffnen', () => {
    const win = () => {
      const sent: unknown[][] = [];
      const w = {
        gone: false,
        isDestroyed: () => w.gone,
        webContents: { send: (...a: unknown[]) => void sent.push(a) },
      };
      return Object.assign(w, { sent });
    };
    const main = win();
    const mini = win();
    const login = win();
    expect(isOwnSender(main.webContents, [main, mini])).toBe(true);
    expect(isOwnSender(mini.webContents, [main, mini])).toBe(true);
    expect(isOwnSender(login.webContents, [main, mini])).toBe(false);
    expect(isOwnSender(undefined, [main, undefined])).toBe(false);
    expect(isOwnSender(null, [undefined, undefined])).toBe(false);
    expect(isOwnSender({}, [main, mini])).toBe(false);
    // Minimap geschlossen: ihr alter Absender zählt nicht mehr, weder zerstört noch ausgetragen
    mini.gone = true;
    expect(isOwnSender(mini.webContents, [main, mini])).toBe(false);
    expect(isOwnSender(mini.webContents, [main, undefined])).toBe(false);
    // neu geöffnet: das neue Fenster zählt, das alte weiterhin nicht
    const mini2 = win();
    expect(isOwnSender(mini2.webContents, [main, mini2])).toBe(true);
    expect(isOwnSender(mini.webContents, [main, mini2])).toBe(false);

    sendToWindows([main, mini, mini2, undefined], 'rc:changed', 1);
    expect(main.sent).toEqual([['rc:changed', 1]]);
    expect(mini2.sent).toEqual([['rc:changed', 1]]);
    expect(mini.sent).toEqual([]);
    expect(login.sent).toEqual([]);
  });
});

describe('RCP-0033 Brücke', () => {
  function setup() {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const record =
      (name: string) =>
      (...args: unknown[]) => (calls.push([name, ...args]), { ok: true as const });
    const deps = {
      activity: {},
      map: {
        read: record('read'),
        image: record('image'),
        reload: record('reload'),
        saveItem: record('save'),
        deleteItem: record('delete'),
        setLayers: record('layers'),
      },
      trusted: (e: unknown) => e === 'eigenes Fenster',
    };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, deps as never);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!('eigenes Fenster', ...args);
    return { handlers, calls, call };
  }

  it('[AK Eingabeprüfung] Karte, Kennung und Eintrag müssen die richtige Form haben', () => {
    const { calls, call } = setup();
    const bad = { ok: false, text: 'Ungültige Eingabe.' };
    const ctx = { relayId: 'relay-1', wipe: '1:2:3', extra: 'weg' };
    expect(call(CHANNELS.saveMapItem, ctx, null, MARKER)).toEqual({ ok: true });
    expect(call(CHANNELS.saveMapItem, ctx, 7, MARKER)).toEqual({ ok: true });
    // nur die bekannten Felder der Karte gehen weiter
    expect(calls).toEqual([
      ['save', { relayId: 'relay-1', wipe: '1:2:3' }, null, MARKER, null],
      ['save', { relayId: 'relay-1', wipe: '1:2:3' }, 7, MARKER, null],
    ]);
    // der Stand, den die Oberfläche bearbeitet hat, geht als Zahl mit; alles andere wird abgelehnt
    expect(call(CHANNELS.saveMapItem, ctx, 7, MARKER, 1234)).toEqual({ ok: true });
    expect(calls.at(-1)).toEqual(['save', { relayId: 'relay-1', wipe: '1:2:3' }, 7, MARKER, 1234]);
    expect(call(CHANNELS.saveMapItem, ctx, 7, MARKER, '1234')).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, ctx, 7, MARKER, Number.NaN)).toEqual(bad);
    calls.length = 0;
    expect(call(CHANNELS.saveMapItem, ctx, 0, MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, ctx, 1.5, MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, ctx, '1', MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, ctx, undefined, MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, ctx, null, 'marker')).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, ctx, null, null)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, { relayId: '', wipe: 'w' }, null, MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, { relayId: 'r', wipe: 'w'.repeat(101) }, null, MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, { relayId: 'r' }, null, MARKER)).toEqual(bad);
    expect(call(CHANNELS.saveMapItem, null, null, MARKER)).toEqual(bad);
    expect(call(CHANNELS.deleteMapItem, ctx, -1)).toEqual(bad);
    expect(call(CHANNELS.deleteMapItem, 'relay-1', 1)).toEqual(bad);
    expect(call(CHANNELS.mapImage, 42)).toBeNull();
    expect(call(CHANNELS.mapImage, 'x'.repeat(101))).toBeNull();
    expect(calls).toEqual([]);
    expect(call(CHANNELS.deleteMapItem, ctx, 3)).toEqual({ ok: true });
    call(CHANNELS.mapImage, 'abc.1');
    call(CHANNELS.map);
    call(CHANNELS.reloadMap);
    call(CHANNELS.setMapLayers, { grid: false });
    expect(calls).toEqual([
      ['delete', { relayId: 'relay-1', wipe: '1:2:3' }, 3],
      ['image', 'abc.1'],
      ['read'],
      ['reload'],
      ['layers', { grid: false }],
    ]);
  });

  it('[AK Brücke] fremde Aufrufer bekommen nichts', () => {
    const { handlers, calls } = setup();
    for (const channel of [CHANNELS.map, CHANNELS.mapImage, CHANNELS.saveMapItem, CHANNELS.deleteMapItem]) {
      expect(() => handlers.get(channel)!('fremd', {}, null, MARKER)).toThrow('Aufruf nicht erlaubt');
    }
    expect(calls).toEqual([]);
  });
});

describe('RCP-0033 Probe-Daten', () => {
  it('[AK Probemodus] gerechnetes Kartenbild, Monumente, Team mit Position, Marker; ein Tod erscheint als Todesort', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    try {
      const db = openDb(':memory:');
      const core = createDesktopCore({ db, ...fake, log: () => {}, onChange: () => {} });
      expect(await core.link(async () => `${fake.returnUrl}#code=probe-code-0123456789-abcdef`)).toMatchObject({
        ok: true,
      });
      await until(() => core.state().connection.connected, 'Probe verbunden');
      let state = await core.map.read();
      await until(async () => (state = await core.map.read()).status === 'ok', 'Probe-Karte geladen');
      expect(state.map).toMatchObject({ ...FAKE_MAP, current: true });
      expect(state.map!.monuments).toHaveLength(FAKE_MONUMENTS.length);
      expect(state.map!.monuments.map((m) => m.name)).toContain('Probe Ruins');
      const image = core.map.image(state.map!.id)!;
      expect(image.type).toBe('image/png');
      // klein genug, um es jedes Mal zu rechnen; im Repo liegt kein Bild
      expect(image.bytes.length).toBeLessThan(60_000);
      expect(state.self).toBe(FAKE_STEAM_ID);
      // Kalle ist offline und ohne Position
      expect(state.team.map((m) => m.name)).toEqual(['Probe-Spieler', 'Dresh <b>Fumble</b>']);
      await until(async () => (await core.map.read()).markers.length === 1, 'Probe-Marker');
      expect((await core.map.read()).markers.map((m) => m.label)).toEqual(['Automat']);
      expect(state.deaths).toEqual([]);

      await core.overview();
      expect(fake.probe.death()).toBe(true);
      await until(async () => (await core.map.read()).deaths.length === 1, 'Todesort');
      expect((await core.map.read()).deaths[0]).toMatchObject({ name: 'Probe-Spieler', x: 1800, y: 2300 });
      await core.stop();
    } finally {
      fake.stop();
    }
  });

  it('[AK Probemodus] das Probe-Bild ist ein gültiges PNG der verlangten Größe', () => {
    const png = probeMapImage(64, 8);
    expect(imageType(new Uint8Array(png))).toBe('image/png');
    expect(png.readUInt32BE(16)).toBe(64);
    expect(png.readUInt32BE(20)).toBe(64);
    expect(png.subarray(12, 16).toString('latin1')).toBe('IHDR');
    expect(png.subarray(-8, -4).toString('latin1')).toBe('IEND');
  });
});
