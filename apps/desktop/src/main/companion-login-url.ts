// Regeln des Anmelde-Fensters für den Companion-Server (RCP-0052), ohne Electron und damit testbar: wohin das Fenster
// navigieren darf und woran die App das Ende der Anmeldung erkennt.

/** Form von `state`: der Server erzeugt 32 Zufallsbytes base64url, genau 43 Zeichen */
const STATE_RE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Hosts, auf die Steam beim Anmelden (OpenID, Steam Guard, Hilfe) weiterleitet; nur über HTTPS. Andere Hosts
 * blockt das Fenster (es öffnet sie auch nicht im Browser).
 */
const STEAM_HOSTS = ['steamcommunity.com', 'steampowered.com'];

function parse(url: string): URL | undefined {
  try {
    return new URL(url);
  } catch {
    return undefined;
  }
}

/** Liegt `u` unter der eingetragenen Adresse (gleicher Ursprung, Pfad gleich oder darunter)? */
function underAddress(u: URL, address: string): boolean {
  const a = parse(address);
  if (!a || u.origin !== a.origin || u.username || u.password) return false;
  const base = a.pathname.replace(/\/+$/, '');
  return base === '' || u.pathname === base || u.pathname.startsWith(`${base}/`);
}

/** Ist `url` das Ende der Anmeldung (`<adresse>/auth/done?state=…`)? Dann `state`, sonst `null` */
export function companionDoneState(url: string, address: string): string | null {
  const u = parse(url);
  const a = parse(address);
  if (!u || !a || !underAddress(u, address)) return null;
  if (u.pathname !== `${a.pathname.replace(/\/+$/, '')}/auth/done`) return null;
  const states = u.searchParams.getAll('state');
  return states.length === 1 && STATE_RE.test(states[0]!) ? states[0]! : null;
}

/**
 * Darf das Anmelde-Fenster zu `url` navigieren? Nur zur eingetragenen Adresse des Servers (samt Pfad) und zu Steam
 * (`steamcommunity.com`, `steampowered.com` und deren Unterdomänen, nur HTTPS, Standardport).
 */
export function companionNavAllowed(url: string, address: string): boolean {
  const u = parse(url);
  if (!u) return false;
  return underAddress(u, address) || isSteam(u);
}

/** Ist `url` eine Seite von Steam (HTTPS, Host aus der Liste)? */
function isSteam(u: URL): boolean {
  if (u.protocol !== 'https:' || u.port !== '' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return STEAM_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * Titelzeile des Anmelde-Fensters nach Art der gezeigten Seite: eine Seite von Steam heißt „Steam – <host>“, eine
 * Seite des Companion-Servers trägt den Hinweis, dort kein Steam-Passwort einzugeben (ein bösartiger Server könnte
 * eine Steam-Anmeldung nachbauen). Der Seitentitel selbst wird nie gezeigt.
 */
export function companionLoginTitle(url: string, address: string): string {
  const u = parse(url);
  if (!u) return 'Am Companion-Server anmelden';
  if (isSteam(u)) return `Steam – ${u.host}`;
  if (underAddress(u, address)) {
    return `Seite des Companion-Servers – ${u.host} (hier kein Steam-Passwort eingeben)`;
  }
  return 'Am Companion-Server anmelden';
}

/**
 * Hosts von Facepunch (Rust+-Anmeldung und die Web-App, an die sie zurückspringt), nur für die Sperre im Fenster des
 * Companion-Servers (RCP-0060)
 */
const FACEPUNCH_HOSTS = ['facepunch.com', 'playrust.com'];

/**
 * Darf das Anmelde-Fenster des Companion-Servers diese Anfrage nicht stellen (RCP-0060)? Gesperrt sind alle Anfragen an
 * Facepunch (auch aus Unterrahmen und als Unterressource): in der geteilten Sitzung ist Steam vielleicht angemeldet,
 * und eine Seite des Servers soll damit keine Rust+-Anmeldung anstoßen können. Steam selbst bleibt erlaubt (die
 * Anmeldung am Server läuft über Steam). Unlesbare Adressen sind gesperrt.
 */
export function companionRequestBlocked(url: string): boolean {
  const u = parse(url);
  if (!u) return true;
  if (u.protocol !== 'http:' && u.protocol !== 'https:' && u.protocol !== 'wss:' && u.protocol !== 'ws:') return false;
  const host = u.hostname.toLowerCase().replace(/\.$/, '');
  return FACEPUNCH_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));
}
