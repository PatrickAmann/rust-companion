// RCP-0052 A und B: Anmeldung per Steam am Companion-Server (OpenID 2.0 mit gestelltem Steam), Beitrittscode,
// Sperren, eigene Geräte, Konfiguration, Betrieb hinter einem Reverse-Proxy unter einem Unterpfad, „ohne die neuen
// Variablen wie RCP-0051“. Eigene Uhr, echte SQLite, API nur auf 127.0.0.1 an Port 0, keine Anfrage nach außen.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { companionApi } from '../apps/desktop/src/main/companion-api.js';
import { ConfigError, loadConfig } from '../apps/bot/src/config.js';
import { parsePublicUrl, PAGE_DONE, PAGE_FAILED } from '../apps/bot/src/login.js';
import { isValidResponse, STEAM_OPENID_ENDPOINT, steamOpenId } from '../apps/bot/src/steam-openid.js';
import { runUserCli } from '../apps/bot/src/users.js';
import { apiTokens, apiUsers } from '../packages/core/src/db/schema.js';
import {
  ALICE,
  back,
  BOB,
  challengeOf,
  harness,
  JOIN,
  local,
  newVerifier,
  PUBLIC,
  redeem,
  signIn,
  start,
  steamAnswer,
  stripProxy,
  type Harness,
} from './helpers/companion-login.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel: string) => readFileSync(path.join(root, rel), 'utf8');
const MIN = 60_000;
const open: { close(): Promise<void> }[] = [];
afterEach(async () => {
  await Promise.all(open.splice(0).map((s) => s.close()));
});
async function setup(o: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  const h = await harness(o);
  open.push(h);
  return h;
}
const bearer = (token: string) => `Bearer ${token}`;
const AUTH_HEADERS = {
  'cache-control': 'no-store',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
};
const securityHeaders = (headers: Headers) =>
  Object.fromEntries(Object.keys(AUTH_HEADERS).map((k) => [k, headers.get(k)]));

