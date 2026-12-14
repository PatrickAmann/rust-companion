// Hauptprozess der Desktop-App: Datenordner, Datenbank des Kerns, Hauptfenster und Minimap, Brücke zur Oberfläche.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  nativeTheme,
  Notification,
  screen,
  shell,
} from 'electron';
import { openDb, type Db } from '@rust-companion/core/db/index.js';
import { createLog } from '@rust-companion/core/log.js';
import { FacepunchAuth, FacepunchPush, LOGIN_RETURN_URL } from '@rust-companion/core/rustplus/facepunch.js';
import { FacepunchRelay, useProtoFile } from '@rust-companion/core/rustplus/relay.js';
import { CHANNELS } from '../shared/api.js';
import { describeError, fileLog } from './applog.js';
import { AUTO_TICK_MS } from './autoserver.js';
import type { ClipboardPort } from './bases.js';
import { registerBridge } from './bridge.js';
import { createCameraRecorder } from './camera-record.js';
import { fileThumbCache } from './cameras.js';
import { createDesktopCore, type DesktopCore } from './core.js';
import { companionApi, companionPublicApi } from './companion-api.js';
import { captureCompanionLogin } from './companion-login.js';
import { clearLoginSession } from './login-session.js';
import { createFakePorts, createFakeRustLog } from './fake.js';
import { memoryHotkeys, type HotkeyPort } from './hotkeys.js';
import { captureLogin } from './login.js';
import { fileMapCache } from './map.js';
import { createMinimap, MINIMAP_MIN_HEIGHT, MINIMAP_MIN_WIDTH, type Bounds, type Minimap } from './minimap.js';
import type { Notice } from './notify.js';
import { dataDir, dataPaths } from './paths.js';
import { createOnboarding } from './onboarding.js';
import { retireLocalTracker } from './retire.js';
import { nodeClientFiles } from './rustclient.js';
import { createStore, secureDelete } from './settings.js';
import { githubReleases } from './update.js';
import { createFakeUpdate } from './fake-update.js';
import { createUpdateInstaller, githubDownloads, NO_SWAP, UPDATE_PUBLIC_KEY } from './updater.js';
import { windowsSwap } from './updater-swap.js';
import { createBatcher, isOwnSender, sendToWindows } from './windows.js';

const TITLEBAR_HEIGHT = 40;
const TICK_MS = 60_000;
/**
 * Takt der Beobachtung im Hintergrund; die Module begrenzen ihre Abfragen je Art selbst (Team 15 s, Zeit 30 s, Info
 * und je Gerät 60 s), die Summe hält die gemeinsame Drossel unter dem Kontingent von Rust+ (`throttle.ts`)
 */
