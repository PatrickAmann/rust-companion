// RCP-0002: Verhaltenstests für die Rust+-Account-Kopplung (Fakes für Chat, Auth, Push; echte SQLite). RCP-0057: die
// Kopplung läuft über die Einrichtung des Kerns (`app.setup`), `!rust link`/`unlink` antworten mit dem festen Satz.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp, SETUP_IN_APP } from '../packages/core/src/app.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { RustPlusError } from '../packages/core/src/rustplus/ports.js';
import type { PushNotification, RustPlusAuth, RustPlusPush } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const DAY = 86_400_000;
const T0 = Date.parse('2026-12-06T10:00:00Z');
const LOGIN_URL = 'https://companion-rust.facepunch.com/login-direct?returnUrl=LOGINMARKER';

const ALICE = 'aa:01';
const BOB = 'bb:02';
const DM_CHANNEL: Record<string, number> = { [ALICE]: 501, [BOB]: 502 };
const CHANNEL = 7;

// Konstruiert einen RustPlusError ohne Annahme über die Konstruktor-Signatur.
function rpError(code: 'CODE_INVALID' | 'UNAVAILABLE'): Error {
  const e = Object.create(RustPlusError.prototype) as Error & { code: string };
  e.message = code;
  e.name = 'RustPlusError';
  e.code = code;
  return e;
}

class FakeChat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  opened: string[] = [];
  names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob' };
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
    this.opened.push(fingerprint);
    return DM_CHANNEL[fingerprint]!;
  }
  memberName(fingerprint: string) {
    return this.names[fingerprint];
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

interface Grant {
  steamId: string;
  token: string;
  expiresAt: number;
}

class FakeAuth implements RustPlusAuth {
  exchanged: string[] = [];
  results = new Map<string, Grant | Error>();
  names = new Map<string, string | null>();
  loginUrl() {
    return LOGIN_URL;
  }
  async exchange(input: string) {
    this.exchanged.push(input);
    for (const [code, r] of this.results) {
      if (input.includes(code)) {
        if (r instanceof Error) throw r;
        return r;
      }
    }
    throw rpError('CODE_INVALID');
  }
  async steamName(steamId: string) {
    return this.names.get(steamId) ?? null;
  }
  async history() {
    return [];
  }
}

class FakePush implements RustPlusPush {
  registered: string[] = [];
  unregistered: { token: string; creds: unknown }[] = [];
  listening: {
    creds: unknown;
    opts: { persistentIds: string[] };
    onPush: (p: PushNotification) => void;
    stopped: number;
  }[] = [];
  hangRegister = false;
  hangListen = false;
  private n = 0;
  async register(token: string) {
    this.registered.push(token);
    if (this.hangRegister) return new Promise<never>(() => {});
    return { marker: `PUSHCRED-${++this.n}-${token}` };
  }
  async unregister(token: string, creds: unknown) {
    this.unregistered.push({ token, creds });
  }
  async listen(creds: unknown, opts: { persistentIds: string[] }, onPush: (p: PushNotification) => void) {
    const l = { creds, opts, onPush, stopped: 0 };
    this.listening.push(l);
    if (this.hangListen) return new Promise<never>(() => {});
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

const CODE_A = 'CODEALICEaaaaaaaaaaaaaaaa1';
const CODE_A2 = 'CODEALICEbbbbbbbbbbbbbbbb2';
const CODE_B = 'CODEBOBcccccccccccccccccc3';
const grantA = (over: Partial<Grant> = {}): Grant => ({
  steamId: '76561198000000001',
  token: 'TOKENSECRET-A',
  expiresAt: Date.parse('2026-12-20T12:00:00Z'),
  ...over,
});

function newDbFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0002-')), 'rc.sqlite');
}

async function boot(
  file: string,
  time: { t: number },
  logs: string[] = [],
  configure: (push: FakePush) => void = () => {},
) {
  const chat = new FakeChat();
  const auth = new FakeAuth();
  const push = new FakePush();
  configure(push);
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => time.t,
    log: (l: string) => logs.push(l),
    db: openDb(file),
    auth,
    push,
  } as never) as ReturnType<typeof createApp> & { tick(): Promise<void> };
  await app.start();
  return { chat, auth, push, app, logs, time, file };
}

