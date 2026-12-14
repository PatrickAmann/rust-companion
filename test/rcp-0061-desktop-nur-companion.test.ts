// RCP-0061: Die Desktop-App läuft nur noch mit Companion-Server. Aufräumen der entfallenen Geheimnisse und der lokalen
// Trackerliste beim Start (samt „nichts im Log“), „Spieler & Tracker“ ohne Anmeldung, App benutzbar bei nicht
// erreichbarem Server, Assistent mit festem Ablauf, keine Netzziele mehr zu Battlemetrics und Steam im Quelltext.
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import { createCompanion } from '../apps/desktop/src/main/companion.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import {
  createFakeCompanion,
  createFakePorts,
  FAKE_COMPANION,
  FAKE_SERVER,
  FAKE_STEAM_ID,
} from '../apps/desktop/src/main/fake.js';
import { RETIRED_KEYS, retireLocalTracker } from '../apps/desktop/src/main/retire.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { onboardingSteps } from '../apps/desktop/src/shared/onboarding.js';
import { openDb } from '../packages/core/src/db/index.js';
import { bmObserved, bmServers, bmTracked, rustState } from '../packages/core/src/db/schema.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const source = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(cond: () => boolean, what: string): Promise<void> {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > 4_000) throw new Error(`Zeitüberschreitung: ${what}`);
    await sleep(5);
  }
}

// erfundene Geheimnisse; sie dürfen nach dem Aufräumen weder in der Datei noch im WAL noch im Log stehen
const BM_TOKEN = 'GEHEIM-bm-token-0061-abcdefghijklmnop';
const STEAM_KEY = 'GEHEIMSTEAMKEY0061ABCDEFGHIJKLMNO';
const HAND_TOKEN = 'rc_GEHEIM-hand-token-0061-abcdefghij';
const STEAM_TOKEN = 'rc_probe-steam-9-0061-abcdefghijklmn';
const USER_STEAM_ID = '76561190000000555';

function seed(db: ReturnType<typeof openDb>, server: Record<string, unknown> | null) {
  const store = createStore(db);
  store.write('desktopBmToken', BM_TOKEN);
  store.write('desktopSteamKey', STEAM_KEY);
  store.write('desktopTrackerSteamIds', { '900101': USER_STEAM_ID });
  if (server) {
    store.write('desktopServerToken', server);
    store.write('desktopServerCache', { address: 'https://probe.invalid', info: null, list: null });
  }
  store.write('desktopSettings', { v: 2, teamChat: true });
  db.insert(bmServers).values({ relayId: 'r1', bmId: '777', name: 'Probe BM' }).run();
  db.insert(bmTracked).values({ bmPlayerId: '900101', groupKey: 'g', groupName: 'G', name: 'Hannelore' }).run();
  db.insert(bmObserved).values({ bmId: '777', bmPlayerId: '900101', online: true, start: 1, end: 2 }).run();
}

const keys = (db: ReturnType<typeof openDb>) =>
  db
    .select({ key: rustState.key })
    .from(rustState)
    .all()
    .map((r) => r.key)
    .sort();

