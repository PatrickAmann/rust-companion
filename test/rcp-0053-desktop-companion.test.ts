// RCP-0053, Abschnitt G: die Desktop-App zeigt per Steam angemeldet die Liste des aktiven Rust-Servers (`relay`), mit
// den Einträgen der Teammitglieder, Gruppen, Online-Liste, Zuordnung, Kandidaten, Auflösen per Steam am Server und
// „Lokale Liste übernehmen“. Modul-Tests mit dem unechten Server des Probe-Modus und eigener Uhr; dazu die echte
// Umsetzung (`companionApi`, `createCompanion`) gegen den echten Server aus `apps/bot/src/api.ts` auf 127.0.0.1.
import { afterEach, describe, expect, it } from 'vitest';
import { BattlemetricsError, type Battlemetrics, type BmServer } from '../packages/core/src/battlemetrics/ports.js';
import { bmServers, rustState } from '../packages/core/src/db/schema.js';
import { openDb } from '../packages/core/src/db/index.js';
import { companionApi, CompanionError, type CompanionApi } from '../apps/desktop/src/main/companion-api.js';
import { createCompanion, trackerBridge, type CompanionLoginPorts } from '../apps/desktop/src/main/companion.js';
import {
  createFakeBm,
  createFakeCompanion,
  FAKE_BM_OFFLINE,
  FAKE_COMPANION,
  FAKE_SERVER,
  FAKE_STEAM,
  FAKE_STEAM_ID,
} from '../apps/desktop/src/main/fake.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { createTracker, type TrackerEvent } from '../apps/desktop/src/main/tracker.js';
import type { TeamMemberSummary, TrackerState } from '../apps/desktop/src/shared/api.js';
import { ALICE, BOB, CARL, harness, signIn, T0 as SERVER_T0 } from './helpers/companion-login.js';

const T0 = Date.parse('2026-12-13T12:00:00Z');
const MIN = 60_000;
const ADDRESS = FAKE_COMPANION.address;
const RELAY = FAKE_COMPANION.relay;
const DRESH = FAKE_COMPANION.bot;
const local = { token: false } as unknown as TrackerState;

const member = (steamId: string, name: string, leader = false): TeamMemberSummary => ({
  steamId,
  name,
  online: true,
  alive: true,
  leader,
  grid: 'G7',
  x: 1,
  y: 2,
  deathAt: 0,
  spawnAt: 0,
});
const PROBE_TEAM = [member(FAKE_STEAM_ID, 'Probe-Spieler'), member(DRESH, 'Dresh', true)];

/** Modul mit dem unechten Server, eigener Uhr, Datenbank im Speicher; zeichnet alle Aufrufe samt Argumenten auf */
function setup(o: { db?: ReturnType<typeof openDb>; local?: { id: string; group: string }[] } = {}) {
  const db = o.db ?? openDb(':memory:');
  const time = { t: T0 };
  const logs: string[] = [];
  const events: TrackerEvent[] = [];
  const server = createFakeCompanion(() => time.t);
  const calls: string[] = [];
  const hooks: { track?: (ref: string) => void; tracker?: (l: Awaited<ReturnType<CompanionApi['tracker']>>) => void } =
    {};
  const api = (address: string, token: string): CompanionApi => {
    const inner = server.api(address, token);
    const out: Record<string, unknown> = { ...inner };
    for (const name of [
      'tracker',
      'history',
      'track',
      'untrack',
      'regroup',
      'renameGroup',
      'removeGroup',
      'resolve',
      'players',
      'bm',
      'bmSearch',
      'setBm',
    ] as const) {
      const fn = inner[name] as (...a: unknown[]) => Promise<unknown>;
      out[name] = async (...a: unknown[]) => {
        calls.push(`${name}(${a.map((x) => JSON.stringify(x)).join(',')})`);
        if (name === 'track') hooks.track?.(a[0] as string);
        const r = await fn(...a);
        if (name === 'tracker') hooks.tracker?.(r as never);
        return r;
      };
    }
    return out as unknown as CompanionApi;
  };
  const active = { current: { relayId: RELAY, name: FAKE_SERVER } as { relayId: string; name: string } | undefined };
  const link = { connected: true };
  const login: CompanionLoginPorts = {
    public: server.login.public,
    account: server.login.account,
    window: server.login.window,
  };
  const sleeps: number[] = [];
  const companion = createCompanion({
    db,
    store: createStore(db),
    now: () => time.t,
    log: (area, text) => void logs.push(`${area}: ${text}`),
    api,
    active: () => active.current,
    onEvent: (e) => void events.push(e),
    onChange: () => {},
    login,
    self: () => ({ steamId: FAKE_STEAM_ID, steamName: 'Probe-Spieler' }),
    connected: () => link.connected,
    connection: () => (link.connected ? 1 : undefined),
    local: () => o.local ?? [],
    sleep: async (ms) => void sleeps.push(ms),
  });
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 0));
  };
  return { db, time, logs, events, server, calls, hooks, active, link, companion, settle, sleeps };
}

