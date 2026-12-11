// RCP-0028: Desktop-Gerüst, Logik des Hauptprozesses (Datenordner, Serverliste aus der Datenbank des Kerns, Brücke)
// und die Absicherung des Fensters (statisch aus den Quellen).
import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { dataDir, dataPaths } from '../apps/desktop/src/main/paths.js';
import { listServers } from '../apps/desktop/src/main/servers.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { devices, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';

const root = path.resolve(import.meta.dirname, '..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const dirs: string[] = [];
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

describe('RCP-0028 Datenordner', () => {
  const base = { exePath: '/opt/app/rust-companion.exe', appPath: '/src/apps/desktop', env: {} };

  it('[AK portabel] gepackt: Ordner `data` neben der Exe', () => {
    expect(dataDir({ ...base, packaged: true })).toBe(path.join('/opt/app', 'data'));
  });

  it('[AK portabel] Entwicklungsmodus: `.data` im Paketordner', () => {
    expect(dataDir({ ...base, packaged: false })).toBe(path.join('/src/apps/desktop', '.data'));
  });

  it('[AK portabel] RC_DESKTOP_DATA hat Vorrang, leer zählt nicht', () => {
    expect(dataDir({ ...base, packaged: true, env: { RC_DESKTOP_DATA: '/tmp/x' } })).toBe(path.resolve('/tmp/x'));
    expect(dataDir({ ...base, packaged: true, env: { RC_DESKTOP_DATA: '  ' } })).toBe(path.join('/opt/app', 'data'));
  });

  it('[AK portabel] Datenbank und Electron-Profil liegen im Datenordner', () => {
    expect(dataPaths('/d')).toEqual({
      db: path.join('/d', 'rust-companion.sqlite'),
      log: path.join('/d', 'rust-companion.log'),
      profile: path.join('/d', 'electron'),
      // RCP-0033: Kartenbilder
      maps: path.join('/d', 'maps'),
      // RCP-0036: Vorschaubilder der Kameras; Aufzeichnungen nur in der Entwicklung
      cameras: path.join('/d', 'cameras'),
      cameraRecordings: path.join('/d', 'camera-recordings'),
    });
  });

  it('[AK portabel] .data ist von Git ausgenommen', () => {
    expect(read('apps/desktop/.gitignore').split('\n')).toContain('.data/');
  });
});

describe('RCP-0028 Serverliste', () => {
  it('[AK Server] leere Datenbank: keine Server', () => {
    expect(listServers(openDb(':memory:'))).toEqual([]);
  });

  it('[AK Server] Reihenfolge der Kopplung, Geräte und Accounts gezählt, aktiver Server markiert, keine Tokens', () => {
    const db = openDb(':memory:');
    db.insert(servers)
      .values([
        { relayId: 'r-1', name: 'Monthly EU' },
        { relayId: 'r-2', name: 'Weekly EU' },
      ])
      .run();
    db.insert(devices)
      .values([
        { relayId: 'r-1', entityId: '1', type: 'switch', name: 'Licht' },
        { relayId: 'r-1', entityId: '2', type: 'alarm', name: 'Alarm' },
        { relayId: 'r-2', entityId: '1', type: 'switch', name: 'Tor' },
      ] as (typeof devices.$inferInsert)[])
      .run();
    db.insert(serverPlayers)
      .values({ fingerprint: 'ab:cd', relayId: 'r-2', playerId: '7656', playerToken: 'geheim-123' })
      .run();
    db.insert(rustState).values({ key: 'activeServer', value: 'r-2' }).run();

    const list = listServers(db);
    expect(list).toEqual([
      { id: 1, relayId: 'r-1', name: 'Monthly EU', devices: 2, accounts: 0, active: false },
      { id: 2, relayId: 'r-2', name: 'Weekly EU', devices: 1, accounts: 1, active: true },
    ]);
    expect(JSON.stringify(list)).not.toContain('geheim-123');
  });
});

describe('RCP-0028 Datenbank des Kerns mit eigenem Migrationsordner', () => {
  it('[AK Kern] openDb wendet die Migrationen aus dem übergebenen Ordner an', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-desk-'));
    dirs.push(dir);
    cpSync(path.join(root, 'packages/core/drizzle'), path.join(dir, 'drizzle'), { recursive: true });
    const db = openDb(path.join(dir, 'a.sqlite'), { migrationsFolder: path.join(dir, 'drizzle') });
    expect(listServers(db)).toEqual([]);
    db.$client.close();
  });

  it('[AK Kern] ein Ordner ohne Migrationen ist ein Fehler, kein stilles Weiterlaufen', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-desk-'));
    dirs.push(dir);
    expect(() => openDb(':memory:', { migrationsFolder: path.join(dir, 'fehlt') })).toThrow();
  });
});

