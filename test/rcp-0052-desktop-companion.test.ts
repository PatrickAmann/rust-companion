// RCP-0052, Abschnitt D: die Desktop-App meldet sich per Steam am Companion-Server an, meldet ihr Team und zeigt,
// wer aus dem Team den Server nutzt. Modul-Tests mit dem unechten Server des Probe-Modus und eigener Uhr; dazu ein
// Test der echten Umsetzung (`companionApi`, `companionPublicApi`, `createCompanion`) gegen den echten Server aus
// `apps/bot/src/api.ts` + `login.ts` auf 127.0.0.1 (Port 0, Steam gestellt, Schritte des Fensters per fetch).
import { afterEach, describe, expect, it } from 'vitest';
import {
  CompanionError,
  companionApi,
  companionPublicApi,
  type CompanionTeamReport,
} from '../apps/desktop/src/main/companion-api.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  companionDoneState,
  companionLoginTitle,
  companionNavAllowed,
} from '../apps/desktop/src/main/companion-login-url.js';
import {
  createCompanion,
  PENDING_MS,
  problemText,
  REPORT_MS,
  teamReport,
  waitText,
  type CompanionLoginPorts,
} from '../apps/desktop/src/main/companion.js';
import { createFakeCompanion, FAKE_COMPANION, FAKE_SERVER, FAKE_STEAM_ID } from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS, type TeamMemberSummary } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { rustState } from '../packages/core/src/db/schema.js';
import {
  ALICE,
  back,
  BOB,
  CARL,
  harness,
  JOIN,
  redeem,
  RELAY,
  start,
  steamAnswer,
  stripProxy,
} from './helpers/companion-login.js';

const T0 = Date.parse('2026-12-13T12:00:00Z');
const MIN = 60_000;
const ADDRESS = FAKE_COMPANION.address;
const DRESH = FAKE_COMPANION.bot;
const KALLE = '76561190000000003';

const member = (steamId: string, name: string, leader = false): TeamMemberSummary => ({
  steamId,
  name,
  online: true,
  alive: true,
  leader,
  grid: 'G7',
  x: 1234.5,
  y: 2345.5,
  deathAt: 0,
  spawnAt: 0,
});
const PROBE_TEAM = [
  member(FAKE_STEAM_ID, 'Probe-Spieler'),
  member(DRESH, 'Dresh <b>Fumble</b>', true),
  member(KALLE, 'Kalle'),
];

/** Modul mit dem unechten Server des Probe-Modus, eigener Uhr, Datenbank im Speicher */
function setup(
  o: {
    self?: string;
    db?: ReturnType<typeof openDb>;
    time?: { t: number };
    server?: ReturnType<typeof createFakeCompanion>;
    /** Wird im Fenster aufgerufen (z. B. Uhr vorstellen) */
    inWindow?: () => void;
  } = {},
) {
  const db = o.db ?? openDb(':memory:');
  const time = o.time ?? { t: T0 };
  const logs: string[] = [];
  const server = o.server ?? createFakeCompanion(() => time.t);
  /** Aufrufe der Wege eines angemeldeten Nutzers (`me`, `team`, `reportTeam`, `revokeDevice`) */
  const accountCalls: string[] = [];
  const link = { connected: true, conn: 1 };
  const self = {
    current: { steamId: o.self ?? FAKE_STEAM_ID, steamName: 'Probe-Spieler' } as
      { steamId: string; steamName: string } | undefined,
  };
  const windows: string[] = [];
  const login: CompanionLoginPorts = {
    public: server.login.public,
    account: (address, token) => {
      const inner = server.login.account(address, token);
      const count =
        <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
        (...a: A) => {
          accountCalls.push(`${name}(${a.map((x) => JSON.stringify(x)).join(',')})`);
          return fn(...a);
        };
      return {
        me: count('me', inner.me),
        revokeDevice: count('revokeDevice', inner.revokeDevice),
        reportTeam: count('reportTeam', inner.reportTeam),
        team: count('team', inner.team),
      };
    },
    window: (address, startUrl) => {
      windows.push(startUrl);
      o.inWindow?.();
      return server.login.window(address, startUrl);
    },
  };
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: () => time.t,
    log: (area, text) => void logs.push(`${area}: ${text}`),
    api: server.api,
    active: () => ({ relayId: FAKE_COMPANION.relay, name: FAKE_SERVER }),
    onEvent: () => {},
    onChange: () => {},
    login,
    self: () => self.current,
    connected: () => link.connected,
    connection: () => (link.connected ? link.conn : undefined),
  });
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { db, time, logs, server, link, self, windows, companion, settle, accountCalls };
}

/** Anmeldung samt Beitrittscode (beim ersten Mal) */
async function signedIn(s: ReturnType<typeof setup>) {
  const r = await s.companion.login(ADDRESS, 'Probe-PC', FAKE_COMPANION.joinCode);
  expect(r).toMatchObject({ ok: true });
  await s.settle();
}