describe('RCP-0061 Aufräumen beim ersten Start', () => {
  it('[AK Bestand] Token, Schlüssel, SteamIDs, Geräte-Token von Hand samt Stand und lokale Liste weg; sicher gelöscht, eine feste Logzeile', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0061-'));
    try {
      const file = path.join(dir, 'app.db');
      const db = openDb(file);
      seed(db, { address: 'https://probe.invalid', token: HAND_TOKEN, via: 'token' });
      const logs: string[] = [];
      const out = retireLocalTracker(db, (area, text) => void logs.push(`${area}: ${text}`));
      expect(out).toEqual({ keys: 3, handToken: true, tracked: 1, observed: 1, mappings: 1 });
      // was nicht entfällt, bleibt
      expect(keys(db)).toEqual(['desktopSettings']);
      expect(db.select().from(bmTracked).all()).toEqual([]);
      expect(db.select().from(bmObserved).all()).toEqual([]);
      expect(db.select().from(bmServers).all()).toEqual([]);
      expect(logs).toEqual([
        'app: Aufgeräumt (RCP-0061): eigener Battlemetrics-Token, Steam-Schlüssel, Geräte-Token von Hand und lokale Trackerliste entfernt, soweit vorhanden',
      ]);
      for (const secret of [BM_TOKEN, STEAM_KEY, HAND_TOKEN, USER_STEAM_ID]) {
        expect(logs.join('\n')).not.toContain(secret);
      }
      // ein zweiter Start findet nichts mehr und schreibt nichts ins Log
      expect(retireLocalTracker(db, (area, text) => void logs.push(`${area}: ${text}`))).toEqual({
        keys: 0,
        handToken: false,
        tracked: 0,
        observed: 0,
        mappings: 0,
      });
      expect(logs).toHaveLength(1);
      db.$client.close();
      // kein Klartext in Datenbank und WAL (`secure_delete`, WAL geleert)
      for (const name of readdirSync(dir)) {
        const bytes = readFileSync(path.join(dir, name));
        if (statSync(path.join(dir, name)).size === 0) continue;
        for (const secret of [BM_TOKEN, STEAM_KEY, HAND_TOKEN]) {
          expect(bytes.includes(Buffer.from(secret)), `${secret} in ${name}`).toBe(false);
        }
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('[AK Bestand] eine Anmeldung per Steam bleibt samt letztem Stand; die lokale Liste geht trotzdem', () => {
    const db = openDb(':memory:');
    seed(db, { address: FAKE_COMPANION.address, token: STEAM_TOKEN, via: 'steam', steamId: FAKE_STEAM_ID });
    const out = retireLocalTracker(db, () => {});
    expect(out).toMatchObject({ keys: 3, handToken: false, tracked: 1 });
    expect(keys(db)).toEqual(['desktopServerCache', 'desktopServerToken', 'desktopSettings']);
    expect(RETIRED_KEYS).toEqual(['desktopBmToken', 'desktopSteamKey', 'desktopTrackerSteamIds']);
  });

  it('[AK Bestand] ein unlesbarer Zugang oder einer ohne gültige SteamID gilt als Token von Hand und geht', () => {
    for (const bad of [
      { address: 'https://probe.invalid', token: HAND_TOKEN },
      { address: 'https://probe.invalid', token: HAND_TOKEN, via: 'steam', steamId: '123' },
    ]) {
      const db = openDb(':memory:');
      createStore(db).write('desktopServerToken', bad);
      expect(retireLocalTracker(db, () => {}).handToken).toBe(true);
      expect(keys(db)).toEqual([]);
    }
    const db = openDb(':memory:');
    db.insert(rustState).values({ key: 'desktopServerToken', value: '{kaputt' }).run();
    expect(retireLocalTracker(db, () => {}).handToken).toBe(true);
    expect(keys(db)).toEqual([]);
  });

  it('[AK Bestand] der Hauptprozess räumt nach `secureDelete` und vor dem Aufbau der Module auf; ein Fehler hält den Start nicht auf', () => {
    const index = source('apps/desktop/src/main/index.ts');
    const at = (s: string) => index.indexOf(s);
    expect(at('retireLocalTracker(db, log);')).toBeGreaterThan(at('secureDelete(db, log);'));
    expect(at('retireLocalTracker(db, log);')).toBeLessThan(at('await assemble(db, log);'));
    expect(index).toContain('Aufräumen (RCP-0061) fehlgeschlagen: ${describeError(e)}');
    // das Modul loggt genau eine feste Zeile, nie Werte aus der Datenbank
    const retire = source('apps/desktop/src/main/retire.ts');
    expect(retire.match(/log\(/g)).toHaveLength(1);
    expect(retire).not.toMatch(/log\([^)]*\$\{/);
  });
});

function companionOnly(opts: { login?: boolean } = {}) {
  const db = openDb(':memory:');
  const server = createFakeCompanion();
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: Date.now,
    log: () => {},
    api: server.api,
    active: () => ({ relayId: FAKE_COMPANION.relay, name: FAKE_SERVER }),
    onEvent: () => {},
    onChange: () => {},
    ...(opts.login === false ? {} : { login: server.login }),
    self: () => ({ steamId: FAKE_STEAM_ID, steamName: 'Probe-Spieler' }),
    connected: () => true,
    connection: () => 1,
  });
  return { db, server, companion };
}

describe('RCP-0061 „Spieler & Tracker“ ohne Anmeldung', () => {
  it('[AK Tracker] leerer Stand mit Erklärung statt eigener Liste; keine Anfrage; Ändern abgelehnt', async () => {
    const s = companionOnly();
    expect(s.companion.trackerState(true, true)).toEqual({
      relayId: FAKE_COMPANION.relay,
      server: FAKE_SERVER,
      mapping: null,
      at: null,
      stale: false,
      reason: null,
      online: [],
      groups: [],
      tracked: 0,
      maxTracked: 500,
      remote: null,
      refusal: null,
    });
    expect(await s.companion.add('noxx', '')).toEqual({ ok: false, text: 'Nicht am Companion-Server angemeldet.' });
    expect(await s.companion.track('900101', '')).toMatchObject({ ok: false });
    expect(await s.companion.history('900101')).toBeNull();
    expect(s.companion.alarmLines(FAKE_COMPANION.relay, Date.now())).toEqual([]);
    expect(s.companion.trackedPlayers()).toEqual([]);
    expect(s.server.requests()).toBe(0);
    s.companion.stop();
  });

  it('[AK Tracker] nach „Kein Zugang“ nennt der Stand die Ablehnung; nach der Anmeldung gilt die Liste des Servers', async () => {
    const s = companionOnly();
    s.server.mode('noAccess');
    await s.companion.login(FAKE_COMPANION.address, 'PC');
    expect(s.companion.trackerState()).toMatchObject({ remote: null, refusal: 'no_access' });
    s.server.mode('access');
    expect(await s.companion.login(FAKE_COMPANION.address, 'PC')).toMatchObject({ ok: true });
    expect(s.companion.trackerState()).toMatchObject({ refusal: null, remote: { address: FAKE_COMPANION.address } });
    s.companion.stop();
  });

  it('[AK Brücke] `rc:tracker` geht an den Companion-Server; die entfernten Kanäle gibt es nicht mehr', async () => {
    const s = companionOnly();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const deps = {
      companion: s.companion,
      trusted: () => true,
      viewer: () => 'main',
    } as unknown as BridgeDeps;
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, deps);
    const state = (await handlers.get(CHANNELS.tracker)!({}, true, true)) as { remote: unknown };
    expect(state.remote).toBeNull();
    for (const gone of [
      'rc:companion-set',
      'rc:tracker-adopt',
      'rc:tracker-adopt-dismiss',
      'rc:bm-token-set',
      'rc:bm-token-remove',
      'rc:bm-token-open',
      'rc:steam-key',
      'rc:steam-key-set',
      'rc:steam-key-remove',
      'rc:steam-key-open',
    ]) {
      expect(Object.values(CHANNELS), gone).not.toContain(gone);
      expect(handlers.has(gone), gone).toBe(false);
    }
    s.companion.stop();
  });

  it('[AK Ansicht] ohne Anmeldung Erklärung mit Knöpfen zu Einstellungen und Assistent; keine Token-Seite mehr', () => {
    const view = source('apps/desktop/src/renderer/views/TrackerView.tsx');
    expect(view).toContain('data-testid="tracker-signin"');
    expect(view).toContain('data-testid="tracker-settings"');
    expect(view).toContain('data-testid="tracker-onboarding"');
    expect(view).toContain('Melde dich am Companion-Server an');
    expect(view).not.toMatch(/openBmTokens|tracker-token-page|eigenen Battlemetrics-Token/);
  });
});

describe('RCP-0061 App benutzbar ohne erreichbaren Companion-Server', () => {
  it('[AK Ausfall] Geräte und Übersicht laufen über Rust+ weiter; der Tracker zeigt den letzten Stand mit Grund', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    try {
      const db = openDb(':memory:');
      const core = createDesktopCore({
        db,
        ...fake,
        companionApi: fake.companion,
        companionLogin: fake.companionLogin,
        log: () => {},
        onChange: () => {},
      });
      const back = `${fake.returnUrl}#code=probe-code-0123456789-abcdef`;
      expect(await core.link(async () => back)).toMatchObject({ ok: true });
      await until(() => core.state().connection.connected, 'Probe verbunden');
      expect(await core.companion.login(FAKE_COMPANION.address, 'PC')).toMatchObject({ ok: true });
      // Team-Meldung und Liste (die Überschicht fragt das Team im 5-s-Takt; hier direkt)
      await core.overview();
      await until(() => (core.companion.trackerState().remote?.fetchedAt ?? null) !== null, 'Liste vom Server');
      const before = core.companion.trackerState();
      expect(before.groups.length).toBeGreaterThan(0);

      fake.probe.companion('down');
      expect(await core.companion.check()).toMatchObject({ ok: false, text: /nicht erreichbar/ });
      const after = core.companion.trackerState();
      expect(after.remote?.problem).toMatch(/nicht erreichbar/);
      // letzter Stand bleibt, mit Alter
      expect(after.groups).toEqual(before.groups);
      expect(after.remote?.fetchedAt).toBe(before.remote?.fetchedAt);
      // Rust+ läuft weiter
      const overview = await core.overview();
      expect(overview.server).toBe(FAKE_SERVER);
      await until(() => core.devices().devices.some((d) => d.state === 'ok'), 'Geräte gelesen');
      expect(core.state().connection.connected).toBe(true);
      await core.stop();
    } finally {
      fake.stop();
    }
  });

  it('[AK Ausfall] ist der Server schon beim Anmelden weg, bleibt alles Übrige unberührt', async () => {
    const fake = await createFakePorts({ pushDelayMs: 5 });
    try {
      const db = openDb(':memory:');
      const core = createDesktopCore({
        db,
        ...fake,
        companionApi: fake.companion,
        companionLogin: fake.companionLogin,
        log: () => {},
        onChange: () => {},
      });
      fake.probe.companion('down');
      await core.link(async () => `${fake.returnUrl}#code=probe-code-0123456789-abcdef`);
      await until(() => core.state().connection.connected, 'Probe verbunden');
      expect(await core.companion.login(FAKE_COMPANION.address, 'PC')).toMatchObject({ ok: false });
      expect(core.companion.trackerState()).toMatchObject({ remote: null });
      await until(() => core.devices().devices.length > 0, 'Geräte');
      expect((await core.overview()).server).toBe(FAKE_SERVER);
      await core.stop();
    } finally {
      fake.stop();
    }
  });
});

describe('RCP-0061 Einrichtungs-Assistent mit festem Ablauf', () => {
  it('[AK Assistent] „Piscord“ nur, wenn der Server dich als Betreiber meldet; keine Wegwahl', async () => {
    expect(onboardingSteps(false)).toEqual(['link', 'companion', 'client', 'summary']);
    expect(onboardingSteps(true)).toEqual(['link', 'companion', 'serverSetup', 'client', 'summary']);
    const db = openDb(':memory:');
    const server = createFakeCompanion();
    const core = createDesktopCore({
      db,
      auth: {
        loginUrl: () => 'https://login.example.invalid/',
        exchange: async () => ({ steamId: FAKE_STEAM_ID, token: 't', expiresAt: Date.now() + 86_400_000 }),
        steamName: async () => 'Probe-Spieler',
        history: async () => [],
      },
      push: {
        register: async () => ({ push: 'p' }),
        unregister: async () => {},
        listen: async () => ({ stop: async () => {} }),
      },
      relay: { connect: () => ({ request: async () => ({}), close() {} }) },
      log: () => {},
      onChange: () => {},
      companionApi: server.api,
      companionLogin: server.login,
    });
    // ohne Anmeldung fragt die App die Rolle nicht
    expect(core.serverSetup.state().role).toBe('off');
    await core.companion.login(FAKE_COMPANION.address, 'PC');
    await core.serverSetup.refresh();
    expect(onboardingSteps(core.serverSetup.state().role === 'operator')).toContain('serverSetup');
    server.mode('noOperator');
    await core.serverSetup.refresh();
    expect(onboardingSteps(core.serverSetup.state().role === 'operator')).not.toContain('serverSetup');
    await core.stop();
    const wizard = source('apps/desktop/src/renderer/views/OnboardingWizard.tsx');
    expect(wizard).toContain("onboardingSteps(status.setup?.role === 'operator')");
    expect(wizard).not.toMatch(/onboarding-path|Nur für mich/);
  });
});

describe('RCP-0061 Netzziele', () => {
  it('[AK Netz] die App fragt weder Battlemetrics noch die Steam Web API noch die Steam-Community für den Tracker', () => {
    const dir = path.join(ROOT, 'apps/desktop/src');
    const files: string[] = [];
    const walk = (d: string) => {
      for (const name of readdirSync(d)) {
        const p = path.join(d, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name)) files.push(p);
      }
    };
    walk(dir);
    for (const f of files) {
      const text = readFileSync(f, 'utf8');
      for (const banned of [
        'api.battlemetrics.com',
        'BattlemetricsApi',
        'api.steampowered.com',
        '?xml=1',
        'battlemetrics.com/developers',
        'dev/apikey',
      ]) {
        expect(text.includes(banned), `${banned} in ${path.relative(ROOT, f)}`).toBe(false);
      }
    }
    for (const gone of ['steamkey.ts', 'steamweb.ts', 'steamname.ts']) {
      expect(
        files.some((f) => f.endsWith(`/main/${gone}`)),
        gone,
      ).toBe(false);
    }
  });
});
