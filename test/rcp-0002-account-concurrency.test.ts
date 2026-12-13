// RCP-0002 Fix-Runde 2: Nebenläufigkeit und stop() (Fakes für Chat, Auth, Push; echte SQLite). RCP-0057: gekoppelt
// wird über die Einrichtung des Kerns; die Reihenfolge je Mitglied entfällt mit `!rust link`/`unlink`.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import type { PushNotification, RustPlusAuth, RustPlusPush } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.parse('2026-12-06T10:00:00Z');
const LOGIN_URL = 'https://companion-rust.facepunch.com/login-direct?returnUrl=LOGINMARKER';
const EXP = Date.parse('2026-12-20T12:00:00Z');
const ALICE = 'aa:01';
const BOB = 'bb:02';
const DM_CHANNEL: Record<string, number> = { [ALICE]: 501, [BOB]: 502 };
const CHANNEL = 7;
const STEAM_A = '76561198000000001';
const STEAM_B = '76561198000000002';
const CODE_A = 'CODEALICEaaaaaaaaaaaaaaaa1';
const CODE_B = 'CODEBOBcccccccccccccccccc3';
const CODE_B_SAME = 'CODEBOBSAMEdddddddddddddd4';

class FakeChat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async upload(): Promise<string> {
    return 'upload';
  }
  async edit(): Promise<void> {}
  async delete(): Promise<void> {}
  async openDm(fingerprint: string) {
    return DM_CHANNEL[fingerprint]!;
  }
  memberName(fingerprint: string) {
    return fingerprint === ALICE ? 'Alice' : fingerprint === BOB ? 'Bob' : undefined;
  }
  channels() {
    return [];
  }
  memberRole() {
    return undefined;
  }
  onChannels() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onStatus() {}
  say(content: string, author = ALICE, dm = false) {
    const channelId = dm ? DM_CHANNEL[author]! : CHANNEL;
    for (const cb of this.msgCbs) cb({ channelId, messageId: this.id++, author, content, dm } as ChatMessage);
  }
  to(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId).map((s) => s.content);
  }
}

const hang = () => new Promise<never>(() => {});

class FakeAuth implements RustPlusAuth {
  grants = new Map<string, { steamId: string; token: string; expiresAt: number }>();
  hangExchange = new Set<string>(); // Codes
  hangSteamName = new Set<string>(); // SteamIDs
  loginUrl() {
    return LOGIN_URL;
  }
  async exchange(input: string) {
    for (const [code, g] of this.grants) {
      if (input.includes(code)) {
        if (this.hangExchange.has(code)) return hang();
        return g;
      }
    }
    throw new Error('unknown code');
  }
  async steamName(steamId: string) {
    if (this.hangSteamName.has(steamId)) return hang();
    return steamId === STEAM_A ? 'SteamAlice' : 'SteamBob';
  }
  async history() {
    return [];
  }
}

class FakePush implements RustPlusPush {
  registered: string[] = [];
  unregistered: { token: string; creds: unknown }[] = [];
  listening: { creds: unknown; stopped: number }[] = [];
  hangUnregister = false;
  hangRegisterTokens = new Set<string>();
  registerDelay: Record<string, number> = {};
  private n = 0;
  async register(token: string) {
    this.registered.push(token);
    if (this.hangRegisterTokens.has(token)) return hang();
    const d = this.registerDelay[token];
    if (d) await sleep(d);
    return { marker: `PUSHCRED-${++this.n}-${token}` };
  }
  async unregister(token: string, creds: unknown) {
    this.unregistered.push({ token, creds });
    if (this.hangUnregister) return hang();
  }
  async listen(creds: unknown, _o: { persistentIds: string[] }, _p: (p: PushNotification) => void) {
    const l = { creds, stopped: 0 };
    this.listening.push(l);
    return {
      stop: async () => {
        l.stopped++;
      },
    };
  }
  active() {
    return this.listening.filter((l) => l.stopped === 0);
  }
}

async function boot(file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0002c-')), 'rc.sqlite')) {
  const chat = new FakeChat();
  const auth = new FakeAuth();
  const push = new FakePush();
  auth.grants.set(CODE_A, { steamId: STEAM_A, token: 'TOKENSECRET-A', expiresAt: EXP });
  auth.grants.set(CODE_B, { steamId: STEAM_B, token: 'TOKENSECRET-B', expiresAt: EXP });
  auth.grants.set(CODE_B_SAME, { steamId: STEAM_A, token: 'TOKENSECRET-B2', expiresAt: EXP });
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => T0,
    log: () => {},
    db: openDb(file),
    auth,
    push,
  } as never);
  await app.start();
  return { chat, auth, push, app };
}
type Env = Awaited<ReturnType<typeof boot>>;

async function reply(env: Pick<Env, 'chat'>, count: number, channelId: number) {
  await vi.waitFor(() => expect(env.chat.to(channelId).length).toBeGreaterThanOrEqual(count));
  await sleep(20);
  return env.chat.to(channelId);
}

/** RCP-0057: Kopplung über die Einrichtung des Kerns (`owner` wie früher `!rust link` des Mitglieds) */
function pair(env: Env, who: string | null, code: string) {
  return env.app.setup.link(code, who === null ? {} : { owner: who });
}

async function accounts(env: Env) {
  const before = env.chat.to(CHANNEL).length;
  env.chat.say('!rust accounts', BOB);
  return (await reply(env, before + 1, CHANNEL)).at(-1)!;
}

