// RCP-0059, Serverseite: Piscord zur Laufzeit an/aus und Bot-Code einlösen (`piscord-switch.ts`, `PUT
// /api/v1/setup/piscord`), Bestand ohne gespeicherten Schalter, Automatik des aktiven Servers (`autoserver.ts`, `PUT
// /api/v1/setup/auto`, Team-Meldungen des Haupt-Accounts). Echter Kern und echte API auf 127.0.0.1 (Port 0); Piscord
// ist ein Ersatz im Speicher, der wie das Paket `@piscord/bot` die Schlüsseldatei schreibt.
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createPiscordSwitch,
  PISCORD_STATE_KEY,
  type InnerChat,
  type PiscordFailure,
} from '../apps/bot/src/piscord-switch.js';
import { createApp } from '../packages/core/src/app.js';
import type { ChatChannel } from '../packages/core/src/chat.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import { accounts, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';
import type { RelayConnection, RustPlusRelay } from '../packages/core/src/rustplus/ports.js';
import { ALICE, BOB, harness, RELAY, signIn, T0, type Harness } from './helpers/companion-login.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Bot-Codes aus Piscord: Geheimnisse */
const CODE_OK = 'BotCodeGeheim_aaaaaaaaaaaaaa';
const CODE_OK2 = 'BotCodeGeheim_bbbbbbbbbbbbbb';
const CODE_BAD = 'BotCodeFalsch_cccccccccccccc';
const URL = 'ws://piscord.example.invalid/ws';
const bearer = (t: string) => `Bearer ${t}`;

/** Piscord im Speicher: gültige Codes, entfernte Identitäten, erreichbar ja/nein */
class World {
  codes = new Set<string>([CODE_OK, CODE_OK2]);
  removed = new Set<string>();
  unreachable = false;
  created: FakeInner[] = [];
}

const keyOf = (file: string): { privateKey: string; registered: string[] } | undefined => {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as { privateKey: string; registered: string[] };
  } catch {
    return undefined;
  }
};

class FakeInner implements InnerChat {
  status: string[] = [];
  closed = false;
  private statusCbs: ((s: string) => void)[] = [];
  private failure: { code: string; botRemoved: boolean; message: string } | undefined;
  channelList: ChatChannel[] = [{ id: 5, name: 'rust-info', kind: 'text' }];
  sent: { channelId: number; content: string }[] = [];
  constructor(
    readonly o: { url: string; keyFile: string; botCode?: string },
    private world: World,
  ) {
    world.created.push(this);
  }
  private emit(s: string) {
    this.status.push(s);
    for (const cb of this.statusCbs) cb(s);
  }
  private fail(code: string, message: string, botRemoved = false): never {
    this.failure = { code, botRemoved, message };
    this.emit('failed');
    throw Object.assign(new Error(message), { code });
  }
  async connect() {
    this.emit('connecting');
    if (this.world.unreachable) return new Promise<void>(() => {});
    // wie das Paket: die Schlüsseldatei entsteht beim ersten Start
    if (!keyOf(this.o.keyFile)) {
      writeFileSync(
        this.o.keyFile,
        JSON.stringify({ version: 1, privateKey: `PRIV-${randomBytes(6).toString('hex')}`, registered: [] }),
        { mode: 0o600 },
      );
    }
    const key = keyOf(this.o.keyFile)!;
    if (!key.registered.includes('srv')) {
      if (!this.o.botCode) this.fail('BOT_CODE_INVALID', 'Unbekannter Server: Bot-Code nötig');
      if (!this.world.codes.has(this.o.botCode))
        this.fail('BOT_CODE_INVALID', 'Bot-Code ungültig, abgelaufen oder bereits verwendet');
      this.world.codes.delete(this.o.botCode);
      writeFileSync(this.o.keyFile, JSON.stringify({ ...key, registered: ['srv'] }), { mode: 0o600 });
    }
    if (this.world.removed.has(key.privateKey)) this.fail('AUTH_FAILED', 'Dieser Bot wurde entfernt', true);
    this.emit('connected');
  }
  /** Piscord entfernt den Bot im laufenden Betrieb */
  kick() {
    this.failure = { code: 'KICKED', botRemoved: true, message: 'entfernt' };
    this.emit('failed');
  }
  lastFailure() {
    return this.failure;
  }
  async close() {
    this.closed = true;
  }
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return 1;
  }
  async upload() {
    return 'u';
  }
  async edit() {}
  async delete() {}
  capabilities() {
    return new Set<string>();
  }
  async openDm() {
    return 9;
  }
  memberName() {
    return undefined;
  }
  channels() {
    return this.channelList;
  }
  memberRole() {
    return undefined;
  }
  onChannels() {}
  onMessage() {}
  onStatus(cb: (s: string) => void) {
    this.statusCbs.push(cb);
  }
}

