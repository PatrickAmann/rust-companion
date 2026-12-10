// RCP-0017-hilfe: Verhaltenstests für `!rust help` (Einheit helpCards/helpText aus src/help.ts und App-Ebene).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { Battlemetrics } from '../packages/core/src/battlemetrics/ports.js';
import type { ChannelRole } from '../packages/core/src/channels.js';
import type { Card, ChatChannel, ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import { helpCards, helpText } from '../packages/core/src/help.js';
import type { RustPlusAuth, RustPlusPush } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.parse('2026-12-07T10:00:00Z');
const ROLES: ChannelRole[] = ['info', 'alarme', 'events', 'geraete', 'team'];
type Chans = { role: ChannelRole; name: string | undefined }[];

const allMissing: Chans = ROLES.map((role) => ({ role, name: undefined }));
const allSet: Chans = ROLES.map((role) => ({ role, name: `kanal-${role}` }));
const mixed: Chans = ROLES.map((role) => ({
  role,
  name: role === 'alarme' || role === 'team' ? undefined : `ch-${role}`,
}));

const GROUPS = ['Kopplung', 'Server', 'Battlemetrics', 'Geräte', 'Alarm', 'Einrichtung', 'Kanäle'];
/** Gruppe, Befehl, Admin-Markierung (null = nicht geprüft, Spec dort uneindeutig) */
const COMMANDS: [string, string, boolean | null][] = [
  ['Kopplung', '!rust link', false],
  ['Kopplung', '!rust unlink', false],
  ['Kopplung', '!rust accounts', false],
  ['Server', '!rust status', false],
  ['Server', '!rust server', false],
  ['Server', '!rust karte', false],
  ['Server', '!time', false],
  ['Server', '!rust server use <n>', true],
  ['Server', '!rust main @Mitglied', true],
  ['Battlemetrics', '!rust bm [<id|url>]', null],
  ['Battlemetrics', '!rust players', false],
  ['Battlemetrics', '!rust track <nr|url> [<Gruppe>]', false],
  ['Battlemetrics', '!rust untrack <nr|url>|<Gruppe> alle', false],
  ['Battlemetrics', '!rust tracked', false],
  ['Geräte', '!rust geraete', false],
  ['Geräte', '!rust geraet <n> name <Name>', true],
  ['Geräte', '!rust geraet <n> entfernen', true],
  ['Alarm', '!rust alarm test', true],
  ['Einrichtung', '!rust setup [<rolle> …]', true],
  ['Einrichtung', '!rust help', false],
];
const BM_SENTENCE = 'Battlemetrics ist nicht eingerichtet (RC_BM_TOKEN fehlt).';

const cardText = (cards: Card[]) =>
  cards
    .map((c) =>
      [c.title, c.text ?? '', ...(c.fields ?? []).flatMap((f) => [f.name, f.value]), c.footer ?? ''].join('\n'),
    )
    .join('\n');
const linesOf = (s: string) => s.split('\n');
const cmdLine = (text: string, cmd: string) => linesOf(text).filter((l) => l.includes(`\`${cmd}\``));
const cmdLinesAll = (text: string) => linesOf(text).filter((l) => /^\s*[-*•]?\s*`!(?:rust|time)[^`]*`/.test(l));
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- Einheit ----------

describe.each([
  ['helpCards', (o: Parameters<typeof helpCards>[0]) => cardText(helpCards(o))],
  ['helpText', (o: Parameters<typeof helpText>[0]) => helpText(o)],
])('RCP-0017 Einheit %s', (_name, render) => {
  it('[AK Übersicht] mit BM: jeder Befehl genau einmal mit Beschreibung', () => {
    const t = render({ bm: true, channels: allSet });
    for (const [, cmd] of COMMANDS) {
      const l = cmdLine(t, cmd);
      expect(l, cmd).toHaveLength(1);
      expect(l[0]).toMatch(new RegExp(`\`${esc(cmd)}\` – \\S`));
    }
    expect(cmdLinesAll(t)).toHaveLength(COMMANDS.length);
    expect(t).not.toContain(BM_SENTENCE);
  });

  it('[AK Admin-Kennzeichnung] genau die Admin-Befehle tragen (Admins/Mods) am Ende', () => {
    const t = render({ bm: true, channels: allSet });
    for (const [, cmd, admin] of COMMANDS) {
      if (admin === null) continue;
      const l = cmdLine(t, cmd)[0]!;
      if (admin) expect(l.trimEnd().endsWith('(Admins/Mods)'), cmd).toBe(true);
      else expect(l, cmd).not.toContain('(Admins/Mods)');
    }
  });

  it('[AK Ohne BM] Battlemetrics-Befehle fehlen, der Satz steht da, die übrigen Befehle bleiben', () => {
    const t = render({ bm: false, channels: allSet });
    expect(t).toContain(BM_SENTENCE);
    for (const [group, cmd] of COMMANDS) {
      expect(cmdLine(t, cmd), cmd).toHaveLength(group === 'Battlemetrics' ? 0 : 1);
    }
  });

  it('[AK Kanäle] zugeordnete Rollen nennen #name, fehlende die Anlege-Zeile', () => {
    const t = render({ bm: true, channels: mixed });
    expect(t).toContain('info: #ch-info');
    expect(t).toContain('events: #ch-events');
    expect(t).toContain('geraete: #ch-geraete');
    expect(t).toContain('alarme: fehlt (Kanal rust-alarme anlegen oder !rust setup alarme)');
    expect(t).toContain('team: fehlt (Kanal rust-team anlegen oder !rust setup team)');
    expect(t).not.toContain('info: fehlt');
  });

  it('[AK Kanäle] alle fehlend und alle zugeordnet', () => {
    const none = render({ bm: true, channels: allMissing });
    for (const r of ROLES) expect(none).toContain(`${r}: fehlt (Kanal rust-${r} anlegen oder !rust setup ${r})`);
    const all = render({ bm: true, channels: allSet });
    for (const r of ROLES) {
      expect(all).toContain(`${r}: #kanal-${r}`);
      expect(all).not.toContain(`${r}: fehlt`);
    }
  });

  it('[AK Kanäle] nennt, was der Bot in den Kanälen selbst schreibt', () => {
    const t = render({ bm: true, channels: allSet }).toLowerCase();
    for (const w of ['raid-alarm', 'kartenereignis', 'login', 'geräte-karten', 'teamchat']) {
      expect(t, w).toContain(w);
    }
  });

  it('[AK Gruppen] Gruppen und Befehle in der vorgegebenen Reihenfolge', () => {
    const t = render({ bm: true, channels: allSet });
    const pos = COMMANDS.map(([, cmd]) => t.indexOf(`\`${cmd}\``));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(t.indexOf('info: #kanal-info')).toBeGreaterThan(pos[pos.length - 1]!);
    for (const g of GROUPS) expect(t, g).toContain(g);
  });
});

