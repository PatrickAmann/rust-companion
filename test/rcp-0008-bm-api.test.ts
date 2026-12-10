// RCP-0008-bm: BattlemetricsApi mit ersetztem fetch, parseBmServerRef/parseBmPlayerRef, loadConfig
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BattlemetricsApi, parseBmPlayerRef, parseBmServerRef } from '../packages/core/src/battlemetrics/api.js';
import { BattlemetricsError } from '../packages/core/src/battlemetrics/ports.js';
import { loadConfig } from '../apps/bot/src/config.js';

const TOKEN = 'eyJSECRETTOKENvalue123';
const SID = '32425690';

interface Call {
  url: URL;
  init: RequestInit;
}
function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
}
function setup(respond: (c: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
    const c = { url: new URL(String(input)), init: init ?? {} };
    calls.push(c);
    return respond(c);
  });
  const api = new BattlemetricsApi(TOKEN, fetchImpl as unknown as typeof fetch);
  return { api, calls, fetchImpl };
}
async function err(p: Promise<unknown>): Promise<BattlemetricsError> {
  try {
    await p;
  } catch (e) {
    return e as BattlemetricsError;
  }
  throw new Error('kein Fehler');
}

const SERVER_BODY = {
  data: {
    type: 'server',
    id: SID,
    attributes: { name: 'RustForNoobs.com | Solo/Duo | Monthly EU', players: 48, maxPlayers: 200 },
  },
  included: [
    {
      type: 'player',
      id: '1001',
      attributes: {
        name: 'Anna',
        private: false,
        positiveMatch: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-12-07T09:00:00.000Z',
      },
      meta: { metadata: [{ key: 'firstTime', value: false }] },
    },
    {
      type: 'player',
      id: '1002',
      attributes: {
        name: 'Bernd',
        private: false,
        positiveMatch: false,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: 'kaputt',
      },
      meta: { metadata: [] },
    },
  ],
};

afterEach(() => {
  vi.useRealTimers();
});

