// RCP-0053 F: Piscord zeigt nur an. Kern mit gestelltem Chat, Rust+ und Battlemetrics im Speicher; Haupt-Account und
// aktiver Server stehen in der Datenbank (wie nach `!rust link` und Pairing). Teammitglieder kommen über die Option
// `teammates` (am Server aus den Team-Meldungen, RCP-0052).
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createApp, TRACK_IN_APP, TRACK_NEEDS_API } from '../packages/core/src/app.js';
import type { Battlemetrics, BmOnlinePlayer } from '../packages/core/src/battlemetrics/ports.js';
import { createBm, LOCAL_SCOPE } from '../packages/core/src/bm.js';
import type { ChatMessage, ChatPort } from '../packages/core/src/chat.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import {
  accounts,
  apiUsers,
  bmServers,
  bmTracked,
  rustState,
  serverPlayers,
  servers,
} from '../packages/core/src/db/schema.js';
import { helpText } from '../packages/core/src/help.js';

const T0 = Date.parse('2026-12-13T10:00:00Z');
const MIN = 60_000;
const RELAY = 'relay-1';
const BMID = '32425690';
const CH = 7;
const EV = 30;
const MAIN = '76561198000000009';
const BOB = '76561198000000002';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

class FakeChat {
  sent: { channelId: number; content: string }[] = [];
  private cbs: ((m: ChatMessage) => void)[] = [];
  async connect() {}
  async close() {}
  async send(channelId: number, content: string) {
    this.sent.push({ channelId, content });
    return this.sent.length;
  }
  async edit() {}
  async delete() {}
  async openDm() {
    return 99;
  }
  memberName() {
    return undefined;
  }
  memberRole() {
    return 'admin' as const;
  }
  channels() {
    return [
      { id: CH, name: 'allgemein', kind: 'text' as const },
      { id: EV, name: 'rust-events', kind: 'text' as const },
    ];
  }
  onChannels() {}
  onStatus() {}
  onMessage(cb: (m: ChatMessage) => void) {
    this.cbs.push(cb);
  }
  async say(content: string): Promise<string> {
    const before = this.sent.length;
    for (const cb of this.cbs) cb({ channelId: CH, messageId: 1, author: 'aa:01', content, dm: false } as ChatMessage);
    for (let i = 0; i < 50 && this.sent.length === before; i++) await sleep(5);
    return this.sent
      .slice(before)
      .map((m) => m.content)
      .join('\n');
  }
  to(channelId: number) {
    return this.sent.filter((m) => m.channelId === channelId).map((m) => m.content);
  }
}

class FakeBm implements Battlemetrics {
  calls: string[] = [];
  players: BmOnlinePlayer[] = [];
  async searchServers(q: string) {
    this.calls.push(`search:${q}`);
    return [];
  }
  async server(id: string) {
    this.calls.push(`server:${id}`);
    return {
      server: { id, name: 'Probe-Server BM', players: this.players.length, maxPlayers: 100 },
      players: structuredClone(this.players),
    };
  }
  async player(id: string) {
    this.calls.push(`player:${id}`);
    return { id, name: `Spieler ${id}`, online: false, lastSeen: null };
  }
}

function seed(db: Db) {
  db.insert(servers).values({ relayId: RELAY, name: 'Mein Rust-Server' }).run();
  db.insert(rustState).values({ key: 'activeServer', value: RELAY }).run();
  db.insert(bmServers).values({ relayId: RELAY, bmId: BMID, name: 'Probe-Server BM' }).run();
  db.insert(accounts)
    .values({
      fingerprint: 'aa:01',
      steamId: MAIN,
      steamName: 'Haupt',
      token: 'TOKEN-GEHEIM',
      expiresAt: T0 + 30 * 24 * 3_600_000,
      push: {},
      linkedAt: T0 - 1000,
    })
    .run();
  db.insert(serverPlayers).values({ fingerprint: 'aa:01', relayId: RELAY, playerId: MAIN, playerToken: '-1' }).run();
}