describe('RCP-0017 Einheit helpCards', () => {
  it('[AK Karten] je Gruppe eine Karte in Reihenfolge, tone info, Befehle als text', () => {
    const cards = helpCards({ bm: true, channels: allSet });
    expect(cards.map((c) => c.title)).toEqual(GROUPS);
    for (const c of cards) {
      expect(c.tone).toBe('info');
      expect(c.text).toBeTruthy();
    }
    const byTitle = (t: string) => cards.find((c) => c.title === t)!.text!;
    for (const [group, cmd] of COMMANDS) expect(byTitle(group), cmd).toContain(`\`${cmd}\``);
    expect(byTitle('Kanäle')).toContain('info: #kanal-info');
  });

  it('[AK Ohne BM] Battlemetrics-Karte bleibt mit dem Satz, ohne Befehle', () => {
    const cards = helpCards({ bm: false, channels: allMissing });
    expect(cards.map((c) => c.title)).toEqual(GROUPS);
    const bm = cards.find((c) => c.title === 'Battlemetrics')!;
    expect(bm.text).toContain(BM_SENTENCE);
    expect(bm.text).not.toContain('`!rust');
  });

  it('[AK Grenzen] Karten bleiben ohne Kürzen in den Grenzen von Piscord', () => {
    const cards = helpCards({ bm: true, channels: allMissing });
    expect(cards.length).toBeLessThanOrEqual(10);
    let total = 0;
    for (const c of cards) {
      expect(c.title.length).toBeLessThanOrEqual(256);
      expect((c.text ?? '').length).toBeLessThanOrEqual(4000);
      total += c.title.length + (c.text ?? '').length;
    }
    expect(total).toBeLessThanOrEqual(12000);
  });
});

