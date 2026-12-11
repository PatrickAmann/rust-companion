// RCP-0047: Desktop-App, Steam-Profilname über die Steam Web API mit eigenem Schlüssel. Kein Netz: `fetch` und die
// Ports sind nachgebildet; an `api.steampowered.com` geht keine Anfrage.
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  createFakeSteamNames,
  createFakeSteamWeb,
  FAKE_STEAM,
  FAKE_STEAM_KEY,
  FAKE_STEAM_VANITY,
} from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHECK_STEAM_ID, createSteamKey } from '../apps/desktop/src/main/steamkey.js';
import type { SteamNameResult } from '../apps/desktop/src/main/steamname.js';
import {
  STEAM_KEY_RE,
  STEAM_KEY_URL,
  steamWebApi,
  type SteamWebApi,
  type SteamWebId,
  type SteamWebName,
} from '../apps/desktop/src/main/steamweb.js';
import { createTracker, USER_MIN_MS } from '../apps/desktop/src/main/tracker.js';
import { parseVanity } from '../apps/desktop/src/main/trackerinput.js';
import { CHANNELS, type TrackerAddResult } from '../apps/desktop/src/shared/api.js';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmPlayerFound,
} from '../packages/core/src/battlemetrics/ports.js';
import { openDb } from '../packages/core/src/db/index.js';
import { rustState } from '../packages/core/src/db/schema.js';

const T0 = Date.parse('2026-12-11T12:00:00Z');
const HOUR = 3_600_000;
/** Erfundene Schlüssel (32 Hex-Zeichen wie bei Steam, aber ausgedacht) */
const KEY = 'ABCDEF0123456789ABCDEF0123456789';
const KEY2 = '0123456789abcdef0123456789abcdef';
const STEAM_A = '76561190000000201';
const STEAM_B = '76561190000000202';
const BM_TOKEN = 'geheim-0123456789-abcdefghij';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init });

/** `fetch`-Ersatz: merkt Adresse und Optionen jeder Anfrage */
function fetchStub(answer: (url: URL) => Response | Promise<Response>) {
  const seen: { url: URL; init: RequestInit }[] = [];
  const impl = (async (input: URL | string | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ url, init: init ?? {} });
    return answer(url);
  }) as typeof fetch;
  return { impl, seen };
}