describe('RCP-0052 A: Anmeldung per Steam', () => {
  it('[AK A] ganzer Ablauf: Start, Steam, Rücksprung, done, Token mit Beitrittscode; zweiter Login ohne Code', async () => {
    const h = await setup();
    const verifier = newVerifier();
    const startReply = await h.call('GET', `/auth/steam/start?challenge=${challengeOf(verifier)}`);
    expect(startReply.status).toBe(302);
    expect(securityHeaders(startReply.headers)).toEqual(AUTH_HEADERS);
    const to = new URL(startReply.headers.get('location')!);
    expect(`${to.origin}${to.pathname}`).toBe(STEAM_OPENID_ENDPOINT);
    const params = Object.fromEntries(to.searchParams);
    const state = new URL(params['openid.return_to']!).searchParams.get('state')!;
    expect(state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(params).toEqual({
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'checkid_setup',
      'openid.return_to': `${PUBLIC}/auth/steam/return?state=${state}`,
      'openid.realm': PUBLIC,
      'openid.identity': 'http://specs.openid.net/auth/2.0/identifier_select',
      'openid.claimed_id': 'http://specs.openid.net/auth/2.0/identifier_select',
    });
    // Prüfwert und Cookie stehen nicht in der Adresse
    expect(startReply.headers.get('location')).not.toContain(verifier);
    const cookie = startReply.headers.get('set-cookie')!;
    expect(cookie).toMatch(
      // Nacharbeit nach Review: bei https `__Host-` mit Path=/ (keine Domain), gegen Cookies einer Nachbar-Subdomain
      /^__Host-rc_login=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/,
    );
    expect(startReply.headers.get('location')).not.toContain(cookie.split(';')[0]!.slice('__Host-rc_login='.length));

    const s = {
      state,
      verifier,
      cookie: cookie.split(';')[0]!,
      returnTo: params['openid.return_to']!,
      start: startReply,
    };
    const ret = await back(h, s, ALICE);
    expect(ret.status).toBe(302);
    expect(ret.headers.get('location')).toBe(`${PUBLIC}/auth/done?state=${state}`);
    expect(securityHeaders(ret.headers)).toEqual(AUTH_HEADERS);
    expect(ret.headers.get('set-cookie')).toMatch(/^__Host-rc_login=; Path=\/; Max-Age=0;/);
    // Rückfrage bei Steam mit allen openid-Feldern der Antwort
    expect(h.steam.calls).toHaveLength(1);
    expect(Object.fromEntries(h.steam.calls[0]!)).toMatchObject({
      'openid.claimed_id': `https://steamcommunity.com/openid/id/${ALICE}`,
      'openid.mode': 'id_res',
      'openid.sig': 'c2lnbmF0dXI=',
    });
    const done = await h.call('GET', local(ret.headers.get('location')!));
    expect(done.status).toBe(200);
    expect(done.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(done.text).toContain(PAGE_DONE);
    expect(securityHeaders(done.headers)).toEqual(AUTH_HEADERS);

    const first = await redeem(h, s, { joinCode: JOIN, device: 'Laptop von Alice' });
    expect(first.status).toBe(200);
    expect(securityHeaders(first.headers)).toEqual(AUTH_HEADERS);
    expect(first.json).toEqual({
      token: expect.stringMatching(/^rc_[A-Za-z0-9_-]{43}$/),
      steamId: ALICE,
      device: 'Laptop von Alice',
    });
    const token = first.json!.token as string;
    // der Vorgang ist eingelöst
    expect((await redeem(h, s, { joinCode: JOIN })).json).toMatchObject({ error: 'login_failed' });
    // Token gilt
    const info = await h.call('GET', '/api/v1/info', { auth: bearer(token) });
    expect(info.status).toBe(200);
    expect(info.json).toMatchObject({ device: 'Laptop von Alice', login: { steam: true } });
    expect(h.db.select().from(apiUsers).all()).toMatchObject([
      { steamId: ALICE, admittedAt: h.time.t, blockedAt: null },
    ]);
    const rows = h.db.select().from(apiTokens).all();
    expect(rows.find((r) => r.name === 'Laptop von Alice')).toMatchObject({ userId: 1 });
    expect(JSON.stringify(rows)).not.toContain(token);

    // zweiter Login desselben Steam-Accounts: ohne Code
    const s2 = await start(h);
    expect((await back(h, s2, ALICE)).status).toBe(302);
    const second = await redeem(h, s2, { device: 'PC' });
    expect(second.status).toBe(200);
    expect(second.json!.token).not.toBe(token);

    // Log: nur Nummern, keine SteamID, kein Code, kein Token
    const log = h.logs.join('\n');
    expect(h.logs).toContain('api: Nutzer #1 mit Beitrittscode zugelassen');
    expect(h.logs).toContain('api: Nutzer #1 angemeldet (Gerät #2)');
    for (const secret of [ALICE, JOIN, token, verifier, state, 'Laptop von Alice']) expect(log).not.toContain(secret);
  });

  it('[AK A] /api/v1/auth sagt ohne Token, dass es die Anmeldung gibt', async () => {
    const h = await setup();
    const r = await h.call('GET', '/api/v1/auth');
    expect(r.status).toBe(200);
    expect(r.json).toEqual({ name: 'rust-companion', api: 1, login: { steam: true } });
    expect(securityHeaders(r.headers)).toEqual(AUTH_HEADERS);
    expect(r.headers.get('access-control-allow-origin')).toBeNull();
    expect((await h.call('POST', '/api/v1/auth', { body: {} })).status).toBe(405);
    expect((await h.call('POST', '/auth/steam/start')).status).toBe(405);
    expect((await h.call('GET', '/api/v1/auth/token')).status).toBe(405);
  });

  it('[AK A] jede abgelehnte Antwort von Steam: kein Token, fester Text, Steam nur nach allen eigenen Prüfungen gefragt', async () => {
    const h = await setup();
    const other = await start(h);
    const variants: [string, (s: Awaited<ReturnType<typeof start>>) => Parameters<typeof back>[3], boolean][] = [
      ['falscher Endpunkt', () => ({ patch: { 'openid.op_endpoint': 'https://evil.example/openid/login' } }), false],
      [
        'fremde claimed_id',
        () => ({
          patch: {
            'openid.claimed_id': `https://evil.example/openid/id/${ALICE}`,
            'openid.identity': `https://evil.example/openid/id/${ALICE}`,
          },
        }),
        false,
      ],
      [
        'claimed_id ohne SteamID64',
        () => ({
          patch: {
            'openid.claimed_id': 'https://steamcommunity.com/openid/id/123',
            'openid.identity': 'https://steamcommunity.com/openid/id/123',
          },
        }),
        false,
      ],
      [
        'identity ≠ claimed_id',
        () => ({ patch: { 'openid.identity': `https://steamcommunity.com/openid/id/${BOB}` } }),
        false,
      ],
      ['return_to eines anderen Vorgangs', () => ({ patch: { 'openid.return_to': other.returnTo } }), false],
      [
        'return_to auf anderem Host',
        (s) => ({ patch: { 'openid.return_to': s.returnTo.replace('companion.example.org', 'evil.example') } }),
        false,
      ],
      ['mode cancel', () => ({ patch: { 'openid.mode': 'cancel' } }), false],
      ['falscher Namensraum', () => ({ patch: { 'openid.ns': 'http://openid.net/signon/1.1' } }), false],
      [
        'claimed_id nicht signiert',
        () => ({ patch: { 'openid.signed': 'signed,op_endpoint,identity,return_to,response_nonce,assoc_handle' } }),
        false,
      ],
      ['ohne Signatur', () => ({ patch: { 'openid.sig': null } }), false],
      [
        'alter Nonce',
        () => ({
          patch: {
            'openid.response_nonce': `${new Date(h.time.t - 6 * MIN).toISOString().replace(/\.\d+Z$/, 'Z')}abc`,
          },
        }),
        false,
      ],
      [
        'Nonce aus der Zukunft',
        () => ({
          patch: {
            'openid.response_nonce': `${new Date(h.time.t + 5 * MIN).toISOString().replace(/\.\d+Z$/, 'Z')}abc`,
          },
        }),
        false,
      ],
      ['Nonce kaputt', () => ({ patch: { 'openid.response_nonce': 'gestern' } }), false],
      ['ohne Cookie', () => ({ cookie: null }), false],
      ['fremdes Cookie', () => ({ cookie: other.cookie }), false],
      [
        'Feld doppelt',
        (s) => {
          const a = steamAnswer(s.returnTo, ALICE, h.time.t);
          a.append('openid.claimed_id', `https://steamcommunity.com/openid/id/${BOB}`);
          return { answer: a };
        },
        false,
      ],
    ];
    const pages = new Set<string>();
    for (const [name, make, asksSteam] of variants) {
      const s = await start(h);
      const before = h.steam.calls.length;
      const r = await back(h, s, ALICE, make(s));
      expect(r.status, name).toBe(302);
      expect(r.headers.get('location'), name).toBe(`${PUBLIC}/auth/done?state=${s.state}`);
      expect(h.steam.calls.length - before, name).toBe(asksSteam ? 1 : 0);
      const done = await h.call('GET', local(r.headers.get('location')!));
      expect(done.text, name).toContain(PAGE_FAILED);
      pages.add(done.text);
      const t = await redeem(h, s, { joinCode: JOIN });
      expect([t.status, t.json], name).toEqual([403, { error: 'login_failed', text: expect.any(String) }]);
      // ein gescheiterter Vorgang bleibt gescheitert, auch mit einer danach korrekten Antwort
      expect((await back(h, s, ALICE)).status, name).toBe(302);
      expect((await redeem(h, s, { joinCode: JOIN })).status, name).toBe(403);
    }
    expect(pages.size).toBe(1);
    expect(h.db.select().from(apiUsers).all()).toEqual([]);

    // Steam sagt nein oder ist nicht erreichbar
    for (const verdict of ['invalid', 'unreachable'] as const) {
      h.steam.verdict = verdict;
      const s = await start(h);
      const before = h.steam.calls.length;
      const r = await back(h, s, ALICE);
      expect(h.steam.calls.length - before).toBe(1);
      expect((await h.call('GET', local(r.headers.get('location')!))).text).toContain(PAGE_FAILED);
      expect((await redeem(h, s, { joinCode: JOIN })).json).toMatchObject({ error: 'login_failed' });
    }
    expect(h.logs.join('\n')).not.toContain(ALICE);
  });

  it('[AK A] Nonce nie zweimal; state doppelt, unbekannt, abgelaufen; Prüfwert falsch; zu viele offene Vorgänge', async () => {
    const h = await setup({ loginLimits: { flowsMax: 3 } });
    // derselbe Nonce in einem zweiten Vorgang
    const s1 = await start(h);
    const answer = steamAnswer(s1.returnTo, ALICE, h.time.t);
    expect((await back(h, s1, ALICE, { answer })).status).toBe(302);
    const s2 = await start(h);
    const replay = steamAnswer(s2.returnTo, ALICE, h.time.t, {
      'openid.response_nonce': answer.get('openid.response_nonce'),
    });
    await back(h, s2, ALICE, { answer: replay });
    expect(h.steam.calls).toHaveLength(1);
    expect((await redeem(h, s2, { joinCode: JOIN })).status).toBe(403);
    // state doppelt: der zweite Rücksprung ändert nichts und fragt Steam nicht
    expect((await back(h, s1, ALICE)).status).toBe(302);
    expect(h.steam.calls).toHaveLength(1);
    expect((await redeem(h, s1, { joinCode: JOIN })).status).toBe(200);
    expect((await redeem(h, s1, { joinCode: JOIN })).status).toBe(403);
    // unbekannter state: feste Seite ohne Weiterleitung
    const unknown = await h.call('GET', '/auth/steam/return?state=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    expect([unknown.status, unknown.text.includes(PAGE_FAILED)]).toEqual([400, true]);
    expect(securityHeaders(unknown.headers)).toEqual(AUTH_HEADERS);
    expect((await h.call('GET', '/auth/done?state=xyz')).text).toContain(PAGE_FAILED);
    // abgelaufen (10 min)
    const s3 = await start(h);
    h.time.t += 10 * MIN;
    expect((await back(h, s3, ALICE)).status).toBe(400);
    const s4 = await start(h);
    expect((await back(h, s4, ALICE)).status).toBe(302);
    h.time.t += 10 * MIN;
    expect((await redeem(h, s4, { joinCode: JOIN })).json).toMatchObject({ error: 'login_failed' });
    // falscher Prüfwert verbraucht den Vorgang
    const s5 = await start(h);
    await back(h, s5, ALICE);
    expect((await redeem(h, s5, { verifier: newVerifier() })).json).toMatchObject({ error: 'login_failed' });
    expect((await redeem(h, s5)).json).toMatchObject({ error: 'login_failed' });
    // falsche Formen
    expect((await h.call('GET', '/auth/steam/start')).status).toBe(400);
    expect((await h.call('GET', '/auth/steam/start?challenge=kurz')).status).toBe(400);
    expect((await h.call('POST', '/api/v1/auth/token', { body: { state: 'x' } })).status).toBe(400);
    expect((await h.call('POST', '/api/v1/auth/token', { raw: 'kein json' })).status).toBe(400);
    // höchstens 3 offene Vorgänge (Test-Grenze; Standard 2000): unbestätigte werden verdrängt, bestätigte nie
    h.time.t += 10 * MIN;
    const kept: Awaited<ReturnType<typeof start>>[] = [];
    for (let i = 0; i < 3; i++) {
      const s = await start(h);
      expect((await back(h, s, ALICE)).status).toBe(302);
      kept.push(s);
    }
    const full = await h.call('GET', `/auth/steam/start?challenge=${challengeOf(newVerifier())}`);
    expect([full.status, full.headers.get('retry-after')]).toEqual([503, '60']);
    expect((await redeem(h, kept[0]!, { joinCode: JOIN })).status).toBe(200);
    expect((await h.call('GET', `/auth/steam/start?challenge=${challengeOf(newVerifier())}`)).status).toBe(302);
  });

  it('[AK A] Beitrittscode: fehlt, falsch, höchstens 3 Versuche je Vorgang, Grenze je Stunde, nie im Log', async () => {
    const h = await setup({ loginLimits: { joinFailsPerHour: 5 } });
    const s = await start(h);
    await back(h, s, ALICE);
    const missing = await redeem(h, s);
    expect([missing.status, missing.json]).toEqual([
      403,
      { error: 'join_code', text: 'Beitrittscode nötig (nur bei der ersten Anmeldung)', attemptsLeft: 3 },
    ]);
    expect((await redeem(h, s, { joinCode: 'falsch-1' })).json).toMatchObject({ error: 'join_code', attemptsLeft: 2 });
    expect((await redeem(h, s, { joinCode: `${JOIN}x` })).json).toMatchObject({ error: 'join_code', attemptsLeft: 1 });
    // ein Tippfehler braucht keinen neuen Steam-Login
    expect((await redeem(h, s, { joinCode: JOIN })).status).toBe(200);

    const s2 = await start(h);
    await back(h, s2, BOB);
    for (const left of [2, 1, 0]) {
      expect((await redeem(h, s2, { joinCode: 'falsch' })).json).toMatchObject({
        error: 'join_code',
        attemptsLeft: left,
      });
    }
    // nach dem dritten falschen Code ist der Vorgang weg
    expect((await redeem(h, s2, { joinCode: JOIN })).json).toMatchObject({ error: 'login_failed' });
    // insgesamt 5 falsche je Stunde (Test-Grenze): der nächste Vorgang wird nicht mehr geprüft
    const s3 = await start(h);
    await back(h, s3, BOB);
    const limited = await redeem(h, s3, { joinCode: JOIN });
    expect(limited.status).toBe(429);
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    // ein schon zugelassener Account ist davon nicht betroffen
    expect(await signIn(h, ALICE)).toMatch(/^rc_/);
    h.time.t += 61 * MIN;
    const s4 = await start(h);
    await back(h, s4, BOB);
    expect((await redeem(h, s4, { joinCode: JOIN })).status).toBe(200);
    expect(h.logs.join('\n')).not.toContain(JOIN);
    expect(h.logs.join('\n')).not.toContain('falsch');
    // Vergleich in konstanter Zeit über gleich lange Hashes
    const src = read('apps/bot/src/login.ts');
    expect(src).toContain('same(sha256(joinCode), joinHash)');
    expect(src).toMatch(/const same = \(a: Buffer, b: Buffer\) => a\.length === b\.length && timingSafeEqual\(a, b\)/);
  });

  it('[AK A] vor der Bestätigung durch Steam ist nicht zu erkennen, ob ein Account zugelassen ist', async () => {
    const h = await setup();
    await signIn(h, ALICE);
    const seen = new Set<string>();
    for (const id of [ALICE, BOB]) {
      const s = await start(h);
      h.steam.verdict = 'invalid';
      const r = await back(h, s, id);
      const done = await h.call('GET', local(r.headers.get('location')!));
      const t = await redeem(h, s);
      seen.add(JSON.stringify([r.status, done.status, done.text, t.status, t.json]));
    }
    expect(seen.size).toBe(1);
  });

  it('[AK A] Sperren und Entsperren über die Kommandozeile; user list', async () => {
    const h = await setup();
    const token = await signIn(h, ALICE, { device: 'Laptop' });
    await signIn(h, ALICE, { device: 'PC\tmit Tab' });
    const out: string[] = [];
    const err: string[] = [];
    const cli = (...args: string[]) =>
      runUserCli(
        args,
        h.users,
        (l) => out.push(l),
        (l) => err.push(l),
      );
    expect(cli('list')).toBe(0);
    // RCP-0057: Spalte „Rolle“
    expect(out[0]).toBe('SteamID\tzugelassen\tzuletzt gesehen\tStatus\tRolle\tGeräte\tTracker');
    expect(out[1]).toBe(
      `${ALICE}\t2026-12-13T10:00:00Z\t2026-12-13T10:00:00Z\taktiv\tNutzer\t2 (Laptop, PC mit Tab)\t-`,
    );
    expect(cli('block', ALICE)).toBe(0);
    expect(err.at(-1)).toMatch(/^Nutzer gesperrt, 2 Gerät\(e\) widerrufen/);
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(token) })).status).toBe(401);
    const s = await start(h);
    await back(h, s, ALICE);
    expect((await redeem(h, s, { joinCode: JOIN })).json).toMatchObject({ error: 'blocked' });
    expect(cli('block', BOB)).toBe(1);
    expect(cli('block', '123')).toBe(2);
    expect(cli('unblock', BOB)).toBe(1);
    expect(cli('frobnicate')).toBe(2);
    expect(cli('unblock', ALICE)).toBe(0);
    // entsperrt: neue Anmeldung ohne Code, alte Geräte bleiben widerrufen
    const s2 = await start(h);
    await back(h, s2, ALICE);
    expect((await redeem(h, s2)).status).toBe(200);
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(token) })).status).toBe(401);
    // Token der Kommandozeile unberührt, `token list` zeigt nur sie
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(h.cli) })).status).toBe(200);
    expect(h.tokens.list().map((t) => t.name)).toEqual(['laptop']);
    expect(h.tokens.revoke('Laptop')).toBe(false);
  });

  it('[AK A] Grenzen: Anmeldeversuche je Adresse, Geräte je Nutzer, Zeichen im Gerätenamen', async () => {
    const h = await setup({ limits: { perAddress: { burst: 2, perSec: 1 } } });
    expect((await h.call('GET', '/auth/done?state=x')).status).toBe(200);
    expect((await h.call('GET', '/auth/done?state=x')).status).toBe(200);
    const limited = await h.call('GET', '/auth/done?state=x');
    expect([limited.status, limited.headers.get('retry-after')]).toEqual([429, '1']);
    expect(securityHeaders(limited.headers)).toEqual(AUTH_HEADERS);
    expect((await h.call('POST', '/api/v1/auth/token', { body: {} })).status).toBe(429);
    // gültige Token bleiben unberührt
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(h.cli) })).status).toBe(200);

    const g = await setup({ loginLimits: { devicesPerUser: 2 } });
    await signIn(g, ALICE, { device: '  Laptop\n<script>  ' });
    expect(g.db.select().from(apiTokens).all().at(-1)!.name).toBe('Laptop <script>');
    await signIn(g, ALICE);
    const s = await start(g);
    await back(g, s, ALICE);
    expect((await redeem(g, s)).json).toMatchObject({ error: 'too_many_devices' });
    expect((await redeem(g, { ...s }, { device: '' })).status).toBe(400);
  });
});