const WATCH_MS = 5_000;
const OPEN_NOTES_MAX = 20;
// Probe-Daten statt Facepunch: nur in der ungepackten App (Rauchtest, Entwicklung ohne Steam)
const fake = !app.isPackaged && process.env.RC_DESKTOP_FAKE === '1';
// Probe-Modus: der Start scheitert absichtlich (Rauchtest der Fehlermeldung, RCP-0045)
const failStart = fake && process.env.RC_DESKTOP_FAKE_START_FAIL === '1';
// Adresse des Entwicklungsservers (`electron-vite dev`): nur in der ungepackten App. Gepackt lüde sonst jede in der
// Umgebung stehende Adresse mit voller Brücke in die Fenster (RCP-0045).
const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
/** Gehört die Adresse zum Entwicklungsserver (gleicher Ursprung)? */
function isDevUrl(url: string): boolean {
  if (!devUrl) return false;
  try {
    return new URL(url).origin === new URL(devUrl).origin;
  } catch {
    return false;
  }
}
// Kamera-Broadcasts mitschreiben, um den Dekodierer an echten Daten zu prüfen: nur in der ungepackten App
const recordCameras = !app.isPackaged && process.env.RC_DESKTOP_CAMERA_RECORD === '1';
// Suche nach einer neuen Version: echt bei GitHub fragt nur die gepackte App. Ungepackt (Entwicklung) nur mit
// `RC_DESKTOP_UPDATE_CHECK=1`; `RC_DESKTOP_NO_UPDATE_CHECK=1` schaltet sie überall ab (Tests, Rauchtest).
// Im Probe-Modus gibt es ohnehin nur eine unechte Quelle.
const noUpdateCheck = process.env.RC_DESKTOP_NO_UPDATE_CHECK === '1';
const realUpdateCheck = !noUpdateCheck && (app.isPackaged || process.env.RC_DESKTOP_UPDATE_CHECK === '1');
// Einrichtungs-Assistent (RCP-0058): `RC_DESKTOP_NO_ONBOARDING=1` lässt ihn nie von selbst erscheinen (Tests,
// Rauchtest; gepackt wie ungepackt). Von Hand bleibt er über die Einstellungen startbar.
const noOnboarding = process.env.RC_DESKTOP_NO_ONBOARDING === '1';
/** So oft prüft die App, ob die nächste Suche fällig ist (gefragt wird höchstens einmal in 24 h) */
const UPDATE_TICK_MS = 10 * 60_000;
/** Takt der Kameras (Abo erneuern, ruhen lassen); ohne offene Kamera ohne Wirkung */
const CAMERA_TICK_MS = 1_000;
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
/** Minimap: zweites, gewöhnliches Fenster mit derselben Oberfläche (RCP-0034) */
let minimapWindow: BrowserWindow | undefined;
let minimap: Minimap | undefined;
/** Das Hauptfenster ist zu: die App endet, die Minimap geht mit zu und gilt weiter als „war offen“ */
let mainClosed = false;
/** Nach dem Schließen der Minimap so lange warten, ob gleich auch die App endet (das System schließt alle Fenster) */
const MINIMAP_CLOSE_WAIT_MS = 400;
let db: Db | undefined;
/** Die Datenbank ist geschlossen: danach schreibt nichts mehr */
let dbClosed = false;
let core: DesktopCore | undefined;
let quitting = false;
/** Wiederkehrende Zeitgeber des Hauptprozesses; `before-quit` löscht sie, bevor die Datenbank schließt */
const intervals: NodeJS.Timeout[] = [];
const every = (ms: number, run: () => void): void => {
  const timer = setInterval(run, ms);
  timer.unref();
  intervals.push(timer);
};
/** Schreibt ins App-Log, sobald es das gibt (vorher nur ungepackt auf die Konsole) */
let appLog: ((area: string, text: string) => void) | undefined;
/** Der Start ist nicht ganz gelungen: die Oberfläche zeigt es an (`AppInfo.startError`) */
let startError: string | undefined;
/** Merkt Lage und Größe der Minimap, solange ihr Fenster besteht */
let rememberMinimap: (() => void) | undefined;

// Unbehandelte Ausnahmen und Ablehnungen im Hauptprozess: ins Log statt in Electrons Fehlerdialog. Nur Art und
// Stelle des Fehlers, nie seine Meldung (sie kann Pfade, Adressen oder Werte enthalten).
const unhandled = (what: string) => (e: unknown) => {
  const line = `${what}: ${describeError(e)}`;
  if (appLog) appLog('app', line);
  else if (!app.isPackaged) process.stderr.write(`${line}\n`);
};
process.on('uncaughtException', unhandled('Unbehandelte Ausnahme'));
process.on('unhandledRejection', unhandled('Unbehandelte Ablehnung'));

const overlay = () =>
  nativeTheme.shouldUseDarkColors
    ? { color: '#1b1e23', symbolColor: '#a3a9b5', height: TITLEBAR_HEIGHT }
    : { color: '#ffffff', symbolColor: '#5b6270', height: TITLEBAR_HEIGHT };

/** Nur die Art eines Fehlers fürs Log: Meldungen des Dateisystems enthalten Pfade */
const errorKind = (e: unknown): string => (e instanceof Error ? e.name : 'Fehler');

function openExternal(url: string): void {
  if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
}

/** Beide Fenster der App laufen gleich abgeschottet: Sandbox, getrennte Welten, kein Node, dieselbe Brücke */
const webPreferences = () => ({
  preload: path.join(import.meta.dirname, '../preload/index.cjs'),
  contextIsolation: true,
  sandbox: true,
  nodeIntegration: false,
  webSecurity: true,
});
/** App-Icon (RCP-0039); der Build legt es neben den Hauptprozess */
const ICON = path.join(import.meta.dirname, 'icon.png');
// Unter Windows kommt das Fenster-Icon aus der Exe; unter Linux braucht jedes Fenster die Datei
const windowIcon = () => (process.platform === 'linux' ? ICON : undefined);
const background = () => (nativeTheme.shouldUseDarkColors ? '#16181c' : '#f6f7f9');

