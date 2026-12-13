import { parsePublicUrl, type PublicUrl } from './login.js';
import { STEAM_KEY_RE } from './steamweb.js';

export interface Config {
  /** WebSocket-Adresse von Piscord; ohne sie läuft der Server ohne Chat (RCP-0051) */
  piscordUrl?: string;
  dataDir: string;
  botCode?: string;
  /** Battlemetrics-API-Token; ohne ihn ist das Modul aus */
  bmToken?: string;
  /**
   * Steam-Web-API-Schlüssel des Betreibers (`RC_STEAM_KEY`, RCP-0053, nur mit `RC_API_LISTEN`): Auflösen von SteamIDs
   * und Profiladressen für alle Nutzer. Geheimnis: nie im Log, nie in einer Fehlermeldung.
   */
  steamKey?: string;
  /** Adresse der API des Servers (`RC_API_LISTEN`, RCP-0051); ohne sie lauscht der Bot auf nichts */
  apiListen?: { host: string; port: number };
  /**
   * Anmeldung per Steam (RCP-0052): nur mit `RC_API_LISTEN`, `RC_API_PUBLIC_URL` und `RC_API_JOIN_CODE`.
   * Der Beitrittscode ist ein Geheimnis: nie im Log, nie in einer Fehlermeldung.
   */
  login?: { publicUrl: PublicUrl; joinCode: string; teamKeyFile?: string; codeKeyFile?: string };
  /**
   * Betreiber (`RC_API_OPERATORS`, RCP-0057, nur mit `RC_API_LISTEN`): SteamID64, die beim Anmelden und für schon
   * bekannte Nutzer beim Start Betreiber werden. Die Variable setzt die Rolle nur, sie nimmt sie nie.
   */
  operators?: string[];
  /** gesetzt, wenn genau eine der beiden Variablen der Anmeldung fehlt (Name der fehlenden) */
  loginMissing?: 'RC_API_PUBLIC_URL' | 'RC_API_JOIN_CODE';
}

/** Länge des Beitrittscodes */
export const JOIN_CODE_MIN = 8;
export const JOIN_CODE_MAX = 128;

export class ConfigError extends Error {}

/** `<host>:<port>` oder `[<IPv6>]:<port>`; `undefined`, wenn die Angabe nicht passt */
export function parseListen(text: string): { host: string; port: number } | undefined {
  const m = /^(?:\[([0-9a-fA-F:.]+)\]|([A-Za-z0-9.-]+)):(\d{1,5})$/.exec(text);
  if (!m) return undefined;
  const port = Number(m[3]);
  if (port < 1 || port > 65535) return undefined;
  return { host: m[1] ?? m[2]!, port };
}

