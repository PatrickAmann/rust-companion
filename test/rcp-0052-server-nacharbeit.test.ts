// RCP-0052, Nacharbeit Serverseite nach Sicherheits-Review: Anmeldung nicht billig blockierbar (Vorgänge, Eimer je
// Vorgang), Beitrittscode je SteamID, Cookie `__Host-`, `/info` ohne Team-Beziehung, gesammelte Ablehnungen per
// Zeitgeber, eigener Pfad für `team.key`, kein Mischstand im Team-Stand, Kopfzeilen bei 414/500, Sperre bei frischem
// Bot-Stand, Token-Abruf während der Rückfrage bei Steam. Standardgrenzen, wo nicht anders gesagt.
import { mkdtempSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_LIMITS } from '../apps/bot/src/api.js';
import { loadConfig } from '../apps/bot/src/config.js';
import { NullChat } from '../apps/bot/src/null-chat.js';
import { createLogin, DEFAULT_LOGIN_LIMITS, parsePublicUrl, PAGE_DONE } from '../apps/bot/src/login.js';
import { loadTeamKeyFile } from '../apps/bot/src/teams.js';
import { createTokenStore } from '../apps/bot/src/tokens.js';
import { createUserStore } from '../apps/bot/src/users.js';
import { companionApi } from '../apps/desktop/src/main/companion-api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { createTeam } from '../packages/core/src/team.js';
import type { ServerLink } from '../packages/core/src/servers.js';
import {
  ALICE,
  back,
  BOB,
  CARL,
  challengeOf,
  DORA,
  harness,
  JOIN,
  local,
  newVerifier,
  PUBLIC,
  RELAY,
  redeem,
  signIn,
  start,
  type Harness,
} from './helpers/companion-login.js';

const MIN = 60_000;
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(open.splice(0).map((s) => s.close()));
});
async function setup(o: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  const h = await harness(o);
  open.push(h);
  return h;
}
const bearer = (token: string) => `Bearer ${token}`;
const AUTH = ['cache-control', 'referrer-policy', 'x-frame-options', 'content-security-policy'];

describe('Nacharbeit 1: Anmeldung ohne Token nicht billig blockierbar', () => {
  it('(a) der Eimer der Adresse kann in 10 min nicht 2000 Vorgänge füllen; bestätigte werden nie verdrängt', () => {
    const perFlowWindow =
      DEFAULT_LIMITS.perAddress.burst + (DEFAULT_LIMITS.perAddress.perSec * DEFAULT_LOGIN_LIMITS.flowMs) / 1000;
    expect(DEFAULT_LOGIN_LIMITS.flowsMax).toBe(2000);
    expect(perFlowWindow).toBeLessThan(DEFAULT_LOGIN_LIMITS.flowsMax);
  });

  it('(b) ist der Eimer der Adresse leer, kommt ein begonnener Vorgang trotzdem zu Ende; unbekanntes state nicht', async () => {
    const h = await setup();
    const s = await start(h);
    // ein Angreifer ohne Token leert den gemeinsamen Eimer (hinter dem Proxy dieselbe Adresse für alle)
    let status = 0;
    for (let i = 0; i < 200 && status !== 429; i++)
      status = (await h.call('GET', '/auth/steam/start?challenge=x')).status;
    expect(status).toBe(429);
    expect((await h.call('GET', `/auth/steam/start?challenge=${challengeOf(newVerifier())}`)).status).toBe(429);
    const r = await back(h, s, ALICE);
    expect(r.status).toBe(302);
    expect((await h.call('GET', local(r.headers.get('location')!))).text).toContain(PAGE_DONE);
    expect((await redeem(h, s, { joinCode: JOIN })).status).toBe(200);
    // unbekanntes state läuft weiter über den (leeren) Eimer der Adresse
    expect((await h.call('GET', '/auth/done?state=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA')).status).toBe(429);
    expect((await h.call('POST', '/api/v1/auth/token', { body: { state: 'unbekannt' } })).status).toBe(429);
  });

  it('(b) eigene Grenze je Vorgang: 30 Anfragen, danach 429 nur für diesen Vorgang', async () => {
    const h = await setup();
    const s = await start(h);
    const other = await start(h);
    for (let i = 0; i < 30; i++) expect((await h.call('GET', `/auth/done?state=${s.state}`)).status).toBe(200);
    const limited = await h.call('GET', `/auth/done?state=${s.state}`);
    expect([limited.status, limited.headers.get('retry-after')]).toEqual([429, '60']);
    for (const k of AUTH) expect(limited.headers.get(k), k).not.toBeNull();
    expect((await back(h, other, BOB)).status).toBe(302);
  });
});

