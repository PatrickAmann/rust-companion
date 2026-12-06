import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createApp } from './app.js';
import { ConfigError, loadConfig } from './config.js';
import { openDb } from './db/index.js';
import { PiscordChat } from './piscord-chat.js';

const log = (area: string, text: string) => process.stdout.write(`${new Date().toISOString()} ${area}: ${text}\n`);

let config;
try {
  config = loadConfig(process.env);
} catch (e) {
  if (!(e instanceof ConfigError)) throw e;
  process.stderr.write(`Konfigurationsfehler: ${e.message}\n`);
  process.exit(2);
}

const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
  version: string;
};

// Schlüsseldatei und Datenbank nur für den Dienst-Benutzer lesbar
mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
chmodSync(config.dataDir, 0o700);

const db = openDb(path.join(config.dataDir, 'rust-companion.sqlite'));
const chat = new PiscordChat({
  url: config.piscordUrl,
  keyFile: path.join(config.dataDir, 'bot.key'),
  botCode: config.botCode,
  log,
});
const app = createApp({ chat, version, log: (line) => process.stdout.write(`${line}\n`) });

let stopping = false;
async function shutdown(code: number): Promise<never> {
  stopping = true;
  try {
    await app.stop();
    db.$client.close();
  } catch (e) {
    log('app', `Fehler beim Beenden: ${String(e)}`);
  }
  process.exit(code);
}

chat.onStatus((s) => {
  if (s === 'failed' && !stopping) {
    log('app', 'Piscord-Verbindung fehlgeschlagen, beende');
    void shutdown(1);
  }
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    log('app', `${signal} empfangen, beende`);
    void shutdown(0);
  });
}

log('app', `rust-companion ${version} startet`);
app.start().then(
  () => log('app', 'bereit'),
  (e: unknown) => {
    if (stopping) return;
    log('app', `Start fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    void shutdown(1);
  },
);