describe('RCP-0052 D: Anmelde-Fenster, Regeln ohne Electron (`companion-login-url.ts`)', () => {
  const A = 'https://rc.example.org/rc';
  const STATE = 'a'.repeat(43);
  it('[AK D] Ende nur genau unter `<adresse>/auth/done` mit einer gültigen `state`', () => {
    expect(companionDoneState(`${A}/auth/done?state=${STATE}`, A)).toBe(STATE);
    expect(companionDoneState(`http://127.0.0.1:8787/auth/done?state=${STATE}`, 'http://127.0.0.1:8787')).toBe(STATE);
    for (const bad of [
      `https://rc.example.org/auth/done?state=${STATE}`,
      `${A}/auth/done/x?state=${STATE}`,
      `${A}/auth/steam/return?state=${STATE}`,
      `https://evil.example.org/rc/auth/done?state=${STATE}`,
      `http://rc.example.org/rc/auth/done?state=${STATE}`,
      `${A}/auth/done?state=${STATE}&state=${STATE}`,
      `${A}/auth/done?state=kurz`,
      `${A}/auth/done`,
      `https://user@rc.example.org/rc/auth/done?state=${STATE}`,
      'kein-url',
    ]) {
      expect(companionDoneState(bad, A), bad).toBeNull();
    }
  });

  it('[Nacharbeit 4, 8] Titelzeile nach Art des Hosts; `state` genau 43 Zeichen', () => {
    expect(companionLoginTitle('https://steamcommunity.com/openid/login?x=1', A)).toBe('Steam – steamcommunity.com');
    expect(companionLoginTitle('https://login.steampowered.com/', A)).toBe('Steam – login.steampowered.com');
    expect(companionLoginTitle(`${A}/auth/steam/start?challenge=x`, A)).toBe(
      'Seite des Companion-Servers – rc.example.org (hier kein Steam-Passwort eingeben)',
    );
    // eine nachgebaute Steam-Seite unter der Adresse des Servers heißt nie „Steam“
    expect(companionLoginTitle(`${A}/openid/login?steamcommunity.com`, A)).toMatch(/^Seite des Companion-Servers/);
    expect(companionLoginTitle('http://steamcommunity.com/', A)).toBe('Am Companion-Server anmelden');
    expect(companionLoginTitle('kaputt', A)).toBe('Am Companion-Server anmelden');
    expect(companionDoneState(`${A}/auth/done?state=${'a'.repeat(42)}`, A)).toBeNull();
    expect(companionDoneState(`${A}/auth/done?state=${'a'.repeat(44)}`, A)).toBeNull();
  });

  it('[AK D] Navigation nur zur Adresse des Servers (samt Pfad) und zu Steam über HTTPS', () => {
    for (const ok of [
      `${A}/auth/steam/start?challenge=x`,
      `${A}/auth/done?state=${STATE}`,
      'https://steamcommunity.com/openid/login?openid.mode=checkid_setup',
      'https://login.steampowered.com/jwt/finalizelogin',
      'https://store.steampowered.com/login/',
      'https://help.steampowered.com/',
    ]) {
      expect(companionNavAllowed(ok, A), ok).toBe(true);
    }
    for (const bad of [
      'https://rc.example.org/anders',
      'https://rc.example.org/rcx/auth/done',
      'http://steamcommunity.com/openid/login',
      'https://steamcommunity.com:8443/openid/login',
      'https://steamcommunity.com.evil.org/',
      'https://evilsteamcommunity.com/',
      'https://example.org/',
      'file:///etc/passwd',
      'javascript:alert(1)',
      'data:text/html,x',
    ]) {
      expect(companionNavAllowed(bad, A), bad).toBe(false);
    }
  });
});

