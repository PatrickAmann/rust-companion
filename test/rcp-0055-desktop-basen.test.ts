// RCP-0055, App: geteilte Basen und Türcodes (Abruf, Anzeige, Wechsel der Sichtbarkeit samt Fehlerfällen, Rückfrage,
// nichts lokal), Brücke, Quelltext-Regeln und die echte Umsetzung gegen den echten Companion-Server an 127.0.0.1.
// Die Codes sind erfundene Probe-Werte, lang und ohne Muster, damit die Suche in Dateien nicht zufällig trifft.
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createBases, type ClipboardPort } from '../apps/desktop/src/main/bases.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import {
  companionApi,
  CompanionError,
  parseBase,
  parseBaseCode,
  type CompanionAccountApi,
} from '../apps/desktop/src/main/companion-api.js';
import { createFakeDepot } from '../apps/desktop/src/main/fake-teambase.js';
import { createMapItems } from '../apps/desktop/src/main/mapitems.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { BASES_POLL_MS, createSharedBases } from '../apps/desktop/src/main/sharedbases.js';
import { createSharedMap } from '../apps/desktop/src/main/sharedmap.js';
import { eq } from 'drizzle-orm';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { SHARE_CODE_WARNING, type BaseContext } from '../apps/desktop/src/shared/bases.js';
import { openDb, type Db } from '../packages/core/src/db/index.js';
import { apiBaseCodes, baseCodes, bases as baseTable, rustState } from '../packages/core/src/db/schema.js';
import { ALICE, BOB, CARL, harness, RELAY, signIn } from './helpers/companion-login.js';

const T0 = Date.UTC(2026, 11, 13, 12, 0, 0);
const WIPE = '111:4000:1000';
const CODE_A = '83649175';
const CODE_B = '50213694';
const DRESH_GATE = '2468';
const NOTE = 'Notiz-zum-Wiederfinden-p4m';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

/** Companion-Server im Speicher (dieselbe Fassung wie im Probe-Modus) mit Schaltern für Fehler; zählt Aufrufe */
function stubServer(now: () => number) {
  const s = {
    fresh: true,
    down: false,
    fail: new Set<string>(),
    /** Nacharbeit: ausführen, dann trotzdem einen Netzfehler melden (mehrdeutig); `downAfter`: danach nicht erreichbar */
    after: new Set<string>(),
    downAfter: false,
    calls: [] as string[],
    sent: [] as unknown[],
  };
  const depot = createFakeDepot({
    now,
    bot: 'dresh',
    botName: 'Dresh',
    relay: 'r1',
    fresh: () => s.fresh,
    botMarker: () => null,
  });
  const inner = depot.api(
    () => ({ steamId: 'me', visible: new Set(['me', 'dresh']) }),
    () => 'me',
  );
  const wrap = <K extends keyof typeof inner>(name: K) =>
    (async (...args: unknown[]) => {
      s.calls.push(name);
      s.sent.push([name, ...args]);
      if (s.down) throw new CompanionError('unreachable');
      if (s.fail.has(name)) throw new CompanionError('unreachable');
      const r = await (inner[name] as (...a: unknown[]) => Promise<unknown>)(...args);
      if (s.after.has(name)) {
        s.after.delete(name);
        if (s.downAfter) s.down = true;
        throw new CompanionError('timeout');
      }
      return r;
    }) as (typeof inner)[K];
  const api = {
    me: async () => {
      throw new Error('nicht erwartet');
    },
    revokeDevice: async () => {
      throw new Error('nicht erwartet');
    },
    reportTeam: async () => {
      throw new Error('nicht erwartet');
    },
    team: async () => {
      throw new Error('nicht erwartet');
    },
    baseList: wrap('baseList'),
    createBase: wrap('createBase'),
    updateBase: wrap('updateBase'),
    deleteBase: wrap('deleteBase'),
    createCode: wrap('createCode'),
    updateCode: wrap('updateCode'),
    deleteCode: wrap('deleteCode'),
    readCode: wrap('readCode'),
    deleteMyBases: wrap('deleteMyBases'),
  } as CompanionAccountApi;
  return { s, api, inner };
}

function setup(o: { access?: boolean } = {}) {
  const w = { key: WIPE, live: true };
  const dir = mkdtempSync(path.join(tmpdir(), 'rc-0055-'));
  const db = openDb(path.join(dir, 'app.sqlite'));
  const time = { t: T0 };
  const now = () => time.t;
  const stub = stubServer(now);
  const lines: string[] = [];
  const clip = { text: '' };
  const clipboard: ClipboardPort = {
    read: async () => clip.text,
    write: async (t) => void (clip.text = t),
    clear: () => void (clip.text = ''),
  };
  const log = (area: string, text: string) => void lines.push(`${area} ${text}`);
  const local = createBases({
    db,
    store: createStore(db),
    now,
    log,
    active: () => ({ relayId: 'r1', name: 'Probe-Server' }),
    wipe: () => (w.live ? { key: w.key, mapSize: 4000, complete: true, askedAt: time.t } : undefined),
    connected: () => w.live,
    clipboard,
    onChange: () => {},
  });
  const access = { on: o.access ?? true, owner: undefined as string | undefined, api: stub.api };
  const reports: string[] = [];
  const shared = createSharedBases({
    store: createStore(db),
    now,
    log,
    local,
    access: () => (access.on ? { api: access.api, key: 'anmeldung-1', owner: access.owner } : undefined),
    noReport: (relay) => reports.push(relay),
    blocker: () => undefined,
    onChange: () => {},
  });
  const ctx: BaseContext = { relayId: 'r1', wipe: WIPE };
  /** Abruf anstoßen und warten, bis der Stand da ist */
  const sync = async () => {
    time.t += BASES_POLL_MS;
    shared.state();
    for (let i = 0; i < 200; i++) {
      await sleep(2);
      const st = shared.state();
      if (st.team?.at !== null && st.team!.at! >= time.t) return st;
    }
    throw new Error('kein Abruf');
  };
  const items = createMapItems({ db, now });
  const addBase = (name: string, more: object = {}) => {
    const r = local.save(ctx, null, { name, note: NOTE, markerId: null, devices: [], cameras: [], ...more });
    if (!r.ok) throw new Error(r.text);
    return r.id;
  };
  const addCode = (baseId: number, label: string, value: string) => {
    const r = local.insertCode(ctx, baseId, { label, code: value });
    if (!r.ok) throw new Error(r.text);
    return r.id;
  };
  /** Alle Dateien der App-Datenbank (samt WAL) nach einem Text durchsuchen */
  const inFiles = (needle: string) =>
    readdirSync(dir).filter(
      (f) => f.startsWith('app.sqlite') && readFileSync(path.join(dir, f)).includes(Buffer.from(needle)),
    );
  return {
    dir,
    db,
    time,
    stub,
    lines,
    clip,
    local,
    shared,
    access,
    reports,
    ctx,
    sync,
    items,
    addBase,
    addCode,
    inFiles,
    w,
  };
}

