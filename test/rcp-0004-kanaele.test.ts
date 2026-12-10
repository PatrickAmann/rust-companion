// RCP-0004: Verhaltenstests für die Kanalzuordnung durch Admins (Fakes für Chat, Auth, Push; echte SQLite)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import type { ChannelRole } from '../packages/core/src/channels.js';
import type { ChatChannel, ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';
import type { RustPlusAuth, RustPlusPush } from '../packages/core/src/rustplus/ports.js';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const T0 = Date.parse('2026-12-07T10:00:00Z');

const ADMIN = 'ad:01';
const MOD = 'mo:02';
const USER = 'us:03';
const GUEST = 'gu:04';
const STRANGER = 'xx:05';
const DM_CHANNEL: Record<string, number> = { [ADMIN]: 501, [MOD]: 502, [USER]: 503 };
const ROLES: ChannelRole[] = ['info', 'alarme', 'events', 'geraete', 'team'];

const VOICE: ChatChannel = { id: 3, name: 'lobby', kind: 'voice' };
const GENERAL: ChatChannel = { id: 7, name: 'general', kind: 'text' };
const ALARM: ChatChannel = { id: 8, name: 'alarmzentrale', kind: 'text' };
const EVENTS: ChatChannel = { id: 9, name: 'ereignisse', kind: 'text' };
const rustCh = (id: number, role: string): ChatChannel => ({ id, name: `rust-${role}`, kind: 'text' });

class FakeChat implements ChatPort {
  sent: { channelId: number; content: string }[] = [];
  roles: Record<string, 'admin' | 'moderator' | 'user' | 'guest'> = {
    [ADMIN]: 'admin',
    [MOD]: 'moderator',
    [USER]: 'user',
    [GUEST]: 'guest',
  };
  list: ChatChannel[] = [VOICE, GENERAL, ALARM, EVENTS];
  private msgCbs: ((m: ChatMessage) => void)[] = [];
  private chCbs: (() => void)[] = [];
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
    return DM_CHANNEL[fingerprint] ?? 599;
  }
  memberName(fingerprint: string) {
    return fingerprint;
  }
  memberRole(fingerprint: string) {
    return this.roles[fingerprint];
  }
  channels() {
    return [...this.list];
  }
  onMessage(cb: (m: ChatMessage) => void) {
    this.msgCbs.push(cb);
  }
  onChannels(cb: () => void) {
    this.chCbs.push(cb);
  }
  onStatus() {}
  say(content: string, author = ADMIN, channelId = ALARM.id, dm = false) {
    for (const cb of this.msgCbs) cb({ channelId, messageId: this.id++, author, content, dm } as ChatMessage);
  }
  /** Welcome bzw. channel.created/updated/deleted: Kanalliste setzen und melden */
  fireChannels(list?: ChatChannel[]) {
    if (list) this.list = list;
    for (const cb of this.chCbs) cb();
  }
  to(channelId: number) {
    return this.sent.filter((s) => s.channelId === channelId).map((s) => s.content);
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

function newDbFile() {
  return path.join(mkdtempSync(path.join(tmpdir(), 'rc-0004-')), 'rc.sqlite');
}

async function boot(file = newDbFile(), configure: (chat: FakeChat) => void = () => {}) {
  const chat = new FakeChat();
  configure(chat);
  const app = createApp({
    chat,
    version: '1.0.0',
    now: () => T0,
    log: () => {},
    db: openDb(file),
    auth,
    push,
  } as never) as ReturnType<typeof createApp> & { channelFor(role: ChannelRole): number | undefined };
  await app.start();
  return { chat, app, file };
}
type Env = Awaited<ReturnType<typeof boot>>;

async function reply(env: Pick<Env, 'chat'>, count: number, channelId: number) {
  await vi.waitFor(() => expect(env.chat.to(channelId).length).toBeGreaterThanOrEqual(count));
  await sleep(20);
  return env.chat.to(channelId);
}

/** Sendet einen Befehl und liefert die neuen Antworten im selben Kanal. */
async function cmd(env: Env, text: string, author = ADMIN, channelId = ALARM.id) {
  const before = env.chat.to(channelId).length;
  env.chat.say(text, author, channelId);
  const all = await reply(env, before + 1, channelId);
  return all.slice(before).join('\n');
}

const line = (text: string, role: string) => text.split('\n').find((l) => l.startsWith(`${role}:`)) ?? '';

describe('RCP-0004 Zuordnung', () => {
  it('[AK Rollen/Zuordnung] Admin ordnet den Kanal einer Rolle zu und bekommt "zugeordnet" mit Rolle', async () => {
    const env = await boot();
    const r = await cmd(env, '!rust setup alarme');
    expect(r).toContain('zugeordnet');
    expect(r).toContain('alarme');
    expect(env.app.channelFor('alarme')).toBe(ALARM.id);
  });

  it('[AK Zuordnung] Moderator darf zuordnen', async () => {
    const env = await boot();
    const r = await cmd(env, '!rust setup team', MOD);
    expect(r).toContain('zugeordnet');
    expect(env.app.channelFor('team')).toBe(ALARM.id);
  });

  it('[AK Zuordnung] mehrere Rollen in einem Kanal, alle in der Antwort', async () => {
    const env = await boot();
    const r = await cmd(env, '!rust setup info alarme geraete');
    expect(r).toContain('zugeordnet');
    for (const role of ['info', 'alarme', 'geraete']) {
      expect(r).toContain(role);
      expect(env.app.channelFor(role as ChannelRole)).toBe(ALARM.id);
    }
    expect(env.app.channelFor('events')).toBeUndefined();
    expect(env.app.channelFor('team')).toBeUndefined();
  });

  it('[AK Zuordnung] alle fünf Rollen sind bekannt', async () => {
    const env = await boot();
    await cmd(env, `!rust setup ${ROLES.join(' ')}`);
    for (const role of ROLES) expect(env.app.channelFor(role)).toBe(ALARM.id);
  });

  it('[AK Zuordnung] eine neue Zuordnung ersetzt die alte; andere Rollen bleiben', async () => {
    const env = await boot();
    await cmd(env, '!rust setup alarme info');
    await cmd(env, '!rust setup alarme', ADMIN, EVENTS.id);
    expect(env.app.channelFor('alarme')).toBe(EVENTS.id);
    expect(env.app.channelFor('info')).toBe(ALARM.id);
  });

  it.each(['  !RUST SETUP alarme  ', '!Rust Setup alarme', '\t!rust setup alarme\n'])(
    '[AK Zuordnung] Groß/Klein und Rand-Leerzeichen egal: %j',
    async (text) => {
      const env = await boot();
      const r = await cmd(env, text);
      expect(r).toContain('zugeordnet');
      expect(env.app.channelFor('alarme')).toBe(ALARM.id);
    },
  );

  it('[AK Zuordnung] ein Setup-Text mitten im Satz löst nichts aus', async () => {
    const env = await boot();
    env.chat.say('bitte !rust setup alarme');
    await sleep(50);
    expect(env.chat.sent).toHaveLength(0);
    expect(env.app.channelFor('alarme')).toBeUndefined();
  });
});

describe('RCP-0004 Absage und Fehler', () => {
  it.each([
    ['user', USER],
    ['guest', GUEST],
    ['unbekannt', STRANGER],
  ])('[AK Absage] %s bekommt "nur Admins und Moderatoren", nichts geändert', async (_n, who) => {
    const env = await boot();
    const r = await cmd(env, '!rust setup alarme', who);
    expect(r).toContain('nur Admins und Moderatoren');
    expect(r).not.toContain('zugeordnet');
    expect(env.app.channelFor('alarme')).toBeUndefined();
  });

  it('[AK Absage] Absage ändert eine bestehende Zuordnung nicht', async () => {
    const env = await boot();
    await cmd(env, '!rust setup alarme');
    await cmd(env, '!rust setup alarme', USER, EVENTS.id);
    expect(env.app.channelFor('alarme')).toBe(ALARM.id);
  });

  it('[AK unbekannte Rolle] Hinweis mit allen gültigen Rollen, nichts geändert', async () => {
    const env = await boot();
    const r = await cmd(env, '!rust setup banane');
    expect(r).toContain('unbekannte Rolle');
    for (const role of ROLES) expect(r).toContain(role);
    expect(env.app.channelFor('alarme')).toBeUndefined();
  });

  it('[AK unbekannte Rolle] gültige und unbekannte Rolle gemischt: gar nichts wird zugeordnet', async () => {
    const env = await boot();
    const r = await cmd(env, '!rust setup alarme banane');
    expect(r).toContain('unbekannte Rolle');
    expect(env.app.channelFor('alarme')).toBeUndefined();
  });

  it('[AK DM] in einer DM: "nur in einem Kanal", nichts zugeordnet', async () => {
    const env = await boot();
    env.chat.say('!rust setup alarme', ADMIN, DM_CHANNEL[ADMIN]!, true);
    const dm = await reply(env, 1, DM_CHANNEL[ADMIN]!);
    expect(dm.at(-1)).toContain('nur in einem Kanal');
    expect(env.app.channelFor('alarme')).toBeUndefined();
  });
});

describe('RCP-0004 Übersicht', () => {
  it('[AK Übersicht] ohne Rolle: eine Zeile je Rolle, zugeordnet / "(über Namen)" / "fehlt"', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [VOICE, GENERAL, ALARM, rustCh(11, 'events')];
    });
    await cmd(env, '!rust setup alarme');
    const r = await cmd(env, '!rust setup', USER);
    expect(line(r, 'alarme')).toContain('#alarmzentrale');
    expect(line(r, 'alarme')).not.toContain('über Namen');
    expect(line(r, 'events')).toContain('#rust-events');
    expect(line(r, 'events')).toContain('(über Namen)');
    for (const role of ['info', 'geraete', 'team']) {
      expect(line(r, role)).toContain('fehlt');
    }
    expect(line(r, 'alarme')).not.toContain('fehlt');
  });

  it('[AK Übersicht] ohne Zuordnung: alle Rollen "fehlt"', async () => {
    const env = await boot();
    const r = await cmd(env, '!rust setup', GUEST);
    for (const role of ROLES) expect(line(r, role)).toContain('fehlt');
  });

  it('[AK Übersicht] Übersicht ändert nichts', async () => {
    const env = await boot();
    await cmd(env, '!rust setup');
    for (const role of ROLES) expect(env.app.channelFor(role)).toBeUndefined();
  });
});

