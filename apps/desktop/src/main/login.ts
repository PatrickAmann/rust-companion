// Login-Fenster für die Rust+-Kopplung: kein Node, keine Brücke. Liest den Rücksprung aus.
// RCP-0060: die Sitzung teilt es sich mit den anderen Anmeldefenstern (`login-session.ts`, nur im Speicher), damit
// Steam nur einmal je Lauf nach dem Passwort fragt.
import { BrowserWindow } from 'electron';
import { loginSession } from './login-session.js';
import { isLoginReturn, loginHost } from './login-url.js';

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
    // geteilte Sitzung nur im Speicher (RCP-0060): keine Berechtigungen, keine Downloads; Steam-Cookies enden mit der App
    // oder beim Abmelden bzw. „Kopplung entfernen“
    const ses = loginSession();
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
