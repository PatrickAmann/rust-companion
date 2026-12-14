// RCP-0028: Rauchtest der gebauten Desktop-App (apps/desktop/out) in einem versteckten Display.
// Läuft nur unter Linux mit installiertem Electron und einem Xvfb; sonst übersprungen (kein Fenster auf dem Bildschirm).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
// RC_TEST_SHOTS=<ordner>: legt dort Bildschirmfotos der Ansichten ab (hell und dunkel), zum Ansehen von Hand
const shotDir = process.env.RC_TEST_SHOTS ? path.resolve(process.env.RC_TEST_SHOTS) : undefined;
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
    await app.cdp
      .waitFor('!!document.querySelector("[data-testid=view-servers]")', 'Ansicht Server')
      .catch(async (e: unknown) => {
        // zum Eingrenzen: was das Fenster zeigt und was die App ausgegeben hat
        const page = await app.cdp
          .eval<string>('location.href + " " + document.documentElement.outerHTML.slice(0, 600)')
          .catch(String);
        throw new Error(`${e instanceof Error ? e.message : String(e)}\n${page}\n${app.output().slice(-1500)}`);
      });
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
    expect(await cdp.eval('document.querySelectorAll("nav button").length')).toBe(11);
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
    ).toBe(
      'undefined,undefined,addCamera|addTrackedPlayer|adoptBases|adoptTrackerList|alarms|assignBmServer|autoServer|automation|bases|cameraFrame|cameraInput|cameraThumb|cameras|cancelTimer|checkCompanion|clearFights|closeCamera|companion|companionCancel|companionLogin|companionLogout|copyBaseCode|copySharedCode|createTimer|deleteBase|deleteBaseCode|deleteMapItem|deleteMySharedBases|deleteRule|deleteScene|deleteSharedBase|deleteSharedCode|devices|dismissTrackerAdopt|dismissUpdate|dropPreviousBases|events|fightAssign|fightAssignInfo|fightHits|fightTrack|fightUnassign|fights|info|link|map|mapImage|mapTracks|markAlarmsRead|minimap|moveCamera|moveTrackedPlayer|onChanged|onNavigate|onSpeak|onTheme|onboarding|openBmTokens|openCamera|openRelease|openSteamKeys|overview|pickRustDir|pickTrackedPlayer|probe|reloadMap|removeBmToken|removeCamera|removeCompanion|removeDevice|removeSteamKey|removeTrackerGroup|renameCamera|renameDevice|renameTrackerGroup|resetMinimap|resetStats|resumeRules|revealBaseCode|revealSharedCode|revokeCompanionDevice|runScene|saveBase|saveBaseCode|saveMapItem|saveRule|saveScene|saveSharedBase|saveSharedCode|searchBmServers|serverSetup|serverSetupAuto|serverSetupLink|serverSetupMain|serverSetupPiscord|serverSetupServer|serverSetupUnlink|setAutoServer|setAutomationOptions|setBaseCodeVisibility|setBaseVisibility|setBasesShowTeam|setBmToken|setCompanion|setMapLayers|setMapPaths|setMinimap|setOilRig|setOnboarding|setRuleEnabled|setSettings|setSteamKey|setTrackerShowTeam|setUpdateCheck|setWipe|settings|state|stats|steamKey|switchDevice|testNotification|trackPlayer|tracker|trackerHistory|unlink|untrackPlayer|update|useServer',
    );
    // RCP-0032: ohne Probe-Modus gibt es den Probe-Kanal nicht
    expect(await cdp.eval('window.rc.probe("alarm").then(() => "ok", () => "abgelehnt")')).toBe('abgelehnt');
    // RCP-0037: die Erkennung ist aus, bis der Nutzer sie einschaltet
    expect(await cdp.eval('window.rc.autoServer()')).toEqual({
      enabled: false,
      detect: true,
      fights: false,
      rustDir: '',
      found: null,
      status: 'off',
    });
    // RCP-0038: die Suche ist an, im Test aber ohne Quelle (kein Netz): kein Hinweis, kein Punkt, nichts zu öffnen
    expect(await cdp.eval('window.rc.update()')).toEqual({ enabled: true, available: null });
    expect(await cdp.eval('window.rc.openRelease()')).toBe(false);
    expect(await cdp.eval('!!document.querySelector("[data-testid=nav-dot]")')).toBe(false);
    // ohne Probe-Modus steht im Log der App keine Zeile zur Versionssuche
    const startLog = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
    expect(startLog).not.toContain('neuer Version');
    expect(startLog).not.toContain('Versionssuche');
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

    // RCP-0041: „Spieler & Tracker“ ohne Token erklärt das Modul (bis dahin stand hier der Platzhalter)
    await cdp.eval('document.querySelector("nav button[data-view=tracker]").click()');
    await cdp.waitFor('!!document.querySelector("[data-testid=tracker-intro]")', 'Erklärung ohne Token');
    expect(await cdp.eval('document.querySelector("[data-testid=tracker-intro]").innerText')).toContain('Freiwillig');
    expect(await cdp.eval('document.querySelector("h1").innerText')).toBe('Spieler & Tracker');
    expect(await cdp.eval('!!document.querySelector("[data-testid=view-placeholder]")')).toBe(false);
    expect(await cdp.eval('window.rc.tracker().then((t) => [t.available, t.token, t.online.length])')).toEqual([
      true,
      false,
      0,
    ]);

    // RCP-0035: Statistik ohne Verbindung und ohne Daten
    await cdp.eval('document.querySelector("nav button[data-view=stats]").click()');
    await cdp.waitFor(
      'document.querySelector("[data-testid=stats-coverage]")?.innerText.includes("Noch nichts erfasst")',
      'leere Statistik',
    );
    expect(await cdp.eval('document.querySelector("[data-testid=stats-connection]").innerText')).toContain(
      'erfasst gerade nicht',
    );
    expect(await cdp.eval('document.querySelector("[data-testid=stats-reset]").disabled')).toBe(true);
    expect(await cdp.eval('document.querySelectorAll("[data-testid=view-stats] [data-testid=skeleton]").length')).toBe(
      0,
    );

    // RCP-0033: Karte ohne Verbindung und ohne gemerktes Bild
    await cdp.eval('document.querySelector("nav button[data-view=map]").click()');
    await cdp.waitFor('document.querySelector("[data-testid=map-empty]")?.dataset.status === "none"', 'keine Karte');
    expect(await cdp.eval('document.querySelector("[data-testid=map-empty]").innerText')).toContain('Keine Karte');
    expect(await cdp.eval('document.querySelector("[data-testid=map-new]").disabled')).toBe(true);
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

      // RCP-0031: Geräte mit Zustand, Schalten, Umbenennen, Entfernen
      const shot = async (name: string) => {
        if (!shotDir) return;
        mkdirSync(shotDir, { recursive: true });
        writeFileSync(path.join(shotDir, `${name}-hell.png`), await cdp.screenshot());
        await cdp.dark(true);
        writeFileSync(path.join(shotDir, `${name}-dunkel.png`), await cdp.screenshot());
        await cdp.dark(false);
      };
      const toggleOf = (scope: string, name: string) =>
        `[...document.querySelectorAll(${JSON.stringify(scope)})].find((e) => e.innerText.includes(${JSON.stringify(name)}))?.querySelector("[data-testid=device-toggle]")`;
      const line = '[data-testid=overview-devices] [data-testid=device]';
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(line)}).length === 4`, 'vier Geräte');
      await cdp.waitFor(`${toggleOf(line, 'Licht Base')}?.disabled === false`, 'Schalter bereit');
      expect(await cdp.eval(`${toggleOf(line, 'Licht Base')}.getAttribute("aria-checked")`)).toBe('false');
      // die Geräterunde fragt mit Abstand (RCP-0045): warten, bis auch das letzte Gerät seinen Stand hat
      await cdp.waitFor(
        '/Tor alt\\s+nicht erreichbar/.test(document.querySelector("[data-testid=overview-devices]")?.innerText ?? "")',
        'alle Geräte abgefragt',
      );
      const devicesText = await text('[data-testid=overview-devices]');
      expect(devicesText).toMatch(/Haupt-TC\s+Upkeep reicht noch 7 h \d+ min/);
      expect(devicesText).toMatch(/Tor alt\s+nicht erreichbar/);
      expect(devicesText).not.toContain('kommen noch');
      // das zerstörte Gerät lässt sich nicht schalten, die App bleibt bedienbar
      expect(await cdp.eval(`${toggleOf(line, 'Tor alt')}.disabled`)).toBe(true);
      // Schnellschalter in der Übersicht: schalten, danach zeigt er den gemeldeten Zustand
      await cdp.eval(`${toggleOf(line, 'Licht Base')}.click()`);
      await cdp.waitFor(
        `${toggleOf(line, 'Licht Base')}?.getAttribute("aria-checked") === "true" && ${toggleOf(line, 'Licht Base')}.disabled === false`,
        'Licht an',
      );
      await shot('uebersicht');

      await cdp.eval('document.querySelector("[data-testid=overview-all-devices]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-devices]")', 'Ansicht Geräte');
      const card = '[data-testid=device-card]';
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(card)}).length === 4`, 'vier Karten');
      expect(
        await cdp.eval('document.querySelectorAll("[data-testid=view-devices] [data-testid=skeleton]").length'),
      ).toBe(0);
      expect(await text('[data-testid=devices-connection]')).toContain('verbunden');
      expect(await text('[data-testid=devices-switch]')).toMatch(/Schalter\s+2/i);
      expect(await text('[data-testid=devices-switch]')).toMatch(/Licht Base\s+Smart Switch · an/);
      expect(await text('[data-testid=devices-switch]')).toMatch(/Tor alt\s+Smart Switch · nicht erreichbar/);
      const alarm = await text('[data-testid=devices-alarm]');
      expect(alarm).toMatch(/Alarm Kern\s+Smart Alarm · bereit/);
      expect(alarm).toContain('Zuletzt ausgelöst: noch nie');
      const storage = await text('[data-testid=devices-storage]');
      expect(storage).toMatch(/Haupt-TC\s+Storage Monitor · Upkeep reicht noch 7 h \d+ min/);
      // RCP-0044: Gegenstände mit Namen und Menge, gleiche zusammengezählt (Holz 1000 + 3200); am Tool Cupboard die
      // Upkeep-Ressourcen in fester Reihenfolge vorn, Blaupause benannt, Unbekanntes ehrlich als ID
      expect(
        await cdp.eval(
          '[...document.querySelectorAll("[data-testid=devices-storage] [data-testid=device-item]")].map((e) => e.innerText.replace(/\\s+/g, " ").trim())',
        ),
      ).toEqual([
        'Holz 4.200',
        'Steine 9.800',
        'Metallfragmente 1.100',
        'Hochwertiges Metall 38',
        'ID 123456789 3',
        'Blaupause: Garagentor 1',
      ]);
      expect(storage).toContain('7 von 24 Plätzen belegt');
      expect(await text('[data-testid=device-items-note]')).toContain('1 unbekannter Gegenstand');
      expect(storage).not.toContain('kennt die App noch nicht');
      expect(await cdp.eval('document.querySelector("[data-testid=devices-storage] .warn") !== null')).toBe(true);
      // RCP-0036: Kameras (Liste, Live-Bild, Umschalten, Steuerung, Abo-Ende)
      expect(await text('[data-testid=cameras-empty]')).toContain('Noch keine Kamera eingetragen');
      await shot('geraete');
      const setInput = (testid: string, value: string) =>
        cdp.eval(`(() => {
          const input = document.querySelector("[data-testid=${testid}]");
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
      const camCard = '[data-testid=camera-card]';
      const addCamera = async (id: string, name: string, count: number) => {
        await setInput('camera-id-input', id);
        await setInput('camera-newname-input', name);
        await cdp.waitFor('document.querySelector("[data-testid=camera-add-save]")?.disabled === false', 'Hinzufügen');
        await cdp.eval('document.querySelector("[data-testid=camera-add-save]").click()');
        await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(camCard)}).length === ${count}`, `Kamera ${id}`);
      };
      const camState = () =>
        cdp.eval<{
          subscribes: number;
          unsubscribes: number;
          replaced: number;
          active: string | null;
          inputs: number;
          primary: number;
          fired: number;
          pan: { x: number; y: number };
          zoom: number;
          version: number | null;
          outdated: number;
          knownTreeCells: number;
          trees: number;
        }>('window.rc.probe("state").then((s) => s.cameras)');
      const camIdle = async () => {
        const t0 = Date.now();
        while ((await camState()).active !== null) {
          if (Date.now() - t0 > 5_000) throw new Error('Zeitüberschreitung: Kamera-Abo beendet');
          await new Promise((r) => setTimeout(r, 50));
        }
      };
      // Farben in einer Zeichenfläche: Zahl der gesetzten Bildpunkte und der verschiedenen Farben
      const pixels = (selector: string) =>
        cdp.eval<{ set: number; colours: number; width: number; height: number }>(`(() => {
          const c = document.querySelector(${JSON.stringify(selector)});
          const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data;
          const colours = new Set();
          let set = 0;
          for (let i = 0; i < d.length; i += 4) {
            if (d[i + 3] === 255) set++;
            colours.add(d[i] + "," + d[i + 1] + "," + d[i + 2]);
          }
          return { set, colours: colours.size, width: c.width, height: c.height };
        })()`);
      await addCamera('PROBE1', 'Tor <b>Nord</b>', 1);
      await addCamera('PROBEPTZ', '', 2);
      await addCamera('GIBTSNICHT', 'Alt', 3);
      await addCamera('PROBETURM', 'Geschütz', 4);
      // Namen sind Text, kein HTML; ohne Namen gilt die Kennung
      expect(
        await cdp.eval(`[...document.querySelectorAll("[data-testid=camera-name]")].map((e) => e.innerText)`),
      ).toEqual(['Tor <b>Nord</b>', 'PROBEPTZ', 'Alt', 'Geschütz']);
      expect(await cdp.eval('document.querySelectorAll("[data-testid=cameras] b").length')).toBe(0);
      expect(await text(camCard)).toMatch(/Kennung PROBE1 · noch nicht angesehen/);
      // unbrauchbare und doppelte Kennung: Meldung, keine neue Karte
      await setInput('camera-id-input', 'a b');
      await cdp.eval('document.querySelector("[data-testid=camera-add-save]").click()');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=notice]")].some((e) => e.innerText.includes("Die Kennung darf nur"))',
        'Meldung zur Kennung',
      );
      await setInput('camera-id-input', 'PROBE1');
      await cdp.eval('document.querySelector("[data-testid=camera-add-save]").click()');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=notice]")].some((e) => e.innerText.includes("schon eingetragen"))',
        'Meldung doppelte Kennung',
      );
      expect(await cdp.eval(`document.querySelectorAll(${JSON.stringify(camCard)}).length`)).toBe(4);
      await setInput('camera-id-input', '');
      expect(await camState()).toMatchObject({ subscribes: 0, active: null });

      // Live-Ansicht: Bild in der Zeichenfläche, Zustand „live“
      const liveIs = (id: string, state: string) =>
        `document.querySelector("[data-testid=camera-live]")?.dataset.camera === "${id}" && document.querySelector("[data-testid=camera-live]").dataset.state === "${state}"`;
      await cdp.eval(`document.querySelector(${JSON.stringify(camCard)} + " [data-testid=camera-open]").click()`);
      await cdp.waitFor('!!document.querySelector("[data-testid=camera-live]")', 'Live-Ansicht');
      await cdp.waitFor(liveIs('PROBE1', 'live'), 'Kamera live');
      const full = 160 * 90;
      // RCP-0049: Darstellung „Klar“ ist der Standard; das Bild 160 × 90 wird vierfach vergrößert gezeichnet
      const whole = (width: number, height: number) =>
        `(() => { const c = document.querySelector("[data-testid=camera-canvas]"); if (c.width !== ${width} || c.height !== ${height}) return false; const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] === 255) n++; return n === ${width * height}; })()`;
      await cdp.waitFor(whole(640, 360), 'ganzes Kamerabild');
      expect(await cdp.eval('document.querySelector("[data-testid=camera-live]").dataset.view')).toBe('klar');
      const picture = await pixels('[data-testid=camera-canvas]');
      expect(picture).toMatchObject({ width: 640, height: 360, set: 640 * 360 });
      // Innenraum: Wände, Boden, Kiste, Tür, Spieler, jeweils mit Tiefe
      expect(picture.colours).toBeGreaterThan(10);
      // im Original wäre über die Hälfte schwarz (Wände längs zum Blick); in „Klar“ fast nichts
      const dark = () =>
        cdp.eval<number>(
          '(() => { const c = document.querySelector("[data-testid=camera-canvas]"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] < 40) n++; return n / (d.length / 4); })()',
        );
      expect(await dark()).toBeLessThan(0.03);
      // der Spieler (Material 7) ist markiert, mit Entfernung und ohne Namen
      await cdp.waitFor('document.querySelectorAll("[data-testid=camera-player]").length === 1', 'Spieler markiert');
      expect(await text('[data-testid=camera-player]')).toMatch(/^Spieler · \d(,5)? m$/);
      // Legende: acht Materialien und Himmel
      expect(await cdp.eval('document.querySelectorAll("[data-testid=camera-legend] .camkey").length')).toBe(9);
      expect(await text('[data-testid=camera-legend]')).toContain('Metall');
      expect(await text('[data-testid=camera-probe]')).toMatch(/abgestimmt auf .* m bis .* m/);
      await shot('kamera-klar');
      // Vollbild im Fenster der App und zurück
      await cdp.eval('document.querySelector("[data-testid=camera-full]").click()');
      await cdp.waitFor('document.querySelector("[data-testid=camera-live]").classList.contains("full")', 'Vollbild');
      await shot('kamera-vollbild');
      await cdp.eval('document.querySelector("[data-testid=camera-full]").click()');
      await cdp.waitFor(
        '!document.querySelector("[data-testid=camera-live]").classList.contains("full")',
        'kein Vollbild',
      );
      // Umschalter: „Original“ zeigt das bisherige Bild in der Größe der Kamera, ohne Marken; gemerkt wird es auch
      await cdp.eval('document.querySelector("[data-testid=camera-view-original]").click()');
      await cdp.waitFor(whole(160, 90), 'Original-Bild');
      expect(await dark()).toBeGreaterThan(0.4);
      expect(await cdp.eval('document.querySelectorAll("[data-testid=camera-player]").length')).toBe(0);
      await cdp.waitFor('window.rc.cameras().then((c) => c.view === "original")', 'Darstellung gemerkt');
      expect(await text('[data-testid=camera-probe]')).toContain('längs liegende Flächen sind schwarz');
      await shot('kamera-original');
      await cdp.eval('document.querySelector("[data-testid=camera-view-klar]").click()');
      await cdp.waitFor(whole(640, 360), 'wieder Klar');
      await cdp.waitFor('window.rc.cameras().then((c) => c.view === "klar")', 'Klar gemerkt');
      expect(await text('[data-testid=camera-live-name]')).toBe('Tor <b>Nord</b>');
      expect(await text('[data-testid=camera-live-state]')).toMatch(/Kennung PROBE1 · ● live/);
      expect(await text('[data-testid=camera-note]')).toContain('Feste Kamera');
      // Spieler im Bild: nur die Zahl, kein Name
      expect(await text('[data-testid=camera-hint]')).toContain('1 Spieler im Blickfeld');
      expect(await text('[data-testid=view-devices]')).not.toContain('Fremder');
      expect(await cdp.eval('!!document.querySelector("[data-testid=camera-controls]")')).toBe(false);
      expect(
        await cdp.eval('document.querySelectorAll("[data-testid=camera-live] [data-testid=skeleton]").length'),
      ).toBe(0);
      expect(await camState()).toMatchObject({ active: 'PROBE1', replaced: 0 });
      // RCP-0040: die App verlangt Version 1 (das Probe-Relay lehnt wie ein echter Server alles darunter ab);
      // die Baum-Zellen kamen einmal und zählen nicht ins Bild
      expect(await camState()).toMatchObject({ version: 1, outdated: 0, knownTreeCells: 0, trees: 1 });
      // das Bild bewegt sich (der Spieler geht hin und her)
      const snap = () =>
        cdp.eval<string>(
          '(() => { const c = document.querySelector("[data-testid=camera-canvas]"); return Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data).join(); })()',
        );
      const first = await snap();
      await cdp.waitFor(
        `(() => { const c = document.querySelector("[data-testid=camera-canvas]"); return Array.from(c.getContext("2d").getImageData(0, 0, c.width, c.height).data).join() !== ${JSON.stringify(first)}; })()`,
        'Bild ändert sich',
      );
      await shot('kamera-live');

      // umschalten auf die schwenkbare Kamera: erst abbestellt, dann abonniert
      await cdp.eval('document.querySelector("[data-testid=camera-switch] [data-camera=PROBEPTZ]").click()');
      await cdp.waitFor(liveIs('PROBEPTZ', 'live'), 'PTZ live');
      expect(await camState()).toMatchObject({ active: 'PROBEPTZ', replaced: 0 });
      await cdp.waitFor('!!document.querySelector("[data-testid=camera-controls]")', 'Steuerung');
      // Zoom gibt es nicht (dieselbe Taste wie ein Schuss): weder Knopf noch Aufruf
      expect(await text('[data-testid=camera-live]')).not.toMatch(/zoom/i);
      expect(await cdp.eval('typeof window.rc.cameraZoom')).toBe('undefined');
      for (let i = 0; i < 12; i++) await cdp.eval('document.querySelector("[data-testid=camera-right]").click()');
      {
        const t0 = Date.now();
        for (;;) {
          const c = await camState();
          if (c.pan.x === 96 && c.inputs >= 1) break;
          if (Date.now() - t0 > 5_000) throw new Error(`Zeitüberschreitung: Schwenk ${JSON.stringify(c)}`);
          await new Promise((r) => setTimeout(r, 50));
        }
      }
      // zwölf Klicks, aber gedrosselt: wenige Meldungen; nie eine gedrückte Taste
      const steered = await camState();
      expect(steered.inputs).toBeLessThanOrEqual(4);
      expect(steered).toMatchObject({ primary: 0, fired: 0, zoom: 1 });
      // dieselbe Verbindung: die App meldet dem Server die Baum-Zellen als bekannt, er schickt sie nicht noch einmal
      expect(steered).toMatchObject({ version: 1, outdated: 0, knownTreeCells: 2, trees: 1 });
      await shot('kamera-ptz');

      // Geschütz: nur Ansicht, keine Steuerung
      await cdp.eval('document.querySelector("[data-testid=camera-switch] [data-camera=PROBETURM]").click()');
      await cdp.waitFor(liveIs('PROBETURM', 'live'), 'Geschütz live');
      expect(await text('[data-testid=camera-note]')).toBe('Nur Ansicht: Geschütze steuert die App nicht.');
      expect(await cdp.eval('!!document.querySelector("[data-testid=camera-controls]")')).toBe(false);
      expect(await cdp.eval('window.rc.cameraInput(5, 5).then((r) => r.text)')).toBe(
        'Diese Kamera lässt sich nicht schwenken.',
      );
      expect(await camState()).toMatchObject({ active: 'PROBETURM', replaced: 0, fired: 0, primary: 0 });

      // unbekannte Kennung: verständlicher Fehler, kein Abo
      await cdp.eval('document.querySelector("[data-testid=camera-switch] [data-camera=GIBTSNICHT]").click()');
      await cdp.waitFor(liveIs('GIBTSNICHT', 'error'), 'Fehler der Kamera');
      expect(await text('[data-testid=camera-error]')).toContain('Kamera nicht gefunden. Stimmt die Kennung?');
      expect(await camState()).toMatchObject({ active: null, replaced: 0 });
      await shot('kamera-fehler');

      // schließen beendet das Abo; die Liste zeigt das letzte Bild
      await cdp.eval('document.querySelector("[data-testid=camera-switch] [data-camera=PROBE1]").click()');
      await cdp.waitFor(liveIs('PROBE1', 'live'), 'wieder live');
      await cdp.eval('document.querySelector("[data-testid=camera-live-close]").click()');
      await cdp.waitFor('!document.querySelector("[data-testid=camera-live]")', 'Live-Ansicht zu');
      await camIdle();
      await cdp.waitFor(
        `document.querySelector(${JSON.stringify(camCard)} + " [data-testid=camera-state]")?.innerText.includes("Bild von")`,
        'Vorschaubild gemerkt',
      );
      await cdp.waitFor(
        `!document.querySelector(${JSON.stringify(camCard)} + " [data-testid=camera-thumb]").classList.contains("empty")`,
        'Vorschaubild gezeichnet',
      );
      expect(await pixels(`${camCard} [data-testid=camera-thumb]`)).toMatchObject({
        width: 160,
        height: 90,
        set: full,
      });
      expect(await cdp.eval('document.querySelectorAll("[data-testid=cameras] [data-testid=skeleton]").length')).toBe(
        0,
      );
      // Vorschaubilder liegen im Datenordner, unter einem Hash statt der Kennung
      const thumbFiles = readdirSync(path.join(dataDir, 'cameras'));
      expect(thumbFiles.length).toBeGreaterThanOrEqual(1);
      expect(thumbFiles.every((f) => /^[0-9a-f]{32}\.bin$/.test(f))).toBe(true);
      await cdp.eval('document.querySelector("[data-testid=cameras]").scrollIntoView()');
      await shot('kameras');
      // nach dem Schließen läuft nichts weiter: kein Erneuern, keine Bilder
      const quiet = await camState();
      await new Promise((r) => setTimeout(r, 1_500));
      expect(await camState()).toEqual(quiet);
      // jedes Abo hat sein Ende gefunden (Erneuerungen zählen als Abo, daher mindestens so viele Abos wie Enden)
      expect(quiet.unsubscribes).toBe(4);
      expect(quiet.subscribes).toBeGreaterThanOrEqual(4);

      // Verlassen der Ansicht während der Live-Ansicht beendet das Abo ebenfalls
      await cdp.eval(
        `document.querySelectorAll(${JSON.stringify(camCard)})[1].querySelector("[data-testid=camera-open]").click()`,
      );
      await cdp.waitFor(liveIs('PROBEPTZ', 'live'), 'PTZ noch einmal');
      await cdp.eval('document.querySelector("nav button[data-view=overview]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-overview]")', 'Übersicht');
      await camIdle();
      expect((await camState()).replaced).toBe(0);
      await cdp.eval('document.querySelector("nav button[data-view=devices]").click()');
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(camCard)}).length === 4`, 'Kameras wieder da');
      expect(await cdp.eval('!!document.querySelector("[data-testid=camera-live]")')).toBe(false);

      // umbenennen, verschieben, entfernen mit Rückfrage
      const camOf = (id: string) => `document.querySelector('[data-testid=camera-card][data-camera=${id}]')`;
      await cdp.eval(`${camOf('PROBEPTZ')}.querySelector("[data-testid=camera-rename]").click()`);
      await cdp.waitFor('!!document.querySelector("[data-testid=camera-name-input]")', 'Eingabefeld Kamera');
      await setInput('camera-name-input', 'Hof <i>PTZ</i>');
      await cdp.eval('document.querySelector("[data-testid=camera-rename-save]").click()');
      await cdp.waitFor(
        `${camOf('PROBEPTZ')}?.querySelector("[data-testid=camera-name]").innerText === "Hof <i>PTZ</i>"`,
        'Kamera umbenannt',
      );
      await cdp.eval(`${camOf('PROBEPTZ')}.querySelector("[data-testid=camera-move-up]").click()`);
      await cdp.waitFor(
        `document.querySelector(${JSON.stringify(camCard)}).dataset.camera === "PROBEPTZ"`,
        'Kamera nach vorn',
      );
      await cdp.eval(`${camOf('GIBTSNICHT')}.querySelector("[data-testid=camera-remove]").click()`);
      await cdp.waitFor(
        `!!${camOf('GIBTSNICHT')}?.querySelector("[data-testid=camera-remove-confirm]")`,
        'Rückfrage Kamera',
      );
      await cdp.eval('document.querySelector("[data-testid=cameras]").scrollIntoView()');
      await shot('kamera-entfernen');
      await cdp.eval(`${camOf('GIBTSNICHT')}.querySelector("[data-testid=camera-remove-confirm]").click()`);
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(camCard)}).length === 3`, 'Kamera entfernt');
      expect(
        await cdp.eval(`[...document.querySelectorAll(${JSON.stringify(camCard)})].map((e) => e.dataset.camera)`),
      ).toEqual(['PROBEPTZ', 'PROBE1', 'PROBETURM']);
      // die Brücke prüft Eingaben selbst
      expect(
        await cdp.eval('window.rc.cameras().then((c) => window.rc.addCamera(c.relayId, "x y", "")).then((r) => r.ok)'),
      ).toBe(false);
      expect(
        await cdp.eval('window.rc.cameras().then((c) => window.rc.openCamera(c.relayId, "../x")).then((r) => r.text)'),
      ).toBe('Ungültige Eingabe.');
      // über den ganzen Ablauf hat die App keine Taste gemeldet
      expect(await camState()).toMatchObject({ primary: 0, fired: 0 });
      // Kennungen und Namen stehen nicht im Log
      const camLog = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(camLog).toContain('Kamera abonniert (160 × 90');
      expect(camLog).not.toMatch(/PROBE1|PROBEPTZ|Tor <b>|Fremder/);

      // ausschalten in der Ansicht „Geräte“
      await cdp.eval(`${toggleOf(card, 'Licht Base')}.click()`);
      await cdp.waitFor(
        `${toggleOf(card, 'Licht Base')}?.getAttribute("aria-checked") === "false" && ${toggleOf(card, 'Licht Base')}.disabled === false`,
        'Licht aus',
      );
      expect(await text('[data-testid=devices-switch]')).toMatch(/Licht Base\s+Smart Switch · aus/);
      // Schalten eines zerstörten Geräts über die Brücke: verständlicher Fehler
      expect(
        await cdp.eval(
          'window.rc.devices().then((d) => window.rc.switchDevice(d.relayId, "4714", true)).then((r) => r.text)',
        ),
      ).toContain('nicht erreichbar');

      // umbenennen
      await cdp.eval(`document.querySelector(${JSON.stringify(card)} + " [data-testid=device-rename]").click()`);
      await cdp.waitFor('!!document.querySelector("[data-testid=device-name-input]")', 'Eingabefeld');
      expect(await cdp.eval('document.querySelector("[data-testid=device-name-input]").value')).toBe('Licht Base');
      await cdp.eval(`(() => {
        const input = document.querySelector("[data-testid=device-name-input]");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "Licht <i>Dach</i>");
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await cdp.waitFor('document.querySelector("[data-testid=device-rename-save]")?.disabled === false', 'Speichern');
      await cdp.eval('document.querySelector("[data-testid=device-rename-save]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=device-name]")?.innerText === "Licht <i>Dach</i>"',
        'neuer Name',
      );
      expect(await cdp.eval('document.querySelectorAll("[data-testid=view-devices] i").length')).toBe(0);

      // entfernen mit Rückfrage
      const gone = `[...document.querySelectorAll(${JSON.stringify(card)})].find((e) => e.innerText.includes("Tor alt"))`;
      await cdp.eval(`${gone}.querySelector("[data-testid=device-remove]").click()`);
      await cdp.waitFor(`!!${gone}?.querySelector("[data-testid=device-remove-confirm]")`, 'Rückfrage Entfernen');
      await shot('geraete-entfernen');
      await cdp.eval(`${gone}.querySelector("[data-testid=device-remove-confirm]").click()`);
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(card)}).length === 3`, 'Gerät entfernt');
      expect(await text('[data-testid=view-devices]')).not.toContain('Tor alt');

      // RCP-0032: Alarm, Timer, Ereignisse, Benachrichtigungen
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const probeState = () =>
        cdp.eval<{ shown: { title: string; body: string }[]; spoken: string[]; sent: string[] }>(
          'window.rc.probe("state")',
        );
      await cdp.eval('document.querySelector("nav button[data-view=overview]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=overview-event]")', 'Ereignisse in der Übersicht');
      // das Schalten von vorhin steht im Protokoll
      expect(await text('[data-testid=overview-events]')).toContain('Licht Base eingeschaltet (App)');
      expect(await text('[data-testid=overview-timers]')).toContain('Kein Timer läuft.');
      expect(await count('[data-testid=alarm-bar]')).toBe(0);
      expect(await count('[data-testid=nav-count]')).toBe(0);

      // Alarm kommt (Push und Broadcast): Leiste, Zähler, Ereignis, gezählte Benachrichtigung
      expect(await cdp.eval('window.rc.probe("alarm")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=alarm-bar]")', 'Alarm-Leiste');
      const bar = await text('[data-testid=alarm-bar]');
      expect(bar).toContain('Raid-Alarm „Alarm Kern“');
      expect(bar).toContain('Team online: Probe-Spieler, Dresh <b>Fumble</b>');
      await cdp.waitFor('document.querySelector("[data-testid=nav-count]")?.innerText === "1"', 'Zähler 1');
      // die Liste lädt gebündelt nach (RCP-0045): warten statt sofort prüfen
      await cdp.waitFor(
        'document.querySelector("[data-testid=overview-events]")?.innerText.includes("Raid-Alarm „Alarm Kern“")',
        'Alarm in den Ereignissen der Übersicht',
      );
      const alarmNotes = (await probeState()).shown.filter((n) => n.title === 'Raid-Alarm „Alarm Kern“');
      expect(alarmNotes).toEqual([
        {
          title: 'Raid-Alarm „Alarm Kern“',
          body: 'Your base is under attack! · Probe-Server | Solo/Duo | Monthly',
          silent: false,
        },
      ]);
      // Schnell-Anlegen in der Übersicht
      await cdp.eval('document.querySelector("[data-testid=overview-timers] .chip").click()');
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=overview-timers] [data-testid=timer]").length === 1',
        'Timer in der Übersicht',
      );
      expect(await text('[data-testid=overview-timers] [data-testid=timer-left]')).toMatch(/^[45]:\d\d$/);
      await shot('uebersicht-alarm');

      // Klick auf die Benachrichtigung öffnet „Alarme & Timer“; das setzt den Zähler zurück
      await cdp.eval('window.rc.probe("click")');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-alarms]")', 'Ansicht Alarme & Timer');
      await cdp.waitFor('document.querySelectorAll("[data-testid=timeline-item]").length === 1', 'Zeitleiste');
      const item = await text('[data-testid=timeline-item]');
      expect(item).toContain('Raid-Alarm „Alarm Kern“');
      expect(item).toMatch(/Team online\s+Probe-Spieler, Dresh <b>Fumble<\/b> \(2 von 3\)/);
      expect(item).toContain('Your base is under attack!');
      expect(await count('[data-testid=view-alarms] b')).toBe(0);
      await cdp.waitFor('document.querySelectorAll("[data-testid=nav-count]").length === 0', 'Zähler zurückgesetzt');
      expect(await cdp.eval('window.rc.alarms().then((a) => a.unread)')).toBe(0);

      // Timer: läuft (Restzeit tickt in der Oberfläche), anlegen, abbrechen
      const timerRow = '[data-testid=timers] [data-testid=timer]';
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(timerRow)}).length === 1`, 'Timer in der Ansicht');
      const left = await text(`${timerRow} [data-testid=timer-left]`);
      await cdp.waitFor(
        `document.querySelector(${JSON.stringify(`${timerRow} [data-testid=timer-left]`)}).innerText !== ${JSON.stringify(left)}`,
        'Restzeit tickt',
      );
      await setInput('timer-name', 'Recycler <i>x</i>');
      await setInput('timer-minutes', '2');
      await cdp.eval('document.querySelector("[data-testid=timer-add]").click()');
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(timerRow)}).length === 2`, 'zweiter Timer');
      expect(await text('[data-testid=timers]')).toContain('Recycler <i>x</i>');
      expect(await count('[data-testid=timers] i')).toBe(0);
      const recycler = `[...document.querySelectorAll(${JSON.stringify(timerRow)})].find((e) => e.innerText.includes("Recycler"))`;
      expect(await cdp.eval(`${recycler}.querySelector("[data-testid=timer-left]").innerText`)).toMatch(/^[12]:\d\d$/);
      await cdp.eval(`${recycler}.querySelector("[data-testid=timer-cancel]").click()`);
      await cdp.waitFor(`document.querySelectorAll(${JSON.stringify(timerRow)}).length === 1`, 'Timer abgebrochen');
      await cdp.waitFor(
        'document.querySelector("[data-testid=eventlog]").innerText.includes("Timer „Recycler <i>x</i>“ abgebrochen")',
        'Abbruch im Protokoll',
      );
      // ein sehr kurzer Timer läuft ab: Ereignis und Benachrichtigung
      expect(await cdp.eval('window.rc.probe("timer", 1200)')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=eventlog]").innerText.includes("Timer „Probe-Timer“ ist abgelaufen")',
        'Ablauf im Protokoll',
      );
      expect(await count(timerRow)).toBe(1);
      expect((await probeState()).shown.map((n) => n.title)).toContain('Timer „Probe-Timer“ ist abgelaufen');

      // Team-Änderung der Probe und Filter nach Art
      expect(await cdp.eval('window.rc.probe("team")')).toBe(true);
      await cdp.eval('document.querySelector("[data-testid=eventlog] [data-filter=team]").click()');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=event]")].length > 0 && [...document.querySelectorAll("[data-testid=event]")].every((e) => e.dataset.kind === "team")',
        'Filter Team',
      );
      expect(await text('[data-testid=eventlog]')).toContain('Kalle ist online');
      await cdp.eval('document.querySelector("[data-testid=eventlog] [data-filter=alarm]").click()');
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=event]").length === 1 && document.querySelector("[data-testid=event]").dataset.kind === "alarm"',
        'Filter Alarme',
      );
      await cdp.eval('document.querySelector("[data-testid=eventlog] [data-filter=all]").click()');

      // Wipe-Countdown: Zeitpunkt eintragen
      expect(await text('[data-testid=wipe]')).toContain('Kein Zeitpunkt eingetragen');
      await cdp.eval('document.querySelector("[data-testid=wipe-edit]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=wipe-input]")', 'Eingabe Wipe');
      const inTenDays = await cdp.eval<string>(`(() => {
        const d = new Date(Date.now() + 10 * 86400000);
        const p = (n) => String(n).padStart(2, "0");
        return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + "T" + p(d.getHours()) + ":" + p(d.getMinutes());
      })()`);
      await setInput('wipe-input', inTenDays);
      await cdp.waitFor('document.querySelector("[data-testid=wipe-save]")?.disabled === false', 'Wipe speichern');
      await cdp.eval('document.querySelector("[data-testid=wipe-save]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=wipe-left]")', 'Wipe-Countdown');
      expect(await text('[data-testid=wipe-left]')).toMatch(/^Wipe in (9 d 23 h|10 d)$/);
      await shot('alarme');

      // Übersicht: „Ereignisse“ zeigt höchstens 8 Zeilen und wächst nicht mit neuen Ereignissen
      await cdp.eval('document.querySelector("nav button[data-view=overview]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=overview-event]").length === 8', 'acht Ereignisse');
      for (const ms of [150, 160]) expect(await cdp.eval(`window.rc.probe("timer", ${ms})`)).toBe(true);
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=overview-event]")].filter((e) => e.innerText.includes("Probe-Timer“ ist abgelaufen")).length >= 2',
        'neue Ereignisse oben',
      );
      expect(await count('[data-testid=overview-event]')).toBe(8);

      await cdp.eval('document.querySelector("nav button[data-view=settings]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=account-name]")', 'Account in den Einstellungen');
      // Benachrichtigungen: Schalter sind dauerhaft, Test-Benachrichtigung wird im Probe-Modus gezählt
      await cdp.waitFor('!!document.querySelector("[data-testid=setting-speech]")', 'Einstellungen Benachrichtigungen');
      expect(
        await cdp.eval('document.querySelector("[data-testid=setting-speech]").getAttribute("aria-checked")'),
      ).toBe('false');
      // RCP-0056: Befehle im Teamchat standardmäßig an
      expect(
        await cdp.eval('document.querySelector("[data-testid=setting-teamChat]").getAttribute("aria-checked")'),
      ).toBe('true');
      await cdp.eval('document.querySelector("[data-testid=setting-speech]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=setting-speech]").getAttribute("aria-checked") === "true"',
        'Sprachausgabe an',
      );
      expect(await cdp.eval('window.rc.settings().then((s) => s.speech + "," + s.teamChat + "," + s.silent)')).toBe(
        'true,true,false',
      );
      await cdp.eval('document.querySelector("[data-testid=notify-test]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=notify-note]")', 'Test gesendet');
      const afterTest = await probeState();
      expect(afterTest.shown.at(-1)).toMatchObject({ title: 'Test-Benachrichtigung', silent: false });
      expect(afterTest.spoken).toEqual(['Raid-Alarm Test']);
      // Befehle im Teamchat: bisher stand nichts im Teamchat (kein Probe-Timer wurde dort angesagt, RCP-0056);
      // ausgeschaltet keine Antwort; eingeschaltet beantwortet die App `!timer` nach einer kurzen Wartezeit
      expect((await probeState()).sent).toEqual([]);
      await cdp.eval('document.querySelector("[data-testid=setting-teamChat]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=setting-teamChat]").getAttribute("aria-checked") === "false"',
        'Teamchat-Befehle aus',
      );
      await cdp.eval('window.rc.probe("chat", "!timer Ofen 3")');
      await new Promise((r) => setTimeout(r, 1_800));
      await cdp.eval('document.querySelector("[data-testid=setting-teamChat]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=setting-teamChat]").getAttribute("aria-checked") === "true"',
        'Teamchat-Befehle an',
      );
      expect((await probeState()).sent).toEqual([]);
      await cdp.eval('window.rc.probe("chat", "!timer Ofen 3")');
      await cdp.waitFor('window.rc.probe("state").then((s) => s.sent.length === 1)', 'Antwort im Teamchat');
      expect((await probeState()).sent).toEqual(['Timer „Ofen“ läuft: 3 min']);
      await shot('einstellungen');
      expect(await text('[data-testid=account-name]')).toBe('Probe-Spieler');
      expect(await text('[data-testid=view-settings]')).toContain('Probe-Daten');

      // Geheimnisse: weder in der Oberfläche noch im Log
      const state = await cdp.eval<string>('window.rc.state().then((s) => JSON.stringify(s))');
      const log = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(state + log).not.toContain('probe-token');
      // weder Inhalte des Teamchats noch der Text des Alarm-Pushs stehen im Log
      expect(log).not.toMatch(/Ofen|under attack/);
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

  /** Probe-Modus: koppelt über das Login-Fenster und wartet auf die Verbindung zum Probe-Server */
  async function paired(dataDir: string, env: Record<string, string> = {}): Promise<Launched> {
    const app = await launch(dataDir, { RC_DESKTOP_FAKE: '1', ...env });
    const { cdp } = app;
    if (await cdp.eval('window.rc.state().then((s) => s.account === null)')) {
      await cdp.eval('document.querySelector("[data-testid=link]").click()');
      const login = await app.attach('/login');
      await login.waitFor('!!document.querySelector("#login")', 'Probe-Anmeldeseite');
      await login.eval('document.querySelector("#login").click()');
    }
    await cdp.waitFor('window.rc.state().then((s) => s.connection.connected)', 'Probe verbunden');
    return app;
  }
  const shots = async (cdp: Launched['cdp'], name: string) => {
    if (!shotDir) return;
    mkdirSync(shotDir, { recursive: true });
    writeFileSync(path.join(shotDir, `${name}-hell.png`), await cdp.screenshot());
    await cdp.dark(true);
    writeFileSync(path.join(shotDir, `${name}-dunkel.png`), await cdp.screenshot());
    await cdp.dark(false);
  };
  /** Schreibt in ein Eingabefeld, wie es ein Nutzer täte (React hört auf `input`) */
  const typeInto = (cdp: Launched['cdp'], sel: string, value: string) =>
    cdp.eval(`(() => {
      const el = document.querySelector(${JSON.stringify(sel)});
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ${JSON.stringify(value)});
      el.dispatchEvent(new Event("input", { bubbles: true }));
    })()`);

  // RCP-0037: aktiven Server automatisch erkennen, gegen selbst geschriebene Dateien (erfundene Namen, 192.0.2.x)
  it('[RCP-0037] Einstellung einschalten, neue Verbindung des Spiels macht den Server aktiv, „zuletzt gespielt“', async () => {
    const dataDir = tmp();
    const client = tmp();
    const rust = path.join(client, 'Rust');
    mkdirSync(rust);
    const log = path.join(rust, 'output_log.txt');
    const menuFile = path.join(client, 'menu_data.json');
    writeFileSync(log, 'Start\n');
    writeFileSync(
      menuFile,
      JSON.stringify({
        SavedServers: [
          {
            Name: 'Erfundener Server | Monthly',
            IP: '192.0.2.10',
            Port: 28015,
            LastConnected: Math.floor(Date.now() / 1000) - 3 * 86_400,
          },
          { Name: 'Zweiter Server', IP: '192.0.2.20', Port: 28015, LastConnected: Math.floor(Date.now() / 1000) - 600 },
        ],
      }),
    );
    const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
    db.insert(servers)
      .values([
        { relayId: 'r-1', name: 'Erfundener Server | Monthly' },
        { relayId: 'r-2', name: 'Zweiter Server' },
      ])
      .run();
    db.insert(rustState).values({ key: 'activeServer', value: 'r-1' }).run();
    db.$client.close();

    // der Ordner mit `menu_data.json` liegt unter Windows fest im Benutzerordner; der Test zeigt auf seinen eigenen
    const app = await launch(dataDir, { RC_DESKTOP_RUST_MENU: menuFile });
    const { cdp } = app;
    await cdp.waitFor('document.querySelectorAll("[data-testid=server]").length === 2', 'zwei Server');
    // aus: kein „zuletzt gespielt“
    expect(await cdp.eval('document.querySelectorAll("[data-testid=last-played]").length')).toBe(0);

    await cdp.eval('document.querySelector("nav button[data-view=settings]").click()');
    await cdp.waitFor('!!document.querySelector("[data-testid=setting-autoServer]")', 'Schalter der Erkennung');
    expect(
      await cdp.eval('document.querySelector("[data-testid=setting-autoServer]").getAttribute("aria-checked")'),
    ).toBe('false');
    // ein Satz dazu, was gelesen wird, steht schon vor dem Einschalten da
    const panel = await cdp.eval<string>('document.querySelector("[data-testid=rustclient]").innerText');
    expect(panel).toContain('output_log.txt');
    expect(panel).toContain('menu_data.json');
    expect(panel).toContain('Sie liest nur');
    await cdp.eval('document.querySelector("[data-testid=rustclient]").scrollIntoView()');
    await shots(cdp, 'einstellungen-erkennung-aus');

    // ein falscher Ordner wird abgelehnt
    await typeInto(cdp, '[data-testid=rust-dir]', path.join(client, 'fehlt'));
    await cdp.eval('document.querySelector("[data-testid=rust-dir-save]").click()');
    await cdp.waitFor('!!document.querySelector("[data-testid=rust-dir-note].warn")', 'Ablehnung');
    expect(await cdp.eval('document.querySelector("[data-testid=rust-dir-note]").innerText')).toBe(
      'Diesen Ordner gibt es nicht.',
    );
    await typeInto(cdp, '[data-testid=rust-dir]', rust);
    await cdp.eval('document.querySelector("[data-testid=rust-dir-save]").click()');
    await cdp.waitFor('!!document.querySelector("[data-testid=rust-dir-note].ok")', 'Ordner übernommen');

    await cdp.eval('document.querySelector("[data-testid=setting-autoServer]").click()');
    await cdp.waitFor(
      'document.querySelector("[data-testid=auto-status]")?.innerText.includes("beobachtet")',
      'Erkennung läuft',
    );
    expect(await cdp.eval('window.rc.autoServer()')).toEqual({
      enabled: true,
      detect: true,
      fights: false,
      rustDir: rust,
      found: rust,
      status: 'ok',
    });
    await shots(cdp, 'einstellungen-erkennung-an');
    // das Log enthält noch keine Verbindung: der aktive Server bleibt
    expect(await cdp.eval('document.querySelector("[data-testid=server-chip]").innerText')).toContain('Erfundener');

    // das Spiel verbindet auf den zweiten Server (Zeilen davor mit erfundenen Angaben, die nirgends landen dürfen)
    writeFileSync(log, 'Start\nErfundener Spieler 76561190000000099\nConnecting: 192.0.2.20:28015\n');
    await cdp.waitFor(
      'document.querySelector("[data-testid=server-chip]").innerText.includes("Zweiter Server")',
      'automatisch erkannter Server',
      20_000,
    );
    const events = await cdp.eval<{ events: { kind: string; type: string; text: string }[] }>('window.rc.events({})');
    expect(events.events.map((e) => [e.kind, e.type, e.text])).toEqual([
      ['connection', 'auto', 'Server automatisch erkannt: Zweiter Server'],
    ]);

    await cdp.eval('document.querySelector("nav button[data-view=servers]").click()');
    await cdp.waitFor('document.querySelectorAll("[data-testid=last-played]").length === 2', 'zuletzt gespielt');
    expect(
      await cdp.eval('[...document.querySelectorAll("[data-testid=last-played]")].map((e) => e.innerText)'),
    ).toEqual(['vor 3 Tagen', 'heute']);
    expect(await cdp.eval('document.querySelector("[data-testid=server].active .name").innerText')).toBe(
      'Zweiter Server',
    );
    await shots(cdp, 'server-zuletzt-gespielt');

    // von Hand zurück: bleibt, auch über den nächsten Takt (10 s) hinaus
    await cdp.eval('document.querySelectorAll("[data-testid=server]")[0].click()');
    await cdp.waitFor(
      'document.querySelector("[data-testid=server-chip]").innerText.includes("Erfundener")',
      'von Hand gewählt',
    );
    await new Promise((r) => setTimeout(r, 11_000));
    expect(await cdp.eval('window.rc.state().then((s) => s.servers.find((x) => x.active).relayId)')).toBe('r-1');

    // nichts aus dem Log des Clients im Log der App oder in der Datenbank
    const appLog = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
    expect(appLog).toContain('Server Zweiter Server aktiv (automatisch erkannt)');
    for (const secret of ['192.0.2', '76561190000000099', 'Erfundener Spieler', 'Connecting']) {
      expect(appLog).not.toContain(secret);
    }
    expect(await cdp.eval('window.rc.events({ scope: "all" }).then((p) => JSON.stringify(p))')).not.toContain(
      '192.0.2',
    );

    // Nacharbeit: Neustart der App bei laufendem Spiel (frisches Log mit derselben Zeile) wendet sie nicht noch einmal an
    await app.stop();
    const again = await launch(dataDir, { RC_DESKTOP_RUST_MENU: menuFile });
    await again.cdp.waitFor('window.rc.autoServer().then((a) => a.status === "ok")', 'Erkennung läuft wieder');
    await new Promise((r) => setTimeout(r, 1500));
    expect(await again.cdp.eval('window.rc.state().then((s) => s.servers.find((x) => x.active).relayId)')).toBe('r-1');
    expect(
      await again.cdp.eval(
        'window.rc.events({ scope: "all" }).then((p) => p.events.filter((e) => e.type === "auto").length)',
      ),
    ).toBe(1);
  }, 90_000);

  // RCP-0048: Kämpfe aus einem Probe-Log, das die App im Probe-Modus in ihren eigenen Datenordner schreibt
  // (erfundene Namen und SteamIDs); die Ordnerauswahl liefert im Probe-Modus, was die Probe vorgibt (kein Systemdialog)
  it.skipIf(!!packagedApp)(
    '[RCP-0048] Kämpfe: einschalten, Ordner wählen, Probe-Tod mit Namen, Kampf-Log mit Balken, aufklappen, „Tracken“ springt zum Tracker, löschen',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const rust = path.join(dataDir, 'probe-rust');
      const enemy = 'Probe Gegner (Eins)';
      const steamId = '76561190000000042';
      expect(await cdp.eval('window.rc.setBmToken("probe-bm-token-0123456789").then((r) => r.ok)')).toBe(true);

      // aus: die Ansicht sagt es und führt zur Einstellung
      await nav('fights');
      await cdp.waitFor(
        'document.querySelector("[data-testid=fights-source]")?.dataset.source === "off"',
        'Quelle aus',
      );
      expect(await text('[data-testid=fights-source]')).toContain('Auswertung ist aus');
      expect(await text('[data-testid=fights-note]')).toContain('bind f6 combatlog');
      expect(await text('[data-testid=fights-empty]')).toContain('Die Auswertung ist aus');
      await shots(cdp, 'kaempfe-aus');
      expect(await cdp.eval('window.rc.probe("fight", "init")')).toBe(true);
      await click('[data-testid=fights-enable]');
      await cdp.waitFor('!!document.querySelector("[data-testid=rustclient].focused")', 'Abschnitt Rust-Client');
      const panel = await text('[data-testid=rustclient]');
      for (const part of [
        'Log des Rust-Clients lesen',
        'Aktiven Server automatisch erkennen',
        'Kämpfe auswerten',
        'SteamID',
      ]) {
        expect(panel).toContain(part);
      }
      expect(await text('[data-testid=fights-stored]')).toBe('keine gespeichert');

      // „Ordner wählen …“: abgebrochen, falscher Ordner, richtiger Ordner (die Probe gibt vor, was der Dialog liefert)
      await click('[data-testid=rust-dir-pick]');
      await new Promise((r) => setTimeout(r, 300));
      expect(await count('[data-testid=rust-dir-note]')).toBe(0);
      await cdp.eval(`window.rc.probe("pickFolder", ${JSON.stringify(dataDir)})`);
      await click('[data-testid=rust-dir-pick]');
      await cdp.waitFor('!!document.querySelector("[data-testid=rust-dir-note].warn")', 'falscher Ordner abgelehnt');
      expect(await text('[data-testid=rust-dir-note]')).toContain('Bitte den Ordner „Rust“ wählen');
      await cdp.eval(`window.rc.probe("pickFolder", ${JSON.stringify(rust)})`);
      await click('[data-testid=rust-dir-pick]');
      await cdp.waitFor('!!document.querySelector("[data-testid=rust-dir-note].ok")', 'Ordner übernommen');
      expect(await cdp.eval('document.querySelector("[data-testid=rust-dir]").value')).toBe(rust);
      // noch aus: der Dialog allein liest nichts mit
      expect(await cdp.eval('window.rc.autoServer().then((a) => [a.enabled, a.status, a.rustDir])')).toEqual([
        false,
        'off',
        rust,
      ]);

      // Hauptschalter an, Erkennung aus, Kämpfe an
      await click('[data-testid=setting-autoServer]');
      await cdp.waitFor('window.rc.autoServer().then((a) => a.enabled)', 'Hauptschalter an');
      await click('[data-testid=setting-autoDetect]');
      await cdp.waitFor('window.rc.autoServer().then((a) => !a.detect)', 'Erkennung aus');
      await click('[data-testid=setting-fights]');
      await cdp.waitFor('window.rc.autoServer().then((a) => a.fights && a.status === "ok")', 'Kämpfe an');
      expect(await text('[data-testid=auto-status]')).toContain('beobachtet');
      await cdp.eval('document.querySelector("[data-testid=rustclient]").scrollIntoView()');
      await shots(cdp, 'einstellungen-kaempfe-an');

      // leer und ruhig, mit Zustand der Quelle
      await nav('fights');
      await cdp.waitFor(
        'document.querySelector("[data-testid=fights-source]")?.dataset.source === "reading"',
        'liest mit',
      );
      expect(await text('[data-testid=fights-source]')).toContain('liest das Rust-Log mit');
      expect(await text('[data-testid=fights-empty]')).toContain('Noch keine Kämpfe');
      await shots(cdp, 'kaempfe-leer');

      // ein Tod erscheint von selbst, mit Namen, ohne Balken
      expect(await cdp.eval('window.rc.probe("fight", "death")')).toBe(true);
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight]").length === 1', 'Probe-Tod', 20_000);
      expect(await text('[data-testid=fight-who]')).toBe(`gegen ${enemy}`);
      expect(await count('[data-testid=fight-bars]')).toBe(0);
      expect(await text('[data-testid=fights-tile-deaths]')).toContain('1');
      await shots(cdp, 'kaempfe-tod');

      // das Kampf-Log dazu: derselbe Kampf bekommt Balken, dazu ein Kill an einem Unbekannten
      expect(await cdp.eval('window.rc.probe("fight", "log")')).toBe(true);
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight]").length === 2', 'Kampf-Log', 20_000);
      expect(
        await cdp.eval('[...document.querySelectorAll("[data-testid=fight-who]")].map((e) => e.innerText)'),
      ).toEqual([`gegen ${enemy}`, 'gegen Unbekannt #1']);
      expect(await count('[data-testid=fight-bars]')).toBe(2);
      expect(await count('[data-testid=fight-opponent]')).toBe(2);
      expect(await text('[data-testid=fight-weapons]')).toContain('MP5');
      expect(await text('[data-testid=fight-weapons]')).toContain('SKS');
      expect(await text('[data-testid=fight-zones]')).toContain('Kopf');
      expect((await text('[data-testid=fights-tile-kills]')).split('\n')[1]).toBe('1');
      expect(await text('[data-testid=fights-source]')).toContain('letzter Kampf-Log');
      await shots(cdp, 'kaempfe-daten');

      // aufklappen bis zum Treffer
      await click('[data-testid=fight-toggle]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight-hit]").length === 5', 'Treffer des Kampfes');
      const hits = await text('[data-testid=fight-hits]');
      expect(hits).toContain(`${enemy} → du`);
      expect(hits).toContain('M16 · Gewehrkugel');
      expect(hits).toContain('„durch Deckung“ 1');
      await shots(cdp, 'kaempfe-aufgeklappt');

      // der Stand an die Oberfläche nennt den Namen, aber keine SteamID
      const state = await cdp.eval<string>('window.rc.fights().then((s) => JSON.stringify(s))');
      expect(state).toContain(enemy);
      expect(state).not.toContain(steamId);

      // „Tracken“: springt zum Tracker mit vorausgefüllter Zeile; getrackt wird nichts von selbst
      await click('[data-testid=fight-track]');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-tracker] [data-testid=add-input]")', 'Tracker');
      expect(await cdp.eval('document.querySelector("[data-testid=add-input]").value')).toBe(steamId);
      expect(await cdp.eval('window.rc.tracker().then((t) => t.tracked)')).toBe(0);
      await shots(cdp, 'kaempfe-tracken');

      // RCP-0050: Fallen, Geschütze, NPCs unter „Umwelt“ (Tiere zählen nicht); einem Unbekannten einen Namen zuweisen und wieder aufheben
      await nav('fights');
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight]").length === 2', 'Kämpfe wieder da');
      expect(await cdp.eval('window.rc.probe("fight", "env")')).toBe(true);
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight]").length === 3', 'Probe-Umwelt', 20_000);
      expect(await text('[data-testid=fights-note]')).toContain('„Umwelt“');
      // „Spieler“ bleibt ohne Umwelt: keine Kategorie-Abzeichen, keine Quellen
      expect(await count('[data-testid=fight-category]')).toBe(0);
      expect(await count('[data-testid=fight-sources]')).toBe(0);
      await click('[data-testid=fights-scope-env]');
      await cdp.waitFor('!!document.querySelector("[data-testid=fight-sources]")', 'Umwelt');
      expect(
        await cdp.eval('[...document.querySelectorAll("[data-testid=fight-who]")].map((e) => e.innerText)'),
      ).toEqual(['Wissenschaftler (Bradley)', 'Geschützturm']);
      expect(await text('[data-testid=fight-sources]')).toContain('Geschützturm');
      expect(await text('[data-testid=fight-sources]')).toContain('NPC');
      expect(await text('[data-testid=fight-sources]')).not.toContain('Wolf');
      expect(await count('[data-testid=fight-opponents]')).toBe(0);
      expect(await text('[data-testid=fights-tile-kills]')).toContain('Erlegt');
      await shots(cdp, 'kaempfe-umwelt');
      await click('[data-testid=fights-scope-all]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight]").length === 5', 'Alle');
      await click('[data-testid=fights-scope-players]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=fight]").length === 3', 'Spieler');
      const unknown = 'gegen Unbekannt #3';
      // der neueste Kampf: der Unbekannte aus dem Probe-Log
      expect(await text('[data-testid=fight] [data-testid=fight-who]')).toBe(unknown);
      await click('[data-testid=fight] [data-testid=fight-assign]');
      await cdp.waitFor('!!document.querySelector("[data-testid=assign-name]")', 'Zuweisen-Feld');
      const info = await text('[data-testid=assign-panel]');
      expect(info).toContain('weiß die App nicht sicher');
      expect(info).toContain('noch keine Todesmeldung');
      expect(
        await cdp.eval(
          '[...document.querySelectorAll("[data-testid=assign-select] option")].map((o) => o.textContent)',
        ),
      ).toEqual(['Freier Name …', enemy]);
      await typeInto(cdp, '[data-testid=assign-name]', 'Probe Zugewiesen');
      await shots(cdp, 'kaempfe-zuweisen');
      await click('[data-testid=assign-submit]');
      await cdp.waitFor('!document.querySelector("[data-testid=assign-panel]")', 'zugewiesen');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=fight-who]")].some((e) => e.innerText === "gegen Probe Zugewiesen")',
        'Name am Kampf',
      );
      expect(await count('[data-testid=fight-assigned]')).toBe(1);
      expect(await text('[data-testid=fight-opponents]')).toContain('Probe Zugewiesen');
      expect(await count('[data-testid=opponent-assigned]')).toBe(1);
      expect(await cdp.eval('window.rc.fights().then((s) => JSON.stringify(s))')).not.toContain(steamId);
      await shots(cdp, 'kaempfe-zugewiesen');
      // aufheben
      await click('[data-testid=opponent-assign]');
      await cdp.waitFor('!!document.querySelector("[data-testid=assign-remove]")', 'Aufheben');
      expect(await text('[data-testid=assign-current]')).toContain('Probe Zugewiesen');
      await click('[data-testid=assign-remove]');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=fight-who]")].some((e) => e.innerText === "gegen Unbekannt #3")',
        'wieder unbekannt',
      );
      expect(await count('[data-testid=fight-assigned]')).toBe(0);
      // Widerspruch: dieselbe Kennung, eine andere Todesmeldung
      expect(await cdp.eval('window.rc.probe("fight", "reuse")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=fights-ids-warning]")', 'Widerspruch', 20_000);
      expect(await text('[data-testid=fights-ids-warning]')).toContain('offenbar neu vergeben');
      expect(await text('[data-testid=fights-ids]')).toContain('1 Widerspruch');
      await shots(cdp, 'kaempfe-widerspruch');

      // nichts aus dem Log des Clients im Log der App
      const appLog = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      for (const secret of [
        enemy,
        'Probe Gegner',
        steamId,
        '76561190000000043',
        '192.0.2',
        'player_4242',
        'You died',
        'Probe Zugewiesen',
        '9001',
      ]) {
        expect(appLog, secret).not.toContain(secret);
      }

      // „Kampf-Daten löschen“ mit Bestätigung (zwei Tode: der Probe-Tod und der Widerspruch aus RCP-0050)
      await nav('settings');
      await cdp.waitFor(
        'document.querySelector("[data-testid=fights-stored]")?.innerText.includes("2 Tode")',
        'gespeichert',
      );
      await click('[data-testid=fights-clear]');
      await click('[data-testid=fights-clear-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=fights-stored]")?.innerText === "keine gespeichert"',
        'gelöscht',
      );
      await nav('fights');
      await cdp.waitFor('!!document.querySelector("[data-testid=fights-empty]")', 'wieder leer');
    },
    120_000,
  );

  // RCP-0038: Hinweis auf eine neue Version, gegen die unechte Quelle des Probe-Modus (kein Netz)
  it.skipIf(!!packagedApp)(
    '[RCP-0038] gestelltes Release: Punkt an „Einstellungen“, Hinweis unter „Über“, Öffnen, Ausblenden, Abschalten',
    async () => {
      const dataDir = tmp();
      const app = await launch(dataDir, { RC_DESKTOP_FAKE: '1', RC_DESKTOP_FAKE_RELEASE: 'v9.9.9' });
      const { cdp } = app;
      await cdp.waitFor('!!document.querySelector("[data-testid=nav-dot]")', 'Punkt an Einstellungen');
      expect(await cdp.eval('document.querySelector("[data-testid=nav-dot]").getAttribute("aria-label")')).toBe(
        'Version 9.9.9 ist verfügbar',
      );
      expect(await cdp.eval('document.querySelector("[data-testid=nav-dot]").closest("button").dataset.view')).toBe(
        'settings',
      );
      await shots(cdp, 'update-punkt');
      await cdp.eval('document.querySelector("nav button[data-view=settings]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=update-hint]")', 'Hinweis unter Über');
      expect(await cdp.eval('document.querySelector("[data-testid=update-hint]").innerText')).toContain(
        'Version 9.9.9 ist verfügbar.',
      );
      expect(
        await cdp.eval('document.querySelector("[data-testid=setting-updateCheck]").getAttribute("aria-checked")'),
      ).toBe('true');
      await cdp.eval('document.querySelector("[data-testid=about]").scrollIntoView()');
      await shots(cdp, 'einstellungen-update');

      // Öffnen: die App baut die Adresse selbst; im Probe-Modus wird sie nur gemerkt, kein Browser
      await cdp.eval('document.querySelector("[data-testid=update-open]").click()');
      await cdp.waitFor('window.rc.probe("state").then((s) => s.opened.length === 1)', 'Release-Seite geöffnet');
      const probe = await cdp.eval<{ opened: string[]; releaseRequests: number }>('window.rc.probe("state")');
      expect(probe.opened).toEqual(['https://github.com/PatrickAmann/rust-companion/releases/tag/v9.9.9']);
      // eine Abfrage je Start
      expect(probe.releaseRequests).toBe(1);

      // abschalten blendet den Hinweis aus, einschalten zeigt ihn wieder, ohne neue Abfrage
      await cdp.eval('document.querySelector("[data-testid=setting-updateCheck]").click()');
      await cdp.waitFor('!document.querySelector("[data-testid=update-hint]")', 'Hinweis weg (aus)');
      expect(await cdp.eval('!!document.querySelector("[data-testid=nav-dot]")')).toBe(false);
      await cdp.eval('document.querySelector("[data-testid=setting-updateCheck]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=update-hint]")', 'Hinweis wieder da');

      // „für diese Version nicht mehr anzeigen“
      await cdp.eval('document.querySelector("[data-testid=update-dismiss]").click()');
      await cdp.waitFor('!document.querySelector("[data-testid=update-hint]")', 'Hinweis ausgeblendet');
      expect(await cdp.eval('!!document.querySelector("[data-testid=nav-dot]")')).toBe(false);
      expect(await cdp.eval('window.rc.openRelease()')).toBe(false);
      expect(await cdp.eval('window.rc.probe("state").then((s) => s.releaseRequests)')).toBe(1);
      await app.stop();

      // Neustart: bleibt ausgeblendet, und innerhalb von 24 h keine zweite Abfrage
      const again = await launch(dataDir, { RC_DESKTOP_FAKE: '1', RC_DESKTOP_FAKE_RELEASE: 'v9.9.9' });
      await again.cdp.waitFor('window.rc.update().then((u) => u.enabled)', 'Stand der Suche');
      expect(await again.cdp.eval('window.rc.update()')).toEqual({ enabled: true, available: null });
      expect(await again.cdp.eval('window.rc.probe("state").then((s) => s.releaseRequests)')).toBe(0);
      expect(await again.cdp.eval('!!document.querySelector("[data-testid=nav-dot]")')).toBe(false);
    },
    90_000,
  );

  // RCP-0041: Spieler und Tracker gegen das unechte Battlemetrics des Probe-Modus (kein Netz)
  it.skipIf(!!packagedApp)(
    '[RCP-0041] Token hinterlegen, Server zuordnen, tracken mit Gruppe, Login-Ereignis, Verlauf, entfernen, Token entfernen',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const token = 'probe-bm-token-0123456789';

      // ohne Token: Erklärung, Link nur über den festen Kanal, keine Anfrage
      await nav('tracker');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-intro]")', 'Erklärung ohne Token');
      expect(await text('[data-testid=tracker-intro]')).toContain('offizielle API');
      expect(await count('[data-testid=view-tracker] [data-testid=skeleton]')).toBe(0);
      await shots(cdp, 'tracker-ohne-token');
      await click('[data-testid=tracker-token-page]');
      await cdp.waitFor('window.rc.probe("state").then((s) => s.opened.length === 1)', 'Token-Seite geöffnet');
      expect(await cdp.eval('window.rc.probe("state").then((s) => [s.opened, s.bmRequests])')).toEqual([
        ['https://www.battlemetrics.com/developers'],
        0,
      ]);

      // Einstellungen: falscher Token wird abgelehnt, richtiger geprüft und hinterlegt; das Feld ist ein Passwortfeld
      await click('[data-testid=tracker-settings]');
      await cdp.waitFor('!!document.querySelector("[data-testid=bm-token-state]")', 'Abschnitt Battlemetrics');
      expect(await text('[data-testid=bm-token-state]')).toBe('nicht hinterlegt');
      expect(await cdp.eval('document.querySelector("[data-testid=bm-token]").type')).toBe('password');
      await typeInto(cdp, '[data-testid=bm-token]', 'falscher-token-0123456789');
      await click('[data-testid=bm-token-save]');
      await cdp.waitFor('!!document.querySelector("[data-testid=bm-token-note]")', 'Meldung zum Token');
      expect(await text('[data-testid=bm-token-note]')).toContain('lehnt den Token ab');
      expect(await text('[data-testid=bm-token-state]')).toBe('nicht hinterlegt');
      await typeInto(cdp, '[data-testid=bm-token]', token);
      await click('[data-testid=bm-token-save]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=bm-token-state]")?.innerText === "hinterlegt"',
        'Token hinterlegt',
      );
      expect(await text('[data-testid=bm-token-note]')).toBe('Token geprüft und hinterlegt.');
      expect(await cdp.eval('document.querySelector("[data-testid=bm-token]").value')).toBe('');
      // der Token steht nirgends in der Oberfläche und kommt über keinen Aufruf zurück
      expect(await cdp.eval(`document.documentElement.outerHTML.includes(${JSON.stringify(token)})`)).toBe(false);
      expect(
        await cdp.eval(
          `Promise.all([window.rc.tracker(), window.rc.settings(), window.rc.state()]).then((a) => JSON.stringify(a).includes(${JSON.stringify(token)}))`,
        ),
      ).toBe(false);
      await cdp.eval('document.querySelector("[data-testid=battlemetrics]").scrollIntoView()');
      await shots(cdp, 'einstellungen-battlemetrics');

      // Zuordnung: der Name des Probe-Servers ist bei Battlemetrics nicht genau gleich, also von Hand über die Suche
      await nav('tracker');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-mapping]")', 'Zuordnung');
      expect(await text('[data-testid=tracker-mapping]')).toContain('noch kein Battlemetrics-Server zugeordnet');
      expect(await cdp.eval('document.querySelector("[data-testid=mapping-input]").value')).toBe(
        'Probe-Server | Solo/Duo | Monthly',
      );
      await cdp.waitFor(
        'document.querySelector("[data-testid=online-reason]")?.innerText.includes("kein Server zugeordnet")',
        'Grund ohne Zuordnung',
      );
      await click('[data-testid=mapping-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=mapping-hit]").length === 2', 'zwei Treffer');
      await click('[data-testid=mapping-hit] button');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-mapped]")', 'zugeordnet');
      expect(await text('[data-testid=tracker-mapped]')).toContain('Probe-Server | Solo/Duo | Monthly [EU]');
      expect(await text('[data-testid=tracker-mapped]')).toContain('ID 9000001');

      // Online-Liste: längste Sitzung zuerst, Namen als Text, Suche
      await cdp.waitFor('document.querySelectorAll("[data-testid=online-player]").length === 6', 'sechs online');
      expect(await text('[data-testid=online-player]')).toContain('Hannelore');
      expect(await text('[data-testid=online-player]')).toMatch(/9 h \d+ min/);
      expect(await text('[data-testid=tracker-online]')).toContain('xX<b>RoofCamper</b>Xx');
      expect(await count('[data-testid=tracker-online] b')).toBe(0);
      expect(await text('[data-testid=tracker-online]')).toContain('mind.');
      expect(await text('[data-testid=online-stand]')).toMatch(/^Stand vor \d+ s · 6 online$/);
      expect(await text('[data-testid=tracker-sub]')).toContain('eigener Token, offizielle API');
      await typeInto(cdp, '[data-testid=online-search]', 'NOXX');
      await cdp.waitFor('document.querySelectorAll("[data-testid=online-player]").length === 1', 'Suche');
      await typeInto(cdp, '[data-testid=online-search]', '');
      await cdp.waitFor('document.querySelectorAll("[data-testid=online-player]").length === 6', 'Suche geleert');
      expect(await text('[data-testid=tracker-empty]')).toContain('Noch kein Spieler getrackt');

      // tracken per Klick aus der Liste, mit Gruppe
      const requests = () => cdp.eval<number>('window.rc.probe("state").then((s) => s.bmRequests)');
      const before = await requests();
      await click('[data-testid=online-player][data-player="900101"] [data-testid=online-track]');
      await cdp.waitFor('!!document.querySelector("[data-testid=track-form]")', 'Formular');
      await typeInto(cdp, '[data-testid=track-group]', 'Nachbarn Ost');
      await click('[data-testid=track-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 1', 'ein Spieler getrackt');
      expect(await text('[data-testid=tracker-group] h2')).toContain('Gruppe „Nachbarn Ost“');
      expect(await text('[data-testid=group-online]')).toBe('1 von 1 online');
      expect(await text('[data-testid=notice]')).toBe('Getrackt: Hannelore (Gruppe Nachbarn Ost)');
      // aus der Online-Liste: keine zusätzliche Anfrage
      expect(await requests()).toBe(before);
      expect(await text('[data-testid=online-player][data-player="900101"]')).toContain('Nachbarn Ost');

      // tracken per ID (offline) über „Spieler hinzufügen“ (RCP-0046: die Zeile ist immer da)
      expect(await cdp.eval('document.querySelector("[data-testid=add-input]").placeholder')).toBe(
        'Name im Spiel, z. B. .psY',
      );
      await typeInto(cdp, '[data-testid=add-group]', 'Nachbarn Ost');
      await typeInto(cdp, '[data-testid=add-input]', 'https://www.battlemetrics.com/players/900104');
      await click('[data-testid=add-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 2', 'zwei getrackt');
      expect(await requests()).toBe(before + 1);
      expect(await cdp.eval('document.querySelector("[data-testid=add-input]").value')).toBe('');
      expect(await count('[data-testid=add-lookup]')).toBe(0);
      expect(await text('[data-testid=tracked][data-player="900104"] [data-testid=tracked-status]')).toMatch(
        /^offline · seit /,
      );
      expect(await text('[data-testid=group-online]')).toBe('1 von 2 online');

      // Login per Probe-Auslöser: Status, Ereignis der Art „Tracker“, Benachrichtigung
      expect(await cdp.eval('window.rc.probe("bm")')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=tracked][data-player=\\"900104\\"] [data-testid=tracked-status]")?.innerText === "online"',
        'Bärbel online',
      );
      expect(await text('[data-testid=group-online]')).toBe('2 von 2 online');
      expect(
        await cdp.eval(
          'window.rc.events({ kinds: ["tracker"] }).then((p) => p.events.map((e) => [e.kind, e.type, e.text]))',
        ),
      ).toEqual([['tracker', 'login', 'Login: Bärbel (Nachbarn Ost)']]);
      expect(await cdp.eval('window.rc.probe("state").then((s) => s.shown.map((n) => n.title))')).toContain(
        'Login: Bärbel (Nachbarn Ost)',
      );

      // Raid-Alarm trägt die Zeilen des Moduls
      await cdp.eval('window.rc.probe("alarm")');
      await cdp.waitFor(
        'window.rc.events({ kinds: ["alarm"], scope: "all" }).then((p) => p.events.length === 1)',
        'Alarm im Protokoll',
      );
      const enemies = await cdp.eval<string[]>(
        'window.rc.events({ kinds: ["alarm"], scope: "all" }).then((p) => p.events[0].alarm.enemies)',
      );
      expect(enemies[0]).toMatch(/^Getrackte Gegner online: Nachbarn Ost 2 von 2: Hannelore \(9 h \d+ min\), Bärbel/);
      expect(enemies[1]).toMatch(/^Zuletzt eingeloggt: Bärbel \d\d:\d\d$/);
      await nav('alarms');
      await cdp.waitFor('document.querySelectorAll("[data-testid=timeline-enemies]").length === 2', 'Gegner im Alarm');
      expect(await text('[data-testid=timeline-item]')).toContain('Getrackte Gegner online');
      await click('[data-filter=tracker]');
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=eventlog] [data-testid=event]").length === 1',
        'Filter Tracker',
      );
      await shots(cdp, 'alarme-gegner');

      // Verlauf: gestellte Beobachtung, Wochenwerte und Raster
      await nav('tracker');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 2', 'Ansicht wieder da');
      expect(await cdp.eval('window.rc.probe("bmHistory", "900104")')).toBe(true);
      await click('[data-testid=tracked][data-player="900104"] [data-testid=tracked-history]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=history-week]").length === 8', 'acht Wochen');
      expect(await count('[data-testid=history-heat] .hc')).toBe(168);
      expect(await count('[data-testid=history-heat] .hc.nd')).toBeGreaterThan(40);
      expect(await count('[data-testid=history-heat] .hc:not(.nd):not(.h0)')).toBeGreaterThan(10);
      expect(await text('[data-testid=history-coverage]')).toMatch(/^Beobachtet seit .+ online\. Die App sieht nur/);
      expect(await text('[data-testid=tracker-history] h2')).toContain('Bärbel');
      expect(await text('[data-testid=tracked][data-player="900104"]')).toMatch(/\d+ (h|min)/);
      await shots(cdp, 'tracker');
      await cdp.eval('document.querySelector("[data-testid=tracker-history]").scrollIntoView()');
      await shots(cdp, 'tracker-verlauf');

      // RCP-0046: per SteamID hinzufügen. Der Probe-Token darf nicht abgleichen: Ausweichweg über den Steam-Namen,
      // Kandidatenliste, der Nutzer wählt; die SteamID steht danach als eigene Angabe am Spieler.
      const steamId = '76561190000000101';
      const steamRequests = () => cdp.eval<number>('window.rc.probe("state").then((s) => s.steamRequests)');
      expect(await steamRequests()).toBe(0);
      // Vanity-Adresse: abgelehnt, ohne Anfrage
      const beforeAdd = await requests();
      await typeInto(cdp, '[data-testid=add-input]', 'steamcommunity.com/id/irgendwer');
      await click('[data-testid=add-submit]');
      await cdp.waitFor('!!document.querySelector("[data-testid=add-problem]")', 'Vanity-Adresse abgelehnt');
      expect(await text('[data-testid=add-problem]')).toContain('17-stellige SteamID64');
      expect([await requests(), await steamRequests()]).toEqual([beforeAdd, 0]);
      await typeInto(cdp, '[data-testid=add-input]', `steamcommunity.com/profiles/${steamId}`);
      await click('[data-testid=add-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=add-candidate]").length === 2', 'zwei Kandidaten');
      expect(await count('[data-testid=add-problem]')).toBe(0);
      expect(await cdp.eval('document.querySelector("[data-testid=add-lookup]").dataset.via')).toBe('steamName');
      expect(await text('[data-testid=add-note]')).toBe(
        'Battlemetrics verrät zu Spielern keine SteamID. Gefunden über den Steam-Namen „noxx“; bitte den richtigen Spieler wählen.',
      );
      expect(await text('[data-testid=add-candidate][data-player="900106"]')).toMatch(/noxx\s+online · BM-ID 900106/);
      expect(await text('[data-testid=add-candidate][data-player="900198"]')).toMatch(
        /noxx_tv\s+offline · zuletzt gesehen .+ · BM-ID 900198/,
      );
      // Abgleich (abgelehnt) und Namenssuche: zwei Anfragen an Battlemetrics, eine an Steam; noch niemand getrackt
      expect([await requests(), await steamRequests()]).toEqual([beforeAdd + 2, 1]);
      expect(await count('[data-testid=tracked]')).toBe(2);
      await cdp.eval('document.querySelector("[data-testid=add-panel]").scrollIntoView()');
      await shots(cdp, 'tracker-kandidaten');
      // ein Spieler, der nicht in der Liste stand, lässt sich über die Brücke nicht tracken
      expect(await cdp.eval('window.rc.pickTrackedPlayer("900199", "")')).toEqual({
        ok: false,
        text: 'Dieser Spieler stammt nicht aus der letzten Suche. Bitte erneut suchen.',
      });
      await click('[data-testid=add-candidate][data-player="900198"] [data-testid=add-pick]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 3', 'Kandidat getrackt');
      expect(await text('[data-testid=notice]')).toBe('Getrackt: noxx_tv (Gruppe Nachbarn Ost)');
      expect(await text('[data-testid=tracked-steam][data-player="900198"]')).toBe(
        `SteamID (eigene Angabe) ${steamId}`,
      );
      expect(await count('[data-testid=tracked-steam]')).toBe(1);
      expect(await requests()).toBe(beforeAdd + 3);
      // der Kandidat zeigt jetzt seine Gruppe
      await cdp.waitFor(
        'document.querySelector("[data-testid=add-candidate][data-player=\\"900198\\"]") !== null',
        'Liste bleibt',
      );
      await shots(cdp, 'tracker-steamid');
      // die zweite Suche direkt danach: Namenssuche, der Abgleich wird nicht noch einmal versucht (gemerkte Sperre)
      await new Promise((r) => setTimeout(r, 2100));
      await typeInto(cdp, '[data-testid=add-input]', steamId);
      await click('[data-testid=add-submit]');
      await cdp.waitFor('window.rc.probe("state").then((s) => s.steamRequests === 2)', 'zweite Suche');
      await cdp.waitFor(
        'document.querySelector("[data-testid=add-candidate][data-player=\\"900198\\"] .badge")?.innerText === "Nachbarn Ost"',
        'Kandidat mit Gruppe',
      );
      expect(await requests()).toBe(beforeAdd + 4);
      await click('[data-testid=add-close]');
      await cdp.waitFor('!document.querySelector("[data-testid=add-lookup]")', 'Liste geschlossen');
      // wieder entfernen: die SteamID fällt mit weg (die folgenden Schritte rechnen mit zwei Spielern)
      expect(await cdp.eval('window.rc.untrackPlayer("900198", null).then((r) => r.ok)')).toBe(true);
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 2', 'wieder zwei');

      // Logout per Probe-Auslöser
      await cdp.eval('window.rc.probe("bm")');
      await cdp.waitFor(
        'window.rc.events({ kinds: ["tracker"] }).then((p) => p.events[0]?.type === "logout")',
        'Logout im Protokoll',
      );

      // Gruppe umbenennen, Spieler entfernen (mit Bestätigung), Gruppe entfernen
      await click('[data-testid=group-rename]');
      await typeInto(cdp, '[data-testid=group-name]', 'Feinde');
      await click('[data-testid=group-rename-save]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=tracker-group] h2")?.innerText.includes("Gruppe „Feinde“")',
        'umbenannt',
      );
      await click('[data-testid=tracked][data-player="900104"] [data-testid=tracked-remove]');
      expect(await count('[data-testid=tracked]')).toBe(2);
      await click('[data-testid=remove-confirm]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 1', 'entfernt');
      expect(await cdp.eval('window.rc.trackerHistory("900104")')).toBeNull();
      await click('[data-testid=group-remove]');
      await click('[data-testid=group-remove-confirm]');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-empty]")', 'Gruppe entfernt');

      // im Log der App und im Ereignisprotokoll steht der Token nicht; in der Datenbank genau einmal
      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('Token hinterlegt');
      expect(logText).not.toContain(token);
      expect(logText).not.toContain('falscher-token');
      // RCP-0046: die eingegebene SteamID steht nicht im Log
      expect(logText).not.toContain(steamId);
      expect(logText).toContain('Abgleich per SteamID mit diesem Token nicht möglich (UNAUTHORIZED)');

      // Token entfernen: Modul aus, keine Anfrage mehr
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=bm-token-remove]")', 'Token entfernen');
      await click('[data-testid=bm-token-remove]');
      await click('[data-testid=bm-token-remove-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=bm-token-state]")?.innerText === "nicht hinterlegt"',
        'Token entfernt',
      );
      const after = await requests();
      await nav('tracker');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-intro]")', 'wieder die Erklärung');
      expect(await cdp.eval('window.rc.probe("bm")')).toBe(true);
      expect(await requests()).toBe(after);
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const state = db.select().from(rustState).all();
      db.$client.close();
      expect(state.some((r) => r.value.includes(token))).toBe(false);
    },
    120_000,
  );

  // RCP-0047: eigener Steam-API-Schlüssel gegen die unechte Steam Web API des Probe-Modus (kein Netz)
  it.skipIf(!!packagedApp)(
    '[RCP-0047] Limit der Community-Seite mit Verweis, Schlüssel hinterlegen, SteamID und Adresse über die Web API, Schlüssel entfernen',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const probe = () =>
        cdp.eval<{ steamRequests: number; steamApiRequests: number; opened: string[] }>('window.rc.probe("state")');
      const key = 'probe0123456789abcdef0123456789ab';
      const wrong = 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
      const steamId = '76561190000000101';
      const pause = () => new Promise((r) => setTimeout(r, 2100));

      // Battlemetrics-Token und Zuordnung über die Brücke (der Weg über die Oberfläche steht im Test zu RCP-0041)
      expect(await cdp.eval('window.rc.setBmToken("probe-bm-token-0123456789").then((r) => r.ok)')).toBe(true);
      expect(await cdp.eval('window.rc.assignBmServer("9000001").then((r) => r.ok)')).toBe(true);
      expect(await cdp.eval('window.rc.steamKey()')).toEqual({ available: true, key: false, rejected: false });

      // ohne Schlüssel und mit Limit der Community-Seite: die Meldung nennt den eigenen Schlüssel und führt hin
      expect(await cdp.eval('window.rc.probe("steamLimit", "community")')).toBe(true);
      await nav('tracker');
      await cdp.waitFor('!!document.querySelector("[data-testid=add-input]")', 'Spieler hinzufügen');
      await typeInto(cdp, '[data-testid=add-input]', steamId);
      await click('[data-testid=add-submit]');
      await cdp.waitFor('!!document.querySelector("[data-testid=add-steam-key]")', 'Verweis auf den Schlüssel');
      expect(await text('[data-testid=add-problem]')).toMatch(
        /zu viele Anfragen von diesem Anschluss.*eigenen Steam-API-Schlüssel \(Einstellungen → Steam\)/,
      );
      expect(await probe()).toMatchObject({ steamRequests: 1, steamApiRequests: 0 });
      await cdp.eval('document.querySelector("[data-testid=add-panel]").scrollIntoView()');
      await shots(cdp, 'steam-limit-ohne-schluessel');
      await click('[data-testid=add-steam-key]');
      await cdp.waitFor('!!document.querySelector("[data-testid=steam-key-state]")', 'Abschnitt Steam');
      expect(await text('[data-testid=steam-key-state]')).toBe('nicht hinterlegt');
      expect(await count('[data-testid=steam] [data-testid=skeleton]')).toBe(0);
      // der Sprung hat den Abschnitt in den sichtbaren Bereich geholt
      expect(
        await cdp.eval(
          '(() => { const r = document.querySelector("[data-testid=steam]").getBoundingClientRect(); return r.top >= 0 && r.top < window.innerHeight; })()',
        ),
      ).toBe(true);
      await shots(cdp, 'einstellungen-steam');

      // Schlüssel-Seite: feste Adresse; falscher Schlüssel abgelehnt; richtiger geprüft und hinterlegt
      await click('[data-testid=steam-key-page]');
      await cdp.waitFor('window.rc.probe("state").then((s) => s.opened.length === 1)', 'Schlüssel-Seite geöffnet');
      expect((await probe()).opened).toEqual(['https://steamcommunity.com/dev/apikey']);
      expect(await cdp.eval('document.querySelector("[data-testid=steam-key]").type')).toBe('password');
      await typeInto(cdp, '[data-testid=steam-key]', wrong);
      await click('[data-testid=steam-key-save]');
      await cdp.waitFor('!!document.querySelector("[data-testid=steam-key-note]")', 'Meldung zum Schlüssel');
      expect(await text('[data-testid=steam-key-note]')).toBe(
        'Steam lehnt den Schlüssel ab. Bitte den Schlüssel prüfen.',
      );
      expect(await text('[data-testid=steam-key-state]')).toBe('nicht hinterlegt');
      await typeInto(cdp, '[data-testid=steam-key]', key);
      await click('[data-testid=steam-key-save]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=steam-key-state]")?.innerText === "hinterlegt"',
        'Schlüssel hinterlegt',
      );
      expect(await text('[data-testid=steam-key-note]')).toBe('Schlüssel geprüft und hinterlegt.');
      expect(await cdp.eval('document.querySelector("[data-testid=steam-key]").value')).toBe('');
      // keine Antwort der Brücke nennt den Schlüssel
      expect(
        await cdp.eval(
          `Promise.all([window.rc.steamKey(), window.rc.tracker(), window.rc.settings(), window.rc.state(), window.rc.info()]).then((a) => JSON.stringify(a).includes(${JSON.stringify(key)}))`,
        ),
      ).toBe(false);
      expect((await probe()).steamApiRequests).toBe(2);
      await shots(cdp, 'einstellungen-steam-hinterlegt');

      // SteamID: der Name kommt jetzt von der Web API, die Community-Seite (weiter im Limit) wird nicht gefragt
      await nav('tracker');
      await cdp.waitFor('!!document.querySelector("[data-testid=add-input]")', 'Spieler hinzufügen');
      await pause();
      await typeInto(cdp, '[data-testid=add-input]', steamId);
      await click('[data-testid=add-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=add-candidate]").length === 2', 'zwei Kandidaten');
      expect(await text('[data-testid=add-note]')).toContain('Gefunden über den Steam-Namen „noxx“');
      expect(await count('[data-testid=add-problem]')).toBe(0);
      expect(await probe()).toMatchObject({ steamRequests: 1, steamApiRequests: 3 });
      // Adresse …/id/<Name>: auflösen und weiter wie bei der SteamID (zwei Anfragen an die Web API)
      await pause();
      await typeInto(cdp, '[data-testid=add-input]', 'https://steamcommunity.com/id/noxx-probe');
      await click('[data-testid=add-submit]');
      await cdp.waitFor('window.rc.probe("state").then((s) => s.steamApiRequests === 5)', 'Adresse aufgelöst');
      await cdp.waitFor('document.querySelectorAll("[data-testid=add-candidate]").length === 2', 'zwei Kandidaten');
      expect(await count('[data-testid=add-problem]')).toBe(0);
      // nie von selbst getrackt
      expect(await count('[data-testid=tracked]')).toBe(0);
      // Limit der Web API: eigene Meldung, kein Rückfall auf die Community-Seite
      expect(await cdp.eval('window.rc.probe("steamLimit", "api")')).toBe(true);
      await pause();
      await typeInto(cdp, '[data-testid=add-input]', steamId);
      await click('[data-testid=add-submit]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=add-problem]")?.innerText.includes("mit deinem API-Schlüssel")',
        'Limit der Web API',
      );
      expect((await probe()).steamRequests).toBe(1);

      // Schlüssel entfernen: mit Bestätigung; danach nicht mehr in Datenbank und Log
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=steam-key-remove]")', 'Schlüssel entfernen');
      await click('[data-testid=steam-key-remove]');
      await click('[data-testid=steam-key-remove-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=steam-key-state]")?.innerText === "nicht hinterlegt"',
        'Schlüssel entfernt',
      );
      expect(await text('[data-testid=steam-key-note]')).toBe(
        'Schlüssel entfernt. Die Steam Web API wird nicht mehr abgefragt.',
      );
      expect(await cdp.eval('window.rc.steamKey()')).toEqual({ available: true, key: false, rejected: false });
      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('steam: Schlüssel hinterlegt');
      expect(logText).toContain('steam: Schlüssel entfernt');
      expect(logText).toContain('steam: Schlüssel nicht übernommen: HTTP 403');
      for (const secret of [key, wrong, steamId]) expect(logText).not.toContain(secret);
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const state = db.select().from(rustState).all();
      db.$client.close();
      expect(state.some((r) => r.key === 'desktopSteamKey' || r.value.includes(key))).toBe(false);
    },
    120_000,
  );

  // RCP-0051: Companion-Server gegen den unechten Server des Probe-Modus (im Speicher, kein Netz)
  it.skipIf(!!packagedApp)(
    '[RCP-0051] Server hinterlegen, Liste vom Server, tracken, entfernen, Verlauf, Ausfall, Server entfernen: wie vorher',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const address = 'https://probe.invalid';
      const token = 'rc_probe-0123456789abcdefghij';
      const wrong = 'rc_falsch-0123456789abcdefghij';
      const probe = () => cdp.eval<{ bmRequests: number; companionRequests: number }>('window.rc.probe("state")');

      // eigene Liste der App (RCP-0041) vorab über die Brücke: sie bleibt mit Server gespeichert und ungezeigt
      expect(await cdp.eval('window.rc.setBmToken("probe-bm-token-0123456789").then((r) => r.ok)')).toBe(true);
      expect(await cdp.eval('window.rc.assignBmServer("9000001").then((r) => r.ok)')).toBe(true);
      await new Promise((r) => setTimeout(r, 2100));
      expect(await cdp.eval('window.rc.trackPlayer("900105", "Eigene").then((r) => r.ok)')).toBe(true);
      expect(await cdp.eval('window.rc.companion()')).toMatchObject({ available: true, configured: false });

      // Einstellungen: falsches Token abgelehnt, richtiges geprüft und hinterlegt; Token-Feld ist ein Passwortfeld
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-state]")', 'Abschnitt Companion-Server');
      expect(await text('[data-testid=companion-state]')).toBe('nicht hinterlegt');
      expect(await count('[data-testid=companion] [data-testid=skeleton]')).toBe(0);
      expect(await cdp.eval('document.querySelector("[data-testid=companion-token]").type')).toBe('password');
      await typeInto(cdp, '[data-testid=companion-address-input]', address);
      await typeInto(cdp, '[data-testid=companion-token]', wrong);
      await click('[data-testid=companion-save]');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-note]")', 'Meldung zum Token');
      expect(await text('[data-testid=companion-note]')).toContain('lehnt das Geräte-Token ab');
      expect(await text('[data-testid=companion-state]')).toBe('nicht hinterlegt');
      await typeInto(cdp, '[data-testid=companion-token]', token);
      await click('[data-testid=companion-save]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "hinterlegt"',
        'Server hinterlegt',
      );
      expect(await text('[data-testid=companion-note]')).toBe(
        'Companion-Server geprüft und hinterlegt (Gerät „probe-laptop“, Version 0.6.0).',
      );
      expect(await text('[data-testid=companion-device]')).toBe('probe-laptop');
      expect(await cdp.eval('document.querySelector("[data-testid=companion-token]").value')).toBe('');
      expect(await cdp.eval(`document.documentElement.outerHTML.includes(${JSON.stringify(token)})`)).toBe(false);
      expect(
        await cdp.eval(
          `Promise.all([window.rc.companion(), window.rc.tracker(), window.rc.settings(), window.rc.state()]).then((a) => JSON.stringify(a).includes(${JSON.stringify(token)}))`,
        ),
      ).toBe(false);
      await cdp.eval('document.querySelector("[data-testid=companion]").scrollIntoView()');
      await shots(cdp, 'einstellungen-companion');

      // Ansicht: Liste des Servers, gekennzeichnet; die eigene Liste („Eigene“) erscheint nicht; eigene Abrufe ruhen
      const bmBefore = (await probe()).bmRequests;
      await nav('tracker');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 2', 'Liste vom Server');
      expect(await cdp.eval('document.querySelector("[data-testid=view-tracker]").dataset.source')).toBe('server');
      expect(await text('[data-testid=tracker-remote-badge]')).toBe('vom Companion-Server');
      expect(await text('[data-testid=tracker-remote-address]')).toBe(address);
      expect(await text('[data-testid=tracker-sub]')).toMatch(
        /^Companion-Server · 2 getrackt online · Stand vor \d+ s$/,
      );
      expect(
        await cdp.eval(
          '[...document.querySelectorAll("[data-testid=tracker-group] h2 > span:first-child")].map((h) => h.innerText)',
        ),
      ).toEqual(['Gruppe „Nachbarn Ost“ 1 von 2 online', 'Gruppe „Clan Süd“ 1 von 1 online']);
      // RCP-0053: Gruppen umbenennen/entfernen geht am Server auch mit Token von Hand; Zuordnung und volle
      // Online-Liste gibt es nur per Steam
      expect(await count('[data-testid=group-rename]')).toBe(2);
      expect(await count('[data-testid=group-remove]')).toBe(2);
      expect(await cdp.eval('document.querySelector("[data-testid=view-tracker]").dataset.via')).toBe('token');
      expect(await count('[data-testid=tracker-mapping]')).toBe(0);
      expect(await count('[data-testid=online-track]')).toBe(0);
      expect(await count('[data-testid=tracked][data-player="900105"]')).toBe(0);
      expect(await count('[data-testid=tracker-group] b')).toBe(0);
      expect(await count('[data-testid=view-tracker] [data-testid=skeleton]')).toBe(0);
      await shots(cdp, 'tracker-companion');

      // tracken per Name: geht an den Server, die Liste kommt gleich neu
      await typeInto(cdp, '[data-testid=add-input]', '.psY');
      await typeInto(cdp, '[data-testid=add-group]', 'Clan Süd');
      await click('[data-testid=add-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 4', 'vier getrackt');
      expect(await text('[data-testid=notice]')).toBe('Getrackt: .psY (Gruppe Clan Süd)');
      // entfernen mit Bestätigung: am Server aus allen Gruppen
      await click('[data-testid=tracked][data-player="900103"] [data-testid=tracked-remove]');
      expect(await text('[data-testid=remove-confirm]')).toBe('Wirklich entfernen');
      expect(await text('[data-testid=tracker-group][data-group="clan süd"]')).toContain('aus allen Gruppen');
      await click('[data-testid=remove-confirm]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracked]").length === 3', 'entfernt');
      expect(await text('[data-testid=notice]')).toBe('Nicht mehr getrackt: xX<b>RoofCamper</b>Xx');

      // Verlauf vom Server
      await click('[data-testid=tracked][data-player="900101"] [data-testid=tracked-history]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=history-week]").length === 8', 'acht Wochen');
      expect(await text('[data-testid=history-coverage]')).toMatch(/^Vom Companion-Server beobachtet seit /);
      await cdp.eval('document.querySelector("[data-testid=tracker-history]").scrollIntoView()');
      await shots(cdp, 'tracker-companion-verlauf');
      expect((await probe()).bmRequests).toBe(bmBefore);

      // Ausfall: letzter Stand mit Alter und Grund, kein Rückfall auf die eigene Liste
      expect(await cdp.eval('window.rc.probe("companion", "down")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-remote-problem]")', 'Hinweis Ausfall');
      expect(await text('[data-testid=tracker-remote-problem]')).toMatch(
        /^Der Companion-Server ist nicht erreichbar\.\s+Gezeigt wird der letzte Stand vom Server, abgerufen vor \d+ s\./,
      );
      expect(await count('[data-testid=tracked]')).toBe(3);
      // Verlauf schließen und nach oben: der Hinweis steht über der Liste
      await click('[data-testid=tracker-history] h2 button');
      await cdp.waitFor('!document.querySelector("[data-testid=tracker-history]")', 'Verlauf geschlossen');
      await cdp.eval('document.querySelector(".content").scrollTop = 0');
      await shots(cdp, 'tracker-companion-ausfall');
      expect(await cdp.eval('window.rc.probe("companion", "rejected")')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=tracker-remote-problem]")?.innerText.includes("lehnt das Geräte-Token ab")',
        'Token abgelehnt',
      );
      expect(await cdp.eval('window.rc.probe("companion", "ok")')).toBe(true);
      await cdp.waitFor('!document.querySelector("[data-testid=tracker-remote-problem]")', 'wieder erreichbar');

      // Server entfernen (mit Bestätigung): wieder die eigene Liste mit Zuordnung und Online-Liste
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-remove]")', 'Server entfernen');
      await click('[data-testid=companion-remove]');
      await click('[data-testid=companion-remove-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "nicht hinterlegt"',
        'Server entfernt',
      );
      await nav('tracker');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-mapping]")', 'eigene Ansicht');
      expect(await cdp.eval('document.querySelector("[data-testid=view-tracker]").dataset.source')).toBeUndefined();
      expect(await count('[data-testid=tracked]')).toBe(1);
      expect(await text('[data-testid=tracker-group] h2')).toContain('Gruppe „Eigene“');

      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('companion: Server hinterlegt');
      expect(logText).toContain('companion: Server entfernt');
      for (const secret of [token, wrong, 'probe.invalid']) expect(logText).not.toContain(secret);
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const state = db.select().from(rustState).all();
      db.$client.close();
      expect(state.some((r) => r.key.startsWith('desktopServer') || r.value.includes(token))).toBe(false);
    },
    120_000,
  );

  // RCP-0052: Anmeldung per Steam am unechten Companion-Server (im Speicher, ohne Fenster, ohne Netz)
  it.skipIf(!!packagedApp)(
    '[RCP-0052] Anmeldung (RCP-0060 ohne Beitrittscode), Team am Server, Gerät widerrufen, Tracker ohne Team, anderer Account, Abmelden',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      // ohne Animation: sonst entsteht das helle Bild, bevor die Ansicht angekommen ist
      const scroll = (sel: string) =>
        cdp.eval(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ behavior: "instant" })`);
      const address = 'https://probe.invalid';
      const reports = () =>
        cdp.eval<{ server: Record<string, string>; members: Record<string, string>[]; leader: string }[]>(
          'window.rc.probe("state").then((s) => s.companionReports)',
        );
      const login = async (device: string) => {
        await typeInto(cdp, '[data-testid=companion-address-input]', address);
        await typeInto(cdp, '[data-testid=companion-device-input]', device);
        await click('[data-testid=companion-login]');
      };

      // vor der Anmeldung: Adresse, Gerät (RCP-0060: kein Beitrittscode), Hinweis, was an den Server geht
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-login]")', 'Mit Steam anmelden');
      expect(await text('[data-testid=companion-state]')).toBe('nicht hinterlegt');
      expect(await count('[data-testid=companion] [data-testid=skeleton]')).toBe(0);
      expect(await text('[data-testid=companion-login]')).toBe('Mit Steam anmelden');
      expect(await count('[data-testid=companion-join-input]')).toBe(0);
      expect(await text('[data-testid=companion-login-access]')).toContain('im Team eines Nutzers');
      expect(await text('[data-testid=companion-login-hint]')).toContain(
        'die SteamIDs und Namen der Mitglieder deines Teams aus Rust+',
      );
      expect(await cdp.eval('document.querySelector("[data-testid=companion-advanced]").open')).toBe(false);
      // die übrigen Abschnitte laden noch (Höhe ändert sich): erst danach hinscrollen
      await cdp.waitFor('document.querySelectorAll("[data-testid=skeleton]").length === 0', 'Einstellungen geladen');
      await new Promise((r) => setTimeout(r, 300));
      await scroll('[data-testid=companion]');
      await shots(cdp, 'companion-vor-anmeldung');

      // Server ohne Anmeldung per Steam: Hinweis auf „Erweitert“
      expect(await cdp.eval('window.rc.probe("companion", "noSteam")')).toBe(true);
      await login('Probe-PC');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-note]")?.innerText.includes("keine Anmeldung per Steam")',
        'Hinweis ohne Steam',
      );
      expect(await cdp.eval('window.rc.probe("companion", "steam")')).toBe(true);

      // erste Anmeldung: der unechte Server lässt über das Team zu (RCP-0060), ohne Nachfrage
      await login('Probe-PC');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "angemeldet"',
        'angemeldet',
      );
      expect(await text('[data-testid=companion-note]')).toBe(
        'Angemeldet als Probe-Spieler (7656…0001), Gerät „Probe-PC“.',
      );
      expect(await text('[data-testid=companion-steam]')).toBe('Probe-Spieler (SteamID 7656…0001)');

      // Team am Server: du, Dresh (Bot des Servers, nutzt ihn), Kalle (nutzt ihn nicht)
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=companion-team-member]").length === 3 && document.querySelector("[data-testid=companion-report]")?.innerText.startsWith("vor")',
        'Team gemeldet',
      );
      expect(
        await cdp.eval(
          '[...document.querySelectorAll("[data-testid=companion-team-member]")].map((m) => m.dataset.uses + " " + m.querySelector(".sel").innerText)',
        ),
      ).toEqual(['true Probe-Spieler', 'true Dresh <b>Fumble</b>', 'false Kalle']);
      expect(await text('[data-testid=companion-team-member]:nth-child(2)')).toContain('Bot des Servers');
      expect(await count('[data-testid=companion-team] b')).toBe(0);
      expect(await text('[data-testid=companion-tracker]')).toMatch(/^freigegeben/);
      expect(await count('[data-testid=companion-device-row]')).toBe(2);
      await scroll('[data-testid=companion-team]');
      await shots(cdp, 'companion-team');
      // was an den Server ging: nur Server, SteamIDs und Namen des eigenen Teams, Leader
      const sent = await reports();
      expect(sent).toHaveLength(1);
      expect(Object.keys(sent[0]!).sort()).toEqual(['leader', 'members', 'server']);
      expect(Object.keys(sent[0]!.server).sort()).toEqual(['name', 'relay']);
      for (const m of sent[0]!.members) expect(Object.keys(m).sort()).toEqual(['name', 'steamId']);
      expect(sent[0]!.members.map((m) => m.name)).toEqual(['Probe-Spieler', 'Dresh <b>Fumble</b>', 'Kalle']);

      // anderes Gerät widerrufen (mit Bestätigung)
      await click('[data-testid=companion-device-revoke]');
      await click('[data-testid=companion-device-revoke-confirm]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=companion-device-row]").length === 1', 'widerrufen');
      expect(await text('[data-testid=companion-note]')).toBe('Gerät „Laptop“ am Companion-Server widerrufen.');

      // Tracker: Liste des aktiven Rust-Servers (RCP-0053); aus dem Team entfernt: nur noch die eigenen Einträge
      await nav('tracker');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 2', 'Liste vom Server');
      expect(await cdp.eval('window.rc.probe("companion", "kicked")')).toBe(true);
      await cdp.eval('window.rc.checkCompanion()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 1', 'nur eigene');
      expect(await count('[data-testid=tracked-owner]')).toBe(0);
      expect(await cdp.eval('window.rc.probe("companion", "team")')).toBe(true);
      await cdp.eval('window.rc.checkCompanion()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 2', 'wieder im Team');

      // Abmelden: Gerät am Server widerrufen, Token in der App gelöscht
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-logout]")', 'Abmelden');
      await click('[data-testid=companion-logout]');
      await click('[data-testid=companion-logout-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "nicht hinterlegt"',
        'abgemeldet',
      );

      // ein anderer Steam-Account als der gekoppelte: angemeldet, aber keine Team-Meldung, klare Erklärung
      expect(await cdp.eval('window.rc.probe("companion", "other")')).toBe(true);
      await login('Probe-PC');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-wrong-account]")', 'anderer Account');
      expect(await text('[data-testid=companion-wrong-account]')).toContain('Die App meldet deshalb kein Team');
      expect(await text('[data-testid=companion-steam]')).toBe('SteamID 7656…0077');
      expect(await text('[data-testid=companion-team-problem]')).toContain('anderer Steam-Account');
      await scroll('[data-testid=companion]');
      await shots(cdp, 'companion-anderer-account');
      expect(await reports()).toHaveLength(1);
      await click('[data-testid=companion-logout]');
      await click('[data-testid=companion-logout-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "nicht hinterlegt"',
        'wieder abgemeldet',
      );

      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('companion: Per Steam angemeldet');
      expect(logText).toContain('companion: Team gemeldet (3 Mitglieder)');
      expect(logText).toContain('companion: Abgemeldet');
      for (const secret of ['rc_probe-steam', 'probe.invalid']) {
        expect(logText).not.toContain(secret);
      }
      expect(logText.split('\n').filter((l) => l.includes('companion:') && /7656\d/.test(l))).toEqual([]);
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const state = db.select().from(rustState).all();
      db.$client.close();
      expect(state.some((r) => r.key.startsWith('desktopServer') || r.value.includes('rc_probe-steam'))).toBe(false);
    },
    120_000,
  );

  // RCP-0053: per Steam angemeldet gilt die Liste des aktiven Rust-Servers, mit Einträgen des Teams (unechter Server)
  it.skipIf(!!packagedApp)(
    '[RCP-0053] Liste je Rust-Server: Besitzer, Schalter, Kandidaten, SteamID am Server, Gruppen, Online-Liste, Zuordnung, Übernehmen, Team-Meldung fehlt',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const top = () => cdp.eval('document.querySelector(".content").scrollTop = 0');
      const scroll = (sel: string) =>
        cdp.eval(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ behavior: "instant" })`);
      const steamTwo = '76561190000000102';

      // eigene Liste der App (für „Lokale Liste übernehmen“), dann per Steam anmelden (Probe: ohne Fenster)
      expect(await cdp.eval('window.rc.setBmToken("probe-bm-token-0123456789").then((r) => r.ok)')).toBe(true);
      expect(await cdp.eval('window.rc.assignBmServer("9000001").then((r) => r.ok)')).toBe(true);
      await new Promise((r) => setTimeout(r, 2100));
      expect(await cdp.eval('window.rc.trackPlayer("900105", "Eigene").then((r) => r.ok)')).toBe(true);
      expect(await cdp.eval('window.rc.companionLogin("https://probe.invalid", "Probe-PC").then((r) => r.ok)')).toBe(
        true,
      );

      // Liste des aktiven Rust-Servers: Einträge von Dresh (Teammitglied, einer über Piscord) und eigene
      await nav('tracker');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 2', 'Liste vom Server');
      expect(await cdp.eval('document.querySelector("[data-testid=view-tracker]").dataset.via')).toBe('steam');
      expect(await text('[data-testid=tracker-sub]')).toMatch(/^Companion-Server · Liste dieses Rust-Servers/);
      expect(
        await cdp.eval('[...document.querySelectorAll("[data-testid=tracked-owner]")].map((b) => b.innerText)'),
      ).toEqual(['von Dresh <b>Fumble</b>', 'von Dresh <b>Fumble</b>']);
      expect(await text('[data-testid=tracked][data-player="900101"] [data-testid=tracked-origin]')).toBe(
        'über Piscord',
      );
      expect(await count('[data-testid=tracked][data-player="900103"] [data-testid=tracked-owner]')).toBe(0);
      expect(await count('[data-testid=tracker-group] b')).toBe(0);
      expect(await text('[data-testid=tracked][data-player="900101"] [data-testid=tracked-week]')).not.toBe('—');
      expect(await count('[data-testid=group-rename]')).toBe(2);
      expect(await text('[data-testid=add-steam-note]')).toContain('geht dabei an den Companion-Server');
      expect(await cdp.eval('document.querySelector("[data-testid=tracker-show-team]").checked')).toBe(true);
      // volle Online-Liste vom Server mit „Tracken“, Zuordnung mit Ändern
      await cdp.waitFor('document.querySelectorAll("[data-testid=online-player]").length === 6', 'Online-Liste');
      expect(await count('[data-testid=online-track]')).toBe(6);
      expect(await text('[data-testid=tracker-mapping] [data-testid=tracker-mapped]')).toContain('Solo/Duo');
      expect(await count('[data-testid=tracker-adopt]')).toBe(1);
      expect(await count('[data-testid=view-tracker] [data-testid=skeleton]')).toBe(0);
      await top();
      await shots(cdp, 'tracker-companion-team');

      // Schalter: nur eigene Einträge, gemerkt
      await click('[data-testid=tracker-show-team]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 1', 'nur eigene');
      expect(await text('[data-testid=tracker-hidden]')).toBe('2 ausgeblendet');
      await click('[data-testid=tracker-show-team]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 2', 'wieder alle');

      // Name mit nur Offline-Treffern: Kandidaten zur Auswahl
      await typeInto(cdp, '[data-testid=add-input]', 'sprin');
      await typeInto(cdp, '[data-testid=add-group]', 'Gäste');
      await click('[data-testid=add-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=add-candidate]").length === 1', 'Kandidat');
      expect(await text('[data-testid=add-note]')).toContain('Kandidat');
      // SteamID: der Server löst sie auf, Auswahl
      await typeInto(cdp, '[data-testid=add-input]', steamTwo);
      await click('[data-testid=add-submit]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=add-lookup]")?.dataset.via === "steamName"',
        'Kandidaten zur SteamID',
      );
      expect(await text('[data-testid=add-note]')).toContain('Steam-Namen „Hannelore“');
      await scroll('[data-testid=add-panel]');
      await shots(cdp, 'tracker-companion-kandidaten');
      await typeInto(cdp, '[data-testid=add-input]', 'sprin');
      await click('[data-testid=add-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=add-candidate]").length === 1', 'Kandidat');
      await click('[data-testid=add-pick]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 3', 'Gäste angelegt');
      expect(await text('[data-testid=notice]')).toBe('Getrackt: sprinkles (Gruppe Gäste)');
      // ohne Steam-Schlüssel am Server: klare Erklärung
      expect(await cdp.eval('window.rc.probe("companion", "noSteamKey")')).toBe(true);
      await typeInto(cdp, '[data-testid=add-input]', steamTwo);
      await click('[data-testid=add-submit]');
      await cdp.waitFor('!!document.querySelector("[data-testid=add-problem]")', 'ohne Schlüssel');
      expect(await text('[data-testid=add-problem]')).toContain('RC_STEAM_KEY');
      expect(await cdp.eval('window.rc.probe("companion", "steamKey")')).toBe(true);

      // Gruppe umbenennen und entfernen am Server
      await click('[data-testid=tracker-group][data-group="gäste"] [data-testid=group-rename]');
      await typeInto(cdp, '[data-testid=tracker-group][data-group="gäste"] [data-testid=group-name]', 'Besuch');
      await click('[data-testid=tracker-group][data-group="gäste"] [data-testid=group-rename-save]');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-group][data-group=besuch]")', 'umbenannt');
      expect(await text('[data-testid=notice]')).toBe('Gruppe Gäste heißt jetzt Besuch');
      await click('[data-testid=tracker-group][data-group=besuch] [data-testid=group-remove]');
      expect(await text('[data-testid=tracker-group][data-group=besuch]')).toContain('auch die deiner Teammitglieder');
      await click('[data-testid=tracker-group][data-group=besuch] [data-testid=group-remove-confirm]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length === 2', 'entfernt');

      // aus der Online-Liste tracken
      await click('[data-testid=online-player][data-player="900102"] [data-testid=online-track]');
      await typeInto(cdp, '[data-testid=track-group]', 'Clan Süd');
      await click('[data-testid=track-submit]');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracked][data-player=\\"900102\\"]")', 'getrackt');

      // Zuordnung ändern: Suche am Server, Treffer zuordnen
      await click('[data-testid=mapping-edit]');
      await typeInto(cdp, '[data-testid=mapping-input]', 'Trio');
      await click('[data-testid=mapping-submit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=mapping-hit]").length === 1', 'Treffer');
      await scroll('[data-testid=tracker-mapping]');
      await shots(cdp, 'tracker-companion-zuordnung');
      await click('[data-testid=mapping-hit] button');
      await cdp.waitFor(
        'document.querySelector("[data-testid=tracker-mapping] [data-testid=tracker-mapped]")?.innerText.includes("Trio")',
        'zugeordnet',
      );

      // lokale Liste übernehmen: nur BM-ID und Gruppe, Ergebnis
      await click('[data-testid=adopt-run]');
      await cdp.waitFor('!!document.querySelector("[data-testid=adopt-result]")', 'übernommen');
      expect(await text('[data-testid=adopt-result]')).toMatch(/^1 übernommen, 0 schon vorhanden, 0 fehlgeschlagen\./);
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-group][data-group=eigene]")', 'Gruppe Eigene');
      await top();
      await shots(cdp, 'tracker-companion-uebernommen');
      await click('[data-testid=adopt-close]');
      await cdp.waitFor('!document.querySelector("[data-testid=tracker-adopt]")', 'Angebot weg');

      // Team-Meldung gilt am Server nicht: Erklärung statt Liste, kein Rückfall
      expect(await cdp.eval('window.rc.probe("companion", "expired")')).toBe(true);
      await cdp.eval('window.rc.checkCompanion()');
      await cdp.waitFor('!!document.querySelector("[data-testid=tracker-remote-waiting]")', 'Team-Meldung fehlt');
      expect(await count('[data-testid=tracker-group]')).toBe(0);
      expect(await text('[data-testid=tracker-remote-waiting]')).toContain('keine gültige Team-Meldung');
      await top();
      await shots(cdp, 'tracker-companion-team-meldung');
      expect(await cdp.eval('window.rc.probe("companion", "valid")')).toBe(true);
      await cdp.eval('window.rc.checkCompanion()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=tracker-group]").length >= 2', 'Liste wieder da');

      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('companion: Lokale Liste übernommen: 1 neu, 0 vorhanden, 0 fehlgeschlagen');
      expect(logText).not.toContain(steamTwo);
      expect(logText.split('\n').filter((l) => l.includes('companion:') && /7656\d/.test(l))).toEqual([]);
    },
    120_000,
  );

  // RCP-0057: „Server einrichten“ am unechten Companion-Server: Betreiber koppelt im Probe-Fenster, Nicht-Betreiber
  it.skipIf(!!packagedApp)(
    '[RCP-0057] Server einrichten: Betreiber-Ansicht, Hinweis vor dem Fenster, Koppeln ohne echtes Facepunch, Nicht-Betreiber',
    async () => {
      const dataDir = tmp();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const scroll = (sel: string) =>
        cdp.eval(`document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ behavior: "instant" })`);
      // ohne Companion-Server kein Abschnitt
      await click('nav button[data-view=settings]');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion]")', 'Einstellungen');
      expect(await count('[data-testid=server-setup]')).toBe(0);
      // Geräte-Token von Hand (der unechte Server behandelt es wie ein Token der Kommandozeile: Betreiber)
      expect(
        await cdp.eval(
          'window.rc.setCompanion("https://probe.invalid", "rc_probe-0123456789abcdefghij").then((r) => r.ok)',
        ),
      ).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup]")?.dataset.role === "operator"',
        'Server einrichten: Betreiber',
      );
      await cdp.waitFor('document.querySelectorAll("[data-testid=server-setup-account]").length === 1', 'Accounts');
      expect(await text('[data-testid=server-setup-account]')).toContain('Dresh');
      expect(await text('[data-testid=server-setup-account]')).toContain('aus Piscord');
      // Dresh läuft in 5 Tagen ab: Hinweis mit „Erneuern“
      expect(await text('[data-testid=server-setup-expiry]')).toContain('läuft am');
      expect(await text('[data-testid=server-setup-connection]')).toContain('verbunden mit');
      expect(await count('[data-testid=server-setup-server]')).toBe(2);
      expect(await count('[data-testid=server-setup-server][data-active=true]')).toBe(1);
      await cdp.waitFor('document.querySelectorAll("[data-testid=skeleton]").length === 0', 'Einstellungen geladen');
      await new Promise((r) => setTimeout(r, 300));
      await scroll('[data-testid=server-setup]');
      await shots(cdp, 'server-einrichten-betreiber');

      // vor dem Fenster: ausdrücklicher Hinweis, was der Server danach kann
      await click('[data-testid=server-setup-link]');
      await cdp.waitFor('!!document.querySelector("[data-testid=server-setup-intro]")', 'Hinweis vor dem Fenster');
      const intro = await text('[data-testid=server-setup-intro]');
      expect(intro).toContain('Team, Alarme, Geräte, Karte');
      expect(intro).toContain('Er schaltet nichts.');
      expect(intro).toContain('speichert es nicht');
      await cdp.eval(
        'document.querySelector("[data-testid=server-setup-intro]").scrollIntoView({ behavior: "instant", block: "center" })',
      );
      await shots(cdp, 'server-einrichten-hinweis');

      // Koppeln: dasselbe Probe-Anmeldefenster wie bei der eigenen Kopplung, ohne Brücke
      await click('[data-testid=server-setup-link-go]');
      const login = await app.attach('/login');
      await login.waitFor('document.readyState === "complete"', 'Anmeldefenster geladen');
      expect(await login.eval('typeof window.rc + "," + typeof require')).toBe('undefined,undefined');
      await login.waitFor('!!document.querySelector("#login")', 'Probe-Anmeldeseite');
      await login.eval('document.querySelector("#login").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup-note]")?.innerText.includes("gekoppelt")',
        'gekoppelt',
      );
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=server-setup-account]").length === 2',
        'zwei Accounts',
      );
      expect(await cdp.eval('window.rc.probe("state").then((s) => s.companionSetup)')).toEqual({
        links: 1,
        allCodes: true,
        sawToken: false,
        botCodes: 0,
        extraFields: 0,
      });
      // aktiven Server wechseln: die App sagt, was das bewirkt
      await click('[data-testid=server-setup-activate]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup-note]")?.innerText.includes("Piscord zeigt jetzt")',
        'Server gewechselt',
      );

      // Nicht-Betreiber: nur der Hinweis
      expect(await cdp.eval('window.rc.probe("companion", "noOperator")')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup]")?.dataset.role === "notOperator"',
        'Nicht-Betreiber',
      );
      expect(await text('[data-testid=server-setup-not-operator]')).toContain('richtet ein Betreiber ein');
      expect(await count('[data-testid=server-setup-link]')).toBe(0);
      await scroll('[data-testid=server-setup]');
      await shots(cdp, 'server-einrichten-nicht-betreiber');

      // Code und eigenes Token nirgends in der App
      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('companion: Server einrichten: Rust+-Account gekoppelt');
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const state = JSON.stringify(db.select().from(rustState).all());
      db.$client.close();
      for (const t of [logText, state]) {
        expect(t).not.toContain('probe-code-0123456789-abcdef');
        expect(t).not.toContain('#code=');
      }
    },
    120_000,
  );

  // RCP-0059: Abschnitt „Piscord“ am unechten Companion-Server: Schalter, Bot-Code (abgelehnt, eingelöst), Automatik
  // mit Hinweis, Haupt-Account erst bei zwei Accounts, ohne Piscord-Adresse, älterer Server
  it.skipIf(!!packagedApp)(
    '[RCP-0059] Piscord: Schalter, Bot-Code, Automatik, Haupt-Account nur bei mehreren Accounts, ohne Adresse, älterer Server',
    async () => {
      const dataDir = tmp();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const center = (sel: string) =>
        cdp.eval(
          `document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ behavior: "instant", block: "center" })`,
        );
      const note = (part: string, what: string) =>
        cdp.waitFor(
          `document.querySelector("[data-testid=server-setup-note]")?.innerText.includes(${JSON.stringify(part)})`,
          what,
        );
      const WRONG = 'probe-falscher-bot-code-2026';
      const RIGHT = 'probe-bot-code-2026';
      await click('nav button[data-view=settings]');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion]")', 'Einstellungen');
      expect(
        await cdp.eval(
          'window.rc.setCompanion("https://probe.invalid", "rc_probe-0123456789abcdefghij").then((r) => r.ok)',
        ),
      ).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup]")?.dataset.piscord === "yes"',
        'Piscord: Betreiber',
      );
      expect(await text('[data-testid=server-setup] h2')).toBe('Piscord');
      await cdp.waitFor('document.querySelectorAll("[data-testid=server-setup-account]").length === 1', 'Accounts');
      expect(await text('[data-testid=piscord-status]')).toMatch(/^verbunden seit/);
      expect(
        await cdp.eval('document.querySelector("[data-testid=piscord-toggle]").getAttribute("aria-checked")'),
      ).toBe('true');
      expect(await text('[data-testid=server-setup-account-why]')).toContain('Nur für die Anzeige in Piscord nötig');
      // ein Account: kein Haupt-Account in der Oberfläche
      expect(await count('[data-testid=server-setup-main]')).toBe(0);
      expect(await text('[data-testid=server-setup-accounts]')).not.toContain('Haupt-Account');
      expect(await cdp.eval('document.querySelector("[data-testid=server-setup-auto]").dataset.enabled')).toBe('true');
      expect(await text('[data-testid=server-setup-auto-last]')).toContain('Zuletzt automatisch gewechselt');
      expect(await text('[data-testid=piscord-code-hint]')).toContain('unter Bots');
      await cdp.waitFor('document.querySelectorAll("[data-testid=skeleton]").length === 0', 'Einstellungen geladen');
      await new Promise((r) => setTimeout(r, 300));
      await center('[data-testid=server-setup]');
      await cdp.eval('document.querySelector("[data-testid=server-setup]").scrollIntoView({ behavior: "instant" })');
      await shots(cdp, 'piscord-betreiber');

      // aus und wieder an
      await click('[data-testid=piscord-toggle]');
      await note('Piscord ist aus', 'aus');
      await cdp.waitFor('document.querySelector("[data-testid=piscord-status]")?.innerText === "aus"', 'Stand aus');
      await click('[data-testid=piscord-toggle]');
      await note('Piscord ist an', 'an');

      // Bot ohne Identität: Code nötig; falscher Code abgelehnt, richtiger eingelöst, das Feld ist danach leer
      expect(await cdp.eval('window.rc.probe("companion", "piscordNoIdentity")')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=piscord-link]")?.dataset.status === "needs_code"',
        'Bot-Code nötig',
      );
      expect(await text('[data-testid=piscord-status]')).toContain('Bot-Code nötig');
      await typeInto(cdp, '[data-testid=piscord-code]', WRONG);
      await click('[data-testid=piscord-code-save]');
      await note('abgelehnt', 'Code abgelehnt');
      expect(await cdp.eval('document.querySelector("[data-testid=piscord-code]").value')).toBe('');
      await center('[data-testid=piscord-link]');
      await shots(cdp, 'piscord-code-abgelehnt');
      await typeInto(cdp, '[data-testid=piscord-code]', RIGHT);
      await click('[data-testid=piscord-code-save]');
      await note('Bot-Code eingelöst', 'Code eingelöst');
      expect(await cdp.eval('document.querySelector("[data-testid=piscord-code]").value')).toBe('');
      await cdp.waitFor(
        'document.querySelector("[data-testid=piscord-link]")?.dataset.status === "connected"',
        'verbunden',
      );
      expect(await cdp.eval('window.rc.probe("state").then((s) => s.companionSetup.botCodes)')).toBe(2);

      // Automatik: Hinweis, wenn der Haupt-Account auf einem Server ohne Kopplung spielt; aus und an
      expect(await cdp.eval('window.rc.probe("companion", "autoHint")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=server-setup-auto-hint]")', 'Hinweis der Automatik');
      expect(await text('[data-testid=server-setup-auto-hint]')).toContain('Pair with Server');
      await center('[data-testid=server-setup-auto]');
      await shots(cdp, 'piscord-automatik');
      await click('[data-testid=server-setup-auto-toggle]');
      await note('Automatik aus', 'Automatik aus');
      expect(await cdp.eval('document.querySelector("[data-testid=server-setup-auto]").dataset.enabled')).toBe('false');
      expect(await count('[data-testid=server-setup-auto-hint]')).toBe(0);
      await click('[data-testid=server-setup-auto-toggle]');
      await note('folgt jetzt dem Haupt-Account', 'Automatik an');

      // zweiter Account: jetzt erscheint der Haupt-Account
      await click('[data-testid=server-setup-link]');
      await cdp.waitFor('!!document.querySelector("[data-testid=server-setup-intro]")', 'Hinweis vor dem Fenster');
      await click('[data-testid=server-setup-link-go]');
      const login = await app.attach('/login');
      await login.waitFor('!!document.querySelector("#login")', 'Probe-Anmeldeseite');
      await login.eval('document.querySelector("#login").click()');
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=server-setup-account]").length === 2',
        'zwei Accounts',
      );
      await cdp.waitFor('document.querySelectorAll("[data-testid=server-setup-main]").length === 1', 'Haupt-Account');
      expect(await text('[data-testid=server-setup-accounts]')).toContain('Haupt-Account');
      expect(await count('[data-testid=server-setup-main-hint]')).toBe(1);
      await center('[data-testid=server-setup-accounts]');
      await shots(cdp, 'piscord-zwei-accounts');

      // ohne Piscord-Adresse auf dem Host: Hinweis, Schalter gesperrt, kein Code-Feld
      expect(await cdp.eval('window.rc.probe("companion", "piscordUnavailable")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=piscord-unavailable]")', 'ohne Adresse');
      expect(await text('[data-testid=piscord-unavailable]')).toContain('RC_PISCORD_URL');
      expect(await cdp.eval('document.querySelector("[data-testid=piscord-toggle]").disabled')).toBe(true);
      expect(await count('[data-testid=piscord-code]')).toBe(0);
      await center('[data-testid=piscord-link]');
      await shots(cdp, 'piscord-ohne-adresse');

      // älterer Server ohne Schalter: wie RCP-0057 „Server einrichten“
      expect(await cdp.eval('window.rc.probe("companion", "piscordAvailable")')).toBe(true);
      expect(await cdp.eval('window.rc.probe("companion", "piscordOld")')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup]")?.dataset.piscord === "old"',
        'älterer Server',
      );
      expect(await text('[data-testid=server-setup] h2')).toBe('Server einrichten');
      expect(await count('[data-testid=piscord-link]')).toBe(0);
      await cdp.eval('document.querySelector("[data-testid=server-setup]").scrollIntoView({ behavior: "instant" })');
      await shots(cdp, 'piscord-alter-server');

      // die Bot-Codes stehen nirgends in der App
      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('companion: Piscord: Bot-Code eingelöst');
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const state = JSON.stringify(db.select().from(rustState).all());
      db.$client.close();
      for (const t of [logText, state]) {
        expect(t).not.toContain(WRONG);
        expect(t).not.toContain(RIGHT);
      }
    },
    120_000,
  );

  // RCP-0060: Zulassung über das Team (unechter Server): „Kein Zugang“ samt erneuter Anmeldung, Angebot für Betreiber
  // mit einem Klick ins Facepunch-Fenster, „Erneuern“ erneuert den Account am Server im selben Zug, älterer Server,
  // geteilte Sitzung geleert beim Abmelden und bei „Kopplung entfernen“
  it.skipIf(!!packagedApp)(
    '[RCP-0060] Kein Zugang, Angebot für Betreiber, Erneuern mit dem Server, älterer Server, Sitzung geleert',
    async () => {
      const dataDir = tmp();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const scroll = (sel: string) =>
        cdp.eval(
          `document.querySelector(${JSON.stringify(sel)}).scrollIntoView({ behavior: "instant", block: "center" })`,
        );
      const probeState = <T>(key: string) => cdp.eval<T>(`window.rc.probe("state").then((s) => s.${key})`);
      /** Probe-Anmeldefenster (Facepunch) abwarten und „anmelden“ */
      const facepunch = async () => {
        await cdp.waitFor(
          'Promise.all([window.rc.state(), window.rc.serverSetup()]).then(([a, s]) => a.linking || s.busy === "window")',
          'Fenster offen',
        );
        const login = await app.attach('/login');
        await login.waitFor('!!document.querySelector("#login")', 'Probe-Anmeldeseite');
        expect(await login.eval('typeof window.rc + "," + typeof require')).toBe('undefined,undefined');
        await login.eval('document.querySelector("#login").click()');
      };
      const login = async () => {
        await typeInto(cdp, '[data-testid=companion-address-input]', 'https://probe.invalid');
        await typeInto(cdp, '[data-testid=companion-device-input]', 'Probe-PC');
        await click('[data-testid=companion-login]');
      };

      await click('nav button[data-view=settings]');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-login]")', 'Mit Steam anmelden');
      expect(await count('[data-testid=companion-join-input]')).toBe(0);

      // nicht im Team eines Nutzers: „Kein Zugang“ mit Erklärung und „Erneut anmelden“
      expect(await cdp.eval('window.rc.probe("companion", "noAccess")')).toBe(true);
      await login();
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-no-access]")', 'Kein Zugang');
      expect(await text('[data-testid=companion-no-access-text]')).toBe(
        'Du bist im Spiel nicht im Team eines Nutzers dieses Companion-Servers. Lass dich im Spiel ins Team einladen und melde dich dann erneut an.',
      );
      expect(await text('[data-testid=companion-state]')).toBe('nicht hinterlegt');
      await cdp.waitFor('document.querySelectorAll("[data-testid=skeleton]").length === 0', 'Einstellungen geladen');
      await new Promise((r) => setTimeout(r, 300));
      await scroll('[data-testid=companion-no-access]');
      await shots(cdp, 'companion-kein-zugang');
      // im Spiel eingeladen: erneut anmelden
      expect(await cdp.eval('window.rc.probe("companion", "access")')).toBe(true);
      await click('[data-testid=companion-no-access-retry]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "angemeldet"',
        'angemeldet',
      );
      expect(await count('[data-testid=companion-no-access]')).toBe(0);

      // Betreiber, am Server kein gültiger Rust+-Account: Angebot unter „Rust+-Account“ und im Abschnitt „Piscord“
      expect(await cdp.eval('window.rc.probe("companion", "setupEmpty")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=server-setup-offer]")', 'Angebot (Piscord)');
      await cdp.waitFor('!!document.querySelector("[data-testid=account-server-offer]")', 'Angebot (Rust+-Account)');
      expect(await text('[data-testid=server-setup-offer]')).toContain('er schaltet nichts');
      await scroll('[data-testid=account-server-offer]');
      await shots(cdp, 'betreiber-angebot');
      // ein Klick: direkt das Facepunch-Fenster (kein Hinweis-Dialog dazwischen)
      await click('[data-testid=account-server-offer] [data-testid=server-setup-offer-go]');
      expect(await count('[data-testid=server-setup-intro]')).toBe(0);
      await facepunch();
      await cdp.waitFor('!document.querySelector("[data-testid=server-setup-offer]")', 'Angebot erledigt');
      expect(await text('[data-testid=account-server-offer-note]')).toContain('gekoppelt');
      expect(await probeState<number>('companionSetup.links')).toBe(1);

      // „Erneuern“: eigene Kopplung, danach im selben Zug der Account am Server (ohne weitere Rückfrage)
      await cdp.eval('document.querySelector(".content").scrollTop = 0');
      await click('[data-testid=account-link]');
      await facepunch();
      await cdp.waitFor('window.rc.serverSetup().then((s) => s.busy === "window")', 'zweites Fenster');
      await facepunch();
      await cdp.waitFor(
        'document.querySelector("[data-testid=notice]")?.innerText.includes("am Companion-Server erneuert")',
        'beide erneuert',
      );
      expect(await text('[data-testid=notice]')).toMatch(
        /^Gekoppelt: Probe-Spieler, gültig bis .*Probe-Spieler ist am Companion-Server erneuert/,
      );
      expect(await probeState<number>('companionSetup.links')).toBe(2);
      expect(await probeState<boolean>('companionSetup.sawToken')).toBe(false);
      await shots(cdp, 'erneuern-mit-server');

      // Abmelden leert die geteilte Sitzung der Anmeldefenster; älterer Server: fester Hinweis, kein Feld
      const before = await probeState<number>('loginSessionClears');
      await click('[data-testid=companion-logout]');
      await click('[data-testid=companion-logout-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-state]")?.innerText === "nicht hinterlegt"',
        'abgemeldet',
      );
      expect(await probeState<number>('loginSessionClears')).toBe(before + 1);
      expect(await cdp.eval('window.rc.probe("companion", "other")')).toBe(true);
      expect(await cdp.eval('window.rc.probe("companion", "oldServer")')).toBe(true);
      await login();
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-old-server]")', 'älterer Server');
      expect(await text('[data-testid=companion-old-server]')).toContain(
        'Dieser Companion-Server ist älter und verlangt einen Beitrittscode; aktualisiere den Server.',
      );
      expect(await count('[data-testid=companion-join-input], [data-testid=companion-join-code]')).toBe(0);
      await scroll('[data-testid=companion-old-server]');
      await shots(cdp, 'companion-alter-server');
      expect(await probeState<number>('companionSetup.extraFields')).toBe(0);

      // „Kopplung entfernen“ leert sie ebenfalls
      await cdp.eval('document.querySelector(".content").scrollTop = 0');
      await click('[data-testid=unlink]');
      await click('[data-testid=unlink-confirm]');
      await cdp.waitFor('window.rc.state().then((s) => s.account === null)', 'entfernt');
      expect(await probeState<number>('loginSessionClears')).toBe(before + 2);

      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(logText).toContain('companion: Anmeldung: kein Zugang (nicht im Team)');
      expect(logText).toContain('companion: Anmeldung: älterer Server verlangt einen Beitrittscode');
      expect(logText).toContain('companion: Server einrichten: Rust+-Account erneuert');
      for (const t of ['probe-code-0123456789-abcdef', '#code=', 'rc_probe-steam']) expect(logText).not.toContain(t);
    },
    120_000,
  );

  // RCP-0058: Einrichtungs-Assistent beim ersten Start ohne Kopplung; Weg „Ich betreibe den Server“ ganz gegen die
  // Probe-Daten (Kopplung, Companion-Server ohne Beitrittscode, Server einrichten, Rust-Client übersprungen),
  // danach „Einrichtung erneut durchgehen“; in einem zweiten Datenordner „Später“
  it.skipIf(!!packagedApp)(
    '[RCP-0058] Einrichtungs-Assistent: erscheint ohne Kopplung, Weg „Betreiber“, „Später“, erneut durchgehen',
    async () => {
      const open = async (dataDir: string) => {
        const app = await launchDesktop({
          display: display?.display,
          dataDir,
          env: { RC_DESKTOP_FAKE: '1' },
          onboarding: true,
        });
        apps.push(app);
        return app;
      };
      const dataDir = tmp();
      const app = await open(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const step = () => cdp.eval<string>('document.querySelector("[data-testid=onboarding]")?.dataset.step ?? ""');
      const status = () => text('[data-testid=onboarding-step-status]');
      const next = () => click('[data-testid=onboarding-next]');
      const W = '[data-testid=onboarding] ';

      // erster Start ohne Kopplung: der Assistent liegt über der Ansicht „Server“
      await cdp.waitFor('!!document.querySelector("[data-testid=onboarding]")', 'Assistent erscheint');
      expect(await step()).toBe('path');
      expect(await cdp.eval('!!document.querySelector("[data-testid=view-servers]")')).toBe(true);
      expect(await cdp.eval('document.querySelector("[data-testid=onboarding-next]").disabled')).toBe(true);
      expect(await cdp.eval('window.rc.onboarding()')).toEqual({ path: null, status: 'open', auto: true });
      expect(
        await cdp.eval('[...document.querySelectorAll("[role=radio]")].map((b) => b.innerText.split("\\n")[0])'),
      ).toEqual(['Nur für mich', 'Mit meinem Team', 'Ich betreibe den Server']);
      await shots(cdp, 'einrichtung-weg');

      // Weg wählen: die Schrittfolge passt sich an, die Wahl ist sofort gemerkt
      await click('[data-testid=onboarding-path-operator]');
      await cdp.waitFor('window.rc.onboarding().then((o) => o.path === "operator")', 'Weg gemerkt');
      expect(
        await cdp.eval('[...document.querySelectorAll("[data-testid=onboarding-step]")].map((e) => e.dataset.step)'),
      ).toEqual(['path', 'link', 'companion', 'serverSetup', 'client', 'summary']);
      await next();

      // Schritt 1: Rust+-Account koppeln (gestellte Anmeldung), Hinweis aufs Koppeln im Spiel
      await cdp.waitFor('document.querySelector("[data-testid=onboarding]").dataset.step === "link"', 'Koppeln');
      expect(await status()).toBe('Stand: nicht gekoppelt');
      expect(await text('[data-testid=onboarding-pair-hint]')).toContain('Esc → Rust+ → „Pair with Server“');
      expect(await cdp.eval('document.querySelector("[data-testid=onboarding-next]").dataset.skip')).toBe('true');
      await shots(cdp, 'einrichtung-koppeln');
      await click(`${W}[data-testid=account-link]`);
      const login = await app.attach('/login');
      await login.waitFor('!!document.querySelector("#login")', 'Probe-Anmeldeseite');
      await login.eval('document.querySelector("#login").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=onboarding-step-status]")?.innerText.includes("1 Server")',
        'gekoppelt, Server aus dem Push',
        20_000,
      );
      expect(await status()).toBe('Erledigt: gekoppelt als Probe-Spieler, 1 Server');
      expect(await text(`${W}[data-testid=notice]`)).toMatch(/^Gekoppelt: Probe-Spieler/);
      // mit Kopplung zeigt er sich nicht mehr von selbst; offen bleibt er trotzdem, bis der Nutzer ihn schließt
      expect(await cdp.eval('window.rc.onboarding().then((o) => o.auto)')).toBe(false);
      expect(await cdp.eval('document.querySelector("[data-testid=onboarding-next]").innerText')).toBe('Weiter');
      await next();

      // Schritt 2: Companion-Server, Anmeldung per Steam ohne Beitrittscode (RCP-0060; derselbe Baustein wie in den
      // Einstellungen)
      await cdp.waitFor(`!!document.querySelector("${W}[data-testid=companion-login]")`, 'Companion-Server');
      expect(await step()).toBe('companion');
      expect(await status()).toBe('Stand: nicht eingerichtet');
      expect(await text('[data-testid=onboarding-companion-data]')).toContain('Nie: dein Rust+-Token');
      // kompakt: ohne Geräte, Team, Basen und „Erweitert“
      expect(await cdp.eval(`!!document.querySelector("${W}[data-testid=companion-advanced]")`)).toBe(false);
      await typeInto(cdp, `${W}[data-testid=companion-address-input]`, 'https://probe.invalid');
      await typeInto(cdp, `${W}[data-testid=companion-device-input]`, 'Probe-PC');
      await shots(cdp, 'einrichtung-companion');
      expect(await cdp.eval(`document.querySelectorAll("${W}[data-testid=companion-join-input]").length`)).toBe(0);
      await click(`${W}[data-testid=companion-login]`);
      await cdp.waitFor(
        'document.querySelector("[data-testid=onboarding-step-status]")?.innerText.startsWith("Erledigt: angemeldet")',
        'angemeldet',
      );
      expect(await status()).toContain('https://probe.invalid');
      expect(await cdp.eval(`!!document.querySelector("${W}[data-testid=companion-devices]")`)).toBe(false);
      await next();

      // Schritt 3: Piscord (RCP-0059; Betreiber: Bot verbunden, Dresh gekoppelt, aktiver Server da)
      await cdp.waitFor(
        'document.querySelector("[data-testid=server-setup]")?.dataset.role === "operator"',
        'Piscord: Betreiber',
        40_000,
      );
      expect(await text('[data-testid=onboarding-step][data-step=serverSetup]')).toContain('Piscord');
      expect(await text('[data-testid=server-setup] h2')).toBe('Piscord');
      expect(await step()).toBe('serverSetup');
      expect(await text('[data-testid=onboarding-operator-hint]')).toContain('user operator <SteamID>');
      expect(await text('[data-testid=onboarding-operator-hint]')).toContain('RC_API_OPERATORS');
      await cdp.waitFor(
        'document.querySelector("[data-testid=onboarding-step-status]")?.innerText.startsWith("Erledigt: Piscord verbunden")',
        'eingerichtet',
      );
      await cdp.waitFor('document.querySelectorAll("[data-testid=skeleton]").length === 0', 'geladen');
      await shots(cdp, 'einrichtung-server');
      // kein Betreiber: der Schritt erklärt das und lässt sich überspringen
      expect(await cdp.eval('window.rc.probe("companion", "noOperator")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=onboarding-not-operator]")', 'kein Betreiber', 40_000);
      expect(await text('[data-testid=onboarding-not-operator]')).toContain('kein Betreiber');
      expect(await cdp.eval('document.querySelector("[data-testid=onboarding-next]").innerText')).toBe('Überspringen');
      await shots(cdp, 'einrichtung-nicht-betreiber');
      expect(await cdp.eval('window.rc.probe("companion", "operator")')).toBe(true);
      await cdp.waitFor(
        'document.querySelector("[data-testid=onboarding-step-status]")?.innerText.startsWith("Erledigt: Piscord verbunden")',
        'wieder Betreiber',
        40_000,
      );
      await next();

      // Schritt 4: Rust-Client nur angeboten (Standard aus), hier übersprungen
      await cdp.waitFor(
        `!!document.querySelector("${W}[data-testid=rustclient] [data-testid=setting-autoServer]")`,
        'Rust-Client',
      );
      expect(await step()).toBe('client');
      expect(await status()).toBe('Stand: aus (Standard)');
      expect(
        await cdp.eval(`document.querySelector("${W}[data-testid=setting-autoServer]").getAttribute("aria-checked")`),
      ).toBe('false');
      await shots(cdp, 'einrichtung-client');
      expect(await cdp.eval('document.querySelector("[data-testid=onboarding-next]").dataset.skip')).toBe('true');
      await next();

      // Zusammenfassung aus dem echten Stand
      await cdp.waitFor('!!document.querySelector("[data-testid=onboarding-summary]")', 'Zusammenfassung');
      const rows = await cdp.eval<[string, string][]>(
        '[...document.querySelectorAll("[data-testid=onboarding-summary-row]")].map((r) => [r.dataset.step, r.dataset.done])',
      );
      expect(rows).toEqual([
        ['link', 'true'],
        ['companion', 'true'],
        ['serverSetup', 'true'],
        ['client', 'false'],
      ]);
      expect(await text('[data-testid=onboarding-summary-row][data-step=client]')).toContain('übersprungen');
      await shots(cdp, 'einrichtung-zusammenfassung');
      await click('[data-testid=onboarding-finish]');
      await cdp.waitFor('!document.querySelector("[data-testid=onboarding]")', 'geschlossen');
      expect(await cdp.eval('window.rc.onboarding()')).toEqual({ path: 'operator', status: 'finished', auto: false });
      // die Einrichtung blieb beim Durchgehen unberührt: nichts davon stand in seinem Zustand
      expect(await cdp.eval('window.rc.autoServer().then((a) => a.enabled)')).toBe(false);

      // „Einrichtung erneut durchgehen“: Weg vorgewählt, Erledigtes als erledigt, nichts zurückgesetzt
      await click('nav button[data-view=settings]');
      await cdp.waitFor('!!document.querySelector("[data-testid=onboarding-restart]")', 'Einstellungen');
      await shots(cdp, 'einrichtung-einstellungen');
      await click('[data-testid=onboarding-restart]');
      await cdp.waitFor('!!document.querySelector("[data-testid=onboarding]")', 'erneut geöffnet');
      expect(await cdp.eval('document.querySelector("[data-testid=onboarding]").dataset.path')).toBe('operator');
      expect(
        await cdp.eval('document.querySelector("[data-testid=onboarding-path-operator]").getAttribute("aria-checked")'),
      ).toBe('true');
      await cdp.waitFor(
        'document.querySelector("[data-testid=onboarding-step][data-step=companion]")?.dataset.done === "true"',
        'Companion-Server als erledigt',
      );
      expect(
        await cdp.eval('document.querySelector("[data-testid=onboarding-step][data-step=link]").dataset.done'),
      ).toBe('true');
      await next();
      await cdp.waitFor('document.querySelector("[data-testid=onboarding]").dataset.step === "link"', 'Koppeln');
      expect(await status()).toBe('Erledigt: gekoppelt als Probe-Spieler, 1 Server');
      // „Später“ beim erneuten Durchgang: bleibt beendet, Kopplung und Anmeldung bleiben
      await click('[data-testid=onboarding-later]');
      await cdp.waitFor('!document.querySelector("[data-testid=onboarding]")', 'geschlossen');
      expect(await cdp.eval('window.rc.onboarding().then((o) => o.status)')).toBe('finished');
      expect(await cdp.eval('window.rc.state().then((s) => s.account?.steamName)')).toBe('Probe-Spieler');
      expect(await cdp.eval('window.rc.companion().then((c) => c.account?.via)')).toBe('steam');
      // RCP-0060: die App hat beim Token-Abruf nur `state`, `verifier`, `device` geschickt (kein Beitrittscode)
      expect(await cdp.eval('window.rc.probe("state").then((s) => s.companionSetup.extraFields)')).toBe(0);
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      const stored = db.select().from(rustState).all();
      db.$client.close();
      expect(stored.find((r) => r.key === 'desktopOnboarding')?.value).toBe(
        '{"v":1,"path":"operator","status":"finished"}',
      );

      // zweiter Datenordner: Weg „Nur für mich“ bis zu den eigenen Token, dann „Später“; nach dem Neustart zeigt er
      // sich nicht mehr
      const other = tmp();
      const first = await open(other);
      const c2 = first.cdp;
      await c2.waitFor('!!document.querySelector("[data-testid=onboarding]")', 'Assistent erscheint');
      await c2.eval('document.querySelector("[data-testid=onboarding-path-solo]").click()');
      await c2.eval('document.querySelector("[data-testid=onboarding-next]").click()');
      await c2.waitFor('document.querySelector("[data-testid=onboarding]").dataset.step === "link"', 'Koppeln');
      await c2.eval('document.querySelector("[data-testid=onboarding-next]").click()');
      await c2.waitFor(
        '!!document.querySelector("[data-testid=onboarding] [data-testid=bm-token]") && !!document.querySelector("[data-testid=onboarding] [data-testid=steam-key]")',
        'Token für den Tracker',
      );
      expect(await c2.eval('document.querySelector("[data-testid=onboarding]").dataset.step')).toBe('tokens');
      await c2.waitFor(
        'document.querySelector("[data-testid=onboarding-step-status]")?.innerText === "Stand: kein Battlemetrics-Token, kein Steam-Schlüssel"',
        'Stand der Token',
      );
      await c2.waitFor('document.querySelectorAll("[data-testid=skeleton]").length === 0', 'geladen');
      await shots(c2, 'einrichtung-tracker');
      await c2.eval('document.querySelector("[data-testid=onboarding-later]").click()');
      await c2.waitFor('!document.querySelector("[data-testid=onboarding]")', 'Später');
      expect(await c2.eval('window.rc.onboarding()')).toEqual({ path: 'solo', status: 'skipped', auto: false });
      await first.stop();
      const second = await open(other);
      await second.cdp.waitFor('!!document.querySelector("[data-testid=view-servers]")', 'Ansicht Server');
      await new Promise((r) => setTimeout(r, 1_000));
      expect(await second.cdp.eval('!!document.querySelector("[data-testid=onboarding]")')).toBe(false);
    },
    180_000,
  );

  // RCP-0054: Team-Einträge der Karte am unechten Companion-Server (Dresh teilt zwei Einträge)
  it.skipIf(!!packagedApp)(
    '[RCP-0054] Team-Einträge: fremde mit Besitzer, Standard „Team“, Wechsel der Sichtbarkeit, Ebene, ohne Verbindung',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const owners = () =>
        cdp.eval<string[]>(
          '[...document.querySelectorAll("[data-testid=map-item]")].map((e) => (e.dataset.owner ?? "lokal") + ":" + e.querySelector(".nm")?.innerText?.trim() ?? e.innerText.trim())',
        );
      const items = () =>
        cdp.eval<{ id: number; name: string; owner: string | null | undefined }[]>(
          'window.rc.map().then((m) => m.items.map((i) => ({ id: i.id, name: i.name, owner: i.team ? i.team.owner : undefined })))',
        );

      // vorher: ohne Anmeldung keine Wahl der Sichtbarkeit (wie bisher)
      expect(await cdp.eval('window.rc.map().then((m) => m.shared)')).toBeNull();
      // per Steam anmelden (RCP-0060: ohne Beitrittscode), Team gemeldet
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-login]")', 'Mit Steam anmelden');
      await typeInto(cdp, '[data-testid=companion-address-input]', 'https://probe.invalid');
      await typeInto(cdp, '[data-testid=companion-device-input]', 'Probe-PC');
      await click('[data-testid=companion-login]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-report]")?.innerText.startsWith("vor")',
        'Team gemeldet',
      );

      // Karte: Dreshs Marker und Zone mit seinem Namen
      await nav('map');
      await cdp.waitFor('document.querySelector("[data-testid=map-image]")?.dataset.loaded === "true"', 'Kartenbild');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 2', 'Team-Einträge');
      expect((await items()).map((i) => `${i.owner}:${i.name}`)).toEqual([
        'Dresh <b>Fumble</b>:Dreshs Kiste',
        'Dresh <b>Fumble</b>:Gefahr Ost',
      ]);
      expect(
        await cdp.eval('[...document.querySelectorAll("[data-testid=map-item] .by")].map((e) => e.innerText.trim())'),
      ).toEqual(['Dresh <b>Fumble</b>', '· Dresh <b>Fumble</b>']);
      expect(await count('[data-testid=map-box] b')).toBe(0);
      expect(await count('[data-testid=map-shared-status]')).toBe(0);

      // neuer Marker: Standard „Team“
      const box = await cdp.eval<{ x: number; y: number }>(`(() => {
        const r = document.querySelector("[data-testid=map-box]").getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await click('[data-testid=map-new]');
      await cdp.click(box.x - 80, box.y + 60);
      await cdp.waitFor('!!document.querySelector("[data-testid=map-editor]")', 'Formular');
      expect(
        await cdp.eval('document.querySelector("[data-testid=map-item-vis-team]").getAttribute("aria-checked")'),
      ).toBe('true');
      await typeInto(cdp, '[data-testid=map-item-name]', 'Treffpunkt');
      await typeInto(cdp, '[data-testid=map-item-note]', 'nach dem Raid');
      await shots(cdp, 'karte-team-editor');
      await click('[data-testid=map-item-save]');
      await cdp.waitFor('!document.querySelector("[data-testid=map-editor]")', 'gespeichert');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 3', 'eigener Team-Eintrag');
      const own = (await items()).find((i) => i.name === 'Treffpunkt')!;
      expect(own.id).toBeLessThan(0);
      expect(own.owner).toBeNull();

      // Team → nur ich über das Formular, dann wieder ins Team (Brücke)
      await cdp.eval(
        `[...document.querySelectorAll("[data-testid=map-item-row]")].find((r) => r.innerText.includes("Treffpunkt")).click()`,
      );
      await cdp.waitFor('document.querySelector("[data-testid=map-item-name]")?.value === "Treffpunkt"', 'Formular');
      await click('[data-testid=map-item-vis-own]');
      await click('[data-testid=map-item-save]');
      await cdp.waitFor('!document.querySelector("[data-testid=map-editor]")', 'gespeichert');
      await cdp.waitFor(
        'window.rc.map().then((m) => m.items.some((i) => i.name === "Treffpunkt" && i.id > 0 && !i.team))',
        'lokal',
      );
      const ctx = await cdp.eval<string>(
        'window.rc.map().then((m) => JSON.stringify({ relayId: m.relayId, wipe: m.map.wipe }))',
      );
      const local = (await items()).find((i) => i.name === 'Treffpunkt')!;
      const input = await cdp.eval<string>(
        `window.rc.map().then((m) => { const i = m.items.find((x) => x.id === ${local.id}); return JSON.stringify({ kind: i.kind, name: i.name, note: i.note, color: i.color, icon: i.icon, x: i.x, y: i.y, x2: i.x2, y2: i.y2, radius: i.radius, visibility: "team" }); })`,
      );
      expect(
        await cdp.eval(`window.rc.saveMapItem(${ctx}, ${local.id}, ${input}).then((r) => r.ok && r.item.id < 0)`),
      ).toBe(true);
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=map-item][data-owner=self]").length === 1',
        'wieder Team',
      );

      // fremder Eintrag im Formular: Besitzer, „Nur ich“ gesperrt
      await cdp.eval(
        `[...document.querySelectorAll("[data-testid=map-item-row]")].find((r) => r.innerText.includes("Dreshs Kiste")).click()`,
      );
      await cdp.waitFor('!!document.querySelector("[data-testid=map-item-owner]")', 'Besitzer');
      expect(await text('[data-testid=map-item-owner]')).toBe('von Dresh <b>Fumble</b>');
      expect(await cdp.eval('document.querySelector("[data-testid=map-item-vis-own]").disabled')).toBe(true);
      expect(await text('[data-testid=map-item-vis-text]')).toContain('Gehört Dresh <b>Fumble</b>');
      await cdp.key('Escape', 27);
      await cdp.waitFor('!document.querySelector("[data-testid=map-editor]")', 'geschlossen');
      await shots(cdp, 'karte-team');

      // Ebene „Einträge von Teammitgliedern“ aus: nur noch eigene, gemerkt
      await click('[data-testid=map-layer-shared]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 1', 'Ebene aus');
      expect(await owners()).toEqual(['self:Treffpunkt']);
      expect(await count('[data-testid=map-item-row]')).toBe(1);
      expect(await cdp.eval('window.rc.map().then((m) => m.layers.shared)')).toBe(false);
      await shots(cdp, 'karte-team-ebene-aus');
      await click('[data-testid=map-layer-shared]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 3', 'Ebene an');

      // Companion-Server nicht erreichbar: letzter Stand, gekennzeichnet, nur lesen
      expect(await cdp.eval('window.rc.probe("companion", "down")')).toBe(true);
      const dresh = (await items()).find((i) => i.name === 'Dreshs Kiste')!;
      const dreshInput = await cdp.eval<string>(
        `window.rc.map().then((m) => { const i = m.items.find((x) => x.id === ${dresh.id}); return JSON.stringify({ kind: i.kind, name: "Kiste neu", note: i.note, color: i.color, icon: i.icon, x: i.x, y: i.y, x2: null, y2: null, radius: null, visibility: "team" }); })`,
      );
      expect(await cdp.eval(`window.rc.saveMapItem(${ctx}, ${dresh.id}, ${dreshInput}).then((r) => r.ok)`)).toBe(false);
      await cdp.waitFor('!!document.querySelector("[data-testid=map-shared-status]")', 'Stand von');
      expect(await text('[data-testid=map-shared-status]')).toMatch(/^Team-Einträge: Stand von .*nur lesen/);
      expect(await count('[data-testid=map-item]')).toBe(3);
      await cdp.eval(
        `[...document.querySelectorAll("[data-testid=map-item-row]")].find((r) => r.innerText.includes("Dreshs Kiste")).click()`,
      );
      await cdp.waitFor('!!document.querySelector("[data-testid=map-item-readonly]")', 'nur lesen');
      expect(await cdp.eval('document.querySelector("[data-testid=map-item-save]").disabled')).toBe(true);
      await shots(cdp, 'karte-team-ohne-server');
      expect(await cdp.eval('window.rc.probe("companion", "ok")')).toBe(true);

      const logText = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      for (const secret of ['Dreshs Kiste', 'Schwefel', 'Treffpunkt', 'nach dem Raid']) {
        expect(logText).not.toContain(secret);
      }
    },
    120_000,
  );

  // RCP-0033: Karte gegen die Probe-Daten
  it.skipIf(!!packagedApp)(
    '[RCP-0033 Karte] Bild, Ebenen, Team; Marker anlegen, umbenennen, verschieben, löschen; Zone, Messen, Zoom',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const names = (sel: string) =>
        cdp.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText.trim())`);
      /** Mitte eines Elements im Fenster */
      const center = (sel: string) =>
        cdp.eval<{ x: number; y: number }>(`(() => {
          const r = document.querySelector(${JSON.stringify(sel)}).getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        })()`);
      const items = () =>
        cdp.eval<{ id: number; name: string; x: number; y: number; kind: string }[]>(
          'window.rc.map().then((m) => m.items.map((i) => ({ id: i.id, name: i.name, x: i.x, y: i.y, kind: i.kind })))',
        );

      await cdp.eval('document.querySelector("nav button[data-view=map]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-map]")', 'Ansicht Karte');
      // Bild geladen (einmal als Bytes über die Brücke, dann als Blob in der Oberfläche)
      await cdp.waitFor('document.querySelector("[data-testid=map-image]")?.dataset.loaded === "true"', 'Kartenbild');
      expect(await cdp.eval('document.querySelector("[data-testid=map-image]").naturalWidth')).toBe(800);
      expect(await cdp.eval('document.querySelector("[data-testid=map-image]").src.startsWith("blob:")')).toBe(true);
      expect(await count('[data-testid=view-map] [data-testid=skeleton]')).toBe(0);
      expect(existsSync(path.join(dataDir, 'maps'))).toBe(true);
      // Team live: zwei mit Position (Kalle ist offline), Namen als Text
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-team]").length === 2', 'Team auf der Karte');
      expect(await names('[data-testid=map-team]')).toEqual(['Probe-Spieler', 'Dresh <b>Fumble</b>']);
      expect(await count('[data-testid=map-box] b')).toBe(0);
      // Monumente mit lesbaren Namen; der kleine Tunnel-Eingang erst bei näherem Zoom
      const monuments = await names('[data-testid=map-monument]');
      expect(monuments).toContain('Launch Site');
      expect(monuments).toContain('Probe Ruins');
      expect(monuments).not.toContain('Tunnel');
      expect(await count('[data-testid=map-grid] line')).toBe(2 * (Math.floor(3750 / 146.3) + 1));
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-rust-marker]").length === 1', 'Marker von Rust+');
      expect(await text('[data-testid=map-rust-marker]')).toBe('Automat: Probe-Automat <i>x</i>');
      expect(await text('[data-testid=map-items-empty]')).toContain('Noch keine');

      // Planquadrat und Koordinaten unter dem Mauszeiger
      const box = await center('[data-testid=map-box]');
      await cdp.mouse('mouseMoved', box.x, box.y);
      await cdp.waitFor(
        '/^[A-Z]+\\d+ · x \\d+ · y \\d+$/.test(document.querySelector("[data-testid=map-readout]").innerText)',
        'Anzeige unter dem Mauszeiger',
      );

      // Marker setzen: Werkzeug, Esc bricht ab, dann Klick auf die Karte
      await cdp.eval('document.querySelector("[data-testid=map-tool-marker]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=map-hint]")', 'Hinweis zum Werkzeug');
      await cdp.key('Escape', 27);
      await cdp.waitFor('!document.querySelector("[data-testid=map-hint]")', 'Esc beendet das Werkzeug');
      await cdp.eval('document.querySelector("[data-testid=map-new]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=map-hint]")', 'Werkzeug über „Neu“');
      await cdp.click(box.x + 60, box.y + 40);
      await cdp.waitFor('!!document.querySelector("[data-testid=map-editor]")', 'Formular');
      expect(await cdp.eval('document.querySelector("[data-testid=map-item-save]").disabled')).toBe(true);
      await typeInto(cdp, '[data-testid=map-item-name]', 'Basis <b>1</b>');
      await typeInto(cdp, '[data-testid=map-item-note]', 'Airlock Nord');
      await cdp.eval('document.querySelector("[data-testid=map-editor] [data-color=blue]").click()');
      await cdp.eval('document.querySelector("[data-testid=map-editor] [data-icon=home]").click()');
      await shots(cdp, 'karte-marker');
      await cdp.eval('document.querySelector("[data-testid=map-item-save]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item-row]").length === 1', 'Marker in der Liste');
      expect(await cdp.eval('!!document.querySelector("[data-testid=map-editor]")')).toBe(false);
      expect(await text('[data-testid=map-item-row]')).toMatch(/^Basis <b>1<\/b>\s+[A-Z]+\d+$/);
      expect(await names('[data-testid=map-item]')).toEqual(['Basis <b>1</b>']);
      expect(await count('[data-testid=view-map] b')).toBe(0);
      const [made] = await items();
      expect(made).toMatchObject({ name: 'Basis <b>1</b>', kind: 'marker' });

      // umbenennen über die Liste
      await cdp.eval('document.querySelector("[data-testid=map-item-row]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=map-item-name]")?.value === "Basis <b>1</b>"',
        'Formular',
      );
      await typeInto(cdp, '[data-testid=map-item-name]', 'Hauptbasis');
      await cdp.eval('document.querySelector("[data-testid=map-item-save]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=map-item-row] .nm")?.innerText === "Hauptbasis"',
        'umbenannt',
      );
      expect(await names('[data-testid=map-item]')).toEqual(['Hauptbasis']);

      // verschieben per Ziehen
      await cdp.eval('document.querySelector("[data-testid=map-fit]").click()');
      const pin = await center('[data-testid=map-item] .pin');
      await cdp.drag(pin, { x: pin.x - 90, y: pin.y + 50 });
      await cdp.waitFor(`window.rc.map().then((m) => m.items[0].x < ${made!.x - 100})`, 'Marker verschoben');
      const [moved] = await items();
      expect(moved!.y).toBeLessThan(made!.y - 50);
      expect(moved!.id).toBe(made!.id);

      // [M1] bei offenem Formular ziehen: der Marker wandert sichtbar mit, gespeichert wird erst mit „Speichern“,
      // und zwar die neue Lage zusammen mit den übrigen Änderungen
      // (erst wenn die Oberfläche den verschobenen Stand gelesen hat; sonst bearbeitete das Formular den alten)
      await new Promise((r) => setTimeout(r, 400));
      await cdp.eval('document.querySelector("[data-testid=map-item-row]").click()');
      await cdp.waitFor('document.querySelector("[data-testid=map-item-name]")?.value === "Hauptbasis"', 'Formular');
      await typeInto(cdp, '[data-testid=map-item-name]', 'Gezogen');
      const held = await center('[data-testid=map-item] .pin');
      await cdp.drag(held, { x: held.x + 70, y: held.y + 20 });
      const dropped = await center('[data-testid=map-item] .pin');
      expect(dropped.x - held.x).toBeGreaterThan(50);
      expect(await cdp.eval('document.querySelector("[data-testid=map-item-name]")?.value')).toBe('Gezogen');
      expect((await items())[0]).toMatchObject({ name: 'Hauptbasis', x: moved!.x });
      // [N6] ein Rechtsklick verwirft die ungespeicherten Angaben nicht
      await cdp.click(box.x - 150, box.y + 150, 'right');
      expect(await cdp.eval('document.querySelector("[data-testid=map-item-name]")?.value')).toBe('Gezogen');
      expect(await count('[data-testid=map-item]')).toBe(1);
      await cdp.eval('document.querySelector("[data-testid=map-item-save]").click()');
      await cdp.waitFor(
        '!document.querySelector("[data-testid=map-editor]") || !!document.querySelector("[data-testid=map-editor-error]")',
        'gespeichert',
      );
      expect(await text('[data-testid=map-editor-error]')).toBe('');
      const [kept] = await items();
      expect(kept).toMatchObject({ id: made!.id, name: 'Gezogen' });
      expect(kept!.x).toBeGreaterThan(moved!.x + 100);
      // [N6] Esc bricht ein laufendes Ziehen ab: der Marker bleibt, wo er war
      const grab = await center('[data-testid=map-item] .pin');
      await cdp.mouse('mouseMoved', grab.x, grab.y);
      await cdp.mouse('mousePressed', grab.x, grab.y);
      await cdp.mouse('mouseMoved', grab.x + 80, grab.y + 40, { button: 'left' });
      await cdp.key('Escape', 27);
      await cdp.mouse('mouseReleased', grab.x + 80, grab.y + 40);
      await cdp.mouse('mouseMoved', box.x, box.y);
      expect((await items())[0]).toMatchObject({ x: kept!.x, y: kept!.y });
      expect(Math.abs((await center('[data-testid=map-item] .pin')).x - grab.x)).toBeLessThan(2);
      expect(await cdp.eval('!!document.querySelector("[data-testid=map-editor]")')).toBe(false);

      // Rechtsklick öffnet einen Entwurf; Esc verwirft ihn
      await cdp.click(box.x - 120, box.y - 80, 'right');
      await cdp.waitFor('!!document.querySelector("[data-testid=map-editor]")', 'Entwurf per Rechtsklick');
      expect(await count('[data-testid=map-item]')).toBe(2);
      await cdp.key('Escape', 27);
      await cdp.waitFor('!document.querySelector("[data-testid=map-editor]")', 'Esc schließt das Formular');
      expect(await count('[data-testid=map-item]')).toBe(1);

      // Zone als Kreis: ziehen, benennen, speichern
      await cdp.eval('document.querySelector("[data-testid=map-tool-circle]").click()');
      await cdp.drag({ x: box.x + 150, y: box.y - 60 }, { x: box.x + 190, y: box.y - 60 });
      await cdp.waitFor('!!document.querySelector("[data-testid=map-item-radius]")', 'Formular der Zone');
      expect(await cdp.eval('Number(document.querySelector("[data-testid=map-item-radius]").value)')).toBeGreaterThan(
        50,
      );
      await typeInto(cdp, '[data-testid=map-item-name]', 'Farmgebiet');
      await cdp.eval('document.querySelector("[data-testid=map-item-save]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item-row]").length === 2', 'Zone in der Liste');
      expect(await count('[data-testid=map-zone]')).toBe(1);
      expect((await items()).map((i) => i.kind)).toEqual(['marker', 'circle']);

      // Entfernung messen
      await cdp.eval('document.querySelector("[data-testid=map-tool-measure]").click()');
      await cdp.click(box.x - 100, box.y + 100);
      await cdp.click(box.x + 100, box.y + 100);
      await cdp.waitFor('/^\\d+ m/.test(document.querySelector("[data-testid=map-readout]").innerText)', 'Entfernung');
      expect(await count('[data-testid=map-measure]')).toBe(1);
      await shots(cdp, 'karte');
      await cdp.key('Escape', 27);
      await cdp.waitFor('!document.querySelector("[data-testid=map-measure]")', 'Messung beendet');

      // Todesort (RCP-0035: aus der Statistik) als Fleck der Heatmap; der Schädel steht erst von nahem darauf
      expect(await count('[data-testid=map-heat] circle')).toBe(0);
      expect(await cdp.eval('window.rc.probe("death")')).toBe(true);
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-heat] circle").length === 1', 'Todesort');

      // Ebene ausblenden: sofort und gemerkt
      await cdp.eval('document.querySelector("[data-testid=map-layer-team]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-team]").length === 0', 'Team ausgeblendet');
      expect(await cdp.eval('window.rc.map().then((m) => m.layers.team)')).toBe(false);
      await cdp.eval('document.querySelector("[data-testid=map-layer-own]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 0', 'eigene ausgeblendet');
      expect(await count('[data-testid=map-item-row]')).toBe(2);
      await cdp.eval('document.querySelector("[data-testid=map-layer-own]").click()');
      await cdp.eval('document.querySelector("[data-testid=map-layer-team]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-team]").length === 2', 'Team wieder da');

      // Zoom: Mausrad und Knöpfe; nah dran trägt jedes Planquadrat seinen Namen und der Tunnel erscheint
      const zoom = () => cdp.eval<number>('Number(document.querySelector("[data-testid=map-box]").dataset.zoom)');
      await cdp.eval('document.querySelector("[data-testid=map-fit]").click()');
      await new Promise((r) => setTimeout(r, 150));
      const fit = await zoom();
      await cdp.mouse('mouseWheel', box.x, box.y, { deltaY: -400 });
      await cdp.waitFor(
        `Number(document.querySelector("[data-testid=map-box]").dataset.zoom) > ${fit * 1.5}`,
        'Mausrad',
      );
      await cdp.eval('document.querySelector("[data-testid=map-zoom-in]").click()');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=map-monument]")].some((e) => e.innerText === "Tunnel")',
        'kleines Monument ab näherem Zoom',
      );
      for (let i = 0; i < 2; i++) await cdp.eval('document.querySelector("[data-testid=map-zoom-in]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-cell]").length > 0', 'Namen der Planquadrate');
      // [N7] gezeichnet wird nur, was im Ausschnitt (plus Rand) liegt: weit weniger als alle 625 Zellen und 7 Monumente
      expect(await count('[data-testid=map-cell]')).toBeLessThan(200);
      expect(await count('[data-testid=map-monument]')).toBeLessThan(7);
      await shots(cdp, 'karte-nah');
      await cdp.eval('document.querySelector("[data-testid=map-fit]").click()');
      await cdp.waitFor(
        `Math.abs(Number(document.querySelector("[data-testid=map-box]").dataset.zoom) - ${fit}) < 0.001`,
        'ganze Karte',
      );

      // löschen mit Rückfrage
      await cdp.eval('document.querySelector("[data-testid=map-item-row]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=map-item-delete]")', 'Formular');
      await cdp.eval('document.querySelector("[data-testid=map-item-delete]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=map-item-delete-confirm]")', 'Rückfrage');
      expect(await count('[data-testid=map-item-row]')).toBe(2);
      await cdp.eval('document.querySelector("[data-testid=map-item-delete-confirm]").click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-item-row]").length === 1', 'gelöscht');
      expect(await names('[data-testid=map-item-row] .nm')).toEqual(['Farmgebiet']);

      // die Brücke lehnt Unfug ab
      const ctx = await cdp.eval<string>(
        'window.rc.map().then((m) => JSON.stringify({ relayId: m.relayId, wipe: m.map.wipe }))',
      );
      const item =
        '{ kind: "marker", name: "x", note: "", color: "red", icon: "pin", x: 10, y: 10, x2: null, y2: null, radius: null, visibility: "own" }';
      expect(await cdp.eval(`window.rc.saveMapItem(${ctx}, null, { ...${item}, x: 99999 }).then((r) => r.ok)`)).toBe(
        false,
      );
      expect(
        await cdp.eval(`window.rc.saveMapItem(${ctx}, null, { ...${item}, color: "#fff" }).then((r) => r.ok)`),
      ).toBe(false);
      expect(
        await cdp.eval(`window.rc.saveMapItem({ relayId: "anderer", wipe: "w" }, null, ${item}).then((r) => r.ok)`),
      ).toBe(false);
      expect((await items()).length).toBe(1);
      // nichts davon steht im Log
      expect(readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8')).not.toMatch(
        /Farmgebiet|Hauptbasis|Gezogen|Airlock/,
      );
    },
    90_000,
  );

  // RCP-0035: Session-Statistik, Wege und Todes-Heatmap gegen die Probe-Daten
  it.skipIf(!!packagedApp)(
    '[RCP-0035 Statistik] Tabelle, Zeiträume, Grafik, Zurücksetzen; Wege und Heatmap auf Karte und Minimap',
    async () => {
      const dataDir = tmp();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const count = (sel: string) => cdp.eval<number>(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
      const names = (sel: string) =>
        cdp.eval<string[]>(`[...document.querySelectorAll(${JSON.stringify(sel)})].map((e) => e.innerText.trim())`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);

      await click('nav button[data-view=stats]');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-stats]")', 'Ansicht Statistik');
      // die Serverinfo (Wipe) muss da sein, bevor die Vorgeschichte eingespeist werden kann
      await cdp.waitFor('window.rc.overview().then((o) => !!o.info && !!o.team)', 'Serverinfo');
      // gestellte Vorgeschichte: drei Sitzungen in den letzten zwei Tagen
      await cdp.waitFor('window.rc.probe("stats")', 'Vorgeschichte eingespeist');
      await cdp.waitFor('document.querySelectorAll("[data-testid=stats-row]").length === 3', 'drei Mitglieder');
      expect(await text('[data-testid=stats-connection]')).toContain('erfasst gerade');
      expect(await text('[data-testid=stats-coverage]')).toMatch(/Erfasst seit .* Abdeckung \d+ % \(6 h 3\d min von/);
      // Namen als Text, der eigene Account markiert
      const rows = await names('[data-testid=stats-row]');
      expect(rows.join('\n')).toContain('Dresh <b>Fumble</b>');
      expect(await count('[data-testid=view-stats] b b')).toBe(0);
      const cells = (name: string) =>
        cdp.eval<string[]>(`(() => {
          const row = [...document.querySelectorAll("[data-testid=stats-row]")].find((r) => r.innerText.includes(${JSON.stringify(name)}));
          return [...row.querySelectorAll("td")].map((td) => td.innerText.trim().replace(/\s+/g, " "));
        })()`);
      const me = await cells('Probe-Spieler');
      expect(me[0]).toContain('du');
      expect(me[1]).toMatch(/^6 h 3\d min$/);
      expect(me[2]).toMatch(/^1\d\d,\d km$/);
      expect(me[4]).toBe('0');
      expect(me[5]).toMatch(/^2 d \d+ h$/);
      const dresh = await cells('Dresh');
      expect(dresh[4]).toBe('4');
      expect(dresh[5]).toBe('–');
      const kalle = await cells('Kalle');
      expect(kalle[1]).toMatch(/^3 h 25 min$/);
      expect(Number(kalle[3]!.replace(' %', ''))).toBeGreaterThan(20);
      expect(await text('[data-testid=stats-tile-deaths]')).toContain('4');
      expect(await count('[data-testid=stats-deaths] tbody tr')).toBe(4);
      // Grafik: je Mitglied eine Zeile, je Tag ein Abschnitt (vorgestern, gestern, heute)
      expect(await count('[data-testid=stats-chart-row]')).toBe(3);
      expect(await cdp.eval('document.querySelector("[data-testid=stats-chart]").dataset.unit')).toBe('day');
      expect(await count('[data-testid=stats-chart-row]:first-child .hit')).toBeGreaterThanOrEqual(2);
      expect(await count('[data-testid=stats-chart-row] .bar')).toBeGreaterThanOrEqual(5);
      await shots(cdp, 'statistik');

      // sortieren: Klick auf „Tode“ stellt Dresh nach vorn, noch ein Klick ans Ende
      await click('[data-testid=stats-sort-deaths]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=stats-row]").innerText.includes("Dresh")',
        'nach Toden sortiert',
      );
      await click('[data-testid=stats-sort-deaths]');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=stats-row]")].at(-1).innerText.includes("Dresh")',
        'aufsteigend sortiert',
      );
      await click('[data-testid=stats-sort-name]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=stats-row]").innerText.includes("Dresh")',
        'nach Namen sortiert',
      );

      // Zeitraum: letzte 24 h (zwei Sitzungen) je Stunde
      await click('[data-testid=stats-range-day]');
      await cdp.waitFor('document.querySelector("[data-testid=stats-chart]")?.dataset.unit === "hour"', 'je Stunde');
      expect((await cells('Probe-Spieler'))[1]).toMatch(/^4 h 3\d min$/);
      expect((await cells('Dresh'))[4]).toBe('3');
      expect(await text('[data-testid=stats-coverage]')).toMatch(/Abdeckung (1\d|20) % \(4 h 3\d min von 2[34] h/);
      await shots(cdp, 'statistik-24h');
      await click('[data-testid=stats-range-today]');
      await cdp.waitFor('document.querySelector("[data-testid=stats-range-today]").classList.contains("on")', 'heute');
      await click('[data-testid=stats-range-wipe]');
      await cdp.waitFor('document.querySelector("[data-testid=stats-chart]")?.dataset.unit === "day"', 'ganzer Wipe');

      // Karte: Todesorte samt Heatmap sind an, die Wege erst nach dem Einschalten geladen
      await click('[data-testid=stats-to-map]');
      await cdp.waitFor('document.querySelector("[data-testid=map-image]")?.dataset.loaded === "true"', 'Kartenbild');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-heat] circle").length >= 3', 'Heatmap');
      // bei ganzer Karte nur die Heatmap; die Schädel stehen erst ab näherem Zoom darauf
      expect(await count('[data-testid=map-death]')).toBe(0);
      await shots(cdp, 'karte-heatmap');
      for (let i = 0; i < 3; i++) await click('[data-testid=map-zoom-in]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-death]").length >= 1', 'Schädel von nahem');
      await shots(cdp, 'karte-heatmap-nah');
      await click('[data-testid=map-fit]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-death]").length === 0', 'ganze Karte');
      expect(await count('[data-testid=map-path]')).toBe(0);
      // der Zeitraum steht schon da (er gilt auch für die Todesorte), die Mitglieder erst mit der Ebene „Wege“
      expect(await count('[data-testid=map-paths-options]')).toBe(1);
      expect(await count('[data-testid=map-paths-member]')).toBe(0);
      await click('[data-testid=map-layer-paths]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-path]").length === 3', 'Wege des ganzen Wipes');
      expect(await names('[data-testid=map-paths-options] .layer .nm')).toEqual([
        'Probe-Spieler',
        'Dresh <b>Fumble</b>',
        'Kalle',
      ]);
      // für die Anzeige ausgedünnt: wenige Knoten, kurze Pfade
      expect(await count('[data-testid=map-paths] path')).toBe(6);
      expect(
        await cdp.eval(
          'Math.max(...[...document.querySelectorAll("[data-testid=map-path] path")].map((p) => p.getAttribute("d").length))',
        ),
      ).toBeLessThan(40_000);
      await shots(cdp, 'karte-wege');
      // ein Mitglied ausblenden, Zeitraum wählen: gemerkt im Hauptprozess
      await cdp.eval('document.querySelectorAll("[data-testid=map-paths-member]")[1].click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-path]").length === 2', 'Dresh ausgeblendet');
      await click('[data-testid=map-paths-hours-1]');
      await cdp.waitFor('window.rc.map().then((m) => m.paths.hours === 1 && m.paths.hidden.length === 1)', 'gemerkt');
      // in der letzten Stunde war Kalle nicht mehr unterwegs
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-path]").length === 1', 'letzte Stunde');
      // der Zeitraum gilt auch für die Todesorte: in der letzten Stunde starb Dresh einmal
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-heat] circle").length === 1', 'Tode der Stunde');
      await click('[data-testid=map-paths-hours-0]');
      await cdp.eval('document.querySelectorAll("[data-testid=map-paths-member]")[1].click()');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-path]").length === 3', 'ganzer Wipe, alle');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-heat] circle").length >= 3', 'alle Tode');
      // Ebene der Todesorte aus: Schädel und Heatmap verschwinden zusammen
      await click('[data-testid=map-layer-deaths]');
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=map-death], [data-testid=map-heat]").length === 0',
        'Todesorte aus',
      );
      await click('[data-testid=map-layer-deaths]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-heat]").length === 1', 'Todesorte an');
      await shots(cdp, 'karte-wege-wipe');

      // Minimap: dieselben Ebenen, eigene Schalter
      await cdp.eval('window.rc.setMinimap({ open: true, layers: { paths: true } })');
      const mini = await app.attach('view=minimap');
      await mini.waitFor('document.querySelectorAll("[data-testid=map-path]").length === 3', 'Wege in der Minimap');
      await mini.waitFor('document.querySelectorAll("[data-testid=map-heat] circle").length >= 3', 'Heatmap dort');
      if (shotDir) writeFileSync(path.join(shotDir, 'minimap-wege.png'), await mini.screenshot());
      await cdp.eval('window.rc.setMinimap({ layers: { paths: false } })');
      await mini.waitFor('document.querySelectorAll("[data-testid=map-path]").length === 0', 'Wege dort aus');
      expect(await count('[data-testid=map-path]')).toBe(3);
      await cdp.eval('window.rc.setMinimap({ open: false })');

      // die Brücke lehnt Unfug ab
      expect(await cdp.eval('window.rc.resetStats(-1).then((r) => r.ok)')).toBe(false);
      expect(await cdp.eval('window.rc.resetStats(999999).then((r) => r.ok)')).toBe(false);
      expect(await cdp.eval('window.rc.mapTracks({ relayId: "x" }, {}).then((t) => t.tracks.length)')).toBe(0);
      expect(await cdp.eval('window.rc.setMapPaths({ hours: 7, hidden: ["a"] }).then((p) => p.hours)')).toBe(0);

      // Zurücksetzen mit Rückfrage: Tabelle, Wege und Todesorte sind weg, die Zählung beginnt neu
      await click('nav button[data-view=stats]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=stats-row]").length === 3', 'Statistik wieder da');
      await click('[data-testid=stats-reset]');
      await cdp.waitFor('!!document.querySelector("[data-testid=stats-reset-confirm]")', 'Rückfrage');
      expect(await count('[data-testid=stats-row]')).toBe(3);
      await click('[data-testid=stats-reset-confirm]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=notice]")?.innerText.includes("zurückgesetzt")',
        'Meldung',
      );
      await cdp.waitFor('window.rc.stats().then((s) => s.deaths.length === 0)', 'Tode gelöscht');
      const tracks = await cdp.eval<number>(
        'window.rc.map().then((m) => window.rc.mapTracks({ relayId: m.relayId, wipe: m.map.wipe }, { paths: true, heat: true })).then((t) => t.heat.length + t.tracks.length)',
      );
      expect(tracks).toBe(0);
      // SteamIDs der Teammitglieder stehen nicht im Log
      expect(readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8')).not.toMatch(/7656119000000000[23]/);
    },
    90_000,
  );

  // RCP-0034: Minimap als zweites Fenster gegen die Probe-Daten
  it.skipIf(!!packagedApp)(
    '[RCP-0034 Minimap] zweites Fenster mit Karte und Team, gemeinsame Marker, eigene Ebenen, Zustand über einen Neustart',
    async () => {
      const dataDir = tmp();
      // gemerkte Lage außerhalb des Bildschirms (Monitor abgezogen): die App holt das Fenster zurück
      const db = openDb(path.join(dataDir, 'rust-companion.sqlite'));
      db.insert(rustState)
        .values({
          key: 'desktopMinimap',
          value: JSON.stringify({ open: false, bounds: { x: 5000, y: 300, width: 430, height: 410 } }),
        })
        .run();
      db.$client.close();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const frame = (c: Launched['cdp']) =>
        c.eval<{ x: number; y: number; w: number; h: number }>(
          '({ x: window.screenX, y: window.screenY, w: window.outerWidth, h: window.outerHeight })',
        );

      await cdp.eval('document.querySelector("nav button[data-view=minimap]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=minimap-state]")?.innerText === "geschlossen"',
        'Ansicht',
      );
      expect(await text('[data-testid=minimap-toggle]')).toBe('Minimap öffnen');
      await cdp.eval('document.querySelector("[data-testid=minimap-toggle]").click()');
      const mini = await app.attach('view=minimap');
      await cdp.waitFor('document.querySelector("[data-testid=minimap-state]")?.innerText.includes("offen")', 'offen');
      expect(await text('[data-testid=minimap-toggle]')).toBe('Minimap schließen');
      // dieselbe abgeschottete Oberfläche: Brücke ja, Node nein
      expect(await mini.eval('typeof window.rc.map + "," + typeof require + "," + typeof process')).toBe(
        'function,undefined,undefined',
      );
      await mini.waitFor('document.querySelector("[data-testid=map-image]")?.dataset.loaded === "true"', 'Karte');
      await mini.waitFor('document.querySelectorAll("[data-testid=map-team]").length === 2', 'Team in der Minimap');
      expect(await mini.eval('document.querySelector("[data-testid=map-box]").classList.contains("compact")')).toBe(
        true,
      );
      expect(await mini.eval('!!document.querySelector("nav")')).toBe(false);
      expect(await mini.eval('document.title')).toBe('Minimap – Probe-Server | Solo/Duo | Monthly');
      // zurückgeholt auf den Bildschirm (Xvfb: 1600 × 1000), Größe wie gemerkt
      const first = await frame(mini);
      expect(first.x).toBeGreaterThanOrEqual(0);
      expect(first.x + first.w).toBeLessThanOrEqual(1600);
      expect(first.w).toBe(430);
      expect(first.h).toBe(410);

      // Marker im Hauptfenster anlegen: erscheint ohne Zutun in der Minimap
      const ctx = await cdp.eval<string>(
        'window.rc.map().then((m) => JSON.stringify({ relayId: m.relayId, wipe: m.map.wipe }))',
      );
      const item =
        '{ kind: "marker", name: "Basis <b>1</b>", note: "", color: "green", icon: "home", x: 1900, y: 2000, x2: null, y2: null, radius: null, visibility: "own" }';
      expect(await cdp.eval(`window.rc.saveMapItem(${ctx}, null, ${item}).then((r) => r.ok)`)).toBe(true);
      await mini.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 1', 'Marker in der Minimap');
      expect(await mini.eval('document.querySelector("[data-testid=map-item]").innerText.trim()')).toBe(
        'Basis <b>1</b>',
      );
      expect(await mini.eval('document.querySelectorAll("[data-testid=map-box] b").length')).toBe(0);

      // Marker in der Minimap anlegen (Rechtsklick, Formular): steht danach auch im Hauptfenster
      const box = await mini.eval<{ x: number; y: number }>(`(() => {
        const r = document.querySelector("[data-testid=map-box]").getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await mini.click(box.x - 30, box.y + 40, 'right');
      await mini.waitFor('!!document.querySelector("[data-testid=map-editor]")', 'Formular in der Minimap');
      await typeInto(mini, '[data-testid=map-item-name]', 'Aus der Minimap');
      if (shotDir) writeFileSync(path.join(shotDir, 'minimap-fenster-marker.png'), await mini.screenshot());
      await mini.eval('document.querySelector("[data-testid=map-item-save]").click()');
      await mini.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 2', 'zweiter Marker');
      await cdp.eval('document.querySelector("nav button[data-view=map]").click()');
      await cdp.waitFor(
        'document.querySelectorAll("[data-testid=map-item-row]").length === 2',
        'beide im Hauptfenster',
      );
      expect(
        await cdp.eval('[...document.querySelectorAll("[data-testid=map-item-row] .nm")].map((e) => e.innerText)'),
      ).toEqual(['Basis <b>1</b>', 'Aus der Minimap']);
      await cdp.waitFor('document.querySelectorAll("[data-testid=map-team]").length === 2', 'Team im Hauptfenster');

      // [M1] Formular in der Minimap offen, der Eintrag wird im Hauptfenster verschoben: das Speichern des alten
      // Stands wird abgelehnt, das Formular zeigt den neuen Stand
      const pinAt = await mini.eval<{ x: number; y: number }>(`(() => {
        const el = [...document.querySelectorAll("[data-testid=map-item]")].find((e) => e.innerText.includes("Basis"));
        const r = el.querySelector(".pin").getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      await mini.click(pinAt.x, pinAt.y);
      await mini.waitFor(
        'document.querySelector("[data-testid=map-item-name]")?.value === "Basis <b>1</b>"',
        'Formular',
      );
      await typeInto(mini, '[data-testid=map-item-name]', 'Alter Stand');
      expect(
        await cdp.eval(
          `window.rc.map().then((m) => { const i = m.items[0]; return window.rc.saveMapItem(${ctx}, i.id, { kind: i.kind, name: "Verschoben", note: i.note, color: i.color, icon: i.icon, x: 2500, y: 2500, x2: null, y2: null, radius: null, visibility: "own" }, i.updatedAt); }).then((r) => r.ok)`,
        ),
      ).toBe(true);
      await mini.eval('document.querySelector("[data-testid=map-item-save]").click()');
      await mini.waitFor('!!document.querySelector("[data-testid=map-editor-error]")', 'Ablehnung');
      expect(await mini.eval('document.querySelector("[data-testid=map-editor-error]").innerText')).toContain(
        'inzwischen geändert',
      );
      await mini.waitFor(
        'document.querySelector("[data-testid=map-item-name]")?.value === "Verschoben"',
        'neuer Stand',
      );
      expect(await cdp.eval('window.rc.map().then((m) => [m.items[0].name, m.items[0].x])')).toEqual([
        'Verschoben',
        2500,
      ]);
      await mini.key('Escape', 27);
      await mini.waitFor('!document.querySelector("[data-testid=map-editor]")', 'Formular zu');

      // Ebenen der Minimap sind eigene: Team dort aus, im Hauptfenster bleibt es
      await cdp.eval('document.querySelector("nav button[data-view=minimap]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=minimap-layer-team]")', 'Ebenen der Minimap');
      await cdp.eval('document.querySelector("[data-testid=minimap-layer-team]").click()');
      await mini.waitFor('document.querySelectorAll("[data-testid=map-team]").length === 0', 'Team in der Minimap aus');
      expect(await cdp.eval('window.rc.map().then((m) => m.layers.team)')).toBe(true);
      // Mitlaufen im Fenster der Minimap schaltet auch den Schalter im Hauptfenster
      await mini.eval('document.querySelector("[data-testid=minimap-follow]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=minimap-follow-setting]").getAttribute("aria-checked") === "true"',
        'Mitlaufen an',
      );
      // [M2, M3] Mitlaufen zentriert nur bei geänderter eigener Position: ein verschobener Ausschnitt bleibt über
      // mehrere Abrufe stehen, und die Minimap meldet ihren Ausschnitt nicht von selbst immer wieder
      const sets = () => cdp.eval<number>('window.rc.probe("state").then((s) => s.minimapSets)');
      const pan = () => mini.eval<string>('document.querySelector("[data-testid=map-box]").dataset.pan');
      for (let i = 0; i < 2; i++) await mini.eval('document.querySelector("[data-testid=map-zoom-in]").click()');
      await new Promise((r) => setTimeout(r, 900));
      const beforeDrag = await sets();
      const start = await pan();
      await mini.drag({ x: box.x + 60, y: box.y - 20 }, { x: box.x - 20, y: box.y - 70 });
      const shifted = await pan();
      expect(shifted).not.toBe(start);
      await cdp.waitFor(
        `window.rc.probe("state").then((s) => s.minimapSets === ${beforeDrag + 1})`,
        'Ausschnitt gemeldet',
      );
      // zwei Abrufe (5 s) und ein `rc:changed` später: gleicher Ausschnitt, keine weitere Meldung
      expect(await cdp.eval('window.rc.probe("team")')).toBe(true);
      await new Promise((r) => setTimeout(r, 6_500));
      expect(await pan()).toBe(shifted);
      expect(await sets()).toBe(beforeDrag + 1);
      expect(await cdp.eval('window.rc.minimap().then((s) => s.view !== null && s.view.zoom > 0)')).toBe(true);

      // [M4] „Zurücksetzen“ bei offener Minimap: Standardlage, ganze Karte, der Ausschnitt bleibt vergessen
      const zoomed = await mini.eval<number>('Number(document.querySelector("[data-testid=map-box]").dataset.zoom)');
      await cdp.eval('document.querySelector("[data-testid=minimap-reset]").click()');
      await mini.waitFor(
        `Number(document.querySelector("[data-testid=map-box]")?.dataset.zoom) < ${zoomed * 0.8}`,
        'ganze Karte nach dem Zurücksetzen',
      );
      await new Promise((r) => setTimeout(r, 1_200));
      expect(await cdp.eval('window.rc.minimap().then((s) => s.view)')).toBeNull();
      const placed = await frame(mini);
      expect([placed.w, placed.h]).toEqual([460, 500]);
      expect(placed.x + placed.w).toBe(1600 - 24);

      // Deckkraft (Regler 40 bis 100 %)
      await typeInto(cdp, '[data-testid=minimap-opacity]', '70');
      await cdp.waitFor('document.querySelector("[data-testid=minimap-opacity-value]").innerText === "70 %"', '70 %');
      expect(await cdp.eval('window.rc.setMinimap({ opacity: 0.01 }).then((s) => s.opacity)')).toBe(0.4);
      expect(await cdp.eval('window.rc.setMinimap({ opacity: 0.7 }).then((s) => s.opacity)')).toBe(0.7);
      await shots(cdp, 'minimap');
      if (shotDir) {
        writeFileSync(path.join(shotDir, 'minimap-fenster-hell.png'), await mini.screenshot());
        await mini.dark(true);
        writeFileSync(path.join(shotDir, 'minimap-fenster-dunkel.png'), await mini.screenshot());
        await mini.dark(false);
      }

      // schließen über das Hauptfenster, wieder öffnen: gleiche Lage
      await cdp.eval('document.querySelector("[data-testid=minimap-toggle]").click()');
      await cdp.waitFor('document.querySelector("[data-testid=minimap-state]")?.innerText === "geschlossen"', 'zu');
      expect(await cdp.eval('window.rc.minimap().then((s) => s.open)')).toBe(false);
      await cdp.eval('document.querySelector("[data-testid=minimap-toggle]").click()');
      await cdp.waitFor('window.rc.minimap().then((s) => s.open)', 'wieder offen');

      // Neustart im selben Datenordner: die Minimap ist wieder da, an gleicher Stelle, mit ihren Einstellungen
      await app.stop();
      const again = await paired(dataDir);
      const mini2 = await again.attach('view=minimap');
      await mini2.waitFor('document.querySelector("[data-testid=map-image]")?.dataset.loaded === "true"', 'Karte');
      expect(await frame(mini2)).toEqual(placed);
      expect(
        await again.cdp.eval('window.rc.minimap().then((s) => [s.open, s.opacity, s.follow, s.layers.team])'),
      ).toEqual([true, 0.7, true, false]);
      await mini2.waitFor('document.querySelectorAll("[data-testid=map-item]").length === 2', 'Marker nach Neustart');
      expect(await mini2.eval('document.querySelectorAll("[data-testid=map-team]").length')).toBe(0);
      expect(
        await mini2.eval('document.querySelector("[data-testid=minimap-follow]").getAttribute("aria-pressed")'),
      ).toBe('true');
      // der Nutzer schließt das Fenster der Minimap selbst: die App läuft weiter und merkt sich „zu“
      await mini2.eval('window.close()').catch(() => undefined);
      await again.cdp.waitFor('window.rc.minimap().then((s) => !s.open)', 'Minimap zu');
      expect(await again.cdp.eval('document.title')).toBe('rust-companion');
      // [N4] ob der Nutzer sie geschlossen hat, entscheidet die App erst einen Augenblick später (läuft sie noch?)
      await new Promise((r) => setTimeout(r, 900));
      await again.stop();
      const third = await paired(dataDir);
      expect(await third.cdp.eval('window.rc.minimap().then((s) => s.open)')).toBe(false);
      // [N4] wieder öffnen und die App sofort beenden, als schlösse das System alle Fenster: die Minimap bleibt gemerkt
      await third.cdp.eval('window.rc.setMinimap({ open: true })');
      await third.attach('view=minimap');
      await third.stop();
      const fourth = await paired(dataDir);
      await fourth.attach('view=minimap');
      expect(await fourth.cdp.eval('window.rc.minimap().then((s) => s.open)')).toBe(true);
    },
    150_000,
  );

  // [N7] große Karte (6000 m, Bild 3000 Pixel): bei jedem Zoom nur wenige Knoten, keine riesigen Ebenen
  it.skipIf(!!packagedApp)(
    '[RCP-0033 große Karte] 6000er-Karte: Zahl der Knoten und Größe der Ebenen bleiben bei jedem Zoom klein',
    async () => {
      const { cdp } = await paired(tmp(), { RC_DESKTOP_FAKE_MAP: '6000' });
      await cdp.eval('document.querySelector("nav button[data-view=map]").click()');
      await cdp.waitFor('document.querySelector("[data-testid=map-image]")?.dataset.loaded === "true"', 'Bild', 30_000);
      expect(await cdp.eval('document.querySelector("[data-testid=map-image]").naturalWidth')).toBe(3000);
      expect(await cdp.eval('window.rc.map().then((m) => m.map.mapSize)')).toBe(6000);
      const measure = () =>
        cdp.eval<{ zoom: number; nodes: number; cells: number; svg: number }>(`(() => {
          const box = document.querySelector("[data-testid=map-box]");
          const svg = document.querySelector("[data-testid=map-svg]").getBoundingClientRect();
          return {
            zoom: Number(box.dataset.zoom),
            nodes: box.querySelectorAll("*").length,
            cells: box.querySelectorAll("[data-testid=map-cell]").length,
            svg: Math.max(svg.width, svg.height),
          };
        })()`);
      const seen: { zoom: number; nodes: number; cells: number; svg: number }[] = [await measure()];
      // ganze Karte: alle 41 × 41 Zellen als Linien (2 × 42), noch keine Zellnamen
      expect(await cdp.eval('document.querySelectorAll("[data-testid=map-grid] line").length')).toBe(84);
      expect(seen[0]!.cells).toBe(0);
      for (let i = 0; i < 14; i++) {
        const before = seen.at(-1)!.zoom;
        await cdp.eval('document.querySelector("[data-testid=map-zoom-in]").click()');
        await new Promise((r) => setTimeout(r, 120));
        seen.push(await measure());
        if (seen.at(-1)!.zoom === before) break;
      }
      // bis zum größten Zoom (4 Bildschirmpixel je Meter; das Bild wäre dann 30 000 Pixel breit)
      expect(seen.at(-1)!.zoom).toBeCloseTo(4, 1);
      expect(seen.some((m) => m.cells > 0)).toBe(true);
      for (const m of seen) {
        expect(m.nodes, JSON.stringify(m)).toBeLessThan(700);
        expect(m.cells, JSON.stringify(m)).toBeLessThan(400);
        // die SVG-Ebene deckt nur den sichtbaren Ausschnitt plus Rand, nie das ganze skalierte Bild
        expect(m.svg, JSON.stringify(m)).toBeLessThan(2400);
      }
      // verschieben bei größtem Zoom: bleibt bedienbar, die Ebene wandert mit
      const box = await cdp.eval<{ x: number; y: number }>(`(() => {
        const r = document.querySelector("[data-testid=map-box]").getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      })()`);
      const t0 = Date.now();
      for (let i = 0; i < 6; i++)
        await cdp.drag({ x: box.x + 150, y: box.y + 100 }, { x: box.x - 150, y: box.y - 100 });
      const after = await measure();
      expect(Date.now() - t0).toBeLessThan(8_000);
      expect(after.nodes).toBeLessThan(700);
      expect(after.svg).toBeLessThan(2400);
      if (shotDir) writeFileSync(path.join(shotDir, 'karte-gross-nah.png'), await cdp.screenshot());
    },
    90_000,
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

  // RCP-0042: Szenen, Regeln, Hotkeys (nur über die Probe, nie eine echte Taste) und Oil-Rig-Timer
  it.skipIf(!!packagedApp)(
    '[RCP-0042] Szene anlegen und ausführen, Hotkey (Probe), Regel „bei Alarm → Szene“, Oil-Rig-Alarm startet den Timer',
    async () => {
      const dataDir = tmp();
      const { cdp } = await paired(dataDir);
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      /** Wählt in einer Auswahlliste, wie es ein Nutzer täte (React hört auf `change`) */
      const choose = (sel: string, value: string) =>
        cdp.eval(`(() => {
          const el = document.querySelector(${JSON.stringify(sel)});
          Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, ${JSON.stringify(value)});
          el.dispatchEvent(new Event("change", { bubbles: true }));
        })()`);
      const lightOn = () =>
        cdp.eval<boolean | null>(
          'window.rc.devices().then((d) => d.devices.find((x) => x.entityId === "4711")?.on ?? null)',
        );
      const lightOff = async () => {
        await cdp.eval('window.rc.devices().then((d) => window.rc.switchDevice(d.relayId, "4711", false))');
        await cdp.waitFor(
          'window.rc.devices().then((d) => d.devices.find((x) => x.entityId === "4711").on === false)',
          'Licht aus',
        );
      };
      const shown = () =>
        cdp.eval<{ title: string; body: string; silent: boolean }[]>('window.rc.probe("state").then((s) => s.shown)');

      await click('nav button[data-view=devices]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=device-card]").length === 4', 'vier Geräte');
      await cdp.waitFor('!!document.querySelector("[data-testid=scenes-empty]")', 'Abschnitt Szenen');
      expect(await text('[data-testid=scenes]')).toContain('Eine Szene setzt mehrere Schalter auf einmal');
      // Standard: keine Szenen, keine Regeln, kein Hotkey
      expect(
        await cdp.eval('window.rc.automation().then((a) => [a.scenes.length, a.rules.length, a.hotkeys])'),
      ).toEqual([0, 0, true]);

      // Szene anlegen: Licht an, das zerstörte Tor an; Hotkey aufnehmen
      await click('[data-testid=scene-new]');
      await cdp.waitFor('!!document.querySelector("[data-testid=scene-form]")', 'Formular Szene');
      expect(await cdp.eval('document.querySelectorAll("[data-testid=scene-step]").length')).toBe(2);
      expect(await cdp.eval('document.querySelector("[data-testid=scene-save]").disabled')).toBe(true);
      await typeInto(cdp, '[data-testid=scene-name]', 'Abend');
      await click('[data-testid=scene-step][data-entity="4711"] [data-testid=scene-step-on]');
      await click('[data-testid=scene-step][data-entity="4714"] [data-testid=scene-step-on]');
      await click('[data-testid=hotkey-record]');
      await cdp.waitFor('!!document.querySelector("[data-testid=hotkey-capture]")', 'Aufnahme');
      const press = (init: Record<string, unknown>) =>
        cdp.eval(
          `document.querySelector("[data-testid=hotkey-capture]").dispatchEvent(new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...${JSON.stringify(init)} }))`,
        );
      // eine einzelne Taste nimmt die App nicht an
      await press({ key: 'k', code: 'KeyK' });
      await cdp.waitFor('!!document.querySelector("[data-testid=hotkey-hint]")', 'Hinweis');
      expect(await text('[data-testid=hotkey-hint]')).toContain('Strg, Alt und Umschalt zusammen');
      // Strg+Alt allein wäre AltGr
      await press({ key: 'k', code: 'KeyK', ctrlKey: true, altKey: true });
      await press({ key: 'K', code: 'KeyK', ctrlKey: true, altKey: true, shiftKey: true });
      await cdp.waitFor(
        'document.querySelector("[data-testid=hotkey-value]")?.innerText === "Strg + Alt + Umschalt + K"',
        'Hotkey',
      );
      await shots(cdp, 'szene-formular');
      await cdp.waitFor('document.querySelector("[data-testid=scene-save]")?.disabled === false', 'Speichern');
      await click('[data-testid=scene-save]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=scene-card]").length === 1', 'Szene angelegt');
      expect(await text('[data-testid=scene-steps]')).toBe('Licht Base an · Tor alt an');
      expect(await text('[data-testid=scene-card]')).toContain('Noch nie ausgeführt');
      expect(await text('[data-testid=scene-hotkey]')).toBe('Strg + Alt + Umschalt + K');
      expect(await cdp.eval('window.rc.automation().then((a) => a.scenes[0].hotkeyState)')).toBe('active');

      // ausführen: das Licht schaltet, das zerstörte Tor steht im Ergebnis
      expect(await lightOn()).toBe(false);
      await click('[data-testid=scene-card] [data-testid=scene-run]');
      await cdp.waitFor('!!document.querySelector("[data-testid=automation-notice]")', 'Ergebnis der Szene');
      expect(await text('[data-testid=automation-notice]')).toBe(
        'Abend: 1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar',
      );
      expect(await lightOn()).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=scene-card] [data-testid=last-run]")', 'zuletzt');
      expect(await text('[data-testid=scene-card] [data-testid=last-run]')).toContain('1 von 2 geschaltet');
      await shots(cdp, 'szenen');

      // Hotkey über die Probe: Szene läuft, Rückmeldung als Benachrichtigung ohne Ton
      await lightOff();
      expect(await cdp.eval('window.rc.probe("hotkey", "Ctrl+Alt+Shift+J")')).toBe(false);
      expect(await cdp.eval('window.rc.probe("hotkey", "Ctrl+Alt+Shift+K")')).toBe(true);
      await cdp.waitFor(
        'window.rc.probe("state").then((s) => s.shown.some((n) => n.title === "Szene „Abend“"))',
        'Rückmeldung',
      );
      expect((await shown()).find((n) => n.title === 'Szene „Abend“')).toEqual({
        title: 'Szene „Abend“',
        body: '1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar',
        silent: true,
      });
      expect(await lightOn()).toBe(true);
      expect(await text('[data-testid=hotkey-options]')).toContain('Nach einem Hotkey');

      // Regel in Satzform: Wenn irgendein Alarm auslöst, dann Szene „Abend“ ausführen
      await click('[data-testid=devices-tab-rules]');
      await cdp.waitFor('!!document.querySelector("[data-testid=rules-empty]")', 'Regeln');
      expect(await text('[data-testid=rule-list]')).toContain('nur, solange diese App läuft');
      await click('[data-testid=rule-new]');
      await cdp.waitFor('!!document.querySelector("[data-testid=rule-form]")', 'Formular Regel');
      expect(await cdp.eval('document.querySelector("[data-testid=rule-action]").value')).toBe('scene');
      await click('[data-testid=rule-notify]');
      await shots(cdp, 'regel-formular');
      // Zeitplan und Spielernähe im Formular (nur ansehen)
      await choose('[data-testid=rule-trigger]', 'clock');
      await cdp.waitFor('document.querySelectorAll("[data-testid=rule-day]").length === 7', 'Wochentage');
      await shots(cdp, 'regel-zeitplan');
      await choose('[data-testid=rule-trigger]', 'away');
      await cdp.waitFor('!!document.querySelector("[data-testid=rule-missing]")', 'Marker fehlt');
      expect(await text('[data-testid=rule-missing]')).toContain('eigenen Marker');
      expect(await cdp.eval('document.querySelector("[data-testid=rule-save]").disabled')).toBe(true);
      await shots(cdp, 'regel-naehe');
      await choose('[data-testid=rule-trigger]', 'alarm');
      await cdp.waitFor('document.querySelector("[data-testid=rule-save]")?.disabled === false', 'Speichern');
      await click('[data-testid=rule-save]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=rule]").length === 1', 'Regel angelegt');
      expect(await text('[data-testid=rule-text]')).toBe('Wenn irgendein Alarm auslöst, dann Szene „Abend“ ausführen');
      expect(await text('[data-testid=rule]')).toContain('Noch nie ausgelöst');

      // Schonzeit nach dem Start (30 s) abwarten
      await cdp.waitFor('window.rc.automation().then((a) => a.graceUntil === null)', 'Schonzeit vorbei', 45_000);

      // Oil Rig: Smart Alarm markieren. Sein Broadcast startet den Countdown; er ist kein Raid-Alarm und nicht
      // „irgendein Alarm“ (der Push dazu wird dem Broadcast zugeordnet)
      expect(await text('[data-testid=oilrig]')).toContain('bitte beides im Spiel prüfen');
      await choose('[data-testid=oilrig-kind]', 'large');
      await cdp.waitFor('window.rc.automation().then((a) => a.oilRigs.length === 1)', 'Oil Rig markiert');
      await lightOff();
      expect(await cdp.eval('window.rc.probe("alarm")')).toBe(true);
      await cdp.waitFor(
        'window.rc.alarms().then((a) => a.timers.some((t) => t.name === "Oil Rig (groß)"))',
        'Oil-Rig-Timer',
      );
      await new Promise((r) => setTimeout(r, 2_500));
      expect(await cdp.eval('window.rc.alarms().then((a) => a.unread)')).toBe(0);
      expect(await lightOn()).toBe(false);
      expect(await text('[data-testid=rule]')).toContain('Noch nie ausgelöst');

      // ein Alarm-Push ohne Broadcast des Empfängers (der Smart Alarm steht noch auf „ausgelöst“) ist ein Raid-Alarm:
      // nach höchstens 2 s läuft die Regel; ein zweiter Oil-Rig-Timer startet nicht
      expect(await cdp.eval('window.rc.probe("alarm")')).toBe(true);
      await cdp.waitFor('!!document.querySelector("[data-testid=rule] [data-testid=last-run]")', 'Regel lief');
      expect(await text('[data-testid=rule] [data-testid=last-run]')).toContain(
        'Szene „Abend“: 1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar',
      );
      expect(await lightOn()).toBe(true);
      expect((await shown()).some((n) => n.title === 'Regel: Alarm')).toBe(true);
      expect((await shown()).some((n) => n.title === 'Raid-Alarm „Alarm Kern“')).toBe(true);
      expect(await cdp.eval('window.rc.alarms().then((a) => a.timers.length)')).toBe(1);
      const events = await cdp.eval<string[]>(
        'window.rc.events({ limit: 50 }).then((p) => p.events.map((e) => e.text))',
      );
      expect(events).toContain('Szene „Abend“: 1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar');
      expect(events).toContain('Szene „Abend“ (Hotkey): 1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar');
      expect(events).toContain('Regel (Alarm): Szene „Abend“: 1 von 2 geschaltet, Tor alt: Gerät nicht erreichbar');
      await shots(cdp, 'regeln');

      // Übersicht: Szenen als Schnellknöpfe im Geräte-Feld
      await click('nav button[data-view=overview]');
      await cdp.waitFor(
        '!!document.querySelector("[data-testid=overview-scenes] [data-testid=scene-run]")',
        'Schnellknopf',
      );
      expect(await text('[data-testid=overview-scenes]')).toContain('Abend');
      expect(await text('[data-testid=overview-timers]')).toContain('Oil Rig (groß)');
      await lightOff();
      await cdp.waitFor(
        'document.querySelector("[data-testid=overview-scenes] [data-testid=scene-run]")?.disabled === false',
        'Schnellknopf bereit',
      );
      await click('[data-testid=overview-scenes] [data-testid=scene-run]');
      await cdp.waitFor('!!document.querySelector("[data-testid=overview-scene-notice]")', 'Ergebnis in der Übersicht');
      expect(await text('[data-testid=overview-scene-notice]')).toContain('Abend: 1 von 2 geschaltet');
      expect(await lightOn()).toBe(true);
      await shots(cdp, 'uebersicht-szenen');

      // Szene löschen mit Rückfrage; die Regel sagt dann, was fehlt
      await click('nav button[data-view=devices]');
      await cdp.waitFor('!!document.querySelector("[data-testid=scene-delete]")', 'Szenen');
      await click('[data-testid=scene-delete]');
      await cdp.waitFor('!!document.querySelector("[data-testid=scene-delete-confirm]")', 'Rückfrage');
      await click('[data-testid=scene-delete-confirm]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=scene-card]").length === 0', 'Szene gelöscht');
      expect(await cdp.eval('window.rc.probe("hotkey", "Ctrl+Alt+Shift+K")')).toBe(false);
      await click('[data-testid=devices-tab-rules]');
      await cdp.waitFor('!!document.querySelector("[data-testid=rule-problem]")', 'Regel ohne Szene');
      expect(await text('[data-testid=rule-problem]')).toBe('Die Szene gibt es nicht mehr.');
    },
    120_000,
  );

  // RCP-0043: Basen mit Notizen und Türcodes. Der Code ist ein erfundener Probe-Wert; die Zwischenablage ist die der Probe.
  it.skipIf(!!packagedApp)(
    '[RCP-0043] Basis anlegen, Code hinzufügen, verdeckt, anzeigen, kopieren (Probe-Zwischenablage), Basis löschen',
    async () => {
      const PROBE_CODE = '90517326';
      const dataDir = tmp();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const inDom = () =>
        cdp.eval<boolean>(`document.documentElement.outerHTML.includes(${JSON.stringify(PROBE_CODE)})`);
      const clip = () => cdp.eval<{ filled: boolean; length: number }>('window.rc.probe("clipboard")');

      await click('nav button[data-view=bases]');
      await cdp.waitFor('!!document.querySelector("[data-testid=bases-empty]")', 'leere Ansicht Basen');
      expect(await text('[data-testid=bases-sub]')).toContain('0 von 20 in diesem Wipe');
      expect(await text('[data-testid=bases-sub]')).toContain('per Steam am Companion-Server anmelden');
      await shots(cdp, 'basen-leer');

      // ein eigener Marker der Karte, mit dem die Basis verknüpft wird
      await cdp.waitFor('window.rc.map().then((m) => m.status === "ok")', 'Karte geladen', 30_000);
      expect(
        await cdp.eval(`window.rc.map().then((m) => window.rc.saveMapItem({ relayId: m.relayId, wipe: m.map.wipe }, null, {
          kind: "marker", name: "Zuhause", note: "", color: "green", icon: "home",
          x: m.map.mapSize / 2, y: m.map.mapSize / 2, x2: null, y2: null, radius: null, visibility: "own",
        })).then((r) => r.ok)`),
      ).toBe(true);

      // Basis anlegen
      await click('[data-testid=base-new-empty]');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-form]")', 'Formular Basis');
      expect(await cdp.eval('document.querySelector("[data-testid=base-save]").disabled')).toBe(true);
      await typeInto(cdp, '[data-testid=base-name]', 'Hauptbasis');
      await typeInto(cdp, '[data-testid=base-note]', 'Eingang im Norden.\nTC im Keller.');
      await cdp.waitFor('document.querySelectorAll("[data-testid=base-marker] option").length === 2', 'Marker wählbar');
      await cdp.eval(`(() => {
        const el = document.querySelector("[data-testid=base-marker]");
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(el, el.options[1].value);
        el.dispatchEvent(new Event("change", { bubbles: true }));
      })()`);
      await click('[data-testid=base-device][data-entity="4711"]');
      await shots(cdp, 'basen-formular');
      await click('[data-testid=base-save]');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-detail]")', 'Basis angelegt');
      expect(await text('[data-testid=base-title]')).toBe('Hauptbasis');
      expect(await text('[data-testid=base-marker-line]')).toContain('Marker „Zuhause“');
      expect(await text('[data-testid=base-note-text]')).toBe('Eingang im Norden.\nTC im Keller.');
      expect(await text('[data-testid=base-refs]')).toContain('Licht Base');
      expect(await text('[data-testid=codes-empty]')).toBe('Noch kein Code eingetragen.');

      // Code hinzufügen: nur Ziffern, danach verdeckt
      await click('[data-testid=code-new]');
      await cdp.waitFor('!!document.querySelector("[data-testid=code-form]")', 'Formular Code');
      await typeInto(cdp, '[data-testid=code-label]', 'Haupttor');
      await typeInto(cdp, '[data-testid=code-value]', '12');
      expect(await cdp.eval('document.querySelector("[data-testid=code-save]").disabled')).toBe(true);
      expect(await cdp.eval('document.querySelector("[data-testid=code-value]").type')).toBe('password');
      await typeInto(cdp, '[data-testid=code-value]', PROBE_CODE);
      await cdp.waitFor('document.querySelector("[data-testid=code-save]")?.disabled === false', 'Speichern');
      await click('[data-testid=code-save]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=code-row]").length === 1', 'Code angelegt');
      expect(await text('[data-testid=code-name]')).toBe('Haupttor');
      expect(await text('[data-testid=code-shown]')).toBe('••••');
      expect(await inDom()).toBe(false);
      // der regelmäßige Stand trägt den Wert nicht
      expect(await cdp.eval(`window.rc.bases().then((s) => JSON.stringify(s).includes("${PROBE_CODE}"))`)).toBe(false);
      expect(await cdp.eval('window.rc.bases().then((s) => s.bases[0].codes.map((c) => c.label))')).toEqual([
        'Haupttor',
      ]);
      await shots(cdp, 'basen-verdeckt');

      // anzeigen und wieder verdecken
      await click('[data-testid=code-toggle]');
      await cdp.waitFor('document.querySelector("[data-testid=code-shown]")?.dataset.open === "true"', 'angezeigt');
      expect(await text('[data-testid=code-shown]')).toBe(PROBE_CODE);
      expect(await text('[data-testid=code-row]')).toContain('s verdeckt');
      await shots(cdp, 'basen-angezeigt');
      await click('[data-testid=code-toggle]');
      await cdp.waitFor('document.querySelector("[data-testid=code-shown]")?.dataset.open === "false"', 'verdeckt');
      expect(await inDom()).toBe(false);
      // Verlassen der Ansicht verdeckt ebenfalls
      await click('[data-testid=code-toggle]');
      await cdp.waitFor('document.querySelector("[data-testid=code-shown]")?.dataset.open === "true"', 'angezeigt');
      await click('nav button[data-view=overview]');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-overview]")', 'Übersicht');
      expect(await inDom()).toBe(false);
      await click('nav button[data-view=bases]');
      await cdp.waitFor('!!document.querySelector("[data-testid=code-row]")', 'zurück in Basen');
      expect(await text('[data-testid=code-shown]')).toBe('••••');

      // kopieren: der Wert geht im Hauptprozess in die Probe-Zwischenablage, nicht in die Oberfläche
      expect(await clip()).toEqual({ filled: false, length: 0 });
      await click('[data-testid=code-copy]');
      await cdp.waitFor('!!document.querySelector("[data-testid=notice]")', 'Meldung');
      expect(await text('[data-testid=notice]')).toBe('Code kopiert. Die Zwischenablage wird in 30 Sekunden geleert.');
      expect(await clip()).toEqual({ filled: true, length: PROBE_CODE.length });
      expect(await inDom()).toBe(false);

      // Sprung zur Karte: der Marker trägt das Kennzeichen der Basis
      await click('[data-testid=base-go-map]');
      await cdp.waitFor(
        '!!document.querySelector("[data-testid=map-base-badge]")',
        'Kennzeichen auf der Karte',
        30_000,
      );
      expect(await cdp.eval('window.rc.map().then((m) => m.items.map((i) => i.base))')).toEqual(['Hauptbasis']);
      await shots(cdp, 'basen-karte');
      expect(await inDom()).toBe(false);

      // Basis löschen, mit Rückfrage
      await click('nav button[data-view=bases]');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-delete]")', 'Basis');
      await click('[data-testid=base-delete]');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-delete-confirm]")', 'Rückfrage');
      expect(await text('[data-testid=base-detail]')).toContain('mit Notiz und 1 Code löschen?');
      await click('[data-testid=base-delete-confirm]');
      await cdp.waitFor('!!document.querySelector("[data-testid=bases-empty]")', 'Basis gelöscht');
      expect(await inDom()).toBe(false);
      expect(await cdp.eval('window.rc.map().then((m) => m.items.map((i) => i.base ?? null))')).toEqual([null]);

      // weder Benachrichtigungen noch Ereignisse noch das Probe-Protokoll kennen den Code
      const probe = await cdp.eval<string>(
        'Promise.all([window.rc.probe("state"), window.rc.events({ limit: 100 }), window.rc.alarms()]).then((x) => JSON.stringify(x))',
      );
      expect(probe.includes(PROBE_CODE)).toBe(false);
      // beim Beenden leert die App die Zwischenablage; danach steht der Code weder im Log noch in der Datenbank
      const output = app.output();
      await app.stop();
      expect(output.includes(PROBE_CODE)).toBe(false);
      const log = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(log).toContain('startet');
      expect(log.includes(PROBE_CODE)).toBe(false);
      for (const f of readdirSync(dataDir)) {
        if (!f.startsWith('rust-companion.sqlite')) continue;
        expect(readFileSync(path.join(dataDir, f)).includes(Buffer.from(PROBE_CODE))).toBe(false);
      }
    },
    120_000,
  );

  // RCP-0055: geteilte Basen und Türcodes am unechten Companion-Server. Dresh teilt eine Basis mit zwei Probe-Codes;
  // der eigene Code ist ein erfundener Probe-Wert. In den Bildschirmfotos stehen nur Probe-Codes.
  it.skipIf(!!packagedApp)(
    '[RCP-0055] Basen privat und geteilt: fremde Basis, Teilen mit Rückfrage, „stale_team“, Einstellungen',
    async () => {
      const PROBE_CODE = '73915264';
      const dataDir = tmp();
      const app = await paired(dataDir);
      const { cdp } = app;
      const text = (sel: string) => cdp.eval<string>(`document.querySelector(${JSON.stringify(sel)})?.innerText ?? ""`);
      const click = (sel: string) => cdp.eval(`document.querySelector(${JSON.stringify(sel)}).click()`);
      const nav = (view: string) => click(`nav button[data-view=${view}]`);
      const row = (name: string) =>
        cdp.eval(
          `[...document.querySelectorAll("[data-testid=base-row]")].find((r) => r.innerText.includes(${JSON.stringify(name)})).click()`,
        );

      // per Steam anmelden (RCP-0060: ohne Beitrittscode), Team gemeldet
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-login]")', 'Mit Steam anmelden');
      await typeInto(cdp, '[data-testid=companion-address-input]', 'https://probe.invalid');
      await typeInto(cdp, '[data-testid=companion-device-input]', 'Probe-PC');
      await click('[data-testid=companion-login]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=companion-report]")?.innerText.startsWith("vor")',
        'Team gemeldet',
      );

      // Basen: Dreshs geteilte Basis mit Besitzer, eigene private Basis mit Code
      await nav('bases');
      await cdp.waitFor('!!document.querySelector("[data-testid=bases-team]")', 'geteilte Basen');
      await cdp.waitFor(
        '[...document.querySelectorAll("[data-testid=base-row]")].some((r) => r.innerText.includes("Dreshs Turm"))',
        'Dreshs Basis',
        30_000,
      );
      expect(await text('[data-testid=base-row-shared]')).toBe('von Dresh <b>Fumble</b>');
      await click('[data-testid=base-new]');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-form]")', 'Formular Basis');
      expect(await cdp.eval('document.querySelector("[data-testid=base-vis-own]").getAttribute("aria-checked")')).toBe(
        'true',
      );
      await typeInto(cdp, '[data-testid=base-name]', 'Hauptbasis');
      await typeInto(cdp, '[data-testid=base-note]', 'Eingang im Norden.');
      await click('[data-testid=base-save]');
      await cdp.waitFor('document.querySelector("[data-testid=base-title]")?.innerText === "Hauptbasis"', 'angelegt');
      expect(await text('[data-testid=base-owner]')).toBe('nur für mich sichtbar');
      await click('[data-testid=code-new]');
      await typeInto(cdp, '[data-testid=code-label]', 'Haupttor');
      await typeInto(cdp, '[data-testid=code-value]', PROBE_CODE);
      await cdp.waitFor('document.querySelector("[data-testid=code-save]")?.disabled === false', 'Speichern');
      await click('[data-testid=code-save]');
      await cdp.waitFor('document.querySelectorAll("[data-testid=code-row]").length === 1', 'Code angelegt');

      // fremde Basis: Besitzer, geteilte Codes anzeigen (Probe-Wert von Dresh)
      await row('Dreshs Turm');
      await cdp.waitFor('document.querySelector("[data-testid=base-title]")?.innerText === "Dreshs Turm"', 'Dresh');
      expect(await text('[data-testid=base-owner]')).toBe('geteilt · von Dresh <b>Fumble</b>');
      expect(await cdp.eval('document.querySelectorAll("[data-testid=code-row][data-shared=true]").length')).toBe(2);
      await click('[data-testid=code-toggle]');
      await cdp.waitFor('document.querySelector("[data-testid=code-shown]")?.dataset.open === "true"', 'angezeigt');
      expect(await text('[data-testid=code-shown]')).toBe('2468');
      await shots(cdp, 'basen-team');
      await click('[data-testid=code-toggle]');

      // eigene Basis teilen, dann den Code: Rückfrage beim ersten Mal
      await row('Hauptbasis');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-share]")', 'Teilen');
      await click('[data-testid=base-share]');
      await cdp.waitFor(
        'document.querySelector("[data-testid=base-owner]")?.innerText === "geteilt · deine Basis"',
        'geteilt',
      );
      await cdp.waitFor('!!document.querySelector("[data-testid=code-vis-toggle]")', 'Code teilen');
      await click('[data-testid=code-vis-toggle]');
      await cdp.waitFor('!!document.querySelector("[data-testid=code-share-warning]")', 'Rückfrage');
      const warning = await text('[data-testid=code-share-warning]');
      expect(warning).toContain('Wer den Companion-Server betreibt, kann ihn lesen.');
      expect(warning).toContain('24 Stunden');
      await shots(cdp, 'basen-teilen-rueckfrage');
      await click('[data-testid=code-share-confirm]');
      await cdp.waitFor('!!document.querySelector("[data-testid=code-row][data-shared=true]")', 'Code geteilt');
      expect(await cdp.eval(`window.rc.bases().then((s) => JSON.stringify(s).includes("${PROBE_CODE}"))`)).toBe(false);
      await shots(cdp, 'basen-geteilt');

      // Dreshs App war über einen Tag nicht am Server: nur lesen, Codes nicht abrufbar
      expect(await cdp.eval('window.rc.probe("companion", "mapStale")')).toBe(true);
      await row('Dreshs Turm');
      await cdp.waitFor('!!document.querySelector("[data-testid=base-readonly]")', 'nur lesen', 30_000);
      expect(await text('[data-testid=base-readonly]')).toContain(
        'dessen App war seit über einem Tag nicht am Companion-Server',
      );
      await shots(cdp, 'basen-stale');
      expect(await cdp.eval('window.rc.probe("companion", "mapFresh")')).toBe(true);

      // Einstellungen: Hinweise und „Meine geteilten Basen und Codes am Server löschen“
      await nav('settings');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-bases]")', 'Einstellungen');
      await cdp.eval('document.querySelector("[data-testid=companion-bases]").scrollIntoView({ block: "center" })');
      await click('[data-testid=companion-bases-delete]');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-bases-delete-confirm]")', 'Rückfrage');
      await shots(cdp, 'einstellungen-basen');
      await click('[data-testid=companion-bases-delete-confirm]');
      await cdp.waitFor('!!document.querySelector("[data-testid=companion-note]")', 'gelöscht');
      expect(await text('[data-testid=companion-note]')).toContain(
        'Am Companion-Server gelöscht: 1 geteilte Basis und 1 Code',
      );

      // der geteilte Code stand nie im Log, und nach dem Teilen nicht mehr in der Datenbank der App
      const output = app.output();
      await app.stop();
      expect(output.includes(PROBE_CODE)).toBe(false);
      const log = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      expect(log.includes(PROBE_CODE)).toBe(false);
      for (const f of readdirSync(dataDir)) {
        if (!f.startsWith('rust-companion.sqlite')) continue;
        expect(readFileSync(path.join(dataDir, f)).includes(Buffer.from(PROBE_CODE))).toBe(false);
      }
    },
    150_000,
  );

  // RCP-0045: scheitert der Start des Kerns, bleibt kein Prozess ohne Fenster: Hinweis in der Oberfläche, Log
  it.skipIf(!!packagedApp)(
    '[RCP-0045 Start] ein Fehler beim Start steht im Fenster und im Log; die App bleibt bedienbar',
    async () => {
      const dataDir = tmp();
      const { cdp } = await launch(dataDir, { RC_DESKTOP_FAKE: '1', RC_DESKTOP_FAKE_START_FAIL: '1' });
      await cdp.waitFor('!!document.querySelector("[data-testid=start-error]")', 'Hinweis auf den Fehler beim Start');
      expect(await cdp.eval('document.querySelector("[data-testid=start-error]").innerText')).toBe(
        'Beim Start ist ein Fehler aufgetreten. Teile der App arbeiten womöglich nicht; Näheres steht im Log.',
      );
      const log = readFileSync(path.join(dataDir, 'rust-companion.log'), 'utf8');
      // nur Art und Stelle des Fehlers, nicht seine Meldung
      expect(log).toMatch(/ app: Start unvollständig: Error index\.js:\d+/);
      expect(log).not.toContain('Probe: Start scheitert');
      if (shotDir) {
        mkdirSync(shotDir, { recursive: true });
        writeFileSync(path.join(shotDir, 'rcp-0045-startfehler-hell.png'), await cdp.screenshot());
        await cdp.dark(true);
        writeFileSync(path.join(shotDir, 'rcp-0045-startfehler-dunkel.png'), await cdp.screenshot());
        await cdp.dark(false);
      }
      // die Brücke arbeitet: Zustand lesen, Ansicht wechseln
      expect(await cdp.eval('window.rc.state().then((s) => s.servers.length)')).toBe(0);
      await cdp.eval('document.querySelector("nav button[data-view=settings]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=view-settings]")', 'Einstellungen');
      expect(await cdp.eval('!!document.querySelector("[data-testid=start-error]")')).toBe(true);
    },
    60_000,
  );

  // RCP-0045: Umgebungsvariablen, die Electron oder die Entwicklung umlenken, wirken in der gepackten App nicht
  it.skipIf(!packagedApp)(
    '[RCP-0045 gepackt] `ELECTRON_RENDERER_URL`, `ELECTRON_RUN_AS_NODE` und `RC_DESKTOP_FAKE` ändern nichts',
    async () => {
      const { cdp } = await launch(tmp(), {
        ELECTRON_RENDERER_URL: 'http://127.0.0.1:9/fremd',
        // Fuse `RunAsNode` ist aus: die Exe startet trotzdem als App mit Fenster
        ELECTRON_RUN_AS_NODE: '1',
        RC_DESKTOP_FAKE: '1',
        RC_DESKTOP_FAKE_START_FAIL: '1',
      });
      expect(await cdp.eval('location.protocol')).toBe('file:');
      expect(await cdp.eval('window.rc.info().then((i) => [i.fake, i.startError ?? null])')).toEqual([false, null]);
      expect(await cdp.eval('!!document.querySelector("[data-testid=start-error]")')).toBe(false);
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