describe('RCP-0004 channelFor', () => {
  it('[AK Namens-Ersatz] sichtbarer Kanal rust-<rolle> wird genutzt', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [GENERAL, rustCh(21, 'alarme')];
    });
    expect(env.app.channelFor('alarme')).toBe(21);
    expect(env.app.channelFor('info')).toBeUndefined();
  });

  it('[AK Namens-Ersatz] ausdrückliche Zuordnung geht vor dem Namen', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [GENERAL, ALARM, rustCh(21, 'alarme')];
    });
    await cmd(env, '!rust setup alarme');
    expect(env.app.channelFor('alarme')).toBe(ALARM.id);
  });

  it('[AK Namens-Ersatz] neu erscheinender rust-Kanal wird nach onChannels erkannt', async () => {
    const env = await boot();
    expect(env.app.channelFor('team')).toBeUndefined();
    env.chat.fireChannels([...env.chat.list, rustCh(22, 'team')]);
    expect(env.app.channelFor('team')).toBe(22);
  });
});

describe('RCP-0004 Hinweis auf fehlende Rollen', () => {
  it('[AK Hinweis] nach dem ersten Welcome einmal im ersten sichtbaren Textkanal, mit fehlt, Rollen und !rust setup', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [VOICE, GENERAL, ALARM, rustCh(11, 'info'), rustCh(12, 'alarme'), rustCh(13, 'events')];
    });
    env.chat.fireChannels();
    const msgs = await reply(env, 1, GENERAL.id);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toContain('fehlt');
    expect(msgs[0]).toContain('geraete');
    expect(msgs[0]).toContain('team');
    expect(msgs[0]).not.toContain('alarme');
    expect(msgs[0]).toContain('!rust setup');
    expect(env.chat.to(VOICE.id)).toHaveLength(0);
    expect(env.chat.to(ALARM.id)).toHaveLength(0);
  });

  it('[AK Hinweis] nicht bei jedem onChannels, nur einmal', async () => {
    const env = await boot();
    env.chat.fireChannels();
    await reply(env, 1, GENERAL.id);
    env.chat.fireChannels();
    env.chat.fireChannels([...env.chat.list, { id: 30, name: 'neu', kind: 'text' }]);
    await sleep(50);
    expect(env.chat.to(GENERAL.id)).toHaveLength(1);
  });

  it('[AK Hinweis] nichts fehlt (Namen) -> kein Hinweis', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [GENERAL, ...ROLES.map((r, i) => rustCh(40 + i, r))];
    });
    env.chat.fireChannels();
    await sleep(50);
    expect(env.chat.sent).toHaveLength(0);
  });

  it('[AK Hinweis] nichts fehlt (Zuordnung, nach Neustart) -> kein Hinweis', async () => {
    const first = await boot();
    await cmd(first, `!rust setup ${ROLES.join(' ')}`);
    const env = await boot(first.file);
    env.chat.fireChannels();
    await sleep(50);
    expect(env.chat.sent).toHaveLength(0);
  });

  it('[AK Hinweis] ohne sichtbaren Textkanal kein Hinweis und kein Fehler', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [VOICE];
    });
    env.chat.fireChannels();
    await sleep(50);
    expect(env.chat.sent).toHaveLength(0);
  });

  it('[AK Hinweis] nach einem Neustart (neuer Prozess) gibt es den Hinweis erneut', async () => {
    const first = await boot();
    first.chat.fireChannels();
    await reply(first, 1, GENERAL.id);
    const env = await boot(first.file);
    env.chat.fireChannels();
    expect(await reply(env, 1, GENERAL.id)).toHaveLength(1);
  });
});