/** Lädt die Oberfläche in ein eigenes Fenster; `view` wählt die Ansicht des Fensters (Minimap) */
function loadApp(win: BrowserWindow, view?: string): void {
  win.removeMenu();
  win.once('ready-to-show', () => win.show());
  // Fremde Seiten öffnen im Standardbrowser, nie im App-Fenster.
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (url === win.webContents.getURL()) return;
    if (!isDevUrl(url)) {
      e.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  if (devUrl) void win.loadURL(view ? `${devUrl}?view=${view}` : devUrl);
  else void win.loadFile(path.join(import.meta.dirname, '../renderer/index.html'), view ? { query: { view } } : {});
}

/**
 * Live-Bilder der Kameras laufen nur für ein sichtbares Fenster: versteckt oder minimiert ruht das Abo,
 * mit dem Schließen endet es.
 */
function watchVisibility(win: BrowserWindow, viewer: string): void {
  const set = (on: boolean) => () => core?.cameras.visible(viewer, on);
  win.on('hide', set(false));
  win.on('minimize', set(false));
  win.on('show', set(true));
  win.on('restore', set(true));
  win.on('closed', () => core?.cameras.gone(viewer));
}

function createWindow(): void {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    show: false,
    title: 'rust-companion',
    icon: windowIcon(),
    backgroundColor: background(),
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(),
    webPreferences: webPreferences(),
  });
  mainWindow = win;
  watchVisibility(win, 'main');
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = undefined;
    // Schließen des Hauptfensters beendet die App samt Minimap
    mainClosed = true;
    minimapWindow?.close();
  });
  loadApp(win);
}

/**
 * Fenster der Minimap: ein gewöhnliches Fenster mit Rahmen und Titelleiste des Systems. Es hält sich nicht über
 * anderen Fenstern, lässt keine Klicks durch und ist nicht durchsichtig; die Deckkraft ist die des ganzen Fensters.
 */
function createMinimapWindow(bounds: Bounds, opacity: number): void {
  const win = new BrowserWindow({
    ...bounds,
    minWidth: MINIMAP_MIN_WIDTH,
    minHeight: MINIMAP_MIN_HEIGHT,
    show: false,
    title: 'Minimap – rust-companion',
    icon: windowIcon(),
    backgroundColor: background(),
    webPreferences: webPreferences(),
  });
  minimapWindow = win;
  watchVisibility(win, 'minimap');
  win.setOpacity(opacity);
  let timer: NodeJS.Timeout | undefined;
  const remember = () => {
    clearTimeout(timer);
    // nach dem Schließen der Datenbank (Beenden) wird nichts mehr gemerkt: `before-quit` hat es schon getan
    if (dbClosed || win.isDestroyed()) return;
    try {
      minimap?.moved(win.getNormalBounds());
    } catch (e) {
      appLog?.('app', `Minimap: Lage nicht gemerkt (${errorKind(e)})`);
    }
  };
  rememberMinimap = remember;
  const later = () => {
    clearTimeout(timer);
    timer = setTimeout(remember, 400);
  };
  win.on('move', later);
  win.on('resize', later);
  /** Wurde das Schließen schon bewertet? */
  let noted = false;
  const gone = () => {
    // ab jetzt gilt die Minimap als zu (das Fenster selbst verschwindet einen Augenblick später)
    if (minimapWindow === win) minimapWindow = undefined;
    if (noted) return;
    noted = true;
    // Der Nutzer hat nur die Minimap geschlossen, wenn die App danach weiterläuft. Schließt das System alle Fenster
    // (Abmelden, Beenden) und trifft die Minimap zuerst, ist kurz darauf das Hauptfenster zu oder die App endet:
    // dann bleibt sie als „offen“ gemerkt.
    setTimeout(() => {
      if (quitting || mainClosed || !mainWindow || mainWindow.isDestroyed()) return;
      // inzwischen wieder geöffnet: nichts zu merken
      if (minimapWindow) return;
      minimap?.closedByUser();
    }, MINIMAP_CLOSE_WAIT_MS);
    // die Oberfläche erfährt sofort, dass das Fenster zu ist
    if (!quitting && !mainClosed) changed();
  };
  win.on('close', () => {
    remember();
    gone();
  });
  // schließt die Oberfläche das Fenster selbst, kommt nur dieses Ereignis
  win.on('closed', () => {
    clearTimeout(timer);
    if (rememberMinimap === remember) rememberMinimap = undefined;
    gone();
  });
  loadApp(win, 'minimap');
}

