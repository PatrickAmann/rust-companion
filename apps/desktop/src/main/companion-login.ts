// Anmelde-Fenster für den Companion-Server (RCP-0052): eigene Sitzung nur im Speicher (Cookies nötig, der Server
// bindet den Vorgang an ein Cookie), Sandbox, kein Preload, kein Node, keine Brücke. Navigieren darf es nur zur
// eingetragenen Adresse des Servers und zu Steam; neue Fenster, Downloads und Berechtigungen gibt es nicht. Die App
// liest aus dem Fenster nichts außer dem Erreichen von `<adresse>/auth/done?state=…`.
import { BrowserWindow, session } from 'electron';
import { companionDoneState, companionLoginTitle, companionNavAllowed } from './companion-login-url.js';

let counter = 0;
const TITLE = 'Am Companion-Server anmelden';

/**
 * Öffnet `startUrl` (Beginn der Anmeldung am Server) in einem eigenen Fenster und wartet, bis es `/auth/done`
 * erreicht. Liefert `state` oder `null`, wenn das Fenster vorher geschlossen wird.
 */
export function captureCompanionLogin(opts: {
  parent: BrowserWindow;
  address: string;
  startUrl: string;
}): Promise<string | null> {
  return new Promise((resolve) => {
    // nicht dauerhaft (ohne Präfix für dauerhafte Partitionen): Cookies von Steam und vom Server enden mit dem Fenster
    const ses = session.fromPartition(`rc-companion-login-${Date.now()}-${++counter}`);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on('will-download', (e, item) => {
      e.preventDefault();
      item.cancel();
    });
    const win = new BrowserWindow({
      parent: opts.parent,
      modal: true,
      width: 560,
      height: 780,
      minimizable: false,
      maximizable: false,
      title: TITLE,
      webPreferences: {
        session: ses,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
      },
    });
    win.removeMenu();
    let done = false;
    const finish = (state: string | null) => {
      if (done) return;
      done = true;
      void ses.clearStorageData().catch(() => undefined);
      if (!win.isDestroyed()) win.destroy();
      resolve(state);
    };
    const wc = win.webContents;
    /** Ende der Anmeldung erreicht? Dann schließt das Fenster */
    const check = (url: string): boolean => {
      const state = companionDoneState(url, opts.address);
      if (state === null) return false;
      finish(state);
      return true;
    };
    /** Navigation im Hauptrahmen: das Ende abfangen, alles außer Server und Steam verhindern */
    const guard = (e: { preventDefault(): void; url: string; isMainFrame: boolean }) => {
      if (!e.isMainFrame) return;
      if (check(e.url)) return e.preventDefault();
      if (!companionNavAllowed(e.url, opts.address)) e.preventDefault();
    };
    wc.on('will-navigate', (e) => guard(e));
    wc.on('will-redirect', (e) => guard(e));
    wc.on('did-redirect-navigation', (_e, url) => void check(url));
    wc.on('did-navigate', (_e, url) => {
      if (check(url)) return;
      // Titelzeile nach Art des Hosts: Steam oder Seite des Servers (dort gehört kein Steam-Passwort hin)
      win.setTitle(companionLoginTitle(url, opts.address));
    });
    // eine Seite darf das Schließen nie verhindern (`beforeunload`)
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    // Der Seitentitel kommt von der fremden Seite: Die Titelzeile zeigt stattdessen den Host.
    win.on('page-title-updated', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => finish(null));
    if (!companionNavAllowed(opts.startUrl, opts.address)) return finish(null);
    wc.loadURL(opts.startUrl).catch(() => {
      // Abbruch durch das abgefangene Ende oder Netzfehler: das Fenster bleibt für einen neuen Versuch offen
    });
  });
}
