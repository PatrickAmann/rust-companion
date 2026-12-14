// Dienst: Bot für Piscord und/oder API des Companion-Servers (RCP-0051); `main.ts` startet ihn ohne Unterbefehl.
import { chmodSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { UdpA2s } from '@rust-companion/core/a2s.js';
import { createApp } from '@rust-companion/core/app.js';
import { BattlemetricsApi } from '@rust-companion/core/battlemetrics/api.js';
import { createApiServer } from './api.js';
import { createAutoServer } from './autoserver.js';
import { ConfigError, loadConfig, type Config } from './config.js';
import { createLogin } from './login.js';
import { steamOpenId } from './steam-openid.js';
import { steamLookup } from './steamweb.js';
import { loadCodeKey } from './codekey.js';
import { createSharedMap } from './mapitems.js';
import { createSharedBases } from './sharedbases.js';
import { createTeams, loadTeamKey, loadTeamKeyFile, type Teams } from './teams.js';
import { createUserStore } from './users.js';
import { openDb } from '@rust-companion/core/db/index.js';
import { log } from '@rust-companion/core/log.js';
import { renderMap } from './mapimage.js';
import { createPiscordSwitch } from './piscord-switch.js';
import { createTokenStore } from './tokens.js';
import { FacepunchAuth, FacepunchPush } from '@rust-companion/core/rustplus/facepunch.js';
import { FacepunchRelay } from '@rust-companion/core/rustplus/relay.js';

const TICK_INTERVAL_MS = 10 * 60_000;
/** Takt der Battlemetrics-Abrufe (RCP-0053): je Takt höchstens ein fälliger Server, je Server einmal je Minute */
const BM_TICK_INTERVAL_MS = 2_000;
const INFO_INTERVAL_MS = 60_000;
const TEAM_INTERVAL_MS = 15_000;
const EVENTS_INTERVAL_MS = 15_000;
const DEVICES_INTERVAL_MS = 60_000;
const MAP_INTERVAL_MS = 5 * 60_000;
const TIME_INTERVAL_MS = 30_000;

let config: Config;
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
/**
 * Piscord (RCP-0059): zur Laufzeit an- und abschaltbar (Schalter in `rust_state`, Bot-Code aus der App). Ohne
 * `RC_PISCORD_URL` nie verfügbar: dann läuft der Server ohne Chat (RCP-0051), nur Kopplungen, Battlemetrics und API.
 */
const piscord = createPiscordSwitch({
  url: config.piscordUrl,
  keyFile: path.join(config.dataDir, 'bot.key'),
  envCode: config.botCode,
  db,
  log,
});
const chat = piscord.chat;
/** Piscord gibt es auf diesem Host (Adresse gesetzt); ob es gerade läuft, sagt `piscord.control.active()` */
const withChat = config.piscordUrl !== undefined;
const chatActive = () => piscord.control.active();
/** Teams (RCP-0052) für die Sichtbarkeit der Trackerliste; erst nach `createApp` angelegt (braucht `app.team`) */
let teams: Teams | undefined;
/** Gültige eigene Meldung eines nicht gesperrten Nutzers (Nacharbeit RCP-0053) */
function ownerValid(userId: number, relayId: string): boolean {
  if (!teams) return true;
  return teams.own(userId, relayId)?.valid === true && teams.active(userId);
}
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
  // ohne Piscord (oder ausgeschaltet, RCP-0059): kein Modul sendet oder fasst gemerkte Nachrichten an (gemerkte
  // Zuordnungen bleiben)
  withoutChat: () => !chatActive(),
  // RCP-0053: Einträge der Teammitglieder (nur mit Anmeldung per Steam gibt es Teams)
  teammates: (userId, relayId, o) =>
    (teams?.teammates(userId, relayId, o) ?? []).flatMap((m) =>
      m.userId === null ? [] : [{ userId: m.userId, name: m.name }],
    ),
  trackerApi: config.apiListen !== undefined,
  // Nacharbeit RCP-0053: beobachtet werden nur Server, zu denen ein Besitzer von Einträgen gültig meldet
  ...(config.apiListen && config.login && { ownerValid: (userId, relayId) => ownerValid(userId, relayId) }),
});
const tickTimer = setInterval(() => {
  app.tick().catch((e: unknown) => log('app', `Prüfung der Kopplungen fehlgeschlagen: ${String(e)}`));
}, TICK_INTERVAL_MS);

