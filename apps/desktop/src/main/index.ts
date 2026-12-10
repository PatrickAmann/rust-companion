// Hauptprozess der Desktop-App: Datenordner, Datenbank des Kerns, ein Fenster, Brücke zur Oberfläche.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, Notification, shell } from 'electron';
import { openDb, type Db } from '@rust-companion/core/db/index.js';
import { createLog } from '@rust-companion/core/log.js';
import { FacepunchAuth, FacepunchPush, LOGIN_RETURN_URL } from '@rust-companion/core/rustplus/facepunch.js';
import { FacepunchRelay, useProtoFile } from '@rust-companion/core/rustplus/relay.js';
import { CHANNELS } from '../shared/api.js';
import { fileLog } from './applog.js';
import { registerBridge } from './bridge.js';
import { createDesktopCore, type DesktopCore } from './core.js';
import { createFakePorts } from './fake.js';
import { captureLogin } from './login.js';
import type { Notice } from './notify.js';
import { dataDir, dataPaths } from './paths.js';

const TITLEBAR_HEIGHT = 40;
const TICK_MS = 60_000;
/** Takt der Beobachtung im Hintergrund; die Module begrenzen ihre Abfragen selbst (Team 15 s, Zeit 30 s, Info und Geräte 60 s) */
const WATCH_MS = 5_000;
const OPEN_NOTES_MAX = 20;
// Probe-Daten statt Facepunch: nur in der ungepackten App (Rauchtest, Entwicklung ohne Steam)
const fake = !app.isPackaged && process.env.RC_DESKTOP_FAKE === '1';
const dir = dataDir({
  packaged: app.isPackaged,
  exePath: app.getPath('exe'),
  appPath: app.getAppPath(),
  env: process.env,
});
const paths = dataPaths(dir);
// Portabel: auch das Electron-Profil liegt im Datenordner. Muss vor `ready` gesetzt sein.
app.setPath('userData', paths.profile);
app.setPath('sessionData', paths.profile);

let mainWindow: BrowserWindow | undefined;
let db: Db | undefined;
let core: DesktopCore | undefined;
let quitting = false;

const overlay = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: '#1b1e23', symbolColor: '#a3a9b5', height: TITLEBAR_HEIGHT }
    : { color: '#ffffff', symbolColor: '#5b6270', height: TITLEBAR_HEIGHT };

function openExternal(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'rust-companion',
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#16181c' : '#f6f7f9',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
    },
  });
  mainWindow = win;
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  // Fremde Seiten öffnen im Standardbrowser, nie im App-Fenster.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return;
    const dev = process.env.ELECTRON_RENDERER_URL;
    if (!dev || !url.startsWith(dev)) {
      e.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  const dev = process.env.ELECTRON_RENDERER_URL;
  if (dev) void win.loadURL(dev);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'));
}

