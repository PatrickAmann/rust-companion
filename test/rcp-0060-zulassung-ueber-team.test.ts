// RCP-0060 A: Zulassung über das Team statt Beitrittscode. Jede Zeile der Regel beim Token-Abruf, der Wettlauf um den
// ersten Betreiber, kein Nutzer und kein Token bei `no_access`, ignoriertes `RC_API_JOIN_CODE`, Verträge mit älteren
// Apps. Eigene Uhr, echte SQLite, API nur auf 127.0.0.1 an Port 0, gestelltes Steam.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../apps/bot/src/config.js';
import { NO_ACCESS } from '../apps/bot/src/login.js';
import { ADMIT_REPORT_MS } from '../apps/bot/src/teams.js';
import { createUserStore, runUserCli } from '../apps/bot/src/users.js';
import { CompanionError, companionPublicApi, parseAuth } from '../apps/desktop/src/main/companion-api.js';
import { openDb } from '../packages/core/src/db/index.js';
import { apiTokens, apiUsers } from '../packages/core/src/db/schema.js';
import {
  ALICE,
  back,
  BOB,
  CARL,
  DORA,
  harness,
  redeem,
  RELAY,
  start,
  type Harness,
} from './helpers/companion-login.js';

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

/** Anmeldung bis zum Token-Abruf mit der echten Regel (ohne vorheriges Zulassen) */
async function attempt(h: Harness, steamId: string, extra?: Record<string, unknown>) {
  const s = await start(h);
  expect((await back(h, s, steamId)).status).toBe(302);
  return { s, reply: await redeem(h, s, { extra }) };
}

/** Team-Meldung eines Nutzers direkt in den Speicher (wie `PUT /api/v1/team`) */
function report(h: Harness, steamId: string, members: string[], relayId = RELAY) {
  const user = h.users.bySteamId(steamId)!;
  expect(
    h.teams.report(user.id, steamId, {
      relayId,
      serverName: 'Mein Rust-Server',
      members: [steamId, ...members].map((id) => ({ steamId: id, name: `Name ${id.slice(-1)}` })),
      leader: null,
    }),
  ).toBe('stored');
}