// ---------- App ----------

const ADMIN = 'ad:01';
const USER = 'us:02';
const DM_CHANNEL: Record<string, number> = { [ADMIN]: 501, [USER]: 503 };
const GENERAL: ChatChannel = { id: 7, name: 'general', kind: 'text' };
const ALARM: ChatChannel = { id: 8, name: 'alarmzentrale', kind: 'text' };
const RUST_INFO: ChatChannel = { id: 9, name: 'rust-info', kind: 'text' };
const RUST_TEAM: ChatChannel = { id: 10, name: 'rust-team', kind: 'text' };

interface Sent {
  channelId: number;
  content: string;
  cards?: Card[];
}

class FakeChat implements ChatPort {
  sent: Sent[] = [];
  caps = new Set<string>();
  capabilities = () => this.caps as ReadonlySet<string>;
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private id = 1;
  async connect() {}
  async close() {}
  async send(channelId: number, content: string, extra?: { cards?: Card[] }) {
    this.sent.push({ channelId, content, ...(extra?.cards ? { cards: structuredClone(extra.cards) } : {}) });
    return this.sent.length;
  }
  async upload(): Promise<string> {
    return 'upload';
  }
  async edit(): Promise<void> {}
  async delete(): Promise<void> {}
  async openDm(fp: string) {
    return DM_CHANNEL[fp] ?? 599;
  }
  memberName(fp: string) {
    return fp;
  }
  memberRole(fp: string) {
    return fp === ADMIN ? ('admin' as const) : ('user' as const);
  }
  channels() {
    return [GENERAL, ALARM, RUST_INFO, RUST_TEAM];
  }
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onChannels() {}
  onStatus() {}
  say(content: string, author: string, dm: boolean, channelId = GENERAL.id) {
    const ch = dm ? DM_CHANNEL[author]! : channelId;
    for (const cb of this.msgCbs) cb({ channelId: ch, messageId: this.id++, author, content, dm } as ChatMessage);
  }
  to(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId);
  }
}

const auth = {
  loginUrl: () => 'https://example.invalid/login',
  exchange: async () => {
    throw new Error('unused');
  },
  steamName: async () => null,
} as unknown as RustPlusAuth;
const push = {
  register: async () => ({}),
  unregister: async () => {},
  listen: async () => ({ stop: async () => {} }),
} as unknown as RustPlusPush;
const bmStub: Battlemetrics = {
  searchServers: async () => [],
  server: async () => {
    throw new Error('unused');
  },
  player: async () => {
    throw new Error('unused');
  },
};

async function boot(o: { cards?: boolean; bm?: boolean } = {}) {
  const chat = new FakeChat();
  if (o.cards) chat.caps.add('cards');
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => T0,
    log: () => {},
    db: openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0017-')), 'rc.sqlite')),
    auth,
    push,
    ...(o.bm ? { bm: bmStub } : {}),
  } as never);
  await app.start();
  return { chat, app };
}
type Env = Awaited<ReturnType<typeof boot>>;

async function ask(env: Env, text: string, author = USER, dm = false) {
  const ch = dm ? DM_CHANNEL[author]! : GENERAL.id;
  const before = env.chat.to(ch).length;
  env.chat.say(text, author, dm);
  await vi.waitFor(() => expect(env.chat.to(ch).length).toBeGreaterThan(before));
  await sleep(30);
  return env.chat.to(ch).slice(before);
}
async function silent(env: Env, text: string, author = USER, dm = false) {
  env.chat.say(text, author, dm);
  await sleep(150);
  return env.chat.sent;
}
const body = (msgs: Sent[]) => msgs.map((m) => [m.content, cardText(m.cards ?? [])].join('\n')).join('\n');