let bmBusy = false;
/** ein Takt zur Zeit: hängt eine Anfrage (Frist 15 s), stauen sich keine Takte */
const bmTick = () => {
  if (bmBusy) return;
  bmBusy = true;
  void app
    .bmTick()
    .catch((e: unknown) => log('bm', `Abruf fehlgeschlagen: ${String(e)}`))
    .finally(() => {
      bmBusy = false;
    });
};
const bmTimer = config.bmToken ? setInterval(bmTick, BM_TICK_INTERVAL_MS) : undefined;

const infoTick = () => app.infoTick().catch((e: unknown) => log('info', `Aktualisierung fehlgeschlagen: ${String(e)}`));
/**
 * Karten, Team, Events, Geräte, Kartenbild und Spielzeit haben ohne Chat keinen Empfänger: ohne Piscord-Adresse keine
 * Takte; mit Adresse laufen sie nur, solange Piscord eingeschaltet und nicht gescheitert ist (RCP-0059)
 */
const chatTimer = (tick: () => unknown, ms: number) =>
  withChat
    ? setInterval(() => {
        if (chatActive()) void tick();
      }, ms)
    : undefined;
const infoTimer = chatTimer(infoTick, INFO_INTERVAL_MS);

const teamTick = () => app.teamTick().catch((e: unknown) => log('team', `Aktualisierung fehlgeschlagen: ${String(e)}`));
// RCP-0052: mit Anmeldung per Steam liest der Bot das Team seines Haupt-Accounts auch ohne Piscord (Bot als
// Teilnehmer); ohne Chat sendet das Modul nichts (`withoutChat`)
const teamFeed = withChat || config.login !== undefined;
const teamTimer = teamFeed
  ? setInterval(() => {
      if (chatActive() || config.login !== undefined) void teamTick();
    }, TEAM_INTERVAL_MS)
  : undefined;

const eventsTick = () => app.eventsTick().catch((e: unknown) => log('events', `Abfrage fehlgeschlagen: ${String(e)}`));
const eventsTimer = chatTimer(eventsTick, EVENTS_INTERVAL_MS);

const devicesTick = () =>
  app.devicesTick().catch((e: unknown) => log('devices', `Aktualisierung fehlgeschlagen: ${String(e)}`));
const devicesTimer = chatTimer(devicesTick, DEVICES_INTERVAL_MS);

const mapTick = () => app.mapTick().catch((e: unknown) => log('map', `Aktualisierung fehlgeschlagen: ${String(e)}`));
const mapTimer = chatTimer(mapTick, MAP_INTERVAL_MS);

const timeTick = () => app.timeTick().catch((e: unknown) => log('time', `Abfrage fehlgeschlagen: ${String(e)}`));
const timeTimer = chatTimer(timeTick, TIME_INTERVAL_MS);

/**
 * Schlüssel der geteilten Türcodes (RCP-0055): `codes.key` im Datenordner oder `RC_API_CODE_KEY_FILE`. Fehlt er bei
 * gespeicherten Codes oder ist er unbrauchbar, läuft der Dienst ohne lesbare Codes weiter (nie ein neuer Schlüssel).
 * Der Inhalt steht nie im Log.
 */