async function setup() {
  const time = { t: T0 };
  const env = await boot(newDbFile(), time);
  env.auth.results.set(CODE_A, grantA());
  env.auth.names.set('76561198000000001', 'SteamAlice');
  env.auth.results.set(CODE_B, {
    steamId: '76561198000000002',
    token: 'TOKENSECRET-B',
    expiresAt: Date.parse('2026-12-21T12:00:00Z'),
  });
  env.auth.names.set('76561198000000002', 'SteamBob');
  return env;
}
type Env = Awaited<ReturnType<typeof setup>>;

async function reply(env: Pick<Env, 'chat'>, count: number, channelId: number) {
  await vi.waitFor(() => expect(env.chat.to(channelId).length).toBeGreaterThanOrEqual(count));
  await sleep(20);
  return env.chat.to(channelId);
}

/**
 * RCP-0057: gekoppelt wird über die Einrichtung des Kerns (`app.setup.link`, die API des Servers nutzt sie). `who`
 * steht für eine frühere Kopplung per `!rust link` eines Mitglieds (`owner`); `null`: wie über die App (ohne Besitzer).
 */
async function pair(env: Env, who: string | null = ALICE, code = CODE_A) {
  const r = await env.app.setup.link(code, who === null ? {} : { owner: who });
  await sleep(20);
  return r;
}
const idOf = (env: Env, steamId: string) => env.app.setup.accounts().find((a) => a.steamId === steamId)!.id;

async function accounts(env: Pick<Env, 'chat'>) {
  const before = env.chat.to(CHANNEL).length;
  env.chat.say('!rust accounts');
  return (await reply(env, before + 1, CHANNEL)).at(-1)!;
}

describe('RCP-0002/0057 gestrichene Befehle', () => {
  it.each(['!rust link', '  !RUST LINK  ', '!Rust Link bitte', '!rust unlink', '!rust main <@bb:02>'])(
    '[AK RCP-0057] %j im Kanal: fester Satz, kein Link, nichts geändert',
    async (text) => {
      const env = await setup();
      env.chat.say(text);
      const ch = await reply(env, 1, CHANNEL);
      expect(ch).toEqual([SETUP_IN_APP]);
      expect(env.chat.to(DM_CHANNEL[ALICE]!)).toHaveLength(0);
      expect(env.chat.sent.map((s) => s.content).join('\n')).not.toContain(LOGIN_URL);
    },
  );

  it('[AK RCP-0057] !rust link in einer DM: fester Satz dort, nichts im Kanal', async () => {
    const env = await setup();
    env.chat.say('!rust link', ALICE, true);
    const dm = await reply(env, 1, DM_CHANNEL[ALICE]!);
    expect(dm).toEqual([SETUP_IN_APP]);
    expect(env.chat.to(CHANNEL)).toHaveLength(0);
  });

  it.each([CODE_A, `https://app.playrust.com/x/y.html#code=${CODE_A}`, 'code=abc'])(
    '[AK RCP-0057] Code per DM %j wird nicht eingelöst: fester Satz',
    async (text) => {
      const env = await setup();
      env.chat.say(text, ALICE, true);
      const dm = await reply(env, 1, DM_CHANNEL[ALICE]!);
      expect(dm).toEqual([SETUP_IN_APP]);
      expect(env.auth.exchanged).toHaveLength(0);
      expect(env.push.registered).toHaveLength(0);
    },
  );
});