describe('RCP-0052 D: Abruf (`companion-api.ts`)', () => {
  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  it('[AK D] `auth` ohne Token: 401 heißt keine Anmeldung; `join_code` trägt die Restversuche; Token streng geprüft', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    let answer: () => Response = () => json({ error: 'unauthorized', text: 'x' }, 401);
    const f = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return answer();
    }) as unknown as typeof fetch;
    const api = companionPublicApi('https://rc.example.org', f);
    expect(await api.auth()).toEqual({ steam: false });
    expect(new Headers(seen[0]!.init.headers).get('authorization')).toBeNull();
    expect(seen[0]!.init.redirect).toBe('error');
    answer = () => json({ name: 'rust-companion', api: 1, login: { steam: true } });
    expect(await api.auth()).toEqual({ steam: true });
    answer = () => json({ error: 'join_code', text: 'Beitrittscode falsch', attemptsLeft: 2 }, 403);
    await expect(api.exchange({ state: 's', verifier: 'v', device: 'PC', joinCode: 'x' })).rejects.toMatchObject({
      kind: 'refused',
      detail: { code: 'join_code', attemptsLeft: 2 },
    });
    expect(JSON.parse(String(seen.at(-1)!.init.body))).toEqual({
      state: 's',
      verifier: 'v',
      device: 'PC',
      joinCode: 'x',
    });
    // ohne Code geht das Feld gar nicht hinaus
    await expect(api.exchange({ state: 's', verifier: 'v', device: 'PC' })).rejects.toBeInstanceOf(CompanionError);
    expect(Object.keys(JSON.parse(String(seen.at(-1)!.init.body)))).toEqual(['state', 'verifier', 'device']);
    answer = () => json({ token: 'kurz', steamId: ALICE, device: 'PC' });
    await expect(api.exchange({ state: 's', verifier: 'v', device: 'PC' })).rejects.toMatchObject({ kind: 'invalid' });
    answer = () => json({ token: `rc_${'a'.repeat(43)}`, steamId: '123', device: 'PC' });
    await expect(api.exchange({ state: 's', verifier: 'v', device: 'PC' })).rejects.toMatchObject({ kind: 'invalid' });
  });

  it('[AK D] `reportTeam` schickt genau Server, Mitglieder (SteamID, Name) und Leader, sonst nichts', async () => {
    const seen: RequestInit[] = [];
    const f = (async (_url: string, init: RequestInit) => {
      seen.push(init);
      return json({ server: 'S', report: null, validDays: 30, teammates: [] });
    }) as unknown as typeof fetch;
    const api = companionApi('https://rc.example.org', `rc_${'a'.repeat(43)}`, f);
    const report = {
      server: { relay: 'relay-1', name: 'S', extra: 1 },
      members: [{ steamId: ALICE, name: 'Alice', x: 1, y: 2 }],
      leader: null,
      token: 'geheim',
    } as unknown as CompanionTeamReport;
    await api.reportTeam(report);
    expect(seen[0]!.method).toBe('PUT');
    expect(JSON.parse(String(seen[0]!.body))).toEqual({
      server: { relay: 'relay-1', name: 'S' },
      members: [{ steamId: ALICE, name: 'Alice' }],
      leader: '0',
    });
  });

  it('[AK D] `teamReport`: eigene SteamID vorn, Positionen fallen weg, keine fremde Form, höchstens 64', () => {
    const plan = teamReport({ relayId: 'r-1', name: 'Server' }, { steamId: ALICE, steamName: 'Alice' }, [
      member(BOB, 'Bob', true),
      member(ALICE, 'Alice im Spiel'),
      member('0', 'kaputt'),
      member(BOB, 'Bob doppelt'),
    ])!;
    expect(plan.body).toEqual({
      server: { relay: 'r-1', name: 'Server' },
      members: [
        { steamId: ALICE, name: 'Alice im Spiel' },
        { steamId: BOB, name: 'Bob' },
      ],
      leader: BOB,
    });
    // ohne Team: nur man selbst
    expect(teamReport({ relayId: 'r-1', name: 'S' }, { steamId: ALICE, steamName: 'Alice' }, [])!.body.members).toEqual(
      [{ steamId: ALICE, name: 'Alice' }],
    );
    const many = [
      member(ALICE, 'Alice'),
      ...Array.from({ length: 80 }, (_, i) => member(`7656119${String(i).padStart(10, '0')}`, `M${i}`)),
    ];
    const big = teamReport({ relayId: 'r-1', name: 'S' }, { steamId: ALICE, steamName: 'Alice' }, many)!;
    expect(big.body.members).toHaveLength(64);
    expect(big.body.members[0]!.steamId).toBe(ALICE);
    expect(
      teamReport({ relayId: 'mit leerzeichen', name: 'S' }, { steamId: ALICE, steamName: 'A' }, []),
    ).toBeUndefined();
    // Nacharbeit 1: eine nicht leere Liste ohne die eigene SteamID (Team eines anderen Accounts) gilt nie
    expect(
      teamReport({ relayId: 'r-1', name: 'S' }, { steamId: ALICE, steamName: 'A' }, [member(BOB, 'Bob')]),
    ).toBeUndefined();
  });
});

