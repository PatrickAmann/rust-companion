// RCP-0046: Spieler im Tracker per SteamID oder Namen finden. RCP-0061: der eigene Tracker der App (Abgleich
// `matchSteamId`, Community-Namensabfrage, Kandidaten, Brücke, Probe-Fakes) ist entfallen; hier bleiben die Erkennung
// der Eingabe (`classifyInput`, die App nutzt sie für „Spieler hinzufügen“ am Companion-Server) und die Namenssuche
// `searchPlayers` des Kerns (nutzt der Companion-Server). Kein Netz; alle SteamIDs sind erfunden.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { classifyInput } from '../apps/desktop/src/main/trackerinput.js';
import { BattlemetricsApi } from '../packages/core/src/battlemetrics/api.js';

const T0 = Date.parse('2026-12-09T12:00:00Z');
const HOUR = 3_600_000;
const TOKEN = 'geheim-0123456789-abcdefghij';
const STEAM_A = '76561190000000201';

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

  it('[AK Bot unverändert] die Namenssuche ist optional; `GET`-Anfragen sehen aus wie bisher; `matchSteamId` gibt es seit RCP-0061 nicht mehr', async () => {
    const { api: bm, calls } = api({ status: 200, body: { data: [] } });
    await bm.searchServers('x');
    expect(Object.keys(calls[0]!.init).sort()).toEqual(['headers', 'signal']);
    expect(calls[0]!.init.headers).toEqual({ Authorization: `Bearer ${TOKEN}`, Accept: 'application/json' });
    const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
    const ports = read('packages/core/src/battlemetrics/ports.ts');
    expect(ports).toMatch(/searchPlayers\?\(/);
    for (const f of ['packages/core/src/battlemetrics/ports.ts', 'packages/core/src/battlemetrics/api.ts']) {
      expect(read(f)).not.toMatch(/matchSteamId|players\/match/);
    }
    // RCP-0053: die Namenssuche des Companion-Servers nutzt `searchPlayers` (Kandidaten), nur im Kern-Modul
    for (const f of ['packages/core/src/app.ts', 'apps/bot/src/main.ts']) expect(read(f)).not.toMatch(/searchPlayers/);
  });
});
