import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { UdpA2s } from '@rust-companion/core/a2s.js';
import { createApp } from '@rust-companion/core/app.js';
import { BattlemetricsApi } from '@rust-companion/core/battlemetrics/api.js';
import { ConfigError, loadConfig } from './config.js';
import { openDb } from '@rust-companion/core/db/index.js';
import { log } from '@rust-companion/core/log.js';
import { renderMap } from './mapimage.js';
import { PiscordChat } from './piscord-chat.js';
import { FacepunchAuth, FacepunchPush } from '@rust-companion/core/rustplus/facepunch.js';
import { FacepunchRelay } from '@rust-companion/core/rustplus/relay.js';

const TICK_INTERVAL_MS = 10 * 60_000;
const BM_POLL_INTERVAL_MS = 60_000;
const INFO_INTERVAL_MS = 60_000;
const TEAM_INTERVAL_MS = 15_000;
const EVENTS_INTERVAL_MS = 15_000;
const DEVICES_INTERVAL_MS = 60_000;
const MAP_INTERVAL_MS = 5 * 60_000;
const TIME_INTERVAL_MS = 30_000;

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
try {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  chmodSync(config.dataDir, 0o700);
} catch (e) {
  process.stderr.write(
    `Konfigurationsfehler: RC_DATA_DIR "${config.dataDir}" ist nicht nutzbar: ${(e as Error).message}\n`,
  );
  process.exit(2);
}

const db = openDb(path.join(config.dataDir, 'rust-companion.sqlite'));
const chat = new PiscordChat({
  url: config.piscordUrl,
  keyFile: path.join(config.dataDir, 'bot.key'),
  botCode: config.botCode,
  log,
});
const app = createApp({
  chat,
  db,
  auth: new FacepunchAuth(),
  push: new FacepunchPush(),
  relay: new FacepunchRelay(),
  bm: config.bmToken ? new BattlemetricsApi(config.bmToken) : undefined,
  a2s: new UdpA2s(),
  renderMap,
  version,
});
const tickTimer = setInterval(() => {
  app.tick().catch((e: unknown) => log('app', `Prüfung der Kopplungen fehlgeschlagen: ${String(e)}`));
}, TICK_INTERVAL_MS);

const bmPoll = () => app.bmPoll().catch((e: unknown) => log('bm', `Abruf fehlgeschlagen: ${String(e)}`));
const bmTimer = config.bmToken ? setInterval(() => void bmPoll(), BM_POLL_INTERVAL_MS) : undefined;

const infoTick = () => app.infoTick().catch((e: unknown) => log('info', `Aktualisierung fehlgeschlagen: ${String(e)}`));
const infoTimer = setInterval(() => void infoTick(), INFO_INTERVAL_MS);

const teamTick = () => app.teamTick().catch((e: unknown) => log('team', `Aktualisierung fehlgeschlagen: ${String(e)}`));
const teamTimer = setInterval(() => void teamTick(), TEAM_INTERVAL_MS);

const eventsTick = () => app.eventsTick().catch((e: unknown) => log('events', `Abfrage fehlgeschlagen: ${String(e)}`));
const eventsTimer = setInterval(() => void eventsTick(), EVENTS_INTERVAL_MS);

const devicesTick = () =>
  app.devicesTick().catch((e: unknown) => log('devices', `Aktualisierung fehlgeschlagen: ${String(e)}`));
const devicesTimer = setInterval(() => void devicesTick(), DEVICES_INTERVAL_MS);

const mapTick = () => app.mapTick().catch((e: unknown) => log('map', `Aktualisierung fehlgeschlagen: ${String(e)}`));
const mapTimer = setInterval(() => void mapTick(), MAP_INTERVAL_MS);

const timeTick = () => app.timeTick().catch((e: unknown) => log('time', `Abfrage fehlgeschlagen: ${String(e)}`));
const timeTimer = setInterval(() => void timeTick(), TIME_INTERVAL_MS);

let stopping = false;
async function shutdown(code: number): Promise<never> {
  stopping = true;
  clearInterval(tickTimer);
  clearInterval(bmTimer);
  clearInterval(infoTimer);
  clearInterval(teamTimer);
  clearInterval(eventsTimer);
  clearInterval(devicesTimer);
  clearInterval(mapTimer);
  clearInterval(timeTimer);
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
  () => {
    log('app', 'bereit');
    if (bmTimer) void bmPoll();
    void infoTick();
    void teamTick();
    void devicesTick();
    void mapTick();
  },
  (e: unknown) => {
    if (stopping) return;
    log('app', `Start fehlgeschlagen: ${e instanceof Error ? e.message : String(e)}`);
    void shutdown(1);
  },
);
