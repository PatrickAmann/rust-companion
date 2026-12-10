// RCP-0028: Rauchtest der gebauten Desktop-App (apps/desktop/out) in einem versteckten Display.
// Läuft nur unter Linux mit installiertem Electron und einem Xvfb; sonst übersprungen (kein Fenster auf dem Bildschirm).
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openDb } from '../packages/core/src/db/index.js';
import { devices, rustState, servers } from '../packages/core/src/db/schema.js';
import {
  desktopDir,
  electronBinary,
  hasHiddenDisplay,
  launchDesktop,
  startHiddenDisplay,
  type Launched,
} from './helpers/desktop.js';

// RC_TEST_DESKTOP_APP=<Exe der gepackten App>: testet diese statt `apps/desktop/out` (auch unter Windows, dort ohne Xvfb).
const packagedApp = process.env.RC_TEST_DESKTOP_APP ? path.resolve(process.env.RC_TEST_DESKTOP_APP) : undefined;
const needsDisplay = process.platform === 'linux';
const built = existsSync(path.join(desktopDir, 'out/main/index.js'));
const enabled = packagedApp
  ? existsSync(packagedApp) && (!needsDisplay || hasHiddenDisplay())
  : needsDisplay && built && !!electronBinary() && hasHiddenDisplay();

describe.skipIf(!enabled)('RCP-0028 Rauchtest Desktop-App', () => {
  const dirs: string[] = [];
  const apps: Launched[] = [];
  let display: { display: string; stop: () => void } | undefined;

  beforeAll(async () => {
    if (needsDisplay) display = await startHiddenDisplay();
  });
  afterAll(async () => {
    for (const a of apps) await a.stop();
    display?.stop();
    for (const d of dirs) rmSync(d, { recursive: true, force: true });
  });

  const start = (dataDir?: string) => launchDesktop({ display: display?.display, dataDir, packagedApp });
  async function launch(dataDir?: string) {
    const app = await start(dataDir);
    apps.push(app);
    await app.cdp.waitFor('!!document.querySelector("[data-testid=view-servers]")', 'Ansicht Server');
    return app;
  }
  const tmp = () => {
    const d = mkdtempSync(path.join(tmpdir(), 'rc-desk-smoke-'));
    dirs.push(d);
    return d;
  };

  it('[AK Start] leerer Datenordner: Rahmen, Ansicht „Server“ mit leerem Zustand, Datenbank angelegt', async () => {
    const dataDir = tmp();
    const { cdp } = await launch(dataDir);
    expect(await cdp.eval('document.title')).toBe('rust-companion');
    expect(await cdp.eval('document.querySelectorAll("nav button").length')).toBe(9);
    expect(await cdp.eval('document.querySelector("nav button.on").dataset.view')).toBe('servers');
    expect(await cdp.eval('document.querySelectorAll("[data-testid=server]").length')).toBe(0);
    expect(await cdp.eval('document.querySelector("[data-testid=pair-hint]").innerText')).toContain('Server koppeln');
    expect(await cdp.eval('document.querySelector("[data-testid=server-chip]").innerText')).toContain(
      'Kein Server gekoppelt',
    );
    await cdp.waitFor('!!document.querySelector("[data-testid=version]")', 'Version');
    expect(await cdp.eval('document.querySelector("[data-testid=version]").innerText')).toMatch(
      /^Version \d+\.\d+\.\d+$/,
    );
    // portabel: Datenbank und Electron-Profil liegen im Datenordner
    expect(existsSync(path.join(dataDir, 'rust-companion.sqlite'))).toBe(true);
    expect(existsSync(path.join(dataDir, 'electron'))).toBe(true);
    // Sandbox der Oberfläche: kein Node, nur die Brücke
    expect(
      await cdp.eval('typeof require + "," + typeof process + "," + Object.keys(window.rc).sort().join("|")'),
    ).toBe('undefined,undefined,info|onTheme|servers');
  }, 60_000);

  it('[AK Server] gekoppelte Server aus der Datenbank des Kerns; andere Bereiche zeigen den Platzhalter', async () => {
    const dataDir = tmp();
    const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
    db.insert(servers)
      .values([
        { relayId: 'r-1', name: 'Monthly EU' },
        { relayId: 'r-2', name: 'Weekly <b>EU</b>' },
      ])
      .run();
    db.insert(devices)
      .values({ relayId: 'r-2', entityId: '1', type: 'switch', name: 'Tor' } as typeof devices.$inferInsert)
      .run();
    db.insert(rustState).values({ key: 'activeServer', value: 'r-2' }).run();
    db.$client.close();

    const { cdp } = await launch(dataDir);
    await cdp.waitFor('document.querySelectorAll("[data-testid=server]").length === 2', 'zwei Server');
    expect(
      await cdp.eval('[...document.querySelectorAll("[data-testid=server] .name")].map(e => e.innerText)'),
    ).toEqual(['Monthly EU', 'Weekly <b>EU</b>']);
    expect(await cdp.eval('document.querySelector("[data-testid=server].active .name").innerText')).toBe(
      'Weekly <b>EU</b>',
    );
    expect(await cdp.eval('document.querySelector("[data-testid=server-chip]").innerText')).toContain('Weekly');

    await cdp.eval('document.querySelector("nav button[data-view=map]").click()');
    await cdp.waitFor('!!document.querySelector("[data-testid=view-placeholder]")', 'Platzhalter');
    expect(await cdp.eval('document.querySelector("[data-testid=view-placeholder]").innerText')).toContain(
      'Kommt noch',
    );
    expect(await cdp.eval('document.querySelector("h1").innerText')).toBe('Karte');
  }, 60_000);

  it('[AK eine Instanz] ein zweiter Start mit demselben Datenordner beendet sich sofort', async () => {
    const dataDir = tmp();
    await launch(dataDir);
    await expect(start(dataDir)).rejects.toThrow(/App beendet/);
  }, 60_000);

  it.skipIf(!packagedApp)(
    '[AK portabel] gepackt und ohne RC_DESKTOP_DATA: Daten im Ordner `data` neben der Exe',
    async () => {
      const dataDir = path.join(path.dirname(packagedApp!), 'data');
      rmSync(dataDir, { recursive: true, force: true });
      dirs.push(dataDir);
      const { cdp } = await launch();
      expect(await cdp.eval('window.rc.info().then((i) => i.dataDir)')).toBe(dataDir);
      expect(existsSync(path.join(dataDir, 'rust-companion.sqlite'))).toBe(true);
      expect(existsSync(path.join(dataDir, 'electron'))).toBe(true);
    },
    60_000,
  );
});
