// RCP-0046: Spieler im Tracker der Desktop-App per SteamID oder Namen finden. Eigene Uhr, unechtes Battlemetrics,
// unechte Steam-Namen; kein Netz. Alle SteamIDs sind erfunden (unterhalb des Bereichs echter Konten).
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  createFakeBm,
  createFakeSteamNames,
  FAKE_BM_NAMESAKE,
  FAKE_BM_OFFLINE,
  FAKE_BM_SERVERS,
  FAKE_BM_TOKEN,
  FAKE_STEAM,
} from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { parseSteamProfile, steamProfiles, type SteamNameResult } from '../apps/desktop/src/main/steamname.js';
import {
  CANDIDATES_MAX,
  createTracker,
  LOOKUP_KEEP_MS,
  MATCH_EMPTY_MAX,
  MATCH_MAX,
  POLL_MS,
  USER_MIN_MS,
} from '../apps/desktop/src/main/tracker.js';
import { classifyInput } from '../apps/desktop/src/main/trackerinput.js';
import { CHANNELS, type TrackerAddResult } from '../apps/desktop/src/shared/api.js';
import { BattlemetricsApi } from '../packages/core/src/battlemetrics/api.js';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
  type BmPlayerFound,
} from '../packages/core/src/battlemetrics/ports.js';
import { openDb } from '../packages/core/src/db/index.js';
import { rustState } from '../packages/core/src/db/schema.js';

