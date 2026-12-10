// RCP-0028: Rauchtest der gebauten Desktop-App (apps/desktop/out) in einem versteckten Display.
// Läuft nur unter Linux mit installiertem Electron und einem Xvfb; sonst übersprungen (kein Fenster auf dem Bildschirm).
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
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

  const start = (dataDir?: string, env?: Record<string, string>) =>
    launchDesktop({ display: display?.display, dataDir, packagedApp, env });
  async function launch(dataDir?: string, env?: Record<string, string>) {
    const app = await start(dataDir, env);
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
    expect(await cdp.eval('document.querySelector("[data-testid=pair-hint]").innerText')).toContain(
      'Rust+-Account koppeln',
    );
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
    expect(existsSync(path.join(dataDir, 'rust-companion.log'))).toBe(true);
    // Sandbox der Oberfläche: kein Node, nur die Brücke
    expect(
      await cdp.eval('typeof require + "," + typeof process + "," + Object.keys(window.rc).sort().join("|")'),
    ).toBe('undefined,undefined,info|link|onChanged|onTheme|overview|state|unlink|useServer');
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

  // RCP-0029: Kopplung gegen die eingebauten Probe-Daten (nur ungepackt, kein Netz nach außen)
  it.skipIf(!!packagedApp)(
    '[RCP-0029 Koppeln] Login-Fenster, Rücksprung, Account, Pairing aus dem Push, Verbindung, Entfernen',
    async () => {
      const dataDir = tmp();
      const app = await launch(dataDir, { RC_DESKTOP_FAKE: '1' });
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      expect(await cdp.eval('window.rc.info().then((i) => i.fake)')).toBe(true);

      await cdp.eval('document.querySelector("[data-testid=link]").click()');
      const login = await app.attach('/login');
      await login.waitFor('document.readyState === "complete"', 'Login-Fenster geladen');
      // das Login-Fenster hat weder die Brücke noch Node
      expect(await login.eval('typeof window.rc + "," + typeof require + "," + typeof process')).toBe(
        'undefined,undefined,undefined',
      );
      await cdp.waitFor('document.querySelector("[data-testid=link]")?.disabled === true', 'Knopf gesperrt');
      await login.waitFor('!!document.querySelector("#login")', 'Probe-Anmeldeseite');
      await login.eval('document.querySelector("#login").click()');

      await cdp.waitFor('!!document.querySelector("[data-testid=notice]")', 'Meldung');
      expect(await text('[data-testid=notice]')).toMatch(/^Gekoppelt: Probe-Spieler, gültig bis \d{2}\.\d{2}\.\d{4}$/);
      // der Server kommt als Pairing-Push kurz danach, ohne Neustart
      await cdp.waitFor('document.querySelectorAll("[data-testid=server]").length === 1', 'Server aus dem Push');
      expect(await text('[data-testid=server] .name')).toBe('Probe-Server | Solo/Duo | Monthly');
      await cdp.waitFor('document.querySelector("[data-testid=connection]")?.innerText === "verbunden"', 'verbunden');
      expect(await text('[data-testid=server-chip]')).toContain('Probe-Server');
      expect(await text('[data-testid=pair-hint]')).toContain('Server koppeln');

      // RCP-0030: Übersicht mit Live-Daten der Probe (Status, Team, Geräte)
      // ein Klick auf die Server-Kachel öffnet die Übersicht dieses Servers
      await cdp.eval('document.querySelector("[data-testid=server]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-overview]")', 'Übersicht nach Klick auf Server');
      await cdp.waitFor('document.querySelectorAll("[data-testid=member]").length === 3', 'Team in der Übersicht');
      // geladen: keine Platzhalter mehr
      expect(await cdp.eval('document.querySelectorAll("[data-testid=skeleton]").length')).toBe(0);
      expect(await text('[data-testid=view-overview] h1')).toBe('Probe-Server | Solo/Duo | Monthly');
      expect(await text('[data-testid=overview-connection]')).toContain('verbunden');
      const status = await text('[data-testid=overview-status]');
      expect(status).toContain('42');
      expect(status).toContain('von 100 · Queue 3');
      expect(status).toContain('14:22');
      expect(status).toContain('vor 5 Tagen');
      expect(status).toContain('3750');
      expect(status).toContain('Seed 1337');
      const team = await text('[data-testid=overview-team]');
      expect(team).toContain('2 von 3 online');
      // Namen sind Text, kein HTML
      expect(team).toContain('Dresh <b>Fumble</b>');
      expect(await cdp.eval('document.querySelectorAll("[data-testid=overview-team] b").length')).toBe(0);
      expect(team).toMatch(/Leader · [A-Z]+\d+ · tot/);
      expect(await text('[data-testid=overview-devices]')).toContain('Licht Base');

      await cdp.eval('document.querySelector("nav button[data-view=settings]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=account-name]")', 'Account in den Einstellungen');
      expect(await text('[data-testid=account-name]')).toBe('Probe-Spieler');
      expect(await text('[data-testid=view-settings]')).toContain('Probe-Daten');

      // Geheimnisse: weder in der Oberfläche noch im Log
      const state = await cdp.eval<string>('window.rc.state().then((s) => JSON.stringify(s))');
      const log = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(state + log).not.toContain('probe-token');
      expect(log).toContain('gekoppelt');

      await cdp.eval('document.querySelector("[data-testid=unlink]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=unlink-confirm]")', 'Rückfrage');
      await cdp.eval('document.querySelector("[data-testid=unlink-confirm]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=notice]")?.innerText === "Kopplung entfernt."',
        'entfernt',
      );
      expect(await text('[data-testid=account]')).toContain('Kein Account gekoppelt');
    },
    60_000,
  );

  it.skipIf(!!packagedApp)(
    '[RCP-0029 Abbruch] geschlossenes Login-Fenster: keine Kopplung, Knopf wieder frei',
    async () => {
      const app = await launch(tmp(), { RC_DESKTOP_FAKE: '1' });
      const { cdp } = app;
      await cdp.eval('document.querySelector("[data-testid=link]").click()');
      const login = await app.attach('/login');
      await login.eval('window.close()').catch(() => undefined);
      await cdp.waitFor('document.querySelector("[data-testid=link]")?.disabled === false', 'Knopf wieder frei');
      expect(await cdp.eval('window.rc.state().then((s) => s.account)')).toBe(null);
      expect(await cdp.eval('!!document.querySelector("[data-testid=notice]")')).toBe(false);
    },
    60_000,
  );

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