describe('RCP-0028 Brücke', () => {
  const state = {
    account: null,
    servers: [],
    connection: { connected: false, text: 'kein Server gekoppelt' },
    linking: false,
  };
  const overview = {
    server: null,
    connection: state.connection,
    at: null,
    info: null,
    time: null,
    team: null,
    devices: [],
  };
  function setup(trusted: boolean) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const used: number[] = [];
    registerBridge(
      { handle: (channel, listener) => void handlers.set(channel, listener) },
      {
        info: () => ({ version: '1.2.3', dataDir: '/d', platform: 'win32', fake: false }),
        state: () => state,
        link: async () => ({ ok: false, reason: 'cancelled', text: 'Kopplung abgebrochen.' }),
        unlink: async () => true,
        useServer: (id) => (used.push(id), true),
        overview: async () => overview,
        devices: () => ({ server: null, relayId: null, connection: state.connection, devices: [] }),
        switchDevice: async () => ({ ok: true }),
        renameDevice: () => ({ ok: true }),
        removeDevice: () => ({ ok: true }),
        // RCP-0032: die Aufrufe selbst prüft rcp-0032
        activity: {} as never,
        // RCP-0033: die Aufrufe selbst prüft rcp-0033
        map: {} as never,
        // RCP-0034: die Aufrufe selbst prüft rcp-0034
        minimap: {} as never,
        // RCP-0035: die Aufrufe selbst prüft rcp-0035
        stats: {} as never,
        // RCP-0036: die Aufrufe selbst prüft rcp-0036
        cameras: {} as never,
        // RCP-0037, RCP-0038: die Aufrufe selbst prüfen rcp-0037 und rcp-0038
        autoServer: {} as never,
        update: {} as never,
        // RCP-0042: die Aufrufe selbst prüft rcp-0042
        automation: {} as never,
        openRelease: () => false,
        viewer: () => 'main',
        trusted: () => trusted,
      },
    );
    return { handlers, used };
  }

  it('[AK Brücke] genau die Kanäle der Brücke (RCP-0029: Zustand, Koppeln, Entfernen, Server wählen)', () => {
    expect([...setup(true).handlers.keys()].sort()).toEqual(
      [
        CHANNELS.info,
        CHANNELS.state,
        CHANNELS.link,
        CHANNELS.unlink,
        CHANNELS.useServer,
        CHANNELS.overview,
        // RCP-0031
        CHANNELS.devices,
        CHANNELS.switchDevice,
        CHANNELS.renameDevice,
        CHANNELS.removeDevice,
        // RCP-0032 (ohne `rc:probe`: nur im Probe-Modus)
        CHANNELS.alarms,
        CHANNELS.events,
        CHANNELS.markAlarmsRead,
        CHANNELS.createTimer,
        CHANNELS.cancelTimer,
        CHANNELS.setWipe,
        CHANNELS.settings,
        CHANNELS.setSettings,
        CHANNELS.testNotification,
        // RCP-0033
        CHANNELS.map,
        CHANNELS.mapImage,
        CHANNELS.reloadMap,
        CHANNELS.saveMapItem,
        CHANNELS.deleteMapItem,
        CHANNELS.setMapLayers,
        // RCP-0034
        CHANNELS.minimap,
        CHANNELS.setMinimap,
        CHANNELS.resetMinimap,
        // RCP-0035
        CHANNELS.stats,
        CHANNELS.resetStats,
        CHANNELS.mapTracks,
        CHANNELS.setMapPaths,
        // RCP-0036
        CHANNELS.cameras,
        CHANNELS.addCamera,
        CHANNELS.renameCamera,
        CHANNELS.removeCamera,
        CHANNELS.moveCamera,
        CHANNELS.cameraThumb,
        CHANNELS.openCamera,
        CHANNELS.closeCamera,
        CHANNELS.cameraFrame,
        CHANNELS.cameraInput,
        // RCP-0037
        CHANNELS.autoServer,
        CHANNELS.setAutoServer,
        // RCP-0038
        CHANNELS.update,
        CHANNELS.setUpdateCheck,
        CHANNELS.dismissUpdate,
        CHANNELS.openRelease,
        // RCP-0042
        CHANNELS.automation,
        CHANNELS.saveScene,
        CHANNELS.deleteScene,
        CHANNELS.runScene,
        CHANNELS.saveRule,
        CHANNELS.deleteRule,
        CHANNELS.setRuleEnabled,
        CHANNELS.setOilRig,
        CHANNELS.setAutomationOptions,
        CHANNELS.resumeRules,
      ].sort(),
    );
  });

  it('[AK Brücke] beantwortet Aufrufe aus dem eigenen Fenster', async () => {
    const { handlers, used } = setup(true);
    expect(handlers.get(CHANNELS.info)!({})).toEqual({
      version: '1.2.3',
      dataDir: '/d',
      platform: 'win32',
      fake: false,
    });
    expect(handlers.get(CHANNELS.state)!({})).toBe(state);
    expect(await handlers.get(CHANNELS.unlink)!({})).toBe(true);
    expect(await handlers.get(CHANNELS.overview)!({})).toBe(overview);
    expect(handlers.get(CHANNELS.useServer)!({}, 3)).toBe(true);
    expect(used).toEqual([3]);
  });

  it('[AK Brücke] Server wählen nimmt nur ganze Zahlen', () => {
    const { handlers, used } = setup(true);
    for (const bad of ['3', 1.5, null, undefined, {}, Number.NaN])
      expect(handlers.get(CHANNELS.useServer)!({}, bad)).toBe(false);
    expect(used).toEqual([]);
  });

  it('[AK Brücke] lehnt Aufrufe von anderswo ab', () => {
    const { handlers, used } = setup(false);
    for (const channel of [
      CHANNELS.info,
      CHANNELS.state,
      CHANNELS.link,
      CHANNELS.unlink,
      CHANNELS.useServer,
      CHANNELS.overview,
      CHANNELS.devices,
      CHANNELS.switchDevice,
      CHANNELS.renameDevice,
      CHANNELS.removeDevice,
    ]) {
      expect(() => handlers.get(channel)!({}, 1)).toThrow('Aufruf nicht erlaubt');
    }
    expect(used).toEqual([]);
  });
});