describe('RCP-0052 D: Anmeldung und Team in der App (`companion.ts`, unechter Server)', () => {
  it('[AK D] Beitrittscode: Nachfrage, falsch mit Restversuchen, richtig: angemeldet; nichts Geheimes im Stand oder Log', async () => {
    const s = setup();
    const first = await s.companion.login(`${ADDRESS}/`, '  Mein <PC>  ', '');
    expect(first).toEqual({
      ok: false,
      text: 'Dieser Companion-Server verlangt bei der ersten Anmeldung einen Beitrittscode. Du bekommst ihn von dem, der den Server betreibt.',
      joinCode: { attemptsLeft: 3 },
    });
    expect(s.windows).toHaveLength(1);
    expect(s.windows[0]).toMatch(/^https:\/\/probe\.invalid\/auth\/steam\/start\?challenge=[A-Za-z0-9_-]{43}$/);
    expect(s.companion.state().login.joinCode).toEqual({ attemptsLeft: 3, text: first.text });
    expect(await s.companion.joinCode('falsch')).toEqual({
      ok: false,
      text: 'Beitrittscode falsch. Noch 2 Versuche.',
      joinCode: { attemptsLeft: 2 },
    });
    expect(await s.companion.joinCode('  ')).toMatchObject({ ok: false, text: 'Bitte den Beitrittscode eingeben.' });
    const ok = await s.companion.joinCode(FAKE_COMPANION.joinCode);
    expect(ok).toEqual({ ok: true, text: 'Angemeldet als Probe-Spieler (7656…0001), Gerät „Mein <PC>“.' });
    // kein zweites Fenster für den Code
    expect(s.windows).toHaveLength(1);
    await s.settle();
    const state = s.companion.state();
    expect(state).toMatchObject({
      configured: true,
      login: { busy: null, joinCode: null, address: null },
      account: { via: 'steam', steamId: '7656…0001', name: 'Probe-Spieler', wrongAccount: false, linked: true },
    });
    expect(state.account!.devices!.map((d) => [d.name, d.current])).toEqual([
      ['Laptop', false],
      ['Mein <PC>', true],
    ]);
    const dump = JSON.stringify([state, s.logs]);
    expect(dump).not.toContain(FAKE_COMPANION.joinCode);
    expect(dump).not.toContain('rc_probe-steam');
    expect(dump).not.toContain(FAKE_STEAM_ID);
    expect(dump).not.toContain('falsch"');
    // das Token steht nur in der Datenbank
    const row = s.db
      .select()
      .from(rustState)
      .all()
      .find((r) => r.key === 'desktopServerToken')!;
    expect(JSON.parse(row.value)).toMatchObject({ address: ADDRESS, via: 'steam', steamId: FAKE_STEAM_ID });
    expect(s.logs.filter((l) => l.startsWith('companion:'))).toEqual([
      'companion: Anmeldung per Steam gestartet',
      'companion: Anmeldung: Beitrittscode verlangt',
      'companion: Anmeldung: Beitrittscode abgelehnt',
      'companion: Per Steam angemeldet',
      // ohne Team-Stand aus Rust+ keine Meldung, also (noch) keine Liste dieses Rust-Servers (RCP-0053: `no_report`)
      'companion: Trackerliste: keine gültige Team-Meldung für diesen Rust-Server',
    ]);
    // eine zweite Anmeldung erst nach dem Abmelden
    expect(await s.companion.login(ADDRESS, '', '')).toMatchObject({ ok: false, text: /bereits per Steam angemeldet/ });
  });

  it('[AK D] drei falsche Codes verbrauchen den Vorgang; abgelaufene Nachfrage gilt nicht; ohne Steam-Login am Server: Hinweis', async () => {
    const s = setup();
    await s.companion.login(ADDRESS, '', '');
    await s.companion.joinCode('a');
    await s.companion.joinCode('b');
    expect(await s.companion.joinCode('c')).toEqual({
      ok: false,
      text: 'Beitrittscode falsch. Dieser Anmeldevorgang ist verbraucht; bitte erneut mit Steam anmelden.',
    });
    expect(s.companion.state().login.joinCode).toBeNull();
    await s.companion.login(ADDRESS, '', '');
    s.time.t += PENDING_MS;
    expect(s.companion.state().login.joinCode).toBeNull();
    expect(await s.companion.joinCode(FAKE_COMPANION.joinCode)).toMatchObject({
      ok: false,
      text: /Keine Anmeldung offen/,
    });
    s.server.mode('noSteam');
    expect(await s.companion.login(ADDRESS, '', '')).toMatchObject({
      ok: false,
      text: /bietet keine Anmeldung per Steam an/,
    });
    expect(s.companion.state().configured).toBe(false);
  });

  it('[AK D] Team-Meldung: nach der Anmeldung, bei Änderung, sonst alle 15 min; nur verbunden; Rümpfe nur SteamID und Name', async () => {
    const s = setup();
    // vor der Anmeldung meldet niemand
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await signedIn(s);
    expect(s.server.reports()).toHaveLength(1);
    const body = s.server.reports()[0]!;
    expect(body).toEqual({
      server: { relay: FAKE_COMPANION.relay, name: FAKE_SERVER },
      members: [
        { steamId: FAKE_STEAM_ID, name: 'Probe-Spieler' },
        { steamId: DRESH, name: 'Dresh <b>Fumble</b>' },
        { steamId: KALLE, name: 'Kalle' },
      ],
      leader: DRESH,
    });
    expect(JSON.stringify(body)).not.toMatch(/1234|2345|G7|token/i);
    const team = s.companion.state().account!.team!;
    expect(team.problem).toBeNull();
    expect(team.reportedAt).toBe(T0);
    expect(team.members.map((m) => [m.name, m.self, m.uses, m.bot, m.leader])).toEqual([
      ['Probe-Spieler', true, true, false, false],
      ['Dresh <b>Fumble</b>', false, true, true, true],
      ['Kalle', false, false, false, false],
    ]);
    expect(s.companion.state().account!.trackerAllowed).toBe(true);

    // gleicher Stand: keine neue Meldung vor 15 min
    s.time.t += 5 * MIN;
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await s.settle();
    expect(s.server.reports()).toHaveLength(1);
    s.time.t += REPORT_MS;
    await s.companion.tick();
    await s.settle();
    expect(s.server.reports()).toHaveLength(2);
    // Leader wechselt: sofort
    s.time.t += MIN;
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, [
      member(FAKE_STEAM_ID, 'Probe-Spieler', true),
      member(DRESH, 'Dresh <b>Fumble</b>'),
      member(KALLE, 'Kalle'),
    ]);
    await s.settle();
    expect(s.server.reports()).toHaveLength(3);
    expect(s.server.reports()[2]!.leader).toBe(FAKE_STEAM_ID);
    // Kalle tritt aus: sofort, ohne ihn
    s.time.t += MIN;
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM.slice(0, 2));
    await s.settle();
    expect(s.server.reports()[3]!.members.map((m) => m.steamId)).toEqual([FAKE_STEAM_ID, DRESH]);
    // ohne bestätigte Verbindung: keine Meldung, Hinweis
    s.link.connected = false;
    s.time.t += REPORT_MS;
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await s.settle();
    expect(s.server.reports()).toHaveLength(4);
    expect(s.companion.state().account!.team!.problem).toMatch(/Keine Verbindung zu Rust\+/);
    // keine SteamID im Log
    expect(s.logs.join('\n')).not.toMatch(/7656/);
  });

  it('[AK D] anderer Account angemeldet: keine Meldung, klare Erklärung; ohne Kopplung ebenso keine Meldung', async () => {
    const s = setup();
    s.server.mode('other');
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    const r = await s.companion.login(ADDRESS, '', FAKE_COMPANION.joinCode);
    expect(r.ok).toBe(true);
    expect(r.text).toMatch(
      /^Angemeldet als 7656…0077, Gerät „Desktop-App“\. Am Companion-Server ist ein anderer Steam-Account/,
    );
    await s.settle();
    s.time.t += REPORT_MS;
    await s.companion.tick();
    await s.settle();
    expect(s.server.reports()).toHaveLength(0);
    const account = s.companion.state().account!;
    expect(account).toMatchObject({ steamId: '7656…0077', name: null, wrongAccount: true });
    expect(account.team!.problem).toMatch(/anderer Steam-Account angemeldet/);
    expect(account.team!.members.find((m) => m.self)!.uses).toBe(false);
    // Rust+-Kopplung entfernt: keine Meldung
    s.self.current = undefined;
    expect(s.companion.state().account!.team!.problem).toMatch(/kein Rust\+-Account gekoppelt/);
  });

  // RCP-0053 ersetzt `no_team`: die Liste gilt je Rust-Server; aus dem Team entfernt verschwinden nur die Einträge
  // des (früheren) Teammitglieds, die eigenen bleiben
  it('[RCP-0053] aus dem Team entfernt: Einträge des Teammitglieds verschwinden, eigene bleiben; zurück im Team: wieder da', async () => {
    const s = setup();
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await signedIn(s);
    await s.companion.tick(true);
    await s.settle();
    const local = { token: false } as never;
    const ids = () =>
      s.companion
        .trackerState(local, false)
        .groups.flatMap((g) => g.members.map((m) => `${m.id}:${m.owner}:${m.origin}`));
    expect(s.companion.trackerState(local, false).remote).toMatchObject({ via: 'steam', waiting: null });
    expect(ids()).toEqual(['900101:Dresh <b>Fumble</b>:bot', '900199:Dresh <b>Fumble</b>:app', '900103:self:app']);
    s.server.mode('kicked');
    await s.companion.check();
    await s.settle();
    expect(ids()).toEqual(['900103:self:app']);
    expect(s.companion.trackedPlayers().map((p) => p.id)).toEqual(['900103']);
    expect(s.companion.state().account!.trackerAllowed).toBe(true);
    expect(s.companion.state().account!.team!.members.find((m) => m.bot)).toBeUndefined();
    s.server.mode('team');
    await s.companion.check();
    await s.settle();
    expect(ids()).toHaveLength(3);
  });

  it('[AK D] anderes Gerät widerrufen; Abmelden widerruft dieses Gerät und löscht das Token; Token von Hand bleibt wie bisher', async () => {
    const s = setup();
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await signedIn(s);
    const laptop = s.companion.state().account!.devices!.find((d) => !d.current)!;
    const mine = s.companion.state().account!.devices!.find((d) => d.current)!;
    expect(await s.companion.revokeDevice(mine.id)).toMatchObject({ ok: false, text: /dafür „Abmelden“/ });
    expect(await s.companion.revokeDevice(laptop.id)).toEqual({
      ok: true,
      text: 'Gerät „Laptop“ am Companion-Server widerrufen.',
    });
    await s.settle();
    expect(s.companion.state().account!.devices!.map((d) => d.name)).toEqual(['Probe-PC']);
    expect(await s.companion.logout()).toEqual({
      ok: true,
      text: 'Abgemeldet: dieses Gerät ist am Companion-Server widerrufen und das Token in der App gelöscht.',
    });
    expect(s.companion.state()).toMatchObject({ configured: false, account: null });
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .some((r) => r.key.startsWith('desktopServer')),
    ).toBe(false);
    expect(s.logs).toContain('companion: Abgemeldet');
    // Token von Hand (RCP-0051): keine Team-Meldung, kein Steam-Account
    expect(await s.companion.set(ADDRESS, FAKE_COMPANION.token)).toMatchObject({ ok: true });
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await s.companion.tick(true);
    await s.settle();
    expect(s.companion.state().account).toMatchObject({ via: 'token', steamId: null, team: null, devices: null });
    const before = s.server.reports().length;
    expect(before).toBe(1);
    // Abmelden mit Token von Hand = entfernen
    expect(await s.companion.logout()).toMatchObject({ ok: true, text: /Companion-Server entfernt/ });
  });

  it('[AK D] Abmelden bei nicht erreichbarem Server: nichts gelöscht, Hinweis auf „Erweitert“', async () => {
    const s = setup();
    await signedIn(s);
    s.server.mode('down');
    expect(await s.companion.logout()).toMatchObject({
      ok: false,
      text: /Nicht abgemeldet: das Token bleibt in der App/,
    });
    expect(s.companion.state().configured).toBe(true);
    s.server.mode('ok');
  });
});