describe('RCP-0002 Kopplung (Kernlogik, über die Einrichtung)', () => {
  it('[AK Kopplung] Adresse mit #code= koppelt: Steam-Name, SteamID, gültig bis; register + listen', async () => {
    const env = await setup();
    const r = await pair(env, ALICE, `https://app.playrust.com/x/y.html#code=${CODE_A}`);
    expect(env.auth.exchanged).toHaveLength(1);
    expect(env.auth.exchanged[0]).toContain(CODE_A);
    expect(r).toMatchObject({
      code: 'linked',
      renewal: false,
      account: { steamName: 'SteamAlice', steamId: '76561198000000001', expiresAt: grantA().expiresAt },
    });
    expect(env.push.registered).toEqual(['TOKENSECRET-A']);
    expect(env.push.active()).toHaveLength(1);
    // die Einrichtung schreibt nichts in Piscord
    expect(env.chat.sent).toHaveLength(0);
  });

  it('[AK Kopplung] nur der Code genügt; ?code= in der Adresse auch', async () => {
    const env = await setup();
    expect((await pair(env, ALICE, CODE_A)).code).toBe('linked');
    const env2 = await setup();
    expect((await pair(env2, ALICE, `https://app.playrust.com/x.html?code=${CODE_A}`)).code).toBe('linked');
  });

  it('[AK Push] listen läuft mit den von register gelieferten Zugangsdaten', async () => {
    const env = await setup();
    await pair(env);
    const creds = env.push.active()[0]!.creds as { marker: string };
    expect(creds.marker).toContain('PUSHCRED-1');
  });

  it('[AK Fehler] CODE_INVALID: code_invalid, nichts gespeichert, kein register', async () => {
    const env = await setup();
    env.auth.results.set(CODE_A, rpError('CODE_INVALID'));
    expect((await pair(env)).code).toBe('code_invalid');
    expect(env.push.registered).toHaveLength(0);
    expect(env.push.listening).toHaveLength(0);
    expect(await accounts(env)).toContain('keine');
  });

  it('[AK Fehler] UNAVAILABLE: unavailable, nichts gespeichert', async () => {
    const env = await setup();
    env.auth.results.set(CODE_A, rpError('UNAVAILABLE'));
    expect((await pair(env)).code).toBe('unavailable');
    expect(env.push.registered).toHaveLength(0);
    expect(await accounts(env)).toContain('keine');
  });

  it('[AK Eindeutigkeit] mit Besitzer: SteamID gehört schon einem anderen Mitglied: conflict, kein register', async () => {
    const env = await setup();
    await pair(env, ALICE, CODE_A);
    env.auth.results.set(CODE_B, grantA({ token: 'TOKENSECRET-OTHER' }));
    expect((await pair(env, BOB, CODE_B)).code).toBe('conflict');
    expect(env.push.registered).toEqual(['TOKENSECRET-A']);
    const list = await accounts(env);
    expect(list).toContain('Alice');
    expect(list).not.toContain('Bob');
    expect(env.push.active()).toHaveLength(1);
  });

  it('[AK RCP-0057] ohne Besitzer (App): dieselbe SteamID erneuert die Kopplung des Mitglieds, Besitz bleibt', async () => {
    const env = await setup();
    await pair(env, ALICE, CODE_A);
    const id = idOf(env, '76561198000000001');
    env.auth.results.set(CODE_A2, grantA({ token: 'TOKENSECRET-A2', expiresAt: Date.parse('2027-01-01T12:00:00Z') }));
    const r = await pair(env, null, CODE_A2);
    expect(r).toMatchObject({ code: 'linked', renewal: true, account: { id, via: 'piscord' } });
    const list = await accounts(env);
    expect(list).toContain('Alice: SteamAlice, gültig bis 01.01.2027');
  });

  it('[AK Erneuerung] erneutes Koppeln ersetzt die alte Kopplung (alter Push gestoppt und abgemeldet), Kennung bleibt', async () => {
    const env = await setup();
    await pair(env, ALICE, CODE_A);
    const id = idOf(env, '76561198000000001');
    const oldCreds = env.push.listening[0]!.creds;
    env.auth.results.set(CODE_A2, grantA({ token: 'TOKENSECRET-A2', expiresAt: Date.parse('2027-01-01T12:00:00Z') }));
    const r = await pair(env, ALICE, CODE_A2);
    expect(r).toMatchObject({
      code: 'linked',
      renewal: true,
      account: { id, expiresAt: Date.parse('2027-01-01T12:00:00Z') },
    });
    expect(env.push.listening[0]!.stopped).toBeGreaterThanOrEqual(1);
    expect(env.push.unregistered).toEqual([{ token: 'TOKENSECRET-A', creds: oldCreds }]);
    expect(env.push.registered).toEqual(['TOKENSECRET-A', 'TOKENSECRET-A2']);
    expect(env.push.active()).toHaveLength(1);
    const list = await accounts(env);
    expect(list.split('\n').filter((l) => l.includes('SteamAlice'))).toHaveLength(1);
    expect(list).toContain('01.01.2027');
    expect(list).not.toContain('20.12.2026');
  });
});