describe('RCP-0047 Steam Web API (Abruf)', () => {
  it('[AK Abruf] `GetPlayerSummaries`: Adresse, Schlüssel und SteamID als Parameter, keine Weiterleitung, Name des gefragten Profils', async () => {
    const f = fetchStub(() =>
      json({
        response: {
          players: [
            { steamid: STEAM_B, personaname: 'Falscher' },
            { steamid: STEAM_A, personaname: '  Fern  ', profileurl: 'x' },
          ],
        },
      }),
    );
    expect(await steamWebApi(f.impl).summary(KEY, STEAM_A)).toEqual({ ok: true, name: 'Fern' });
    expect(f.seen).toHaveLength(1);
    const { url, init } = f.seen[0]!;
    expect(url.href).toBe(
      `https://api.steampowered.com/ISteamUser/GetPlayerSummaries/v2/?key=${KEY}&steamids=${STEAM_A}`,
    );
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(JSON.stringify(init.headers)).not.toContain(KEY);
  });

  it('[AK Abruf] leere Liste, fremder Eintrag, kein Name: unbekannt; ungültige SteamID oder Schlüssel anderer Form: keine Anfrage', async () => {
    const empty = fetchStub(() => json({ response: { players: [] } }));
    expect(await steamWebApi(empty.impl).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'unknown' });
    const other = fetchStub(() => json({ response: { players: [{ steamid: STEAM_B, personaname: 'Anderer' }] } }));
    expect(await steamWebApi(other.impl).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'unknown' });
    const blank = fetchStub(() => json({ response: { players: [{ steamid: STEAM_A, personaname: '   ' }] } }));
    expect(await steamWebApi(blank.impl).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'unknown' });
    const none = fetchStub(() => json({ response: {} }));
    expect(await steamWebApi(none.impl).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'unknown' });
    const never = fetchStub(() => json({}));
    expect(await steamWebApi(never.impl).summary(KEY, '123')).toEqual({ ok: false, why: 'unknown' });
    for (const key of ['', 'kurz', 'mit-bindestrich-0123456789abcdef', `${KEY}&steamids=1`, 'x'.repeat(65)]) {
      expect(STEAM_KEY_RE.test(key)).toBe(false);
      expect(await steamWebApi(never.impl).summary(key, STEAM_A)).toMatchObject({ ok: false, why: 'rejected' });
    }
    expect(never.seen).toEqual([]);
  });

  it('[AK Status] 401/403: Schlüssel abgelehnt; 429: Limit mit `Retry-After`; 400/404/5xx, Unlesbares: nicht erreichbar', async () => {
    const status = (code: number, headers: Record<string, string> = {}) =>
      steamWebApi(fetchStub(() => new Response('<html>Access is denied</html>', { status: code, headers })).impl);
    expect(await status(401).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'rejected', detail: 'HTTP 401' });
    expect(await status(403).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'rejected', detail: 'HTTP 403' });
    expect(await status(403).vanity(KEY, 'irgendwer')).toEqual({ ok: false, why: 'rejected', detail: 'HTTP 403' });
    expect(await status(429).summary(KEY, STEAM_A)).toEqual({ ok: false, why: 'limited', retryMs: 5 * 60_000 });
    expect(await status(429, { 'Retry-After': '900' }).summary(KEY, STEAM_A)).toEqual({
      ok: false,
      why: 'limited',
      retryMs: 900_000,
    });
    expect(await status(429, { 'Retry-After': '1' }).vanity(KEY, 'irgendwer')).toMatchObject({ retryMs: 60_000 });
    expect(await status(429, { 'Retry-After': '999999' }).summary(KEY, STEAM_A)).toMatchObject({ retryMs: HOUR });
    for (const code of [400, 404, 405, 500, 503]) {
      expect(await status(code).summary(KEY, STEAM_A)).toEqual({
        ok: false,
        why: 'unavailable',
        detail: `HTTP ${code}`,
      });
    }
    const text = (body: string) => steamWebApi(fetchStub(() => new Response(body, { status: 200 })).impl);
    for (const body of ['<html>', '[]', 'null', '{"response":[]}', '{"response":7}', '']) {
      expect(await text(body).summary(KEY, STEAM_A), body).toEqual({
        ok: false,
        why: 'unavailable',
        detail: 'Antwort unlesbar',
      });
    }
  });

  it('[AK Größe] zu große Antworten werden nicht gelesen (angekündigt oder im Strom)', async () => {
    const declared = fetchStub(() => new Response('{}', { status: 200, headers: { 'Content-Length': '100001' } }));
    expect(await steamWebApi(declared.impl).summary(KEY, STEAM_A)).toEqual({
      ok: false,
      why: 'unavailable',
      detail: 'Antwort zu groß',
    });
    let pulled = 0;
    const endless = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled++;
        controller.enqueue(new Uint8Array(30_000).fill(32));
      },
    });
    const streamed = fetchStub(() => new Response(endless, { status: 200 }));
    expect(await steamWebApi(streamed.impl).summary(KEY, STEAM_A)).toMatchObject({ detail: 'Antwort zu groß' });
    expect(pulled).toBeLessThan(10);
  });

  it('[AK Geheimnis] wirft `fetch` mit einer Meldung, die die Adresse samt Schlüssel nennt: nur Art und Fehlercode kommen heraus', async () => {
    const boom = (make: (url: string) => unknown) =>
      steamWebApi((async (input: URL | string | Request) => {
        throw make(String(input));
      }) as typeof fetch);
    const cases: [(url: string) => unknown, string][] = [
      [
        (url) => Object.assign(new TypeError(`fetch failed: ${url}`), { cause: { code: 'ENOTFOUND', message: url } }),
        'Netzfehler ENOTFOUND',
      ],
      // Weiterleitung bei `redirect: 'error'`: die Meldung nennt je nach Laufzeit das Ziel
      [(url) => new TypeError(`redirect mode is set to error: ${url}`), 'Netzfehler'],
      // ein Fehlercode, der selbst die Adresse trägt, fällt weg
      [(url) => Object.assign(new TypeError('x'), { cause: { code: url } }), 'Netzfehler'],
      [() => Object.assign(new TypeError('x'), { cause: { code: `E_${KEY}_${'X'.repeat(40)}` } }), 'Netzfehler'],
      // selbst ein Fehlercode in erlaubter Form, der der Schlüssel ist
      [() => Object.assign(new TypeError('x'), { cause: { code: KEY } }), 'Netzfehler'],
      [(url) => new Error(url), 'Fehler'],
      [(url) => url, 'Fehler'],
    ];
    for (const [make, detail] of cases) {
      for (const result of [await boom(make).summary(KEY, STEAM_A), await boom(make).vanity(KEY, 'irgendwer')]) {
        expect(result).toEqual({ ok: false, why: 'unavailable', detail });
        expect(JSON.stringify(result)).not.toContain(KEY);
        expect(JSON.stringify(result)).not.toContain('steampowered');
      }
    }
  });

  it('[AK Zeitlimit] eine hängende Anfrage wird nach 10 s abgebrochen', async () => {
    vi.useFakeTimers();
    try {
      const hanging = ((_url: URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException(`abgebrochen ${KEY}`, 'AbortError')));
        })) as unknown as typeof fetch;
      const pending = steamWebApi(hanging).summary(KEY, STEAM_A);
      await vi.advanceTimersByTimeAsync(9_999);
      let settled = false;
      void pending.then(() => (settled = true));
      await vi.advanceTimersByTimeAsync(0);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(2);
      expect(await pending).toEqual({ ok: false, why: 'unavailable', detail: 'Zeitlimit' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('[AK Vanity] `ResolveVanityURL`: Erfolg, unbekannt, unlesbare SteamID; ein Name anderer Form geht in keine Anfrage', async () => {
    const hit = fetchStub(() => json({ response: { steamid: STEAM_A, success: 1 } }));
    expect(await steamWebApi(hit.impl).vanity(KEY, 'Irgend_wer-1')).toEqual({ ok: true, steamId: STEAM_A });
    expect(hit.seen[0]!.url.href).toBe(
      `https://api.steampowered.com/ISteamUser/ResolveVanityURL/v1/?key=${KEY}&vanityurl=Irgend_wer-1`,
    );
    expect(hit.seen[0]!.init.redirect).toBe('error');
    const miss = fetchStub(() => json({ response: { success: 42, message: 'No match' } }));
    expect(await steamWebApi(miss.impl).vanity(KEY, 'niemand')).toEqual({ ok: false, why: 'unknown' });
    for (const response of [
      { steamid: 'abc', success: 1 },
      { steamid: 7, success: 1 },
      { steamid: STEAM_A, success: '1' },
      { steamid: STEAM_A },
    ]) {
      const odd = fetchStub(() => json({ response }));
      expect(await steamWebApi(odd.impl).vanity(KEY, 'irgendwer')).toEqual({ ok: false, why: 'unknown' });
    }
    const never = fetchStub(() => json({}));
    for (const name of ['', 'a', 'mit leer', 'a/b', 'x&key=1', 'ümlaut', 'x'.repeat(33)]) {
      expect(await steamWebApi(never.impl).vanity(KEY, name)).toEqual({ ok: false, why: 'unknown' });
    }
    expect(never.seen).toEqual([]);
  });

  it('[AK Eingabe] Adresse …/id/<Name> erkennen; Name nur in erwarteter Form', () => {
    expect(parseVanity('https://steamcommunity.com/id/irgendwer')).toEqual({ name: 'irgendwer' });
    expect(parseVanity('steamcommunity.com/id/Irgend_wer-1/')).toEqual({ name: 'Irgend_wer-1' });
    expect(parseVanity('  http://www.steamcommunity.com/ID/abc/?l=german#x ')).toEqual({ name: 'abc' });
    for (const bad of ['a', 'x'.repeat(33), 'mit%20leer', 'a/b', 'ä-name', '']) {
      expect(parseVanity(`https://steamcommunity.com/id/${bad}`), bad).toEqual({ name: null });
    }
    for (const other of [
      'irgendwer',
      `https://steamcommunity.com/profiles/${STEAM_A}`,
      'https://steamcommunity.com.evil.example/id/irgendwer',
      'https://example.org/id/irgendwer',
      'https://steamcommunity.com/groups/x',
    ]) {
      expect(parseVanity(other), other).toBeNull();
    }
  });
});

