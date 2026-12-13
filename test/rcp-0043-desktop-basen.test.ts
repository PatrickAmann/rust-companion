// RCP-0043: Basen mit Notizen und Türcodes der Desktop-App. Eigene Uhr, unechte Zwischenablage; kein Electron.
// Die Codes in dieser Datei sind erfundene Probe-Werte.
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CLIPBOARD_BLIND_MS,
  createBases,
  WIPE_CONFIRM_MS,
  type ClipboardPort,
} from '../apps/desktop/src/main/bases.js';
import { createDesktopCore } from '../apps/desktop/src/main/core.js';
import { registerBridge, type BridgeDeps } from '../apps/desktop/src/main/bridge.js';
import { createMapItems } from '../apps/desktop/src/main/mapitems.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import {
  BASE_NAME_MAX,
  BASE_NOTE_MAX,
  BASES_MAX,
  CLIPBOARD_MS,
  CODES_MAX,
  type BaseContext,
} from '../apps/desktop/src/shared/bases.js';
import { openDb } from '../packages/core/src/db/index.js';
import { baseCodes, bases as baseTable, devices } from '../packages/core/src/db/schema.js';
import type { RustPlusAuth, RustPlusPush, RustPlusRelay } from '../packages/core/src/rustplus/ports.js';

const T0 = Date.UTC(2026, 11, 10, 12, 0, 0);
const WIPE1 = '111:4000:1000';
const WIPE2 = '222:4000:2000';
// lang und ohne Muster, damit die Suche in der Datei nicht zufällig trifft
const CODE_A = '83649175';
const CODE_B = '50213694';
const CODE_C = '71920468';
const NOTE = 'Notiz-zum-Wiederfinden-q7x';

function setup(opts: { db?: ReturnType<typeof openDb>; clipboard?: ClipboardPort | null } = {}) {
  const db = opts.db ?? openDb(':memory:');
  const s = {
    db,
    t: T0,
    active: { relayId: 'r1', name: 'Probe-Server' } as { relayId: string; name: string } | undefined,
    wipes: { r1: { key: WIPE1, mapSize: 4000 }, r2: { key: 'x:3000:1', mapSize: 3000 } } as Record<
      string,
      { key: string; mapSize: number; complete?: boolean; askedAt?: number } | undefined
    >,
    lines: [] as string[],
    clip: '',
    readFails: false,
    writeFails: false,
    clearFails: false,
    connected: false,
    changes: 0,
    cams: [{ id: 'TOR1', name: 'Tor' }],
  };
  const clipboard: ClipboardPort = {
    read: async () => {
      if (s.readFails) throw new Error(`kaputt ${s.clip}`);
      return s.clip;
    },
    write: async (text) => {
      if (s.writeFails) throw new Error(`kaputt ${text}`);
      s.clip = text;
    },
    clear: () => {
      if (s.clearFails) throw new Error(`kaputt ${s.clip}`);
      s.clip = '';
    },
  };
  const items = createMapItems({ db, now: () => s.t });
  const bases = createBases({
    db,
    store: createStore(db),
    now: () => s.t,
    log: (area, text) => void s.lines.push(`${area} ${text}`),
    active: () => s.active,
    // jede Abfrage gilt als frische, vollständige Serverinfo von jetzt (RCP-0045), wenn der Test nichts anderes stellt
    wipe: (relayId) => {
      const w = s.wipes[relayId];
      return w && { complete: true, askedAt: s.t, ...w };
    },
    connected: () => s.connected,
    cameras: (relayId) => (relayId === 'r1' ? s.cams : []),
    clipboard: opts.clipboard === null ? undefined : (opts.clipboard ?? clipboard),
    onChange: () => void s.changes++,
  });
  const ctx = (): BaseContext => {
    const st = bases.state();
    return { relayId: st.relayId!, wipe: st.wipe! };
  };
  const marker = (name: string, wipe = WIPE1, relayId = 'r1') => {
    const r = items.save({ relayId, wipe, mapSize: 4000 }, null, {
      kind: 'marker',
      name,
      note: '',
      color: 'red',
      icon: 'home',
      x: 1000,
      y: 2000,
      x2: null,
      y2: null,
      radius: null,
      visibility: 'own',
    });
    if (!r.ok) throw new Error(r.text);
    return r.item.id;
  };
  const input = (name: string, more: object = {}) => ({
    name,
    note: '',
    markerId: null,
    devices: [],
    cameras: [],
    ...more,
  });
  const add = (name: string, more: object = {}) => {
    const r = bases.save(ctx(), null, input(name, more));
    if (!r.ok) throw new Error(r.text);
    return r.id;
  };
  const code = (baseId: number, label: string, value: string) => {
    const r = bases.saveCode(ctx(), baseId, null, { label, code: value });
    if (!r.ok) throw new Error(r.text);
    return bases
      .state()
      .bases.find((b) => b.id === baseId)!
      .codes.at(-1)!.id;
  };
  return { s, db, bases, items, ctx, marker, input, add, code };
}