/** Was die App in `rust_state` hält, als Text */
const stateRows = (db: Db) => JSON.stringify(db.select().from(rustState).all());

describe('RCP-0055 App: ohne Server wie bisher', () => {
  it('[AK ohne Server] ohne Anmeldung per Steam: lokale Basen wie bisher, keine Anfrage, Teilen abgelehnt', async () => {
    const t = setup({ access: false });
    const id = t.addBase('Hauptbasis');
    t.addCode(id, 'Tor', CODE_A);
    const merged = t.shared.state();
    const plain = t.local.state();
    expect(merged.bases).toEqual(plain.bases);
    expect(merged.team).toMatchObject({ available: false, showTeam: true, acknowledged: false });
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'team')).toMatchObject({
      ok: false,
      text: expect.stringContaining('nur per Steam'),
    });
    expect(t.stub.s.calls).toEqual([]);
  });
});

describe('RCP-0055 App: Abruf und Anzeige', () => {
  it('[AK Anzeige] fremde Basis mit Besitzer und Bezeichnungen, nie Werte; Schalter „Basen von Teammitgliedern zeigen“', async () => {
    const t = setup();
    const st = await t.sync();
    const dresh = st.bases.find((b) => b.name === 'Dreshs Turm')!;
    expect(dresh).toMatchObject({
      visibility: 'team',
      shared: { owner: 'Dresh', writable: true, anchor: null, missing: false },
      codes: [
        { label: 'Haupttor', shared: { lastViewed: null } },
        { label: 'Turmtür', shared: { lastViewed: null } },
      ],
    });
    expect(dresh.id).toBeLessThan(0);
    expect(JSON.stringify(st)).not.toContain(DRESH_GATE);
    expect(t.shared.setShowTeam(false)).toEqual({ ok: true });
    expect(t.shared.state().bases.some((b) => b.name === 'Dreshs Turm')).toBe(false);
    expect(t.shared.state().team!.showTeam).toBe(false);
    t.shared.setShowTeam(true);
    // nicht frisch: nur lesen, mit Erklärung
    t.stub.s.fresh = false;
    const stale = (await t.sync()).bases.find((b) => b.name === 'Dreshs Turm')!;
    expect(stale.shared).toMatchObject({ writable: false });
    expect(stale.shared!.readOnly).toContain(
      'gehört Dresh; dessen App war seit über einem Tag nicht am Companion-Server',
    );
    const r = await t.shared.reveal(t.ctx, stale.shared!.id, stale.codes[0]!.id);
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining('dessen App war seit über einem Tag') });
  });

  it('[AK nichts lokal] geteilte Codes: Anzeigen und Kopieren fragen je Aufruf den Server; Datenbank, Cache, Stand ohne Wert', async () => {
    const t = setup();
    const st = await t.sync();
    const dresh = st.bases.find((b) => b.name === 'Dreshs Turm')!;
    const code = dresh.codes[0]!;
    const before = t.stub.s.calls.filter((c) => c === 'readCode').length;
    expect(await t.shared.reveal(t.ctx, dresh.shared!.id, code.id)).toEqual({ ok: true, code: DRESH_GATE });
    expect(await t.shared.reveal(t.ctx, dresh.shared!.id, code.id)).toEqual({ ok: true, code: DRESH_GATE });
    expect(await t.shared.copy(t.ctx, dresh.shared!.id, code.id)).toMatchObject({ ok: true });
    expect(t.clip.text).toBe(DRESH_GATE);
    expect(t.stub.s.calls.filter((c) => c === 'readCode').length - before).toBe(3);
    // Zwischenablage nach 30 s geleert
    t.time.t += 31_000;
    await t.local.tick();
    expect(t.clip.text).toBe('');
    // „zuletzt angezeigt von dir“
    const after = await t.sync();
    expect(after.bases.find((b) => b.name === 'Dreshs Turm')!.codes[0]!.shared!.lastViewed).toMatchObject({
      by: 'dir',
    });
    expect(JSON.stringify(after)).not.toContain(DRESH_GATE);
    expect(stateRows(t.db)).not.toContain(DRESH_GATE);
    expect(t.inFiles(DRESH_GATE)).toEqual([]);
    expect(t.lines.join('\n')).not.toContain(DRESH_GATE);
    // ohne Verbindung zum Server: nicht verfügbar
    t.stub.s.down = true;
    t.time.t += 60_000;
    expect(await t.shared.reveal(t.ctx, dresh.shared!.id, code.id)).toMatchObject({ ok: false });
  });
});