/** Meldung an beide Fenster der App */
function sendAll(channel: string, ...args: unknown[]): void {
  sendToWindows([mainWindow, minimapWindow], channel, ...args);
}

/**
 * Der Zustand hat sich geändert: die Fenster laden neu. Gehäufte Meldungen (viele Module melden in derselben
 * Sekunde) gehen gesammelt hinaus, höchstens eine je 150 ms.
 */
const changed = createBatcher(() => sendAll(CHANNELS.changed));

function showWindow(): void {
  // eine zweite Instanz während des Beendens öffnet kein Fenster mehr (der Kern hält schon an)
  if (quitting || mainClosed) return;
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
  // Fragt eine Seite (Anmelde-Fenster, Server, Steam) nach einem Client-Zertifikat, bietet die App nie eines an: sonst
  // könnte ein Zertifikat aus dem Speicher des Systems an einen fremden Server gehen (gilt für alle Fenster)
  app.on('select-client-certificate', (e, _wc, _url, _list, callback) => {
    e.preventDefault();
    callback();
  });
  // Erst Push-Empfang und Verbindung beenden, dann die Datenbank schließen
  app.on('before-quit', (e) => {
    if (quitting || !core) return;
    quitting = true;
    e.preventDefault();
    // nichts läuft mehr an, was nach dem Schließen der Datenbank noch schreiben könnte
    for (const timer of intervals) clearInterval(timer);
    intervals.length = 0;
    changed.stop();
    // Lage der Minimap jetzt merken: ihr `close` kommt erst, wenn die Datenbank zu ist
    rememberMinimap?.();
    const closing = core;
    void Promise.race([closing.stop(), new Promise((r) => setTimeout(r, 3_000))]).finally(() => {
      dbClosed = true;
      try {
        db?.$client.close();
      } catch (err) {
        appLog?.('app', `Datenbank schließen: ${errorKind(err)}`);
      }
      app.quit();
    });
  });
  // Sicherheitsnetz: beim Beenden ist keine Tastenkombination mehr angemeldet (`core.stop()` meldet sie schon ab)
  app.on('will-quit', () => globalShortcut.unregisterAll());
  nativeTheme.on('updated', () => {
    mainWindow?.setTitleBarOverlay(overlay());
    sendAll(CHANNELS.theme, nativeTheme.shouldUseDarkColors);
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
    appLog = log;
    log('app', `rust-companion ${app.getVersion()} (Desktop) startet${fake ? ', Probe-Daten' : ''}`);
    // einmal für die ganze App: gelöschte Werte (Türcodes, Tokens, Kopplung, Protokoll) überschreibt SQLite mit Nullen
    secureDelete(db, log);
    // RCP-0061: eigener Battlemetrics-Token, Steam-Schlüssel, Geräte-Token von Hand und lokale Trackerliste gibt es
    // nicht mehr; einmal löschen (sicher), bevor ein Modul sie liest. Scheitert es, startet die App trotzdem.
    try {
      retireLocalTracker(db, log);
    } catch (e) {
      log('app', `Aufräumen (RCP-0061) fehlgeschlagen: ${describeError(e)}`);
    }
    try {
      await assemble(db, log);
    } catch (e) {
      // ohne Kern und Brücke gibt es nichts zu zeigen: melden und beenden, statt ohne Fenster weiterzulaufen
      log('app', `Start fehlgeschlagen: ${describeError(e)}`);
      dialog.showErrorBox(
        'rust-companion',
        `Die App konnte nicht starten (${errorKind(e)}). Näheres steht im Log:\n${paths.log}`,
      );
      app.exit(1);
    }
  });
}