function codeKey(login: NonNullable<Config['login']>): Buffer | undefined {
  const file = login.codeKeyFile ?? path.join(config.dataDir, 'codes.key');
  const stored = (db.$client.prepare('SELECT count(*) AS n FROM api_base_codes').get() as { n: number }).n;
  const r = loadCodeKey(file, stored > 0);
  if (r.ok) {
    if (r.created) log('api', `Türcodes: neuer Schlüssel angelegt (${path.basename(file)}, 0600); bitte mitsichern`);
    return r.key;
  }
  log(
    'api',
    r.reason === 'missing'
      ? `Türcodes: Schlüsseldatei ${path.basename(file)} fehlt, obwohl ${stored} geteilte Codes gespeichert sind. Codes sind nicht lesbar, bis die Datei aus der Sicherung zurück ist; ein neuer Schlüssel wird bewusst nicht angelegt`
      : r.reason === 'invalid'
        ? `Türcodes: Schlüsseldatei ${path.basename(file)} hat nicht 32 Byte; geteilte Codes sind nicht lesbar und nicht anlegbar`
        : `Türcodes: Schlüsseldatei ${path.basename(file)} nicht lesbar (${r.code ?? 'Fehler'}); geteilte Codes sind nicht lesbar und nicht anlegbar`,
  );
  return undefined;
}

/** Geteilte Basen (RCP-0055); passt der Schlüssel nicht zu den gespeicherten Codes, steht das im Log (Nacharbeit) */
function sharedBases(map: ReturnType<typeof createSharedMap>, login: NonNullable<Config['login']>) {
  const bases = createSharedBases({ db, map, key: codeKey(login) });
  if (bases.keyState() === 'mismatch') {
    log(
      'api',
      'Türcodes: der Schlüssel öffnet die gespeicherten Codes nicht (ersetzt?); Codes sind nicht lesbar und nicht anlegbar, bis der richtige Schlüssel zurück ist',
    );
  }
  return bases;
}

/** Anmeldung per Steam, Nutzer und Teams (RCP-0052); nur mit `RC_API_PUBLIC_URL` (RCP-0060: ohne Beitrittscode) */
function accountOf(login: NonNullable<Config['login']>) {
  let key: Buffer;
  try {
    key = login.teamKeyFile ? loadTeamKeyFile(login.teamKeyFile) : loadTeamKey(config.dataDir);
  } catch (e) {
    const code = (e as { code?: unknown }).code;
    process.stderr.write(
      `Konfigurationsfehler: team.key nicht nutzbar (${typeof code === 'string' ? code : 'Fehler'})\n`,
    );
    process.exit(2);
  }
  const tokens = createTokenStore(db);
  const users = createUserStore(db);
  const ownTeams = createTeams({ db, key, bot: () => app.team.current() });
  teams = ownTeams;
  const map = createSharedMap({ db, teams: ownTeams });
  return {
    tokens,
    account: {
      users,
      teams: ownTeams,
      // RCP-0054: im Team geteilte Marker und Zonen der Karte
      map,
      // RCP-0055: geteilte Basen und Türcodes
      bases: sharedBases(map, login),
      login: createLogin({
        publicUrl: login.publicUrl,
        users,
        // RCP-0060: Zulassung über das Team des Bots oder frische Team-Meldungen zugelassener Nutzer
        team: (steamId) => ownTeams.admits(steamId),
        tokens,
        steam: steamOpenId(),
        log,
        ...(config.operators && { operators: new Set(config.operators) }),
      }),
    },
  };
}
const withAccount = config.apiListen && config.login ? accountOf(config.login) : undefined;
// RCP-0057: `RC_API_OPERATORS` macht schon bekannte Nutzer beim Start zu Betreibern (neue beim Anmelden)
if (config.operators) {
  const users = createUserStore(db);
  const changed = config.operators.filter((id) => users.setOperator(id, true) === 'changed').length;
  if (changed > 0) log('api', `${changed} Nutzer als Betreiber gesetzt (RC_API_OPERATORS)`);
}
/** RCP-0059: der aktive Server folgt den Team-Meldungen des Haupt-Accounts (nur mit Anmeldung per Steam) */
const autoServer = config.apiListen && config.login ? createAutoServer({ db, setup: app.setup, log }) : undefined;
const api = config.apiListen
  ? createApiServer({
      tracker: app.tracker,
      // RCP-0057: Einrichtung des Servers durch Betreiber
      setup: app.setup,
      tokens: withAccount?.tokens ?? createTokenStore(db),
      version,
      piscord: withChat,
      // RCP-0059: Piscord an/aus und Bot-Code aus der App, Automatik des aktiven Servers
      piscordControl: piscord.control,
      ...(autoServer && { autoServer }),
      log,
      ...(withAccount && { account: withAccount.account }),
      ...(config.steamKey && { steam: steamLookup(config.steamKey) }),
    })
  : undefined;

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
  autoServer?.stop();
  try {
    await api?.close();
    await app.stop();
    db.$client.close();
  } catch (e) {
    log('app', `Fehler beim Beenden: ${String(e)}`);
  }
  process.exit(code);
}