async function signedIn(s: ReturnType<typeof setup>) {
  s.companion.team(RELAY, 1, PROBE_TEAM);
  expect(await s.companion.login(ADDRESS, 'Probe-PC', FAKE_COMPANION.joinCode)).toMatchObject({ ok: true });
  await s.settle();
  await s.companion.tick(true);
  await s.settle();
}

const rows = (st: TrackerState) => st.groups.flatMap((g) => g.members.map((m) => `${g.name}|${m.id}|${m.owner}`));

describe('RCP-0053 G: Liste des aktiven Rust-Servers in der App (unechter Server)', () => {
  it('[AK G] jede Anfrage mit `relay`; Besitzer und Herkunft je Eintrag; Spalten aus der Liste', async () => {
    const s = setup();
    await signedIn(s);
    const st = s.companion.trackerState(local, false);
    expect(st.remote).toMatchObject({ via: 'steam', waiting: null, showTeam: true, hidden: 0, groupEdit: true });
    expect(rows(st)).toEqual([
      'Nachbarn Ost|900101|Dresh <b>Fumble</b>',
      `Nachbarn Ost|${FAKE_BM_OFFLINE.id}|Dresh <b>Fumble</b>`,
      'Clan Süd|900103|self',
    ]);
    const hannelore = st.groups[0]!.members[0]!;
    expect(hannelore).toMatchObject({ origin: 'bot', owners: ['Dresh <b>Fumble</b>'] });
    expect(hannelore.lastLogin).not.toBeNull();
    expect(hannelore.weekMs).toBeGreaterThan(0);
    expect(s.calls.filter((c) => c.startsWith('tracker('))).not.toContain('tracker()');
    expect(s.calls).toContain(`tracker(${JSON.stringify(RELAY)})`);
  });

  it('[AK G] Schalter „Einträge von Teammitgliedern zeigen“: blendet nur in der Liste aus, bleibt gemerkt', async () => {
    const s = setup();
    await signedIn(s);
    expect(s.companion.setShowTeam(false)).toMatchObject({ ok: true });
    const st = s.companion.trackerState(local, false);
    expect(rows(st)).toEqual(['Clan Süd|900103|self']);
    expect(st.remote).toMatchObject({ showTeam: false, hidden: 2 });
    // Alarm-Zeilen und „Zuweisen …“ nutzen weiter alle Einträge
    expect(s.companion.alarmLines(RELAY, s.time.t)[0]).toContain('Hannelore');
    expect(s.companion.trackedPlayers()).toHaveLength(3);
    // gemerkt (auch nach einem Neustart) und nicht beim Abmelden gelöscht
    const again = setup({ db: s.db });
    expect(
      JSON.parse(
        s.db
          .select()
          .from(rustState)
          .all()
          .find((r) => r.key === 'desktopTrackerRemote')!.value,
      ),
    ).toMatchObject({ showTeam: false });
    expect(again.companion.trackerState(local, false).remote!.showTeam).toBe(false);
    again.companion.stop();
  });

  it('[AK G] Namen: Kandidaten, getrackt erst die gewählte ID; SteamID und …/id/<Name> über den Server; ohne Schlüssel erklärt', async () => {
    const s = setup();
    await signedIn(s);
    // ein Online-Treffer wird getrackt, nur Offline-Treffer: Auswahl
    expect(await s.companion.add('nox', '')).toMatchObject({ ok: true, tracked: true, text: /^Getrackt: noxx/ });
    const found = await s.companion.add('sprin', '');
    expect(found).toMatchObject({ ok: true, tracked: false, lookup: { via: 'name' } });
    expect(await s.companion.pick('900102', '')).toMatchObject({ ok: false, text: /nicht aus der letzten Suche/ });
    expect(await s.companion.pick(FAKE_BM_OFFLINE.id, 'Gäste')).toEqual({
      ok: true,
      text: 'Getrackt: sprinkles (Gruppe Gäste)',
    });
    // SteamID: der Server löst sie auf (die Eingabe geht an ihn), nie von selbst getrackt
    const steam = await s.companion.add(FAKE_STEAM.two, '');
    expect(steam).toMatchObject({
      ok: true,
      tracked: false,
      lookup: { via: 'steamName', name: 'Hannelore', candidates: [{ id: '900101', groups: ['Nachbarn Ost'] }] },
    });
    const vanity = await s.companion.add('https://steamcommunity.com/id/noxx-probe/', '');
    expect(vanity).toMatchObject({ lookup: { name: 'noxx', candidates: [{ name: 'noxx' }, { name: 'noxx_tv' }] } });
    expect(s.calls).toContain(`resolve(${JSON.stringify(FAKE_STEAM.two)},${JSON.stringify(RELAY)})`);
    expect(s.calls).toContain(`resolve("steamcommunity.com/id/noxx-probe",${JSON.stringify(RELAY)})`);
    // die SteamID steht nie im Log
    expect(s.logs.join('\n')).not.toMatch(/7656/);
    s.server.mode('noSteamKey');
    const none = await s.companion.add(FAKE_STEAM.one, '');
    expect(none).toMatchObject({ ok: false, text: /RC_STEAM_KEY/ });
    // über die Brücke: mit Steam nie der eigene Battlemetrics-Weg der App
    const bm = createFakeBm(() => s.time.t);
    const tracker = createTracker({
      db: s.db,
      store: createStore(s.db),
      active: () => s.active.current,
      now: () => s.time.t,
      log: () => {},
      api: bm.api,
      remote: s.companion.remote,
      onEvent: () => {},
      onChange: () => {},
    });
    const view = trackerBridge(tracker, s.companion);
    s.server.mode('steamKey');
    expect(await view.add!(FAKE_STEAM.two, '')).toMatchObject({ ok: true, tracked: false });
    expect(bm.requests()).toBe(0);
  });

  it('[AK G] Gruppen umbenennen und entfernen; Online-Liste nur bei offener Ansicht; Zuordnung suchen und setzen', async () => {
    const s = setup();
    await signedIn(s);
    expect(await s.companion.renameGroup('clan süd', 'Clan Nord')).toEqual({
      ok: true,
      text: 'Gruppe Clan Süd heißt jetzt Clan Nord',
    });
    expect(s.calls).toContain(`renameGroup("clan süd","Clan Nord",${JSON.stringify(RELAY)})`);
    expect(await s.companion.removeGroup('clan nord')).toEqual({
      ok: true,
      text: 'Gruppe Clan Nord entfernt (1 Spieler)',
    });
    await s.settle();
    expect(s.companion.trackerState(local, false).groups.map((g) => g.name)).toEqual(['Nachbarn Ost']);
    // Online-Liste: nicht ohne offene Ansicht
    s.time.t += MIN;
    await s.companion.tick(true);
    await s.settle();
    expect(s.calls.filter((c) => c.startsWith('players('))).toEqual([]);
    s.companion.trackerState(local, true, true);
    await s.settle();
    expect(s.calls.filter((c) => c.startsWith('players('))).toEqual([`players(${JSON.stringify(RELAY)})`]);
    const st = s.companion.trackerState(local, false, true);
    expect(st.remote!.players!.online.map((p) => p.id)).toContain('900101');
    expect(st.remote!.players!.online.find((p) => p.id === '900101')!.groups).toEqual(['Nachbarn Ost']);
    expect(st.remote!.observed).toBe(true);
    // höchstens einmal je Minute
    await s.companion.tick();
    await s.settle();
    expect(s.calls.filter((c) => c.startsWith('players('))).toHaveLength(1);
    // Zuordnung
    expect(await s.companion.searchBm('Trio')).toEqual({
      ok: true,
      servers: [{ id: '9000002', name: 'Probe-Server | Trio | Weekly', players: 17, maxPlayers: 150 }],
    });
    expect(await s.companion.assignBm('https://www.battlemetrics.com/servers/rust/9000002')).toMatchObject({
      ok: true,
      text: /^Zugeordnet: Probe-Server \| Trio \| Weekly/,
    });
    await s.settle();
    expect(s.companion.trackerState(local, false).mapping).toEqual({
      bmId: '9000002',
      name: 'Probe-Server | Trio | Weekly',
    });
    expect(await s.companion.assignBm('kein Server')).toMatchObject({ ok: false });
  });

  it('[AK G] „Lokale Liste übernehmen“: nacheinander, wartet bei Grenzen, Ergebnis; danach nicht mehr angeboten', async () => {
    const s = setup({
      local: [
        { id: '900105', group: 'Eigene' },
        { id: '900101', group: 'Nachbarn Ost' },
        { id: '900105', group: 'eigene' },
        { id: '999999', group: 'Weg' },
      ],
    });
    await signedIn(s);
    expect(s.companion.trackerState(local, false).remote!.adopt).toEqual({
      entries: 4,
      running: false,
      done: 0,
      result: null,
      // Nacharbeit RCP-0053: der Dialog nennt den Zielserver
      target: s.active.current?.name ?? null,
    });
    // der erste Versuch stößt an die Grenze des Servers: warten (Retry-After), dann weiter
    let limited = true;
    s.hooks.track = () => {
      if (limited) {
        limited = false;
        throw new CompanionError('limited', { status: 429, retryMs: 6_000 });
      }
    };
    expect(await s.companion.adopt()).toMatchObject({ ok: true, text: /3 Einträge/ });
    await s.settle();
    expect(s.sleeps).toEqual([6_000]);
    const st = s.companion.trackerState(local, false).remote!;
    expect(st.adopt).toMatchObject({
      running: false,
      result: '1 übernommen, 1 schon vorhanden, 1 fehlgeschlagen.',
    });
    // nur BM-IDs und Gruppennamen gingen hinaus
    expect(s.calls.filter((c) => c.startsWith('track('))).toEqual([
      `track("900105","Eigene",${JSON.stringify(RELAY)})`,
      `track("900105","Eigene",${JSON.stringify(RELAY)})`,
      `track("900101","Nachbarn Ost",${JSON.stringify(RELAY)})`,
      `track("999999","Weg",${JSON.stringify(RELAY)})`,
    ]);
    expect(s.logs).toContain('companion: Lokale Liste übernommen: 1 neu, 1 vorhanden, 1 fehlgeschlagen');
    expect(s.companion.dismissAdopt()).toMatchObject({ ok: true });
    expect(s.companion.trackerState(local, false).remote!.adopt).toBeNull();
    const again = setup({ db: s.db, local: [{ id: '900105', group: 'Eigene' }] });
    expect(again.companion.trackerState(local, false).remote?.adopt ?? null).toBeNull();
    again.companion.stop();
  });

  it('[AK G] Login/Logout und Alarm-Zeilen gehören über `relay` zum aktiven Server, ohne Namensvergleich; ohne Server: Erklärung', async () => {
    const s = setup();
    let online = true;
    s.hooks.tracker = (l) => {
      l.at = s.time.t;
      l.ageMs = 0;
      const m = l.groups[0]!.members[0]!;
      m.online = online;
      m.since = online ? s.time.t - 10 * MIN : null;
    };
    // der Name des aktiven Servers weicht vom Namen ab, den der Server kennt
    s.active.current = { relayId: RELAY, name: 'Anders benannt' };
    await signedIn(s);
    expect(s.companion.alarmLines(RELAY, s.time.t)[0]).toMatch(
      /^Getrackte Gegner online: Nachbarn Ost 1 von 2: Hannelore/,
    );
    expect(s.companion.alarmLines('anderes-relay', s.time.t)).toEqual([]);
    online = false;
    s.time.t += MIN;
    await s.companion.tick();
    expect(s.events.map((e) => [e.relayId, e.type])).toEqual([[RELAY, 'logout']]);
    // kein aktiver Server: keine Liste, Erklärung; keine Anfrage ohne `relay`
    s.active.current = undefined;
    const st = s.companion.trackerState(local, false);
    expect(st.groups).toEqual([]);
    expect(st.remote).toMatchObject({ waitingCode: 'no_server' });
    expect(await s.companion.track('900105', '')).toMatchObject({ ok: false, text: /kein Rust-Server aktiv/ });
    s.time.t += MIN;
    await s.companion.tick(true);
    expect(s.calls.filter((c) => c === 'tracker()')).toEqual([]);
  });
});

