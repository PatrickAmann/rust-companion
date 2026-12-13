// RCP-0005: Ein Alarm-Push während des Verlaufsimports beim Start wird gegen die verpassten Einträge abgeglichen.
import { describe, expect, it, vi } from 'vitest';
import { createApp } from '../packages/core/src/app.js';
import { openDb } from '../packages/core/src/db/index.js';
import { accounts, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';
import type { HistoryEntry, PushNotification } from '../packages/core/src/rustplus/ports.js';

const T0 = Date.parse('2026-12-07T10:00:00Z');
const MIN = 60_000;
const TEXT = 'Your base is under attack!';
const body = { type: 'alarm', id: 'r1', name: 'Srv' };

describe('RCP-0005 Start: Push vor Ende des Verlaufsimports', () => {
  it('gleicher Alarm wie ein verpasster Eintrag ist ein Duplikat', async () => {
    const db = openDb(':memory:');
    db.insert(accounts)
      .values({
        fingerprint: 'aa:01',
        steamId: '1',
        steamName: 'A',
        token: 'T',
        // RCP-0057: weit vor dem Ablauf (die Erinnerung ginge sonst als DM hinaus; früher scheiterte sie still)
        expiresAt: T0 + 30 * 24 * 60 * MIN,
        push: {},
        linkedAt: 1,
      })
      .run();
    db.insert(servers).values({ relayId: 'r1', name: 'Srv' }).run();
    db.insert(serverPlayers).values({ fingerprint: 'aa:01', relayId: 'r1', playerId: '1', playerToken: '2' }).run();
    db.insert(rustState)
      .values([
        { key: 'activeServer', value: 'r1' },
        { key: 'aliveAt', value: String(T0) },
      ])
      .run();
    const sent: { channelId: number; content: string }[] = [];
    const chat = {
      connect: async () => {},
      close: async () => {},
      send: async (channelId: number, content: string) => sent.push({ channelId, content }),
      edit: async () => {},
      openDm: async () => 9,
      memberName: () => 'A',
      memberRole: () => 'user',
      channels: () => [{ id: 20, name: 'rust-alarme', kind: 'text' }],
      onChannels: () => {},
      onMessage: () => {},
      onStatus: () => {},
    };
    let release!: (e: HistoryEntry[]) => void;
    const history = new Promise<HistoryEntry[]>((r) => (release = r));
    let onPush!: (p: PushNotification) => void;
    const relay = {
      connect: (_o: unknown, events: { status(s: string): void }) => {
        queueMicrotask(() => events.status('connected'));
        return {
          request: async (b: Record<string, unknown>) =>
            'getTeamInfo' in b ? { teamInfo: { members: [] } } : { info: {} },
          close() {},
        };
      },
    };
    const app = createApp({
      chat,
      db,
      auth: { history: () => history },
      push: {
        listen: async (_c: unknown, _o: unknown, cb: (p: PushNotification) => void) => {
          onPush = cb;
          return { stop: async () => {} };
        },
      },
      relay,
      version: '1',
      now: () => T0 + 10 * MIN,
      log: () => {},
    } as never);
    const started = app.start();
    await vi.waitFor(() => expect(onPush).toBeDefined());
    onPush({ id: 'p1', channel: 'alarm', title: 'Alarm', message: TEXT, body });
    release([{ id: 'h', at: T0 + 5 * MIN, title: 'Alarm', message: TEXT, body }]);
    await started;
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toHaveLength(1);
    expect(sent[0]!.content).toContain('Verpasste Alarme');
    await app.stop();
  });
});