describe('RCP-0055 App: Wechsel der Sichtbarkeit', () => {
  it('[AK privat → geteilt] Basis: erst am Server anlegen, dann lokal Notiz sicher löschen; privater Marker wird erfragt', async () => {
    const t = setup();
    await t.sync();
    const marker = t.items.save({ relayId: 'r1', wipe: WIPE, mapSize: 4000 }, null, {
      kind: 'marker',
      name: 'Zuhause',
      note: '',
      color: 'red',
      icon: 'home',
      x: 100,
      y: 100,
      x2: null,
      y2: null,
      radius: null,
      visibility: 'own',
    });
    if (!marker.ok) throw new Error(marker.text);
    const id = t.addBase('Hauptbasis', { markerId: marker.item.id });
    const codeId = t.addCode(id, 'Tor', CODE_A);
    // privater Marker: erst fragen
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'team')).toMatchObject({ ok: false, ask: 'marker' });
    expect(t.stub.s.calls).not.toContain('createBase');
    // Server lehnt ab: lokal bleibt alles
    t.stub.s.fail.add('createBase');
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'team', 'unlink')).toMatchObject({ ok: false });
    expect(t.local.state().bases.find((b) => b.id === id)).toMatchObject({
      note: NOTE,
      marker: { id: marker.item.id },
    });
    t.stub.s.fail.delete('createBase');
    await t.sync();
    const r = await t.shared.setVisibility(t.ctx, 'local', id, 'team', 'unlink');
    expect(r).toMatchObject({ ok: true });
    // hinaus gingen genau Name, Notiz und kein Marker
    expect(t.stub.s.sent.find((x) => (x as unknown[])[0] === 'createBase')).toEqual([
      'createBase',
      'r1',
      WIPE,
      { name: 'Hauptbasis', note: NOTE, markerId: null },
    ]);
    // lokal: Anker ohne Notiz, der private Code bleibt privat und lokal
    const row = t.db
      .select()
      .from(baseTable)
      .all()
      .find((b) => b.id === id)!;
    expect(row).toMatchObject({ note: '', markerId: null, visibility: 'team' });
    expect(row.remoteId).toBeGreaterThan(0);
    expect(t.inFiles(NOTE)).toEqual([]);
    expect(t.local.reveal(t.ctx, id, codeId)).toEqual({ ok: true, code: CODE_A });
    const st = await t.sync();
    const mine = st.bases.find((b) => b.name === 'Hauptbasis')!;
    expect(mine).toMatchObject({
      id,
      note: NOTE,
      shared: { owner: null, anchor: id },
      codes: [{ id: codeId, label: 'Tor' }],
    });
    expect(mine.codes[0]!.shared).toBeUndefined();
    expect(t.local.state().bases.some((b) => b.id === id)).toBe(false);
  });

  it('[AK Code teilen] Rückfrage beim ersten Mal; dann am Server anlegen und lokal sicher löschen; scheitert es, bleibt er lokal', async () => {
    const t = setup();
    await t.sync();
    const id = t.addBase('Hauptbasis');
    const codeId = t.addCode(id, 'Tor', CODE_A);
    // an einer privaten Basis geht es nicht
    expect(await t.shared.setCodeVisibility(t.ctx, id, codeId, 'team', true)).toMatchObject({ ok: false });
    await t.shared.setVisibility(t.ctx, 'local', id, 'team');
    await t.sync();
    const ask = await t.shared.setCodeVisibility(t.ctx, id, codeId, 'team', false);
    expect(ask).toEqual({ ok: false, ask: 'confirm', text: SHARE_CODE_WARNING.join(' ') });
    expect(t.stub.s.calls).not.toContain('createCode');
    t.stub.s.fail.add('createCode');
    expect(await t.shared.setCodeVisibility(t.ctx, id, codeId, 'team', true)).toMatchObject({ ok: false });
    expect(t.local.reveal(t.ctx, id, codeId)).toEqual({ ok: true, code: CODE_A });
    t.stub.s.fail.delete('createCode');
    await t.sync();
    expect(await t.shared.setCodeVisibility(t.ctx, id, codeId, 'team', true)).toMatchObject({ ok: true });
    expect(t.shared.state().team!.acknowledged).toBe(true);
    expect(t.db.select({ id: baseCodes.id }).from(baseCodes).all()).toEqual([]);
    expect(t.inFiles(CODE_A)).toEqual([]);
    const st = await t.sync();
    const mine = st.bases.find((b) => b.name === 'Hauptbasis')!;
    expect(mine.codes).toMatchObject([{ label: 'Tor', shared: {} }]);
    expect(await t.shared.reveal(t.ctx, mine.shared!.id, mine.codes[0]!.id)).toEqual({ ok: true, code: CODE_A });
    // ein neuer geteilter Code: nach bestätigter Rückfrage ohne erneute Frage
    expect(await t.shared.saveCode(t.ctx, mine.shared!.id, null, { label: 'Turm', code: CODE_B }, false)).toEqual({
      ok: true,
    });
    expect(t.inFiles(CODE_B)).toEqual([]);
    expect(stateRows(t.db)).not.toMatch(/83649175|50213694/);
  });

  it('[AK geteilt → privat] Code und Basis zurückholen; scheitert das Löschen am Server, wird die lokale Kopie sicher zurückgenommen', async () => {
    const t = setup();
    await t.sync();
    const id = t.addBase('Hauptbasis');
    t.addCode(id, 'Tor', CODE_A);
    await t.shared.setVisibility(t.ctx, 'local', id, 'team');
    await t.sync();
    await t.shared.setCodeVisibility(t.ctx, id, t.local.anchors('r1', WIPE)[0]!.codes[0]!.id, 'team', true);
    let mine = (await t.sync()).bases.find((b) => b.name === 'Hauptbasis')!;
    const remote = mine.shared!.id;
    const sharedCode = mine.codes.find((c) => c.shared)!.id;
    // Code zurück: Löschen am Server scheitert → lokal nichts, der Code bleibt geteilt
    t.stub.s.fail.add('deleteCode');
    expect(await t.shared.setCodeVisibility(t.ctx, remote, sharedCode, 'own', false)).toMatchObject({
      ok: false,
      text: expect.stringContaining('bleibt geteilt'),
    });
    expect(t.db.select({ id: baseCodes.id }).from(baseCodes).all()).toEqual([]);
    expect(t.inFiles(CODE_A)).toEqual([]);
    t.stub.s.fail.delete('deleteCode');
    await t.sync();
    // Basis zurück: Löschen am Server scheitert → Anker wie vorher, keine Codes lokal
    t.stub.s.fail.add('deleteBase');
    expect(await t.shared.setVisibility(t.ctx, 'remote', remote, 'own')).toMatchObject({
      ok: false,
      text: expect.stringContaining('bleibt'),
    });
    const anchor = t.db.select().from(baseTable).all()[0]!;
    expect(anchor).toMatchObject({ remoteId: remote, note: '' });
    expect(t.db.select({ id: baseCodes.id }).from(baseCodes).all()).toEqual([]);
    expect(t.inFiles(CODE_A)).toEqual([]);
    expect(t.inFiles(NOTE)).toEqual([]);
    t.stub.s.fail.delete('deleteBase');
    // Code allein zurück: geht
    await t.sync();
    expect(await t.shared.setCodeVisibility(t.ctx, remote, sharedCode, 'own', false)).toMatchObject({ ok: true });
    expect(t.db.select({ id: baseCodes.id }).from(baseCodes).all()).toHaveLength(1);
    await t.shared.setCodeVisibility(t.ctx, id, t.local.anchors('r1', WIPE)[0]!.codes[0]!.id, 'team', true);
    mine = (await t.sync()).bases.find((b) => b.name === 'Hauptbasis')!;
    // ganze Basis zurück: Name, Notiz, Codes lokal, am Server gelöscht
    expect(await t.shared.setVisibility(t.ctx, 'remote', remote, 'own')).toMatchObject({ ok: true });
    const back = t.local.state().bases.find((b) => b.name === 'Hauptbasis')!;
    expect(back).toMatchObject({ id, note: NOTE, codes: [{ label: 'Tor' }] });
    expect(t.local.reveal(t.ctx, id, back.codes[0]!.id)).toEqual({ ok: true, code: CODE_A });
    expect((await t.sync()).bases.filter((b) => b.name === 'Hauptbasis')).toHaveLength(1);
    expect(t.stub.s.calls.filter((c) => c === 'deleteBase').length).toBe(2);
  });

  it('[AK Löschen am Server] „Meine geteilten Basen“ löscht dort; Anker werden private Basen ohne Notiz', async () => {
    const t = setup();
    await t.sync();
    const id = t.addBase('Hauptbasis');
    const code = t.addCode(id, 'Tor', CODE_A);
    await t.shared.setVisibility(t.ctx, 'local', id, 'team');
    const r = await t.shared.deleteMine();
    expect(r).toMatchObject({ ok: true, text: expect.stringContaining('1 geteilte Basis') });
    const back = t.local.state().bases.find((b) => b.id === id)!;
    expect(back).toMatchObject({ name: 'Hauptbasis', note: '', visibility: 'own' });
    expect(t.local.reveal(t.ctx, id, code)).toEqual({ ok: true, code: CODE_A });
  });

  it('[AK Rückfrage] der Text sagt alles aus Spec C', () => {
    const text = SHARE_CODE_WARNING.join(' ');
    for (const part of [
      'Companion-Server',
      'alle aktuellen Teammitglieder',
      'Wer den Companion-Server betreibt, kann ihn lesen',
      '24 Stunden',
      'je angezeigt',
      'Ändere die Codes im Spiel',
    ]) {
      expect(text).toContain(part);
    }
  });
});