describe('RCP-0043 Basen', () => {
  it('[AK Basen] anlegen, ändern, löschen; Name und Notiz bereinigt und begrenzt', () => {
    const { s, bases, ctx, input, add } = setup();
    expect(bases.state()).toMatchObject({ server: 'Probe-Server', relayId: 'r1', wipe: WIPE1, bases: [], previous: 0 });
    const id = add('  Haupt\u0000basis  ', { note: 'Zeile 1\r\nZeile 2\n\n\n\nZeile 3' });
    expect(bases.state().bases).toMatchObject([
      { id, name: 'Haupt basis', note: 'Zeile 1\nZeile 2\n\nZeile 3', codes: [] },
    ]);
    expect(s.changes).toBe(1);
    s.t += 1000;
    expect(bases.save(ctx(), id, input('Hauptbasis', { note: 'neu' }))).toEqual({ ok: true, id });
    const b = bases.state().bases[0]!;
    expect([b.name, b.note, b.createdAt, b.updatedAt, b.visibility]).toEqual([
      'Hauptbasis',
      'neu',
      T0,
      T0 + 1000,
      'own',
    ]);
    // Grenzen
    expect(bases.save(ctx(), null, input('   '))).toEqual({ ok: false, text: 'Bitte einen Namen angeben.' });
    expect(bases.save(ctx(), null, input('hauptBASIS'))).toMatchObject({
      ok: false,
      text: expect.stringContaining('gibt es schon'),
    });
    // zu lang: abgelehnt, nicht still gekürzt
    expect(bases.save(ctx(), null, input('x'.repeat(BASE_NAME_MAX + 1)))).toEqual({
      ok: false,
      text: 'Der Name ist zu lang (höchstens 40 Zeichen).',
    });
    expect(bases.save(ctx(), null, input('Lang', { note: 'n'.repeat(BASE_NOTE_MAX + 1) }))).toEqual({
      ok: false,
      text: 'Die Notiz ist zu lang (höchstens 2000 Zeichen).',
    });
    const long = add('x'.repeat(BASE_NAME_MAX), { note: 'n'.repeat(BASE_NOTE_MAX) });
    const saved = bases.state().bases.find((x) => x.id === long)!;
    expect([saved.name.length, saved.note.length]).toEqual([BASE_NAME_MAX, BASE_NOTE_MAX]);
    expect(bases.saveCode(ctx(), long, null, { label: 'l'.repeat(41), code: CODE_A })).toEqual({
      ok: false,
      text: 'Die Bezeichnung ist zu lang (höchstens 40 Zeichen).',
    });
    for (const bad of [
      null,
      'x',
      [],
      { name: 1 },
      { name: 'a', note: 5 },
      { name: 'a'.repeat(1000) },
      { name: 'a', markerId: 'x' },
    ]) {
      expect(bases.save(ctx(), null, bad)).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    }
    expect(bases.save(ctx(), 999, input('Neu'))).toMatchObject({ ok: false, text: 'Die Basis gibt es nicht mehr.' });
    expect(bases.remove(ctx(), 999)).toMatchObject({ ok: false });
    expect(bases.remove(ctx(), id)).toEqual({ ok: true });
    expect(bases.state().bases.map((x) => x.id)).toEqual([long]);
  });

  it('[AK Grenzen] höchstens 20 Basen je Wipe und 12 Codes je Basis', () => {
    const { bases, ctx, input, add, code } = setup();
    for (let i = 0; i < BASES_MAX; i++) add(`Basis ${i}`);
    expect(bases.save(ctx(), null, input('eine mehr'))).toMatchObject({
      ok: false,
      text: expect.stringContaining(String(BASES_MAX)),
    });
    const id = bases.state().bases[0]!.id;
    for (let i = 0; i < CODES_MAX; i++) code(id, `Tür ${i}`, CODE_A);
    expect(bases.saveCode(ctx(), id, null, { label: 'eine mehr', code: CODE_A })).toMatchObject({
      ok: false,
      text: expect.stringContaining(String(CODES_MAX)),
    });
  });

  it('[AK Serverbindung] Basen gehören zu Server und Wipe: andere sind nicht erreichbar, alte Anfragen werden abgelehnt', () => {
    const { s, bases, ctx, input, add, code } = setup();
    const old = ctx();
    const id = add('Hauptbasis');
    const codeId = code(id, 'Haupttor', CODE_A);
    // anderer Server
    s.active = { relayId: 'r2', name: 'Anderer' };
    expect(bases.state()).toMatchObject({ relayId: 'r2', bases: [], previous: 0 });
    const other = ctx();
    for (const c of [old, other]) {
      // alte Angabe: abgelehnt; neue Angabe: die Basis gehört nicht zu diesem Server
      expect(bases.reveal(c, id, codeId).ok).toBe(false);
      expect(bases.save(c, id, input('Gekapert')).ok).toBe(false);
      expect(bases.remove(c, id).ok).toBe(false);
      expect(bases.saveCode(c, id, null, { label: 'x', code: CODE_B }).ok).toBe(false);
      expect(bases.removeCode(c, id, codeId).ok).toBe(false);
    }
    expect(bases.reveal(old, id, codeId)).toMatchObject({ ok: false, text: expect.stringContaining('gewechselt') });
    // ein Code einer anderen Basis desselben Servers
    s.active = { relayId: 'r1', name: 'Probe-Server' };
    const second = add('Zweite');
    expect(bases.reveal(ctx(), second, codeId)).toEqual({ ok: false, text: 'Den Code gibt es nicht mehr.' });
    expect(bases.removeCode(ctx(), second, codeId).ok).toBe(false);
    expect(bases.saveCode(ctx(), second, codeId, { label: 'x', code: CODE_B }).ok).toBe(false);
    expect(bases.reveal(ctx(), id, codeId)).toEqual({ ok: true, code: CODE_A });
    // ohne aktiven Server
    s.active = undefined;
    expect(bases.state()).toMatchObject({ server: null, relayId: null, wipe: null, bases: [] });
    expect(bases.reveal(old, id, codeId).ok).toBe(false);
  });

  it('[AK Wipe] ohne Verbindung gilt der zuletzt bekannte Wipe; nie verbunden: keine Basen möglich', () => {
    const { s, bases, add } = setup();
    add('Hauptbasis');
    s.wipes.r1 = undefined;
    expect(bases.state()).toMatchObject({ wipe: WIPE1, bases: [{ name: 'Hauptbasis' }] });
    s.active = { relayId: 'r3', name: 'Neu gekoppelt' };
    expect(bases.state()).toMatchObject({ server: 'Neu gekoppelt', relayId: 'r3', wipe: null, bases: [] });
    expect(bases.save({ relayId: 'r3', wipe: 'x' }, null, { name: 'A' }).ok).toBe(false);
  });

  it('[AK Marker] nur ein eigener Marker dieser Karte, je Marker eine Basis; gelöschter Marker: nicht verknüpft', () => {
    const { bases, items, ctx, marker, input, add } = setup();
    const m = marker('Basis-Marker');
    const foreign = marker('Alter Wipe', WIPE2);
    const id = add('Hauptbasis', { markerId: m });
    expect(bases.state().bases[0]!.marker).toMatchObject({ id: m, name: 'Basis-Marker', x: 1000, y: 2000 });
    expect(bases.state().bases[0]!.marker!.grid).toMatch(/^[A-Z]+\d+$/);
    expect([...bases.markerNames('r1', WIPE1)]).toEqual([[m, 'Hauptbasis']]);
    expect(bases.markerNames('r1', WIPE2).size).toBe(0);
    expect(bases.save(ctx(), null, input('Zweite', { markerId: m }))).toMatchObject({
      ok: false,
      text: expect.stringContaining('anderen Basis'),
    });
    expect(bases.save(ctx(), null, input('Zweite', { markerId: foreign })).ok).toBe(false);
    expect(bases.save(ctx(), null, input('Zweite', { markerId: 99999 })).ok).toBe(false);
    expect(bases.state().choices.markers.map((x) => x.id)).toEqual([m]);
    items.remove({ relayId: 'r1', wipe: WIPE1, mapSize: 4000 }, m);
    expect(bases.state().bases[0]!.marker).toBeNull();
    // die Basis lässt sich weiter speichern
    expect(bases.save(ctx(), id, input('Hauptbasis', { markerId: m })).ok).toBe(true);
  });

  it('[AK Geräte, Kameras] nur Verweise auf Gekoppeltes bzw. Eingetragenes; Verschwundenes bleibt als Verweis stehen', () => {
    const { s, db, bases, ctx, input, add } = setup();
    db.insert(devices)
      .values([
        { relayId: 'r1', entityId: '4711', type: 'Smart Switch', name: 'Licht', alias: 'Licht Base' },
        { relayId: 'r1', entityId: '4712', type: 'Smart Alarm', name: 'Alarm Kern' },
        { relayId: 'r2', entityId: '9000', type: 'Smart Switch', name: 'Fremd' },
      ])
      .run();
    expect(bases.state().choices).toMatchObject({
      devices: [
        { entityId: '4711', name: 'Licht Base', type: 'Smart Switch' },
        { entityId: '4712', name: 'Alarm Kern', type: 'Smart Alarm' },
      ],
      cameras: [{ id: 'TOR1', name: 'Tor' }],
    });
    const id = add('Hauptbasis', { devices: ['4711', '4712', '4711'], cameras: ['TOR1'] });
    expect(bases.state().bases[0]).toMatchObject({
      devices: [{ entityId: '4711' }, { entityId: '4712' }],
      cameras: [{ id: 'TOR1', name: 'Tor' }],
    });
    expect(bases.save(ctx(), null, input('Zweite', { devices: ['9000'] }))).toMatchObject({
      ok: false,
      text: 'Ein gewähltes Gerät ist nicht gekoppelt.',
    });
    expect(bases.save(ctx(), null, input('Zweite', { cameras: ['FREMD'] })).ok).toBe(false);
    expect(bases.save(ctx(), null, input('Zweite', { devices: ['kein-gerät'] }))).toEqual({
      ok: false,
      text: 'Ungültige Eingabe.',
    });
    expect(
      bases.save(ctx(), null, input('Zweite', { devices: Array.from({ length: 31 }, (_, i) => String(i)) })).ok,
    ).toBe(false);
    // das Gerät wird entkoppelt, die Kamera ausgetragen
    db.delete(devices).run();
    s.cams = [];
    expect(bases.state().bases[0]).toMatchObject({
      devices: [
        { entityId: '4711', name: '4711', type: null },
        { entityId: '4712', type: null },
      ],
      cameras: [{ id: 'TOR1', name: null }],
    });
    expect(bases.save(ctx(), id, input('Hauptbasis', { devices: ['4711'], cameras: ['TOR1'] })).ok).toBe(true);
  });
});

