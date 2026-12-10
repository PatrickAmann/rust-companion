export interface Config {
  piscordUrl: string;
  dataDir: string;
  botCode?: string;
  /** Battlemetrics-API-Token; ohne ihn ist das Modul aus */
  bmToken?: string;
}

export class ConfigError extends Error {}

/** Liest die Konfiguration aus Umgebungsvariablen; wirft ConfigError mit verständlicher Meldung. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  const piscordUrl = env.RC_PISCORD_URL?.trim();
  if (!piscordUrl) throw new ConfigError('RC_PISCORD_URL fehlt (WebSocket-Adresse, z. B. ws://127.0.0.1:3000/ws)');
  if (!/^wss?:\/\/\S+$/.test(piscordUrl)) {
    throw new ConfigError(`RC_PISCORD_URL muss eine ws://- oder wss://-Adresse sein, ist aber "${piscordUrl}"`);
  }
  const dataDir = env.RC_DATA_DIR?.trim();
  if (!dataDir) throw new ConfigError('RC_DATA_DIR fehlt (Datenordner für bot.key und rust-companion.sqlite)');
  return {
    piscordUrl,
    dataDir,
    botCode: env.RC_BOT_CODE?.trim() || undefined,
    bmToken: env.RC_BM_TOKEN?.trim() || undefined,
  };
}