describe('RCP-0055 App: Brücke', () => {
  it('[AK Brücke] neue Kanäle nur im Hauptfenster, mit geprüften Kennungen; fremde Absender bekommen nichts', async () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const viewer = { v: 'main' as string, trusted: true };
    const note =
      (name: string) =>
      async (...args: unknown[]) => (calls.push([name, ...args]), { ok: true });
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      bases: { state: () => ({}) } as never,
      sharedBases: {
        state: () => ({ bases: [] }) as never,
        setVisibility: note('setVisibility'),
        setCodeVisibility: note('setCodeVisibility'),
        save: note('save'),
        remove: note('remove'),
        saveCode: note('saveCode'),
        removeCode: note('removeCode'),
        reveal: async (...args: unknown[]) => (calls.push(['reveal', ...args]), { ok: true, code: CODE_A }),
        copy: note('copy'),
        setShowTeam: (...args: unknown[]) => (calls.push(['setShowTeam', ...args]), { ok: true }),
        deleteMine: note('deleteMine'),
      },
      activity: {},
      map: {},
      minimap: {},
      stats: {},
      cameras: {},
      autoServer: {},
      update: {},
      automation: {},
      openRelease: () => false,
      viewer: () => viewer.v,
      trusted: () => viewer.trusted,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    const CTX = { relayId: 'r1', wipe: WIPE };
    expect(call(CHANNELS.bases)).toEqual({ bases: [] });
    expect(await call(CHANNELS.revealSharedCode, CTX, 3, 4)).toEqual({ ok: true, code: CODE_A });
    await call(CHANNELS.setBaseVisibility, CTX, 'local', 3, 'team', 'unlink');
    await call(CHANNELS.setBaseCodeVisibility, CTX, 3, 4, 'team', true);
    await call(CHANNELS.saveSharedCode, { ...CTX, extra: 1 }, 3, null, { label: 'x', code: '1234' }, false);
    call(CHANNELS.setBasesShowTeam, false);
    await call(CHANNELS.deleteMySharedBases);
    expect(calls.map((c) => c[0])).toEqual([
      'reveal',
      'setVisibility',
      'setCodeVisibility',
      'saveCode',
      'setShowTeam',
      'deleteMine',
    ]);
    expect(calls[3]![1]).toEqual(CTX);
    calls.length = 0;
    const BAD = { ok: false, text: 'Ungültige Eingabe.' };
    for (const id of [0, -1, 1.5, '3', null]) {
      expect(call(CHANNELS.revealSharedCode, CTX, id, 1)).toEqual(BAD);
      expect(call(CHANNELS.copySharedCode, CTX, 1, id)).toEqual(BAD);
      expect(call(CHANNELS.deleteSharedBase, CTX, id)).toEqual(BAD);
    }
    expect(call(CHANNELS.setBaseVisibility, CTX, 'irgendwo', 1, 'team')).toEqual(BAD);
    expect(call(CHANNELS.setBaseVisibility, CTX, 'local', 1, 'alle')).toEqual(BAD);
    expect(call(CHANNELS.setBaseCodeVisibility, CTX, 1, 1, 'team', 'ja')).toEqual(BAD);
    expect(call(CHANNELS.setBasesShowTeam, 'ja')).toEqual(BAD);
    expect(calls).toEqual([]);
    viewer.v = 'minimap';
    for (const ch of [
      CHANNELS.revealSharedCode,
      CHANNELS.copySharedCode,
      CHANNELS.setBaseCodeVisibility,
      CHANNELS.deleteMySharedBases,
    ]) {
      expect(await call(ch, CTX, 1, 1, 'team', true)).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    }
    viewer.trusted = false;
    expect(() => call(CHANNELS.revealSharedCode, CTX, 1, 1)).toThrow('Aufruf nicht erlaubt');
    expect(calls).toEqual([]);
  });
});