describe('RCP-0043 Türcodes als Geheimnisse', () => {
  it('[AK Codes] nur Ziffern in der erlaubten Länge; Meldungen nennen die Eingabe nicht', () => {
    const { bases, ctx, add } = setup();
    const id = add('Hauptbasis');
    const bad = ['123', '123456789', '12a4', '12 34', '', '１２３４'];
    for (const value of bad) {
      const r = bases.saveCode(ctx(), id, null, { label: 'Haupttor', code: value });
      expect(r).toEqual({ ok: false, text: 'Ein Code besteht aus 4 bis 8 Ziffern.' });
    }
    for (const raw of [
      null,
      5,
      [],
      { label: 5, code: CODE_A },
      { label: 'x', code: 1234 },
      { label: 'x', code: '1'.repeat(40) },
    ]) {
      expect(bases.saveCode(ctx(), id, null, raw)).toEqual({ ok: false, text: 'Ungültige Eingabe.' });
    }
    expect(bases.saveCode(ctx(), id, null, { label: '  ', code: CODE_A })).toMatchObject({ ok: false });
    expect(bases.saveCode(ctx(), id, null, { label: 'ohne Wert', code: null })).toMatchObject({ ok: false });
    expect(bases.saveCode(ctx(), id, null, { label: 'Vier', code: ' 0042 ' })).toEqual({ ok: true });
    expect(bases.saveCode(ctx(), id, null, { label: 'Acht', code: CODE_A })).toEqual({ ok: true });
    expect(bases.state().bases[0]!.codes.map((c) => c.label)).toEqual(['Vier', 'Acht']);
  });

  it('[AK Zustand] der regelmäßige Stand trägt nur Anzahl und Bezeichnungen, nie einen Wert', () => {
    const { bases, ctx, add, code } = setup();
    const id = add('Hauptbasis', { note: NOTE });
    const a = code(id, 'Haupttor', CODE_A);
    code(id, 'TC-Raum', CODE_B);
    const state = bases.state();
    expect(state.bases[0]!.codes).toEqual([
      { id: a, label: 'Haupttor' },
      { id: a + 1, label: 'TC-Raum' },
    ]);
    const text = JSON.stringify([state, [...bases.markerNames('r1', WIPE1)]]);
    expect(text.includes(CODE_A) || text.includes(CODE_B)).toBe(false);
    // Antworten der schreibenden Aufrufe ebenso
    const answers = [
      bases.saveCode(ctx(), id, a, { label: 'Tor', code: CODE_C }),
      bases.saveCode(ctx(), id, a, { label: 'Haupttor', code: null }),
      bases.save(ctx(), id, { name: 'Hauptbasis', note: NOTE }),
      bases.removeCode(ctx(), id, a + 1),
    ];
    expect(JSON.stringify(answers)).not.toMatch(/\d{4,}/);
    // „Code zeigen“ liefert genau den einen Wert; ohne neuen Wert blieb er beim Umbenennen stehen
    expect(bases.reveal(ctx(), id, a)).toEqual({ ok: true, code: CODE_C });
    expect(bases.reveal(ctx(), id, a + 1)).toEqual({ ok: false, text: 'Den Code gibt es nicht mehr.' });
  });

  it('[AK Zwischenablage] kopieren über den Port; nach 30 s geleert, aber nur, wenn sie den Code noch enthält', async () => {
    const { s, bases, ctx, add, code } = setup();
    const id = add('Hauptbasis');
    const a = code(id, 'Haupttor', CODE_A);
    const r = await bases.copy(ctx(), id, a);
    expect(r).toEqual({ ok: true, text: 'Code kopiert. Die Zwischenablage wird in 30 Sekunden geleert.' });
    expect(s.clip).toBe(CODE_A);
    s.t += CLIPBOARD_MS - 1;
    await bases.tick();
    expect(s.clip).toBe(CODE_A);
    s.t += 1;
    await bases.tick();
    expect(s.clip).toBe('');
    // inzwischen hat der Nutzer etwas anderes kopiert: das bleibt
    await bases.copy(ctx(), id, a);
    s.clip = 'etwas anderes';
    s.t += CLIPBOARD_MS;
    await bases.tick();
    expect(s.clip).toBe('etwas anderes');
    // erneutes Kopieren verlängert die Frist
    await bases.copy(ctx(), id, a);
    s.t += 20_000;
    await bases.copy(ctx(), id, a);
    s.t += 20_000;
    await bases.tick();
    expect(s.clip).toBe(CODE_A);
    // beim Beenden sofort
    await bases.stop();
    expect(s.clip).toBe('');
    expect((await bases.copy(ctx(), id, 999)).ok).toBe(false);
    expect(s.clip).toBe('');
  });

  it('[AK Zwischenablage] ohne Port oder bei einem Fehler: klare Meldung, kein Wert im Log', async () => {
    const none = setup({ clipboard: null });
    const id = none.add('Hauptbasis');
    const a = none.code(id, 'Haupttor', CODE_A);
    expect(await none.bases.copy(none.ctx(), id, a)).toEqual({
      ok: false,
      text: 'Die Zwischenablage ist nicht verfügbar.',
    });
    const broken = setup();
    const id2 = broken.add('Hauptbasis');
    const b = broken.code(id2, 'Haupttor', CODE_B);
    broken.s.writeFails = true;
    expect(await broken.bases.copy(broken.ctx(), id2, b)).toEqual({ ok: false, text: 'Kopieren fehlgeschlagen.' });
    expect(broken.s.lines).toEqual(['app Basen: Kopieren fehlgeschlagen (Error)']);
  });

  it('[AK Log] kein Aufruf schreibt Namen, Notizen, Bezeichnungen oder Codes ins Log', async () => {
    const { s, bases, ctx, add, code } = setup();
    const id = add('Hauptbasis', { note: NOTE });
    const a = code(id, 'Haupttor', CODE_A);
    bases.saveCode(ctx(), id, a, { label: 'Tor', code: CODE_B });
    bases.saveCode(ctx(), id, null, { label: 'Tor', code: 'falsch' });
    bases.reveal(ctx(), id, a);
    await bases.copy(ctx(), id, a);
    bases.removeCode(ctx(), id, a);
    bases.remove(ctx(), id);
    s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    bases.adopt(ctx());
    bases.dropPrevious(ctx());
    expect(s.lines).toEqual([]);
  });

  it('[AK Wipe] nach dem Wipe: alte Basen verborgen; Übernehmen kopiert Name und Notiz, nie Codes, und löscht die alten Codes', () => {
    const { s, db, bases, ctx, marker, add, code } = setup();
    db.insert(devices).values({ relayId: 'r1', entityId: '4711', type: 'Smart Switch', name: 'Licht' }).run();
    const m = marker('Basis-Marker');
    const id = add('Hauptbasis', { note: NOTE, markerId: m, devices: ['4711'], cameras: ['TOR1'] });
    code(id, 'Haupttor', CODE_A);
    s.t += 1000;
    const second = add('Außenposten');
    code(second, 'Tür', CODE_B);
    const old = ctx();
    // Wipe: erst die zweite Serverinfo mit der neuen Kennung (mindestens 60 s später) gilt (RCP-0045)
    s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    s.t += 5000;
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'pending', previous: 0 });
    s.t += WIPE_CONFIRM_MS;
    expect(bases.state()).toMatchObject({ wipe: WIPE2, bases: [], previous: 2 });
    expect(bases.reveal(old, id, 1).ok).toBe(false);
    expect(db.select().from(baseTable).all()).toHaveLength(2);
    add('außenPOSTEN');
    expect(bases.state().previous).toBe(1);
    expect(bases.adopt(old).ok).toBe(false);
    expect(bases.adopt(ctx())).toEqual({ ok: true, text: '1 Basis übernommen (Name und Notiz, ohne Codes).' });
    const now = bases.state();
    expect(now.previous).toBe(0);
    expect(now.bases.map((b) => [b.name, b.note, b.marker, b.codes, b.devices, b.cameras])).toEqual([
      ['außenPOSTEN', '', null, [], [], []],
      ['Hauptbasis', NOTE, null, [], [], []],
    ]);
    // die alten Basen bleiben gespeichert, ihre Codes nicht
    expect(db.select().from(baseTable).all()).toHaveLength(4);
    expect(db.select({ id: baseCodes.id }).from(baseCodes).all()).toEqual([]);
    expect(bases.adopt(ctx())).toMatchObject({ ok: false, text: expect.stringContaining('nichts zu übernehmen') });
    // endgültig löschen
    expect(bases.dropPrevious(ctx()).ok).toBe(true);
    expect(
      db
        .select({ wipe: baseTable.wipe })
        .from(baseTable)
        .all()
        .map((r) => r.wipe),
    ).toEqual([WIPE2, WIPE2]);
  });

  it('[AK Wipe] übernommen wird nur aus dem letzten Wipe und nur, soweit Platz ist', () => {
    const { s, bases, ctx, add } = setup();
    add('Uralt');
    s.t += 1000;
    s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    add('Alt A');
    add('Alt B');
    s.t += 1000;
    s.wipes.r1 = { key: '333:4000:3000', mapSize: 4000 };
    expect(bases.state().previous).toBe(2);
    for (let i = 0; i < BASES_MAX - 1; i++) add(`Neu ${i}`);
    expect(bases.state().previous).toBe(1);
    expect(bases.adopt(ctx())).toMatchObject({ ok: true });
    expect(bases.state().bases.map((b) => b.name)).toContain('Alt A');
    expect(bases.state().bases).toHaveLength(BASES_MAX);
    expect(bases.state().previous).toBe(0);
  });

  it('[AK Löschen] gelöschte und ersetzte Codes, Notizen und Basen: kein Klartext in der Datei und im WAL', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0043-'));
    try {
      const file = path.join(dir, 'db.sqlite');
      const { s, db, bases, ctx, add, code } = setup({ db: openDb(file) });
      const found = (needle: string) =>
        readdirSync(dir).some(
          (f) => existsSync(path.join(dir, f)) && readFileSync(path.join(dir, f)).includes(Buffer.from(needle)),
        );
      expect(db.$client.pragma('secure_delete', { simple: true })).toBe(1);
      const id = add('Hauptbasis', { note: NOTE });
      const a = code(id, 'Haupttor', CODE_A);
      const b = code(id, 'TC-Raum', CODE_B);
      expect([found(CODE_A), found(CODE_B), found(NOTE)]).toEqual([true, true, true]);
      // ersetzen
      expect(bases.saveCode(ctx(), id, a, { label: 'Haupttor', code: CODE_C }).ok).toBe(true);
      expect([found(CODE_A), found(CODE_C)]).toEqual([false, true]);
      // einzelnen Code löschen
      expect(bases.removeCode(ctx(), id, b).ok).toBe(true);
      expect(found(CODE_B)).toBe(false);
      // Notiz ändern
      expect(bases.save(ctx(), id, { name: 'Hauptbasis', note: 'kurz' }).ok).toBe(true);
      expect(found(NOTE)).toBe(false);
      // Basis löschen
      expect(bases.remove(ctx(), id).ok).toBe(true);
      expect([found(CODE_C), found('Haupttor')]).toEqual([false, false]);
      // Wipe: Übernehmen löscht die alten Codes, „alte Basen löschen“ den Rest
      const id2 = add('Zweite', { note: NOTE });
      code(id2, 'Seitentür', CODE_A);
      const id3 = add('Dritte');
      code(id3, 'Luke', CODE_B);
      s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
      bases.state();
      s.t += WIPE_CONFIRM_MS;
      add('Dritte');
      expect(bases.adopt(ctx()).ok).toBe(true);
      expect([found(CODE_A), found(CODE_B), found('Seitentür'), found(NOTE)]).toEqual([false, false, false, true]);
      const id4 = bases.state().bases.find((x) => x.name === 'Zweite')!.id;
      code(id4, 'Neue Tür', CODE_C);
      s.wipes.r1 = { key: '333:4000:3000', mapSize: 4000 };
      bases.state();
      s.t += WIPE_CONFIRM_MS;
      expect(bases.dropPrevious(ctx()).ok).toBe(true);
      expect([found(CODE_C), found(NOTE), found('Neue Tür')]).toEqual([false, false, false]);
      // der Betrieb läuft weiter
      expect(add('Nach dem Löschen')).toBeGreaterThan(0);
      db.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('RCP-0043 Quelltext: Codes erreichen weder Log noch Ereignisse noch Benachrichtigungen', () => {
  const src = (file: string) => readFileSync(path.join(import.meta.dirname, '../apps/desktop/src', file), 'utf8');
  const main = src('main/bases.ts');

  it('den Wert liest nur `secretOf`; nur „zeigen“ und „kopieren“ rufen es auf', () => {
    // Lesen der Spalte: genau einmal, in `secretOf`
    const reads = [...main.matchAll(/baseCodes\.code\b/g)];
    expect(reads).toHaveLength(1);
    const start = main.indexOf('function secretOf(');
    const end = main.indexOf('\n  }\n', start);
    expect(reads[0]!.index).toBeGreaterThan(start);
    expect(reads[0]!.index).toBeLessThan(end);
    // nie die ganze Zeile eines Codes
    expect(main).not.toMatch(/select\(\)\s*\.from\(baseCodes\)/);
    expect(main).not.toMatch(/\.returning\(\)/);
    // Aufrufe: je einer in `reveal` und `copy`
    const methods = [...main.matchAll(/\n {4}(?:async )?(\w+)\([^\n]*\) \{\n/g)];
    const calls = [...main.matchAll(/(?<!function )secretOf\(/g)].map(
      (m) => methods.filter((d) => d.index < m.index).at(-1)?.[1],
    );
    // RCP-0055: dazu `handOver` (ein privater Code wird geteilt: einmal an den Companion-Server, dann hier gelöscht)
    expect(calls).toEqual(['reveal', 'copy', 'handOver']);
  });

  it('Log-Zeilen des Moduls tragen nur feste Texte und die Art eines Fehlers', () => {
    const logs = [...main.matchAll(/\blog\(([^;]*)\);/g)].map((m) => m[1]!);
    expect(logs.length).toBeGreaterThan(0);
    for (const call of logs) {
      const vars = [...call.matchAll(/\$\{([^}]*)\}/g)].map((m) => m[1]);
      expect(vars.every((v) => v === 'kind(e)')).toBe(true);
      expect(call).toMatch(/^'app', [`']Basen: /);
      // keine zusammengesetzten Texte, keine Variablen als Text
      expect(call).toMatch(/^'app', (`[^`]*`|'[^']*')$/);
    }
    expect(main).toContain("const kind = (e: unknown): string => (e instanceof Error ? e.name : 'Fehler');");
  });

  it('das Modul kennt weder Benachrichtigungen noch Protokoll, Sprache oder Minimap', () => {
    const imports = [...main.matchAll(/from '([^']+)'/g)].map((m) => m[1]);
    for (const banned of ['notify', 'activity', 'journal', 'minimap', 'automation', 'electron']) {
      expect(imports.some((i) => i!.includes(banned))).toBe(false);
    }
    expect(main).not.toMatch(/notif|speak|record\(|journal/i);
    // in `core.ts` bekommt es nur diese Abhängigkeiten
    const core = src('main/core.ts');
    const wiring = core.slice(core.indexOf('createBases({'), core.indexOf('});', core.indexOf('createBases({')));
    expect([...wiring.matchAll(/^ {4}(\w+)/gm)].map((m) => m[1])).toEqual([
      'db',
      'store',
      'now',
      'log',
      'active',
      'wipe',
      'connected',
      'cameras',
      'clipboard',
      // RCP-0054: Team-Marker der Karte (nur ID, Name, Lage) für die Verknüpfung
      'sharedMarkers',
      'onChange',
    ]);
  });

  it('der Typ mit dem Wert und „Code zeigen“ kommen nur an den vorgesehenen Stellen vor', () => {
    const files = (dir: string): string[] =>
      readdirSync(path.join(import.meta.dirname, '../apps/desktop/src', dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`],
      );
    const all = ['main', 'preload', 'renderer', 'shared'].flatMap(files).filter((f) => /\.tsx?$/.test(f));
    const using = (needle: string) => all.filter((f) => src(f).includes(needle)).sort();
    // RCP-0055: dazu `main/sharedbases.ts` (Anzeigen geteilter Codes, eine Anfrage beim Companion-Server je Aufruf)
    expect(using('BaseCodeSecret')).toEqual([
      'main/bases.ts',
      'main/bridge.ts',
      'main/sharedbases.ts',
      'shared/api.ts',
      'shared/bases.ts',
    ]);
    expect(using('revealBaseCode')).toEqual([
      'main/bridge.ts',
      'preload/index.ts',
      'renderer/views/BasesView.tsx',
      'shared/api.ts',
    ]);
    // die Minimap und das Probe-Protokoll haben mit Basen nichts zu tun
    for (const f of [
      'renderer/views/MinimapWindow.tsx',
      'renderer/views/MinimapView.tsx',
      'main/minimap.ts',
      'main/fake.ts',
    ]) {
      expect(src(f)).not.toMatch(/bases|BaseCode/i);
    }
    // die Oberfläche hält einen Wert nur im Zustand von `useRevealed` und zeigt verdeckt einen festen Platzhalter
    const view = src('renderer/views/BasesView.tsx');
    expect(view).toContain('{open ? open.code : HIDDEN}');
    expect(view).not.toMatch(/localStorage|sessionStorage|console\./);
    expect([...view.matchAll(/\.code\b/g)]).toHaveLength(2);
  });
});

describe('RCP-0043 Brücke', () => {
  function bridge(opts: { trusted?: boolean; viewer?: string; withBases?: boolean } = {}) {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const ok = { ok: true as const };
    const note =
      (name: string) =>
      (...args: unknown[]) => {
        calls.push([name, ...args]);
        return ok;
      };
    const bases: NonNullable<BridgeDeps['bases']> = {
      state: () => ({
        server: 'S',
        relayId: 'r1',
        wipe: WIPE1,
        bases: [],
        previous: 0,
        choices: { markers: [], devices: [], cameras: [] },
      }),
      save: (...args) => (calls.push(['save', ...args]), { ok: true, id: 1 }),
      remove: note('remove'),
      saveCode: note('saveCode'),
      removeCode: note('removeCode'),
      reveal: (...args) => (calls.push(['reveal', ...args]), { ok: true, code: CODE_A }),
      copy: async (...args) => (calls.push(['copy', ...args]), ok),
      adopt: note('adopt'),
      dropPrevious: note('dropPrevious'),
      forgetCodes: () => void calls.push(['forgetCodes']),
    };
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      bases: opts.withBases === false ? undefined : bases,
      activity: {} as never,
      map: {} as never,
      minimap: {} as never,
      stats: {} as never,
      cameras: {} as never,
      autoServer: {} as never,
      update: {} as never,
      automation: {} as never,
      openRelease: () => false,
      viewer: () => opts.viewer ?? 'main',
      trusted: () => opts.trusted ?? true,
    } as unknown as BridgeDeps);
    const call = (channel: string, ...args: unknown[]) => handlers.get(channel)!({}, ...args);
    return { handlers, calls, call };
  }
  const CTX = { relayId: 'r1', wipe: WIPE1 };
  const BAD = { ok: false, text: 'Ungültige Eingabe.' };
  const SECRET_CHANNELS = [
    CHANNELS.saveBase,
    CHANNELS.deleteBase,
    CHANNELS.saveBaseCode,
    CHANNELS.deleteBaseCode,
    CHANNELS.revealBaseCode,
    CHANNELS.copyBaseCode,
    CHANNELS.adoptBases,
    CHANNELS.dropPreviousBases,
  ];

  it('[AK Brücke] gültige Aufrufe erreichen das Modul mit geprüften Kennungen', async () => {
    const { calls, call } = bridge();
    expect(call(CHANNELS.bases)).toMatchObject({ relayId: 'r1' });
    expect(call(CHANNELS.saveBase, { ...CTX, mehr: 1 }, null, { name: 'A' })).toEqual({ ok: true, id: 1 });
    call(CHANNELS.deleteBase, CTX, 3);
    call(CHANNELS.saveBaseCode, CTX, 3, null, { label: 'Tor', code: CODE_A });
    call(CHANNELS.deleteBaseCode, CTX, 3, 4);
    expect(call(CHANNELS.revealBaseCode, CTX, 3, 4)).toEqual({ ok: true, code: CODE_A });
    expect(await call(CHANNELS.copyBaseCode, CTX, 3, 4)).toEqual({ ok: true });
    call(CHANNELS.adoptBases, CTX);
    call(CHANNELS.dropPreviousBases, CTX);
    expect(calls.map((c) => c[0])).toEqual([
      'save',
      'remove',
      'saveCode',
      'removeCode',
      'reveal',
      'copy',
      'adopt',
      'dropPrevious',
    ]);
    // die Angabe zu Server und Wipe wird auf ihre zwei Felder gekürzt
    expect(calls[0]![1]).toEqual(CTX);
  });

  it('[AK Brücke] falsche Typen und Kennungen werden abgelehnt, bevor das Modul sie sieht', async () => {
    const { calls, call } = bridge();
    const ids = [0, -1, 1.5, '3', null, undefined, {}, Number.NaN];
    const ctxs = [
      null,
      'r1',
      {},
      { relayId: 'r1' },
      { relayId: '', wipe: WIPE1 },
      { relayId: 'r1', wipe: 'w'.repeat(101) },
      { relayId: 5, wipe: 5 },
    ];
    for (const c of ctxs) {
      expect(call(CHANNELS.saveBase, c, null, { name: 'A' })).toEqual(BAD);
      expect(call(CHANNELS.revealBaseCode, c, 1, 1)).toEqual(BAD);
      expect(await call(CHANNELS.copyBaseCode, c, 1, 1)).toEqual(BAD);
      expect(call(CHANNELS.adoptBases, c)).toEqual(BAD);
      expect(call(CHANNELS.dropPreviousBases, c)).toEqual(BAD);
    }
    for (const id of ids) {
      if (id !== null) expect(call(CHANNELS.saveBase, CTX, id, { name: 'A' })).toEqual(BAD);
      expect(call(CHANNELS.deleteBase, CTX, id)).toEqual(BAD);
      expect(call(CHANNELS.saveBaseCode, CTX, id, null, { label: 'x', code: CODE_A })).toEqual(BAD);
      if (id !== null) expect(call(CHANNELS.saveBaseCode, CTX, 1, id, { label: 'x', code: CODE_A })).toEqual(BAD);
      expect(call(CHANNELS.deleteBaseCode, CTX, 1, id)).toEqual(BAD);
      expect(call(CHANNELS.revealBaseCode, CTX, id, 1)).toEqual(BAD);
      expect(call(CHANNELS.revealBaseCode, CTX, 1, id)).toEqual(BAD);
      expect(await call(CHANNELS.copyBaseCode, CTX, 1, id)).toEqual(BAD);
    }
    for (const input of [null, 'x', 5, []]) {
      expect(call(CHANNELS.saveBase, CTX, null, input)).toEqual(BAD);
      expect(call(CHANNELS.saveBaseCode, CTX, 1, null, input)).toEqual(BAD);
    }
    expect(calls).toEqual([]);
  });

  it('[AK zwei Fenster] die Minimap bekommt weder den Stand noch einen Code und kann nichts ändern', async () => {
    const { calls, call } = bridge({ viewer: 'minimap' });
    expect(call(CHANNELS.bases)).toEqual({
      server: null,
      relayId: null,
      wipe: null,
      bases: [],
      previous: 0,
      choices: { markers: [], devices: [], cameras: [] },
    });
    for (const channel of SECRET_CHANNELS) {
      expect(await call(channel, CTX, 1, 1, { label: 'x', code: CODE_A, name: 'A' })).toEqual({
        ok: false,
        text: 'Nur im Hauptfenster.',
      });
    }
    expect(calls).toEqual([]);
  });

  it('[AK Brücke] fremde Absender bekommen keine Antwort; ohne Modul gibt es die Kanäle nicht', () => {
    const { calls, call } = bridge({ trusted: false });
    for (const channel of [CHANNELS.bases, ...SECRET_CHANNELS]) {
      expect(() => call(channel, CTX, 1, 1)).toThrow('Aufruf nicht erlaubt');
    }
    expect(calls).toEqual([]);
    const without = bridge({ withBases: false });
    for (const channel of [CHANNELS.bases, ...SECRET_CHANNELS]) expect(without.handlers.has(channel)).toBe(false);
  });
});

describe('RCP-0043 Nacharbeit: Lebensdauer alter Türcodes', () => {
  const codeIds = (db: ReturnType<typeof openDb>) =>
    db
      .select({ baseId: baseCodes.baseId })
      .from(baseCodes)
      .all()
      .map((r) => r.baseId);
  /** Basis samt Code direkt in der Datenbank (ein Wipe, den die App nicht als laufenden kennt) */
  const plant = (db: ReturnType<typeof openDb>, relayId: string, wipe: string, name: string, value: string) => {
    const id = db
      .insert(baseTable)
      .values({ relayId, wipe, name, createdAt: T0, updatedAt: T0 })
      .returning({ id: baseTable.id })
      .get().id;
    db.insert(baseCodes).values({ baseId: id, label: 'Tür', code: value, createdAt: T0 }).run();
    return id;
  };

  it('[M1] ein bestätigter neuer Wipe löscht die Codes früherer Wipes von selbst, auch ohne offene Ansicht', async () => {
    const { s, db, bases, add, code } = setup();
    const id = add('Hauptbasis', { note: NOTE });
    code(id, 'Haupttor', CODE_A);
    const other = plant(db, 'r2', 'fremd', 'Anderer Server', CODE_B);
    const changes = s.changes;
    s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    await bases.tick();
    // die erste Meldung allein löscht nichts (RCP-0045)
    expect(codeIds(db)).toEqual([id, other]);
    s.t += WIPE_CONFIRM_MS;
    await bases.tick();
    expect(codeIds(db)).toEqual([other]);
    // Name und Notiz der alten Basis bleiben zum Übernehmen
    expect(bases.state()).toMatchObject({ wipe: WIPE2, bases: [], previous: 1, older: 1, known: 'live' });
    expect(s.lines).toEqual([
      'app Basen: Server meldet einen anderen Wipe, Türcodes bleiben bis zur Bestätigung',
      'app Basen: neuer Wipe bestätigt, Türcodes früherer Wipes gelöscht',
    ]);
    expect(s.changes).toBe(changes + 1);
    await bases.tick();
    expect(s.lines).toHaveLength(2);
  });

  it('[M1] ohne Serverinfo wird nichts gelöscht, weder offline noch verbunden', async () => {
    const { s, db, bases, add, code } = setup();
    const id = add('Hauptbasis');
    code(id, 'Haupttor', CODE_A);
    s.wipes.r1 = undefined;
    for (const connected of [false, true]) {
      s.connected = connected;
      await bases.tick();
      bases.state();
      expect(codeIds(db)).toEqual([id]);
    }
    expect(s.lines).toEqual([]);
  });

  it('[M1] gelöscht werden nur Codes der Wipes, die nicht der neu bestätigte sind', async () => {
    const { s, db, bases, ctx, add, code } = setup();
    const first = add('Hauptbasis');
    code(first, 'Haupttor', CODE_A);
    // der Server meldet zweimal im Abstand einen anderen Wipe: die Codes des bisherigen sind weg
    s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    await bases.tick();
    s.t += WIPE_CONFIRM_MS;
    await bases.tick();
    expect(codeIds(db)).toEqual([]);
    const second = add('Zwischenstand');
    code(second, 'Tür', CODE_B);
    // zurück auf den früheren Wert, wieder zweimal: der ist jetzt der bestätigte, seine Codes bleiben
    s.wipes.r1 = { key: WIPE1, mapSize: 4000 };
    await bases.tick();
    expect(codeIds(db)).toEqual([second]);
    s.t += WIPE_CONFIRM_MS;
    await bases.tick();
    expect(codeIds(db)).toEqual([]);
    const z = code(first, 'Neu', CODE_C);
    await bases.tick();
    bases.state();
    expect(bases.reveal(ctx(), first, z)).toEqual({ ok: true, code: CODE_C });
    // erster Start mit vorhandenen Daten und ohne gemerkten Wipe: nur der bestätigte behält seine Codes
    const fresh = setup();
    const keep = plant(fresh.db, 'r1', WIPE1, 'Laufend', CODE_A);
    plant(fresh.db, 'r1', WIPE2, 'Alt', CODE_B);
    await fresh.bases.tick();
    fresh.s.t += WIPE_CONFIRM_MS;
    await fresh.bases.tick();
    expect(codeIds(fresh.db)).toEqual([keep]);
  });

  it('[M1] „Alte Basen löschen“ bleibt erreichbar: gleiche Namen, 20 Basen, nach dem Übernehmen', () => {
    const { s, db, bases, ctx, add } = setup();
    add('Hauptbasis');
    add('Außenposten');
    s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    // gleiche Namen neu angelegt: nichts zu übernehmen, aber zwei alte Basen
    add('Hauptbasis');
    add('Außenposten');
    expect(bases.state()).toMatchObject({ previous: 0, older: 2 });
    expect(bases.dropPrevious(ctx()).ok).toBe(true);
    expect(bases.state()).toMatchObject({ previous: 0, older: 0 });
    // 20 Basen erreicht
    s.wipes.r1 = { key: '333:4000:3000', mapSize: 4000 };
    for (let i = 0; i < BASES_MAX; i++) add(`Neu ${i}`);
    expect(bases.state()).toMatchObject({ previous: 0, older: 2 });
    expect(bases.dropPrevious(ctx()).ok).toBe(true);
    expect(db.select().from(baseTable).all()).toHaveLength(BASES_MAX);
    // nach dem Übernehmen
    const again = setup();
    again.add('Eins');
    again.s.wipes.r1 = { key: WIPE2, mapSize: 4000 };
    expect(again.bases.adopt(again.ctx()).ok).toBe(true);
    expect(again.bases.state()).toMatchObject({ previous: 0, older: 1 });
    expect(again.bases.dropPrevious(again.ctx()).ok).toBe(true);
    expect(again.bases.state().older).toBe(0);
  });

  it('[M1] „Übernehmen“ löscht alte Codes auch dann, wenn es nichts zu übernehmen gibt', () => {
    const { db, bases, ctx, add } = setup();
    add('Hauptbasis');
    // ein alter Wipe mit Code, den die App nie als laufenden gesehen hat (der gemerkte Wipe stimmt schon)
    plant(db, 'r1', 'uralt', 'hauptbasis', CODE_A);
    expect(bases.state()).toMatchObject({ previous: 0, older: 1 });
    expect(codeIds(db)).toHaveLength(1);
    expect(bases.adopt(ctx())).toMatchObject({ ok: false, text: expect.stringContaining('nichts zu übernehmen') });
    expect(codeIds(db)).toEqual([]);
  });

  it('[N3] der Wipe wird ohne offene Ansicht gemerkt; vor der Serverinfo wird nichts geschrieben und kein Code gezeigt', async () => {
    const { s, bases, add, code, input } = setup();
    // nie `state()` aufgerufen: nur der Takt
    await bases.tick();
    s.wipes.r1 = undefined;
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'last' });
    // offline bleibt der gemerkte Wipe nutzbar
    const id = add('Hauptbasis');
    const a = code(id, 'Haupttor', CODE_A);
    const ctx = { relayId: 'r1', wipe: WIPE1 };
    expect(bases.reveal(ctx, id, a)).toEqual({ ok: true, code: CODE_A });
    // verbunden, Serverinfo dieser Verbindung fehlt noch
    s.connected = true;
    expect(bases.state()).toMatchObject({ wipe: WIPE1, known: 'pending', bases: [{ name: 'Hauptbasis' }] });
    const PENDING = { ok: false, text: 'Die Serverinfo fehlt noch. Bitte gleich noch einmal versuchen.' };
    expect(bases.save(ctx, null, input('Neu'))).toEqual(PENDING);
    expect(bases.save(ctx, id, input('Anders'))).toEqual(PENDING);
    expect(bases.saveCode(ctx, id, null, { label: 'x', code: CODE_B })).toEqual(PENDING);
    expect(bases.removeCode(ctx, id, a)).toEqual(PENDING);
    expect(bases.remove(ctx, id)).toEqual(PENDING);
    expect(bases.reveal(ctx, id, a)).toEqual(PENDING);
    expect(await bases.copy(ctx, id, a)).toEqual(PENDING);
    expect(bases.adopt(ctx)).toEqual(PENDING);
    expect(bases.dropPrevious(ctx)).toEqual(PENDING);
    expect(s.clip).toBe('');
    // die Serverinfo kommt: derselbe Wipe, alles geht wieder
    s.wipes.r1 = { key: WIPE1, mapSize: 4000 };
    expect(bases.state().known).toBe('live');
    expect(bases.reveal(ctx, id, a)).toEqual({ ok: true, code: CODE_A });
    // neu gekoppelter Server, verbunden, noch keine Serverinfo: kein Wipe, nichts anzulegen
    s.active = { relayId: 'r3', name: 'Neu' };
    expect(bases.state()).toMatchObject({ relayId: 'r3', wipe: null, bases: [] });
    expect(bases.save({ relayId: 'r3', wipe: WIPE1 }, null, input('A')).ok).toBe(false);
  });

  it('[M2] `forgetCodes` löscht alle Codes aller Server, Basen bleiben; ein kopierter Code verlässt die Zwischenablage', async () => {
    const { s, db, bases, ctx, add, code } = setup();
    const id = add('Hauptbasis', { note: NOTE });
    const a = code(id, 'Haupttor', CODE_A);
    plant(db, 'r2', 'fremd', 'Anderer Server', CODE_B);
    await bases.copy(ctx(), id, a);
    expect(s.clip).toBe(CODE_A);
    bases.forgetCodes();
    expect(codeIds(db)).toEqual([]);
    expect(db.select().from(baseTable).all()).toHaveLength(2);
    expect(bases.state().bases).toMatchObject([{ name: 'Hauptbasis', note: NOTE, codes: [] }]);
    await bases.tick();
    expect(s.clip).toBe('');
    expect(s.lines).toEqual([]);
  });

  it('[M2] Kopplung entfernen und ein anderer Account löschen die Codes; die Erneuerung desselben Accounts nicht', async () => {
    const db = openDb(':memory:');
    const logins: Record<string, string> = { a1: '76561190000000011', a2: '76561190000000011', b: '76561190000000022' };
    const auth = {
      loginUrl: () => 'https://login.example/',
      exchange: async (input: string) => ({
        steamId: logins[input]!,
        token: `token-${input}`,
        expiresAt: T0 + 86_400_000,
      }),
      steamName: async () => 'Probe',
      history: async () => [],
    } as unknown as RustPlusAuth;
    const push = {
      register: async () => ({ secret: 'x' }),
      unregister: async () => undefined,
      listen: async () => ({ stop: async () => undefined }),
    } as unknown as RustPlusPush;
    const relay = {
      connect: () => ({ request: async () => ({}), close: () => undefined }),
    } as unknown as RustPlusRelay;
    const core = createDesktopCore({
      db,
      auth,
      push,
      relay,
      log: () => undefined,
      now: () => T0,
      onChange: () => undefined,
    });
    expect((await core.link(async () => 'a1')).ok).toBe(true);
    plant(db, 'r1', WIPE1, 'Hauptbasis', CODE_A);
    // derselbe Steam-Account erneuert die Kopplung
    expect((await core.link(async () => 'a2')).ok).toBe(true);
    expect(codeIds(db)).toHaveLength(1);
    // ein anderer Account
    expect((await core.link(async () => 'b')).ok).toBe(true);
    expect(codeIds(db)).toEqual([]);
    expect(db.select().from(baseTable).all()).toHaveLength(1);
    // Kopplung entfernen
    plant(db, 'r1', WIPE1, 'Zweite', CODE_B);
    expect(await core.unlink()).toBe(true);
    expect(codeIds(db)).toEqual([]);
    expect(db.select().from(baseTable).all()).toHaveLength(2);
    await core.stop();
  });

  it('[N1] hält eine zweite Verbindung das WAL fest, wartet der Hauptprozess nicht; der nächste Takt leert es', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0043-'));
    try {
      const file = path.join(dir, 'db.sqlite');
      const { s, db, bases, ctx, add, code } = setup({ db: openDb(file) });
      const found = (needle: string) =>
        readdirSync(dir).some((f) => readFileSync(path.join(dir, f)).includes(Buffer.from(needle)));
      const id = add('Hauptbasis');
      const a = code(id, 'Haupttor', CODE_A);
      const b = code(id, 'TC-Raum', CODE_B);
      const Database = db.$client.constructor as new (file: string) => typeof db.$client;
      const other = new Database(file);
      other.exec('BEGIN');
      other.prepare('SELECT count(*) FROM base_codes').get();
      const t0 = Date.now();
      expect(bases.removeCode(ctx(), id, a).ok).toBe(true);
      expect(bases.removeCode(ctx(), id, b).ok).toBe(true);
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(s.lines).toEqual(['app Basen: WAL belegt, das Leeren wird wiederholt']);
      expect(db.$client.pragma('busy_timeout', { simple: true })).toBe(5000);
      expect(found(CODE_A)).toBe(true);
      await bases.tick();
      expect(s.lines).toHaveLength(1);
      other.exec('COMMIT');
      other.close();
      await bases.tick();
      expect([found(CODE_A), found(CODE_B)]).toEqual([false, false]);
      expect(s.lines).toHaveLength(1);
      db.$client.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('[N2] Zwischenablage, die beim Leeren wirft: erneuter Versuch, blind leeren nur in der ersten Minute, dann aufgeben', async () => {
    const { s, bases, ctx, add, code } = setup();
    const id = add('Hauptbasis');
    const a = code(id, 'Haupttor', CODE_A);
    // Leeren wirft: der Eintrag bleibt, der nächste Takt versucht es wieder
    await bases.copy(ctx(), id, a);
    s.clearFails = true;
    s.t += CLIPBOARD_MS;
    await bases.tick();
    expect(s.clip).toBe(CODE_A);
    s.clearFails = false;
    s.t += 5000;
    await bases.tick();
    expect(s.clip).toBe('');
    expect(s.lines).toEqual(['app Basen: Zwischenablage nicht geleert, neuer Versuch folgt (Error)']);
    // Lesen wirft: in der ersten Minute nach dem Kopieren wird ungeprüft geleert
    s.lines.length = 0;
    await bases.copy(ctx(), id, a);
    s.readFails = true;
    s.t += CLIPBOARD_MS;
    await bases.tick();
    expect(s.clip).toBe('');
    expect(s.lines).toEqual([]);
    // Lesen und Leeren werfen bis über die Minute hinaus: danach wird nicht mehr blind geleert, sondern aufgegeben
    s.readFails = false;
    await bases.copy(ctx(), id, a);
    s.readFails = true;
    s.clearFails = true;
    s.t += CLIPBOARD_MS;
    await bases.tick();
    s.t += CLIPBOARD_BLIND_MS;
    s.clearFails = false;
    s.clip = 'etwas anderes';
    await bases.tick();
    expect(s.clip).toBe('etwas anderes');
    expect(s.lines).toEqual([
      'app Basen: Zwischenablage nicht geleert, neuer Versuch folgt (Error)',
      'app Basen: Zwischenablage nicht lesbar, Leeren aufgegeben',
    ]);
    s.t += 60_000;
    await bases.tick();
    expect(s.lines).toHaveLength(2);
    expect(s.lines.join(' ')).not.toMatch(/\d{4,}/);
    // ein fehlgeschlagenes Schreiben wird trotzdem nachgeräumt (es könnte halb angekommen sein)
    s.readFails = false;
    s.writeFails = true;
    await bases.copy(ctx(), id, a);
    s.clip = CODE_A;
    s.t += CLIPBOARD_MS;
    await bases.tick();
    expect(s.clip).toBe('');
    // nach dem Beenden wird nichts mehr kopiert
    s.writeFails = false;
    await bases.stop();
    expect(await bases.copy(ctx(), id, a)).toEqual({ ok: false, text: 'Die App wird beendet.' });
    expect(s.clip).toBe('');
  });

  it('[N4] wirft die Datenbank, ist die Antwort ein fester Text; weder Antwort noch Log enthalten den Code', async () => {
    const real = openDb(':memory:');
    let fail: string | undefined;
    const boom = (name: string) =>
      function (...args: unknown[]) {
        if (fail === name) throw new Error(`SQLITE_FULL bei ${CODE_A} ${CODE_B} Haupttor`);
        return (real as unknown as Record<string, (...a: unknown[]) => unknown>)[name]!.apply(real, args);
      };
    const db = Object.assign(Object.create(real) as typeof real, {
      insert: boom('insert'),
      update: boom('update'),
      delete: boom('delete'),
      select: boom('select'),
      transaction: boom('transaction'),
    });
    const { s, bases, ctx, add, code } = setup({ db });
    const id = add('Hauptbasis');
    const a = code(id, 'Haupttor', CODE_B);
    const c = ctx();
    const FAILED = { ok: false, text: 'Das hat nicht geklappt (Datenbankfehler).' };
    const answers: unknown[] = [];
    fail = 'insert';
    answers.push(bases.saveCode(c, id, null, { label: 'Haupttor', code: CODE_A }));
    answers.push(bases.save(c, null, { name: 'Neu' }));
    fail = 'update';
    answers.push(bases.saveCode(c, id, a, { label: 'Haupttor', code: CODE_A }));
    answers.push(bases.save(c, id, { name: 'Hauptbasis', note: 'x' }));
    fail = 'delete';
    answers.push(bases.removeCode(c, id, a));
    bases.forgetCodes();
    fail = 'transaction';
    answers.push(bases.remove(c, id));
    answers.push(bases.dropPrevious(c));
    for (const r of answers) expect(r).toEqual(FAILED);
    fail = 'select';
    expect(bases.reveal(c, id, a)).toEqual(FAILED);
    expect(await bases.copy(c, id, a)).toEqual(FAILED);
    expect(s.clip).toBe('');
    fail = undefined;
    expect(new Set(s.lines)).toEqual(new Set(['app Basen: Datenbankfehler (Error)']));
    expect(s.lines.length).toBeGreaterThanOrEqual(9);
    // danach läuft alles weiter, der alte Wert steht noch
    expect(bases.reveal(c, id, a)).toEqual({ ok: true, code: CODE_B });
  });

  it('[Quelltext] `base_codes` gibt es in der App nur in `main/bases.ts`, ohne Umwege an die Spalte mit dem Wert', () => {
    const root = path.join(import.meta.dirname, '../apps/desktop/src');
    const files = (dir: string): string[] =>
      readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? files(`${dir}/${e.name}`) : [`${dir}/${e.name}`],
      );
    const all = ['main', 'preload', 'renderer', 'shared'].flatMap(files);
    const using = all.filter((f) => /baseCodes|base_codes/.test(readFileSync(path.join(root, f), 'utf8')));
    expect(using).toEqual(['main/bases.ts']);
    const main = readFileSync(path.join(root, 'main/bases.ts'), 'utf8');
    expect(main).not.toMatch(/db\.query\b|\.query\.baseCodes|getTableColumns|sql\.raw|\.prepare\(|\.exec\(/);
    // der Tabellenname kommt nur in Kommentaren vor, nie in rohem SQL
    for (const line of main.split('\n').filter((l) => l.includes('base_codes'))) {
      expect(line).toMatch(/^\s*(\/\/|\*|\/\*)/);
    }
    // `returning` nur mit ausdrücklicher Spaltenliste, und nie mit der Spalte `code`
    const returning = [...main.matchAll(/\.returning\(([^)]*)\)/g)].map((m) => m[1]!.replace(/\s+/g, ' ').trim());
    expect(returning.length).toBeGreaterThan(0);
    for (const cols of returning) expect(cols).toMatch(/^\{ id: (bases|baseCodes)\.id \}$/);
    // rohes SQL nur für Reihenfolge und Zeilenzahl
    expect([...main.matchAll(/sql(?:<[^>]*>)?`([^`]*)`/g)].map((m) => m[1])).toEqual(['rowid', 'count(*)']);
  });
});

describe('RCP-0043 Nacharbeit: Brücke mit neu erzeugtem Hauptfenster', () => {
  it('nur das jeweils aktuelle Hauptfenster bekommt einen Code; das alte und die Minimap nicht', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const windows = { main: { id: 1 } as object | undefined, minimap: { id: 2 } as object | undefined };
    const reveals: unknown[] = [];
    registerBridge({ handle: (channel, listener) => void handlers.set(channel, listener) }, {
      bases: {
        reveal: (...args: unknown[]) => (reveals.push(args), { ok: true, code: CODE_A }),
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
      viewer: (event: { sender?: object }) =>
        event.sender === windows.main ? 'main' : event.sender === windows.minimap ? 'minimap' : undefined,
      trusted: (event: { sender?: object }) =>
        !!event.sender && (event.sender === windows.main || event.sender === windows.minimap),
    } as unknown as BridgeDeps);
    const ask = (sender: object | undefined) =>
      handlers.get(CHANNELS.revealBaseCode)!({ sender }, { relayId: 'r1', wipe: WIPE1 }, 1, 1);
    const first = windows.main;
    expect(ask(first)).toEqual({ ok: true, code: CODE_A });
    // das Hauptfenster wird geschlossen und neu erzeugt
    windows.main = { id: 3 };
    expect(() => ask(first)).toThrow('Aufruf nicht erlaubt');
    expect(ask(windows.main)).toEqual({ ok: true, code: CODE_A });
    expect(ask(windows.minimap)).toEqual({ ok: false, text: 'Nur im Hauptfenster.' });
    expect(() => ask({ id: 9 })).toThrow('Aufruf nicht erlaubt');
    expect(() => ask(undefined)).toThrow('Aufruf nicht erlaubt');
    expect(reveals).toHaveLength(2);
  });
});
