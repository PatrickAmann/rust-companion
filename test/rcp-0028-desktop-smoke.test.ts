// RCP-0028: Rauchtest der gebauten Desktop-App (apps/desktop/out) in einem versteckten Display.
// Läuft nur unter Linux mit installiertem Electron und einem Xvfb; sonst übersprungen (kein Fenster auf dem Bildschirm).
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
    ).toBe(
      'undefined,undefined,alarms|cancelTimer|createTimer|devices|events|info|link|markAlarmsRead|onChanged|onNavigate|onSpeak|onTheme|overview|probe|removeDevice|renameDevice|setSettings|setWipe|settings|state|switchDevice|testNotification|unlink|useServer',
    );
    // RCP-0032: ohne Probe-Modus gibt es den Probe-Kanal nicht
    expect(await cdp.eval('window.rc.probe("alarm").then(() => "ok", () => "abgelehnt")')).toBe('abgelehnt');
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
      // Gegenstände mit ID und Menge, gleiche zusammengezählt (Holz 1000 + 3200)
      expect(storage).toMatch(/ID -151838493\s*4\.200/);
      expect(storage).toMatch(/ID 317398316\s*38/);
      expect(storage).toContain('5 von 24 Plätzen belegt');
      expect(await cdp.eval('document.querySelector("[data-testid=devices-storage] .warn") !== null')).toBe(true);
      expect(await text('[data-testid=cameras-soon]')).toContain('Kameras kommen noch');
      await shot('geraete');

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
      const setInput = (testid: string, value: string) =>
        cdp.eval(`(() => {
          const input = document.querySelector("[data-testid=${testid}]");
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
          input.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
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
      expect(await text('[data-testid=overview-events]')).toContain('Raid-Alarm „Alarm Kern“');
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
      expect(
        await cdp.eval('document.querySelector("[data-testid=setting-teamChat]").getAttribute("aria-checked")'),
      ).toBe('false');
      await cdp.eval('document.querySelector("[data-testid=setting-speech]").click()');
      await cdp.waitFor(
        'document.querySelector("[data-testid=setting-speech]").getAttribute("aria-checked") === "true"',
        'Sprachausgabe an',
      );
      expect(await cdp.eval('window.rc.settings().then((s) => s.speech + "," + s.teamChat + "," + s.silent)')).toBe(
        'true,false,false',
      );
      await cdp.eval('document.querySelector("[data-testid=notify-test]").click()');
      await cdp.waitFor('!!document.querySelector("[data-testid=notify-note]")', 'Test gesendet');
      const afterTest = await probeState();
      expect(afterTest.shown.at(-1)).toMatchObject({ title: 'Test-Benachrichtigung', silent: false });
      expect(afterTest.spoken).toEqual(['Raid-Alarm Test']);
      // Befehle im Teamchat: aus = keine Antwort; eingeschaltet beantwortet die App `!timer`
      await cdp.eval('window.rc.probe("chat", "!timer Ofen 3")');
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