describe('RCP-0004 verschwundener Kanal', () => {
  async function withMapped() {
    const env = await boot();
    await cmd(env, '!rust setup alarme info');
    env.chat.fireChannels(); // erstes Welcome: Hinweis auf events/geraete/team
    await reply(env, 1, GENERAL.id);
    return env;
  }

  it('[AK Verschwinden] Zuordnung fällt weg, Hinweis mit Rolle und "!rust setup <rolle>" im ersten Textkanal', async () => {
    const env = await withMapped();
    const before = env.chat.to(GENERAL.id).length;
    env.chat.fireChannels([VOICE, GENERAL, EVENTS]);
    const msgs = await reply(env, before + 1, GENERAL.id);
    const notice = msgs.slice(before).join('\n');
    expect(notice).toContain('alarme');
    expect(notice).toContain('info');
    expect(notice).toContain('!rust setup alarme');
    expect(env.app.channelFor('alarme')).toBeUndefined();
    expect(env.app.channelFor('info')).toBeUndefined();
    const overview = await cmd(env, '!rust setup', USER, GENERAL.id);
    expect(line(overview, 'alarme')).toContain('fehlt');
  });

  it('[AK Verschwinden] nur die betroffene Zuordnung fällt weg', async () => {
    const env = await boot();
    await cmd(env, '!rust setup alarme');
    await cmd(env, '!rust setup team', ADMIN, EVENTS.id);
    env.chat.fireChannels([VOICE, GENERAL, EVENTS]);
    await reply(env, 1, GENERAL.id);
    expect(env.app.channelFor('alarme')).toBeUndefined();
    expect(env.app.channelFor('team')).toBe(EVENTS.id);
  });

  it('[AK Verschwinden] Löschung bleibt über Neustart gelöscht', async () => {
    const env = await withMapped();
    env.chat.fireChannels([VOICE, GENERAL, EVENTS]);
    await sleep(50);
    const again = await boot(env.file, (c) => {
      c.list = [VOICE, GENERAL, ALARM, EVENTS];
    });
    expect(again.app.channelFor('alarme')).toBeUndefined();
  });

  it('[AK Verschwinden] ohne Änderung der Kanalliste keine Hinweise', async () => {
    const env = await withMapped();
    const n = env.chat.sent.length;
    env.chat.fireChannels();
    await sleep(50);
    expect(env.chat.sent).toHaveLength(n);
  });
});

