// Geteilte Sitzung der Anmeldefenster (RCP-0060): eigene Kopplung (`login.ts`), Anmeldung am Companion-Server
// (`companion-login.ts`) und die Kopplung für den Companion-Server (RCP-0057, wieder `login.ts`) nutzen während eines
// Laufs der App dieselbe Sitzung. Wer sich im ersten Fenster bei Steam anmeldet, braucht in den anderen kein Passwort
// und keinen Steam-Guard-Code mehr.
//
// Die Sitzung lebt nur im Speicher (Partition ohne Präfix für dauerhafte Partitionen): beim Beenden der App ist sie
// weg. Geleert wird sie beim Abmelden vom Companion-Server, beim Entfernen des Servers und bei „Kopplung entfernen“
// (`clearLoginSession`, danach beginnt die nächste Anmeldung mit einer frischen Sitzung). Die Hauptfenster der App
// (Oberfläche, Minimap) nutzen sie nie.
//
// Regeln für alle Fenster dieser Sitzung: keine Berechtigungen, keine Downloads. Je Fenster lassen sich Anfragen
// sperren (`restrictRequests`): das Fenster des Companion-Servers darf nichts bei Facepunch anfragen (siehe
// `companionRequestBlocked`), damit eine Seite des Servers in einem Unterrahmen keine Facepunch-Anmeldung mit der
// geteilten Steam-Sitzung anstoßen kann.
import { session, type Session, type WebContents } from 'electron';

let counter = 0;
let current: Session | undefined;
/** Sperrregeln je Fenster (Kennung der `webContents`) */
const rules = new Map<number, (url: string) => boolean>();

/** Die geteilte Sitzung dieses Laufs; beim ersten Aufruf (oder nach `clearLoginSession`) neu angelegt */
export function loginSession(): Session {
  if (current) return current;
  // nicht dauerhaft: die Sitzung lebt nur im Speicher und endet mit der App
  const ses = session.fromPartition(`rc-login-${Date.now()}-${++counter}`);
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler(() => false);
  ses.on('will-download', (e, item) => {
    e.preventDefault();
    item.cancel();
  });
  ses.webRequest.onBeforeRequest((details, callback) => {
    const id = details.webContentsId;
    const rule = id === undefined ? undefined : rules.get(id);
    callback({ cancel: rule ? rule(details.url) : false });
  });
  current = ses;
  return ses;
}

/** Sperrt für dieses Fenster alle Anfragen, für die `blocked` wahr ist (Hauptrahmen, Unterrahmen, Unterressourcen) */
export function restrictRequests(wc: WebContents, blocked: (url: string) => boolean): () => void {
  const id = wc.id;
  rules.set(id, blocked);
  return () => {
    if (rules.get(id) === blocked) rules.delete(id);
  };
}

/** Leert die geteilte Sitzung (Cookies, Speicher, Cache); die nächste Anmeldung beginnt mit einer neuen */
export function clearLoginSession(): void {
  const ses = current;
  current = undefined;
  if (!ses) return;
  void ses.clearStorageData().catch(() => undefined);
  void ses.clearCache().catch(() => undefined);
  void ses.clearAuthCache().catch(() => undefined);
}
