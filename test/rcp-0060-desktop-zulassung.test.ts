// RCP-0060 B, App-Seite: „Kein Zugang“ und älterer Server statt Beitrittscode (`companion.ts`), Angebot und Erneuern
// des Accounts am Server als Betreiber (`companion-setup.ts`, `core.ts`), geteilte Sitzung der Anmeldefenster (ohne
// Electron: Sperrregel, Leeren beim Abmelden und bei „Kopplung entfernen“, Quelltext). Unechter Server des Probe-Modus,
// eigene Uhr, Datenbank im Speicher.
// RCP-0061: der Desktop-Kern meldet sich per Steam am unechten Server an (kein Geräte-Token von Hand mehr).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { companionNavAllowed, companionRequestBlocked } from '../apps/desktop/src/main/companion-login-url.js';
import { createCompanion, NO_ACCESS_TEXT, OLD_SERVER_TEXT } from '../apps/desktop/src/main/companion.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import {
  createFakeCompanion,
  FAKE_CODE,
  FAKE_COMPANION,
  FAKE_SERVER,
  FAKE_STEAM_ID,
} from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { openDb } from '../packages/core/src/db/index.js';
import { LOGIN_RETURN_URL } from '../packages/core/src/rustplus/facepunch.js';
import type { RustPlusAuth, RustPlusPush, RustPlusRelay } from '../packages/core/src/rustplus/ports.js';

const T0 = Date.parse('2026-12-14T12:00:00Z');
const DAY = 24 * 3_600_000;
const ADDRESS = FAKE_COMPANION.address;

function companionOnly() {
  const time = { t: T0 };
  const db = openDb(':memory:');
  const logs: string[] = [];
  const server = createFakeCompanion(() => time.t);
  const windows: string[] = [];
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: () => time.t,
    log: (area, text) => void logs.push(`${area}: ${text}`),
    api: server.api,
    active: () => ({ relayId: FAKE_COMPANION.relay, name: FAKE_SERVER }),
    onEvent: () => {},
    onChange: () => {},
    login: {
      ...server.login,
      window: (address, startUrl) => {
        windows.push(startUrl);
        return server.login.window(address, startUrl);
      },
    },
    self: () => ({ steamId: FAKE_STEAM_ID, steamName: 'Probe-Spieler' }),
    connected: () => true,
    connection: () => 1,
  });
  return { time, db, logs, server, companion, windows };
}

describe('RCP-0060 B: Anmeldung ohne Beitrittscode in der App', () => {
  it('[AK B] Kein Zugang: klarer Zustand mit Erklärung; erneut anmelden gelingt, sobald der Server zulässt', async () => {
    const s = companionOnly();
    s.server.mode('noAccess');
    const r = await s.companion.login(ADDRESS, 'PC');
    expect(r).toEqual({ ok: false, refusal: 'no_access', text: `Kein Zugang. ${NO_ACCESS_TEXT}` });
    expect(NO_ACCESS_TEXT).toBe(
      'Du bist im Spiel nicht im Team eines Nutzers dieses Companion-Servers. Lass dich im Spiel ins Team einladen und melde dich dann erneut an.',
    );
    expect(s.companion.state()).toMatchObject({
      configured: false,
      login: { busy: null, refusal: 'no_access', address: ADDRESS },
    });
    expect(s.logs).toContain('companion: Anmeldung: kein Zugang (nicht im Team)');
    // Hinweis verwerfen
    expect(s.companion.cancelLogin()).toMatchObject({ ok: true });
    expect(s.companion.state().login.refusal).toBeNull();
    expect(s.companion.cancelLogin()).toMatchObject({ ok: false });
    // nach der Einladung im Spiel: erneut anmelden (neues Fenster, neuer Vorgang)
    await s.companion.login(ADDRESS, 'PC');
    s.server.mode('access');
    expect(await s.companion.login(ADDRESS, 'PC')).toMatchObject({ ok: true });
    expect(s.windows).toHaveLength(3);
    expect(s.companion.state().login).toEqual({ busy: null, refusal: null, address: null });
    expect(s.server.setupLinks().extraFields).toBe(0);
    s.companion.stop();
  });

  it('[AK B] älterer Server verlangt einen Beitrittscode: fester Hinweis, kein Feld, nichts gesendet außer state/verifier/device', async () => {
    const s = companionOnly();
    s.server.mode('oldServer');
    const r = await s.companion.login(ADDRESS, '');
    expect(r).toEqual({ ok: false, refusal: 'old_server', text: OLD_SERVER_TEXT });
    expect(OLD_SERVER_TEXT).toBe(
      'Dieser Companion-Server ist älter und verlangt einen Beitrittscode; aktualisiere den Server.',
    );
    expect(s.companion.state().login.refusal).toBe('old_server');
    expect(s.server.setupLinks().extraFields).toBe(0);
    // `joinCode` gibt es am Modul nicht mehr
    expect('joinCode' in s.companion).toBe(false);
    s.companion.stop();
  });
});

