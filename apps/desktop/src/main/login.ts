// Login-Fenster für die Rust+-Kopplung: eigene Sitzung, kein Node, keine Brücke. Liest den Rücksprung aus.
import { BrowserWindow, session } from 'electron';
import { isLoginReturn, loginHost } from './login-url.js';

let counter = 0;

/**
 * Öffnet `loginUrl` in einem eigenen Fenster und wartet auf den Rücksprung nach `returnUrl` mit Code.
 * Liefert die Adresse des Rücksprungs oder `null`, wenn das Fenster vorher geschlossen wird.
 */
export function captureLogin(opts: {
  parent: BrowserWindow;
  loginUrl: string;
  returnUrl: string;
  /** Titel des Fensters (RCP-0057: eigene Anmeldung für den Companion-Server); Standard „Rust+-Account koppeln“ */
  title?: string;
}): Promise<string | null> {
  const title = opts.title ?? 'Rust+-Account koppeln';
  return new Promise((resolve) => {
    // Die Partition ist nicht dauerhaft (kein Präfix dafür), die Sitzung lebt nur im Speicher: Steam-Cookies enden mit dem Fenster.
    const partition = `rc-login-${Date.now()}-${++counter}`;
    const ses = session.fromPartition(partition);
    ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    const win = new BrowserWindow({
      parent: opts.parent,
      modal: true,
      width: 560,
      height: 780,
      minimizable: false,
      maximizable: false,
      title,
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
    const finish = (result: string | null) => {
      if (done) return;
      done = true;
      void ses.clearStorageData().catch(() => undefined);
      if (!win.isDestroyed()) win.destroy();
      resolve(result);
    };
    const wc = win.webContents;
    const check = (url: string): boolean => {
      if (!isLoginReturn(url, opts.returnUrl)) return false;
      finish(url);
      return true;
    };
    wc.on('will-redirect', (e, url) => {
      if (check(url)) e.preventDefault();
    });
    wc.on('will-navigate', (e, url) => {
      if (check(url)) e.preventDefault();
    });
    wc.on('did-redirect-navigation', (_e, url) => void check(url));
    wc.on('did-navigate-in-page', (_e, url) => void check(url));
    wc.on('did-navigate', (_e, url) => {
      if (check(url)) return;
      const host = loginHost(url);
      win.setTitle(host ? `${title} – ${host}` : title);
    });
    // Der Seitentitel kommt von der fremden Seite: Die Titelzeile zeigt stattdessen den Host.
    win.on('page-title-updated', (e) => e.preventDefault());
    // eine Seite darf das Schließen nie verhindern (`beforeunload`)
    wc.on('will-prevent-unload', (e) => e.preventDefault());
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.on('closed', () => finish(null));
    wc.loadURL(opts.loginUrl).catch(() => {
      // Abbruch durch den abgefangenen Rücksprung oder Netzfehler: Das Fenster bleibt für einen neuen Versuch offen.
    });
  });
}