describe('RCP-0008-bm BattlemetricsApi', () => {
  it('[AK nur offizielle API] Header Authorization Bearer und Accept, Basis api.battlemetrics.com', async () => {
    const { api, calls } = setup(() => json({ data: [] }));
    await api.searchServers('x');
    const h = new Headers(calls[0]!.init.headers);
    expect(h.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(h.get('accept')).toBe('application/json');
    expect(calls[0]!.url.origin).toBe('https://api.battlemetrics.com');
  });

  it('[AK Zuordnung] searchServers: URL und Ergebnis', async () => {
    const { api, calls } = setup(() =>
      json({
        data: [
          { type: 'server', id: SID, attributes: { name: 'RustForNoobs', players: 48, maxPlayers: 200 } },
          { type: 'server', id: '5', attributes: { name: 'RustForNoobs 2', players: 3, maxPlayers: 100 } },
        ],
      }),
    );
    const r = await api.searchServers('RustForNoobs | Solo & Duo');
    const u = calls[0]!.url;
    expect(u.pathname).toBe('/servers');
    expect(u.searchParams.get('filter[search]')).toBe('RustForNoobs | Solo & Duo');
    expect(u.searchParams.get('filter[game]')).toBe('rust');
    expect(u.searchParams.get('page[size]')).toBe('10');
    expect(r).toEqual([
      { id: SID, name: 'RustForNoobs', players: 48, maxPlayers: 200 },
      { id: '5', name: 'RustForNoobs 2', players: 3, maxPlayers: 100 },
    ]);
  });

  it('[AK Online-Spieler] server: URL, Spieler, sessionStart aus updatedAt, ungültig → null', async () => {
    const { api, calls } = setup(() => json(SERVER_BODY));
    const r = await api.server(SID);
    expect(calls[0]!.url.pathname).toBe(`/servers/${SID}`);
    expect(calls[0]!.url.searchParams.get('include')).toBe('player');
    expect(r.server).toEqual({
      id: SID,
      name: 'RustForNoobs.com | Solo/Duo | Monthly EU',
      players: 48,
      maxPlayers: 200,
    });
    expect(r.players).toEqual([
      { id: '1001', name: 'Anna', sessionStart: Date.parse('2026-12-07T09:00:00.000Z') },
      { id: '1002', name: 'Bernd', sessionStart: null },
    ]);
  });

  it('[AK Online-Spieler] server ohne included → leere Spielerliste', async () => {
    const { api } = setup(() => json({ data: SERVER_BODY.data }));
    expect((await api.server(SID)).players).toEqual([]);
  });

  const PLAYER_BODY = (serverId: string) => ({
    data: { type: 'player', id: '77', attributes: { name: 'Anna' } },
    included: [
      {
        type: 'server',
        id: '999',
        meta: {
          online: false,
          lastSeen: '2026-01-01T00:00:00.000Z',
          firstSeen: '2025-01-01T00:00:00.000Z',
          timePlayed: 5,
        },
      },
      {
        type: 'server',
        id: serverId,
        meta: {
          online: true,
          lastSeen: '2026-12-07T09:59:00.000Z',
          firstSeen: '2025-01-01T00:00:00.000Z',
          timePlayed: 100,
        },
      },
    ],
  });

  it('[AK Tracker] player: URL, online und lastSeen aus dem passenden Server', async () => {
    const { api, calls } = setup(() => json(PLAYER_BODY(SID)));
    const r = await api.player('77', SID);
    expect(calls[0]!.url.pathname).toBe('/players/77');
    expect(calls[0]!.url.searchParams.get('include')).toBe('server');
    expect(calls[0]!.url.searchParams.get('fields[server]')).toBe('name');
    expect(r).toEqual({ id: '77', name: 'Anna', online: true, lastSeen: Date.parse('2026-12-07T09:59:00.000Z') });
  });

  it('[AK Tracker] player ohne passenden Server → online false, lastSeen null', async () => {
    const { api } = setup(() => json(PLAYER_BODY('555')));
    expect(await api.player('77', SID)).toEqual({ id: '77', name: 'Anna', online: false, lastSeen: null });
  });

  it('[AK Tracker] player ganz ohne included → online false, lastSeen null', async () => {
    const { api } = setup(() => json({ data: PLAYER_BODY(SID).data }));
    expect(await api.player('77', SID)).toEqual({ id: '77', name: 'Anna', online: false, lastSeen: null });
  });

  it.each([
    [401, 'UNAUTHORIZED'],
    [403, 'UNAUTHORIZED'],
    [400, 'NOT_FOUND'],
    [404, 'NOT_FOUND'],
    [500, 'UNAVAILABLE'],
    [502, 'UNAVAILABLE'],
  ])('[AK Fehler] Status %i → %s', async (status, code) => {
    const { api } = setup(() => json({ errors: [{ status, title: 'x' }] }, status));
    const e = await err(api.server(SID));
    expect(e).toBeInstanceOf(BattlemetricsError);
    expect(e.code).toBe(code);
    expect(e.message).not.toContain(TOKEN);
  });

  it('[AK Fehler] 429 mit Retry-After in Sekunden → retryAfterMs', async () => {
    const { api } = setup(() => json({ errors: [] }, 429, { 'Retry-After': '120' }));
    const e = await err(api.server(SID));
    expect(e.code).toBe('RATE_LIMITED');
    expect(e.retryAfterMs).toBe(120_000);
  });

  it('[AK Fehler] 429 ohne Retry-After → 60 s', async () => {
    const { api } = setup(() => json({ errors: [] }, 429));
    const e = await err(api.searchServers('x'));
    expect(e.code).toBe('RATE_LIMITED');
    expect(e.retryAfterMs).toBe(60_000);
  });

  it('[AK Fehler] gilt für alle drei Aufrufe', async () => {
    const { api } = setup(() => json({}, 401));
    for (const p of [api.searchServers('x'), api.server(SID), api.player('1', SID)]) {
      expect((await err(p)).code).toBe('UNAUTHORIZED');
    }
  });

  // Review: ungültiges JSON-Dokument bei Status 200
  it.each([
    ['null', null],
    ['data fehlt', { included: [] }],
    ['included kein Array', { data: SERVER_BODY.data, included: 'x' }],
    ['data ist null', { data: null }],
  ])('[AK Fehler] 200 mit ungültigem Dokument (%s) → UNAVAILABLE statt TypeError (server)', async (_n, body) => {
    const { api } = setup(() => json(body));
    const e = await err(api.server(SID));
    expect(e).toBeInstanceOf(BattlemetricsError);
    expect(e.code).toBe('UNAVAILABLE');
  });

  it.each([
    ['null', null],
    ['data fehlt', {}],
  ])('[AK Fehler] 200 mit ungültigem Dokument (%s) → UNAVAILABLE statt TypeError (searchServers)', async (_n, body) => {
    const { api } = setup(() => json(body));
    const e = await err(api.searchServers('x'));
    expect(e).toBeInstanceOf(BattlemetricsError);
    expect(e.code).toBe('UNAVAILABLE');
  });

  it('[AK Fehler] Netzwerkfehler → UNAVAILABLE, Token nicht in der Meldung', async () => {
    const { api } = setup(() => {
      throw new Error(`connect ECONNREFUSED (Authorization: Bearer ${TOKEN})`);
    });
    const e = await err(api.server(SID));
    expect(e.code).toBe('UNAVAILABLE');
    expect(e.message).not.toContain(TOKEN);
  });

  it('[AK Fehler] Abbruch (AbortError) → UNAVAILABLE', async () => {
    const { api } = setup(() => {
      throw new DOMException('aborted', 'AbortError');
    });
    expect((await err(api.player('1', SID))).code).toBe('UNAVAILABLE');
  });

  it('[AK Fehler] hängende Antwort wird nach 15 s abgebrochen → UNAVAILABLE', async () => {
    vi.useFakeTimers();
    const { api } = setup(
      (c) =>
        new Promise<Response>((_res, rej) => {
          const s = c.init.signal as AbortSignal | undefined;
          s?.addEventListener('abort', () => rej(new DOMException('aborted', 'AbortError')));
        }),
    );
    const p = err(api.server(SID));
    await vi.advanceTimersByTimeAsync(15_100);
    expect((await p).code).toBe('UNAVAILABLE');
  });
});

describe('RCP-0008-bm parseBmServerRef / parseBmPlayerRef', () => {
  it.each([
    ['32425690', '32425690'],
    ['https://www.battlemetrics.com/servers/rust/32425690', '32425690'],
    ['https://battlemetrics.com/servers/rust/32425690', '32425690'],
    ['https://www.battlemetrics.com/servers/rust/32425690/players', '32425690'],
    ['abc', null],
    ['', null],
    ['12a', null],
    ['https://www.battlemetrics.com/players/123', null],
    ['https://www.battlemetrics.com/servers/rust/abc', null],
  ])('Server-Referenz %j → %j', (input, out) => {
    expect(parseBmServerRef(input)).toBe(out);
  });

  it.each([
    ['1234', '1234'],
    ['https://www.battlemetrics.com/players/1234', '1234'],
    ['https://battlemetrics.com/players/1234', '1234'],
    ['https://www.battlemetrics.com/players/1234/sessions', '1234'],
    ['Anna', null],
    ['', null],
    ['https://www.battlemetrics.com/servers/rust/123', null],
  ])('Spieler-Referenz %j → %j', (input, out) => {
    expect(parseBmPlayerRef(input)).toBe(out);
  });
});

describe('RCP-0008-bm loadConfig RC_BM_TOKEN', () => {
  const base = { RC_PISCORD_URL: 'ws://127.0.0.1:3000/ws', RC_DATA_DIR: '/tmp/rc-data' };
  it('[AK Ein-/Ausschalten] ohne RC_BM_TOKEN → bmToken undefined', () => {
    expect((loadConfig({ ...base }) as { bmToken?: string }).bmToken).toBeUndefined();
  });
  it('[AK Ein-/Ausschalten] leer oder nur Leerzeichen → undefined', () => {
    expect((loadConfig({ ...base, RC_BM_TOKEN: '' }) as { bmToken?: string }).bmToken).toBeUndefined();
    expect((loadConfig({ ...base, RC_BM_TOKEN: '   ' }) as { bmToken?: string }).bmToken).toBeUndefined();
  });
  it('[AK Ein-/Ausschalten] Token wird getrimmt', () => {
    expect((loadConfig({ ...base, RC_BM_TOKEN: `  ${TOKEN}\n` }) as { bmToken?: string }).bmToken).toBe(TOKEN);
  });
});