describe('RCP-0060 A: Regel beim Abholen des Geräte-Tokens', () => {
  it('[AK A3] ohne Betreiber wird der erste Nutzer zugelassen und Betreiber; der nächste Unbekannte nicht', async () => {
    const h = await setup();
    const first = await attempt(h, ALICE);
    expect(first.reply.status).toBe(200);
    expect(h.users.bySteamId(ALICE)).toMatchObject({ operator: true, admittedBy: 'first', blockedAt: null });
    expect(h.logs).toContain('api: Nutzer #1 als erster Nutzer zugelassen (Betreiber)');
    const me = await h.call('GET', '/api/v1/me', { auth: `Bearer ${first.reply.json!.token as string}` });
    expect(me.json).toMatchObject({ operator: true });
    const second = await attempt(h, BOB);
    expect([second.reply.status, second.reply.json]).toEqual([403, NO_ACCESS]);
    expect(h.users.bySteamId(BOB)).toBeUndefined();
  });

  it('[AK A3] ein gesperrter Betreiber zählt als Betreiber; mit RC_API_OPERATORS wird kein erster Nutzer Betreiber', async () => {
    const h = await setup();
    await attempt(h, ALICE);
    h.users.block(ALICE);
    expect((await attempt(h, BOB)).reply.json).toMatchObject({ error: 'no_access' });
    // ein frischer Server mit RC_API_OPERATORS: wer nicht genannt ist, wird nicht von selbst Betreiber
    const g = await setup({ operators: [DORA] });
    expect((await attempt(g, CARL)).reply.json).toMatchObject({ error: 'no_access' });
    expect(g.db.select().from(apiUsers).all()).toEqual([]);
    expect((await attempt(g, DORA)).reply.status).toBe(200);
    expect(g.users.bySteamId(DORA)).toMatchObject({ operator: true, admittedBy: 'operator' });
  });

  it('[AK A1/A2/A4] gesperrt: abgelehnt; schon zugelassen und Haupt-Account: wie bisher', async () => {
    const h = await setup({ main: CARL });
    h.users.setOperator(DORA, true, true);
    h.users.admit(ALICE, 'code');
    expect((await attempt(h, ALICE)).reply.status).toBe(200);
    expect(h.users.bySteamId(ALICE)!.admittedBy).toBe('code');
    h.users.block(ALICE);
    expect((await attempt(h, ALICE)).reply.json).toMatchObject({ error: 'blocked' });
    // Haupt-Account: vom Kern als Nutzer angelegt (`main`)
    h.app.tracker.mainUser();
    expect(h.users.bySteamId(CARL)!.admittedBy).toBe('main');
    expect((await attempt(h, CARL)).reply.status).toBe(200);
  });

  it('[AK A5] im Team-Stand des Bots (höchstens 2 min alt): zugelassen über das Team; älter: nicht', async () => {
    const h = await setup();
    h.users.setOperator(DORA, true, true);
    const stand = (at: number) => ({
      relayId: RELAY,
      serverName: 'Mein Rust-Server',
      steamId: CARL,
      at,
      leader: CARL,
      members: [
        { steamId: CARL, name: 'Carl' },
        { steamId: ALICE, name: 'Alice' },
      ],
    });
    h.bot.stand = stand(h.time.t - 3 * MIN);
    expect((await attempt(h, ALICE)).reply.json).toMatchObject({ error: 'no_access' });
    h.bot.stand = stand(h.time.t - MIN);
    expect((await attempt(h, ALICE)).reply.status).toBe(200);
    expect(h.users.bySteamId(ALICE)).toMatchObject({ admittedBy: 'team', operator: false });
    expect(h.logs).toContain('api: Nutzer #2 über das Team zugelassen');
    // wer nicht im Stand steht, bleibt draußen
    expect((await attempt(h, BOB)).reply.json).toMatchObject({ error: 'no_access' });
  });

  it('[AK A5] in einer höchstens 24 h alten Team-Meldung eines zugelassenen, nicht gesperrten Nutzers (beliebiger Rust-Server)', async () => {
    const h = await setup();
    await attempt(h, ALICE); // erster Nutzer, Betreiber
    report(h, ALICE, [BOB], 'anderer-rust-server');
    h.time.t += ADMIT_REPORT_MS + 1;
    // die Meldung ist älter als 24 h
    expect((await attempt(h, BOB)).reply.json).toMatchObject({ error: 'no_access' });
    report(h, ALICE, [BOB], 'anderer-rust-server');
    h.time.t += ADMIT_REPORT_MS - MIN;
    expect((await attempt(h, BOB)).reply.status).toBe(200);
    expect(h.users.bySteamId(BOB)!.admittedBy).toBe('team');
    // Meldung eines gesperrten Nutzers zählt nicht
    report(h, BOB, [CARL]);
    h.users.block(BOB);
    expect((await attempt(h, CARL)).reply.json).toMatchObject({ error: 'no_access' });
    // Meldung eines früheren Haupt-Accounts (`revoked`) auch nicht
    h.users.unblock(BOB);
    h.db.update(apiUsers).set({ admittedBy: 'revoked' }).run();
    h.users.setOperator(DORA, true, true);
    expect((await attempt(h, CARL)).reply.json).toMatchObject({ error: 'no_access' });
  });

  it('[AK A6] kein Zugang: kein Nutzer, kein Token, Vorgang verbraucht; neue Anmeldung nach der Einladung gelingt sofort', async () => {
    const h = await setup();
    await attempt(h, ALICE);
    const tokensBefore = h.db.select().from(apiTokens).all().length;
    const denied = await attempt(h, BOB);
    expect([denied.reply.status, denied.reply.json]).toEqual([403, NO_ACCESS]);
    expect(h.users.bySteamId(BOB)).toBeUndefined();
    expect(h.db.select().from(apiTokens).all()).toHaveLength(tokensBefore);
    // derselbe Vorgang ist verbraucht
    expect((await redeem(h, denied.s)).json).toMatchObject({ error: 'login_failed' });
    // viele Ablehnungen schaukeln nichts auf (keine Sperre je SteamID)
    for (let i = 0; i < 6; i++) expect((await attempt(h, BOB)).reply.status).toBe(403);
    report(h, ALICE, [BOB]);
    expect((await attempt(h, BOB)).reply.status).toBe(200);
    // Log: nur gezählt, nie die SteamID
    const log = h.logs.join('\n');
    expect(log).not.toContain(BOB);
    expect(log).toMatch(/\d+ Anmeldung\(en\) abgelehnt \(kein_zugang\)/);
  });

  it('[AK A6] gegen Dauerfeuer gelten weiter die Grenzen je Adresse (Start) und je Vorgang', async () => {
    const h = await setup({ limits: { perAddress: { burst: 3, perSec: 0.001 } } });
    await attempt(h, ALICE);
    // drei Starts verbraucht (`attempt` startet einmal, hier zwei weitere): der nächste Start ist begrenzt
    await h.call('GET', '/auth/steam/start?challenge=x');
    await h.call('GET', '/auth/steam/start?challenge=x');
    expect((await h.call('GET', '/auth/steam/start?challenge=x')).status).toBe(429);
  });

  it('[AK A] die Zulassung ist dauerhaft: wer über das Team kam, bleibt zugelassen, auch ohne Team', async () => {
    const h = await setup();
    await attempt(h, ALICE);
    report(h, ALICE, [BOB]);
    expect((await attempt(h, BOB)).reply.status).toBe(200);
    report(h, ALICE, []);
    h.time.t += 40 * 24 * 60 * MIN;
    expect((await attempt(h, BOB)).reply.status).toBe(200);
  });
});