/** Baut Kern, Minimap und Brücke, öffnet das Fenster und startet danach den Kern */
async function assemble(db: Db, log: ReturnType<typeof createLog>): Promise<void> {
  const ports = fake
    ? await createFakePorts({
        mapSize: Number(process.env.RC_DESKTOP_FAKE_MAP) || undefined,
        // gestelltes neuestes Release, z. B. `v9.9.9` (Rauchtest, Oberfläche des Hinweises)
        release: process.env.RC_DESKTOP_FAKE_RELEASE?.slice(0, 40),
      })
    : {
        auth: new FacepunchAuth(),
        push: new FacepunchPush(),
        relay: new FacepunchRelay(),
        returnUrl: LOGIN_RETURN_URL,
      };
  // Klick auf eine Benachrichtigung: Fenster nach vorn, Ansicht „Alarme & Timer“
  const openAlarms = () => {
    showWindow();
    mainWindow?.webContents.send(CHANNELS.navigate, 'alarms');
  };
  /** Probe-Modus: gezeigte Benachrichtigungen und gesprochene Texte werden nur gezählt */
  const shown: Notice[] = [];
  const spoken: string[] = [];
  /** Probe-Modus: Adressen, die die App im Browser geöffnet hätte */
  const opened: string[] = [];
  /** RCP-0060: wie oft die geteilte Sitzung der Anmeldefenster geleert wurde (Probe-Modus, Rauchtest) */
  let loginSessionClears = 0;
  /** Hält offene Benachrichtigungen fest, sonst räumt die Speicherverwaltung sie samt Klick-Rückruf weg */
  const open = new Set<Notification>();
  const notify = (n: Notice) => {
    if (fake) return void shown.push(n);
    if (!Notification.isSupported()) return;
    const note = new Notification({ title: n.title, body: n.body, silent: n.silent, icon: ICON });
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
  // Globale Hotkeys (RCP-0042): nur Tastendruck an die App, nichts geht ins Spiel. Im Probe-Modus wird nie eine
  // echte Taste belegt; der Rauchtest löst die Kombination über die Probe aus.
  const probeHotkeys = fake ? memoryHotkeys() : undefined;
  const hotkeys: HotkeyPort = probeHotkeys ?? {
    register: (hotkey, onPress) => globalShortcut.register(hotkey, onPress),
    unregister: (hotkey) => globalShortcut.unregister(hotkey),
    unregisterAll: () => globalShortcut.unregisterAll(),
  };
  // Zwischenablage für Türcodes (RCP-0043). Im Probe-Modus bleibt die echte Zwischenablage unberührt.
  let probeClip = '';
  const clip: ClipboardPort = fake
    ? {
        read: async () => probeClip,
        write: async (text) => void (probeClip = text),
        clear: () => void (probeClip = ''),
      }
    : {
        read: () => clipboard.readText(),
        write: (text) => clipboard.writeText(text),
        clear: () => clipboard.clear(),
      };
  // Probe-Modus (RCP-0048): ein eigener „Rust-Ordner“ im Datenordner, den erst `probe('fight', 'init')` anlegt. Die
  // App schreibt nie in einen Ordner des Spiels; ist `RC_DESKTOP_RUST_DIR` von außen gesetzt, schreibt die Probe nichts.
  const probeRust =
    fake && !process.env.RC_DESKTOP_RUST_DIR?.trim() ? path.join(path.dirname(paths.db), 'probe-rust') : undefined;
  const probeLog = createFakeRustLog();
  const probeFight = (kind: unknown): boolean => {
    if (!probeRust) return false;
    const file = path.join(probeRust, 'output_log.txt');
    if (kind === 'init') {
      mkdirSync(probeRust, { recursive: true });
      writeFileSync(file, probeLog.lines('start', Date.now()));
      return true;
    }
    if (kind !== 'death' && kind !== 'log' && kind !== 'env' && kind !== 'reuse') return false;
    appendFileSync(file, probeLog.lines(kind, Date.now()));
    return true;
  };
  // Ordnerauswahl des Systems für den Rust-Ordner (RCP-0048). Im Probe-Modus nie ein echter Dialog: die Probe gibt
  // vor, was „gewählt“ wird (`probe('pickFolder', <ordner>)`, ohne Angabe: abgebrochen).
  let probePick: string | undefined;
  const pickFolder = async (start: string | undefined): Promise<string | undefined> => {
    if (fake) return probePick;
    if (!mainWindow || mainWindow.isDestroyed()) return undefined;
    const r = await dialog.showOpenDialog(mainWindow, {
      title: 'Ordner des Rust-Clients wählen',
      properties: ['openDirectory'],
      ...(start ? { defaultPath: start } : {}),
    });
    return r.canceled ? undefined : r.filePaths[0];
  };
  // Auto-Updater (RCP-0062): echt tauscht nur die gepackte Windows-App; im Probe-Modus ein gestelltes Release mit eigenem
  // Probe-Schlüssel (ohne Netz, der Tausch nur gezählt). Ungepackt ohne Probe-Modus und unter Linux: kein Tausch.
  const fakeUpdate = fake
    ? createFakeUpdate({
        release: process.env.RC_DESKTOP_FAKE_RELEASE?.slice(0, 40),
        dir: path.join(path.dirname(paths.db), 'probe-update'),
      })
    : undefined;
  const installer = createUpdateInstaller({
    version: app.getVersion(),
    publicKey: fakeUpdate ? fakeUpdate.key : UPDATE_PUBLIC_KEY,
    downloads: githubDownloads(app.getVersion(), fakeUpdate ? fakeUpdate.fetcher : fetch),
    swap: fakeUpdate
      ? fakeUpdate.swap
      : app.isPackaged && process.platform === 'win32'
        ? windowsSwap({
            exePath: app.getPath('exe'),
            dataDir: dir,
            version: app.getVersion(),
            pid: process.pid,
            systemRoot: process.env.SystemRoot,
            quit: () => app.quit(),
          })
        : NO_SWAP,
    // nicht während eines Anmeldefensters (Kopplung, Companion-Server) und nicht, während die App endet
    blocked: () => {
      if (quitting) return 'Die App wird gerade beendet.';
      const others = BrowserWindow.getAllWindows().some(
        (w) => !w.isDestroyed() && w !== mainWindow && w !== minimapWindow,
      );
      return others ? 'Erst das Anmeldefenster schließen, dann aktualisieren.' : undefined;
    },
    log,
    onChange: changed,
  });
  const desktop = createDesktopCore({
    db,
    hotkeys,
    clipboard: clip,
    auth: ports.auth,
    push: ports.push,
    relay: ports.relay,
    log,
    onChange: changed,
    notifier: { show: notify },
    mapCache: fileMapCache(paths.maps, log),
    cameraThumbs: fileThumbCache(paths.cameras, log),
    cameraRecord: recordCameras ? createCameraRecorder(paths.cameraRecordings, Date.now, log) : undefined,
    speak: (text) => {
      if (fake) spoken.push(text);
      mainWindow?.webContents.send(CHANNELS.speak, text);
    },
    client: {
      files: nodeClientFiles(),
      env: {
        platform: process.platform,
        env: probeRust ? { ...process.env, RC_DESKTOP_RUST_DIR: probeRust } : process.env,
        home: homedir(),
      },
      pickFolder,
    },
    updates: {
      version: app.getVersion(),
      source: 'release' in ports ? ports.release : realUpdateCheck ? githubReleases(app.getVersion()) : undefined,
      installer,
    },
    // Companion-Server (RCP-0051): nur die Adresse, die der Nutzer einträgt; im Probe-Modus im Speicher, ohne Netz
    companionApi: 'companion' in ports ? ports.companion : (address, token) => companionApi(address, token),
    // Anmeldung per Steam (RCP-0052): eigenes Fenster nur hier; im Probe-Modus gestellt (ohne Fenster, ohne Netz)
    companionLogin:
      'companionLogin' in ports
        ? ports.companionLogin
        : {
            public: (address) => companionPublicApi(address),
            account: (address, token) => companionApi(address, token),
            window: (address, startUrl) =>
              mainWindow && !mainWindow.isDestroyed()
                ? captureCompanionLogin({ parent: mainWindow, address, startUrl })
                : Promise.resolve(null),
          },
    // „Server einrichten“ (RCP-0057): dasselbe Facepunch-Fenster wie bei der eigenen Kopplung (im Probe-Modus mit der
    // gestellten Anmeldeseite); der Rücksprung geht nur an den Companion-Server, die App löst ihn nie ein
    // RCP-0060: geteilte Sitzung der Anmeldefenster leeren (Kopplung entfernen, vom Companion-Server abmelden); im
    // Probe-Modus zusätzlich gezählt
    clearLoginSession: () => {
      loginSessionClears += 1;
      clearLoginSession();
    },
    companionSetupWindow: () =>
      mainWindow && !mainWindow.isDestroyed()
        ? captureLogin({
            parent: mainWindow,
            loginUrl: ports.auth.loginUrl(),
            returnUrl: ports.returnUrl,
            title: 'Rust+-Account für den Companion-Server koppeln',
          })
        : Promise.resolve(null),
  });
  core = desktop;
  const area = (d: Electron.Display): Bounds => ({ ...d.workArea });
  const mini = createMinimap({
    store: createStore(db),
    onChange: changed,
    window: {
      isOpen: () => !!minimapWindow && !minimapWindow.isDestroyed(),
      open: createMinimapWindow,
      close: () => minimapWindow?.close(),
      setOpacity: (opacity) => minimapWindow?.setOpacity(opacity),
      setBounds: (bounds) => minimapWindow?.setBounds(bounds),
      displays: () => ({ all: screen.getAllDisplays().map(area), primary: area(screen.getPrimaryDisplay()) }),
      // Electron setzt die Deckkraft eines Fensters nur unter Windows und macOS um
      opacitySupported: process.platform !== 'linux',
    },
  });
  minimap = mini;
  const onboarding = createOnboarding({
    store: createStore(db),
    linked: () => desktop.state().account !== null,
    noAuto: noOnboarding,
  });
  /** Probe-Modus: Zahl der Änderungen an der Minimap aus der Oberfläche (der Rauchtest prüft, dass sie nicht von selbst kommen) */
  let minimapSets = 0;
  registerBridge(ipcMain, {
    info: () => ({ version: app.getVersion(), dataDir: dir, platform: process.platform, fake, startError }),
    state: () => desktop.state(),
    link: () =>
      desktop.link(() =>
        mainWindow
          ? captureLogin({ parent: mainWindow, loginUrl: ports.auth.loginUrl(), returnUrl: ports.returnUrl })
          : Promise.resolve(null),
      ),
    unlink: () => desktop.unlink(),
    useServer: (id) => desktop.useServer(id),
    serverSetup: desktop.serverSetup,
    overview: () => desktop.overview(),
    devices: () => desktop.devices(),
    switchDevice: (relayId, entityId, on) => desktop.switchDevice(relayId, entityId, on),
    renameDevice: (relayId, entityId, name) => desktop.renameDevice(relayId, entityId, name),
    removeDevice: (relayId, entityId) => desktop.removeDevice(relayId, entityId),
    activity: desktop.activity,
    map: desktop.map,
    stats: desktop.stats,
    cameras: desktop.cameras,
    autoServer: desktop.autoServer,
    fights: desktop.fights,
    update: desktop.update,
    automation: desktop.automation,
    openRelease: () => {
      // die Adresse baut `update.ts` aus dem geprüften Tag; aus der Oberfläche kommt keine
      const url = desktop.update.url();
      if (!url) return false;
      if (fake) opened.push(url);
      else void shell.openExternal(url);
      return true;
    },
    bases: desktop.bases,
    sharedBases: desktop.sharedBases,
    companion: desktop.companion,
    onboarding,
    viewer: (event) => {
      const sender = (event as { sender?: unknown }).sender;
      if (isOwnSender(sender, [mainWindow])) return 'main';
      return isOwnSender(sender, [minimapWindow]) ? 'minimap' : undefined;
    },
    minimap: {
      state: () => mini.state(),
      set: (patch) => {
        minimapSets++;
        return mini.set(patch);
      },
      reset: () => mini.reset(),
    },
    probe:
      'probe' in ports
        ? (name, arg) => {
            if (name === 'alarm') return ports.probe.alarm();
            if (name === 'team') return ports.probe.team();
            if (name === 'death') return ports.probe.death();
            // eine gestellte Vorgeschichte (Wege, Tode, Standzeiten) für Statistik und Karte
            if (name === 'stats') return desktop.feedStats(ports.probe.session());
            if (name === 'chat') return typeof arg === 'string' && ports.probe.chat(arg.slice(0, 200));
            if (name === 'timer') {
              return typeof arg === 'number' && desktop.startTimer('Probe-Timer', Math.max(100, arg)).ok;
            }
            if (name === 'click') return void openAlarms();
            // Kämpfe (RCP-0048): Probe-Log anlegen (`init`), Todesmeldung (`death`) oder Kampf-Log (`log`) anhängen
            if (name === 'fight') return probeFight(arg);
            // Ordnerauswahl (RCP-0048): was der nächste „Dialog“ liefert; ohne Text: abgebrochen
            if (name === 'pickFolder') {
              probePick = typeof arg === 'string' && arg.length <= 400 ? arg : undefined;
              return true;
            }
            // Companion-Server (RCP-0051): erreichbar, nicht erreichbar, Token abgelehnt; danach sofort ein Abruf
            // RCP-0052: `steam`/`noSteam` (Anmeldung angeboten?), `self`/`other` (wer sich bei „Steam“ anmeldet),
            // `kicked`/`team` (Dresh meldet dich nicht mehr/wieder als Teammitglied)
            if (name === 'companion') {
              if (typeof arg !== 'string' || !ports.probe.companion(arg as never)) return false;
              // RCP-0057: `operator`/`noOperator` gilt sofort auch für „Server einrichten“
              return Promise.all([desktop.companion.check(), desktop.serverSetup.refresh()]).then(() => true);
            }
            // Hotkey gedrückt (RCP-0042): `false`, wenn die Kombination nicht angemeldet ist
            if (name === 'hotkey') return typeof arg === 'string' && !!probeHotkeys?.press(arg.slice(0, 40));
            // Einrichtungs-Assistent (RCP-0058): wieder wie beim ersten Start (offen, ohne Weg)
            if (name === 'onboarding') return arg === 'reset' ? onboarding.reset() : onboarding.state();
            // Probe-Zwischenablage (RCP-0043): nur ob und wie viel darin steht, nie der Inhalt
            if (name === 'clipboard') return { filled: probeClip !== '', length: probeClip.length };
            // Auto-Updater (RCP-0062): Verhalten des gestellten Release (`ok`, `slow`, `signature`, `manifest`, `hash`,
            // `redirect`, `notWritable`, `swapFail`); ohne Angabe der Stand (Anfragen, gezählte Neustarts)
            if (name === 'update') {
              if (arg === undefined) return fakeUpdate?.probe.state() ?? null;
              return !!fakeUpdate?.probe.mode(arg);
            }
            if (name === 'state') {
              return {
                shown,
                spoken,
                opened,
                sent: ports.probe.sent(),
                minimapSets,
                cameras: ports.probe.cameras(),
                releaseRequests: ports.probe.releaseRequests(),
                companionRequests: ports.probe.companionRequests(),
                companionReports: ports.probe.companionReports(),
                companionSetup: ports.probe.companionSetup(),
                loginSessionClears,
              };
            }
            return null;
          }
        : undefined,
    // nur die beiden eigenen Fenster; das Login-Fenster und alles andere bekommen keine Antwort
    trusted: (event) => isOwnSender((event as { sender?: unknown }).sender, [mainWindow, minimapWindow]),
  });
  // Fenster zuerst: was danach scheitert, hinterlässt keinen Prozess ohne Fenster (RCP-0045)
  createWindow();
  /** Ein Takt darf weder die anderen noch den Prozess aufhalten: Fehler stehen im Log (nur die Art) */
  const safely = (what: string, run: () => void) => () => {
    try {
      run();
    } catch (e) {
      log('app', `${what}: ${describeError(e)}`);
    }
  };
  try {
    if (failStart) throw new Error('Probe: Start scheitert');
    desktop.start();
  } catch (e) {
    // die einzelnen Schritte stehen schon im Log; die Oberfläche zeigt den festen Hinweis
    log('app', `Start unvollständig: ${describeError(e)}`);
    startError = 'Beim Start ist ein Fehler aufgetreten. Teile der App arbeiten womöglich nicht; Näheres steht im Log.';
    changed();
  }
  every(
    TICK_MS,
    safely('Ablauf der Kopplung', () => desktop.tick()),
  );
  every(
    WATCH_MS,
    safely('Beobachten', () => desktop.watch()),
  );
  every(
    CAMERA_TICK_MS,
    safely('Kameras', () => desktop.cameras.tick()),
  );
  safely('Minimap', () => mini.start())();
  // Erst nach dem Fenster: nichts hiervon darf den Start aufhalten oder verhindern.
  // Dateien des Rust-Clients: ohne die Einstellung (Standard aus) ohne Wirkung und ohne Dateizugriff. `tick()` wirft
  // nicht; sollte es doch geschehen, bleibt der Takt bestehen und das Log nennt nur die Art des Fehlers (keinen Pfad).
  const autoTick = () => {
    try {
      desktop.autoServer.tick().catch((e: unknown) => log('app', `Erkennung des Servers: ${errorKind(e)}`));
    } catch (e) {
      log('app', `Erkennung des Servers: ${errorKind(e)}`);
    }
  };
  autoTick();
  every(AUTO_TICK_MS, autoTick);
  const updateTick = safely('Versionssuche', () => {
    void desktop.update.tick().catch((e: unknown) => log('app', `Versionssuche: ${errorKind(e)}`));
  });
  updateTick();
  every(UPDATE_TICK_MS, updateTick);
  // RCP-0062: Reste eines früheren Updates erst wegräumen, nachdem dieser Start gelungen ist (Fenster und Kern laufen)
  void installer.cleanup().catch((e: unknown) => log('app', `Update: Aufräumen fehlgeschlagen (${describeError(e)})`));
}