describe('Nacharbeit 2: Erstzulassung nicht mit einem Account sperrbar', () => {
  it('ein Angreifer-Account erschöpft sein Kontingent (5 je 24 h); ein anderer neuer Nutzer wird weiter zugelassen', async () => {
    const h = await setup();
    expect(DEFAULT_LOGIN_LIMITS.joinFailsPerAccount).toBe(5);
    expect(DEFAULT_LOGIN_LIMITS.joinFailsPerHour).toBe(100);
    const wrong = async (n: number) => {
      const s = await start(h);
      await back(h, s, BOB);
      const out: number[] = [];
      for (let i = 0; i < n; i++) out.push((await redeem(h, s, { joinCode: 'falsch-falsch' })).status);
      return { s, out };
    };
    expect((await wrong(3)).out).toEqual([403, 403, 403]);
    const second = await wrong(2);
    expect(second.out).toEqual([403, 403]);
    // fünf falsche: für Bob 24 h keine Codeprüfung, auch nicht mit dem richtigen Code
    const locked = await redeem(h, second.s, { joinCode: JOIN });
    expect(locked.status).toBe(429);
    expect(Number(locked.headers.get('retry-after'))).toBe(24 * 3600);
    const s3 = await start(h);
    await back(h, s3, BOB);
    expect((await redeem(h, s3, { joinCode: JOIN })).status).toBe(429);
    // Carl ist nicht betroffen
    expect(await signIn(h, CARL)).toMatch(/^rc_/);
    // nach 24 h geht es für Bob wieder
    h.time.t += 24 * 60 * MIN;
    const s4 = await start(h);
    await back(h, s4, BOB);
    expect((await redeem(h, s4, { joinCode: JOIN })).status).toBe(200);
    expect(h.logs.join('\n')).not.toContain(BOB);
  });

  it('Speicher der Zähler begrenzt: die älteste SteamID fällt weg', async () => {
    const h = await setup({ loginLimits: { joinFailsPerAccount: 1, joinAccountsMax: 2 } });
    for (const id of [BOB, CARL, DORA]) {
      const s = await start(h);
      await back(h, s, id);
      expect((await redeem(h, s, { joinCode: 'falsch-falsch' })).status).toBe(403);
    }
    // Bobs Sperre ist mit dem Zähler verdrängt worden, Carls gilt noch
    const b = await start(h);
    await back(h, b, BOB);
    expect((await redeem(h, b, { joinCode: JOIN })).status).toBe(200);
    const c = await start(h);
    await back(h, c, CARL);
    expect((await redeem(h, c, { joinCode: JOIN })).status).toBe(429);
  });
});

describe('Nacharbeit 3: Cookie gegen Nachbar-Subdomains', () => {
  it('bei https `__Host-rc_login` mit Path=/, Secure, ohne Domain; mehrere Cookies dieses Namens: abgelehnt', async () => {
    const h = await setup();
    const s = await start(h);
    const header = s.start.headers.get('set-cookie')!;
    expect(header).toMatch(/^__Host-rc_login=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/);
    expect(header).not.toMatch(/Domain/i);
    // ein zweites Cookie desselben Namens (etwa von einer Nachbar-Subdomain untergeschoben): abgelehnt
    const two = await back(h, s, ALICE, { cookie: `__Host-rc_login=fremd; ${s.cookie}` });
    expect(two.status).toBe(302);
    expect((await redeem(h, s, { joinCode: JOIN })).json).toMatchObject({ error: 'login_failed' });
    // der alte Name gilt bei https nicht
    const s2 = await start(h);
    await back(h, s2, ALICE, { cookie: s2.cookie.replace('__Host-rc_login', 'rc_login') });
    expect((await redeem(h, s2, { joinCode: JOIN })).json).toMatchObject({ error: 'login_failed' });
    expect(h.steam.calls).toHaveLength(0);
  });

  it('bei http (127.0.0.1) wie bisher `rc_login` mit Pfad unter /auth/', async () => {
    const h = await setup({ publicUrl: 'http://127.0.0.1:9/rc' });
    const verifier = newVerifier();
    const r = await h.call('GET', `/auth/steam/start?challenge=${challengeOf(verifier)}`);
    expect(r.headers.get('set-cookie')).toMatch(
      /^rc_login=[A-Za-z0-9_-]{43}; Path=\/rc\/auth\/; Max-Age=600; HttpOnly; SameSite=Lax$/,
    );
  });
});