/** Unechte Web API: Antworten einstellbar, merkt jede Anfrage samt Schlüssel */
function fakeWeb() {
  const state = {
    valid: new Set([KEY, KEY2]),
    names: { [STEAM_A]: 'Fern', [STEAM_B]: 'X' } as Record<string, string>,
    vanity: { fernweh: STEAM_A } as Record<string, string>,
    fail: undefined as SteamWebName | undefined,
    hold: undefined as Promise<void> | undefined,
    calls: [] as string[],
  };
  const gate = async (what: string, key: string): Promise<Exclude<SteamWebName, { ok: true }> | null> => {
    state.calls.push(`${what}:${key}`);
    if (state.hold) await state.hold;
    if (state.fail && !state.fail.ok) return state.fail;
    return state.valid.has(key) ? null : { ok: false, why: 'rejected', detail: 'HTTP 403' };
  };
  const api: SteamWebApi = {
    async summary(key, steamId) {
      const no = await gate(`summary ${steamId}`, key);
      if (no) return no;
      const name = state.names[steamId];
      return name ? { ok: true, name } : { ok: false, why: 'unknown' };
    },
    async vanity(key, name): Promise<SteamWebId> {
      const no = await gate(`vanity ${name}`, key);
      if (no) return no;
      const steamId = state.vanity[name];
      return steamId ? { ok: true, steamId } : { ok: false, why: 'unknown' };
    },
  };
  return { api, state };
}

function keySetup(opts: { db?: ReturnType<typeof openDb>; noApi?: boolean } = {}) {
  const db = opts.db ?? openDb(':memory:');
  const time = { t: T0 };
  const web = fakeWeb();
  const logs: string[] = [];
  let changes = 0;
  const steamKey = createSteamKey({
    db,
    store: createStore(db),
    now: () => time.t,
    log: (area, text) => void logs.push(`${area} ${text}`),
    api: opts.noApi ? undefined : web.api,
    onChange: () => void changes++,
  });
  const stored = () =>
    db
      .select()
      .from(rustState)
      .all()
      .filter((r) => r.key === 'desktopSteamKey')
      .map((r) => r.value);
  return { db, time, web, logs, steamKey, stored, changes: () => changes };
}