async function boot(o: { trackerApi?: boolean; withBob?: boolean } = {}) {
  const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0053-')), 'rc.sqlite'));
  seed(db);
  // Bob: Nutzer am Companion-Server, mit dem Haupt-Account im Team
  const bobId = db.insert(apiUsers).values({ steamId: BOB, admittedAt: T0 }).returning().get().id;
  const chat = new FakeChat();
  const bm = new FakeBm();
  const time = { t: T0 };
  const logs: string[] = [];
  const app = createApp({
    chat: chat as unknown as ChatPort,
    db,
    auth: { loginUrl: () => 'x', exchange: async () => ({}), steamName: async () => null, history: async () => [] },
    push: { register: async () => ({}), unregister: async () => {}, listen: async () => ({ stop: async () => {} }) },
    relay: {
      connect: () => ({
        request: async () => {
          throw new Error('nicht verbunden');
        },
        close: () => {},
      }),
    },
    bm,
    version: '9.9.9',
    now: () => time.t,
    log: (l: string) => logs.push(l),
    teammates: (userId: number) => (o.withBob !== false && userId !== bobId ? [{ userId: bobId, name: 'Bob' }] : []),
    ...(o.trackerApi !== undefined && { trackerApi: o.trackerApi }),
  } as never);
  await app.start();
  const main = app.tracker.mainUser()!;
  const add = (owner: number, id: string, name: string, group: string) =>
    db
      .insert(bmTracked)
      .values({
        bmPlayerId: id,
        groupKey: group.toLowerCase(),
        groupName: group,
        name,
        ownerId: owner,
        relayId: RELAY,
        origin: 'app',
      })
      .run();
  return { db, chat, bm, time, logs, app, main, bobId, add };
}

describe('RCP-0053 F Piscord zeigt nur an', () => {
  it('[AK F] track, untrack und bm antworten mit dem festen Satz, ändern nichts und fragen nichts ab', async () => {
    const e = await boot({ trackerApi: true });
    e.bm.players = [{ id: '1001', name: 'Anna', sessionStart: T0 - MIN }];
    await e.app.bmPoll();
    const before = e.bm.calls.length;
    for (const c of [
      '!rust track 1',
      '!rust track 1001 Raid',
      '!rust untrack 1',
      '!rust untrack Raid alle',
      '!rust bm',
      `!rust bm ${BMID}`,
    ]) {
      expect(await e.chat.say(c), c).toBe(TRACK_IN_APP);
    }
    expect(e.bm.calls.length).toBe(before);
    expect(e.db.select().from(bmTracked).all()).toHaveLength(0);
    const help = await e.chat.say('!rust help');
    expect(help).not.toMatch(/!rust (track|untrack|bm)\b/);
    expect(help).toContain('!rust tracked');
  });

  it('[AK F] tracked, players, Login/Logout und Alarm-Zeilen zeigen eigene und Einträge der Teammitglieder (gekennzeichnet)', async () => {
    const e = await boot({ trackerApi: true });
    e.add(e.main, '1001', 'Anna', 'Raid');
    e.add(e.bobId, '1002', 'Bernd', 'Raid');
    e.add(e.bobId, '1003', 'Cleo', 'Nachbarn');
    e.bm.players = [{ id: '1001', name: 'Anna', sessionStart: T0 - 30 * MIN }];
    await e.app.bmPoll();
    e.time.t += MIN;
    e.bm.players.push({ id: '1002', name: 'Bernd', sessionStart: T0 });
    await e.app.bmPoll();
    expect(e.chat.to(EV)).toEqual(['Login: Bernd (Raid, von Bob)']);
    const tracked = await e.chat.say('!rust tracked');
    expect(tracked.split('\n')).toEqual([
      'Tracker „Raid“: 2 von 2 online',
      '1. Anna – online seit 31 min',
      '2. Bernd – online seit 1 min (von Bob)',
      'Tracker „Nachbarn“: 0 von 1 online',
      '3. Cleo – offline (von Bob)',
    ]);
    const players = await e.chat.say('!rust players');
    expect(players).toContain('1. Anna – 31 min (getrackt: Raid)');
    expect(players).toContain('2. Bernd – 1 min (getrackt: Raid, von Bob)');
    const lines = e.app.tracker
      .scoped(e.app.tracker.mainScope('bot')!)
      .state()
      .groups.flatMap((g) => g.members);
    expect(lines.map((m) => m.id)).toEqual(['1001', '1002', '1003']);
    // Bob nicht mehr im Team: seine Einträge verschwinden aus Piscord, bleiben aber seine
    const e2 = await boot({ trackerApi: true, withBob: false });
    e2.add(e2.bobId, '1002', 'Bernd', 'Raid');
    expect(await e2.chat.say('!rust tracked')).toBe('keine Spieler getrackt');
    expect(e2.db.select().from(bmTracked).all()).toHaveLength(1);
  });

  it('[AK F] Alarm-Zeilen nutzen dieselbe Sicht', async () => {
    const e = await boot({ trackerApi: true });
    e.add(e.bobId, '1002', 'Bernd', 'Raid');
    e.bm.players = [{ id: '1002', name: 'Bernd', sessionStart: T0 - 5 * MIN }];
    await e.app.bmPoll();
    const bm = createBm({
      db: e.db,
      bm: e.bm,
      chat: e.chat as unknown as ChatPort,
      active: () => ({ relayId: RELAY, name: 'Mein Rust-Server' }),
      isStaff: () => true,
      channelFor: () => EV,
      formatDuration: (ms) => `${Math.floor(ms / MIN)} min`,
      now: () => e.time.t,
      log: () => {},
      scope: () => e.app.tracker.mainScope('bot'),
      servers: 'all',
    });
    await bm.poll();
    expect(bm.alarmLines(RELAY, e.time.t, () => '10:55')).toEqual([
      'Getrackte Gegner online: Raid 1 von 1: Bernd (5 min)',
      'Zuletzt eingeloggt: Bernd 10:55',
    ]);
  });

  it('[AK F] ohne API: `!rust tracked` ohne Einträge sagt, dass Tracken die App und die API braucht; mit Einträgen wie bisher', async () => {
    const e = await boot();
    expect(await e.chat.say('!rust tracked')).toBe(TRACK_NEEDS_API);
    expect(helpText({ bm: true, channels: [] })).toContain('RC_API_LISTEN');
    e.add(e.main, '1001', 'Anna', 'Raid');
    expect(await e.chat.say('!rust tracked')).toContain('Tracker „Raid“: 0 von 1 online');
    const withApi = await boot({ trackerApi: true });
    expect(await withApi.chat.say('!rust tracked')).toBe('keine Spieler getrackt');
  });
});