describe('RCP-0052 A: Betrieb hinter dem Reverse-Proxy unter einem Unterpfad', () => {
  it('[AK A] der Proxy schneidet den Pfadteil ab; Rücksprung, Cookie und Token laufen über ihn', async () => {
    let target = '';
    const proxy = await stripProxy('/rc', () => target);
    open.push(proxy);
    const publicUrl = `${proxy.base}/rc`;
    const h = await setup({ publicUrl });
    target = h.base;
    const verifier = newVerifier();
    const first = await fetch(`${publicUrl}/auth/steam/start?challenge=${challengeOf(verifier)}`, {
      redirect: 'manual',
    });
    expect(first.status).toBe(302);
    const returnTo = new URL(first.headers.get('location')!).searchParams.get('openid.return_to')!;
    expect(returnTo.startsWith(`${publicUrl}/auth/steam/return?state=`)).toBe(true);
    const cookie = first.headers.get('set-cookie')!;
    // http://127.0.0.1 ohne Secure, Pfad mit dem Pfadteil
    expect(cookie).toMatch(/Path=\/rc\/auth\/; Max-Age=600; HttpOnly; SameSite=Lax$/);
    const state = new URL(returnTo).searchParams.get('state')!;
    const back1 = await fetch(`${returnTo}&${steamAnswer(returnTo, ALICE, h.time.t).toString()}`, {
      redirect: 'manual',
      headers: { cookie: cookie.split(';')[0]! },
    });
    expect(back1.headers.get('location')).toBe(`${publicUrl}/auth/done?state=${state}`);
    expect(await (await fetch(back1.headers.get('location')!)).text()).toContain(PAGE_DONE);
    const t = await fetch(`${publicUrl}/api/v1/auth/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ state, verifier, device: 'Laptop', joinCode: JOIN }),
    });
    expect(t.status).toBe(200);
    const { token } = (await t.json()) as { token: string };
    const info = await fetch(`${publicUrl}/api/v1/info`, { headers: { authorization: bearer(token) } });
    expect(info.status).toBe(200);
    // der Server selbst kennt den Pfadteil nicht als Weg: ohne Proxy ist /rc/... unbekannt (ohne Token 401)
    expect((await h.call('GET', `/rc/auth/steam/start?challenge=${challengeOf(verifier)}`)).status).toBe(401);
  });
});

describe('RCP-0052 B: eigene Geräte', () => {
  it('[AK B] GET /api/v1/me: SteamID, Gerät, eigene Geräte, Team-Meldungen; Token der Kommandozeile ohne Nutzer', async () => {
    const h = await setup();
    const laptop = await signIn(h, ALICE, { device: 'Laptop' });
    h.time.t += MIN;
    await signIn(h, ALICE, { device: 'PC' });
    await signIn(h, BOB, { device: 'Bobs PC' });
    const me = await h.call('GET', '/api/v1/me', { auth: bearer(laptop) });
    expect(me.status).toBe(200);
    expect(me.json).toEqual({
      steamId: ALICE,
      device: { id: 2, name: 'Laptop' },
      devices: [
        { id: 2, name: 'Laptop', createdAt: h.time.t - MIN, lastUsed: null, current: true },
        { id: 3, name: 'PC', createdAt: h.time.t, lastUsed: null, current: false },
      ],
      teams: [],
      tracker: { allowed: false },
      // RCP-0057
      operator: false,
    });
    expect(me.text).not.toContain(BOB);
    const cli = await h.call('GET', '/api/v1/me', { auth: bearer(h.cli) });
    expect(cli.json).toEqual({
      steamId: null,
      device: { id: 1, name: 'laptop' },
      devices: [],
      teams: [],
      tracker: { allowed: true },
      // RCP-0057: Token der Kommandozeile gelten als Betreiber
      operator: true,
    });
  });

  it('[AK B] DELETE /api/v1/me/devices/<id>: nur eigene; auch das fragende (Abmelden); CLI-Token 403', async () => {
    const h = await setup();
    const laptop = await signIn(h, ALICE, { device: 'Laptop' });
    const pc = await signIn(h, ALICE, { device: 'PC' });
    const bob = await signIn(h, BOB, { device: 'Bobs PC' });
    // fremdes Gerät (Bobs, Nummer 4) und unbekanntes: gleiche Antwort
    const foreign = await h.call('DELETE', '/api/v1/me/devices/4', { auth: bearer(laptop) });
    const unknown = await h.call('DELETE', '/api/v1/me/devices/99', { auth: bearer(laptop) });
    expect([foreign.status, foreign.text]).toEqual([unknown.status, unknown.text]);
    expect(foreign.status).toBe(404);
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(bob) })).status).toBe(200);
    const other = await h.call('DELETE', '/api/v1/me/devices/3', { auth: bearer(laptop) });
    expect(other.json).toEqual({ result: 'revoked', device: { id: 3, name: 'PC' } });
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(pc) })).status).toBe(401);
    expect((await h.call('DELETE', '/api/v1/me/devices/2', { auth: bearer(laptop) })).status).toBe(200);
    expect((await h.call('GET', '/api/v1/me', { auth: bearer(laptop) })).status).toBe(401);
    expect(h.logs).toContain('api: Nutzer #1: Gerät #3 abgemeldet');
    const cli = await h.call('DELETE', '/api/v1/me/devices/1', { auth: bearer(h.cli) });
    expect([cli.status, cli.json!.error]).toEqual([403, 'no_user']);
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(h.cli) })).status).toBe(200);
  });
});

describe('RCP-0052: ohne die neuen Variablen wie RCP-0051', () => {
  it('[AK Grenzen] ohne Anmeldung: Wege unter /auth/ und /api/v1/auth sind 401, /me und /team unbekannt, Geräte von Nutzern ungültig', async () => {
    // Geräte aus einer früheren Zeit mit Anmeldung in derselben Datenbank
    const withLogin = await setup();
    const token = await signIn(withLogin, ALICE);
    await withLogin.close();
    const h = await setup({ noLogin: true, db: withLogin.db, dir: withLogin.dir });
    const unauthorized = (await h.call('GET', '/api/v1/info')).text;
    for (const p of [`/auth/steam/start?challenge=${challengeOf(newVerifier())}`, '/auth/done', '/api/v1/auth']) {
      const r = await h.call('GET', p);
      expect([r.status, r.text], p).toEqual([401, unauthorized]);
    }
    expect((await h.call('POST', '/api/v1/auth/token', { body: {} })).status).toBe(401);
    expect((await h.call('GET', '/api/v1/info', { auth: bearer(token) })).status).toBe(401);
    const info = await h.call('GET', '/api/v1/info', { auth: bearer(withLogin.cli) });
    expect(info.status).toBe(200);
    expect(info.json).not.toHaveProperty('login');
    expect((await h.call('GET', '/api/v1/me', { auth: bearer(withLogin.cli) })).status).toBe(404);
    expect((await h.call('GET', `/api/v1/team?relay=x`, { auth: bearer(withLogin.cli) })).status).toBe(404);
  });

  it('[AK A] Konfiguration: RC_API_PUBLIC_URL und RC_API_JOIN_CODE geprüft, eines fehlt: Anmeldung aus', () => {
    const base = { RC_DATA_DIR: '/tmp/rc-data', RC_API_LISTEN: '127.0.0.1:8787' };
    expect(loadConfig(base)).toEqual({
      dataDir: '/tmp/rc-data',
      botCode: undefined,
      bmToken: undefined,
      apiListen: { host: '127.0.0.1', port: 8787 },
    });
    expect(
      loadConfig({ ...base, RC_API_PUBLIC_URL: 'https://c.example.org/rc/', RC_API_JOIN_CODE: ' 12345678 ' }).login,
    ).toEqual({
      publicUrl: { base: 'https://c.example.org/rc', path: '/rc', secure: true },
      joinCode: '12345678',
    });
    expect(loadConfig({ ...base, RC_API_PUBLIC_URL: 'https://c.example.org' })).toMatchObject({
      loginMissing: 'RC_API_JOIN_CODE',
    });
    expect(loadConfig({ ...base, RC_API_JOIN_CODE: '12345678' })).toMatchObject({ loginMissing: 'RC_API_PUBLIC_URL' });
    expect(loadConfig({ ...base, RC_API_JOIN_CODE: '12345678' })).not.toHaveProperty('login');
    expect(() =>
      loadConfig({ RC_DATA_DIR: '/x', RC_PISCORD_URL: 'ws://127.0.0.1:1/ws', RC_API_JOIN_CODE: '12345678' }),
    ).toThrow(/nur mit RC_API_LISTEN/);
    for (const code of ['kurz', '1234567', `${'x'.repeat(129)}`, 'mit\u0007steuer']) {
      let message = '';
      try {
        loadConfig({ ...base, RC_API_PUBLIC_URL: 'https://c.example.org', RC_API_JOIN_CODE: code });
      } catch (e) {
        expect(e).toBeInstanceOf(ConfigError);
        message = (e as Error).message;
      }
      expect(message).toMatch(/RC_API_JOIN_CODE/);
      expect(message).not.toContain(code);
    }
    for (const url of [
      'http://c.example.org',
      'ftp://c.example.org',
      'https://user:pw@c.example.org',
      'https://c.example.org/?x=1',
      'https://c.example.org/#a',
      'https://c.example.org/a b',
      'https://c.example.org/%2e%2e',
      'https://c.example.org/a/../b',
      'https://c.example.org/./b',
      'c.example.org',
    ]) {
      expect(() => loadConfig({ ...base, RC_API_PUBLIC_URL: url, RC_API_JOIN_CODE: '12345678' }), url).toThrow(
        /RC_API_PUBLIC_URL/,
      );
    }
    expect(parsePublicUrl('http://localhost:8787')).toEqual({ base: 'http://localhost:8787', path: '', secure: false });
    expect(parsePublicUrl('http://[::1]:1/x')).toEqual({ base: 'http://[::1]:1/x', path: '/x', secure: false });
    expect(parsePublicUrl('https://C.Example.org:8443/a/b/')).toEqual({
      base: 'https://c.example.org:8443/a/b',
      path: '/a/b',
      secure: true,
    });
  });

  it('[AK D-Vertrag] die App aus RCP-0051 liest /info eines Servers mit Anmeldung (zusätzliches Feld `login`)', async () => {
    const h = await setup();
    const api = companionApi(h.base, h.cli);
    const info = await api.info();
    expect(info).toMatchObject({ device: 'laptop', server: 'Mein Rust-Server', missing: [] });
    expect((await api.tracker()).groups).toEqual([]);
  });
});

describe('RCP-0052 A: Rückfrage bei Steam (echte Umsetzung mit gestelltem fetch)', () => {
  it('POST an den Endpunkt, mode=check_authentication, keine Weiterleitung, Frist; Antwort genau is_valid:true', async () => {
    const seen: { url: string; init: RequestInit }[] = [];
    let reply: () => Response = () => new Response('ns:http://specs.openid.net/auth/2.0\nis_valid:true\n');
    const fake = (async (url: string, init: RequestInit) => {
      seen.push({ url, init });
      return reply();
    }) as unknown as typeof fetch;
    const steam = steamOpenId(fake);
    const fields: [string, string][] = [
      ['openid.ns', 'http://specs.openid.net/auth/2.0'],
      ['openid.mode', 'id_res'],
      ['openid.sig', 'a+b='],
    ];
    expect(await steam.check(fields)).toBe('valid');
    expect(seen[0]!.url).toBe(STEAM_OPENID_ENDPOINT);
    expect(seen[0]!.init).toMatchObject({ method: 'POST', redirect: 'error', credentials: 'omit' });
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
    expect(Object.fromEntries(new URLSearchParams(seen[0]!.init.body as string))).toEqual({
      'openid.ns': 'http://specs.openid.net/auth/2.0',
      'openid.mode': 'check_authentication',
      'openid.sig': 'a+b=',
    });
    reply = () => new Response('ns:x\nis_valid:false\n');
    expect(await steam.check(fields)).toBe('invalid');
    reply = () => new Response('xis_valid:true\nis_valid:truex');
    expect(await steam.check(fields)).toBe('invalid');
    reply = () => new Response('is_valid:true', { status: 500 });
    expect(await steam.check(fields)).toBe('unreachable');
    reply = () => new Response('a'.repeat(70_000));
    expect(await steam.check(fields)).toBe('invalid');
    reply = () => {
      throw new TypeError('fetch failed');
    };
    expect(await steam.check(fields)).toBe('unreachable');
    expect(isValidResponse('is_valid:true\r\n')).toBe(true);
    // die echte Umsetzung wird nur im Dienst gebaut
    expect(read('apps/bot/src/service.ts')).toContain('steam: steamOpenId()');
  });

  it('return_to und realm nur aus der Konfiguration, nie aus der Anfrage (Quelltext)', () => {
    const src = read('apps/bot/src/login.ts');
    expect(src).toContain('const returnTo = (state: string) => `${publicUrl.base}/auth/steam/return?state=${state}`;');
    expect(src).toContain("'openid.realm': publicUrl.base,");
    expect(src).not.toMatch(/headers\.host|x-forwarded/i);
    expect(read('apps/bot/src/api.ts')).not.toMatch(/x-forwarded|req\.headers\.host/i);
  });
});
