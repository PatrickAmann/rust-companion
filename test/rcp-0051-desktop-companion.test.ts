// RCP-0051, Abschnitt D: die Desktop-App liest den Tracker vom Companion-Server. Modul-Tests mit eigener Uhr, dem
// unechten Companion-Server und dem unechten Battlemetrics des Probe-Modus; `fetch` nachgebildet. Dazu ein Test der
// echten Umsetzung (`companionApi`) gegen den echten Server aus `apps/bot/src/api.ts` auf 127.0.0.1, Port 0.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApiServer } from '../apps/bot/src/api.js';
import { createTokenStore } from '../apps/bot/src/tokens.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  CompanionError,
  companionApi,
  MAX_BYTES,
  parseCompanionAddress,
  type CompanionApi,
} from '../apps/desktop/src/main/companion-api.js';
import { createCompanion, OPEN_MIN_MS, POLL_MS, trackerBridge } from '../apps/desktop/src/main/companion.js';
import {
  createFakeBm,
  createFakeCompanion,
  FAKE_BM_GUEST,
  FAKE_BM_OFFLINE,
  FAKE_COMPANION,
  FAKE_SERVER,
  FAKE_STEAM,
} from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { createTracker, type Offset, type TrackerEvent } from '../apps/desktop/src/main/tracker.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { createApp } from '../packages/core/src/app.js';
import {
  BattlemetricsError,
  type Battlemetrics,
  type BmOnlinePlayer,
  type BmPlayerStatus,
} from '../packages/core/src/battlemetrics/ports.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import { accounts, bmServers, bmTracked, rustState, serverPlayers, servers } from '../packages/core/src/db/schema.js';
import { NullChat } from '../apps/bot/src/null-chat.js';

const T0 = Date.parse('2026-12-12T12:00:00Z');
const MIN = 60_000;
const utc: Offset = () => 0;
const ADDRESS = FAKE_COMPANION.address;
const TOKEN = FAKE_COMPANION.token;
const BM_TOKEN = 'probe-bm-token-0123456789';
const BM_RCON = 'probe-rcon-token-0123456789';

const json = (body: unknown, init: ResponseInit = {}) =>
  new Response(JSON.stringify(body), {
    status: 200,
    ...init,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...(init.headers ?? {}) },
  });

/** `fetch`-Ersatz: merkt Adresse und Optionen jeder Anfrage */
function fetchStub(answer: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: { url: string; init: RequestInit }[] = [];
  const impl = (async (input: URL | string | Request, init?: RequestInit) => {
    const url = String(input);
    seen.push({ url, init: init ?? {} });
    return answer(url, init ?? {});
  }) as typeof fetch;
  return { impl, seen };
}

const INFO = {
  name: 'rust-companion',
  version: '0.6.0',
  api: 1,
  device: 'laptop',
  piscord: true,
  server: { name: 'Mein Rust-Server' },
  battlemetrics: { enabled: true, server: { id: '32425690', name: 'Probe-Server BM' } },
  missing: [],
};
const member = (id: string, name: string, online: boolean) => ({
  id,
  name,
  online,
  since: online ? T0 - 30 * MIN : null,
  sinceKnown: online,
  lastSeen: T0 - MIN,
  changedAt: online ? T0 - 30 * MIN : T0 - MIN,
});
const LIST = {
  at: T0,
  ageMs: 20_000,
  stale: false,
  reason: null,
  battlemetrics: { enabled: true, server: { id: '32425690', name: 'Probe-Server BM' } },
  groups: [
    {
      key: 'nachbarn',
      name: 'Nachbarn',
      online: 1,
      total: 2,
      members: [member('1001', 'Alpha', true), member('1003', 'Gamma', false)],
    },
  ],
  entries: 2,
  truncated: false,
};