function setupSwitch(
  o: { db?: Db; dir?: string; url?: string | null; envCode?: string; registered?: boolean; waitMs?: number } = {},
) {
  const dir = o.dir ?? mkdtempSync(path.join(tmpdir(), 'rc-0059-'));
  const db = o.db ?? openDb(path.join(dir, 'rc.sqlite'));
  const keyFile = path.join(dir, 'bot.key');
  if (o.registered) {
    writeFileSync(keyFile, JSON.stringify({ version: 1, privateKey: 'PRIV-ALT', registered: ['srv'] }), {
      mode: 0o600,
    });
  }
  const world = new World();
  const logs: string[] = [];
  const failures: PiscordFailure[] = [];
  const sw = createPiscordSwitch({
    ...(o.url !== null && { url: o.url ?? URL }),
    keyFile,
    ...(o.envCode && { envCode: o.envCode }),
    db,
    log: (area, text) => logs.push(`${area}: ${text}`),
    create: (c) => new FakeInner(c, world),
    waitMs: o.waitMs ?? 2000,
  });
  sw.control.onFailure((f) => failures.push(f));
  return { ...sw, db, dir, keyFile, world, logs, failures };
}

const storedSwitch = (db: Db) => db.select().from(rustState).where(eq(rustState.key, PISCORD_STATE_KEY)).get()?.value;

function noSecrets(text: string) {
  for (const s of [CODE_OK, CODE_OK2, CODE_BAD, 'PRIV-']) expect(text, s).not.toContain(s);
}