describe('RCP-0047 Schlüssel hinterlegen, prüfen, ersetzen, entfernen', () => {
  it('[AK Schlüssel] Form prüfen, mit einer Anfrage prüfen, speichern; die Antwort nennt ihn nie', async () => {
    const s = keySetup();
    expect(s.steamKey.state()).toEqual({ available: true, key: false, rejected: false });
    expect(s.steamKey.lookup.has()).toBe(false);
    for (const bad of ['', 'zu-kurz', 'mit-bindestrich-0123456789abcdef', `${KEY} ${KEY}`, 'x'.repeat(65)]) {
      const r = await s.steamKey.set(bad);
      expect(r).toEqual({ ok: false, text: expect.stringContaining('Das ist kein Schlüssel') });
    }
    expect(s.web.state.calls).toEqual([]);
    const r = await s.steamKey.set(`  ${KEY}\n`);
    expect(r).toEqual({ ok: true, text: 'Schlüssel geprüft und hinterlegt.' });
    // genau eine Anfrage, mit der Prüf-ID (kein Konto einer Person)
    expect(s.web.state.calls).toEqual([`summary ${CHECK_STEAM_ID}:${KEY}`]);
    expect(CHECK_STEAM_ID).toBe(0x0110000100000000n.toString());
    expect(s.stored()).toEqual([JSON.stringify(KEY)]);
    expect(s.steamKey.state()).toEqual({ available: true, key: true, rejected: false });
    expect(s.steamKey.lookup.has()).toBe(true);
    expect(JSON.stringify([r, s.steamKey.state()])).not.toContain(KEY);
    expect(s.logs).toEqual(['steam Schlüssel hinterlegt']);
    expect(s.changes()).toBe(1);
  });

  it('[AK Schlüssel] abgelehnt, Limit, nicht erreichbar: verständliche Meldung, nichts gespeichert; ein werfender Port verrät nichts', async () => {
    const s = keySetup();
    const wrong = 'FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF';
    expect(await s.steamKey.set(wrong)).toEqual({
      ok: false,
      text: 'Steam lehnt den Schlüssel ab. Bitte den Schlüssel prüfen.',
    });
    s.web.state.fail = { ok: false, why: 'unavailable', detail: 'HTTP 503' };
    expect(await s.steamKey.set(KEY)).toEqual({
      ok: false,
      text: 'Steam ist nicht erreichbar. Der Schlüssel wurde nicht gespeichert.',
    });
    // ein Port, der Unfug als Fehlerart liefert (etwa die Adresse): kommt nicht ins Log
    s.web.state.fail = { ok: false, why: 'unavailable', detail: `https://api.steampowered.com/?key=${KEY}` };
    expect(await s.steamKey.set(KEY)).toMatchObject({ ok: false });
    s.web.state.fail = { ok: false, why: 'unavailable', detail: `Netzfehler ${KEY}` };
    expect(await s.steamKey.set(KEY)).toMatchObject({ ok: false });
    s.web.state.fail = { ok: false, why: 'limited', retryMs: 120_000 };
    const limited = await s.steamKey.set(KEY);
    expect(limited).toEqual({
      ok: false,
      text: 'Steam begrenzt gerade die Anfragen (HTTP 429). Bitte später erneut versuchen. Der Schlüssel wurde nicht gespeichert.',
    });
    // in der Pause keine weitere Anfrage
    s.web.state.fail = undefined;
    const calls = s.web.state.calls.length;
    expect(await s.steamKey.set(KEY)).toMatchObject({ ok: false, text: expect.stringContaining('HTTP 429') });
    expect(s.web.state.calls).toHaveLength(calls);
    s.time.t += 120_000;
    const thrower = keySetup();
    thrower.web.api.summary = async () => {
      throw new TypeError(`fetch failed https://api.steampowered.com/?key=${KEY}`);
    };
    expect(await thrower.steamKey.set(KEY)).toEqual({
      ok: false,
      text: 'Steam ist nicht erreichbar. Der Schlüssel wurde nicht gespeichert.',
    });
    expect(await s.steamKey.set(KEY)).toMatchObject({ ok: true });
    expect(s.stored()).toEqual([JSON.stringify(KEY)]);
    expect(thrower.stored()).toEqual([]);
    const logs = [...s.logs, ...thrower.logs].join('\n');
    expect(logs).not.toContain(KEY);
    expect(logs).not.toContain(wrong);
    expect(logs).not.toMatch(/https?:|key=/);
    expect(s.logs).toContain('steam Schlüssel nicht übernommen: HTTP 403');
    expect(s.logs).toContain('steam Schlüssel nicht übernommen: HTTP 503');
    expect(s.logs).toContain('steam Schlüssel nicht übernommen: unbekannt');
    expect(s.logs).toContain('steam Schlüssel nicht übernommen: HTTP 429');
    expect(thrower.logs).toEqual(['steam Schlüssel nicht übernommen: TypeError']);
  });

  it('[AK Wettlauf] Entfernen während der Prüfung: nichts gespeichert; zweite Prüfung zugleich abgelehnt; Beenden speichert nicht', async () => {
    const s = keySetup();
    let release!: () => void;
    s.web.state.hold = new Promise<void>((r) => (release = r));
    const saving = s.steamKey.set(KEY);
    expect(await s.steamKey.set(KEY2)).toEqual({ ok: false, text: 'Eine Prüfung läuft bereits.' });
    // noch nichts hinterlegt: Entfernen meldet das, macht die laufende Prüfung aber wirkungslos
    expect(s.steamKey.remove()).toEqual({ ok: false, text: 'Kein Steam-API-Schlüssel hinterlegt.' });
    release();
    expect(await saving).toEqual({
      ok: false,
      text: 'Der Schlüssel wurde inzwischen entfernt und deshalb nicht gespeichert.',
    });
    expect(s.stored()).toEqual([]);
    // Ersetzen läuft, währenddessen wird der alte entfernt: der neue wird nicht gespeichert
    s.web.state.hold = undefined;
    expect(await s.steamKey.set(KEY)).toMatchObject({ ok: true });
    s.web.state.hold = new Promise<void>((r) => (release = r));
    const replacing = s.steamKey.set(KEY2);
    expect(s.steamKey.remove()).toMatchObject({ ok: true });
    release();
    expect((await replacing).ok).toBe(false);
    expect(s.stored()).toEqual([]);
    expect(s.steamKey.state().key).toBe(false);
    // die App endet während der Prüfung
    s.web.state.hold = new Promise<void>((r) => (release = r));
    const late = s.steamKey.set(KEY);
    s.steamKey.stop();
    release();
    expect(await late).toEqual({ ok: false, text: 'Die App wird beendet.' });
    expect(s.stored()).toEqual([]);
  });

  it('[AK Entfernen] ersetzter und entfernter Schlüssel: Zeile gelöscht, kein Klartext in der Datei und im WAL', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0047-'));
    try {
      const file = path.join(dir, 'db.sqlite');
      const s = keySetup({ db: openDb(file) });
      const bytes = (needle: string) =>
        [file, `${file}-wal`].some((f) => existsSync(f) && readFileSync(f).includes(Buffer.from(needle)));
      expect(await s.steamKey.set(KEY)).toMatchObject({ ok: true });
      expect(bytes(KEY)).toBe(true);
      expect(await s.steamKey.set(KEY2)).toMatchObject({ ok: true });
      expect(bytes(KEY)).toBe(false);
      expect(bytes(KEY2)).toBe(true);
      // der Betrieb läuft weiter (Schreiben in dieselbe Datenbank)
      createStore(s.db).write('desktopSettings', { death: false });
      expect(s.steamKey.remove()).toEqual({
        ok: true,
        text: 'Schlüssel entfernt. Die Steam Web API wird nicht mehr abgefragt.',
      });
      expect(s.stored()).toEqual([]);
      expect(bytes(KEY2)).toBe(false);
      expect(s.db.$client.pragma('secure_delete', { simple: true })).toBe(1);
      expect(s.steamKey.state()).toEqual({ available: true, key: false, rejected: false });
      expect(await s.steamKey.lookup.name(STEAM_A)).toMatchObject({ ok: false, why: 'unavailable' });
      expect(s.logs.join('\n')).not.toMatch(new RegExp(`${KEY}|${KEY2}`));
      s.db.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('[AK Neustart] der Schlüssel übersteht den Neustart; Unlesbares in der Ablage gilt als „nicht hinterlegt“; ohne Web API kein Schlüssel', async () => {
    const s = keySetup();
    await s.steamKey.set(KEY);
    const again = keySetup({ db: s.db });
    expect(again.steamKey.state()).toEqual({ available: true, key: true, rejected: false });
    expect(await again.steamKey.lookup.name(STEAM_A)).toEqual({ ok: true, name: 'Fern' });
    expect(again.web.state.calls).toEqual([`summary ${STEAM_A}:${KEY}`]);
    for (const value of ['{"x":1}', '"mit leer zeichen 0123456789"', '7', 'kaputt']) {
      s.db.update(rustState).set({ value }).run();
      expect(again.steamKey.state().key, value).toBe(false);
      expect(await again.steamKey.lookup.name(STEAM_A)).toMatchObject({ ok: false });
    }
    expect(again.web.state.calls).toHaveLength(1);
    // die unlesbare Zeile lässt sich entfernen
    expect(again.steamKey.remove()).toMatchObject({ ok: true });
    const off = keySetup({ noApi: true });
    expect(off.steamKey.state()).toEqual({ available: false, key: false, rejected: false });
    expect(await off.steamKey.set(KEY)).toMatchObject({
      ok: false,
      text: expect.stringContaining('nicht zur Verfügung'),
    });
    expect(off.stored()).toEqual([]);
  });

  it('[AK Abgelehnt] lehnt Steam den hinterlegten Schlüssel ab, bleibt er gespeichert und gilt als abgelehnt, bis eine Anfrage gelingt oder er ersetzt wird', async () => {
    const s = keySetup();
    await s.steamKey.set(KEY);
    s.web.state.valid.delete(KEY);
    expect(await s.steamKey.lookup.name(STEAM_A)).toEqual({ ok: false, why: 'rejected', detail: 'HTTP 403' });
    expect(s.steamKey.state()).toEqual({ available: true, key: true, rejected: true });
    expect(s.stored()).toEqual([JSON.stringify(KEY)]);
    expect(s.logs).toContain('steam Web API: Schlüssel abgelehnt (HTTP 403)');
    // er wird weiter gefragt (kein stilles Abschalten); gelingt es wieder, ist die Kennzeichnung weg
    s.web.state.valid.add(KEY);
    expect(await s.steamKey.lookup.vanity('fernweh')).toEqual({ ok: true, steamId: STEAM_A });
    expect(s.steamKey.state().rejected).toBe(false);
    s.web.state.valid.delete(KEY);
    await s.steamKey.lookup.name(STEAM_A);
    expect(s.steamKey.state().rejected).toBe(true);
    expect(await s.steamKey.set(KEY2)).toMatchObject({ ok: true });
    expect(s.steamKey.state()).toEqual({ available: true, key: true, rejected: false });
    // Limit: Pause ohne weitere Anfrage; nicht erreichbar: nur die Art im Log
    s.web.state.fail = { ok: false, why: 'limited', retryMs: 90_000 };
    expect(await s.steamKey.lookup.name(STEAM_A)).toEqual({ ok: false, why: 'limited', retryMs: 90_000 });
    s.web.state.fail = undefined;
    const calls = s.web.state.calls.length;
    s.time.t += 30_000;
    expect(await s.steamKey.lookup.name(STEAM_A)).toEqual({ ok: false, why: 'limited', retryMs: 60_000 });
    expect(await s.steamKey.lookup.vanity('fernweh')).toMatchObject({ ok: false, why: 'limited' });
    expect(s.web.state.calls).toHaveLength(calls);
    s.time.t += 60_000;
    expect(await s.steamKey.lookup.name(STEAM_A)).toEqual({ ok: true, name: 'Fern' });
    s.web.state.fail = { ok: false, why: 'unavailable', detail: `fetch failed ?key=${KEY2}` };
    await s.steamKey.lookup.name(STEAM_A);
    expect(s.logs.at(-1)).toBe('steam Web API nicht erreichbar (unbekannt)');
    const logs = s.logs.join('\n');
    expect(logs).not.toMatch(new RegExp(`${KEY}|${KEY2}|7656119|Fern`));
  });
});

/** Unechtes Battlemetrics für den Tracker: Abgleich ohne Zugriff (wie beim Nutzer), Namenssuche einstellbar */
function fakeBm() {
  const calls = { match: 0, players: 0, player: 0 };
  const state = { found: [] as BmPlayerFound[], match: {} as Record<string, string[]>, asked: [] as string[] };
  const names: Record<string, string> = { '4242': 'Fern', '4243': 'Fernweh' };
  const api = (): Battlemetrics => ({
    searchServers: async () => [],
    server: async (id) => ({ server: { id, name: `BM ${id}`, players: 0, maxPlayers: 100 }, players: [] }),
    async player(id) {
      calls.player++;
      const name = names[id];
      if (!name) throw new BattlemetricsError('NOT_FOUND', 'x');
      return { id, name, online: false, lastSeen: T0 - HOUR };
    },
    async matchSteamId(steamId) {
      calls.match++;
      return (state.match[steamId] ?? []).map((id) => ({ id }));
    },
    async searchPlayers(name, serverId) {
      calls.players++;
      state.asked.push(`${serverId}:${name}`);
      return state.found;
    },
  });
  return { api, calls, state };
}

async function trackerSetup(opts: { key?: boolean } = {}) {
  const k = keySetup();
  const bm = fakeBm();
  const community = { calls: [] as string[], result: undefined as SteamNameResult | undefined };
  const logs: string[] = [];
  const tracker = createTracker({
    db: k.db,
    store: createStore(k.db),
    active: () => ({ relayId: 'r1', name: 'Monthly EU' }),
    now: () => k.time.t,
    log: (area, text) => void logs.push(`${area} ${text}`),
    api: bm.api,
    steam: {
      async name(steamId) {
        community.calls.push(steamId);
        return community.result ?? { ok: true, name: 'Community-Name' };
      },
    },
    steamKey: k.steamKey.lookup,
    onEvent: () => {},
    onChange: () => {},
    offset: () => 0,
  });
  expect(await tracker.setToken(BM_TOKEN)).toMatchObject({ ok: true });
  expect(await tracker.assign('777')).toMatchObject({ ok: true });
  if (opts.key !== false) expect(await k.steamKey.set(KEY)).toMatchObject({ ok: true });
  k.web.state.calls.length = 0;
  const add = async (input: string, group = '') => {
    k.time.t += USER_MIN_MS;
    return tracker.add(input, group);
  };
  const allLogs = () => [...logs, ...k.logs].join('\n');
  return { ...k, bm, community, tracker, add, allLogs };
}

const lookupOf = (r: TrackerAddResult) => {
  if (!r.ok || r.tracked) throw new Error(`keine Kandidatenliste: ${JSON.stringify(r)}`);
  return r.lookup;
};
const found = (id: string, name: string): BmPlayerFound => ({ id, name, online: false, lastSeen: T0 - HOUR });

describe('RCP-0047 Reihenfolge im Tracker', () => {
  it('[AK Reihenfolge] mit Schlüssel: Abgleich bei Battlemetrics, dann Name über die Web API, dann Namenssuche; die Community-Seite wird nie gefragt', async () => {
    const s = await trackerSetup();
    s.bm.state.found = [found('4242', 'Fern'), found('4243', 'Fernweh')];
    const l = lookupOf(await s.add(STEAM_A));
    expect(l.via).toBe('steamName');
    expect(l.name).toBe('Fern');
    expect(l.candidates.map((c) => c.id)).toEqual(['4242', '4243']);
    expect(s.bm.calls).toMatchObject({ match: 1, players: 1 });
    expect(s.bm.state.asked).toEqual(['777:Fern']);
    expect(s.web.state.calls).toEqual([`summary ${STEAM_A}:${KEY}`]);
    expect(s.community.calls).toEqual([]);
    // nie von selbst getrackt, auch bei genau einem Kandidaten
    s.bm.state.found = [found('4242', 'Fern')];
    lookupOf(await s.add(STEAM_A));
    expect(s.tracker.state().tracked).toBe(0);
    expect(await s.tracker.pick('4242', '')).toMatchObject({ ok: true });
    expect(s.tracker.state().groups[0]!.members.map((m) => [m.id, m.name, m.steamId])).toEqual([
      ['4242', 'Fern', STEAM_A],
    ]);
    // ein direkter Treffer bei Battlemetrics braucht Steam gar nicht
    s.web.state.calls.length = 0;
    s.bm.state.match[STEAM_B] = ['4243'];
    expect(await s.add(STEAM_B)).toMatchObject({ ok: true, tracked: true });
    expect(s.web.state.calls).toEqual([]);
    expect(s.community.calls).toEqual([]);
  });

  it('[AK Reihenfolge] der Name aus der Web API ist fremde Eingabe: gekürzt und ohne Steuerzeichen', async () => {
    const s = await trackerSetup();
    s.web.state.names[STEAM_A] = `Fe\u0000rn\n<b>${'x'.repeat(200)}`;
    const l = lookupOf(await s.add(STEAM_A));
    expect(l.name).toHaveLength(64);
    expect(l.name.startsWith('Fe rn <b>xxx')).toBe(true);
    expect(await s.add(STEAM_B)).toMatchObject({ ok: false, text: expect.stringContaining('zu kurz') });
  });

  it('[AK Abgelehnt] lehnt Steam den Schlüssel ab: klare Meldung mit Verweis auf die Einstellungen, kein Rückfall auf die Community-Seite', async () => {
    const s = await trackerSetup();
    s.web.state.valid.delete(KEY);
    const r = await s.add(STEAM_A);
    expect(r).toEqual({
      ok: false,
      text: expect.stringContaining('Steam lehnt den hinterlegten API-Schlüssel ab'),
      hint: 'steamKey',
    });
    expect(s.steamKey.state().rejected).toBe(true);
    // Limit, nicht erreichbar, unbekannte ID: ebenfalls kein Rückfall
    s.web.state.valid.add(KEY);
    s.web.state.fail = { ok: false, why: 'unavailable', detail: 'HTTP 503' };
    expect(await s.add(STEAM_A)).toEqual({ ok: false, text: expect.stringContaining('Steam ist nicht erreichbar') });
    s.web.state.fail = undefined;
    const unknown = await s.add('76561190000000299');
    expect(unknown).toEqual({ ok: false, text: expect.stringContaining('keinen Profilnamen') });
    s.web.state.fail = { ok: false, why: 'limited', retryMs: 60_000 };
    expect(await s.add(STEAM_A)).toEqual({
      ok: false,
      text: expect.stringContaining('begrenzt gerade die Anfragen mit deinem API-Schlüssel'),
    });
    expect(s.community.calls).toEqual([]);
    expect(s.bm.calls.players).toBe(0);
    expect(s.allLogs()).not.toMatch(new RegExp(`${KEY}|7656119`));
  });

  it('[AK Ohne Schlüssel] wie bisher über die Community-Seite; bei deren Limit sagt die Meldung, dass ein eigener Schlüssel hilft', async () => {
    const s = await trackerSetup({ key: false });
    s.bm.state.found = [found('4242', 'Fern')];
    expect(lookupOf(await s.add(STEAM_A)).name).toBe('Community-Name');
    expect(s.community.calls).toEqual([STEAM_A]);
    expect(s.web.state.calls).toEqual([]);
    s.community.result = { ok: false, why: 'limited', retryMs: 10 * 60_000 };
    const r = await s.add(STEAM_A);
    expect(r).toEqual({
      ok: false,
      text: expect.stringMatching(
        /zu viele Anfragen von diesem Anschluss.*eigenen Steam-API-Schlüssel \(Einstellungen → Steam\).*Namen im Spiel/,
      ),
      hint: 'steamKey',
    });
    // in der Pause dieselbe Meldung ohne weitere Anfrage
    s.community.result = undefined;
    expect(await s.add(STEAM_A)).toMatchObject({ ok: false, hint: 'steamKey' });
    expect(s.community.calls).toHaveLength(2);
    // hinterlegt der Nutzer jetzt einen Schlüssel, geht es sofort: die Pause der Community-Seite gilt dafür nicht
    expect(await s.steamKey.set(KEY)).toMatchObject({ ok: true });
    expect(lookupOf(await s.add(STEAM_A)).name).toBe('Fern');
    expect(s.community.calls).toHaveLength(2);
    // entfernt er ihn wieder, gilt der Weg ohne Schlüssel samt Pause
    expect(s.steamKey.remove()).toMatchObject({ ok: true });
    expect(await s.add(STEAM_A)).toMatchObject({ ok: false, hint: 'steamKey' });
    expect(s.community.calls).toHaveLength(2);
  });

  it('[AK Vanity] mit Schlüssel: Adresse auflösen, dann weiter wie bei einer SteamID; die SteamID wird am getrackten Spieler gemerkt', async () => {
    const s = await trackerSetup();
    s.bm.state.found = [found('4243', 'Fernweh')];
    const l = lookupOf(await s.add('https://steamcommunity.com/id/fernweh/'));
    expect(l).toMatchObject({ via: 'steamName', name: 'Fern' });
    expect(s.web.state.calls).toEqual([`vanity fernweh:${KEY}`, `summary ${STEAM_A}:${KEY}`]);
    expect(s.bm.calls).toMatchObject({ match: 1, players: 1 });
    expect(s.community.calls).toEqual([]);
    expect(await s.tracker.pick('4243', 'Gegner')).toMatchObject({ ok: true });
    expect(s.tracker.state().groups[0]!.members[0]).toMatchObject({ id: '4243', steamId: STEAM_A });
    // direkter Treffer bei Battlemetrics nach dem Auflösen: getrackt ohne Namensabruf
    s.web.state.calls.length = 0;
    s.web.state.vanity.zweiter = STEAM_B;
    s.bm.state.match[STEAM_B] = ['4242'];
    expect(await s.add('steamcommunity.com/id/zweiter')).toMatchObject({ ok: true, tracked: true });
    expect(s.web.state.calls).toEqual([`vanity zweiter:${KEY}`]);
  });

  it('[AK Vanity] unbekannt, abgelehnter Schlüssel, Name anderer Form: Meldung, keine weitere Anfrage', async () => {
    const s = await trackerSetup();
    const unknown = await s.add('https://steamcommunity.com/id/niemand');
    expect(unknown).toEqual({ ok: false, text: expect.stringContaining('Steam kennt kein Profil mit dieser Adresse') });
    expect(s.bm.calls).toMatchObject({ match: 0, players: 0 });
    s.web.state.calls.length = 0;
    const odd = await s.add('https://steamcommunity.com/id/mit%20leer');
    expect(odd).toEqual({ ok: false, text: expect.stringContaining('2 bis 32 Zeichen') });
    expect(s.web.state.calls).toEqual([]);
    s.web.state.valid.delete(KEY);
    expect(await s.add('https://steamcommunity.com/id/fernweh')).toMatchObject({ ok: false, hint: 'steamKey' });
    expect(s.bm.calls).toMatchObject({ match: 0, players: 0 });
    expect(s.community.calls).toEqual([]);
  });

  it('[AK Vanity] ohne Schlüssel bleibt die Ablehnung, mit dem Hinweis, dass es mit Schlüssel geht; keine Anfrage', async () => {
    const s = await trackerSetup({ key: false });
    const r = await s.add('https://steamcommunity.com/id/fernweh');
    expect(r).toEqual({
      ok: false,
      text: expect.stringMatching(/nur mit einem eigenen Steam-API-Schlüssel.*17-stellige SteamID64/),
      hint: 'steamKey',
    });
    expect(s.web.state.calls).toEqual([]);
    expect(s.community.calls).toEqual([]);
    expect(s.bm.calls).toEqual({ match: 0, players: 0, player: 0 });
  });
});

describe('RCP-0047 Brücke', () => {
  function bridge(opts: { trusted?: boolean; withKey?: boolean } = {}) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const opened: number[] = [];
    const steamKey: NonNullable<BridgeDeps['steamKey']> = {
      state: () => ({ available: true, key: true, rejected: false }),
      set: async (key) => (calls.push(['set', key]), { ok: true }),
      remove: () => (calls.push(['remove']), { ok: true }),
    };
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      ...(opts.withKey === false ? {} : { steamKey, openSteamKeys: () => (opened.push(1), true) }),
      update: {} as never,
      openRelease: () => false,
      viewer: () => 'main',
      trusted: () => opts.trusted !== false,
    } as never);
    return { handlers, calls, opened };
  }
  const KEYS = [CHANNELS.steamKey, CHANNELS.setSteamKey, CHANNELS.removeSteamKey, CHANNELS.openSteamKeys];

  it('[AK Brücke] Typ und Länge der Eingabe; die Schlüssel-Seite nimmt keine Adresse; keine Antwort nennt den Schlüssel', async () => {
    const { handlers, calls, opened } = bridge();
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    const bad = { ok: false, text: 'Ungültige Eingabe.' };
    for (const key of [7, null, undefined, ['x'], { toString: () => KEY }, 'x'.repeat(101)]) {
      expect(call(CHANNELS.setSteamKey, key)).toEqual(bad);
    }
    expect(calls).toEqual([]);
    expect(await call(CHANNELS.setSteamKey, KEY)).toEqual({ ok: true });
    expect(call(CHANNELS.removeSteamKey, 'x')).toEqual({ ok: true });
    expect(call(CHANNELS.steamKey, 'x')).toEqual({ available: true, key: true, rejected: false });
    expect(call(CHANNELS.openSteamKeys, 'https://evil.example')).toBe(true);
    expect(opened).toEqual([1]);
    expect(calls).toEqual([['set', KEY], ['remove']]);
    expect(STEAM_KEY_URL).toBe('https://steamcommunity.com/dev/apikey');
  });

  it('[AK Brücke] fremde Fenster bekommen keine Antwort; ohne das Modul gibt es die Kanäle nicht', () => {
    const foreign = bridge({ trusted: false });
    for (const c of KEYS) expect(() => foreign.handlers.get(c)!({}, KEY)).toThrow('Aufruf nicht erlaubt');
    const old = bridge({ withKey: false });
    for (const c of KEYS) expect(old.handlers.has(c)).toBe(false);
  });
});