describe('RCP-0055 Quelltext: Codes erreichen weder Log noch Cache noch Benachrichtigungen', () => {
  const desk = (f: string) => readFileSync(path.join(import.meta.dirname, '../apps/desktop/src', f), 'utf8');
  const bot = (f: string) => readFileSync(path.join(import.meta.dirname, '../apps/bot/src', f), 'utf8');

  it('App `sharedbases.ts`: Wert nur über `fetchCode` (nur von Anzeigen, Kopieren, Zurückholen), Log nur feste Texte', () => {
    const src = desk('main/sharedbases.ts');
    expect([...src.matchAll(/\.readCode!?\(/g)]).toHaveLength(1);
    const start = src.indexOf('async function fetchCode(');
    expect(src.indexOf('.readCode')).toBeGreaterThan(start);
    expect(src.indexOf('.readCode')).toBeLessThan(src.indexOf('\n  }\n', start));
    const methods = [...src.matchAll(/\n {4}(?:async )?(\w+)\([^\n]*\) \{\n/g)];
    const callers = [...src.matchAll(/(?<!function )fetchCode\(/g)].map(
      (m) => methods.filter((d) => d.index < m.index).at(-1)?.[1],
    );
    expect(new Set(callers)).toEqual(new Set(['setVisibility', 'setCodeVisibility', 'reveal', 'copy']));
    for (const call of [...src.matchAll(/\blog\(([^;]*)\);/g)].map((m) => m[1]!)) {
      const vars = [...call.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]);
      expect(vars.every((v) => v === 'kind(e)')).toBe(true);
      expect(call).toMatch(/^'(companion|app)', (`[^`]*`|'[^']*')$/);
    }
    // `store` nur für Schalter und Rückfrage; nie ein Wert
    expect([...src.matchAll(/store\.write\(([^,]*),/g)].map((m) => m[1])).toEqual(['ACK_KEY', 'ACK_KEY', 'SHOW_KEY']);
    const imports = [...src.matchAll(/from '([^']+)'/g)].map((m) => m[1]!);
    for (const banned of ['notify', 'activity', 'journal', 'electron', 'minimap']) {
      expect(imports.some((i) => i.includes(banned))).toBe(false);
    }
    expect(src).not.toMatch(/notif|speak|journal/i);
    // die Tabelle der privaten Codes kennt nur `bases.ts`
    expect(src).not.toMatch(/\bbaseCodes\b|base_codes/);
  });

  it('Server: verschlüsselt nur `writeCode`, entschlüsselt nur `reveal`; Module ohne Log; API loggt nur Nummern', () => {
    const src = bot('sharedbases.ts');
    expect([...src.matchAll(/sealCode\(/g)]).toHaveLength(1);
    expect(src.indexOf('sealCode(', src.indexOf('function writeCode('))).toBeGreaterThan(0);
    // entschlüsselt wird in `reveal` und (Wert sofort verworfen) in der Probe des Schlüssels beim Start
    const opens = [...src.matchAll(/openCode\(/g)].map((m) => m.index);
    expect(opens).toHaveLength(2);
    expect(src.lastIndexOf('    reveal(', opens[0])).toBeGreaterThan(0);
    expect(src.lastIndexOf('function probeKey(', opens[1])).toBeGreaterThan(0);
    expect(src).toContain('return openCode(key, row.id, row.baseId, row.secret) !== undefined;');
    for (const f of ['sharedbases.ts', 'codekey.ts']) {
      expect(bot(f)).not.toMatch(/\blog\(|console\.|core\/log/);
    }
    const api = bot('api.ts');
    const route = api.slice(api.indexOf('async function baseRoute('), api.indexOf('async function publicRoute('));
    for (const call of [...route.matchAll(/\blog\(([^;]*)\);/g)].map((m) => m[1]!)) {
      const vars = [...call.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]);
      expect(
        vars.every((v) => /^(device|codeId|baseId|r\.base\.id|r\.info\.id|what|r\.bases|r\.codes)$/.test(v!)),
      ).toBe(true);
    }
    // der Wert eines Codes geht nur in die Antwort des Abrufs
    expect([...route.matchAll(/r\.value/g)]).toHaveLength(1);
    expect(route).toContain("send(res, 200, { code: r.value }, { 'Cache-Control': 'no-store' })");
  });

  it('App `companion-api.ts`: Antworten mit Code-Wert in Listen gelten als unlesbar', () => {
    expect(() =>
      parseBaseCode({
        id: '1',
        label: 'x',
        createdAt: 1,
        updatedAt: 1,
        updatedBy: null,
        lastViewed: null,
        code: '1234',
      }),
    ).toThrow(CompanionError);
    expect(() =>
      parseBase({
        id: '1',
        name: 'x',
        note: '',
        markerId: null,
        owner: 'self',
        writable: true,
        createdAt: 1,
        updatedAt: 1,
        updatedBy: null,
        codes: Array.from({ length: 13 }, (_, i) => ({
          id: String(i + 1),
          label: 'x',
          createdAt: 1,
          updatedAt: 1,
          updatedBy: null,
          lastViewed: null,
        })),
      }),
    ).toThrow(CompanionError);
  });
});

describe('RCP-0055 App gegen den echten Companion-Server', () => {
  it('[AK Ende zu Ende] Alice teilt Basis und Code, Bob (Team) sieht und zeigt ihn an, Carl sieht nichts; nirgends lokal', async () => {
    const h = await harness({
      limits: {
        perToken: { burst: 10_000, perSec: 1000 },
        writesPerToken: { burst: 10_000, perSec: 1000 },
        teamReportsPerUser: { burst: 10_000, perSec: 1000 },
        baseWritesPerUser: { burst: 10_000, perSec: 1000 },
      },
    });
    closers.push(() => h.close());
    const names: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CARL]: 'Carl' };
    const app = async (steamId: string, team: string[]) => {
      const token = await signIn(h, steamId);
      const api = companionApi(h.base, token);
      await api.reportTeam({
        server: { relay: RELAY, name: 'Mein Rust-Server' },
        members: [steamId, ...team].map((id) => ({ steamId: id, name: names[id]! })),
        leader: null,
      });
      const dir = mkdtempSync(path.join(tmpdir(), 'rc-0055-'));
      const db = openDb(path.join(dir, 'app.sqlite'));
      const time = { t: Date.now() };
      const clip = { text: '' };
      const local = createBases({
        db,
        store: createStore(db),
        now: () => time.t,
        log: () => {},
        active: () => ({ relayId: RELAY, name: 'Mein Rust-Server' }),
        wipe: () => ({ key: WIPE, mapSize: 4000, complete: true, askedAt: time.t }),
        connected: () => true,
        clipboard: {
          read: async () => clip.text,
          write: async (x) => void (clip.text = x),
          clear: () => void (clip.text = ''),
        },
        onChange: () => {},
      });
      const shared = createSharedBases({
        store: createStore(db),
        now: () => time.t,
        log: () => {},
        local,
        access: () => ({ api, key: token.slice(0, 12) }),
        noReport: () => {},
        blocker: () => undefined,
        onChange: () => {},
      });
      const ctx = { relayId: RELAY, wipe: WIPE };
      const sync = async () => {
        time.t += BASES_POLL_MS;
        shared.state();
        for (let i = 0; i < 200; i++) {
          await sleep(5);
          const st = shared.state();
          if (st.team!.at !== null && st.team!.at >= time.t) return st;
        }
        throw new Error('kein Abruf');
      };
      const files = (needle: string) =>
        readdirSync(dir).filter(
          (f) => f.startsWith('app.sqlite') && readFileSync(path.join(dir, f)).includes(Buffer.from(needle)),
        );
      return { local, shared, ctx, sync, files, clip, db };
    };
    const alice = await app(ALICE, [BOB]);
    const bob = await app(BOB, [ALICE]);
    const carl = await app(CARL, []);
    await alice.sync();
    const made = alice.local.save(alice.ctx, null, {
      name: 'Hauptbasis',
      note: NOTE,
      markerId: null,
      devices: [],
      cameras: [],
    });
    if (!made.ok) throw new Error(made.text);
    const code = alice.local.insertCode(alice.ctx, made.id, { label: 'Haupttor', code: CODE_A });
    if (!code.ok) throw new Error(code.text);
    expect(await alice.shared.setVisibility(alice.ctx, 'local', made.id, 'team')).toMatchObject({ ok: true });
    await alice.sync();
    expect(await alice.shared.setCodeVisibility(alice.ctx, made.id, code.id, 'team', true)).toMatchObject({ ok: true });
    expect(alice.files(CODE_A)).toEqual([]);

    const seen = (await bob.sync()).bases.find((b) => b.name === 'Hauptbasis')!;
    expect(seen).toMatchObject({
      note: NOTE,
      shared: { owner: 'Alice', writable: true },
      codes: [{ label: 'Haupttor' }],
    });
    expect(await bob.shared.reveal(bob.ctx, seen.shared!.id, seen.codes[0]!.id)).toEqual({ ok: true, code: CODE_A });
    expect(await bob.shared.copy(bob.ctx, seen.shared!.id, seen.codes[0]!.id)).toMatchObject({ ok: true });
    expect(bob.clip.text).toBe(CODE_A);
    expect(bob.files(CODE_A)).toEqual([]);
    expect(JSON.stringify(bob.db.select().from(rustState).all())).not.toContain(CODE_A);
    // Alice sieht, wer zuletzt angezeigt hat
    const back = (await alice.sync()).bases.find((b) => b.name === 'Hauptbasis')!;
    expect(back.codes[0]!.shared!.lastViewed).toMatchObject({ by: 'Bob' });
    // Carl sieht nichts und kann nichts abrufen
    expect((await carl.sync()).bases).toEqual([]);
    expect(await carl.shared.reveal(carl.ctx, seen.shared!.id, seen.codes[0]!.id)).toMatchObject({ ok: false });
    // am Server nur Geheimtext
    expect(
      h.db
        .select()
        .from(apiBaseCodes)
        .all()
        .every((r) => !r.secret.includes(Buffer.from(CODE_A))),
    ).toBe(true);
    for (const f of ['rc.sqlite', 'rc.sqlite-wal']) {
      const p = path.join(h.dir, f);
      if (existsSync(p)) expect(readFileSync(p).includes(Buffer.from(CODE_A))).toBe(false);
    }
    expect(h.logs.join('\n')).not.toContain(CODE_A);
    expect(h.logs.join('\n')).not.toContain(NOTE);
  });
});

describe('RCP-0055 Nacharbeit: Kennung melden oder nur lesen', () => {
  it('[N1] nur die bestätigte Kennung der bestehenden Verbindung gilt als Meldung; im Stand `last` nur lesen, nichts ändern', async () => {
    const t = setup();
    await t.sync();
    const lists = () => t.stub.s.sent.filter((x) => (x as unknown[])[0] === 'baseList') as unknown[][];
    expect(lists().at(-1)).toEqual(['baseList', 'r1', WIPE, false]);
    const id = t.addBase('Hauptbasis');
    // Verbindung weg: letzter bekannter Wipe, nur lesend
    t.w.live = false;
    expect(t.local.state().known).toBe('last');
    const st = await t.sync();
    expect(lists().at(-1)).toEqual(['baseList', 'r1', WIPE, true]);
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'team')).toMatchObject({
      ok: false,
      text: expect.stringContaining('bestehender Verbindung'),
    });
    const dresh = st.bases.find((b) => b.name === 'Dreshs Turm')!;
    expect(await t.shared.reveal(t.ctx, dresh.shared!.id, dresh.codes[0]!.id)).toEqual({ ok: true, code: DRESH_GATE });
    const reads = t.stub.s.sent.filter((x) => (x as unknown[])[0] === 'readCode') as unknown[][];
    expect(reads.at(-1)!.at(-1)).toBe(true);
  });

  it('[N1] Karte: unbestätigte Kennung geht nur lesend hinaus (`peek`); Abmelden leert die lokale Kopie sofort', async () => {
    const db = openDb(':memory:');
    const peeks: (boolean | undefined)[] = [];
    const api = {
      mapItems: async (_r: string, _w: string, _rev?: string, peek?: boolean) => {
        peeks.push(peek);
        return { rev: 'r', unchanged: false as const, items: [], own: { count: 0, max: 200 } };
      },
    } as unknown as CompanionAccountApi;
    const confirmed = { v: false };
    const map = createSharedMap({
      store: createStore(db),
      now: () => Date.now(),
      log: () => {},
      access: () => ({ api, key: 'k' }),
      noReport: () => {},
      blocker: () => undefined,
      confirmed: () => confirmed.v,
      onChange: () => {},
    });
    map.read('r1', WIPE, 4000);
    await sleep(5);
    confirmed.v = true;
    expect(await map.check('r1', WIPE, 5)).toBe('absent');
    expect(peeks).toEqual([true, false]);
    const cache = () =>
      db
        .select()
        .from(rustState)
        .all()
        .find((r) => r.key === 'desktopSharedMap')?.value ?? null;
    expect(cache()).not.toBeNull();
    map.forget();
    expect(JSON.parse(String(cache()))).toBeNull();
  });

  it('[N1] Anker eigener geteilter Basen zählen als Codes früherer Wipes: ein neuer Wipe gilt erst nach Bestätigung', async () => {
    const t = setup();
    await t.sync();
    const id = t.addBase('Hauptbasis');
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'team')).toMatchObject({ ok: true });
    t.w.key = '222:4000:2000';
    expect(t.local.state()).toMatchObject({ wipe: WIPE, known: 'pending' });
  });
});

describe('RCP-0055 Nacharbeit: mehrdeutige Netzfehler', () => {
  const shareOne = async (t: ReturnType<typeof setup>) => {
    await t.sync();
    const id = t.addBase('Hauptbasis');
    t.addCode(id, 'Tor', CODE_A);
    await t.shared.setVisibility(t.ctx, 'local', id, 'team');
    await t.sync();
    const code = t.local.anchors('r1', WIPE)[0]!.codes[0]!.id;
    expect(await t.shared.setCodeVisibility(t.ctx, id, code, 'team', true)).toMatchObject({ ok: true });
    const mine = (await t.sync()).bases.find((b) => b.name === 'Hauptbasis')!;
    return { id, remote: mine.shared!.id, code: mine.codes.find((c) => c.shared)!.id };
  };

  it('[N2] Basis zurückholen: am Server gelöscht trotz Fehler → lokal bleibt; nicht feststellbar → lokal bleibt auch', async () => {
    const t = setup();
    const { id, remote } = await shareOne(t);
    t.stub.s.after.add('deleteBase');
    expect(await t.shared.setVisibility(t.ctx, 'remote', remote, 'own')).toMatchObject({ ok: true });
    expect(t.local.state().bases.find((b) => b.id === id)).toMatchObject({ note: NOTE, codes: [{ label: 'Tor' }] });

    const u = setup();
    const x = await shareOne(u);
    u.stub.s.after.add('deleteBase');
    u.stub.s.downAfter = true;
    const r = await u.shared.setVisibility(u.ctx, 'remote', x.remote, 'own');
    expect(r).toMatchObject({ ok: false, text: expect.stringContaining('nicht erreichbar') });
    expect(u.local.state().bases.find((b) => b.id === x.id)).toMatchObject({ note: NOTE, codes: [{ label: 'Tor' }] });
  });

  it('[N2] Code zurückholen: am Server weg trotz Fehler → lokal bleibt; noch da → lokale Kopie sicher zurückgenommen', async () => {
    const t = setup();
    const { remote, code } = await shareOne(t);
    t.stub.s.after.add('deleteCode');
    expect(await t.shared.setCodeVisibility(t.ctx, remote, code, 'own', false)).toMatchObject({ ok: true });
    expect(t.db.select({ id: baseCodes.id }).from(baseCodes).all()).toHaveLength(1);

    const u = setup();
    const x = await shareOne(u);
    u.stub.s.fail.add('deleteCode');
    expect(await u.shared.setCodeVisibility(u.ctx, x.remote, x.code, 'own', false)).toMatchObject({ ok: false });
    expect(u.db.select({ id: baseCodes.id }).from(baseCodes).all()).toEqual([]);
    expect(u.inFiles(CODE_A)).toEqual([]);
  });

  it('[N2] Teilen: angekommen trotz Fehler → die Oberfläche zeigt es richtig (Basis verankert, Code lokal gelöscht)', async () => {
    const t = setup();
    await t.sync();
    const id = t.addBase('Hauptbasis');
    const code = t.addCode(id, 'Tor', CODE_A);
    t.stub.s.after.add('createBase');
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'team')).toMatchObject({ ok: true });
    expect(t.local.anchors('r1', WIPE)).toHaveLength(1);
    await t.sync();
    t.stub.s.after.add('createCode');
    expect(await t.shared.setCodeVisibility(t.ctx, id, code, 'team', true)).toMatchObject({ ok: true });
    expect(t.db.select({ id: baseCodes.id }).from(baseCodes).all()).toEqual([]);
    const mine = (await t.sync()).bases.filter((b) => b.name === 'Hauptbasis');
    expect(mine).toHaveLength(1);
    expect(mine[0]!.codes).toMatchObject([{ label: 'Tor', shared: {} }]);
  });

  it('[N2] Karte „Team → nur ich“: am Server weg trotz Fehler → `absent`; nicht erreichbar → `unknown`', async () => {
    const db = openDb(':memory:');
    let items: { id: number }[] = [{ id: 9 }];
    let down = false;
    const api = {
      mapItems: async () => {
        if (down) throw new CompanionError('unreachable');
        return { rev: String(items.length), unchanged: false as const, items, own: { count: 1, max: 200 } };
      },
      deleteMapItem: async () => {
        items = [];
        throw new CompanionError('timeout');
      },
    } as unknown as CompanionAccountApi;
    const map = createSharedMap({
      store: createStore(db),
      now: () => Date.now(),
      log: () => {},
      access: () => ({ api, key: 'k' }),
      noReport: () => {},
      blocker: () => undefined,
      onChange: () => {},
    });
    map.read('r1', WIPE, 4000);
    await sleep(5);
    const r = await map.remove('r1', WIPE, 9, 1);
    expect(r).toMatchObject({ ok: false });
    expect(await map.check('r1', WIPE, 9)).toBe('absent');
    down = true;
    expect(await map.check('r1', WIPE, 9)).toBe('unknown');
    // `map.ts` nimmt die lokale Kopie nur bei `present` zurück
    const src = readFileSync(path.join(import.meta.dirname, '../apps/desktop/src/main/map.ts'), 'utf8');
    expect(src).toContain(
      "const there = gone.ambiguous ? await shared.check(scope.relayId, scope.wipe, -id) : 'present';",
    );
  });
});

describe('RCP-0055 Nacharbeit: Anker je Zugang', () => {
  it('[N3] anderer Server oder Zugang mit gleicher ID: der Anker wird nicht zugeordnet und lässt sich privat behalten', async () => {
    const t = setup();
    t.access.owner = 'zugang-1';
    await t.sync();
    const id = t.addBase('Hauptbasis');
    t.addCode(id, 'Tor', CODE_A);
    await t.shared.setVisibility(t.ctx, 'local', id, 'team');
    const remote = t.local.anchors('r1', WIPE)[0]!.remoteId;
    // neu aufgesetzter Server unter anderer Adresse: dort bekommt eine andere Basis dieselbe ID
    const other = stubServer(() => t.time.t);
    t.access.api = other.api;
    t.access.owner = 'zugang-2';
    await t.sync();
    await other.api.createBase!('r1', WIPE, { name: 'Andere', note: '', markerId: null });
    const st = await t.sync();
    const fresh = st.bases.find((b) => b.name === 'Andere')!;
    expect(fresh.shared!.id).toBe(remote);
    expect(fresh.shared!.anchor).toBeNull();
    expect(fresh.codes).toEqual([]);
    const kept = st.bases.find((b) => b.id === id)!;
    expect(kept.shared).toMatchObject({ missing: true, readOnly: expect.stringContaining('anderen Companion-Zugang') });
    expect(await t.shared.setVisibility(t.ctx, 'local', id, 'own')).toMatchObject({ ok: true });
    expect(t.local.state().bases.find((b) => b.id === id)).toMatchObject({
      name: 'Hauptbasis',
      codes: [{ label: 'Tor' }],
    });
    expect(other.s.calls).not.toContain('deleteBase');
  });

  it('[N3] Altzeilen ohne Zugang: eigene Basis am Server → zugeordnet; sonst private Basis, nichts gelöscht', async () => {
    const t = setup();
    t.access.owner = 'zugang-1';
    await t.sync();
    const a = t.addBase('Hauptbasis');
    const b = t.addBase('Zweite');
    t.addCode(b, 'Tor', CODE_A);
    await t.shared.setVisibility(t.ctx, 'local', a, 'team');
    t.db.update(baseTable).set({ remoteKey: null }).run();
    t.db.update(baseTable).set({ remoteId: 999, visibility: 'team' }).where(eq(baseTable.id, b)).run();
    // zwei Abrufe: der zweite beginnt sicher nach dem Anker (nur dann gilt „am Server nicht vorhanden“)
    await t.sync();
    await t.sync();
    const rows = t.db.select().from(baseTable).all();
    expect(rows.find((r) => r.id === a)).toMatchObject({ remoteKey: 'zugang-1' });
    expect(rows.find((r) => r.id === b)).toMatchObject({ remoteId: null, remoteKey: null, visibility: 'own' });
    const code = t.local.state().bases.find((x) => x.id === b)!.codes[0]!.id;
    expect(t.local.reveal(t.ctx, b, code)).toEqual({ ok: true, code: CODE_A });
  });
});