describe('RCP-0060 B: geteilte Sitzung der Anmeldefenster (Regeln ohne Electron)', () => {
  it('[AK B] das Fenster des Companion-Servers darf nichts bei Facepunch anfragen, Steam und der Server bleiben erlaubt', () => {
    for (const url of [
      'https://companion-rust.facepunch.com/login-direct?returnUrl=x',
      'https://Companion-Rust.FACEPUNCH.com./api/push/register',
      'https://facepunch.com/',
      'wss://companion-rust.facepunch.com/socket/1',
      'https://app.playrust.com/assets/yandex-browser-manifest.json',
      'kein url',
    ]) {
      expect(companionRequestBlocked(url), url).toBe(true);
    }
    for (const url of [
      'https://steamcommunity.com/openid/login?x=1',
      'https://community.akamai.steamstatic.com/public/css/x.css',
      'https://rc.example.org/rc/auth/steam/start',
      'https://notfacepunch.com/',
      'https://facepunch.com.example.org/',
      'data:image/png;base64,AAAA',
    ]) {
      expect(companionRequestBlocked(url), url).toBe(false);
    }
    // die Navigationsregeln des Hauptrahmens bleiben (RCP-0052)
    expect(companionNavAllowed('https://companion-rust.facepunch.com/', 'https://rc.example.org/rc')).toBe(false);
  });

  it('[AK B] Quelltext: eine Sitzung nur im Speicher, geleert beim Abmelden/Entfernen und bei „Kopplung entfernen“', () => {
    const read = (f: string) => readFileSync(path.join('apps/desktop/src/main', f), 'utf8');
    const shared = read('login-session.ts');
    expect(shared).toMatch(/session\.fromPartition\(`rc-login-\$\{Date\.now\(\)\}-\$\{\+\+counter\}`\)/);
    expect(shared).not.toContain('persist:');
    expect(shared).toContain('ses.clearStorageData()');
    // Fenster leeren die Sitzung nicht mehr selbst (sonst wäre Steam im nächsten Fenster wieder abgemeldet)
    for (const f of ['login.ts', 'companion-login.ts']) expect(read(f), f).not.toContain('clearStorageData');
    const core = read('core.ts');
    expect(core.match(/opts\.clearLoginSession\?\.\(\)/g)).toHaveLength(2);
    expect(read('index.ts')).toMatch(
      /clearLoginSession: \(\) => \{\s*loginSessionClears \+= 1;\s*clearLoginSession\(\);/,
    );
  });
});

/** Desktop-Kern mit eigener Kopplung (gestelltes Facepunch) und dem unechten Companion-Server */
function desktop() {
  const time = { t: T0 };
  const db = openDb(':memory:');
  const server = createFakeCompanion(() => time.t);
  const auth: RustPlusAuth = {
    loginUrl: () => 'https://login.example.invalid/',
    exchange: async () => ({ steamId: FAKE_STEAM_ID, token: 'APP-TOKEN-geheim', expiresAt: time.t + 30 * DAY }),
    steamName: async () => 'Probe-Spieler',
    history: async () => [],
  };
  const push: RustPlusPush = {
    register: async () => ({ push: 'APP-PUSH' }),
    unregister: async () => {},
    listen: async () => ({ stop: async () => {} }),
  };
  const relay: RustPlusRelay = {
    connect: (_o, events) => {
      queueMicrotask(() => events.status('connecting'));
      return { request: async () => ({}), close() {} };
    },
  };
  const window = { calls: 0, answer: (): string | null => `${LOGIN_RETURN_URL}#code=${FAKE_CODE}` };
  let clears = 0;
  const core = createDesktopCore({
    db,
    auth,
    push,
    relay,
    log: () => {},
    now: () => time.t,
    onChange: () => {},
    companionApi: server.api,
    companionLogin: server.login,
    companionSetupWindow: async () => {
      window.calls++;
      return window.answer();
    },
    clearLoginSession: () => void clears++,
  });
  return { time, db, server, core, window, clears: () => clears };
}

describe('RCP-0060 B: Betreiber-Ablauf (Angebot, Erneuern im selben Zug)', () => {
  it('[AK B] Angebot nur für Betreiber mit Piscord am Server und ohne gültigen Account; ein Klick öffnet das Fenster', async () => {
    const d = desktop();
    expect((await d.core.companion.login(ADDRESS, 'PC')).ok).toBe(true);
    await d.core.serverSetup.refresh();
    // Dresh ist am Server gültig gekoppelt: kein Angebot
    expect(d.core.serverSetup.state()).toMatchObject({ role: 'operator', offer: false });
    d.server.mode('setupEmpty');
    await d.core.serverSetup.refresh();
    expect(d.core.serverSetup.state().offer).toBe(true);
    // ohne Piscord am Server kein Angebot
    d.server.mode('piscordUnavailable');
    await d.core.serverSetup.refresh();
    expect(d.core.serverSetup.state().offer).toBe(false);
    d.server.mode('piscordAvailable');
    await d.core.serverSetup.refresh();
    // eigene Kopplung (zum ersten Mal): der Server wird dabei nicht angefasst, das Angebot bleibt
    const first = await d.core.link(async () => `${LOGIN_RETURN_URL}#code=APP`);
    expect(first).toMatchObject({ ok: true });
    expect(first.ok && first.server).toBeUndefined();
    expect(d.window.calls).toBe(0);
    expect(d.core.serverSetup.state().offer).toBe(true);
    // ein Klick auf „Jetzt koppeln“ = genau ein Aufruf ohne weitere Rückfrage
    expect(await d.core.serverSetup.link(false)).toMatchObject({ ok: true });
    expect(d.window.calls).toBe(1);
    expect(d.core.serverSetup.state().offer).toBe(false);
    // Nicht-Betreiber: kein Angebot
    d.server.mode('setupEmpty');
    d.server.mode('noOperator');
    await d.core.serverSetup.refresh();
    expect(d.core.serverSetup.state()).toMatchObject({ role: 'notOperator', offer: false });
    await d.core.stop();
  });

  it('[AK B] Erneuern als Betreiber erneuert den Account gleicher SteamID am Server mit; scheitert das, bleibt die eigene Kopplung', async () => {
    const d = desktop();
    expect((await d.core.companion.login(ADDRESS, 'PC')).ok).toBe(true);
    expect((await d.core.link(async () => `${LOGIN_RETURN_URL}#code=APP`)).ok).toBe(true);
    await d.core.serverSetup.refresh();
    expect(await d.core.serverSetup.link(false)).toMatchObject({ ok: true });
    expect(d.server.setupLinks().links).toBe(1);
    // Erneuern: eigene Kopplung, danach ohne Rückfrage das Fenster für den Server
    d.time.t += DAY;
    const renewed = await d.core.link(async () => `${LOGIN_RETURN_URL}#code=APP2`);
    expect(renewed).toMatchObject({ ok: true, server: { ok: true, text: expect.stringMatching(/erneuert/) } });
    expect(d.window.calls).toBe(2);
    expect(d.server.setupLinks()).toMatchObject({ links: 2, allCodes: true, sawToken: false });
    // zweiter Teil scheitert (Fenster geschlossen): die eigene Kopplung gilt, die Antwort sagt es
    d.window.answer = () => null;
    const half = await d.core.link(async () => `${LOGIN_RETURN_URL}#code=APP3`);
    expect(half).toMatchObject({ ok: true, server: { ok: false, text: 'Abgebrochen.' } });
    expect(d.core.state().account).toMatchObject({ status: 'active' });
    // kein Betreiber: kein zweiter Teil
    d.window.answer = () => `${LOGIN_RETURN_URL}#code=${FAKE_CODE}`;
    d.server.mode('noOperator');
    const plain = await d.core.link(async () => `${LOGIN_RETURN_URL}#code=APP4`);
    expect(plain.ok && plain.server).toBeUndefined();
    expect(d.window.calls).toBe(3);
    await d.core.stop();
  });

  it('[AK B] die geteilte Sitzung wird bei „Kopplung entfernen“ und beim Entfernen des Companion-Servers geleert', async () => {
    const d = desktop();
    expect((await d.core.link(async () => `${LOGIN_RETURN_URL}#code=APP`)).ok).toBe(true);
    expect(d.clears()).toBe(0);
    expect(await d.core.unlink()).toBe(true);
    expect(d.clears()).toBe(1);
    expect((await d.core.companion.login(ADDRESS, 'PC')).ok).toBe(true);
    expect(d.core.companion.remove()).toMatchObject({ ok: true });
    expect(d.clears()).toBe(2);
    await d.core.stop();
  });
});