describe('RCP-0047 Grenzen im Quelltext', () => {
  const read = (file: string) => readFileSync(path.join(import.meta.dirname, '..', file), 'utf8');
  const code = (src: string) =>
    src
      .split('\n')
      .filter((line) => !/^\s*(\/\/|\/?\*)/.test(line))
      .join('\n');

  it('[AK Geheimnis] die Adresse mit dem Schlüssel entsteht an genau einer Stelle und geht nie an ein Log', () => {
    const web = read('apps/desktop/src/main/steamweb.ts');
    // der Parameter `key` wird einmal gesetzt, sonst steht „key=“ nirgends im Code der App
    expect(web.match(/searchParams\.set\('key'/g)).toHaveLength(1);
    expect(code(web)).not.toMatch(/key=|[?&]key\b/);
    expect(web.match(/address\(/g)).toHaveLength(2);
    expect(web).toMatch(/await fetchImpl\(address\(method, key, name, value\), \{/);
    // das Modul kennt kein Log und gibt weder Meldung noch Adresse eines Fehlers weiter
    expect(code(web)).not.toMatch(/\blog\(|console\.|\.message|String\(e\)|\.href|\.stack|url\.toString/);
    expect(code(web)).not.toMatch(/from '@rust-companion\/core\/log/);
    expect(web).toContain("redirect: 'error'");
    expect(web).not.toMatch(/redirect: '(follow|manual)'/);
    // einziges Ziel der Anfragen; die Schlüssel-Seite ist nur eine Adresse für den Browser
    expect(web).toContain("const HOST = 'api.steampowered.com';");
    expect([...code(web).matchAll(/https?:\/\/[^\s'"`<]+/g)].map((m) => m[0])).toEqual([
      'https://steamcommunity.com/dev/apikey',
      'https://${HOST}/ISteamUser/${method}/',
    ]);
    // nur die beiden Methoden: keine Freundeslisten, Spielzeiten, Sperren
    expect([...web.matchAll(/'([A-Za-z]+\/v\d)'/g)].map((m) => m[1])).toEqual([
      'GetPlayerSummaries/v2',
      'ResolveVanityURL/v1',
    ]);
    expect(web).not.toMatch(/GetFriendList|GetPlayerBans|GetOwnedGames|GetRecentlyPlayed|IPlayerService/);
    for (const f of ['steamkey.ts', 'tracker.ts', 'core.ts', 'bridge.ts']) {
      expect(code(read(`apps/desktop/src/main/${f}`)), f).not.toMatch(/key=|steampowered/);
    }
  });

  it('[AK Geheimnis] den Schlüssel liest nur `secret()`; kein Log, keine Antwort und kein Zustand trägt ihn', () => {
    const src = read('apps/desktop/src/main/steamkey.ts');
    expect(src.match(/store\.read/g)).toHaveLength(1);
    expect(src.match(/\bsecret\(\)/g)).toHaveLength(2);
    // jede Log-Zeile: fester Text oder die geprüfte Art des Fehlers
    const logs = [...src.matchAll(/log\('steam', (.*)\);/g)].map((m) => m[1]!);
    expect(logs.length).toBeGreaterThanOrEqual(5);
    for (const line of logs) {
      expect(line.replace(/kindOf\([^)]*\)/g, ''), line).not.toMatch(/\b(key|next|raw|secret)\b/);
    }
    expect(src).toContain('db.delete(rustState).where(eq(rustState.key, KEY)).run();');
    expect(src).toMatch(/scrubWal\(db, log, 'steam'\)/);
    expect(src).toMatch(/secureDelete\(db, log\)/);
    expect(code(src)).not.toMatch(/fetch\(|https?:/);
    // die Brücke kennt nur Wahrheitswerte und den Weg hinein
    const api = read('apps/desktop/src/shared/api.ts');
    const state = /export interface SteamKeyState \{([^}]*)\}/.exec(api)![1]!;
    expect([...state.matchAll(/^\s*(\w+): (\w+);/gm)].map((m) => `${m[1]}:${m[2]}`)).toEqual([
      'available:boolean',
      'key:boolean',
      'rejected:boolean',
    ]);
    expect(api).not.toMatch(/getSteamKey|steamKey\(\): Promise<string>/);
    // der Tracker bekommt nur die Abfragen, nie den Schlüssel
    const lookup = /export interface SteamKeyLookup \{([^}]*)\}/.exec(src)![1]!;
    expect(lookup).not.toMatch(/key/i);
    expect(read('apps/desktop/src/main/core.ts')).toMatch(/steamKey: steamKey\.lookup,/);
  });

  it('[AK Grenze] keine SteamIDs aus Rust+ und kein anderer Zweck: die neuen Module kennen weder Team noch Konto', () => {
    for (const f of ['steamkey.ts', 'steamweb.ts', 'tracker.ts', 'trackerinput.ts']) {
      const src = read(`apps/desktop/src/main/${f}`);
      const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
      expect(
        imports.filter((i) => /overview|teamwatch|servers\.js|relay|core\.js|accounts|facepunch|stats|map/.test(i)),
        f,
      ).toEqual([]);
      expect(src).not.toMatch(/getTeamInfo|account\(\)|steamId\s*:\s*row\./);
    }
    // echte Web API nur aus `index.ts`; im Probe-Modus die unechte; feste Adresse der Schlüssel-Seite
    const index = read('apps/desktop/src/main/index.ts');
    expect(index).toMatch(/steamApi: 'steamApi' in ports \? ports\.steamApi : steamWebApi\(\)/);
    expect(index).toMatch(
      /if \(fake\) opened\.push\(STEAM_KEY_URL\);\s+else void shell\.openExternal\(STEAM_KEY_URL\);/,
    );
    expect(read('apps/desktop/src/main/core.ts')).not.toContain('steamWebApi');
    // die Oberfläche ruft nichts aus dem Netz und zeigt den Schlüssel in einem Passwortfeld
    const view = read('apps/desktop/src/renderer/views/SettingsView.tsx');
    expect(view).not.toMatch(/https?:\/\//);
    expect(view).toMatch(/type="password"[\s\S]{0,400}data-testid="steam-key"/);
    const preload = read('apps/desktop/src/preload/index.ts');
    for (const name of ['steamKey', 'setSteamKey', 'removeSteamKey', 'openSteamKeys']) {
      expect(preload).toContain(`CHANNELS.${name}`);
    }
  });
});

describe('RCP-0047 unechte Steam Web API (Probe-Modus)', () => {
  it('[AK Probe] Schlüssel mit `probe` gilt, andere werden abgelehnt; Limit schaltbar; eine Adresse lässt sich auflösen', async () => {
    const fake = createFakeSteamWeb();
    expect(STEAM_KEY_RE.test(FAKE_STEAM_KEY)).toBe(true);
    expect(await fake.api.summary(FAKE_STEAM_KEY, FAKE_STEAM.one)).toEqual({ ok: true, name: 'noxx' });
    expect(await fake.api.summary(FAKE_STEAM_KEY, FAKE_STEAM.unknown)).toEqual({ ok: false, why: 'unknown' });
    expect(await fake.api.summary(FAKE_STEAM_KEY, CHECK_STEAM_ID)).toEqual({ ok: false, why: 'unknown' });
    expect(await fake.api.summary(KEY, FAKE_STEAM.one)).toMatchObject({ ok: false, why: 'rejected' });
    expect(await fake.api.vanity(FAKE_STEAM_KEY, FAKE_STEAM_VANITY)).toEqual({ ok: true, steamId: FAKE_STEAM.one });
    expect(await fake.api.vanity(FAKE_STEAM_KEY, 'niemand')).toEqual({ ok: false, why: 'unknown' });
    expect(await fake.api.vanity(KEY, FAKE_STEAM_VANITY)).toMatchObject({ ok: false, why: 'rejected' });
    fake.limit(true);
    expect(await fake.api.summary(FAKE_STEAM_KEY, FAKE_STEAM.one)).toMatchObject({ ok: false, why: 'limited' });
    fake.limit(false);
    expect(await fake.api.summary(FAKE_STEAM_KEY, FAKE_STEAM.one)).toMatchObject({ ok: true });
    expect(fake.requests()).toBe(9);
    const community = createFakeSteamNames();
    community.limit(true);
    expect(await community.names.name(FAKE_STEAM.one)).toMatchObject({ ok: false, why: 'limited' });
    community.limit(false);
    expect(await community.names.name(FAKE_STEAM.one)).toEqual({ ok: true, name: 'noxx' });
  });
});