describe('RCP-0060 A: Wettlauf um den ersten Betreiber', () => {
  it('[AK A] zwei gleichzeitige erste Anmeldungen: genau eine wird Betreiber, die andere bekommt no_access', async () => {
    const h = await setup();
    const a = await start(h);
    const b = await start(h);
    await back(h, a, ALICE);
    await back(h, b, BOB);
    const [ra, rb] = await Promise.all([redeem(h, a), redeem(h, b)]);
    expect([ra.status, rb.status].sort()).toEqual([200, 403]);
    const operators = h.db
      .select()
      .from(apiUsers)
      .all()
      .filter((u) => u.operator);
    expect(operators).toHaveLength(1);
    expect(h.db.select().from(apiUsers).all()).toHaveLength(1);
  });

  it('[AK A] auch über zwei Verbindungen zur selben Datenbank (BEGIN IMMEDIATE): nur eine wird Betreiber', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0060-'));
    const one = openDb(path.join(dir, 'rc.sqlite'));
    const two = openDb(path.join(dir, 'rc.sqlite'));
    expect(createUserStore(one).admitFirst(ALICE)).toMatchObject({ operator: true, admittedBy: 'first' });
    expect(createUserStore(two).admitFirst(BOB)).toBeUndefined();
    expect(createUserStore(two).bySteamId(BOB)).toBeUndefined();
    one.$client.close();
    two.$client.close();
  });
});

describe('RCP-0060 A: Beitrittscode entfernt, Verträge mit älteren Apps', () => {
  it('[AK A] RC_API_JOIN_CODE wird ignoriert (kein Exit, kein Wert in der Konfiguration)', () => {
    const c = loadConfig({
      RC_DATA_DIR: '/tmp/rc',
      RC_API_LISTEN: '127.0.0.1:8787',
      RC_API_PUBLIC_URL: 'https://c.example.org',
      RC_API_JOIN_CODE: 'alter-code-123',
    });
    expect(c.joinCodeIgnored).toBe(true);
    expect(c.login).toEqual({ publicUrl: { base: 'https://c.example.org', path: '', secure: true } });
    expect(JSON.stringify(c)).not.toContain('alter-code-123');
  });

  it('[AK A] ältere App: GET /api/v1/auth hat dieselbe Form; ein mitgeschicktes joinCode wird nicht gelesen', async () => {
    const h = await setup();
    const auth = await h.call('GET', '/api/v1/auth');
    expect(auth.json).toEqual({ name: 'rust-companion', api: 1, login: { steam: true } });
    // die Prüfung der App aus RCP-0052 (unverändert) nimmt die Antwort an
    expect(parseAuth(auth.json)).toEqual({ steam: true });
    expect((await attempt(h, ALICE, { joinCode: 'egal' })).reply.status).toBe(200);
    expect((await attempt(h, ALICE, { joinCode: 12 })).reply.status).toBe(200);
    // abgelehnt: eine ältere App zeigt den Text des Servers (Fehler `refused` mit Kennung und Text)
    const denied = await attempt(h, BOB, { joinCode: 'egal' });
    expect(denied.reply.json).toEqual(NO_ACCESS);
  });

  it('[AK A] die App spricht den neuen Server: `no_access` kommt als Ablehnung mit Kennung an, nie als Token', async () => {
    const h = await setup();
    await attempt(h, ALICE);
    const s = await start(h);
    await back(h, s, BOB);
    const api = companionPublicApi(h.base);
    expect(await api.auth()).toEqual({ steam: true });
    const e = await api.exchange({ state: s.state, verifier: s.verifier, device: 'Laptop' }).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(CompanionError);
    expect((e as CompanionError).detail).toMatchObject({ status: 403, code: 'no_access' });
  });

  it('[AK A] user list zeigt die Art der Zulassung', async () => {
    const h = await setup();
    await attempt(h, ALICE);
    report(h, ALICE, [BOB]);
    await attempt(h, BOB);
    const out: string[] = [];
    expect(
      runUserCli(
        ['list'],
        h.users,
        (l) => out.push(l),
        () => undefined,
      ),
    ).toBe(0);
    expect(out[0]!.split('\t')[2]).toBe('zugelassen über');
    expect(out.slice(1).map((l) => l.split('\t')[2])).toEqual(['erster Nutzer', 'Team']);
    expect(out.slice(1).map((l) => l.split('\t')[5])).toEqual(['Betreiber', 'Nutzer']);
  });

  it('[AK A] der Quelltext kennt keinen Beitrittscode mehr (Server)', async () => {
    const { readFileSync } = await import('node:fs');
    for (const file of ['login.ts', 'config.ts', 'api.ts', 'service.ts']) {
      const text = readFileSync(path.join('apps/bot/src', file), 'utf8');
      expect(text, file).not.toMatch(/joinHash|joinFails|join_code|JOIN_CODE_MIN/);
    }
  });
});
