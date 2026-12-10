// Hauptprozess der Desktop-App: Datenordner, Datenbank des Kerns, ein Fenster, Brücke zur Oberfläche.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron';
import { openDb, type Db } from '@rust-companion/core/db/index.js';
import { CHANNELS } from '../shared/api.js';
import { registerBridge } from './bridge.js';
import { dataDir, dataPaths } from './paths.js';
import { listServers } from './servers.js';

const TITLEBAR_HEIGHT = 40;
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
  app.on('second-instance', showWindow);
  app.on('window-all-closed', () => app.quit());
  app.on('quit', () => db?.$client.close());
  nativeTheme.on('updated', () => {
    if (!mainWindow) return;
    mainWindow.setTitleBarOverlay(overlay());
    mainWindow.webContents.send(CHANNELS.theme, nativeTheme.shouldUseDarkColors);
  });

  void app.whenReady().then(() => {
    try {
      mkdirSync(dir, { recursive: true });
      db = openDb(paths.db, { migrationsFolder: path.join(import.meta.dirname, 'drizzle') });
    } catch (e) {
      dialog.showErrorBox(
        'rust-companion',
        `Der Datenordner lässt sich nicht verwenden:\n${dir}\n\n${e instanceof Error ? e.message : String(e)}`,
      );
      app.exit(1);
      return;
    }
    const opened = db;
    registerBridge(ipcMain, {
      info: () => ({ version: app.getVersion(), dataDir: dir, platform: process.platform }),
      servers: () => listServers(opened),
      trusted: (event) => !!mainWindow && (event as { sender?: unknown }).sender === mainWindow.webContents,
    });
    createWindow();
  });
}
