// Die eigenen Fenster der App (Hauptfenster, Minimap) als kleine reine Funktionen: wer die Brücke rufen darf und
// wer Meldungen bekommt. Ohne Electron testbar; `index.ts` übergibt die gerade bestehenden Fenster.

/** Der Teil eines `BrowserWindow`, der hier zählt */
export interface AppWindow {
  isDestroyed(): boolean;
  webContents: { send(channel: string, ...args: unknown[]): void };
}

const alive = (w: AppWindow | undefined): w is AppWindow => !!w && !w.isDestroyed();

/**
 * Kommt der Aufruf aus einem der eigenen, noch bestehenden Fenster? Verglichen wird der Absender (`webContents`)
 * mit denen der übergebenen Fenster: ein geschlossenes oder ersetztes Fenster zählt nicht mehr, das Login-Fenster nie.
 */
export function isOwnSender(sender: unknown, windows: (AppWindow | undefined)[]): boolean {
  return sender !== undefined && sender !== null && windows.some((w) => alive(w) && w.webContents === sender);
}

/** Meldung an alle übergebenen, noch bestehenden Fenster */
export function sendToWindows(windows: (AppWindow | undefined)[], channel: string, ...args: unknown[]): void {
  for (const w of windows) if (alive(w)) w.webContents.send(channel, ...args);
}