describe('RCP-0059 A: Schalter zur Laufzeit', () => {
  it('[AK Bestand] Adresse und bot.key, kein gespeicherter Schalter: aktiv wie bisher, verbindet beim Start', async () => {
    const s = setupSwitch({ registered: true });
    expect(storedSwitch(s.db)).toBeUndefined();
    expect(s.control.state()).toMatchObject({ available: true, enabled: true, identity: true });
    await s.chat.connect();
    expect(s.control.state()).toMatchObject({ status: 'connected', error: null, redeeming: false });
    expect(s.control.state().since).not.toBeNull();
    expect(s.control.active()).toBe(true);
    // kein Code ging hinaus, der Schalter wurde nicht geschrieben
    expect(s.world.created).toHaveLength(1);
    expect(storedSwitch(s.db)).toBeUndefined();
  });

  it('[AK Schalter] aus: Verbindung zu, nichts geht mehr hinaus, gilt nach Neustart; an: verbindet ohne Neustart', async () => {
    const s = setupSwitch({ registered: true });
    await s.chat.connect();
    const first = s.world.created[0]!;
    expect((await s.control.set(false)).code).toBe('ok');
    expect(first.closed).toBe(true);
    expect(s.control.state()).toMatchObject({ enabled: false, status: 'off', since: null });
    expect(s.control.active()).toBe(false);
    expect(storedSwitch(s.db)).toBe('0');
    // ausgeschaltet wie `NullChat`
    expect(await s.chat.send(5, 'x')).toBe(0);
    expect(s.chat.channels()).toEqual([]);
    expect(first.sent).toEqual([]);
    // Neustart mit derselben Datenbank: bleibt aus, keine Verbindung
    const again = setupSwitch({ db: s.db, dir: s.dir });
    await again.chat.connect();
    expect(again.world.created).toHaveLength(0);
    expect(again.control.state().status).toBe('off');
    // wieder an
    const on = await again.control.set(true);
    expect(on).toMatchObject({ code: 'ok', result: 'enabled', state: { enabled: true, status: 'connected' } });
    expect(storedSwitch(s.db)).toBe('1');
    expect(again.control.active()).toBe(true);
    expect(again.logs).toContain('piscord: vom Betreiber eingeschaltet');
  });

  it('[AK Ohne Adresse] ohne RC_PISCORD_URL: nicht verfügbar, Schalter ohne Wirkung', async () => {
    const s = setupSwitch({ url: null });
    await s.chat.connect();
    expect(s.world.created).toHaveLength(0);
    expect(s.control.state()).toMatchObject({ available: false, enabled: false, status: 'unavailable' });
    expect(await s.control.set(true)).toEqual({ code: 'unavailable' });
    expect(await s.control.set(true, CODE_OK)).toEqual({ code: 'unavailable' });
    expect(s.world.created).toHaveLength(0);
  });

  it('[AK Code] ohne Identität: „Bot-Code nötig“, der Dienst läuft; Code einlösen ergibt eine neue Identität', async () => {
    const s = setupSwitch();
    await s.chat.connect();
    expect(s.control.state()).toMatchObject({ status: 'needs_code', error: null, identity: false });
    expect(s.control.active()).toBe(false);
    expect(s.failures).toEqual([{ error: 'needs_code', envCode: false }]);
    // falscher Code: nichts geändert
    expect(await s.control.set(true, CODE_BAD)).toEqual({ code: 'code_invalid' });
    expect(existsSync(`${s.keyFile}.new`)).toBe(false);
    expect(s.control.state().status).toBe('needs_code');
    // richtiger Code
    const r = await s.control.set(true, CODE_OK);
    expect(r).toMatchObject({ code: 'ok', result: 'redeemed', state: { status: 'connected', identity: true } });
    expect(existsSync(`${s.keyFile}.new`)).toBe(false);
    expect(keyOf(s.keyFile)!.registered).toEqual(['srv']);
    // die laufende Verbindung nutzt `bot.key` ohne Code
    const running = s.world.created.at(-1)!;
    expect(running.o.keyFile).toBe(s.keyFile);
    expect(running.o.botCode).toBeUndefined();
    expect(s.control.active()).toBe(true);
    expect(storedSwitch(s.db)).toBe('1');
    expect(s.logs).toContain(
      'piscord: Bot-Code eingelöst: neue Identität des Bots gespeichert (bot.key, bisherige als bot.key.old)',
    );
    noSecrets(s.logs.join('\n'));
    noSecrets(JSON.stringify(s.control.state()));
  });

  it('[AK Code] ein neuer Code ersetzt eine bestehende Identität erst, wenn Piscord ihn annimmt', async () => {
    const s = setupSwitch({ registered: true });
    await s.chat.connect();
    const before = keyOf(s.keyFile)!.privateKey;
    expect(await s.control.set(true, CODE_BAD)).toEqual({ code: 'code_invalid' });
    expect(keyOf(s.keyFile)!.privateKey).toBe(before);
    expect(s.control.state().status).toBe('connected');
    // die Verbindung mit der alten Identität lief weiter
    expect(s.world.created[0]!.closed).toBe(false);
    const slow = setupSwitch({ db: s.db, dir: s.dir, waitMs: 50 });
    slow.world.unreachable = true;
    expect(await slow.control.set(true, CODE_OK)).toEqual({ code: 'unreachable' });
    expect(keyOf(s.keyFile)!.privateKey).toBe(before);
    expect(existsSync(`${s.keyFile}.new`)).toBe(false);
    // angenommen: neue Identität
    expect((await s.control.set(true, CODE_OK2)).code).toBe('ok');
    expect(keyOf(s.keyFile)!.privateKey).not.toBe(before);
    expect(s.world.created[0]!.closed).toBe(true);
    noSecrets(s.logs.join('\n') + slow.logs.join('\n'));
  });

  it('[AK env] beim Start abgelehnter Code aus RC_BOT_CODE ist der Weg über die env-Datei; mit Identität nicht', async () => {
    const env = setupSwitch({ envCode: CODE_BAD });
    await env.chat.connect();
    expect(env.failures).toEqual([{ error: 'code_invalid', envCode: true }]);
    expect(env.control.state()).toMatchObject({ status: 'failed', error: 'code_invalid' });
    // richtiger Code aus der env-Datei: wie bisher
    const ok = setupSwitch({ envCode: CODE_OK });
    await ok.chat.connect();
    expect(ok.control.state().status).toBe('connected');
    // mit Identität geht der Code nicht hinaus; ein Fehler danach ist kein Fehler der env-Datei
    const known = setupSwitch({ envCode: CODE_BAD, registered: true });
    known.world.removed.add('PRIV-ALT');
    await known.chat.connect();
    expect(known.failures).toEqual([{ error: 'bot_removed', envCode: false }]);
    expect(known.control.state()).toMatchObject({ status: 'failed', error: 'bot_removed' });
  });

  it('[AK Fehler] im Betrieb entfernt: gescheitert, ohne Chat; der Schalter bleibt an', async () => {
    const s = setupSwitch({ registered: true });
    await s.chat.connect();
    s.world.created[0]!.kick();
    expect(s.control.state()).toMatchObject({ enabled: true, status: 'failed', error: 'bot_removed' });
    expect(s.control.active()).toBe(false);
    expect(s.failures).toEqual([{ error: 'bot_removed', envCode: false }]);
  });

  it('[AK Kern] withoutChat als Funktion: Kanäle nur, solange Piscord an ist', async () => {
    const s = setupSwitch({ registered: true });
    const app = createApp({
      chat: s.chat,
      db: s.db,
      auth: {
        loginUrl: () => '',
        exchange: async () => ({}) as never,
        steamName: async () => null,
        history: async () => [],
      },
      push: { register: async () => ({}), unregister: async () => {}, listen: async () => ({ stop: async () => {} }) },
      relay: { connect: () => ({}) as never },
      version: '9.9.9',
      log: () => {},
      withoutChat: () => !s.control.active(),
    });
    await app.start();
    expect(app.channelFor('info')).toBe(5);
    await s.control.set(false);
    expect(app.channelFor('info')).toBeUndefined();
    await s.control.set(true);
    expect(app.channelFor('info')).toBe(5);
    await app.stop();
  });
});