describe('RCP-0028 Absicherung des Fensters', () => {
  const main = read('apps/desktop/src/main/index.ts');
  const html = read('apps/desktop/src/renderer/index.html');
  const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';

  it('[AK Sicherheit] contextIsolation und sandbox an, nodeIntegration aus', () => {
    expect(main).toContain('contextIsolation: true');
    expect(main).toContain('sandbox: true');
    expect(main).toContain('nodeIntegration: false');
  });

  it('[AK Sicherheit] neue Fenster werden abgelehnt, fremde Navigation verhindert, Berechtigungen verweigert', () => {
    expect(main).toContain("return { action: 'deny' }");
    expect(main).toContain("'will-navigate'");
    expect(main).toContain('setPermissionRequestHandler');
  });

  it('[AK Sicherheit] CSP: nur eigene Skripte, kein eval, kein Nachladen aus dem Netz', () => {
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("script-src 'self';");
    expect(csp).toContain("connect-src 'self'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).not.toContain('unsafe-eval');
    expect(csp).not.toMatch(/https?:/);
  });

  it('[AK Sicherheit] der Preload gibt nur die Aufrufe der Brücke frei', () => {
    const preload = read('apps/desktop/src/preload/index.ts');
    expect(preload).toContain("contextBridge.exposeInMainWorld('rc', api)");
    expect(preload.match(/exposeInMainWorld/g)).toHaveLength(1);
    expect(preload).not.toMatch(/require\(|node:/);
  });

  it('[AK eine Instanz] die App fordert die Einzelinstanz-Sperre an und holt das Fenster nach vorn', () => {
    expect(main).toContain('requestSingleInstanceLock()');
    expect(main).toContain("'second-instance'");
  });
});