describe('RCP-0017 App', () => {
  it.each(['!rust', '!rust help', '!rust hilfe', '!rust HILFE', '!RUST Help', '!rust   help  '])(
    '[AK Befehl] "%s" im Kanal antwortet mit Text-Übersicht',
    async (cmd) => {
      const env = await boot({ bm: true });
      const r = await ask(env, cmd);
      const t = body(r);
      expect(r.every((m) => !m.cards)).toBe(true);
      for (const [, c] of COMMANDS) expect(t, c).toContain(`\`${c}\``);
      expect(env.chat.to(DM_CHANNEL[USER]!)).toHaveLength(0);
    },
  );

  it('[AK DM] Übersicht per DM kommt in der DM, nicht im Kanal', async () => {
    const env = await boot({ bm: true });
    const r = await ask(env, '!rust hilfe', USER, true);
    expect(body(r)).toContain('`!rust link`');
    expect(env.chat.to(GENERAL.id)).toHaveLength(0);
  });

  it('[AK Karten] mit cards kommt die Übersicht als Karten (je Gruppe eine, tone info)', async () => {
    const env = await boot({ cards: true, bm: true });
    const r = await ask(env, '!rust help');
    const cards = r.flatMap((m) => m.cards ?? []);
    expect(cards.map((c) => c.title)).toEqual(GROUPS);
    expect(cards.every((c) => c.tone === 'info')).toBe(true);
    for (const [, c] of COMMANDS) expect(cardText(cards), c).toContain(`\`${c}\``);
    expect(cards.length).toBeLessThanOrEqual(10);
    let total = 0;
    for (const c of cards) {
      expect(c.title.length).toBeLessThanOrEqual(256);
      expect((c.text ?? '').length).toBeLessThanOrEqual(4000);
      total += c.title.length + (c.text ?? '').length;
    }
    expect(total).toBeLessThanOrEqual(12000);
  });

  it('[AK Karten, DM] Karten auch per DM', async () => {
    const env = await boot({ cards: true, bm: true });
    const r = await ask(env, '!rust', USER, true);
    expect(r.flatMap((m) => m.cards ?? []).map((c) => c.title)).toEqual(GROUPS);
    expect(env.chat.to(GENERAL.id)).toHaveLength(0);
  });

  it('[AK Ohne BM] ohne Modul fehlen die BM-Befehle und der Satz steht da', async () => {
    const text = body(await ask(await boot(), '!rust help'));
    expect(text).toContain(BM_SENTENCE);
    expect(text).not.toContain('`!rust players`');
    expect(text).not.toContain('`!rust track <nr|url> [<Gruppe>]`');
    const cards = body(await ask(await boot({ cards: true }), '!rust help'));
    expect(cards).toContain(BM_SENTENCE);
    expect(cards).not.toContain('`!rust tracked`');
  });

  it('[AK Kanäle] zeigt die tatsächliche Zuordnung (Standardname, per setup, fehlend)', async () => {
    const env = await boot({ bm: true });
    env.chat.say('!rust setup alarme', ADMIN, false, ALARM.id);
    await vi.waitFor(() => expect(env.chat.to(ALARM.id).length).toBeGreaterThan(0));
    await sleep(30);
    const t = body(await ask(env, '!rust help'));
    expect(t).toContain('info: #rust-info');
    expect(t).toContain('team: #rust-team');
    expect(t).toContain('alarme: #alarmzentrale');
    expect(t).toContain('events: fehlt (Kanal rust-events anlegen oder !rust setup events)');
    expect(t).toContain('geraete: fehlt (Kanal rust-geraete anlegen oder !rust setup geraete)');
  });

  it.each(['!rust foo', '!rust help me', '!rust helpx', '!rust hilfe foo'])(
    '[AK Befehl] unbekannter Unterbefehl "%s" bleibt ohne Antwort',
    async (cmd) => {
      const env = await boot({ bm: true });
      expect(await silent(env, cmd)).toHaveLength(0);
    },
  );
});