/**
 * Endgültig gescheiterte Piscord-Verbindung (RCP-0059): ohne API endet der Dienst (wie bisher, nichts anderes zu tun),
 * ebenso, wenn beim Start der Bot-Code aus `RC_BOT_CODE` abgelehnt wurde (Weg über die env-Datei). Mit API läuft er
 * sonst weiter; der Betreiber sieht den Stand in der App (Einstellungen, Piscord) und kann einen neuen Code eintragen.
 */
piscord.control.onFailure((f) => {
  if (stopping) return;
  if (!config.apiListen || (f.envCode && f.error === 'code_invalid')) {
    log('app', 'Piscord-Verbindung fehlgeschlagen, beende');
    void shutdown(1);
    return;
  }
  log(
    'app',
    `Piscord-Verbindung fehlgeschlagen (${f.error}); der Dienst läuft weiter, Einrichtung in der App (Piscord)`,
  );
});
/** Kommt Piscord zur Laufzeit dazu, gleich einmal alle Karten aktualisieren (wie beim Start) */
let started = false;
piscord.control.onConnected(() => {
  if (!started || stopping) return;
  void infoTick();
  void teamTick();
  void devicesTick();
  void mapTick();
});
for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.on(signal, () => {
    if (stopping) return;
    log('app', `${signal} empfangen, beende`);
    void shutdown(0);
  });
}

log(
  'app',
  `rust-companion ${version} startet${!withChat ? ' (ohne Piscord)' : piscord.control.state().enabled ? '' : ' (Piscord ausgeschaltet)'}`,
);
if (api && config.apiListen) {
  const { host, port } = config.apiListen;
  api.listen(host, port).then(
    (actual) => {
      log('api', `lauscht auf ${host}:${actual}`);
      if (config.login) log('api', `Anmeldung per Steam an, öffentliche Adresse ${config.login.publicUrl.base}`);
      else if (config.joinCodeIgnored) log('api', 'Anmeldung per Steam aus (RC_API_PUBLIC_URL fehlt)');
      // RCP-0060: Bestand mit Beitrittscode in der env-Datei; der Wert steht nie im Log
      if (config.joinCodeIgnored) {
        log(
          'api',
          'RC_API_JOIN_CODE ist gesetzt, wird aber nicht mehr verwendet (Zulassung über das Team); bitte aus der env-Datei entfernen',
        );
      }
    },
    (e: unknown) => {
      if (stopping) return;
      const code = (e as { code?: unknown }).code;
      log('api', `Lauschen auf ${host}:${port} fehlgeschlagen${typeof code === 'string' ? ` (${code})` : ''}, beende`);
      void shutdown(1);
    },
  );
}
app.start().then(
  () => {
    if (stopping) return;
    started = true;
    log('app', 'bereit');
    if (bmTimer) bmTick();
    if (!chatActive()) {
      if (config.login !== undefined) void teamTick();
      return;
    }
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
