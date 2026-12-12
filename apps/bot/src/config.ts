export interface Config {
  /** WebSocket-Adresse von Piscord; ohne sie läuft der Server ohne Chat (RCP-0051) */
  piscordUrl?: string;
  dataDir: string;
  botCode?: string;
  /** Battlemetrics-API-Token; ohne ihn ist das Modul aus */
  bmToken?: string;
  /** Adresse der API des Servers (`RC_API_LISTEN`, RCP-0051); ohne sie lauscht der Bot auf nichts */
  apiListen?: { host: string; port: number };
}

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
  return {
    ...(piscordUrl && { piscordUrl }),
    dataDir,
    botCode: env.RC_BOT_CODE?.trim() || undefined,
    bmToken: env.RC_BM_TOKEN?.trim() || undefined,
    ...(apiListen && { apiListen }),
  };
}