describe('RCP-0052 D: Nacharbeit nach Review', () => {
  const OTHER = FAKE_COMPANION.other;
  const STRANGER = '76561190000000088';
  const OTHER_TEAM = [member(OTHER, 'Fremder Account', true), member(STRANGER, 'Mitspieler des Fremden')];

  it('[Nacharbeit 1] angemeldet A, gekoppelt B, dann A gekoppelt: nie eine Meldung mit B oder dessen Mitspielern', async () => {
    const s = setup({ self: OTHER });
    s.self.current = { steamId: OTHER, steamName: 'Fremder Account' };
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, OTHER_TEAM);
    await signedIn(s);
    s.time.t += REPORT_MS;
    await s.companion.tick(true);
    await s.settle();
    expect(s.server.reports()).toEqual([]);
    // die Kopplung wechselt zu A; die alte Verbindung ist noch bestätigt, ihr Stand gehört B
    s.self.current = { steamId: FAKE_STEAM_ID, steamName: 'Probe-Spieler' };
    s.time.t += REPORT_MS;
    await s.companion.tick(true);
    await s.settle();
    expect(s.server.reports()).toEqual([]);
    // eine Antwort der alten Verbindung kommt nach dem Wechsel an (Liste ohne A): verworfen
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, OTHER_TEAM);
    await s.settle();
    // neue Verbindung bestätigt; ein Stand mit der Kennung der alten gilt nicht
    s.link.conn = 2;
    s.companion.team(FAKE_COMPANION.relay, 1, PROBE_TEAM);
    await s.settle();
    expect(s.server.reports()).toEqual([]);
    expect(s.companion.state().account!.team!.problem).toMatch(/Warte auf den ersten Team-Stand/);
    // der erste Stand der neuen, bestätigten Verbindung mit A: gemeldet, nur A und dessen Team
    s.companion.team(FAKE_COMPANION.relay, 2, PROBE_TEAM);
    await s.settle();
    const sent = s.server.reports();
    expect(sent).toHaveLength(1);
    expect(sent[0]!.members.map((m) => m.steamId)).toEqual([FAKE_STEAM_ID, DRESH, KALLE]);
    for (const no of [OTHER, STRANGER, 'Fremder']) expect(JSON.stringify(sent)).not.toContain(no);
    // Kopplung entfernt: keine Meldung mehr
    s.self.current = undefined;
    s.time.t += REPORT_MS;
    await s.companion.tick(true);
    await s.settle();
    expect(s.server.reports()).toHaveLength(1);
  });

  // RCP-0053 ersetzt `no_team` durch `no_report`: der letzte Stand kommt nicht zurück, die App erklärt und meldet neu
  it('[RCP-0053] `no_report`: Erklärung statt Liste, letzter Stand verworfen (auch nach Neustart), neue Meldung holt die Liste', async () => {
    const s = setup();
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await signedIn(s);
    await s.companion.tick(true);
    await s.settle();
    const local = { token: false } as never;
    expect(s.companion.trackerState(local, false).groups.length).toBeGreaterThan(0);
    // die Meldung gilt am Server nicht mehr, und die App kann gerade nicht melden (keine Verbindung)
    s.link.connected = false;
    s.server.mode('expired');
    await s.companion.check();
    await s.settle();
    const saved = (db = s.db) =>
      JSON.parse(
        db
          .select()
          .from(rustState)
          .all()
          .find((r) => r.key === 'desktopServerCache')!.value,
      ) as { list: unknown };
    expect(saved().list).toBeNull();
    const st = s.companion.trackerState(local, false);
    expect(st.groups).toEqual([]);
    expect(st.online).toEqual([]);
    expect(st.remote).toMatchObject({ waitingCode: 'no_report', problem: null });
    expect(st.remote!.waiting).toContain('keine gültige Team-Meldung');
    expect(st.remote!.waiting).toContain('Keine Verbindung zu Rust+');
    expect(s.companion.alarmLines(FAKE_COMPANION.relay, s.time.t)).toEqual([]);
    expect(s.companion.trackedPlayers()).toEqual([]);
    expect(s.companion.state().account!.trackerAllowed).toBe(false);
    expect(await s.companion.track('900105', '')).toMatchObject({ ok: false, text: /keine gültige Team-Meldung/ });
    // Neustart der App (gleiche Datenbank): kein alter Stand
    const again = setup({ db: s.db, time: s.time, server: s.server });
    expect(again.companion.trackerState(local, false).groups).toEqual([]);
    again.companion.stop();
    // Meldung gilt wieder und die App ist verbunden: sie meldet von selbst (auch ohne Änderung) und holt die Liste
    const before = s.server.reports().length;
    s.server.mode('valid');
    s.link.connected = true;
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await s.settle();
    expect(s.server.reports().length).toBe(before + 1);
    expect(s.companion.trackerState(local, false).remote).toMatchObject({ waiting: null, waitingCode: null });
    expect(s.companion.trackerState(local, false).groups.length).toBeGreaterThan(0);
  });

  it('[Nacharbeit 3] Token abgelehnt: in 10 min nur wenige Anfragen an die Wege des Nutzers, „Jetzt abfragen“ versucht erneut', async () => {
    const s = setup();
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await signedIn(s);
    const before = s.accountCalls.length;
    s.server.mode('rejected');
    for (let i = 0; i < 120; i++) {
      s.time.t += 5_000;
      // das Team ändert sich ständig: auch das löst keine Meldung aus, solange das Token abgelehnt ist
      s.companion.team(FAKE_COMPANION.relay, s.link.conn, i % 2 ? PROBE_TEAM : PROBE_TEAM.slice(0, 2));
      await s.companion.tick();
      await s.settle();
    }
    const calls = s.accountCalls.length - before;
    // Pause 1, 2, 4 min nach jedem 401 (statt alle 5 s)
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(4);
    expect(s.companion.state()).toMatchObject({ rejected: true });
    const n = s.accountCalls.length;
    await s.companion.check();
    await s.settle();
    expect(s.accountCalls.length).toBeGreaterThan(n);
  });

  it('[Nacharbeit 6] `/team?relay=` nur mit gekoppeltem Account gleicher SteamID und bestätigter Verbindung', async () => {
    const s = setup();
    s.server.mode('other');
    s.companion.team(FAKE_COMPANION.relay, s.link.conn, PROBE_TEAM);
    await s.companion.login(ADDRESS, '', FAKE_COMPANION.joinCode);
    await s.settle();
    s.time.t += REPORT_MS;
    await s.companion.check();
    await s.settle();
    expect(s.accountCalls.some((c) => c.startsWith('team(') || c.startsWith('reportTeam('))).toBe(false);
    expect(s.accountCalls.some((c) => c.startsWith('me('))).toBe(true);
    const t = setup();
    t.companion.team(FAKE_COMPANION.relay, t.link.conn, PROBE_TEAM);
    t.link.connected = false;
    await signedIn(t);
    await t.companion.check();
    await t.settle();
    expect(t.accountCalls.some((c) => c.startsWith('team(') || c.startsWith('reportTeam('))).toBe(false);
  });

  it('[Nacharbeit 7] Retry-After bis 24 h in Worten; Frist des Vorgangs ab Start des Fensters', async () => {
    const f = (async () =>
      new Response('{"error":"rate_limited","text":"x"}', {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': String(23 * 3600 + 1200) },
      })) as unknown as typeof fetch;
    const e = await companionPublicApi('https://rc.example.org', f)
      .exchange({ state: 's', verifier: 'v', device: 'PC' })
      .catch((x: unknown) => x as CompanionError);
    expect(e).toMatchObject({ kind: 'limited', detail: { retryMs: (23 * 3600 + 1200) * 1000 } });
    expect(problemText(e)).toBe(
      'Der Companion-Server begrenzt gerade die Anfragen dieses Geräts (nächster Versuch in rund 23 h).',
    );
    expect([waitText(30_000), waitText(4 * 60_000 + 1), waitText(2 * 86_400_000)]).toEqual([
      'in weniger als einer Minute',
      'in rund 5 min',
      'in rund 48 h',
    ]);
    // 9 min im Fenster: danach gilt die Nachfrage nur noch 1 min (der Server rechnet ab dem Start)
    const s = setup({ inWindow: () => void (s.time.t += 9 * MIN) });
    expect(await s.companion.login(ADDRESS, '', '')).toMatchObject({ joinCode: { attemptsLeft: 3 } });
    expect(s.companion.state().login.joinCode).not.toBeNull();
    s.time.t += MIN;
    expect(s.companion.state().login.joinCode).toBeNull();
  });
});

