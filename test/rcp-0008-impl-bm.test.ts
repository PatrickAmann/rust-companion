// RCP-0008: interne Logik von src/bm.ts (Fakes für Port und Chat, steuerbare Uhr, echte SQLite)
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { BattlemetricsApi } from '../packages/core/src/battlemetrics/api.js';
import { neutral } from '../packages/core/src/rustplus/ports.js';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
} from '../packages/core/src/battlemetrics/ports.js';
import { createBm } from '../packages/core/src/bm.js';
import type { ChatPort } from '../packages/core/src/chat.js';
import { openDb } from '../packages/core/src/db/index.js';

function setup() {
  const clock = { t: Date.parse('2026-12-07T10:00:00Z') };
  const sent: string[] = [];
  const logs: string[] = [];
  const state: {
    players: BmOnlinePlayer[];
    error?: BattlemetricsError;
    searchError?: BattlemetricsError;
    calls: number;
    searches: number;
    /** laufen am Anfang je eines `server()`-Aufrufs, der Reihe nach */
    hooks: Array<() => Promise<void>>;
  } = { players: [], calls: 0, searches: 0, hooks: [] };
  const bm: Battlemetrics = {
    async searchServers() {
      state.searches++;
      if (state.searchError) throw state.searchError;
      return [{ id: '42', name: 'Srv', players: 0, maxPlayers: 10 }];
    },
    async server() {
      state.calls++;
      await state.hooks.shift()?.();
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

  it('Limit-Pause gilt auch für Befehle: keine Anfrage', async () => {
    const { mod, clock, state } = setup();
    await mod.poll();
    state.error = new BattlemetricsError('RATE_LIMITED', 'limit', 600_000);
    clock.t += 60_000;
    await mod.poll();
    const calls = state.calls;
    expect(await mod.bm('a', '42')).toBe('Battlemetrics: Limit erreicht');
    expect(await mod.track('https://www.battlemetrics.com/players/9')).toBe('Battlemetrics: Limit erreicht');
    expect(state.calls).toBe(calls);
  });

  it('Zahl unter 100000 ist Listennummer: passt sie nicht, „nicht gefunden“ ohne Anfrage', async () => {
    const { mod, state } = setup();
    expect(await mod.track('3')).toBe('nicht gefunden');
    state.players = [{ id: '1', name: 'Anna', sessionStart: null }];
    await mod.poll();
    const calls = state.calls;
    expect(await mod.track('41')).toBe('nicht gefunden');
    expect(state.calls).toBe(calls);
  });

  it('Nicht-BM-Fehler wird geworfen, ist kein „nicht erreichbar“ und startet keinen Backoff', async () => {
    const { mod, logs, state } = setup();
    state.error = new TypeError('kaputt') as unknown as BattlemetricsError;
    await expect(mod.poll()).rejects.toThrow('kaputt');
    expect(mod.statusLine()).not.toContain('nicht erreichbar');
    expect(logs.filter((l) => l.includes('nicht erreichbar'))).toHaveLength(0);
    const calls = state.calls;
    await expect(mod.poll()).rejects.toThrow('kaputt');
    expect(state.calls).toBe(calls + 1);
  });

  it('NOT_FOUND aus der Namenssuche ist „kein Treffer“; nächste Suche erst nach 10 min', async () => {
    const { mod, clock, state } = setup();
    state.searchError = new BattlemetricsError('NOT_FOUND', 'nix');
    await mod.poll();
    expect(mod.statusLine()).toBe('Battlemetrics: kein Server zugeordnet');
    clock.t += 60_000;
    await mod.poll();
    expect(state.searches).toBe(1);
    clock.t += 10 * 60_000;
    await mod.poll();
    expect(state.searches).toBe(2);
  });

  it('Pause eines gleichzeitigen Abrufs bleibt, wenn `bm` die Zuordnung setzt', async () => {
    const { mod, state } = setup();
    await mod.poll();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    state.hooks = [
      () => gate,
      async () => {
        throw new BattlemetricsError('RATE_LIMITED', 'limit', 600_000);
      },
    ];
    const command = mod.bm('a', '42');
    await mod.poll();
    const calls = state.calls;
    release();
    await command;
    expect(state.calls).toBe(calls);
    expect(mod.statusLine()).toContain('Limit erreicht');
  });

  it('Anführungszeichen mit Rest dahinter zeigen die Aufrufhilfe', async () => {
    const { mod, state } = setup();
    state.players = [{ id: '1', name: 'Anna', sessionStart: null }];
    await mod.poll();
    expect(await mod.track('1 "Raid" Team')).toContain('Aufruf:');
    expect(mod.untrack('"Raid" Team alle')).toContain('Aufruf:');
    expect(mod.tracked()).toBe('keine Spieler getrackt');
  });

  it('unbekannter zugeordneter Server: eigener Grund mit Hinweis', async () => {
    const { mod, state } = setup();
    state.error = new BattlemetricsError('NOT_FOUND', 'weg');
    await mod.poll();
    expect(mod.statusLine()).toContain('zugeordneter Server unbekannt');
    expect(mod.statusLine()).toContain('!rust bm <id>');
  });

  it('Gruppenname in Anführungszeichen ohne die Zeichen', async () => {
    const { mod, state } = setup();
    state.players = [{ id: '1', name: 'Anna', sessionStart: null }];
    await mod.poll();
    expect(await mod.track('1 "Raid Team"')).toBe('getrackt: Anna (Gruppe Raid Team)');
    expect(mod.untrack('"Raid Team" alle')).toBe('Gruppe Raid Team entfernt (1 Spieler)');
  });

  it('settled bleibt offen, bis der laufende Abruf fertig ist', async () => {
    const { mod, state } = setup();
    await mod.poll();
    let release!: () => void;
    state.hooks = [() => new Promise<void>((r) => (release = r))];
    const run = mod.poll();
    let done = false;
    const settled = mod.settled().then(() => (done = true));
    await new Promise((r) => setTimeout(r, 10));
    expect(done).toBe(false);
    release();
    await settled;
    await run;
    expect(done).toBe(true);
  });
});

describe('bm Relog', () => {
  async function relogSetup(first: number | null, second: number | null, tracked = true) {
    const { mod, clock, sent, state } = setup();
    state.players = [{ id: '1', name: 'Anna', sessionStart: first === null ? null : clock.t + first }];
    await mod.poll();
    if (tracked) await mod.track('anna');
    state.players = [{ id: '1', name: 'Anna', sessionStart: second === null ? null : clock.t + second }];
    clock.t += 60_000;
    await mod.poll();
    return { mod, sent };
  }

  it('meldet Logout mit Dauer der alten Sitzung und danach Login', async () => {
    const { sent } = await relogSetup(-10 * 60_000, 50_000);
    expect(sent).toEqual(['Logout: Anna (Allgemein) nach 10 min', 'Login: Anna (Allgemein)']);
  });

  it('meldet einen Sprung unter 1 min nicht', async () => {
    const { sent } = await relogSetup(-10 * 60_000, -10 * 60_000 + 60_000);
    expect(sent).toEqual([]);
  });

  it('meldet für nicht getrackte Spieler nichts', async () => {
    const { sent } = await relogSetup(-10 * 60_000, 50_000, false);
    expect(sent).toEqual([]);
  });

  it('meldet beim ersten Abruf nichts', async () => {
    const { mod, clock, sent, state } = setup();
    await mod.track('https://www.battlemetrics.com/players/9');
    state.players = [{ id: '9', name: 'Zed', sessionStart: clock.t - 10 * 60_000 }];
    await mod.poll();
    expect(sent).toEqual([]);
  });

  it('erkennt bei sessionStart null kein Relog', async () => {
    expect((await relogSetup(null, 50_000)).sent).toEqual([]);
    expect((await relogSetup(-10 * 60_000, null)).sent).toEqual([]);
  });
});

describe('neutral', () => {
  it('entschärft Erwähnungen und kürzt', () => {
    expect(neutral('a\n<@5>', 10)).toBe('a <\u200b@5>');
    expect(neutral('abcdef', 3)).toBe('abc');
  });
});

describe('BattlemetricsApi ungültige Antworten', () => {
  const api = (body: unknown) =>
    new BattlemetricsApi('t', (async () => new Response(JSON.stringify(body))) as unknown as typeof fetch);
  it.each([null, [], { data: null }, { data: { id: '1' }, included: 'x' }, { data: { id: '1' }, included: {} }])(
    'UNAVAILABLE für %j',
    async (body) => {
      await expect(api(body).server('1')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
      await expect(api(body).player('1', '2')).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    },
  );
});