/** Liest die Konfiguration aus Umgebungsvariablen; wirft ConfigError mit verständlicher Meldung. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const piscordUrl = env.RC_PISCORD_URL?.trim() || undefined;
  if (piscordUrl && !/^wss?:\/\/\S+$/.test(piscordUrl)) {
    throw new ConfigError(`RC_PISCORD_URL muss eine ws://- oder wss://-Adresse sein, ist aber "${piscordUrl}"`);
  }
  const listen = env.RC_API_LISTEN?.trim() || undefined;
  const apiListen = listen === undefined ? undefined : parseListen(listen);
  if (listen !== undefined && !apiListen) {
    throw new ConfigError(`RC_API_LISTEN muss <host>:<port> sein (z. B. 127.0.0.1:8787), ist aber "${listen}"`);
  }
  if (!piscordUrl && !apiListen) {
    throw new ConfigError(
      'RC_PISCORD_URL fehlt (WebSocket-Adresse, z. B. ws://127.0.0.1:3000/ws); ohne Piscord braucht der Server RC_API_LISTEN',
    );
  }
  const dataDir = env.RC_DATA_DIR?.trim();
  if (!dataDir) throw new ConfigError('RC_DATA_DIR fehlt (Datenordner für bot.key und rust-companion.sqlite)');
  const rawUrl = env.RC_API_PUBLIC_URL?.trim() || undefined;
  const joinCode = env.RC_API_JOIN_CODE?.trim() || undefined;
  if ((rawUrl || joinCode) && !apiListen) {
    throw new ConfigError('RC_API_PUBLIC_URL und RC_API_JOIN_CODE gelten nur mit RC_API_LISTEN');
  }
  const publicUrl = rawUrl === undefined ? undefined : parsePublicUrl(rawUrl);
  if (rawUrl !== undefined && !publicUrl) {
    throw new ConfigError(
      `RC_API_PUBLIC_URL muss https://<host>[/<pfad>] sein (http:// nur für 127.0.0.1/localhost; ohne ?, # und Zugangsdaten), ist aber "${rawUrl}"`,
    );
  }
  // Inhalt des Codes nie in der Meldung
  if (
    joinCode !== undefined &&
    (joinCode.length < JOIN_CODE_MIN || joinCode.length > JOIN_CODE_MAX || /\p{C}/u.test(joinCode))
  ) {
    throw new ConfigError(
      `RC_API_JOIN_CODE muss ${JOIN_CODE_MIN} bis ${JOIN_CODE_MAX} druckbare Zeichen haben (der Wert steht hier bewusst nicht)`,
    );
  }
  const teamKeyFile = env.RC_API_TEAM_KEY_FILE?.trim() || undefined;
  if (teamKeyFile !== undefined && (!apiListen || !teamKeyFile.startsWith('/') || teamKeyFile.endsWith('/'))) {
    throw new ConfigError(
      `RC_API_TEAM_KEY_FILE muss ein absoluter Dateipfad sein und gilt nur mit RC_API_LISTEN, ist aber "${teamKeyFile}"`,
    );
  }
  // RCP-0055: Schlüssel der geteilten Türcodes an eigenem Ort (sonst `codes.key` im Datenordner)
  const codeKeyFile = env.RC_API_CODE_KEY_FILE?.trim() || undefined;
  if (codeKeyFile !== undefined && (!apiListen || !codeKeyFile.startsWith('/') || codeKeyFile.endsWith('/'))) {
    throw new ConfigError(
      `RC_API_CODE_KEY_FILE muss ein absoluter Dateipfad sein und gilt nur mit RC_API_LISTEN, ist aber "${codeKeyFile}"`,
    );
  }
  const steamKey = env.RC_STEAM_KEY?.trim() || undefined;
  if (steamKey !== undefined && !apiListen) throw new ConfigError('RC_STEAM_KEY gilt nur mit RC_API_LISTEN');
  // Inhalt des Schlüssels nie in der Meldung
  if (steamKey !== undefined && !STEAM_KEY_RE.test(steamKey)) {
    throw new ConfigError(
      'RC_STEAM_KEY muss 20 bis 64 Buchstaben und Ziffern haben (der Wert steht hier bewusst nicht)',
    );
  }
  // RCP-0057: Betreiber; falsche Form ist ein Konfigurationsfehler (SteamIDs sind kein Geheimnis, stehen aber nicht in
  // der Meldung: sie könnte in einem Log landen)
  const rawOperators = env.RC_API_OPERATORS?.trim() || undefined;
  let operators: string[] | undefined;
  if (rawOperators !== undefined) {
    if (!apiListen) throw new ConfigError('RC_API_OPERATORS gilt nur mit RC_API_LISTEN');
    const list = rawOperators.split(',').map((x) => x.trim());
    if (list.some((x) => !/^7656\d{13}$/.test(x))) {
      throw new ConfigError(
        'RC_API_OPERATORS muss eine durch Kommas getrennte Liste von SteamID64 sein (17 Ziffern, beginnt mit 7656)',
      );
    }
    operators = [...new Set(list)];
  }
  const login =
    publicUrl && joinCode
      ? { publicUrl, joinCode, ...(teamKeyFile && { teamKeyFile }), ...(codeKeyFile && { codeKeyFile }) }
      : undefined;
  const loginMissing =
    login || (!publicUrl && !joinCode) ? undefined : publicUrl ? 'RC_API_JOIN_CODE' : 'RC_API_PUBLIC_URL';
  return {
    ...(piscordUrl && { piscordUrl }),
    dataDir,
    botCode: env.RC_BOT_CODE?.trim() || undefined,
    bmToken: env.RC_BM_TOKEN?.trim() || undefined,
    ...(steamKey && { steamKey }),
    ...(apiListen && { apiListen }),
    ...(login && { login }),
    ...(loginMissing && { loginMissing }),
    ...(operators && { operators }),
  };
}