describe('RCP-0052 D: Brücke', () => {
  it('[AK D] Anmelde-Kanäle nur im Hauptfenster, Eingaben geprüft, kein Token und kein Code in einer Antwort', async () => {
    const s = setup();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let viewer: string | undefined = 'main';
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      viewer: () => viewer,
      trusted: () => viewer !== undefined,
      companion: s.companion,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(await call(CHANNELS.companionLogin, ADDRESS, 5, '')).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    expect(await call(CHANNELS.companionLogin, ADDRESS, '', 'x'.repeat(201))).toEqual({
      ok: false,
      text: 'Ungültige Eingabe.',
    });
    expect(await call(CHANNELS.revokeCompanionDevice, '1')).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    expect(await call(CHANNELS.companionLogin, ADDRESS, 'PC', '')).toMatchObject({ joinCode: { attemptsLeft: 3 } });
    const answers = [await call(CHANNELS.companionJoin, FAKE_COMPANION.joinCode), await call(CHANNELS.companion)];
    expect(answers[0]).toMatchObject({ ok: true });
    await s.settle();
    const dump = JSON.stringify([...answers, await call(CHANNELS.companion)]);
    expect(dump).not.toContain('rc_probe-steam');
    expect(dump).not.toContain(FAKE_COMPANION.joinCode);
    viewer = 'minimap';
    for (const c of [
      CHANNELS.companionLogin,
      CHANNELS.companionJoin,
      CHANNELS.companionCancel,
      CHANNELS.companionLogout,
      CHANNELS.revokeCompanionDevice,
    ]) {
      expect(() => handlers.get(c)!({}, ADDRESS, '', '')).toThrow('Aufruf nicht erlaubt');
    }
    // den Stand darf die Minimap lesen wie bisher
    expect(await call(CHANNELS.companion)).toMatchObject({ configured: true });
    viewer = 'main';
    expect(await call(CHANNELS.companionLogout)).toMatchObject({ ok: true });
  });
});