describe('RCP-0002 Entkoppeln und accounts', () => {
  it('[AK unlink] entfernt die Kopplung, meldet ab, stoppt listen', async () => {
    const env = await setup();
    await pair(env);
    const creds = env.push.listening[0]!.creds;
    const r = await env.app.setup.unlink(idOf(env, '76561198000000001'));
    expect(r).toEqual({ code: 'unlinked', steamName: 'SteamAlice', unregistered: true });
    expect(env.push.unregistered).toEqual([{ token: 'TOKENSECRET-A', creds }]);
    expect(env.push.active()).toHaveLength(0);
    expect(await accounts(env)).toContain('keine');
  });

  it('[AK unlink] unbekannte Kennung: not_found, kein unregister', async () => {
    const env = await setup();
    expect((await env.app.setup.unlink(42)).code).toBe('not_found');
    expect(env.push.unregistered).toHaveLength(0);
  });

  it('[AK unlink] entfernt nur die gewählte Kopplung', async () => {
    const env = await setup();
    await pair(env, ALICE, CODE_A);
    await pair(env, BOB, CODE_B);
    await env.app.setup.unlink(idOf(env, '76561198000000002'));
    const list = await accounts(env);
    expect(list).toContain('SteamAlice');
    expect(list).not.toContain('SteamBob');
  });

  it('[AK accounts] eine Zeile je Kopplung mit Piscord-Name, Steam-Name, gültig bis; ohne Geheimnisse (textgleich)', async () => {
    const env = await setup();
    await pair(env, ALICE, CODE_A);
    await pair(env, BOB, CODE_B);
    const list = await accounts(env);
    expect(list.split('\n')).toEqual([
      'Alice: SteamAlice, gültig bis 20.12.2026',
      'Bob: SteamBob, gültig bis 21.12.2026',
    ]);
    expect(list).not.toContain('TOKENSECRET');
    expect(list).not.toContain('PUSHCRED');
    expect(list).not.toContain(CODE_A);
  });

  it('[AK RCP-0057] über die App gekoppelt: Zeile „über die App“, kein Besitzer im Text', async () => {
    const env = await setup();
    await pair(env, null, CODE_A);
    expect(await accounts(env)).toBe('über die App: SteamAlice, gültig bis 20.12.2026');
    expect(env.app.setup.accounts()[0]).toMatchObject({ via: 'app', steamName: 'SteamAlice' });
  });

  it('[AK accounts] ohne Kopplung: "keine"', async () => {
    const env = await setup();
    expect(await accounts(env)).toContain('keine');
  });
});

describe('RCP-0002 Ablauf (tick)', () => {
  it('[AK Erinnerung] 3 Tage vor Ablauf genau eine DM mit Ablaufdatum und dem Weg über die App', async () => {
    const env = await setup();
    await pair(env);
    const dmCh = DM_CHANNEL[ALICE]!;
    const base = env.chat.to(dmCh).length;
    env.time.t = grantA().expiresAt - 4 * DAY;
    await env.app.tick();
    expect(env.chat.to(dmCh)).toHaveLength(base);
    env.time.t = grantA().expiresAt - 3 * DAY + 60_000;
    await env.app.tick();
    await env.app.tick();
    const dms = env.chat.to(dmCh);
    expect(dms).toHaveLength(base + 1);
    expect(dms.at(-1)).toContain('20.12.2026');
    expect(dms.at(-1)).toContain('in der App');
    expect(dms.at(-1)).not.toContain(LOGIN_URL);
    env.time.t += DAY;
    await env.app.tick();
    expect(env.chat.to(dmCh)).toHaveLength(base + 1);
  });

  it('[AK RCP-0057] über die App gekoppelt: keine Erinnerung und keine Ablauf-DM (zeigt die App des Betreibers)', async () => {
    const env = await setup();
    await pair(env, null, CODE_A);
    env.time.t = grantA().expiresAt - 3 * DAY + 60_000;
    await env.app.tick();
    env.time.t = grantA().expiresAt + 60_000;
    await env.app.tick();
    expect(env.chat.sent).toHaveLength(0);
    expect(env.chat.opened).toHaveLength(0);
    expect(env.app.setup.accounts()[0]!.status).toBe('expired');
    expect(env.push.active()).toHaveLength(0);
  });

  it('[AK Ablauf] nach Ablauf: einmal DM "abgelaufen", listen gestoppt, accounts zeigt "abgelaufen"', async () => {
    const env = await setup();
    await pair(env);
    const dmCh = DM_CHANNEL[ALICE]!;
    env.time.t = grantA().expiresAt + 60_000;
    await env.app.tick();
    await env.app.tick();
    const expired = env.chat.to(dmCh).filter((m) => m.includes('abgelaufen'));
    expect(expired).toHaveLength(1);
    expect(expired[0]).toContain('in der App');
    expect(env.push.active()).toHaveLength(0);
    const list = await accounts(env);
    expect(list).toContain('SteamAlice');
    expect(list).toContain('abgelaufen');
    expect(list).not.toContain('gültig bis');
  });

  it('[AK Ablauf] aktive Kopplung weit vor Ablauf: tick tut nichts', async () => {
    const env = await setup();
    await pair(env);
    const n = env.chat.sent.length;
    env.time.t += DAY;
    await env.app.tick();
    expect(env.chat.sent).toHaveLength(n);
    expect(env.push.active()).toHaveLength(1);
  });
});

