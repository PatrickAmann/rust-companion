// RCP-0008: interne Logik von src/bm.ts (Fakes für Port und Chat, steuerbare Uhr, echte SQLite)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BattlemetricsError, type Battlemetrics, type BmOnlinePlayer } from '../src/battlemetrics/ports.js';
import { createBm } from '../src/bm.js';
import type { ChatPort } from '../src/chat.js';
import { openDb } from '../src/db/index.js';

function setup() {
  const clock = { t: Date.parse('2026-12-07T10:00:00Z') };
  const sent: string[] = [];
  const logs: string[] = [];
  const state: { players: BmOnlinePlayer[]; error?: BattlemetricsError; calls: number } = { players: [], calls: 0 };
  const bm: Battlemetrics = {
    async searchServers() {
      return [{ id: '42', name: 'Srv', players: 0, maxPlayers: 10 }];
    },
    async server() {
      state.calls++;
      if (state.error) throw state.error;
      return {
        server: { id: '42', name: 'Srv', players: state.players.length, maxPlayers: 10 },
        players: state.players,
      };
    },
    async player() {
      return { id: '9', name: 'Zed', online: false, lastSeen: null };
    },
  };
  const chat = {
    send: async (_channelId: number, text: string) => {
      sent.push(text);
      return 1;
    },
  } as unknown as ChatPort;
  const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rcp8-')), 'x.sqlite'));
  const mod = createBm({
    db,
    bm,
    chat,
    active: () => ({ relayId: 'r', name: 'Srv' }),
    isStaff: () => true,
    channelFor: () => 5,
    formatDuration: (ms) => `${Math.floor(ms / 60_000)} min`,
    now: () => clock.t,
    log: (a, t) => logs.push(`${a}: ${t}`),
  });
  return { mod, clock, sent, logs, state };
}

describe('bm', () => {
  it('ordnet zu, meldet Login/Logout nur für Getrackte, nicht beim ersten Abruf', async () => {
    const { mod, clock, sent, state } = setup();
    state.players = [{ id: '1', name: 'Anna', sessionStart: clock.t - 5 * 60_000 }];
    await mod.poll();
    expect(mod.players()).toContain('1. Anna – 5 min');
    expect(await mod.track('anna')).toContain('getrackt: Anna (Gruppe Allgemein)');
    expect(await mod.track('1 allgemein')).toContain('schon getrackt');
    state.players = [{ id: '2', name: 'Bob', sessionStart: null }];
    clock.t += 60_000;
    await mod.poll();
    expect(sent).toEqual(['Logout: Anna (Allgemein) nach 6 min']);
    expect(mod.tracked()).toContain('Anna – offline seit 0 min');
  });

  it('pausiert bei Limit und schreibt eine Log-Zeile je Wechsel', async () => {
    const { mod, clock, logs, state } = setup();
    await mod.poll();
    state.error = new BattlemetricsError('RATE_LIMITED', 'limit', 120_000);
    clock.t += 60_000;
    await mod.poll();
    const calls = state.calls;
    clock.t += 60_000;
    await mod.poll();
    expect(state.calls).toBe(calls);
    expect(mod.statusLine()).toBe('Battlemetrics: Limit erreicht (letzter Stand vor 2 min)');
    expect(logs.filter((l) => l.startsWith('bm: Limit'))).toHaveLength(1);
  });
});