describe('RCP-0053 Desktop-App unverändert', () => {
  it('[AK Desktop] `createBm` ohne `scope` legt Einträge ohne Besitzer und Server an und sieht nur diese', async () => {
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0053-')), 'rc.sqlite'));
    const bm = new FakeBm();
    bm.players = [{ id: '1001', name: 'Anna', sessionStart: T0 - MIN }];
    db.insert(bmServers).values({ relayId: RELAY, bmId: BMID, name: 'BM' }).run();
    const mod = createBm({
      db,
      bm,
      chat: { send: async () => 1 } as unknown as ChatPort,
      active: () => ({ relayId: RELAY, name: 'S' }),
      isStaff: () => true,
      channelFor: () => 1,
      formatDuration: () => '1 min',
      now: () => T0,
      log: () => {},
    });
    await mod.poll();
    expect(await mod.track('1 Raid')).toBe('getrackt: Anna (Gruppe Raid)');
    expect(db.select().from(bmTracked).all()).toMatchObject([
      { ownerId: LOCAL_SCOPE.owner, relayId: '', origin: 'local' },
    ]);
    // eine fremde Zeile (etwa aus einem Server-Datenbestand) sieht die App nicht
    db.insert(bmTracked)
      .values({
        bmPlayerId: '1002',
        groupKey: 'raid',
        groupName: 'Raid',
        name: 'X',
        ownerId: 5,
        relayId: RELAY,
        origin: 'app',
      })
      .run();
    expect(mod.trackedState().groups.flatMap((g) => g.members.map((m) => m.id))).toEqual(['1001']);
    expect(mod.tracked()).toContain('1. Anna – online seit 1 min');
  });
});