/** Relay, das nie verbindet (die Automatik wechselt nur den Server; Verbindungen sind hier nicht Thema) */
const quietRelay: RustPlusRelay = {
  connect: (): RelayConnection => ({
    request: async () => {
      throw new Error('nicht verbunden');
    },
    close: () => {},
  }),
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function apiHarness(o: { url?: string | null; registered?: boolean; autoServer?: boolean | number } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'rc-0059-api-'));
  const db = openDb(path.join(dir, 'rc.sqlite'));
  db.insert(servers).values({ relayId: RELAY, name: 'Mein Rust-Server' }).run();
  db.insert(rustState).values({ key: 'activeServer', value: RELAY }).run();
  const sw = setupSwitch({ db, dir, url: o.url, registered: o.registered });
  await sw.chat.connect();
  const h = await harness({
    db,
    dir,
    relay: quietRelay,
    setup: true,
    piscordControl: sw.control,
    ...(o.autoServer !== undefined && { autoServer: o.autoServer }),
  });
  closers.push(() => h.close());
  return { h, sw };
}

async function operator(h: Harness, steamId: string) {
  const token = await signIn(h, steamId);
  h.users.setOperator(steamId, true);
  return token;
}

const piscordPut = (h: Harness, token: string, body: unknown) =>
  h.call('PUT', '/api/v1/setup/piscord', { auth: bearer(token), body });