describe('Nacharbeit 4: /info ohne Team-Beziehung', () => {
  it('Nutzer ohne Beziehung sehen weder aktiven Server noch BM-Zuordnung; mit Beziehung und CLI wie bisher', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    const hidden = await h.call('GET', '/api/v1/info', { auth: bearer(alice) });
    expect(hidden.json).toMatchObject({
      server: null,
      battlemetrics: { enabled: true, server: null },
      missing: [],
      login: { steam: true },
    });
    expect(hidden.text).not.toContain('Mein Rust-Server');
    expect(hidden.text).not.toContain('Probe-Server BM');
    // die App aus RCP-0051 liest diese Form
    expect(await companionApi(h.base, alice).info()).toMatchObject({ server: null, missing: [] });
    const cli = await h.call('GET', '/api/v1/info', { auth: bearer(h.cli) });
    expect(cli.json).toMatchObject({
      server: { name: 'Mein Rust-Server' },
      battlemetrics: { server: { id: '32425690' } },
    });
    h.bot.stand = {
      relayId: RELAY,
      serverName: 'Mein Rust-Server',
      steamId: DORA,
      at: h.time.t,
      leader: DORA,
      members: [
        { steamId: DORA, name: 'Dora' },
        { steamId: ALICE, name: 'Alice' },
      ],
    };
    await h.call('PUT', '/api/v1/team', {
      auth: bearer(alice),
      body: {
        server: { relay: RELAY, name: 'x' },
        members: [
          { steamId: ALICE, name: 'Alice' },
          { steamId: DORA, name: 'Dora' },
        ],
      },
    });
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(alice) })).json).toMatchObject({
      server: { name: 'Mein Rust-Server' },
      missing: [],
    });
  });
});