async function otherMemberUnblocked(env: Env) {
  // Befehle in Piscord (ohne Port) und eine Kopplung eines anderen Accounts laufen trotz hängendem Port weiter
  await accounts(env);
  expect((await pair(env, BOB, CODE_B)).code).toBe('linked');
}

describe('RCP-0002 Runde 2: hängende Ports blockieren andere nicht', () => {
  it('[AK hängender Port] hängendes exchange einer Kopplung blockiert accounts und andere Kopplungen nicht', async () => {
    const env = await boot();
    env.auth.hangExchange.add(CODE_A);
    void pair(env, ALICE, CODE_A);
    await sleep(30);
    await otherMemberUnblocked(env);
  });

  it('[AK hängender Port] hängendes unregister (Entkoppeln) blockiert Befehle und Kopplungen nicht', async () => {
    const env = await boot();
    await pair(env, ALICE, CODE_A);
    env.push.hangUnregister = true;
    const id = env.app.setup.accounts()[0]!.id;
    void env.app.setup.unlink(id);
    await vi.waitFor(() => expect(env.push.unregistered).toHaveLength(1));
    await otherMemberUnblocked(env);
  });

  it('[AK hängender Port] hängendes steamName blockiert andere nicht', async () => {
    const env = await boot();
    env.auth.hangSteamName.add(STEAM_A);
    void pair(env, ALICE, CODE_A);
    await sleep(30);
    await otherMemberUnblocked(env);
    expect(env.app.setup.accounts().map((a) => a.steamId)).toEqual([STEAM_B]);
  });
});

describe('RCP-0002 Runde 2: SteamID-Besitz unter Gleichzeitigkeit', () => {
  it('[AK SteamID einmalig] zwei Besitzer lösen gleichzeitig Codes für dieselbe SteamID ein: genau einer gekoppelt', async () => {
    const env = await boot();
    env.push.registerDelay['TOKENSECRET-A'] = 150;
    env.push.registerDelay['TOKENSECRET-B2'] = 150;
    const [a, b] = await Promise.all([pair(env, ALICE, CODE_A), pair(env, BOB, CODE_B_SAME)]);
    await sleep(50);
    const aOk = a.code === 'linked';
    const bOk = b.code === 'linked';
    expect(aOk !== bOk).toBe(true);
    expect((aOk ? b : a).code).toBe('conflict');

    const list = await accounts(env);
    expect(list.split('\n').filter((l) => l.includes('SteamAlice'))).toHaveLength(1);
    expect(list).toContain(aOk ? 'Alice' : 'Bob');
    // Push: höchstens ein aktiver Empfänger, überzählige Zugangsdaten abgemeldet
    expect(env.push.active().length).toBeLessThanOrEqual(1);
    expect(env.push.registered.length - env.push.unregistered.length).toBe(1);
    const regTokens = new Set(env.push.registered);
    for (const u of env.push.unregistered) expect(regTokens.has(u.token)).toBe(true);
  });

  it('[AK RCP-0057] gleichzeitig zweimal derselbe Account über die App: eine Zeile, überzählige Zugangsdaten abgemeldet', async () => {
    const env = await boot();
    env.push.registerDelay['TOKENSECRET-A'] = 150;
    env.push.registerDelay['TOKENSECRET-B2'] = 150;
    const [a, b] = await Promise.all([pair(env, null, CODE_A), pair(env, null, CODE_B_SAME)]);
    await sleep(50);
    expect([a.code, b.code]).toEqual(['linked', 'linked']);
    expect(env.app.setup.accounts()).toHaveLength(1);
    expect(env.push.active()).toHaveLength(1);
    expect(env.push.registered.length - env.push.unregistered.length).toBe(1);
  });
});

describe('RCP-0002 Runde 2: stop()', () => {
  it('[AK stop wartet] laufende Kopplung (register löst nach 100 ms auf) wird abgewartet und gespeichert', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0002c-')), 'rc.sqlite');
    const env = await boot(file);
    env.push.registerDelay['TOKENSECRET-A'] = 100;
    void pair(env, ALICE, CODE_A);
    await vi.waitFor(() => expect(env.push.registered).toHaveLength(1));
    await env.app.stop();
    const again = await boot(file);
    expect(await accounts(again)).toContain('SteamAlice');
    expect(again.push.listening.length).toBe(1);
  });

  it('[AK stop wartet] hängende Kopplung: stop() kehrt nach höchstens ~5 s zurück; danach keine Antworten mehr', async () => {
    const env = await boot();
    env.push.hangRegisterTokens.add('TOKENSECRET-A');
    void pair(env, ALICE, CODE_A);
    await vi.waitFor(() => expect(env.push.registered).toHaveLength(1));
    const t = Date.now();
    await env.app.stop();
    expect(Date.now() - t).toBeLessThan(7000);
    const n = env.chat.sent.length;
    env.chat.say('!rust accounts', BOB);
    env.chat.say('!rust link', BOB);
    await sleep(100);
    expect(env.chat.sent).toHaveLength(n);
  }, 20_000);

  it('[AK stop wartet] nach stop() werden neue Befehle nicht mehr beantwortet', async () => {
    const env = await boot();
    await env.app.stop();
    const n = env.chat.sent.length;
    env.chat.say('!rust accounts', BOB);
    env.chat.say(CODE_A, ALICE, true);
    await sleep(100);
    expect(env.chat.sent).toHaveLength(n);
    expect(env.push.registered).toHaveLength(0);
  });
});