describe('RCP-0002 Neustart', () => {
  it('[AK Neustart] Kopplungen bleiben; listen für alle aktiven Kopplungen, nicht für abgelaufene', async () => {
    const env = await setup();
    await pair(env, ALICE, CODE_A);
    await pair(env, BOB, CODE_B);
    const credsB = env.push.listening[1]!.creds;
    // Alice läuft ab (20.12.), Bob (21.12.) noch nicht
    env.time.t = Date.parse('2026-12-20T18:00:00Z');
    await env.app.tick();
    await env.app.stop();

    const again = await boot(env.file, env.time);
    expect(again.push.listening.map((l) => l.creds)).toEqual([credsB]);
    const list = await accounts(again);
    expect(list).toContain('SteamAlice');
    expect(list).toContain('abgelaufen');
    expect(list).toContain('SteamBob');
    expect(list).toContain('gültig bis 21.12.2026');
  });
});

describe('RCP-0002 Geheimnisse', () => {
  it('[AK Geheimnisse] weder Log noch Chat-Nachrichten enthalten Token, Code, Push-Zugangsdaten oder SteamIDs', async () => {
    const env = await setup();
    await pair(env, ALICE, `https://app.playrust.com/x.html#code=${CODE_A}`);
    await pair(env, null, CODE_B);
    env.auth.results.set(CODE_A2, rpError('UNAVAILABLE'));
    await pair(env, ALICE, CODE_A2);
    env.chat.say('!rust accounts');
    env.time.t = grantA().expiresAt + 60_000;
    await env.app.tick();
    await sleep(50);
    await env.app.stop();
    await boot(env.file, env.time, env.logs);
    const log = env.logs.join('\n');
    const chatText = env.chat.sent.map((s) => s.content).join('\n');
    for (const secret of ['TOKENSECRET', 'PUSHCRED', CODE_A, CODE_A2, CODE_B]) {
      expect(log).not.toContain(secret);
      expect(chatText).not.toContain(secret);
    }
    // RCP-0057: SteamIDs nie im Log
    expect(log).not.toContain('76561198000000001');
    expect(log).not.toContain('76561198000000002');
    expect(log).toMatch(/rustplus: /);
  });
});

describe('RCP-0002 Nicht-Befehle', () => {
  it.each(['hallo', 'kurz', 'das ist ein ganz normaler satz mit leerzeichen', '!rust linkx', 'bitte !rust link'])(
    '[AK keine Auslösung] DM %j löst nichts aus',
    async (text) => {
      const env = await setup();
      env.chat.say(text, ALICE, true);
      await sleep(50);
      expect(env.chat.sent).toHaveLength(0);
      expect(env.auth.exchanged).toHaveLength(0);
      expect(env.push.registered).toHaveLength(0);
    },
  );

  it('[AK keine Auslösung] ein Code im Kanal (keine DM) wird nicht eingelöst', async () => {
    const env = await setup();
    env.chat.say(CODE_A, ALICE, false);
    await sleep(50);
    expect(env.auth.exchanged).toHaveLength(0);
    expect(env.chat.sent).toHaveLength(0);
  });
});

const pushMsg = (id: string): PushNotification => ({ id, channel: 'c', title: 't', message: 'm', body: {} });