describe('Nacharbeit 5: gesammelte Ablehnungen gehen nicht verloren', () => {
  it('Ablehnungen innerhalb der Minute schreibt ein Zeitgeber nach; close() schreibt den Rest', () => {
    vi.useFakeTimers();
    const logs: string[] = [];
    const db = openDb(':memory:');
    const login = createLogin({
      publicUrl: parsePublicUrl(PUBLIC)!,
      joinCode: JOIN,
      users: createUserStore(db),
      tokens: createTokenStore(db),
      steam: { check: async () => 'valid' },
      log: (a, t) => logs.push(`${a}: ${t}`),
      now: () => Date.now(),
    });
    login.start(new URLSearchParams('challenge=x'));
    login.start(new URLSearchParams('challenge=y'));
    login.start(new URLSearchParams('challenge=z'));
    expect(logs).toEqual(['api: 1 Anmeldung(en) abgelehnt (challenge)']);
    vi.advanceTimersByTime(60_000);
    expect(logs).toEqual(['api: 1 Anmeldung(en) abgelehnt (challenge)', 'api: 2 Anmeldung(en) abgelehnt (challenge)']);
    login.start(new URLSearchParams('challenge=w'));
    login.close();
    expect(logs.at(-1)).toBe('api: 1 Anmeldung(en) abgelehnt (challenge)');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('auch die gezählten 401 ohne Token: beim Schließen nachgeschrieben', async () => {
    const h = await harness();
    for (let i = 0; i < 3; i++) await h.call('GET', '/api/v1/info');
    await h.close();
    expect(h.logs.filter((l) => l.includes('ohne gültiges Geräte-Token'))).toEqual([
      'api: 1 Anfrage(n) ohne gültiges Geräte-Token abgelehnt',
      'api: 2 Anfrage(n) ohne gültiges Geräte-Token abgelehnt',
    ]);
  });
});

describe('Nacharbeit 6: Pfad für team.key', () => {
  it('RC_API_TEAM_KEY_FILE: absoluter Pfad, nur mit RC_API_LISTEN; Datei 0600', () => {
    const base = {
      RC_DATA_DIR: '/tmp/rc-data',
      RC_API_LISTEN: '127.0.0.1:8787',
      RC_API_PUBLIC_URL: 'https://c.example.org',
      RC_API_JOIN_CODE: '12345678',
    };
    expect(loadConfig({ ...base, RC_API_TEAM_KEY_FILE: '/etc/rc/team.key' }).login).toMatchObject({
      teamKeyFile: '/etc/rc/team.key',
    });
    expect(loadConfig(base).login).not.toHaveProperty('teamKeyFile');
    for (const bad of ['team.key', '/etc/rc/']) {
      expect(() => loadConfig({ ...base, RC_API_TEAM_KEY_FILE: bad }), bad).toThrow(/RC_API_TEAM_KEY_FILE/);
    }
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0052-keyfile-')), 'eigener.key');
    const key = loadTeamKeyFile(file);
    expect(key).toHaveLength(32);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(loadTeamKeyFile(file).equals(key)).toBe(true);
  });
});

describe('Nacharbeit 7: kein Mischstand beim Wechsel des Haupt-Accounts', () => {
  function link(): { servers: ServerLink; player: { id: string | undefined }; onRequest: { fn: () => void } } {
    const player: { id: string | undefined } = { id: ALICE };
    const onRequest = { fn: () => {} };
    const servers = {
      active: () => ({ relayId: RELAY, name: 'Mein Rust-Server' }),
      connected: () => true,
      playerId: () => player.id,
      statusLines: () => [],
      request: async (b: Record<string, unknown>) => {
        onRequest.fn();
        if ('getTeamInfo' in b) {
          return { teamInfo: { leaderSteamId: ALICE, members: [{ steamId: ALICE, name: 'Alice', isOnline: true }] } };
        }
        throw new Error('nicht unterstützt');
      },
    } as unknown as ServerLink;
    return { servers, player, onRequest };
  }
  const team = (servers: ServerLink) =>
    createTeam({
      db: openDb(':memory:'),
      chat: new NullChat(),
      servers,
      channelFor: () => undefined,
      formatDuration: () => '',
      now: () => 1,
      timeZone: 'Europe/Berlin',
      log: () => {},
    });

  it('wechselt die Verbindung während getTeamInfo den Account, bleibt der Stand ohne SteamID', async () => {
    const l = link();
    const t = team(l.servers);
    await t.tick();
    expect(t.current()?.steamId).toBe(ALICE);
    l.onRequest.fn = () => {
      l.player.id = BOB;
    };
    await t.tick();
    expect(t.current()).toMatchObject({ steamId: undefined, members: [{ steamId: ALICE }] });
    l.onRequest.fn = () => {};
    await t.tick();
    expect(t.current()?.steamId).toBe(BOB);
  });
});

describe('Nacharbeit 8: Sicherheits-Kopfzeilen auch bei 414 und 500', () => {
  it('414 und 500 auf öffentlichen Wegen tragen no-store usw.; andere Wege wie bisher', async () => {
    const h = await setup();
    const long = await h.call('GET', `/auth/done?state=${'a'.repeat(2100)}`);
    expect(long.status).toBe(414);
    for (const k of AUTH) expect(long.headers.get(k), k).not.toBeNull();
    const s = await start(h);
    h.steam.check = () => Promise.reject(new Error('kaputt'));
    const broken = await back(h, s, ALICE);
    expect(broken.status).toBe(500);
    for (const k of AUTH) expect(broken.headers.get(k), k).not.toBeNull();
    const other = await h.call('GET', `/api/v1/info?x=${'a'.repeat(2100)}`);
    expect([other.status, other.headers.get('referrer-policy')]).toEqual([414, null]);
  });
});

describe('Zusätzliche Tests aus dem Review', () => {
  it('nach `user block` keine Trackerliste, auch bei frischem Bot-Stand', async () => {
    const h = await setup();
    const alice = await signIn(h, ALICE);
    h.bot.stand = {
      relayId: RELAY,
      serverName: 'Mein Rust-Server',
      steamId: DORA,
      at: h.time.t,
      leader: DORA,
      members: [
        { steamId: DORA, name: 'Dora' },
        { steamId: ALICE, name: 'Alice' },
      ],
    };
    await h.call('PUT', '/api/v1/team', {
      auth: bearer(alice),
      body: {
        server: { relay: RELAY, name: 'x' },
        members: [
          { steamId: ALICE, name: 'Alice' },
          { steamId: DORA, name: 'Dora' },
        ],
      },
    });
    // RCP-0056: Steam-Geräte nur mit `relay`
    expect((await h.call('GET', `/api/v1/tracker?relay=${RELAY}`, { auth: bearer(alice) })).status).toBe(200);
    h.users.block(ALICE);
    expect((await h.call('GET', `/api/v1/tracker?relay=${RELAY}`, { auth: bearer(alice) })).status).toBe(401);
    expect(h.teams.withBot(1)).toBe(false);
  });

  it('Token-Abruf mit gültigem Prüfwert, während der Rücksprung noch bei Steam nachfragt: abgelehnt, Vorgang bleibt', async () => {
    const h = await setup();
    let release: (v: 'valid') => void = () => {};
    h.steam.check = () => new Promise((resolve) => (release = resolve));
    const s = await start(h);
    const pending = back(h, s, ALICE);
    await vi.waitFor(() => expect(h.steam.calls.length + (release.length === 1 ? 1 : 0)).toBeGreaterThan(0));
    const early = await redeem(h, s, { joinCode: JOIN });
    expect(early.json).toMatchObject({ error: 'login_failed' });
    release('valid');
    expect((await pending).status).toBe(302);
    expect((await redeem(h, s, { joinCode: JOIN })).status).toBe(200);
  });
});