describe('RCP-0059 B: API der Einrichtung', () => {
  it('[AK Rechte] Nicht-Betreiber: 403 not_operator auf beiden neuen Wegen, auch mit kaputtem Rumpf; Token der Kommandozeile gilt', async () => {
    const { h } = await apiHarness({ registered: true, autoServer: true });
    const user = await signIn(h, BOB);
    for (const [p, body] of [
      ['/api/v1/setup/piscord', { enabled: true, code: CODE_OK }],
      ['/api/v1/setup/piscord', { kaputt: 1 }],
      ['/api/v1/setup/auto', { enabled: false }],
      ['/api/v1/setup/auto', 'kein Objekt'],
    ] as const) {
      const r = await h.call('PUT', p, { auth: bearer(user), body });
      expect(r.status, p).toBe(403);
      expect(r.json).toEqual({
        error: 'not_operator',
        text: 'Den Server richten nur Betreiber des Companion-Servers ein',
      });
    }
    const cli = await h.call('PUT', '/api/v1/setup/auto', { auth: bearer(h.cli), body: { enabled: false } });
    expect(cli.status).toBe(200);
    expect(cli.json).toMatchObject({ result: 'auto', autoServer: { enabled: false } });
  });

  it('[AK API] GET /setup trägt Piscord-Stand und Automatik, nie Adresse, Code oder Schlüssel', async () => {
    const { h } = await apiHarness({ registered: true, autoServer: true });
    const token = await operator(h, ALICE);
    const r = await h.call('GET', '/api/v1/setup', { auth: bearer(token) });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      piscord: true,
      piscordLink: {
        available: true,
        enabled: true,
        identity: true,
        status: 'connected',
        error: null,
        redeeming: false,
      },
      autoServer: { enabled: true, hint: null, last: null },
    });
    expect(typeof r.json!.piscordLink.since).toBe('number');
    expect(r.text).not.toContain('piscord.example.invalid');
    noSecrets(r.text);
    // ohne Schalter und Automatik (ältere Versionen) fehlen die Felder
    const old = await harness({ setup: true });
    closers.push(() => old.close());
    const plain = await old.call('GET', '/api/v1/setup', { auth: bearer(old.cli) });
    expect(plain.json).not.toHaveProperty('piscordLink');
    expect(plain.json).not.toHaveProperty('autoServer');
    expect(
      (await old.call('PUT', '/api/v1/setup/piscord', { auth: bearer(old.cli), body: { enabled: true } })).status,
    ).toBe(404);
    expect(
      (await old.call('PUT', '/api/v1/setup/auto', { auth: bearer(old.cli), body: { enabled: true } })).status,
    ).toBe(404);
  });

  it('[AK API] PUT /setup/piscord: aus, an, Prüfungen des Rumpfs; abgelehnter Code mit klarer Kennung, Dienst läuft', async () => {
    const { h, sw } = await apiHarness({ registered: true });
    const token = await operator(h, ALICE);
    expect((await piscordPut(h, token, {})).json).toMatchObject({ error: 'bad_request' });
    expect((await piscordPut(h, token, { enabled: 'ja' })).json).toMatchObject({ error: 'bad_request' });
    expect((await piscordPut(h, token, { enabled: true, code: 'kurz' })).json).toMatchObject({ error: 'bad_request' });
    expect((await piscordPut(h, token, { enabled: true, code: 'mit leerzeichen geheim' })).status).toBe(400);
    expect((await piscordPut(h, token, { enabled: false, code: CODE_OK })).json).toMatchObject({
      error: 'bad_request',
    });
    const big = await h.call('PUT', '/api/v1/setup/piscord', {
      auth: bearer(token),
      raw: JSON.stringify({ enabled: true, code: CODE_OK, pad: 'x'.repeat(2000) }),
    });
    expect(big.status).toBe(413);
    // nichts davon hat Piscord gefragt
    expect(sw.world.created).toHaveLength(1);
    const off = await piscordPut(h, token, { enabled: false });
    expect(off.status).toBe(200);
    expect(off.json).toMatchObject({ result: 'disabled', piscordLink: { enabled: false, status: 'off' } });
    expect((await h.call('GET', '/api/v1/setup', { auth: bearer(token) })).json).toMatchObject({ piscord: false });
    const on = await piscordPut(h, token, { enabled: true });
    expect(on.json).toMatchObject({ result: 'enabled', piscordLink: { enabled: true, status: 'connected' } });
    const bad = await piscordPut(h, token, { enabled: true, code: CODE_BAD });
    expect(bad.status).toBe(400);
    expect(bad.json).toMatchObject({ error: 'bot_code_invalid' });
    expect(sw.control.state().status).toBe('connected');
    const good = await piscordPut(h, token, { enabled: true, code: CODE_OK });
    expect(good.status).toBe(200);
    expect(good.json).toMatchObject({ result: 'redeemed', piscordLink: { status: 'connected', identity: true } });
    for (const r of [bad, good]) noSecrets(r.text);
    noSecrets(h.logs.join('\n') + sw.logs.join('\n'));
    expect(h.logs.some((l) => /Piscord mit neuem Bot-Code eingeschaltet/.test(l))).toBe(true);
  });

  it('[AK Grenzen] höchstens 5 Bot-Codes je Betreiber und Stunde (429), ohne Adresse 409', async () => {
    const { h } = await apiHarness({ registered: true });
    const token = await operator(h, ALICE);
    for (let i = 0; i < 5; i++) {
      // zwischendurch die Grenze für Änderungen je Token auffüllen (10, dann 1 je 6 s)
      h.time.t += 7_000;
      expect((await piscordPut(h, token, { enabled: true, code: CODE_BAD })).status).toBe(400);
    }
    h.time.t += 7_000;
    const limited = await piscordPut(h, token, { enabled: true, code: CODE_BAD });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    // Schalten ohne Code zählt nicht dagegen
    expect((await piscordPut(h, token, { enabled: true })).status).toBe(200);
    const none = await apiHarness({ url: null });
    const t2 = await operator(none.h, ALICE);
    const r = await piscordPut(none.h, t2, { enabled: true });
    expect(r.status).toBe(409);
    expect(r.json).toMatchObject({ error: 'piscord_unavailable' });
    expect((await none.h.call('GET', '/api/v1/setup', { auth: bearer(t2) })).json).toMatchObject({
      piscord: false,
      piscordLink: { available: false, enabled: false, status: 'unavailable' },
    });
  });
});