// --- echte Umsetzung gegen den echten Server ---

describe('RCP-0052 D: App gegen den echten Companion-Server (127.0.0.1, Steam gestellt)', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it('[AK D] Anmeldung ohne Fenster (Schritte per fetch mit Cookie), Beitrittscode, me, Team zweier Nutzer, Widerruf → 401', async () => {
    let target = '';
    const proxy = await stripProxy('/rc', () => target);
    closers.push(proxy.close);
    const address = `${proxy.base}/rc`;
    const h = await harness({ publicUrl: address });
    closers.push(h.close);
    target = h.base;

    /** Was die App tatsächlich an den Server schickt */
    const sent: { url: string; method: string; body: string; auth: string | null }[] = [];
    const recording = (async (url: string, init: RequestInit = {}) => {
      sent.push({
        url,
        method: init.method ?? 'GET',
        body: typeof init.body === 'string' ? init.body : '',
        auth: new Headers(init.headers).get('authorization'),
      });
      return fetch(url, init);
    }) as unknown as typeof fetch;
    /** Das Anmelde-Fenster, nachgestellt: Start (Cookie), „Steam“, Rücksprung mit Cookie bis `/auth/done` */
    const navigations: string[] = [];
    let steamId = ALICE;
    const window: CompanionLoginPorts['window'] = async (addr, startUrl) => {
      navigations.push(startUrl);
      const start = await fetch(startUrl, { redirect: 'manual' });
      const steam = start.headers.get('location')!;
      navigations.push(steam);
      const cookie = start.headers.get('set-cookie')!.split(';')[0]!;
      const returnTo = new URL(steam).searchParams.get('openid.return_to')!;
      const back = await fetch(`${returnTo}&${steamAnswer(returnTo, steamId, h.time.t).toString()}`, {
        redirect: 'manual',
        headers: { cookie },
      });
      const done = back.headers.get('location')!;
      navigations.push(done);
      for (const url of navigations) expect(companionNavAllowed(url, addr), url).toBe(true);
      return companionDoneState(done, addr);
    };
    const db = openDb(':memory:');
    const self = { steamId: ALICE, steamName: 'Alice' };
    const companion = createCompanion({
      db,
      store: createStore(db),
      now: () => h.time.t,
      log: () => {},
      api: (a, t) => companionApi(a, t, recording),
      active: () => ({ relayId: RELAY, name: 'Mein Rust-Server' }),
      onEvent: () => {},
      onChange: () => {},
      login: {
        public: (a) => companionPublicApi(a, recording),
        account: (a, t) => companionApi(a, t, recording),
        window,
      },
      self: () => self,
      connected: () => true,
      connection: () => 1,
    });
    const settle = async () => {
      for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
    };

    // erste Anmeldung ohne Code: Nachfrage; falscher Code; richtiger Code
    const first = await companion.login(address, 'Laptop', '');
    expect(first).toMatchObject({ ok: false, joinCode: { attemptsLeft: 3 } });
    expect(navigations[1]).toMatch(/^https:\/\/steamcommunity\.com\/openid\/login\?/);
    expect(await companion.joinCode('falsch-falsch')).toMatchObject({ ok: false, joinCode: { attemptsLeft: 2 } });
    expect(await companion.joinCode(JOIN)).toEqual({
      ok: true,
      text: 'Angemeldet als Alice (7656…0001), Gerät „Laptop“.',
    });
    expect(h.users.bySteamId(ALICE)).toBeDefined();

    // Team: Alice (App) meldet Alice + Bob + Carl, Bob meldet sich selbst per Steam an und meldet Bob + Alice
    companion.team(RELAY, 1, [member(ALICE, 'Alice', true), member(BOB, 'Bob'), member(CARL, 'Carl')]);
    await settle();
    // Bob meldet sich selbst an (Schritte wie im Fenster, über den Proxy)
    const flow = await start(h);
    expect((await back(h, flow, BOB, { publicUrl: address })).status).toBe(302);
    const bob = (await redeem(h, flow, { joinCode: JOIN })).json!.token as string;
    const put = await h.call('PUT', '/api/v1/team', {
      auth: `Bearer ${bob}`,
      body: {
        server: { relay: RELAY, name: 'Mein Rust-Server' },
        members: [
          { steamId: BOB, name: 'Bob' },
          { steamId: ALICE, name: 'Alice' },
        ],
        leader: ALICE,
      },
    });
    expect(put.status).toBe(200);
    expect(put.json!.teammates.map((t: { steamId: string }) => t.steamId)).toEqual([ALICE]);
    expect(await companion.check()).toMatchObject({});
    await settle();
    const account = companion.state().account!;
    expect(account).toMatchObject({ via: 'steam', steamId: '7656…0001', name: 'Alice', wrongAccount: false });
    expect(account.devices!.map((d) => [d.name, d.current])).toEqual([['Laptop', true]]);
    expect(account.team!.members.map((m) => [m.name, m.uses])).toEqual([
      ['Alice', true],
      ['Bob', true],
      ['Carl', false],
    ]);
    expect(account.team!.reportedAt).toBe(h.time.t);
    expect(companion.state().device).toBe('Laptop');

    // was die App geschickt hat: Team-Meldung nur Server, SteamID und Name des eigenen Teams
    const reports = sent.filter((r) => r.method === 'PUT');
    expect(reports).toHaveLength(1);
    expect(JSON.parse(reports[0]!.body)).toEqual({
      server: { relay: RELAY, name: 'Mein Rust-Server' },
      members: [
        { steamId: ALICE, name: 'Alice' },
        { steamId: BOB, name: 'Bob' },
        { steamId: CARL, name: 'Carl' },
      ],
      leader: ALICE,
    });
    const token = JSON.parse(
      db
        .select()
        .from(rustState)
        .all()
        .find((r) => r.key === 'desktopServerToken')!.value,
    ).token as string;
    // ohne Token nur die Wege der Anmeldung; der Beitrittscode geht nur an `/api/v1/auth/token`
    for (const r of sent) {
      const path = new URL(r.url).pathname.replace(/^\/rc/, '');
      if (r.auth === null) expect(['/api/v1/auth', '/api/v1/auth/token']).toContain(path);
      else expect(r.auth).toBe(`Bearer ${token}`);
      if (r.body.includes(JOIN)) expect(path).toBe('/api/v1/auth/token');
      expect(r.body).not.toMatch(/"x"|"y"|grid|playerToken/);
    }
    expect(sent.filter((r) => r.body.includes('"verifier"'))).toHaveLength(3);

    // Abmelden: Gerät am Server widerrufen, das Token gilt nicht mehr (401)
    expect(await companion.logout()).toMatchObject({ ok: true, text: /^Abgemeldet: dieses Gerät/ });
    expect((await h.call('GET', '/api/v1/me', { auth: `Bearer ${token}` })).status).toBe(401);
    expect(companion.state().configured).toBe(false);

    // ein zweiter Login desselben Accounts braucht keinen Code mehr; ein anderer gekoppelter Account: kein Team
    steamId = ALICE;
    self.steamId = CARL;
    const again = await companion.login(address, 'PC', '');
    expect(again.ok).toBe(true);
    expect(again.text).toMatch(/anderer Steam-Account/);
    await settle();
    expect(companion.state().account!.wrongAccount).toBe(true);
    expect(sent.filter((r) => r.method === 'PUT')).toHaveLength(1);
    companion.stop();
  });
});