describe('RCP-0004 Persistenz', () => {
  it('[AK Neustart] Zuordnungen bleiben nach neuem createApp auf derselben DB erhalten', async () => {
    const first = await boot();
    await cmd(first, '!rust setup alarme info');
    await cmd(first, '!rust setup events', ADMIN, EVENTS.id);
    await first.app.stop();
    const env = await boot(first.file);
    expect(env.app.channelFor('alarme')).toBe(ALARM.id);
    expect(env.app.channelFor('info')).toBe(ALARM.id);
    expect(env.app.channelFor('events')).toBe(EVENTS.id);
    const r = await cmd(env, '!rust setup', USER);
    expect(line(r, 'alarme')).toContain('#alarmzentrale');
    expect(line(r, 'events')).toContain('#ereignisse');
  });
});

describe('RCP-0004 Präzisierungen', () => {
  const voiceRust = (id: number, role: string): ChatChannel => ({ id, name: `rust-${role}`, kind: 'voice' });

  it.each([
    ['Sprachkanal zuerst', (v: ChatChannel, t: ChatChannel) => [VOICE, v, GENERAL, t]],
    ['Textkanal zuerst', (v: ChatChannel, t: ChatChannel) => [VOICE, GENERAL, t, v]],
  ])(
    '[AK Namens-Ersatz] gleicher Name rust-team als Text- und Sprachkanal: Textkanal gewinnt (%s)',
    async (_n, order) => {
      const env = await boot(undefined, (c) => {
        c.list = order(voiceRust(31, 'team'), rustCh(32, 'team'));
      });
      expect(env.app.channelFor('team')).toBe(32);
    },
  );

  it('[AK Namens-Ersatz] nur ein Sprachkanal rust-team: dieser wird genutzt', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [GENERAL, voiceRust(31, 'team')];
    });
    expect(env.app.channelFor('team')).toBe(31);
  });

  it('[AK Zuordnung] Setup in einem Kanal, der nicht in channels() steht: keine Zuordnung', async () => {
    const env = await boot();
    const ghost = 777;
    env.chat.say('!rust setup alarme', ADMIN, ghost);
    await sleep(50);
    expect(env.app.channelFor('alarme')).toBeUndefined();
    expect(env.app.channelFor('alarme')).not.toBe(ghost);
    const again = await boot(env.file);
    expect(again.app.channelFor('alarme')).toBeUndefined();
  });

  it('[AK Verschwinden] ein gelöschter Kanal mit zwei Rollen: genau eine Hinweis-Nachricht mit beiden Rollen', async () => {
    const env = await boot(undefined, (c) => {
      c.list = [
        VOICE,
        GENERAL,
        ALARM,
        ...ROLES.filter((r) => r !== 'info' && r !== 'alarme').map((r, i) => rustCh(50 + i, r)),
      ];
    });
    await cmd(env, '!rust setup alarme info');
    env.chat.fireChannels(); // erstes Welcome: nichts fehlt mehr
    await sleep(50);
    const before = env.chat.sent.length;
    env.chat.fireChannels(env.chat.list.filter((c) => c.id !== ALARM.id));
    await sleep(80);
    const added = env.chat.sent.slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]!.channelId).toBe(GENERAL.id);
    expect(added[0]!.content).toContain('alarme');
    expect(added[0]!.content).toContain('info');
  });

  it('[AK Verschwinden/Hinweis] beim Start schon verschwundene Zuordnung: Rolle nicht zusätzlich im "fehlt"-Hinweis, höchstens eine Nachricht', async () => {
    const first = await boot();
    await cmd(first, '!rust setup alarme');
    // Neustart: Kanal ALARM ist weg
    const env = await boot(first.file, (c) => {
      c.list = [VOICE, GENERAL, EVENTS];
    });
    env.chat.fireChannels();
    await sleep(80);
    expect(env.chat.sent.length).toBeLessThanOrEqual(1);
    expect(env.chat.sent.length).toBe(1);
    const msg = env.chat.sent[0]!;
    expect(msg.channelId).toBe(GENERAL.id);
    expect(msg.content).toContain('alarme');
    // die übrigen Rollen fehlen ebenfalls, dürfen aber nur in derselben Nachricht stehen: eine Nachricht je Prüfung
    expect(env.chat.sent.filter((s) => /fehlt/.test(s.content) && s.content.includes('alarme'))).toHaveLength(
      env.chat.sent.filter((s) => s.content.includes('!rust setup alarme')).length,
    );
  });
});