function showWindow(): void {
  if (!mainWindow) return createWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Windows ordnet Benachrichtigungen über diese Kennung der App zu
  app.setAppUserModelId('org.paddi.rust-companion');
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => app.quit());
  // Erst Push-Empfang und Verbindung beenden, dann die Datenbank schließen
  app.on('before-quit', (e) => {
    if (quitting || !core) return;
    quitting = true;
    e.preventDefault();
    const closing = core;
    void Promise.race([closing.stop(), new Promise((r) => setTimeout(r, 3_000))]).finally(() => {
      db?.$client.close();
      app.quit();
    });
  });
  nativeTheme.on('updated', () => {
    if (!mainWindow) return;
    mainWindow.setTitleBarOverlay(overlay());
    mainWindow.webContents.send(CHANNELS.theme, nativeTheme.shouldUseDarkColors);
  });

  void app.whenReady().then(async () => {
    try {
      mkdirSync(dir, { recursive: true });
      db = openDb(paths.db, { migrationsFolder: path.join(import.meta.dirname, 'drizzle') });
      useProtoFile(path.join(import.meta.dirname, 'proto/rustplus.proto'));
    } catch (e) {
      dialog.showErrorBox(
        'rust-companion',
        `Der Datenordner lässt sich nicht verwenden:\n${dir}\n\n${e instanceof Error ? e.message : String(e)}`,
      );
      app.exit(1);
      return;
    }
    const toFile = fileLog(paths.log);
    const log = createLog((line) => {
      toFile(line);
      if (!app.isPackaged) process.stdout.write(`${line}\n`);
    });
    log('app', `rust-companion ${app.getVersion()} (Desktop) startet${fake ? ', Probe-Daten' : ''}`);
    const ports = fake
      ? await createFakePorts()
      : {
          auth: new FacepunchAuth(),
          push: new FacepunchPush(),
          relay: new FacepunchRelay(),
          returnUrl: LOGIN_RETURN_URL,
        };
    const changed = () => mainWindow?.webContents.send(CHANNELS.changed);
    // Klick auf eine Benachrichtigung: Fenster nach vorn, Ansicht „Alarme & Timer“
    const openAlarms = () => {
      showWindow();
      mainWindow?.webContents.send(CHANNELS.navigate, 'alarms');
    };
    /** Probe-Modus: gezeigte Benachrichtigungen und gesprochene Texte werden nur gezählt */
    const shown: Notice[] = [];
    const spoken: string[] = [];
    /** Hält offene Benachrichtigungen fest, sonst räumt die Speicherverwaltung sie samt Klick-Rückruf weg */
    const open = new Set<Notification>();
    const notify = (n: Notice) => {
      if (fake) return void shown.push(n);
      if (!Notification.isSupported()) return;
      const note = new Notification({ title: n.title, body: n.body, silent: n.silent });
      open.add(note);
      // höchstens die letzten 20 festhalten (ältere bleiben im System stehen, ihr Klick öffnet die Ansicht dann nicht mehr)
      if (open.size > OPEN_NOTES_MAX) open.delete(open.values().next().value as Notification);
      note.on('click', () => {
        open.delete(note);
        openAlarms();
      });
      note.on('close', () => open.delete(note));
      note.on('failed', () => open.delete(note));
      note.show();
    };
    const desktop = createDesktopCore({
      db,
      auth: ports.auth,
      push: ports.push,
      relay: ports.relay,
      log,
      onChange: changed,
      notifier: { show: notify },
      speak: (text) => {
        if (fake) spoken.push(text);
        mainWindow?.webContents.send(CHANNELS.speak, text);
      },
    });
    core = desktop;
    registerBridge(ipcMain, {
      info: () => ({ version: app.getVersion(), dataDir: dir, platform: process.platform, fake }),
      state: () => desktop.state(),
      link: () =>
        desktop.link(() =>
          mainWindow
            ? captureLogin({ parent: mainWindow, loginUrl: ports.auth.loginUrl(), returnUrl: ports.returnUrl })
            : Promise.resolve(null),
        ),
      unlink: () => desktop.unlink(),
      useServer: (id) => desktop.useServer(id),
      overview: () => desktop.overview(),
      devices: () => desktop.devices(),
      switchDevice: (relayId, entityId, on) => desktop.switchDevice(relayId, entityId, on),
      renameDevice: (relayId, entityId, name) => desktop.renameDevice(relayId, entityId, name),
      removeDevice: (relayId, entityId) => desktop.removeDevice(relayId, entityId),
      activity: desktop.activity,
      probe:
        'probe' in ports
          ? (name, arg) => {
              if (name === 'alarm') return ports.probe.alarm();
              if (name === 'team') return ports.probe.team();
              if (name === 'chat') return typeof arg === 'string' && ports.probe.chat(arg.slice(0, 200));
              if (name === 'timer') {
                return typeof arg === 'number' && desktop.startTimer('Probe-Timer', Math.max(100, arg)).ok;
              }
              if (name === 'click') return void openAlarms();
              if (name === 'state') return { shown, spoken, sent: ports.probe.sent() };
              return null;
            }
          : undefined,
      trusted: (event) => !!mainWindow && (event as { sender?: unknown }).sender === mainWindow.webContents,
    });
    desktop.start();
    setInterval(() => desktop.tick(), TICK_MS).unref();
    setInterval(() => desktop.watch(), WATCH_MS).unref();
    createWindow();
  });
}