const RELAY2 = 'relay-geheim-59-zwei';
const RELAY3 = 'relay-geheim-59-drei';
const RELAY_UNBEKANNT = 'relay-geheim-59-unbekannt';

function account(db: Db, fingerprint: string, steamId: string, name: string, relays: string[], linkedAt = T0) {
  db.insert(accounts)
    .values({
      fingerprint,
      steamId,
      steamName: name,
      token: `TOKEN-${name}-geheim`,
      expiresAt: T0 + 365 * 24 * 3_600_000,
      push: { geheim: 'PUSH' },
      status: 'active',
      pushIds: [],
      reminded: false,
      linkedAt,
    })
    .run();
  for (const relayId of relays) {
    db.insert(serverPlayers).values({ fingerprint, relayId, playerId: steamId, playerToken: '-1' }).run();
  }
}

async function autoHarness(minMs?: number) {
  const { h } = await apiHarness({ registered: true, autoServer: minMs ?? true });
  h.db.insert(servers).values({ relayId: RELAY2, name: 'Zweiter Server' }).run();
  h.db.insert(servers).values({ relayId: RELAY3, name: 'Dritter Server' }).run();
  // Bob früher gekoppelt, aber nur für den zweiten Server; Alice für den ersten und zweiten: Alice ist Haupt-Account
  account(h.db, 'fp:bob', BOB, 'Bob', [RELAY2], T0 - 1000);
  account(h.db, 'fp:alice', ALICE, 'Alice', [RELAY, RELAY2]);
  const alice = await operator(h, ALICE);
  const bob = await signIn(h, BOB);
  return { h, alice, bob };
}

const active = (h: Harness) => h.db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value;

async function report(h: Harness, token: string, steamId: string, relay: string, name = 'Gemeldet') {
  const r = await h.call('PUT', '/api/v1/team', {
    auth: bearer(token),
    body: { server: { relay, name }, members: [{ steamId, name: 'Ich' }] },
  });
  expect(r.status, r.text).toBe(200);
}

const autoOf = async (h: Harness, token: string) =>
  (await h.call('GET', '/api/v1/setup', { auth: bearer(token) })).json!.autoServer;