// --- echte Umsetzung gegen den echten Server ---

/** Battlemetrics im Speicher für den Kern des Servers */
class ServerBm implements Battlemetrics {
  worlds: Record<string, { server: BmServer; players: { id: string; name: string; sessionStart: number | null }[] }> =
    {};
  serverList: BmServer[] = [];
  async searchServers(q: string) {
    return this.serverList.filter((x) => x.name.toLowerCase().includes(q.toLowerCase()));
  }
  async server(id: string) {
    const w = this.worlds[id];
    if (!w) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return structuredClone(w);
  }
  async player(id: string) {
    const names: Record<string, string> = { '1001': 'Anna', '1002': 'Bernd', '1004': 'Dieter', '1005': 'Emil' };
    if (!names[id]) throw new BattlemetricsError('NOT_FOUND', 'unbekannt');
    return { id, name: names[id], online: false, lastSeen: SERVER_T0 - 3_600_000 };
  }
  async searchPlayers() {
    return [];
  }
}

describe('RCP-0053 G: App gegen den echten Companion-Server (127.0.0.1)', () => {
  const closers: (() => Promise<void>)[] = [];
  afterEach(async () => {
    for (const c of closers.splice(0)) await c();
  });

  it('[AK G] zwei Nutzer im Team sehen gegenseitig ihre Einträge, ein Dritter nicht; Kandidaten, Gruppen, Online-Liste, Zuordnung, `no_report`', async () => {
    // Relay-ID mit Zeichen, die kodiert werden müssen
    const SPECIAL = 'relay/53+&=?#x';
    const bm = new ServerBm();
    bm.worlds['32425690'] = {
      server: { id: '32425690', name: 'Probe-Server BM', players: 3, maxPlayers: 100 },
      players: [
        { id: '1001', name: 'Anna', sessionStart: SERVER_T0 - 90 * MIN },
        { id: '1002', name: 'Bernd', sessionStart: SERVER_T0 - 30 * MIN },
        { id: '1003', name: 'Berta', sessionStart: null },
      ],
    };
    bm.worlds['555'] = { server: { id: '555', name: 'Zweiter Server', players: 0, maxPlayers: 10 }, players: [] };
    bm.serverList = [{ id: '555', name: 'Zweiter Server', players: 0, maxPlayers: 10 }];
    const h = await harness({
      bm,
      limits: {
        perToken: { burst: 10_000, perSec: 1000 },
        writesPerToken: { burst: 10_000, perSec: 1000 },
        teamReportsPerUser: { burst: 10_000, perSec: 1000 },
      },
    });
    closers.push(h.close);
    h.db.insert(bmServers).values({ relayId: SPECIAL, bmId: '32425690', name: 'Probe-Server BM' }).run();
    const alice = await signIn(h, ALICE, { device: 'Alice-PC' });
    const bob = await signIn(h, BOB, { device: 'Bob-PC' });
    const carl = await signIn(h, CARL, { device: 'Carl-PC' });
    const put = (token: string, members: [string, string][]) =>
      h.call('PUT', '/api/v1/team', {
        auth: `Bearer ${token}`,
        body: {
          server: { relay: SPECIAL, name: 'Mein Rust-Server' },
          members: members.map(([steamId, name]) => ({ steamId, name })),
        },
      });
    expect(
      (
        await put(bob, [
          [BOB, 'Bob'],
          [ALICE, 'Alice'],
        ])
      ).status,
    ).toBe(200);
    expect((await put(carl, [[CARL, 'Carl']])).status).toBe(200);

    /** Was die App tatsächlich an den Server schickt */
    const sent: { url: string; method: string; body: string }[] = [];
    const recording = (async (url: string, init: RequestInit = {}) => {
      sent.push({ url, method: init.method ?? 'GET', body: typeof init.body === 'string' ? init.body : '' });
      return fetch(url, init);
    }) as unknown as typeof fetch;
    const db = openDb(':memory:');
    const store = createStore(db);
    store.write('desktopServerToken', { address: h.base, token: alice, via: 'steam', steamId: ALICE });
    const link = { connected: false };
    const companion = createCompanion({
      db,
      store,
      now: () => h.time.t,
      log: () => {},
      api: (a, t) => companionApi(a, t, recording),
      active: () => ({ relayId: SPECIAL, name: 'Mein Rust-Server' }),
      onEvent: () => {},
      onChange: () => {},
      login: {
        public: () => {
          throw new Error('nicht erwartet');
        },
        account: (a, t) => companionApi(a, t, recording),
        window: async () => null,
      },
      self: () => ({ steamId: ALICE, steamName: 'Alice' }),
      connected: () => link.connected,
      connection: () => (link.connected ? 1 : undefined),
    });
    closers.push(async () => companion.stop());
    const settle = async () => {
      for (let i = 0; i < 40; i++) await new Promise((r) => setTimeout(r, 5));
    };

    // ohne eigene Team-Meldung: `no_report`, Erklärung statt Liste
    await companion.tick(true);
    await settle();
    expect(companion.trackerState(local, false).remote).toMatchObject({ waitingCode: 'no_report' });
    // verbunden mit Team-Stand: die App meldet, die Liste kommt von selbst
    link.connected = true;
    companion.team(SPECIAL, 1, [member(ALICE, 'Alice', true), member(BOB, 'Bob')]);
    await settle();
    expect(companion.trackerState(local, false).remote).toMatchObject({ waitingCode: null, waiting: null });

    // Alice trackt per Name (ein Online-Treffer), Bob am Server per ID; Carl trackt für sich
    expect(await companion.add('anna', 'Raid')).toMatchObject({ ok: true, tracked: true });
    const bobTrack = await h.call('POST', '/api/v1/tracker', {
      auth: `Bearer ${bob}`,
      body: { relay: SPECIAL, ref: '1004', group: 'raid' },
    });
    expect(bobTrack.status).toBe(201);
    await h.call('POST', '/api/v1/tracker', {
      auth: `Bearer ${carl}`,
      body: { relay: SPECIAL, ref: '1005', group: 'Carls' },
    });
    await companion.tick(true);
    await settle();
    let st = companion.trackerState(local, false);
    expect(rows(st)).toEqual(['Raid|1001|self', 'Raid|1004|Bob']);
    // Carl sieht weder Alice noch Bob
    const forCarl = await h.call('GET', `/api/v1/tracker?relay=${encodeURIComponent(SPECIAL)}`, {
      auth: `Bearer ${carl}`,
    });
    expect(forCarl.json!.groups.flatMap((g: { members: { id: string }[] }) => g.members.map((m) => m.id))).toEqual([
      '1005',
    ]);
    // Bob sieht Alices Eintrag mit ihrem Namen
    const forBob = await h.call('GET', `/api/v1/tracker?relay=${encodeURIComponent(SPECIAL)}`, {
      auth: `Bearer ${bob}`,
    });
    expect(forBob.json!.groups[0].members.map((m: { owner: string }) => m.owner)).toEqual(['Alice', 'self']);
    companion.setShowTeam(false);
    expect(rows(companion.trackerState(local, false))).toEqual(['Raid|1001|self']);
    companion.setShowTeam(true);

    // Kandidaten: zwei Online-Treffer, getrackt erst die gewählte ID
    const amb = await companion.add('Ber', 'Raid');
    expect(amb).toMatchObject({
      ok: true,
      tracked: false,
      lookup: {
        candidates: [
          { id: '1002', name: 'Bernd', online: true },
          { id: '1003', name: 'Berta', online: true },
        ],
      },
    });
    expect(await companion.pick('1002', 'Raid')).toMatchObject({ ok: true, text: /^Getrackt: Bernd/ });

    // Gruppen: umbenennen (Schlüssel kodiert) und entfernen, für alle sichtbaren Einträge
    expect(await companion.renameGroup('raid', 'Nachbarn Süd')).toMatchObject({ ok: true });
    await settle();
    expect(companion.trackerState(local, false).groups.map((g) => g.key)).toEqual(['nachbarn süd']);
    expect(await companion.removeGroup('nachbarn süd')).toMatchObject({ ok: true, text: /3 Spieler/ });
    await settle();
    expect(companion.trackerState(local, false).groups).toEqual([]);
    expect(
      (await h.call('GET', `/api/v1/tracker?relay=${encodeURIComponent(SPECIAL)}`, { auth: `Bearer ${bob}` })).json!
        .entries,
    ).toBe(0);

    // Online-Liste mit offener Ansicht
    companion.trackerState(local, true, true);
    await settle();
    st = companion.trackerState(local, false, true);
    expect(st.remote!.players!.online.map((p) => p.name)).toEqual(['Anna', 'Bernd', 'Berta']);

    // Zuordnung: suchen und setzen
    expect(await companion.searchBm('Zweiter')).toMatchObject({ ok: true, servers: [{ id: '555' }] });
    // Nacharbeit RCP-0053: Carl (anderes Team) hat Einträge auf diesem Server, die Zuordnung ist gesperrt
    expect(await companion.assignBm('555')).toMatchObject({ ok: false, text: /mit allen anderen Trackern/ });
    await h.call('DELETE', `/api/v1/tracker/1005?relay=${encodeURIComponent(SPECIAL)}`, { auth: `Bearer ${carl}` });
    expect(await companion.assignBm('555')).toMatchObject({ ok: true, text: /^Zugeordnet: Zweiter Server/ });
    await settle();
    expect(companion.trackerState(local, false).mapping).toEqual({ bmId: '555', name: 'Zweiter Server' });

    // jede Tracker-Anfrage trug `relay`, kodiert; nie die Liste ohne `relay`
    const enc = encodeURIComponent(SPECIAL);
    for (const r of sent) {
      const u = new URL(r.url);
      if (u.pathname.startsWith('/api/v1/tracker')) {
        if (r.method === 'POST') expect(JSON.parse(r.body).relay, r.url).toBe(SPECIAL);
        else expect(u.searchParams.get('relay'), r.url).toBe(SPECIAL);
      }
      if (u.pathname.startsWith('/api/v1/servers/')) expect(r.url).toContain(`/api/v1/servers/${enc}/`);
    }
    expect(sent.some((r) => r.url.includes('/api/v1/tracker/groups/nachbarn%20s%C3%BCd'))).toBe(true);
  });
});
