// RCP-0002 Fix-Runde 2: Nebenläufigkeit, Reihenfolge je Mitglied, stop() (Fakes für Chat, Auth, Push; echte SQLite)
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
const EXP = Date.parse('2026-12-20T12:00:00Z');
const LOGIN_URL = 'https://companion-rust.facepunch.com/login-direct?returnUrl=LOGINMARKER';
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

async function pair(env: Env, who: string, code: string) {
  const ch = DM_CHANNEL[who]!;
  const before = env.chat.to(ch).length;
  env.chat.say(code, who, true);
  return (await reply(env, before + 1, ch)).at(-1)!;
}

async function accounts(env: Env) {
  const before = env.chat.to(CHANNEL).length;
  env.chat.say('!rust accounts', BOB);
  return (await reply(env, before + 1, CHANNEL)).at(-1)!;
}

async function otherMemberUnblocked(env: Env) {
  // Bob: accounts (ohne Port) und link (DM) müssen trotz hängendem Port von Alice antworten.
  const before = env.chat.to(CHANNEL).length;
  env.chat.say('!rust accounts', BOB);
  await reply(env, before + 1, CHANNEL);
  const dmBefore = env.chat.to(DM_CHANNEL[BOB]!).length;
  env.chat.say('!rust link', BOB);
  const dm = await reply(env, dmBefore + 1, DM_CHANNEL[BOB]!);
  expect(dm.at(-1)).toContain(LOGIN_URL);
}

describe('RCP-0002 Runde 2: hängende Ports blockieren andere Mitglieder nicht', () => {
  it('[AK hängender Port] hängendes exchange eines Mitglieds blockiert accounts/link eines anderen', async () => {
    const env = await boot();
    env.auth.hangExchange.add(CODE_A);
    env.chat.say(CODE_A, ALICE, true);
    await sleep(30);
    await otherMemberUnblocked(env);
  });

  it('[AK hängender Port] hängendes unregister (unlink) blockiert Befehle anderer Mitglieder nicht', async () => {
    const env = await boot();
    await pair(env, ALICE, CODE_A);
    env.push.hangUnregister = true;
    env.chat.say('!rust unlink', ALICE);
    await vi.waitFor(() => expect(env.push.unregistered).toHaveLength(1));
    await otherMemberUnblocked(env);
  });

  it('[AK hängender Port] hängendes steamName blockiert andere Mitglieder nicht', async () => {
    const env = await boot();
    env.auth.hangSteamName.add(STEAM_A);
    env.chat.say(CODE_A, ALICE, true);
    await sleep(30);
    await otherMemberUnblocked(env);
    // auch eine komplette Kopplung eines anderen Mitglieds läuft durch
    const msg = await pair(env, BOB, CODE_B);
    expect(msg).toContain(STEAM_B);
  });
});

describe('RCP-0002 Runde 2: Reihenfolge je Mitglied', () => {
  it('[AK Reihenfolge] Code, dann gleich !rust unlink: erst koppeln, dann entkoppeln', async () => {
    const env = await boot();
    env.push.registerDelay['TOKENSECRET-A'] = 150;
    env.chat.say(CODE_A, ALICE, true);
    await sleep(10);
    env.chat.say('!rust unlink', ALICE);
    await vi.waitFor(() => expect(env.push.unregistered).toHaveLength(1));
    await sleep(100);
    expect(env.push.registered).toEqual(['TOKENSECRET-A']);
    expect(env.push.active()).toHaveLength(0);
    expect(await accounts(env)).toContain('keine');
  });
});

describe('RCP-0002 Runde 2: SteamID-Besitz unter Gleichzeitigkeit', () => {
  it('[AK SteamID einmalig] zwei Mitglieder lösen gleichzeitig Codes für dieselbe SteamID ein: genau eines gekoppelt', async () => {
    const env = await boot();
    env.push.registerDelay['TOKENSECRET-A'] = 150;
    env.push.registerDelay['TOKENSECRET-B2'] = 150;
    env.chat.say(CODE_A, ALICE, true);
    env.chat.say(CODE_B_SAME, BOB, true);
    await vi.waitFor(() => {
      expect(env.chat.to(DM_CHANNEL[ALICE]!).length).toBeGreaterThanOrEqual(1);
      expect(env.chat.to(DM_CHANNEL[BOB]!).length).toBeGreaterThanOrEqual(1);
    });
    await sleep(100);
    const a = env.chat.to(DM_CHANNEL[ALICE]!).join('\n');
    const b = env.chat.to(DM_CHANNEL[BOB]!).join('\n');
    const aOk = !a.includes('bereits');
    const bOk = !b.includes('bereits');
    expect(aOk !== bOk).toBe(true);
    expect(aOk ? b : a).toContain('bereits');

    const list = await accounts(env);
    expect(list.split('\n').filter((l) => l.includes('SteamAlice'))).toHaveLength(1);
    expect(list).toContain(aOk ? 'Alice' : 'Bob');
    // Push: höchstens ein aktiver Empfänger, überzählige Zugangsdaten abgemeldet
    expect(env.push.active().length).toBeLessThanOrEqual(1);
    expect(env.push.registered.length - env.push.unregistered.length).toBe(1);
    const regTokens = new Set(env.push.registered);
    for (const u of env.push.unregistered) expect(regTokens.has(u.token)).toBe(true);
  });
});

describe('RCP-0002 Runde 2: stop()', () => {
  it('[AK stop wartet] laufende Kopplung (register löst nach 100 ms auf) wird abgewartet und gespeichert', async () => {
    const file = path.join(mkdtempSync(path.join(tmpdir(), 'rc-0002c-')), 'rc.sqlite');
    const env = await boot(file);
    env.push.registerDelay['TOKENSECRET-A'] = 100;
    env.chat.say(CODE_A, ALICE, true);
    await vi.waitFor(() => expect(env.push.registered).toHaveLength(1));
    await env.app.stop();
    const again = await boot(file);
    expect(await accounts(again)).toContain('SteamAlice');
    expect(again.push.listening.length).toBe(1);
  });

  it('[AK stop wartet] hängende Kopplung: stop() kehrt nach höchstens ~5 s zurück; danach keine Antworten mehr', async () => {
    const env = await boot();
    env.push.hangRegisterTokens.add('TOKENSECRET-A');
    env.chat.say(CODE_A, ALICE, true);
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