describe('RCP-0002 Fix-Runde: hängende Ports', () => {
  it('[AK hängender Port] hängendes register blockiert weder Befehle noch die Einrichtung', async () => {
    const env = await setup();
    env.push.hangRegister = true;
    void pair(env, ALICE, CODE_A);
    await sleep(30);
    env.chat.say('!rust accounts', BOB);
    const ch = await reply(env, 1, CHANNEL);
    expect(ch.at(-1)).toContain('keine');
    expect(env.app.setup.accounts()).toEqual([]);
    expect((await env.app.setup.unlink(1)).code).toBe('not_found');
  });

  it('[AK hängender Port] hängendes listen beim Koppeln blockiert keine Befehle', async () => {
    const env = await setup();
    env.push.hangListen = true;
    void pair(env, ALICE, CODE_A);
    await vi.waitFor(() => expect(env.push.listening).toHaveLength(1));
    env.chat.say('!rust accounts', BOB);
    const ch = await reply(env, 1, CHANNEL);
    expect(ch.at(-1)).toBeTruthy();
    expect((await pair(env, BOB, CODE_B)).code).toBe('linked');
  });

  it('[AK hängender Port] hängendes listen beim Start blockiert keine Befehle', async () => {
    const env = await setup();
    await pair(env);
    await env.app.stop();
    const again = await boot(env.file, env.time, [], (p) => {
      p.hangListen = true;
    });
    await vi.waitFor(() => expect(again.push.listening).toHaveLength(1));
    const list = await accounts(again);
    expect(list).toContain('SteamAlice');
  });
});

describe('RCP-0002 Fix-Runde: Push-IDs', () => {
  it('[AK Push-IDs] gespeicherte IDs gehen nach Neustart als persistentIds an listen', async () => {
    const env = await setup();
    await pair(env);
    expect(env.push.listening[0]!.opts.persistentIds).toEqual([]);
    env.push.listening[0]!.onPush(pushMsg('id-1'));
    env.push.listening[0]!.onPush(pushMsg('id-2'));
    await sleep(50);
    await env.app.stop();
    const again = await boot(env.file, env.time);
    expect(again.push.listening).toHaveLength(1);
    expect([...again.push.listening[0]!.opts.persistentIds].sort()).toEqual(['id-1', 'id-2']);
  });

  it('[AK Push-IDs] höchstens die letzten 200 IDs werden gespeichert', async () => {
    const env = await setup();
    await pair(env);
    const l = env.push.listening[0]!;
    for (let i = 1; i <= 250; i++) l.onPush(pushMsg(`pid-${i}`));
    await sleep(100);
    await env.app.stop();
    const again = await boot(env.file, env.time);
    const ids = again.push.listening[0]!.opts.persistentIds;
    expect(ids).toHaveLength(200);
    expect(ids).toContain('pid-250');
    expect(ids).toContain('pid-51');
    expect(ids).not.toContain('pid-50');
    expect(ids).not.toContain('pid-1');
  });
});

describe('RCP-0002 Fix-Runde: Start mit abgelaufener Kopplung', () => {
  it('[AK Start] schon abgelaufene Kopplung: kein listen, "abgelaufen", einmal DM, ohne tick()', async () => {
    const env = await setup();
    await pair(env);
    await env.app.stop();
    env.time.t = grantA().expiresAt + 60_000;
    const again = await boot(env.file, env.time);
    expect(again.push.listening).toHaveLength(0);
    await vi.waitFor(() =>
      expect(again.chat.to(DM_CHANNEL[ALICE]!).filter((m) => m.includes('abgelaufen'))).toHaveLength(1),
    );
    const list = await accounts(again);
    expect(list).toContain('abgelaufen');
    await sleep(30);
    expect(again.chat.to(DM_CHANNEL[ALICE]!).filter((m) => m.includes('abgelaufen'))).toHaveLength(1);
    await again.app.tick();
    expect(again.chat.to(DM_CHANNEL[ALICE]!).filter((m) => m.includes('abgelaufen'))).toHaveLength(1);
  });
});

describe('RCP-0002 Fix-Runde: Code-Format', () => {
  it.each([
    'code=abc',
    'https://app.playrust.com/x.html#code=tooshort',
    'https://app.playrust.com/x.html?code=abc_def-123',
  ])('[AK Code-Format] falsches Format %j: code_invalid ohne exchange', async (text) => {
    const env = await setup();
    expect((await pair(env, ALICE, text)).code).toBe('code_invalid');
    expect(env.auth.exchanged).toHaveLength(0);
    expect(env.push.registered).toHaveLength(0);
  });
});