describe('RCP-0059 C: aktiver Server folgt dem Haupt-Account', () => {
  it('[AK Automatik] Meldung des Haupt-Accounts mit anderem Server: Wechsel über die Handwahl-Stelle, Haupt-Account bleibt', async () => {
    const { h, alice } = await autoHarness();
    expect(h.app.setup.accounts().find((a) => a.main)?.steamId).toBe(ALICE);
    await report(h, alice, ALICE, RELAY2, 'Zweiter Server');
    expect(active(h)).toBe(RELAY2);
    // auf dem zweiten Server wäre ohne Zutun Bob (früher gekoppelt) Haupt-Account; Alice bleibt es
    expect(h.app.setup.accounts().find((a) => a.main)?.steamId).toBe(ALICE);
    const auto = await autoOf(h, alice);
    expect(auto).toMatchObject({
      enabled: true,
      hint: null,
      last: { at: h.time.t, server: { name: 'Zweiter Server' } },
    });
    expect(h.logs).toEqual(
      expect.arrayContaining([
        expect.stringContaining('app: Automatik: aktiver Server Zweiter Server (folgt dem Haupt-Account)'),
        expect.stringMatching(/app: Automatik: Account #\d+ bleibt Haupt-Account/),
      ]),
    );
    const text = h.logs.join('\n');
    for (const s of [RELAY, RELAY2, ALICE, BOB]) expect(text, s).not.toContain(s);
  });

  it('[AK Bremse] höchstens ein Wechsel je 60 s; eine Meldung in der Pause wird danach neu geprüft', async () => {
    const { h, alice } = await autoHarness(150);
    await report(h, alice, ALICE, RELAY2);
    expect(active(h)).toBe(RELAY2);
    await report(h, alice, ALICE, RELAY);
    expect(active(h)).toBe(RELAY2);
    // die Pause läuft ab (Uhr des Harness), der Zeitgeber prüft die letzte Meldung erneut
    h.time.t += 200;
    await sleep(300);
    expect(active(h)).toBe(RELAY);
    // mit der Standardpause von 60 s
    const std = await autoHarness();
    await report(std.h, std.alice, ALICE, RELAY2);
    await report(std.h, std.alice, ALICE, RELAY);
    expect(active(std.h)).toBe(RELAY2);
    std.h.time.t += 61_000;
    await report(std.h, std.alice, ALICE, RELAY);
    expect(active(std.h)).toBe(RELAY);
  });

  it('[AK Automatik] andere Nutzer, fehlendes Spieler-Token, unbekannter Server: kein Wechsel, Hinweis für den Betreiber', async () => {
    const { h, alice, bob } = await autoHarness();
    // Bob ist nicht Haupt-Account: weder Wechsel noch Hinweis
    await report(h, bob, BOB, RELAY2);
    expect(active(h)).toBe(RELAY);
    expect((await autoOf(h, alice)).hint).toBeNull();
    // Alice hat für den dritten Server kein Spieler-Token
    await report(h, alice, ALICE, RELAY3, 'Dritter Server');
    expect(active(h)).toBe(RELAY);
    expect((await autoOf(h, alice)).hint).toEqual({ code: 'not_linked', server: 'Dritter Server', at: h.time.t });
    // unbekannter Server (nie gekoppelt): Name aus der Meldung
    await report(h, alice, ALICE, RELAY_UNBEKANNT, 'Neuer Server');
    expect((await autoOf(h, alice)).hint).toEqual({ code: 'unknown_server', server: 'Neuer Server', at: h.time.t });
    // wieder auf dem aktiven Server: Hinweis weg
    await report(h, alice, ALICE, RELAY);
    expect((await autoOf(h, alice)).hint).toBeNull();
    // abgelaufene Kopplung des Haupt-Accounts
    h.db.update(accounts).set({ status: 'expired' }).where(eq(accounts.fingerprint, 'fp:alice')).run();
    await report(h, alice, ALICE, RELAY2);
    expect(active(h)).toBe(RELAY);
    const text = h.logs.join('\n');
    for (const s of [RELAY2, RELAY3, RELAY_UNBEKANNT, ALICE]) expect(text, s).not.toContain(s);
  });

  it('[AK Automatik] aus: Handwahl gilt; nach einer Handwahl wartet die Automatik ihre Pause ab', async () => {
    const { h, alice } = await autoHarness();
    const off = await h.call('PUT', '/api/v1/setup/auto', { auth: bearer(alice), body: { enabled: false } });
    expect(off.json).toEqual({ result: 'auto', autoServer: { enabled: false, hint: null, last: null } });
    expect((await h.call('PUT', '/api/v1/setup/auto', { auth: bearer(alice), body: { enabled: 'nein' } })).status).toBe(
      400,
    );
    await report(h, alice, ALICE, RELAY2);
    expect(active(h)).toBe(RELAY);
    expect(h.db.select().from(rustState).where(eq(rustState.key, 'autoServer')).get()?.value).toBe('0');
    await h.call('PUT', '/api/v1/setup/auto', { auth: bearer(alice), body: { enabled: true } });
    // Handwahl auf den zweiten Server (Alice ausdrücklich Haupt-Account, sonst gälte dort Bob); eine Meldung gleich
    // danach wechselt nicht zurück
    const aliceId = h.app.setup.accounts().find((a) => a.steamId === ALICE)!.id;
    expect(h.app.setup.setMain(aliceId).code).toBe('main');
    const second = h.app.setup.servers().find((s) => s.name === 'Zweiter Server')!;
    const manual = await h.call('PUT', '/api/v1/setup/server', { auth: bearer(alice), body: { server: second.id } });
    expect(manual.status).toBe(200);
    expect(active(h)).toBe(RELAY2);
    await report(h, alice, ALICE, RELAY);
    expect(active(h)).toBe(RELAY2);
    h.time.t += 61_000;
    await report(h, alice, ALICE, RELAY);
    expect(active(h)).toBe(RELAY);
  });
});