const T0 = Date.parse('2026-12-09T12:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const TOKEN = 'geheim-0123456789-abcdefghij';
const TOKEN2 = 'geheim-zweiter-token-9876543210';
const STEAM_A = '76561190000000201';
const STEAM_B = '76561190000000202';
const NAMES: Record<string, string> = { '4242': 'Fern', '4243': 'Fernweh', '4244': 'Ferndale' };

/** Unechtes Battlemetrics: Abgleich und Namenssuche einstellbar, zählt die Anfragen je Art */
function fakeBm() {
  const calls = { search: 0, server: 0, player: 0, match: 0, players: 0 };
  const state = {
    online: [] as BmOnlinePlayer[],
    /** Antwort des Abgleichs je SteamID; ein Fehler: Token ohne Zugriff o. Ä. */
    match: {} as Record<string, string[]>,
    matchFail: undefined as BattlemetricsError | undefined,
    found: [] as BmPlayerFound[],
    playersFail: undefined as BattlemetricsError | undefined,
    asked: [] as string[],
    hold: undefined as Promise<void> | undefined,
  };
  const api = (): Battlemetrics => ({
    async searchServers() {
      calls.search++;
      return [];
    },
    async server(id) {
      calls.server++;
      return { server: { id, name: `BM ${id}`, players: 0, maxPlayers: 100 }, players: state.online };
    },
    async player(id) {
      calls.player++;
      const name = NAMES[id];
      if (!name) throw new BattlemetricsError('NOT_FOUND', 'Battlemetrics kennt das nicht');
      return { id, name, online: false, lastSeen: T0 - HOUR };
    },
    async matchSteamId(steamId) {
      calls.match++;
      if (state.hold) await state.hold;
      if (state.matchFail) throw state.matchFail;
      return (state.match[steamId] ?? []).map((id) => ({ id }));
    },
    async searchPlayers(name, serverId) {
      calls.players++;
      state.asked.push(`${serverId}:${name}`);
      if (state.playersFail) throw state.playersFail;
      return state.found;
    },
  });
  return { api, calls, state };
}

function fakeSteam() {
  const state = {
    names: { [STEAM_A]: 'Fern', [STEAM_B]: 'X' } as Record<string, string>,
    result: undefined as SteamNameResult | undefined,
    calls: [] as string[],
  };
  return {
    state,
    port: {
      async name(steamId: string): Promise<SteamNameResult> {
        state.calls.push(steamId);
        if (state.result) return state.result;
        const name = state.names[steamId];
        return name ? { ok: true, name } : { ok: false, why: 'unknown' };
      },
    },
  };
}

async function ready(opts: { noSteam?: boolean; noMapping?: boolean } = {}) {
  const db = openDb(':memory:');
  const time = { t: T0 };
  const bm = fakeBm();
  const steam = fakeSteam();
  const logs: string[] = [];
  const tracker = createTracker({
    db,
    store: createStore(db),
    active: () => ({ relayId: 'r1', name: 'Monthly EU' }),
    now: () => time.t,
    log: (area, text) => void logs.push(`${area} ${text}`),
    api: bm.api,
    steam: opts.noSteam ? undefined : steam.port,
    onEvent: () => {},
    onChange: () => {},
    offset: () => 0,
  });
  expect(await tracker.setToken(TOKEN)).toMatchObject({ ok: true });
  if (!opts.noMapping) expect(await tracker.assign('777')).toMatchObject({ ok: true });
  /** Nächste Suche: nach dem Mindestabstand */
  const add = async (input: string, group = '') => {
    time.t += USER_MIN_MS;
    return tracker.add(input, group);
  };
  const members = () => tracker.state().groups.flatMap((g) => g.members.map((m) => [g.name, m.id, m.name, m.steamId]));
  return { db, time, bm, steam, logs, tracker, add, members };
}

const lookupOf = (r: TrackerAddResult) => {
  if (!r.ok || r.tracked) throw new Error(`keine Kandidatenliste: ${JSON.stringify(r)}`);
  return r.lookup;
};
const found = (id: string, name: string, online: boolean | null = false, lastSeen: number | null = T0 - HOUR) => ({
  id,
  name,
  online,
  lastSeen,
});

describe('RCP-0046 Eingabe erkennen', () => {
  it('[AK Eingabe] SteamID64, Steam-Profiladresse, BM-ID, BM-Adresse, Name', () => {
    expect(classifyInput(` ${STEAM_A} `)).toEqual({ kind: 'steam', steamId: STEAM_A });
    for (const url of [
      `https://steamcommunity.com/profiles/${STEAM_A}`,
      `https://steamcommunity.com/profiles/${STEAM_A}/`,
      `http://www.steamcommunity.com/profiles/${STEAM_A}/?l=german`,
      `steamcommunity.com/profiles/${STEAM_A}`,
      `HTTPS://STEAMCOMMUNITY.COM/profiles/${STEAM_A}#x`,
    ]) {
      expect(classifyInput(url)).toEqual({ kind: 'steam', steamId: STEAM_A });
    }
    expect(classifyInput('4242')).toEqual({ kind: 'bm', id: '4242' });
    expect(classifyInput('123456789012')).toEqual({ kind: 'bm', id: '123456789012' });
    expect(classifyInput('https://www.battlemetrics.com/players/4242')).toEqual({ kind: 'bm', id: '4242' });
    expect(classifyInput('  Fern  ')).toEqual({ kind: 'name', name: 'Fern' });
    expect(classifyInput('[GER] Kraft werk')).toEqual({ kind: 'name', name: '[GER] Kraft werk' });
    expect(classifyInput('x'.repeat(100))).toEqual({ kind: 'name', name: 'x'.repeat(64) });
    // Steuerzeichen und Zeilenumbrüche werden zu einem Leerzeichen
    expect(classifyInput('Fe\u0000rn\nweh')).toEqual({ kind: 'name', name: 'Fe rn weh' });
  });

  it('[AK Eingabe] Vanity-Adressen, falsche SteamIDs, fremde Adressen und zu kurze Namen werden abgelehnt', () => {
    const bad = (input: string) => {
      const r = classifyInput(input);
      expect(r.kind, input).toBe('bad');
      return r.kind === 'bad' ? r.text : '';
    };
    expect(bad('https://steamcommunity.com/id/irgendwer')).toMatch(/löst die App nicht auf.*17-stellige SteamID64/);
    expect(bad('steamcommunity.com/id/irgendwer/')).toContain('17-stellige');
    // 17 Ziffern mit falschem Anfang, 16 und 18 Ziffern, 13 Ziffern (weder BM-ID noch SteamID)
    for (const id of ['86561190000000201', '7656119000000020', '765611900000002011', '1234567890123']) {
      expect(bad(id)).toContain('keine SteamID64');
    }
    expect(bad('https://steamcommunity.com/profiles/123')).toContain('keine SteamID64');
    expect(bad('https://steamcommunity.com/groups/x')).toContain('keine Steam-Profiladresse');
    expect(bad('STEAM_0:1:12345')).toContain('keine SteamID64');
    expect(bad('[U:1:12345]')).toContain('keine SteamID64');
    expect(bad('https://example.org/profiles/' + STEAM_A)).toContain('Diese Adresse kennt die App nicht');
    expect(bad('https://steamcommunity.com.evil.example/profiles/' + STEAM_A)).toContain('Diese Adresse');
    expect(bad('https://www.battlemetrics.com/servers/rust/777')).toContain('Diese Adresse');
    expect(bad('ab')).toContain('mindestens 3 Zeichen');
    expect(bad('   ')).toContain('Bitte');
  });
});

describe('RCP-0046 Steam-Profilname', () => {
  const xml = (name: string) =>
    `<?xml version="1.0"?><profile><steamID64>1</steamID64><steamID><![CDATA[${name}]]></steamID></profile>`;
  const res = (status: number, body = '', headers: Record<string, string> = {}) =>
    new Response(status >= 300 && status < 400 ? null : body, { status, headers });

  it('[AK Steam] liest den Namen aus der XML-Fassung; ohne Namen oder mit Fehler: unbekannt', () => {
    expect(parseSteamProfile(xml('Fern <b>'))).toBe('Fern <b>');
    expect(parseSteamProfile('<profile><steamID>A &amp; B &lt;x&gt;</steamID></profile>')).toBe('A & B <x>');
    expect(
      parseSteamProfile('<response><error><![CDATA[The specified profile could not be found.]]></error></response>'),
    ).toBeNull();
    expect(parseSteamProfile('<profile><steamID><![CDATA[]]></steamID></profile>')).toBeNull();
    expect(parseSteamProfile('<html>kein XML</html>')).toBeNull();
  });

  it('[AK Steam] eine Anfrage an steamcommunity.com ohne Zugangsdaten; Weiterleitung nur auf demselben Host', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const answers = [res(302, '', { Location: '/id/irgendwer/?xml=1' }), res(200, xml('Fern'))];
    const port = steamProfiles((async (url: URL, init: RequestInit) => {
      calls.push({ url: String(url), init });
      return answers.shift()!;
    }) as unknown as typeof fetch);
    expect(await port.name(STEAM_A)).toEqual({ ok: true, name: 'Fern' });
    expect(calls.map((c) => c.url)).toEqual([
      `https://steamcommunity.com/profiles/${STEAM_A}/?xml=1`,
      'https://steamcommunity.com/id/irgendwer/?xml=1',
    ]);
    expect(calls[0]!.init.redirect).toBe('manual');
    expect(JSON.stringify(calls[0]!.init.headers)).not.toMatch(/authorization|cookie/i);
  });

  it('[AK Steam] fremder Host, http, zu viele Sprünge, Fehlerstatus, Netzfehler: nicht erreichbar; 404 und kein Name: unbekannt', async () => {
    const run = async (...answers: (Response | Error)[]) => {
      let n = 0;
      const port = steamProfiles((async () => {
        n++;
        const a = answers.shift() ?? res(302, '', { Location: '/weiter' });
        if (a instanceof Error) throw a;
        return a;
      }) as unknown as typeof fetch);
      return [await port.name(STEAM_A), n] as const;
    };
    expect(await run(res(302, '', { Location: 'https://evil.example/x' }))).toEqual([
      expect.objectContaining({ ok: false, why: 'unavailable' }),
      1,
    ]);
    expect(await run(res(302, '', { Location: 'http://steamcommunity.com/x' }))).toEqual([
      expect.objectContaining({ ok: false, why: 'unavailable' }),
      1,
    ]);
    expect(await run()).toEqual([expect.objectContaining({ ok: false, why: 'unavailable' }), 4]);
    expect(await run(res(503))).toEqual([expect.objectContaining({ ok: false, why: 'unavailable' }), 1]);
    expect(await run(new Error('ECONNRESET'))).toEqual([expect.objectContaining({ ok: false, why: 'unavailable' }), 1]);
    expect(await run(res(404))).toEqual([{ ok: false, why: 'unknown' }, 1]);
    expect(await run(res(200, '<response><error>x</error></response>'))).toEqual([{ ok: false, why: 'unknown' }, 1]);
    // keine SteamID: keine Anfrage
    let asked = 0;
    const port = steamProfiles((async () => (asked++, res(200, xml('x')))) as unknown as typeof fetch);
    expect(await port.name('../../x')).toEqual({ ok: false, why: 'unknown' });
    expect(asked).toBe(0);
  });

  it('[Nachtrag] Laufzeit ohne sichtbare Weiterleitung (`opaqueredirect`): folgen lassen, Ziel prüfen; Fehlerart ohne SteamID', async () => {
    const opaque = { type: 'opaqueredirect', status: 0, ok: false, headers: new Headers() } as unknown as Response;
    const final = (url: string, body: string) =>
      ({
        type: 'basic',
        status: 200,
        ok: true,
        url,
        headers: new Headers(),
        text: async () => body,
      }) as unknown as Response;
    const modes: string[] = [];
    const same = steamProfiles((async (_url: URL, init: RequestInit) => {
      modes.push(String(init.redirect));
      return init.redirect === 'manual' ? opaque : final('https://steamcommunity.com/id/irgendwer/?xml=1', xml('Fern'));
    }) as unknown as typeof fetch);
    expect(await same.name(STEAM_A)).toEqual({ ok: true, name: 'Fern' });
    expect(modes).toEqual(['manual', 'follow']);
    const other = steamProfiles((async (_url: URL, init: RequestInit) =>
      init.redirect === 'manual' ? opaque : final('https://evil.example/x', xml('Fern'))) as unknown as typeof fetch);
    const r = await other.name(STEAM_A);
    expect(r).toEqual({ ok: false, why: 'unavailable', detail: 'Weiterleitung auf fremden Host' });
    // Fehlerstatus und Netzfehler nennen nur die Art
    const status = steamProfiles((async () => res(503, '')) as unknown as typeof fetch);
    expect(await status.name(STEAM_A)).toEqual({ ok: false, why: 'unavailable', detail: 'HTTP 503' });
    // HTTP 429: eigene Antwort mit Pause (ohne Angabe 5 min, mit `Retry-After` dessen Wert, mindestens 1 min)
    const limited = steamProfiles((async () => res(429, '')) as unknown as typeof fetch);
    expect(await limited.name(STEAM_A)).toEqual({ ok: false, why: 'limited', retryMs: 5 * 60_000 });
    const hinted = steamProfiles((async () => res(429, '', { 'Retry-After': '900' })) as unknown as typeof fetch);
    expect(await hinted.name(STEAM_A)).toEqual({ ok: false, why: 'limited', retryMs: 900_000 });
    const short = steamProfiles((async () => res(429, '', { 'Retry-After': '1' })) as unknown as typeof fetch);
    expect(await short.name(STEAM_A)).toEqual({ ok: false, why: 'limited', retryMs: 60_000 });
    const net = steamProfiles((async () => {
      throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } });
    }) as unknown as typeof fetch);
    const n = await net.name(STEAM_A);
    expect(n).toEqual({ ok: false, why: 'unavailable', detail: 'TypeError ENOTFOUND' });
    expect(JSON.stringify([r, n])).not.toContain(STEAM_A);
  });

  it('[AK Steam] Zeitlimit: eine hängende Anfrage wird abgebrochen', async () => {
    vi.useFakeTimers();
    try {
      const port = steamProfiles(
        ((_: URL, init: RequestInit) =>
          new Promise((_resolve, reject) => {
            init.signal!.addEventListener('abort', () => reject(new Error('abgebrochen')));
          })) as unknown as typeof fetch,
      );
      const pending = port.name(STEAM_A);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toEqual(expect.objectContaining({ ok: false, why: 'unavailable' }));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('RCP-0046 Battlemetrics-API (Kern, additiv)', () => {
  function api(...answers: { status: number; body?: unknown; headers?: Record<string, string> }[]) {
    const calls: { url: string; init: RequestInit }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      const a = answers.shift()!;
      return new Response(JSON.stringify(a.body ?? {}), { status: a.status, headers: a.headers });
    }) as unknown as typeof fetch;
    return { api: new BattlemetricsApi(TOKEN, fetchImpl), calls };
  }

  it('[AK Abgleich] `POST /players/match` mit der SteamID im Körper; Treffer aus `relationships.player`', async () => {
    const { api: bm, calls } = api({
      status: 200,
      body: {
        data: [
          { type: 'identifier', id: '1', relationships: { player: { data: { type: 'player', id: '4242' } } } },
          { type: 'identifier', id: '2', relationships: { player: { data: { type: 'player', id: '4242' } } } },
          { type: 'identifier', id: '3', relationships: { player: { data: { type: 'player', id: '4243' } } } },
          { type: 'identifier', id: '4', relationships: {} },
          { type: 'identifier', id: '5', relationships: { player: { data: { type: 'player', id: 'x<y' } } } },
          null,
        ],
      },
    });
    expect(await bm.matchSteamId(STEAM_A)).toEqual([{ id: '4242' }, { id: '4243' }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe('https://api.battlemetrics.com/players/match');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      data: [{ type: 'identifier', attributes: { type: 'steamID', identifier: STEAM_A } }],
    });
    expect(calls[0]!.init.headers).toMatchObject({
      Authorization: `Bearer ${TOKEN}`,
      'Content-Type': 'application/json',
    });
  });

  it('[AK Abgleich] leer, ohne Zugriff (401/403/400/404), Limit, unlesbar: Fehler wie bei den übrigen Aufrufen, nie mit Token', async () => {
    expect(await api({ status: 200, body: { data: [] } }).api.matchSteamId(STEAM_A)).toEqual([]);
    for (const [status, code] of [
      [401, 'UNAUTHORIZED'],
      [403, 'UNAUTHORIZED'],
      [400, 'NOT_FOUND'],
      [404, 'NOT_FOUND'],
      [500, 'UNAVAILABLE'],
    ] as const) {
      const e = await api({ status })
        .api.matchSteamId(STEAM_A)
        .catch((x: unknown) => x);
      expect(e).toBeInstanceOf(BattlemetricsError);
      expect((e as BattlemetricsError).code).toBe(code);
      expect((e as Error).message).not.toContain(TOKEN);
      expect((e as Error).message).not.toContain(STEAM_A);
    }
    await expect(api({ status: 429, headers: { 'Retry-After': '7' } }).api.matchSteamId(STEAM_A)).rejects.toMatchObject(
      {
        code: 'RATE_LIMITED',
        retryAfterMs: 7000,
      },
    );
    await expect(api({ status: 200, body: { data: {} } }).api.matchSteamId(STEAM_A)).rejects.toMatchObject({
      code: 'UNAVAILABLE',
    });
  });

  it('[AK Namenssuche] `GET /players` mit Suchtext und Server; online und „zuletzt gesehen“ je Spieler, soweit geliefert', async () => {
    const { api: bm, calls } = api({
      status: 200,
      body: {
        data: [
          {
            type: 'player',
            id: '4242',
            attributes: { name: 'Fern' },
            relationships: {
              servers: {
                data: [
                  { type: 'server', id: '999', meta: { online: true, lastSeen: '2026-12-01T00:00:00Z' } },
                  { type: 'server', id: '777', meta: { online: false, lastSeen: '2026-12-09T11:00:00Z' } },
                ],
              },
            },
          },
          { type: 'player', id: '4243', attributes: { name: 'Fernweh' } },
          { type: 'player', id: 'kaputt', attributes: { name: 'x' } },
        ],
      },
    });
    expect(await bm.searchPlayers('Fern & Co', '777')).toEqual([
      { id: '4242', name: 'Fern', online: false, lastSeen: T0 - HOUR },
      { id: '4243', name: 'Fernweh', online: null, lastSeen: null },
    ]);
    expect(calls[0]!.url).toBe(
      'https://api.battlemetrics.com/players?filter[search]=Fern%20%26%20Co&filter[servers]=777&page[size]=20&include=server&fields[server]=name',
    );
    expect(calls[0]!.init.method).toBeUndefined();
  });

  it('[AK Namenssuche] lehnt die API die Fassung mit `include` ab (400), folgt eine Anfrage ohne; andere Fehler gehen durch', async () => {
    const { api: bm, calls } = api(
      { status: 400 },
      { status: 200, body: { data: [{ type: 'player', id: '4242', attributes: { name: 'Fern' } }] } },
    );
    expect(await bm.searchPlayers('Fern', '777')).toEqual([{ id: '4242', name: 'Fern', online: null, lastSeen: null }]);
    expect(calls.map((c) => c.url)).toEqual([
      expect.stringContaining('&include=server'),
      'https://api.battlemetrics.com/players?filter[search]=Fern&filter[servers]=777&page[size]=20',
    ]);
    const second = api({ status: 429 });
    await expect(second.api.searchPlayers('Fern', '777')).rejects.toMatchObject({ code: 'RATE_LIMITED' });
    expect(second.calls).toHaveLength(1);
    await expect(api({ status: 400 }, { status: 400 }).api.searchPlayers('Fern', '777')).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
  });

  it('[AK Bot unverändert] die neuen Methoden sind optional; `GET`-Anfragen sehen aus wie bisher; der Bot ruft sie nicht', async () => {
    const { api: bm, calls } = api({ status: 200, body: { data: [] } });
    await bm.searchServers('x');
    expect(Object.keys(calls[0]!.init).sort()).toEqual(['headers', 'signal']);
    expect(calls[0]!.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' });
    const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
    const ports = read('packages/core/src/battlemetrics/ports.ts');
    expect(ports).toMatch(/matchSteamId\?\(/);
    expect(ports).toMatch(/searchPlayers\?\(/);
    for (const f of ['packages/core/src/bm.ts', 'packages/core/src/app.ts', 'apps/bot/src/main.ts']) {
      expect(read(f)).not.toMatch(/matchSteamId/);
    }
    // RCP-0053: die Namenssuche des Companion-Servers nutzt `searchPlayers` (Kandidaten), nur im Kern-Modul
    for (const f of ['packages/core/src/app.ts', 'apps/bot/src/main.ts']) expect(read(f)).not.toMatch(/searchPlayers/);
  });
});

describe('RCP-0046 Hinzufügen per SteamID', () => {
  it('[AK direkt] genau ein Treffer: getrackt mit dem Namen von Battlemetrics, SteamID gemerkt, kein Steam-Abruf', async () => {
    const s = await ready();
    s.bm.state.match[STEAM_A] = ['4242'];
    const r = await s.add(`https://steamcommunity.com/profiles/${STEAM_A}`, 'Nachbarn');
    expect(r).toEqual({ ok: true, tracked: true, text: 'Getrackt: Fern (Gruppe Nachbarn)' });
    expect(s.members()).toEqual([['Nachbarn', '4242', 'Fern', STEAM_A]]);
    expect(s.bm.calls).toMatchObject({ match: 1, player: 1, players: 0 });
    expect(s.steam.state.calls).toEqual([]);
    // schon getrackt in derselben Gruppe: verständlich, die SteamID bleibt
    expect(await s.add(STEAM_A, 'Nachbarn')).toEqual({ ok: false, text: 'Schon getrackt: Fern (Nachbarn)' });
    expect(s.members()).toEqual([['Nachbarn', '4242', 'Fern', STEAM_A]]);
  });

  it('[AK direkt] mehrere Treffer: Auswahl mit Namen von Battlemetrics; gewählt wird getrackt und die SteamID gemerkt', async () => {
    const s = await ready();
    s.bm.state.match[STEAM_A] = ['4242', '4243', '999999', '4244'];
    const l = lookupOf(await s.add(STEAM_A));
    expect(l.via).toBe('steam');
    expect(l.note).toContain('mehrere Spieler');
    // der unbekannte Treffer (404) entfällt
    expect(l.candidates.map((c) => [c.id, c.name, c.online, c.lastSeen])).toEqual([
      ['4242', 'Fern', false, T0 - HOUR],
      ['4243', 'Fernweh', false, T0 - HOUR],
      ['4244', 'Ferndale', false, T0 - HOUR],
    ]);
    expect(s.members()).toEqual([]);
    expect(await s.tracker.pick('4243', '')).toEqual({ ok: true, text: 'Getrackt: Fernweh (Gruppe Allgemein)' });
    expect(s.members()).toEqual([['Allgemein', '4243', 'Fernweh', STEAM_A]]);
    expect(s.steam.state.calls).toEqual([]);
    // mehr als MATCH_MAX Treffer: nur so viele werden nachgefragt
    s.bm.state.match[STEAM_B] = ['4242', '4242', ...Array.from({ length: 9 }, (_, i) => `${5000 + i}`)];
    const before = s.bm.calls.player;
    // nur einer davon hat einen Namen: trotzdem Auswahl, nie von selbst getrackt
    expect(lookupOf(await s.add(STEAM_B)).candidates.map((c) => c.id)).toEqual(['4242']);
    expect(s.members()).toHaveLength(1);
    expect(s.bm.calls.player - before).toBe(MATCH_MAX);
  });

  it('[AK Ausweichweg] Token ohne Zugriff: Steam-Name, Namenssuche, Kandidaten; nie von selbst getrackt', async () => {
    const s = await ready();
    s.bm.state.matchFail = new BattlemetricsError('UNAUTHORIZED', 'Battlemetrics lehnt den Token ab (HTTP 403)');
    // auch ein einziger Treffer wird nur angeboten: Namen sind nicht eindeutig
    s.bm.state.found = [found('4242', 'Fern')];
    const l = lookupOf(await s.add(STEAM_A, 'Feinde'));
    expect(l.via).toBe('steamName');
    expect(l.name).toBe('Fern');
    expect(l.note).toBe(
      'Battlemetrics verrät zu Spielern keine SteamID. Gefunden über den Steam-Namen „Fern“; bitte den richtigen Spieler wählen.',
    );
    expect(l.candidates).toEqual([{ id: '4242', name: 'Fern', online: false, lastSeen: T0 - HOUR, groups: [] }]);
    expect(s.members()).toEqual([]);
    expect(s.steam.state.calls).toEqual([STEAM_A]);
    expect(s.bm.state.asked).toEqual(['777:Fern']);
    expect(await s.tracker.pick('4242', 'Feinde')).toEqual({ ok: true, text: 'Getrackt: Fern (Gruppe Feinde)' });
    expect(s.members()).toEqual([['Feinde', '4242', 'Fern', STEAM_A]]);
  });

  it('[AK Sperre] „mit diesem Token nicht möglich“ wird gemerkt: kein zweiter Abgleich; ein neuer Token darf es wieder versuchen', async () => {
    for (const fail of [
      new BattlemetricsError('UNAUTHORIZED', 'x'),
      new BattlemetricsError('NOT_FOUND', 'Battlemetrics kennt das nicht (HTTP 400)'),
    ]) {
      const s = await ready();
      s.bm.state.matchFail = fail;
      s.bm.state.found = [found('4242', 'Fern')];
      lookupOf(await s.add(STEAM_A));
      lookupOf(await s.add(STEAM_A));
      lookupOf(await s.add(STEAM_B.replace(/2$/, '1')));
      expect(s.bm.calls.match).toBe(1);
      expect(s.steam.state.calls).toHaveLength(3);
      expect(s.logs.filter((l) => l.includes('Abgleich per SteamID'))).toEqual([
        `bm Abgleich per SteamID mit diesem Token nicht möglich (${fail.code}); weiter über den Steam-Namen`,
      ]);
      // Token-Wechsel hebt die Sperre auf
      expect(await s.tracker.setToken(TOKEN2)).toMatchObject({ ok: true });
      s.bm.state.matchFail = undefined;
      s.bm.state.match[STEAM_A] = ['4242'];
      expect(await s.add(STEAM_A)).toMatchObject({ ok: true, tracked: true });
      expect(s.bm.calls.match).toBe(2);
    }
  });

  it('[AK Sperre] leere Antworten: Ausweichweg; nach drei leeren ohne je einen Treffer fragt die App nicht mehr ab', async () => {
    const s = await ready();
    s.bm.state.found = [found('4242', 'Fern')];
    for (let i = 0; i < MATCH_EMPTY_MAX + 2; i++) expect(lookupOf(await s.add(STEAM_A)).via).toBe('steamName');
    expect(s.bm.calls.match).toBe(MATCH_EMPTY_MAX);
    // mit einem Treffer zuvor gilt der Zugriff als belegt: leere Antworten sperren nicht
    const t = await ready();
    t.bm.state.match[STEAM_B] = ['4243'];
    t.bm.state.found = [found('4242', 'Fern')];
    expect(await t.add(STEAM_B)).toMatchObject({ ok: true, tracked: true });
    for (let i = 0; i < MATCH_EMPTY_MAX + 2; i++) lookupOf(await t.add(STEAM_A));
    expect(t.bm.calls.match).toBe(MATCH_EMPTY_MAX + 3);
  });

  it('[AK Ausweichweg] kein Steam-Name, Steam nicht erreichbar, zu kurzer Name, kein Treffer, ohne Steam-Zugang', async () => {
    const s = await ready();
    s.bm.state.matchFail = new BattlemetricsError('UNAUTHORIZED', 'x');
    const unknown = await s.add('76561190000000299');
    expect(unknown).toMatchObject({ ok: false });
    expect(unknown.ok ? '' : unknown.text).toMatch(/Steam nennt zu dieser SteamID keinen Profilnamen.*Namen im Spiel/);
    s.steam.state.result = expect.objectContaining({ ok: false, why: 'unavailable' });
    const down = await s.add(STEAM_A);
    expect(down.ok ? '' : down.text).toContain('Steam ist nicht erreichbar');
    s.steam.state.result = undefined;
    const short = await s.add(STEAM_B);
    expect(short.ok ? '' : short.text).toContain('Der Steam-Name „X“ ist für eine Suche zu kurz');
    expect(s.bm.calls.players).toBe(0);
    // Name bekannt, auf dem Server niemand
    const none = lookupOf(await s.add(STEAM_A));
    expect(none.candidates).toEqual([]);
    expect(none.note).toMatch(
      /unter dem Steam-Namen „Fern“.*nie auf diesem Server.*heißt im Spiel anders.*Namen im Spiel/,
    );
    expect(await s.tracker.pick('4242', '')).toMatchObject({ ok: false });
    // ohne Zugang zu Steam (ältere Tests): klare Meldung, kein Absturz
    const t = await ready({ noSteam: true });
    const r = await t.add(STEAM_A);
    expect(r).toEqual({ ok: false, text: 'Zu dieser SteamID kennt Battlemetrics mit diesem Token keinen Spieler.' });
  });

  it('[AK Ausweichweg] der Steam-Name ist fremde Eingabe: gekürzt und ohne Steuerzeichen an Battlemetrics und in den Hinweis', async () => {
    const s = await ready();
    s.bm.state.matchFail = new BattlemetricsError('UNAUTHORIZED', 'x');
    s.steam.state.names[STEAM_A] = `Fe\u0000rn\n<script>${'x'.repeat(200)}`;
    const l = lookupOf(await s.add(STEAM_A));
    expect(l.name).toHaveLength(64);
    expect(l.name.startsWith('Fe rn <script>xxx')).toBe(true);
    expect(s.bm.state.asked).toEqual([`777:${l.name}`]);
  });

  it('[AK Limit] 429 beim Abgleich oder bei der Suche: Meldung, Pause für alle Anfragen, kein Ausweichweg', async () => {
    const s = await ready();
    s.bm.state.matchFail = new BattlemetricsError('RATE_LIMITED', 'Limit', 30_000);
    expect(await s.add(STEAM_A)).toEqual({
      ok: false,
      text: 'Battlemetrics: Limit erreicht. Bitte später erneut versuchen.',
    });
    expect(s.steam.state.calls).toEqual([]);
    const server = s.bm.calls.server;
    await s.tracker.tick(true);
    expect(s.bm.calls.server).toBe(server);
    expect(await s.add('Fern')).toMatchObject({ ok: false, text: expect.stringContaining('Limit erreicht') });
    expect(s.bm.calls.players).toBe(0);
    // nach der Frist weiter; der Abgleich ist nicht gesperrt (Limit ist keine Ablehnung)
    s.time.t += 30_000;
    s.bm.state.matchFail = undefined;
    s.bm.state.match[STEAM_A] = ['4242'];
    expect(await s.add(STEAM_A)).toMatchObject({ ok: true, tracked: true });
    // Limit bei der Namenssuche
    s.bm.state.playersFail = new BattlemetricsError('RATE_LIMITED', 'Limit', 10_000);
    expect(await s.add('Fernweh')).toMatchObject({ ok: false, text: expect.stringContaining('Limit erreicht') });
    s.time.t += 10_000;
    s.bm.state.playersFail = new BattlemetricsError('UNAVAILABLE', 'weg');
    expect(await s.add('Fernweh')).toMatchObject({ ok: false, text: expect.stringContaining('nicht erreichbar') });
    s.bm.state.playersFail = new BattlemetricsError('NOT_FOUND', 'HTTP 400');
    expect(await s.add('Fernweh')).toMatchObject({ ok: false, text: expect.stringContaining('Suche abgelehnt') });
    s.bm.state.playersFail = new BattlemetricsError('UNAUTHORIZED', 'x');
    expect(await s.add('Fernweh')).toMatchObject({ ok: false, text: 'Battlemetrics lehnt den Token ab.' });
  });

  it('[AK Eingabe] Vanity-Adresse und ungültige Eingaben: abgelehnt ohne jede Anfrage', async () => {
    const s = await ready();
    const calls = { ...s.bm.calls };
    const r = await s.add('https://steamcommunity.com/id/irgendwer');
    expect(r.ok ? '' : r.text).toContain('17-stellige SteamID64');
    expect(await s.add('ab')).toMatchObject({ ok: false });
    expect(await s.add('86561190000000201')).toMatchObject({ ok: false });
    expect(await s.add(STEAM_A, 'Gruppe "x"')).toMatchObject({
      ok: false,
      text: expect.stringContaining('Gruppenname'),
    });
    expect(s.bm.calls).toEqual(calls);
    expect(s.steam.state.calls).toEqual([]);
  });

  it('[AK Protokoll] die SteamID steht in keiner Log-Zeile, auch nicht bei Fehlern; in der Datenbank nur am getrackten Spieler', async () => {
    const s = await ready();
    s.bm.state.matchFail = new BattlemetricsError('UNAUTHORIZED', `abgelehnt ${STEAM_A}`);
    s.bm.state.found = [found('4242', 'Fern')];
    lookupOf(await s.add(STEAM_A));
    s.steam.state.result = expect.objectContaining({ ok: false, why: 'unavailable' });
    await s.add(STEAM_A);
    s.steam.state.result = undefined;
    s.bm.state.playersFail = new BattlemetricsError('UNAVAILABLE', `kaputt ${STEAM_A}`);
    await s.add(STEAM_A);
    s.bm.state.playersFail = undefined;
    const stored = () =>
      s.db
        .select()
        .from(rustState)
        .all()
        .filter((r) => r.value.includes(STEAM_A));
    // gesucht, aber niemand getrackt: nichts gemerkt
    lookupOf(await s.add(STEAM_A));
    expect(stored()).toEqual([]);
    expect(await s.tracker.pick('4242', '')).toMatchObject({ ok: true });
    expect(stored().map((r) => [r.key, r.value])).toEqual([['desktopTrackerSteamIds', `{"4242":"${STEAM_A}"}`]]);
    expect(s.logs.join('\n')).not.toMatch(/7656119\d/);
    expect(s.logs.join('\n')).not.toContain('Fern');
    // entfernt der Nutzer den Spieler, fällt auch die SteamID weg
    expect(s.tracker.untrack('4242', null)).toMatchObject({ ok: true });
    expect(stored()).toEqual([]);
  });

  it('[AK Merken] SteamID nur aus eigener Eingabe: Tracken per Name, BM-ID oder Online-Liste merkt keine; Neustart behält sie; Unlesbares fällt weg', async () => {
    const s = await ready();
    s.bm.state.found = [found('4243', 'Fernweh')];
    lookupOf(await s.add('Fernweh'));
    expect(await s.tracker.pick('4243', '')).toMatchObject({ ok: true });
    expect(await s.add('4242')).toMatchObject({ ok: true, tracked: true });
    expect(s.members().map((m) => m[3])).toEqual([null, null]);
    s.bm.state.match[STEAM_A] = ['4244'];
    expect(await s.add(STEAM_A, 'Feinde')).toMatchObject({ ok: true, tracked: true });
    // ein zweites Modul auf derselben Datenbank (Neustart)
    const again = createTracker({
      db: s.db,
      store: createStore(s.db),
      active: () => ({ relayId: 'r1', name: 'Monthly EU' }),
      now: () => s.time.t,
      log: () => {},
      api: s.bm.api,
      onEvent: () => {},
      onChange: () => {},
    });
    const steamOf = () =>
      Object.fromEntries(again.state().groups.flatMap((g) => g.members.map((m) => [m.id, m.steamId])));
    expect(steamOf()).toEqual({ '4243': null, '4242': null, '4244': STEAM_A });
    createStore(s.db).write('desktopTrackerSteamIds', { '4244': 'keine-id', '4242': 7, 'x<y': STEAM_A });
    expect(steamOf()).toEqual({ '4243': null, '4242': null, '4244': null });
    createStore(s.db).write('desktopTrackerSteamIds', [STEAM_A]);
    expect(steamOf()).toEqual({ '4243': null, '4242': null, '4244': null });
  });
});

describe('RCP-0046 Namenssuche und Kandidaten', () => {
  it('[AK Namenssuche] Kandidaten mit online/offline und „zuletzt gesehen“; online laut letztem Abruf; schon getrackte mit Gruppe; höchstens 20', async () => {
    const s = await ready();
    s.bm.state.online = [{ id: '4243', name: 'Fernweh', sessionStart: T0 - 30 * MIN }];
    s.time.t += POLL_MS;
    await s.tracker.tick();
    expect(await s.tracker.track('4243', 'Nachbarn')).toMatchObject({ ok: true });
    s.bm.state.found = [
      found('4242', 'Fern'),
      // die Suche sagt nichts zum Stand, der letzte Abruf schon
      found('4243', 'Fernweh', null, null),
      found('4244', 'Fern\u0000dale <b>', null, null),
      found('4242', 'Fern doppelt'),
      found('x;y', 'kaputt'),
      ...Array.from({ length: 30 }, (_, i) => found(`${6000 + i}`, `Fern${i}`)),
    ];
    const l = lookupOf(await s.add('  Fern '));
    expect(l.via).toBe('name');
    expect(l.note).toContain('Namen sind nicht eindeutig');
    expect(l.candidates).toHaveLength(CANDIDATES_MAX);
    expect(l.max).toBe(CANDIDATES_MAX);
    expect(l.candidates.slice(0, 4)).toEqual([
      { id: '4242', name: 'Fern', online: false, lastSeen: T0 - HOUR, groups: [] },
      { id: '4243', name: 'Fernweh', online: true, lastSeen: null, groups: ['Nachbarn'] },
      { id: '4244', name: 'Fern dale <b>', online: null, lastSeen: null, groups: [] },
      { id: '6000', name: 'Fern0', online: false, lastSeen: T0 - HOUR, groups: [] },
    ]);
    expect(s.bm.state.asked).toEqual(['777:Fern']);
    // kein Treffer
    s.bm.state.found = [];
    const none = lookupOf(await s.add('Niemand'));
    expect(none).toMatchObject({
      candidates: [],
      note: 'Kein Spieler mit „Niemand“ im Namen auf diesem Server gefunden.',
    });
  });

  it('[Nachtrag] Name eines Online-Spielers: genau ein exakter Treffer wird ohne Suche getrackt (wie `!rust track <Name>`)', async () => {
    const s = await ready();
    s.bm.state.online = [
      { id: '4243', name: '.psY', sessionStart: T0 - 30 * MIN },
      { id: '4250', name: 'Doppelt', sessionStart: T0 - 20 * MIN },
      { id: '4251', name: 'doppelt', sessionStart: T0 - 10 * MIN },
    ];
    s.time.t += POLL_MS;
    await s.tracker.tick();
    const before = s.bm.calls.players;
    // Groß-/Kleinschreibung egal, keine Namenssuche bei Battlemetrics
    expect(await s.tracker.add(' .PSY ', 'Nachbarn')).toMatchObject({ ok: true, tracked: true });
    expect(s.bm.calls.players).toBe(before);
    expect(s.tracker.state().groups.flatMap((g) => g.members.map((m) => m.id))).toContain('4243');
    // zwei Spieler heißen so: Auswahl statt Raten
    s.time.t += USER_MIN_MS;
    s.bm.state.found = [found('4250', 'Doppelt'), found('4251', 'doppelt')];
    expect(lookupOf(await s.add('doppelt')).candidates).toHaveLength(2);
    // Teiltreffer: Auswahl (dort stehen auch Offline-Spieler)
    s.time.t += USER_MIN_MS;
    s.bm.state.found = [found('4243', '.psY'), found('4999', '.psYcho')];
    expect(lookupOf(await s.add('.ps')).via).toBe('name');
  });

  it('[AK Takt] Mindestabstand zwischen zwei Suchen; eine laufende Suche sperrt die nächste; BM-ID braucht keine Suche', async () => {
    const s = await ready();
    s.bm.state.found = [found('4242', 'Fern')];
    lookupOf(await s.add('Fern'));
    expect(await s.tracker.add('Fern', '')).toEqual({ ok: false, text: 'Bitte einen Augenblick warten.' });
    expect(await s.tracker.add(STEAM_A, '')).toEqual({ ok: false, text: 'Bitte einen Augenblick warten.' });
    expect(s.bm.calls.players).toBe(1);
    expect(s.bm.calls.match).toBe(0);
    // gleichzeitig: die zweite wird abgelehnt
    s.time.t += USER_MIN_MS;
    let release = () => {};
    s.bm.state.hold = new Promise<void>((resolve) => (release = resolve));
    const first = s.tracker.add(STEAM_A, '');
    s.time.t += USER_MIN_MS;
    expect(await s.tracker.add('Fernweh', '')).toEqual({ ok: false, text: 'Eine Suche läuft bereits.' });
    release();
    lookupOf(await first);
    // BM-ID: eine Anfrage `player`, keine Suche
    const before = { ...s.bm.calls };
    expect(await s.tracker.add('https://www.battlemetrics.com/players/4242', 'Per ID')).toEqual({
      ok: true,
      tracked: true,
      text: 'Getrackt: Fern (Gruppe Per ID)',
    });
    expect(s.bm.calls).toEqual({ ...before, player: before.player + 1 });
  });

  it('[AK Kandidat] nur aus der zuletzt gelieferten Liste; der Name kommt von Battlemetrics, nicht aus der Liste; Liste verfällt', async () => {
    const s = await ready();
    // vor jeder Suche
    expect(await s.tracker.pick('4242', '')).toEqual({
      ok: false,
      text: 'Dieser Spieler stammt nicht aus der letzten Suche. Bitte erneut suchen.',
    });
    // die Suche nennt einen anderen Namen, als Battlemetrics zur ID führt: getrackt wird der von `player(id)`
    s.bm.state.found = [found('4242', 'Ganz anderer Name')];
    lookupOf(await s.add('Ganz'));
    expect(await s.tracker.pick('4243', '')).toMatchObject({
      ok: false,
      text: expect.stringContaining('letzten Suche'),
    });
    expect(s.members()).toEqual([]);
    expect(await s.tracker.pick('4242', '')).toEqual({ ok: true, text: 'Getrackt: Fern (Gruppe Allgemein)' });
    // eine neue Suche ersetzt die Liste
    s.bm.state.found = [found('4243', 'Fernweh')];
    lookupOf(await s.add('Fernweh'));
    expect(await s.tracker.pick('4242', 'Zweite')).toMatchObject({ ok: false });
    // nach 15 Minuten gilt die Liste nicht mehr
    s.time.t += LOOKUP_KEEP_MS + 1;
    expect(await s.tracker.pick('4243', '')).toMatchObject({
      ok: false,
      text: expect.stringContaining('letzten Suche'),
    });
    // ein Kandidat, den Battlemetrics nicht (mehr) kennt
    s.bm.state.found = [found('999999', 'Geist')];
    lookupOf(await s.add('Geist'));
    expect(await s.tracker.pick('999999', '')).toEqual({
      ok: false,
      text: 'Battlemetrics kennt diesen Spieler nicht.',
    });
    // Token-Wechsel und Entfernen verwerfen die Liste
    s.bm.state.found = [found('4243', 'Fernweh')];
    lookupOf(await s.add('Fernweh'));
    expect(await s.tracker.setToken(TOKEN2)).toMatchObject({ ok: true });
    expect(await s.tracker.pick('4243', '')).toMatchObject({
      ok: false,
      text: expect.stringContaining('letzten Suche'),
    });
    s.tracker.removeToken();
    expect(await s.tracker.add('Fernweh', '')).toEqual({ ok: false, text: 'Kein Battlemetrics-Token hinterlegt.' });
    expect(await s.tracker.pick('4243', '')).toEqual({ ok: false, text: 'Kein Battlemetrics-Token hinterlegt.' });
  });

  it('[AK Zuordnung] ohne zugeordneten Battlemetrics-Server keine Suche; Token-Wechsel während der Suche verwirft das Ergebnis', async () => {
    const s = await ready({ noMapping: true });
    expect(await s.add('Fern')).toMatchObject({
      ok: false,
      text: expect.stringContaining('kein Battlemetrics-Server zugeordnet'),
    });
    expect(await s.add(STEAM_A)).toMatchObject({
      ok: false,
      text: expect.stringContaining('kein Battlemetrics-Server zugeordnet'),
    });
    expect(s.bm.calls).toMatchObject({ match: 0, players: 0 });
    const t = await ready();
    let release = () => {};
    t.bm.state.hold = new Promise<void>((resolve) => (release = resolve));
    t.bm.state.match[STEAM_A] = ['4242'];
    const pending = t.add(STEAM_A);
    await Promise.resolve();
    t.tracker.removeToken();
    release();
    expect(await pending).toEqual({ ok: false, text: 'Der Token wurde inzwischen geändert. Bitte erneut suchen.' });
    expect(
      t.db
        .select()
        .from(rustState)
        .all()
        .some((r) => r.value.includes(STEAM_A)),
    ).toBe(false);
  });
});

describe('RCP-0046 Brücke', () => {
  function bridge(withAdd = true) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const tracker = {
      add: async (i: string, g: string) => (calls.push(['add', i, g]), { ok: true, tracked: true, text: 'x' }),
      pick: async (id: string, g: string) => (calls.push(['pick', id, g]), { ok: true }),
    } as unknown as NonNullable<BridgeDeps['tracker']>;
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      tracker: withAdd ? tracker : ({} as never),
      update: {} as never,
      openRelease: () => false,
      viewer: () => 'main',
      trusted: () => true,
    } as never);
    return { handlers, calls };
  }
  const bad = { ok: false, text: 'Ungültige Eingabe.' };

  it('[AK Brücke] Typ und Länge der Eingabe; Kandidaten nur als Ziffernfolge; ohne das Modul keine Kanäle', async () => {
    const { handlers, calls } = bridge();
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(call(CHANNELS.addTrackedPlayer, 7, '')).toEqual(bad);
    expect(call(CHANNELS.addTrackedPlayer, 'x'.repeat(201), '')).toEqual(bad);
    expect(call(CHANNELS.addTrackedPlayer, STEAM_A, null)).toEqual(bad);
    expect(call(CHANNELS.addTrackedPlayer, { toString: () => STEAM_A }, '')).toEqual(bad);
    for (const id of [
      'x',
      '',
      '12; drop',
      '1'.repeat(13),
      4242,
      `https://www.battlemetrics.com/players/4242`,
      STEAM_A,
    ]) {
      expect(call(CHANNELS.pickTrackedPlayer, id, '')).toEqual(bad);
    }
    expect(call(CHANNELS.pickTrackedPlayer, '4242', 'g'.repeat(201))).toEqual(bad);
    expect(calls).toEqual([]);
    expect(await call(CHANNELS.addTrackedPlayer, STEAM_A, 'G')).toEqual({ ok: true, tracked: true, text: 'x' });
    expect(await call(CHANNELS.pickTrackedPlayer, '4242', '')).toEqual({ ok: true });
    expect(calls).toEqual([
      ['add', STEAM_A, 'G'],
      ['pick', '4242', ''],
    ]);
    const old = bridge(false);
    expect(old.handlers.has(CHANNELS.addTrackedPlayer)).toBe(false);
    expect(old.handlers.has(CHANNELS.pickTrackedPlayer)).toBe(false);
  });
});

describe('RCP-0046 Grenzen im Quelltext', () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');

  it('[AK Grenze] keine SteamIDs aus Rust+: Tracker, Eingabe und Steam-Abfrage kennen weder Team noch Konto', () => {
    for (const f of ['tracker.ts', 'trackerinput.ts', 'steamname.ts']) {
      const src = read(`apps/desktop/src/main/${f}`);
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      expect(
        imports.filter((i) => /overview|teamwatch|servers\.js|relay|core\.js|accounts|facepunch|stats|map/.test(i)),
      ).toEqual([]);
      expect(src).not.toMatch(/getTeamInfo|account\(\)|steamId\s*:\s*row\./);
    }
    // die Oberfläche füllt das Feld nie vor und ruft für den Tracker nichts aus Rust+ ab
    const view = read('apps/desktop/src/renderer/views/TrackerView.tsx');
    expect(view).not.toMatch(/rc\.(state|overview|map|stats|cameras)\(/);
    expect(view).not.toMatch(/https?:\/\//);
    // der Kern der App reicht nur den Steam-Zugang durch, keine SteamID
    expect(read('apps/desktop/src/main/core.ts')).toMatch(/steam: opts\.steamNames,/);
  });

  it('[AK Netz] einziges neues Ziel ist steamcommunity.com (Profilname); der Tracker selbst ruft nichts ab', () => {
    const steam = read('apps/desktop/src/main/steamname.ts');
    expect(steam).toContain("const HOST = 'steamcommunity.com';");
    expect([...steam.matchAll(/https?:\/\/[^\s'"`<]+/g)].map((m) => m[0])).toEqual([
      'https://${HOST}/profiles/${steamId}/?xml=1',
    ]);
    expect(steam).toContain("redirect: 'manual'");
    expect(read('apps/desktop/src/main/tracker.ts')).not.toMatch(/fetch\(|steamcommunity/);
    // echte Abfrage nur aus `index.ts`; im Probe-Modus die unechte
    expect(read('apps/desktop/src/main/index.ts')).toMatch(
      /'steamNames' in ports \? ports\.steamNames : steamProfiles\(\)/,
    );
    expect(read('apps/desktop/src/main/core.ts')).not.toContain('steamProfiles');
  });
});

describe('RCP-0046 unechtes Battlemetrics und unechte Steam-Namen (Probe-Modus)', () => {
  it('[AK Probe] gewöhnlicher Probe-Token ohne Zugriff auf den Abgleich, `probe-rcon-…` mit; Namenssuche auch offline', async () => {
    const fake = createFakeBm(() => T0);
    const plain = fake.api(FAKE_BM_TOKEN);
    await expect(plain.matchSteamId!(FAKE_STEAM.one)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    const rcon = fake.api('probe-rcon-token-0123456789');
    expect(await rcon.matchSteamId!(FAKE_STEAM.one)).toEqual([{ id: FAKE_BM_OFFLINE.id }]);
    expect(await rcon.matchSteamId!(FAKE_STEAM.two)).toHaveLength(2);
    expect(await rcon.matchSteamId!(FAKE_STEAM.nobody)).toEqual([]);
    const hits = await plain.searchPlayers!('NOXX', FAKE_BM_SERVERS[0]!.id);
    expect(hits.map((p) => [p.id, p.name, p.online])).toEqual([
      ['900106', 'noxx', true],
      [FAKE_BM_NAMESAKE.id, FAKE_BM_NAMESAKE.name, false],
    ]);
    expect(await plain.searchPlayers!('noxx', FAKE_BM_SERVERS[1]!.id)).toEqual([]);
    expect(await plain.player(FAKE_BM_NAMESAKE.id, FAKE_BM_SERVERS[0]!.id)).toMatchObject({
      name: 'noxx_tv',
      online: false,
    });
    const steam = createFakeSteamNames();
    expect(await steam.names.name(FAKE_STEAM.one)).toEqual({ ok: true, name: 'noxx' });
    expect(await steam.names.name(FAKE_STEAM.unknown)).toEqual({ ok: false, why: 'unknown' });
    expect(steam.requests()).toBe(2);
    // alle Probe-IDs liegen unter dem Bereich echter Konten
    for (const id of Object.values(FAKE_STEAM)) expect(BigInt(id) < 76561197960265728n).toBe(true);
  });
});