describe('RCP-0051 D: Adresse und Abruf (`companion-api.ts`)', () => {
  it('[AK Adresse] nur https, http nur auf 127.0.0.1/localhost; ohne Benutzer, Abfrage, Anker; Pfad bleibt, /api/v1 fällt weg', () => {
    const ok = (raw: string) => parseCompanionAddress(raw);
    expect(ok('https://rc.example.org/')).toEqual({ ok: true, address: 'https://rc.example.org' });
    expect(ok('rc.example.org')).toEqual({ ok: true, address: 'https://rc.example.org' });
    expect(ok(' https://rc.example.org:8443/rc/api/v1/info ')).toEqual({
      ok: true,
      address: 'https://rc.example.org:8443/rc',
    });
    expect(ok('http://127.0.0.1:8080')).toEqual({ ok: true, address: 'http://127.0.0.1:8080' });
    expect(ok('http://localhost:8080/')).toEqual({ ok: true, address: 'http://localhost:8080' });
    for (const bad of [
      '',
      'http://rc.example.org',
      'http://192.168.1.2:8080',
      'ftp://rc.example.org',
      'https://user:pw@rc.example.org',
      'https://rc.example.org/?token=x',
      'https://rc.example.org/#x',
      'https://rc.example .org',
      `https://${'a'.repeat(400)}.org`,
      'javascript:alert(1)',
    ]) {
      expect(ok(bad).ok, bad).toBe(false);
    }
  });

  it('[Nacharbeit 7] `scheme:` ohne `//` und Backslashes werden abgelehnt statt umgedeutet; `host:port` bleibt', () => {
    for (const bad of [
      'http:\\\\rc.example.org',
      'http:/rc.example.org',
      'https:rc.example.org',
      'https:/rc.example.org/rc',
      'file:/etc/passwd',
      'data:text/plain,x',
      'https://rc.example.org\\api',
    ]) {
      expect(parseCompanionAddress(bad).ok, bad).toBe(false);
    }
    expect(parseCompanionAddress('rc.example.org:8443')).toEqual({ ok: true, address: 'https://rc.example.org:8443' });
    expect(parseCompanionAddress('localhost:8080/rc')).toEqual({ ok: true, address: 'https://localhost:8080/rc' });
  });

  it('[AK Abruf] Token nur in der Kopfzeile, keine Weiterleitung, keine Zugangsdaten; Antwort geprüft und bereinigt', async () => {
    const f = fetchStub(() =>
      json({ ...INFO, device: 'lap\u0007top', server: { name: 'Mein\nServer‮' }, missing: ['bmServer', 'x'] }),
    );
    const info = await companionApi('https://rc.example.org', TOKEN, f.impl).info();
    expect(info).toMatchObject({ device: 'lap top', server: 'Mein Server', missing: ['bmServer'], version: '0.6.0' });
    expect(f.seen).toHaveLength(1);
    const { url, init } = f.seen[0]!;
    expect(url).toBe('https://rc.example.org/api/v1/info');
    expect(url).not.toContain(TOKEN);
    expect(init.redirect).toBe('error');
    expect(init.credentials).toBe('omit');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    // ungeprüfte Adresse oder Token anderer Form: keine Anfrage
    for (const [address, token] of [
      ['http://rc.example.org', TOKEN],
      ['https://rc.example.org/', TOKEN],
      ['https://rc.example.org', 'kurz'],
      ['https://rc.example.org', `${TOKEN}\r\nX: y`],
    ] as const) {
      await expect(companionApi(address, token, f.impl).info()).rejects.toMatchObject({ kind: 'invalid' });
    }
    expect(f.seen).toHaveLength(1);
  });

  it('[AK Abruf] Schreiben: Methode, Pfad, JSON-Rumpf; Spieler-ID nur aus Ziffern', async () => {
    const f = fetchStub((url, init) =>
      json(
        init.method === 'DELETE'
          ? { result: 'untracked', text: 'nicht mehr getrackt: Alpha', player: { id: '1001', name: 'Alpha' } }
          : {
              result: 'tracked',
              text: 'getrackt: Alpha (Gruppe Nachbarn)',
              player: { id: '1001', name: 'Alpha', group: 'Nachbarn' },
            },
        { status: init.method === 'POST' ? 201 : 200 },
      ),
    );
    const api = companionApi('https://rc.example.org/rc', TOKEN, f.impl);
    expect(await api.track('Alpha', 'Nachbarn')).toEqual({
      result: 'tracked',
      text: 'getrackt: Alpha (Gruppe Nachbarn)',
      player: { id: '1001', name: 'Alpha', group: 'Nachbarn' },
    });
    await api.regroup('1001', '');
    await api.untrack('1001');
    await api.history('1001', 1234.5).catch(() => undefined);
    expect(f.seen.map((s) => [s.init.method, s.url, s.init.body ?? null])).toEqual([
      ['POST', 'https://rc.example.org/rc/api/v1/tracker', '{"ref":"Alpha","group":"Nachbarn"}'],
      ['PATCH', 'https://rc.example.org/rc/api/v1/tracker/1001', '{"group":""}'],
      ['DELETE', 'https://rc.example.org/rc/api/v1/tracker/1001', null],
      ['GET', 'https://rc.example.org/rc/api/v1/tracker/1001/history?from=1234', null],
    ]);
    expect((f.seen[0]!.init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    await expect(api.untrack('../info')).rejects.toMatchObject({ kind: 'invalid' });
    expect(f.seen).toHaveLength(4);
  });

  it('[AK Fehler] 401, 429 mit Retry-After, Ablehnung mit Kennung, 502 ohne JSON, Unlesbares, zu groß, falsche API, Netzfehler ohne Meldung', async () => {
    const at = (answer: () => Response | Promise<Response>) =>
      companionApi('https://rc.example.org', TOKEN, fetchStub(answer).impl);
    const err = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        return e as CompanionError;
      }
      throw new Error('kein Fehler');
    };
    expect((await err(at(() => json({ error: 'unauthorized', text: 'x' }, { status: 401 })).tracker())).kind).toBe(
      'unauthorized',
    );
    const limited = await err(at(() => json({}, { status: 429, headers: { 'Retry-After': '30' } })).tracker());
    expect([limited.kind, limited.detail.retryMs]).toEqual(['limited', 30_000]);
    const refused = await err(
      at(() => json({ error: 'ambiguous', text: 'mehrdeutig: 1. Alpha, 2. Albert' }, { status: 409 })).track('Al', ''),
    );
    expect([refused.kind, refused.detail.code, refused.detail.text, refused.detail.status]).toEqual([
      'refused',
      'ambiguous',
      'mehrdeutig: 1. Alpha, 2. Albert',
      409,
    ]);
    expect((await err(at(() => new Response('<html>Bad Gateway</html>', { status: 502 })).tracker())).kind).toBe(
      'unreachable',
    );
    expect((await err(at(() => new Response('<html>hi</html>', { status: 200 })).tracker())).kind).toBe('invalid');
    expect((await err(at(() => json({ error: 'x' }, { status: 404 })).tracker())).kind).toBe('invalid');
    expect((await err(at(() => json({ ...INFO, api: 2 })).info())).kind).toBe('incompatible');
    expect((await err(at(() => json({ ...INFO, name: 'anderes' })).info())).kind).toBe('invalid');
    const big = 'x'.repeat(MAX_BYTES + 10);
    expect(
      (await err(at(() => new Response(big, { headers: { 'Content-Type': 'application/json' } })).tracker())).kind,
    ).toBe('invalid');
    // die Meldung von `fetch` (könnte Adresse oder Token nennen) geht nicht weiter
    const net = await err(
      at(() => {
        throw new TypeError(`fetch failed https://rc.example.org ${TOKEN}`);
      }).info(),
    );
    expect([net.kind, net.message, JSON.stringify(net.detail)]).toEqual(['unreachable', 'unreachable', '{}']);
  });

  it('[AK Frist] nach 10 s abgebrochen: Zeitlimit', async () => {
    vi.useFakeTimers();
    try {
      const f = fetchStub(
        (_url, init) =>
          new Promise<Response>((_resolve, reject) =>
            init.signal?.addEventListener('abort', () => reject(new DOMException('abgebrochen', 'AbortError'))),
          ),
      );
      const pending = companionApi('https://rc.example.org', TOKEN, f.impl).info();
      const caught = pending.catch((e: unknown) => e);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await caught).toMatchObject({ kind: 'timeout' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('[AK Prüfung] Antworten des Servers streng geprüft: Typen, IDs, Anzahl, doppelte Gruppen, Abschnitte', async () => {
    const list = async (body: unknown) =>
      companionApi('https://rc.example.org', TOKEN, fetchStub(() => json(body)).impl).tracker();
    expect((await list(LIST)).groups[0]!.members.map((m) => m.name)).toEqual(['Alpha', 'Gamma']);
    const g = LIST.groups[0]!;
    const broken = [
      { ...LIST, groups: [{ ...g, members: [{ ...g.members[0], id: '12a' }] }] },
      { ...LIST, groups: [{ ...g, members: [{ ...g.members[0], online: 'ja' }] }] },
      { ...LIST, groups: [{ ...g, members: [{ ...g.members[0], name: '' }] }] },
      { ...LIST, groups: [{ ...g, members: [{ ...g.members[0], since: -5 }] }] },
      { ...LIST, groups: [{ ...g, members: [g.members[0], g.members[0]] }] },
      { ...LIST, groups: [g, g] },
      {
        ...LIST,
        groups: [{ ...g, members: Array.from({ length: 501 }, (_, i) => member(String(i + 1), `S${i}`, false)) }],
      },
      { ...LIST, at: 'gestern' },
      { ...LIST, reason: 5 },
      { ...LIST, battlemetrics: { enabled: true, server: { id: '../x', name: 'a' } } },
      [],
      null,
    ];
    for (const b of broken) await expect(list(b)).rejects.toMatchObject({ kind: 'invalid' });
    const history = (body: unknown) =>
      companionApi('https://rc.example.org', TOKEN, fetchStub(() => json(body)).impl).history('1001');
    const H = {
      id: '1001',
      name: 'Alpha',
      from: 0,
      keepDays: 90,
      gapMs: 300_000,
      battlemetrics: { id: '1', name: 'BM' },
      reason: null,
      sections: [{ online: true, start: 1, end: 2 }],
      truncated: false,
    };
    expect((await history(H)).sections).toHaveLength(1);
    await expect(history({ ...H, id: '1002' })).rejects.toMatchObject({ kind: 'invalid' });
    await expect(history({ ...H, sections: [{ online: true, start: 5, end: 2 }] })).rejects.toMatchObject({
      kind: 'invalid',
    });
    await expect(
      history({ ...H, sections: Array.from({ length: 5001 }, () => ({ online: true, start: 1, end: 2 })) }),
    ).rejects.toMatchObject({ kind: 'invalid' });
  });
});

/** App-Seite mit unechtem Companion-Server und unechtem Battlemetrics (Probe-Modus), eigener Uhr, Datenbank im Speicher */
function setup(o: { db?: Db; api?: (address: string, token: string) => CompanionApi } = {}) {
  const db = o.db ?? openDb(':memory:');
  const time = { t: T0 };
  const logs: string[] = [];
  const events: TrackerEvent[] = [];
  const server = createFakeCompanion(() => time.t);
  /** Alle Aufrufe an den Server mit Argumenten (die SteamID darf nie darunter sein) */
  const calls: string[] = [];
  const api =
    o.api ??
    ((address: string, token: string): CompanionApi => {
      const inner = server.api(address, token);
      const wrap =
        <A extends unknown[], R>(name: string, fn: (...a: A) => Promise<R>) =>
        (...a: A) => {
          calls.push(`${name}(${a.map((x) => JSON.stringify(x)).join(',')})`);
          return fn(...a);
        };
      return {
        info: wrap('info', inner.info),
        tracker: wrap('tracker', inner.tracker),
        history: wrap('history', inner.history),
        track: wrap('track', inner.track),
        untrack: wrap('untrack', inner.untrack),
        regroup: wrap('regroup', inner.regroup),
        // RCP-0053
        renameGroup: wrap('renameGroup', inner.renameGroup!),
        removeGroup: wrap('removeGroup', inner.removeGroup!),
      };
    });
  const bm = createFakeBm(() => time.t);
  const active = { current: { relayId: 'probe-relay-1', name: FAKE_SERVER } as { relayId: string; name: string } };
  const log = (area: string, text: string) => void logs.push(`${area}: ${text}`);
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: () => time.t,
    log,
    api,
    active: () => active.current,
    onEvent: (e) => void events.push(e),
    onChange: () => {},
    offset: utc,
  });
  const tracker = createTracker({
    db,
    store: createStore(db),
    active: () => active.current,
    now: () => time.t,
    log,
    api: bm.api,
    remote: companion.remote,
    onEvent: (e) => void events.push(e),
    onChange: () => {},
    offset: utc,
  });
  const view = trackerBridge(tracker, companion);
  /** Wartet, bis angestoßene Abrufe (`void tick(true)`) durch sind */
  const settle = async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { db, time, logs, events, server, calls, bm, active, companion, tracker, view, settle };
}

/** Lokale Liste der App: Token, Zuordnung, ein getrackter Spieler (RCP-0041) */
async function withLocalList(s: ReturnType<typeof setup>) {
  expect(await s.tracker.setToken(BM_TOKEN)).toMatchObject({ ok: true });
  expect(await s.tracker.assign('9000001')).toMatchObject({ ok: true });
  s.time.t += 3_000;
  expect(await s.tracker.track('900105', 'Eigene')).toMatchObject({ ok: true });
}

describe('RCP-0051 D: Companion-Server in der App (`companion.ts`)', () => {
  it('[AK Einstellungen] falsches Token und falsche Adresse: nichts gespeichert; richtig: hinterlegt, Token nie im Stand oder Log', async () => {
    const s = setup();
    expect(s.companion.state()).toMatchObject({ available: true, configured: false, address: null });
    expect(await s.companion.set(ADDRESS, 'rc_falsch-0123456789abcdef')).toEqual({
      ok: false,
      text: 'Der Companion-Server lehnt das Geräte-Token ab. Bitte das Token prüfen; nichts gespeichert.',
    });
    expect(await s.companion.set('https://anders.invalid', TOKEN)).toEqual({
      ok: false,
      text: 'Der Companion-Server ist nicht erreichbar. Nichts gespeichert.',
    });
    expect(await s.companion.set('http://anders.invalid', TOKEN)).toMatchObject({ ok: false });
    expect(await s.companion.set(ADDRESS, 'zu kurz')).toMatchObject({ ok: false });
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .filter((r) => r.key.startsWith('desktopServer')),
    ).toEqual([]);
    expect(s.companion.configured()).toBe(false);

    expect(await s.companion.set(`${ADDRESS}/`, ` ${TOKEN} `)).toEqual({
      ok: true,
      text: 'Companion-Server geprüft und hinterlegt (Gerät „probe-laptop“, Version 0.6.0).',
    });
    await s.settle();
    const state = s.companion.state();
    expect(state).toMatchObject({
      configured: true,
      address: ADDRESS,
      device: 'probe-laptop',
      version: '0.6.0',
      server: FAKE_SERVER,
      problem: null,
      rejected: false,
    });
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(JSON.stringify(s.view.state(true))).not.toContain(TOKEN);
    expect(s.logs.join('\n')).not.toContain(TOKEN);
    expect(s.logs.join('\n')).not.toContain('probe.invalid');
    expect(s.logs).toContain('companion: Server hinterlegt');
    expect(s.logs).toContain('companion: Server nicht übernommen: unauthorized (HTTP 401)');
    // das Token steht genau in einer Zeile der Datenbank
    const rows = s.db.select().from(rustState).all();
    expect(rows.filter((r) => r.value.includes(TOKEN)).map((r) => r.key)).toEqual(['desktopServerToken']);
  });

  it('[AK Liste] mit Server gilt dessen Liste: Gruppen, Stand mit Alter, gekennzeichnet; lokale Liste bleibt gespeichert und ungezeigt', async () => {
    const s = setup();
    await withLocalList(s);
    const localRows = s.db.select().from(bmTracked).all();
    expect(s.view.state().remote).toBeUndefined();
    expect(s.view.state().groups.map((g) => g.name)).toEqual(['Eigene']);
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    const state = s.view.state();
    expect(state.remote).toMatchObject({ address: ADDRESS, fetchedAt: T0 + 3_000, problem: null, server: FAKE_SERVER });
    expect(state.groups.map((g) => [g.name, g.members.map((m) => m.name)])).toEqual([
      ['Nachbarn Ost', ['Hannelore', 'sprinkles']],
      ['Clan Süd', ['xX<b>RoofCamper</b>Xx']],
    ]);
    expect(state.mapping).toEqual({ bmId: '9000001', name: 'Probe-Server | Solo/Duo | Monthly [EU]' });
    // Stand des Servers in der eigenen Uhr: Abrufzeit minus Alter
    expect(state.at).toBe(T0 + 3_000 - 20_000);
    expect(state.online.map((p) => p.name)).toEqual(['Hannelore', 'xX<b>RoofCamper</b>Xx']);
    expect(state.tracked).toBe(3);
    // die lokale Liste ist unverändert gespeichert
    expect(s.db.select().from(bmTracked).all()).toEqual(localRows);
  });

  it('[AK Takt] Abruf über `tick` alle 60 s, beim Öffnen höchstens alle 10 s, nach eigener Änderung sofort; eigene BM-Abrufe ruhen', async () => {
    const s = setup();
    await withLocalList(s);
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    const lists = () => s.calls.filter((c) => c === 'tracker()').length;
    expect(lists()).toBe(1);
    const bmBefore = s.bm.requests();
    s.time.t += 30_000;
    await s.companion.tick();
    await s.tracker.tick(true);
    expect([lists(), s.bm.requests()]).toEqual([1, bmBefore]);
    s.time.t += 30_000;
    await s.companion.tick();
    expect(lists()).toBe(2);
    // Öffnen der Ansicht: erst nach 10 s erneut
    s.view.state(true);
    await s.settle();
    expect(lists()).toBe(2);
    s.time.t += OPEN_MIN_MS;
    s.view.state(true);
    s.view.state(false);
    await s.settle();
    expect(lists()).toBe(3);
    // eigene Änderung: gleich danach die Liste
    expect(await s.view.untrack('900103', 'clan süd')).toEqual({
      ok: true,
      text: 'Nicht mehr getrackt: xX<b>RoofCamper</b>Xx',
    });
    await s.settle();
    expect(lists()).toBe(4);
    s.time.t += POLL_MS * 5;
    await s.tracker.tick();
    expect(s.bm.requests()).toBe(bmBefore);
  });

  // RCP-0053: mehrdeutige Namen liefern Kandidaten (auch mit Token von Hand), Gruppen umbenennen/entfernen geht
  // am Server (ohne `relay`); Zuordnung und Serversuche gibt es nur per Steam
  it('[AK Ändern] Tracken (ID, Name, Kandidaten, nicht gefunden), Gruppe ändern, Entfernen, Gruppen am Server; Zuordnung gesperrt', async () => {
    const s = setup();
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    expect(await s.view.add!('https://www.battlemetrics.com/players/900104', 'Nachbarn ost')).toEqual({
      ok: true,
      tracked: true,
      text: 'Getrackt: Bärbel (Gruppe Nachbarn Ost)',
    });
    expect(await s.view.add!('.psY', '')).toEqual({
      ok: true,
      tracked: true,
      text: 'Getrackt: .psY (Gruppe Allgemein)',
    });
    // ein einziger Online-Treffer wird getrackt; nur Offline-Treffer: Kandidaten, getrackt erst die gewählte ID
    expect(await s.view.add!('sprin', '')).toMatchObject({
      ok: true,
      tracked: false,
      lookup: { via: 'name', candidates: [{ id: FAKE_BM_OFFLINE.id, name: 'sprinkles', online: false }] },
    });
    expect(await s.view.pick!('900101', '')).toMatchObject({ ok: false, text: /nicht aus der letzten Suche/ });
    expect(await s.view.pick!(FAKE_BM_OFFLINE.id, 'Gäste')).toEqual({
      ok: true,
      text: 'Getrackt: sprinkles (Gruppe Gäste)',
    });
    expect(await s.view.add!('Niemand da', '')).toEqual({ ok: false, text: 'Companion-Server: Nicht gefunden' });
    expect(await s.view.track('900104', 'Nachbarn Ost')).toEqual({
      ok: true,
      text: 'Schon getrackt: Bärbel (Nachbarn Ost)',
    });
    expect(await s.view.move('900104', 'nachbarn ost', 'Feinde')).toEqual({
      ok: true,
      text: 'Gruppe von Bärbel: Feinde',
    });
    expect(await s.view.untrack('900104', null)).toEqual({ ok: true, text: 'Nicht mehr getrackt: Bärbel' });
    expect(await s.view.untrack('900104', null)).toEqual({
      ok: false,
      text: 'Der Spieler ist am Companion-Server nicht (mehr) getrackt.',
    });
    expect(await s.view.renameGroup('gäste', 'Besuch')).toEqual({ ok: true, text: 'Gruppe Gäste heißt jetzt Besuch' });
    expect(await s.view.removeGroup('besuch')).toEqual({ ok: true, text: 'Gruppe Besuch entfernt (1 Spieler)' });
    expect(await s.view.removeGroup('besuch')).toEqual({
      ok: false,
      text: 'Diese Gruppe gibt es am Companion-Server nicht (mehr).',
    });
    expect(await s.view.assign('9000002')).toMatchObject({ ok: false, text: /Token von Hand/ });
    expect(await s.view.search('Probe')).toMatchObject({ ok: false, text: /Token von Hand/ });
    await s.settle();
    expect(s.calls.filter((c) => !['info()', 'tracker()'].includes(c))).toEqual([
      'track("900104","Nachbarn ost")',
      'track(".psY","")',
      'track("sprin","")',
      `track("${FAKE_BM_OFFLINE.id}","Gäste")`,
      'track("Niemand da","")',
      'track("900104","Nachbarn Ost")',
      'regroup("900104","Feinde")',
      'untrack("900104")',
      'untrack("900104")',
      'renameGroup("gäste","Besuch")',
      'removeGroup("besuch")',
      'removeGroup("besuch")',
    ]);
    // ins Log nur die Art der Änderung, keine Namen
    expect(s.logs.filter((l) => l.startsWith('companion: Änderung'))).toEqual([
      'companion: Änderung am Server: tracked',
      'companion: Änderung am Server: tracked',
      'companion: Änderung am Server: tracked',
      'companion: Änderung am Server: already',
      'companion: Änderung am Server: regrouped',
      'companion: Änderung am Server: untracked',
      'companion: Änderung am Server: renamed',
      'companion: Änderung am Server: removed',
    ]);
    expect(s.view.state().groups.map((g) => g.name)).toEqual(['Nachbarn Ost', 'Clan Süd', 'Allgemein']);
  });

  it('[AK SteamID] wird mit eigenem Token zur BM-ID aufgelöst; an den Server geht nur die BM-ID; ohne Token klare Meldung', async () => {
    const s = setup();
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    // ohne eigenen Battlemetrics-Token: keine Anfrage, Hinweis
    const none = await s.view.add!(FAKE_STEAM.one, '');
    expect(none).toMatchObject({ ok: false });
    expect((none as { text: string }).text).toContain('mit deinem eigenen Battlemetrics-Token');
    // Token mit Abgleich: genau ein Treffer wird am Server getrackt (dort schon vorhanden: „schon getrackt“)
    expect(await s.tracker.setToken(BM_RCON)).toMatchObject({ ok: true });
    expect(await s.view.add!(FAKE_STEAM.one, 'Nachbarn Ost')).toEqual({
      ok: true,
      tracked: true,
      text: `Schon getrackt: ${FAKE_BM_OFFLINE.name} (Nachbarn Ost)`,
    });
    // zwei Treffer: Auswahl, der gewählte geht als BM-ID an den Server
    s.time.t += 3_000;
    const two = await s.view.add!(FAKE_STEAM.two, '');
    expect(two).toMatchObject({ ok: true, tracked: false, lookup: { via: 'steam' } });
    expect(await s.view.pick!(FAKE_BM_GUEST.id, 'Gäste')).toEqual({
      ok: true,
      text: 'Getrackt: Bärbel (Gruppe Gäste)',
    });
    await s.settle();
    const all = s.calls.join('\n');
    for (const id of Object.values(FAKE_STEAM)) expect(all).not.toContain(id);
    expect(s.calls.filter((c) => c.startsWith('track('))).toEqual([
      `track("${FAKE_BM_OFFLINE.id}","Nachbarn Ost")`,
      `track("${FAKE_BM_GUEST.id}","Gäste")`,
    ]);
    // die SteamID bleibt auch lokal nicht als eigene Angabe stehen (der Spieler steht nicht in der lokalen Liste)
    expect(
      s.db
        .select()
        .from(rustState)
        .all()
        .some((r) => r.value.includes(FAKE_STEAM.two)),
    ).toBe(false);
  });

  it('[AK Ausfall] nicht erreichbar oder Token abgelehnt: letzter Stand mit Alter und Grund, kein Rückfall auf die lokale Liste', async () => {
    const s = setup();
    await withLocalList(s);
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    const fetched = s.view.state().remote!.fetchedAt;
    s.server.mode('down');
    s.time.t += POLL_MS;
    await s.companion.tick();
    let state = s.view.state();
    expect(state.remote).toMatchObject({
      problem: 'Der Companion-Server ist nicht erreichbar.',
      fetchedAt: fetched,
      rejected: false,
    });
    expect(state.groups.map((g) => g.name)).toEqual(['Nachbarn Ost', 'Clan Süd']);
    s.server.mode('rejected');
    s.time.t += 5 * POLL_MS;
    await s.companion.tick();
    state = s.view.state();
    expect(state.remote).toMatchObject({ rejected: true, fetchedAt: fetched });
    expect(state.remote!.problem).toContain('lehnt das Geräte-Token ab');
    expect(state.stale).toBe(true);
    expect(state.groups.map((g) => g.name)).toEqual(['Nachbarn Ost', 'Clan Süd']);
    expect(s.companion.state()).toMatchObject({ rejected: true });
    // Verlauf: Grund statt Daten
    const h = await s.view.history('900101');
    expect(h).toMatchObject({ source: 'server', since: null });
    expect(h!.problem).toContain('lehnt das Geräte-Token ab');
    // Log: je Art eine Zeile
    expect(s.logs.filter((l) => l.startsWith('companion: Abruf'))).toEqual([
      'companion: Abruf fehlgeschlagen: unreachable',
      'companion: Abruf fehlgeschlagen: unauthorized (HTTP 401)',
    ]);
    s.server.mode('ok');
    s.time.t += POLL_MS;
    await s.companion.tick();
    expect(s.view.state().remote).toMatchObject({ problem: null, fetchedAt: s.time.t });
    expect(s.logs).toContain('companion: Server wieder erreichbar');
  });

  it('[AK Neustart] der letzte Stand vom Server bleibt über einen Neustart; Entfernen löscht Token und Stand, die lokale Liste gilt wieder', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0051-app-'));
    const file = path.join(dir, 'rc.sqlite');
    const first = setup({ db: openDb(file) });
    await withLocalList(first);
    await first.companion.set(ADDRESS, TOKEN);
    await first.settle();
    first.db.$client.close();
    const again = setup({ db: openDb(file), api: () => createFakeCompanion().api('https://x.invalid', TOKEN) });
    // ohne Abruf: letzter Stand, Abrufzeit von vorher
    const state = again.view.state();
    expect(state.remote).toMatchObject({ address: ADDRESS, fetchedAt: T0 + 3_000 });
    expect(state.groups).toHaveLength(2);
    expect(again.companion.remove()).toMatchObject({ ok: true });
    expect(again.companion.remove()).toEqual({ ok: false, text: 'Kein Companion-Server hinterlegt.' });
    const after = again.view.state();
    expect(after.remote).toBeUndefined();
    expect(after.groups.map((g) => g.name)).toEqual(['Eigene']);
    expect(
      again.db
        .select()
        .from(rustState)
        .all()
        .some((r) => r.key.startsWith('desktopServer')),
    ).toBe(false);
    expect(again.logs).toContain('companion: Server entfernt');
    again.db.$client.close();
    // weder Token noch Adresse stehen danach in der Datei (secure_delete, WAL geleert)
    const { readFileSync, existsSync } = await import('node:fs');
    for (const f of [file, `${file}-wal`]) {
      if (!existsSync(f)) continue;
      const bytes = readFileSync(f);
      expect(bytes.includes(Buffer.from(TOKEN)), f).toBe(false);
    }
  });

  it('[Nacharbeit 1] Neustart bei nicht erreichbarem Server: Info aus dem gespeicherten Stand (Gerät, Version, Rust-Server, missing), Alarm-Zeilen, keine neue /info-Anfrage', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0051-app-'));
    const file = path.join(dir, 'rc.sqlite');
    const first = setup({ db: openDb(file) });
    await first.companion.set(ADDRESS, TOKEN);
    await first.settle();
    first.db.$client.close();
    const again = setup({ db: openDb(file) });
    again.server.mode('down');
    expect(again.companion.state()).toMatchObject({
      configured: true,
      device: 'probe-laptop',
      version: '0.6.0',
      server: FAKE_SERVER,
      piscord: true,
      missing: [],
      bm: { enabled: true, server: FAKE_COMPANION.bm },
      checkedAt: T0,
    });
    expect(again.companion.alarmLines('probe-relay-1', again.time.t)[0]).toMatch(
      /^Getrackte Gegner online: Nachbarn Ost 1 von 2: Hannelore/,
    );
    // später, mit altem Stand: „keine aktuellen Daten“ statt nichts
    again.time.t += 10 * MIN;
    expect(again.companion.alarmLines('probe-relay-1', again.time.t)).toEqual(['Battlemetrics: keine aktuellen Daten']);
    again.time.t -= 10 * MIN;
    await again.companion.tick(true);
    expect(again.calls).toEqual(['tracker()']);
    expect(again.companion.state()).toMatchObject({
      device: 'probe-laptop',
      problem: 'Der Companion-Server ist nicht erreichbar.',
    });
    again.db.$client.close();
  });

  it('[Nacharbeit 2] Login/Logout nur, wenn der Companion-Server denselben Rust-Server beobachtet; sonst wird nur der Stand fortgeschrieben', async () => {
    let online = true;
    const clock = { now: () => T0 };
    const base = createFakeCompanion(() => clock.now());
    const s = setup({
      api: (address, token) => {
        const inner = base.api(address, token);
        return {
          ...inner,
          async tracker() {
            const l = await inner.tracker();
            l.at = s.time.t;
            l.ageMs = 0;
            l.groups[0]!.members[0]!.online = online;
            return l;
          },
        };
      },
    });
    clock.now = () => s.time.t;
    s.active.current = { relayId: 'anderes-relay', name: 'Anderer Server' };
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    online = false;
    s.time.t += POLL_MS;
    await s.companion.tick();
    expect(s.events).toEqual([]);
    expect(s.companion.alarmLines('anderes-relay', s.time.t)).toEqual([]);
    // wieder derselbe Server: der Vergleich setzt beim zuletzt gesehenen Stand an (offline → online)
    s.active.current = { relayId: 'probe-relay-1', name: FAKE_SERVER };
    online = true;
    s.time.t += POLL_MS;
    await s.companion.tick();
    expect(s.events.map((e) => [e.relayId, e.type, e.text])).toEqual([
      ['probe-relay-1', 'login', 'Login: Hannelore (Nachbarn Ost)'],
    ]);
  });

  it('[Nacharbeit 4] `trackPlayer` mit Server nimmt nur eine BM-Spieler-ID; SteamID oder Text gehen nicht hinaus', async () => {
    const s = setup();
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    for (const ref of [FAKE_STEAM.one, 'Hannelore', 'https://www.battlemetrics.com/players/900104', '', '12a']) {
      expect(await s.view.track(ref, ''), ref).toEqual({
        ok: false,
        text: 'Mit Companion-Server nimmt dieser Weg nur eine Battlemetrics-Spieler-ID.',
      });
    }
    expect(s.calls.filter((c) => c.startsWith('track('))).toEqual([]);
    expect(await s.view.track('900104', '')).toMatchObject({ ok: true });
    expect(s.calls.filter((c) => c.startsWith('track('))).toEqual(['track("900104","")']);
  });

  it('[Nacharbeit 5] Verlauf: Antwort und 401 eines inzwischen ersetzten Servers berühren den neuen nicht', async () => {
    let release: (() => void) | undefined;
    const base = createFakeCompanion(() => T0);
    const s = setup({
      api: (address, token) => {
        const inner = base.api(address, token);
        return {
          ...inner,
          history: async (id: string) => {
            await new Promise<void>((r) => (release = r));
            if (token === TOKEN) throw new CompanionError('unauthorized', { status: 401 });
            return inner.history(id);
          },
        };
      },
    });
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    const pending = s.view.history('900101');
    await s.settle();
    // derweil ein anderes Token hinterlegen
    expect(await s.companion.set(ADDRESS, 'rc_probe-zweites-token-0123456789')).toMatchObject({ ok: true });
    await s.settle();
    release!();
    const h = await pending;
    expect(h).toMatchObject({
      source: 'server',
      since: null,
      problem: 'Der Companion-Server wurde inzwischen geändert. Bitte erneut versuchen.',
    });
    expect(s.companion.state()).toMatchObject({ rejected: false, problem: null });
    expect(s.view.state().remote).toMatchObject({ rejected: false, problem: null });
  });

  it('[AK Verlauf] Verlauf vom Server, mit der Aggregation der App; nicht getrackt: null', async () => {
    const s = setup();
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    const h = await s.view.history('900101');
    expect(h).toMatchObject({ id: '900101', name: 'Hannelore', keepDays: 90, source: 'server' });
    expect(h!.since).not.toBeNull();
    expect(h!.onlineMs).toBeGreaterThan(0);
    expect(h!.weeks).toHaveLength(8);
    expect(await s.view.history('900104')).toBeNull();
  });

  it('[AK Ereignisse] Login und Logout aus zwei aufeinanderfolgenden Listen; Alarm-Zeilen aus der Liste des Servers', async () => {
    let online = true;
    const clock = { now: () => T0 };
    const base = createFakeCompanion(() => clock.now());
    const s = setup({
      api: (address, token) => {
        const inner = base.api(address, token);
        return {
          ...inner,
          async tracker() {
            const l = await inner.tracker();
            l.at = s.time.t;
            l.ageMs = 0;
            const m = l.groups[0]!.members[0]!;
            m.online = online;
            m.since = online ? s.time.t - 10 * MIN : null;
            return l;
          },
        };
      },
    });
    clock.now = () => s.time.t;
    await s.companion.set(ADDRESS, TOKEN);
    await s.settle();
    expect(s.companion.alarmLines('probe-relay-1', s.time.t)[0]).toMatch(
      /^Getrackte Gegner online: Nachbarn Ost 1 von 2: Hannelore \(10 min\); Clan Süd 1 von 1: xX<b>RoofCamper<\/b>Xx/,
    );
    expect(s.companion.alarmLines('anderes-relay', s.time.t)).toEqual([]);
    online = false;
    s.time.t += POLL_MS;
    await s.companion.tick();
    online = true;
    s.time.t += POLL_MS;
    await s.companion.tick();
    expect(s.events.map((e) => [e.relayId, e.type, e.text])).toEqual([
      ['probe-relay-1', 'logout', 'Logout: Hannelore (Nachbarn Ost) nach 10 min'],
      ['probe-relay-1', 'login', 'Login: Hannelore (Nachbarn Ost)'],
    ]);
    // nach einer Lücke über 5 min keine Meldungen
    online = false;
    s.time.t += 10 * MIN;
    await s.companion.tick();
    expect(s.events).toHaveLength(2);
  });

  it('[AK Brücke] Kanäle des Companion-Servers: Eingaben geprüft, Token nie in einer Antwort, nur eigene Fenster', async () => {
    const s = setup();
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    let trusted = true;
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      viewer: () => 'main',
      trusted: () => trusted,
      tracker: s.view,
      companion: s.companion,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    expect(await call(CHANNELS.setCompanion, ADDRESS, 5)).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    expect(await call(CHANNELS.setCompanion, 'x'.repeat(401), TOKEN)).toEqual({
      ok: false,
      text: 'Ungültige Eingabe.',
    });
    expect(await call(CHANNELS.setCompanion, ADDRESS, TOKEN)).toMatchObject({ ok: true });
    await s.settle();
    const answers = [
      await call(CHANNELS.companion),
      await call(CHANNELS.tracker, true),
      await call(CHANNELS.checkCompanion),
      await call(CHANNELS.trackerHistory, '900101'),
    ];
    expect(JSON.stringify(answers)).not.toContain(TOKEN);
    expect(answers[0]).toMatchObject({ configured: true, address: ADDRESS });
    expect(answers[2]).toEqual({ ok: true, text: 'Companion-Server erreichbar.' });
    trusted = false;
    for (const c of [CHANNELS.companion, CHANNELS.setCompanion, CHANNELS.removeCompanion, CHANNELS.checkCompanion]) {
      expect(() => handlers.get(c)!({}, ADDRESS, TOKEN)).toThrow('Aufruf nicht erlaubt');
    }
    trusted = true;
    expect(await call(CHANNELS.removeCompanion)).toMatchObject({ ok: true });
  });

  it('[AK ohne Server] ohne hinterlegten Server gehen alle Aufrufe unverändert an den Tracker der App', async () => {
    const s = setup();
    await withLocalList(s);
    const bmBefore = s.bm.requests();
    s.time.t += POLL_MS;
    await s.tracker.tick();
    expect(s.bm.requests()).toBe(bmBefore + 1);
    expect(s.view.state()).toEqual(s.tracker.state());
    expect(await s.view.renameGroup('eigene', 'Andere')).toEqual({ ok: true });
    expect(s.calls).toEqual([]);
    expect(s.companion.alarmLines('probe-relay-1', s.time.t)).toEqual([]);
  });

  it('[AK Quelltext] das Modul loggt keine Adresse und kein Token; nur `index.ts` baut den echten Zugang', async () => {
    const { readFileSync } = await import('node:fs');
    const root = path.resolve(import.meta.dirname, '..');
    const src = readFileSync(path.join(root, 'apps/desktop/src/main/companion.ts'), 'utf8');
    for (const line of src.split('\n').filter((l) => /\blog\(/.test(l))) {
      expect(line, line).not.toMatch(/address|token|\.name|text\)/);
    }
    expect(readFileSync(path.join(root, 'apps/desktop/src/main/companion-api.ts'), 'utf8')).not.toMatch(/\blog\(/);
    const users = ['core.ts', 'index.ts', 'fake.ts', 'companion.ts', 'bridge.ts'].filter((f) =>
      readFileSync(path.join(root, 'apps/desktop/src/main', f), 'utf8').includes('companionApi('),
    );
    expect(users).toEqual(['index.ts']);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Echte App-Umsetzung gegen den echten Server (`apps/bot/src/api.ts`), nur 127.0.0.1

class ServerBm implements Battlemetrics {
  players: BmOnlinePlayer[] = [];
  statuses: Record<string, BmPlayerStatus> = {};
  async searchServers() {
    return [];
  }
  async server(id: string) {
    return {
      server: { id, name: 'Probe-Server BM', players: this.players.length, maxPlayers: 100 },
      players: structuredClone(this.players),
    };
  }
  async player(id: string) {
    const s = this.statuses[id];
    if (!s) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return s;
  }
}

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  await Promise.all(closers.splice(0).map((c) => c()));
});

describe('RCP-0051 D: echte App-Umsetzung gegen den echten Server', () => {
  it('[AK Ende zu Ende] info, Liste, tracken, Gruppe, Verlauf, entfernen, 401 nach Widerruf', async () => {
    const db = openDb(path.join(mkdtempSync(path.join(tmpdir(), 'rc-0051-e2e-')), 'rc.sqlite'));
    db.insert(servers).values({ relayId: 'relay-1', name: 'Mein Rust-Server' }).run();
    db.insert(rustState).values({ key: 'activeServer', value: 'relay-1' }).run();
    db.insert(bmServers).values({ relayId: 'relay-1', bmId: '32425690', name: 'Probe-Server BM' }).run();
    // RCP-0053: Token der Kommandozeile handeln als Nutzer des Haupt-Accounts (gekoppelter Rust+-Account)
    db.insert(accounts)
      .values({
        fingerprint: 'aa:01',
        steamId: '76561198000000001',
        steamName: 'Ich',
        token: 'geheim',
        expiresAt: Date.now() + 86_400_000,
        push: {},
        linkedAt: 0,
      })
      .run();
    db.insert(serverPlayers)
      .values({ fingerprint: 'aa:01', relayId: 'relay-1', playerId: '76561198000000001', playerToken: '-1' })
      .run();
    const bm = new ServerBm();
    const time = { t: Date.now() };
    const never = () => {
      throw new Error('nicht erwartet');
    };
    const app = createApp({
      chat: new NullChat(),
      db,
      auth: { loginUrl: () => 'https://example.invalid', exchange: never, steamName: never, history: async () => [] },
      push: { register: never, unregister: never, listen: never },
      relay: { connect: never },
      bm,
      version: '9.9.9',
      now: () => time.t,
      log: () => {},
    } as never);
    const tokens = createTokenStore(db, () => time.t);
    const server = createApiServer({ tracker: app.tracker, tokens, version: '9.9.9', piscord: false, log: () => {} });
    closers.push(() => server.close());
    const port = await server.listen('127.0.0.1', 0);
    const added = tokens.add('laptop');
    if (!added.ok) throw new Error(added.text);
    const address = `http://127.0.0.1:${port}`;
    const api = companionApi(address, added.token);

    expect(await api.info()).toEqual({
      version: '9.9.9',
      api: 1,
      device: 'laptop',
      piscord: false,
      server: 'Mein Rust-Server',
      battlemetrics: { enabled: true, server: { id: '32425690', name: 'Probe-Server BM' } },
      missing: [],
    });
    expect(await api.tracker()).toMatchObject({ groups: [], entries: 0, at: null });

    bm.statuses['1001'] = { id: '1001', name: 'Alpha', online: false, lastSeen: null };
    expect(await api.track('1001', 'Nachbarn')).toEqual({
      result: 'tracked',
      text: 'getrackt: Alpha (Gruppe Nachbarn)',
      player: { id: '1001', name: 'Alpha', group: 'Nachbarn' },
    });
    expect((await api.track('1001', 'Nachbarn')).result).toBe('already');
    await expect(api.track('9999', '')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'not_found' } });
    bm.players = [{ id: '1001', name: 'Alpha', sessionStart: time.t - 30 * MIN }];
    await app.bmPoll();
    time.t += MIN;
    await app.bmPoll();
    const list = await api.tracker();
    expect(list.groups.map((g) => [g.name, g.members.map((m) => [m.id, m.name, m.online, m.sinceKnown])])).toEqual([
      ['Nachbarn', [['1001', 'Alpha', true, true]]],
    ]);
    expect(list.at).toBe(time.t);
    expect(await api.regroup('1001', 'Feinde')).toMatchObject({ result: 'regrouped', player: { group: 'Feinde' } });
    expect((await api.tracker()).groups.map((g) => g.name)).toEqual(['Feinde']);
    const h = await api.history('1001');
    expect(h).toMatchObject({ id: '1001', name: 'Alpha', keepDays: 90, reason: null });
    expect(h.sections).toEqual([{ online: true, start: time.t - MIN, end: time.t }]);
    // dieselbe Strecke durch die App: Aggregation wie bisher
    const s = setup({ api: (a, t) => companionApi(a, t) });
    // dieselbe Uhr wie der Server: mit der festen Uhr `T0` lägen seine Abschnitte ab diesem Zeitpunkt in der Zukunft
    s.time.t = time.t + 1000;
    expect(await s.companion.set(address, added.token)).toMatchObject({ ok: true });
    await s.settle();
    await vi.waitFor(() => expect(s.view.state().remote?.fetchedAt).not.toBeNull());
    expect(s.view.state().groups.map((g) => g.name)).toEqual(['Feinde']);
    const viaApp = await s.view.history('1001');
    expect(viaApp).toMatchObject({ source: 'server', onlineMs: MIN });

    expect(await api.untrack('1001')).toMatchObject({ result: 'untracked' });
    await expect(api.untrack('1001')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'not_found' } });
    await expect(api.history('1001')).rejects.toMatchObject({ kind: 'refused', detail: { code: 'not_found' } });

    // Widerruf: ab der nächsten Anfrage 401
    tokens.revoke('laptop');
    await expect(api.tracker()).rejects.toMatchObject({ kind: 'unauthorized' });
    await expect(companionApi(address, 'rc_falsch-0123456789abcdef').info()).rejects.toMatchObject({
      kind: 'unauthorized',
    });
    s.time.t += POLL_MS;
    await s.companion.tick();
    expect(s.view.state().remote).toMatchObject({ rejected: true });
    expect(s.view.state().groups.map((g) => g.name)).toEqual(['Feinde']);
  });
});
