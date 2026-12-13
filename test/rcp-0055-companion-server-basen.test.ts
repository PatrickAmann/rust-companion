// RCP-0055, Serverseite: geteilte Basen und Türcodes. Echte API und echte Team-Beziehung an 127.0.0.1, Steam im Speicher.
// Alice und Bob sind im Team, Carl spielt auf demselben Server in einem anderen Team. Die Codes sind erfundene
// Probe-Werte, lang und ohne Muster, damit die Suche in Dateien und im Log nicht zufällig trifft.
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { apiBaseCodes, apiBaseCodeViews, apiBases } from '../packages/core/src/db/schema.js';
import { loadCodeKey, openCode, sealCode } from '../apps/bot/src/codekey.js';
import { BASE_LIMITS } from '../apps/bot/src/sharedbases.js';
import {
  BASE_NAME_MAX,
  BASE_NOTE_MAX,
  BASES_MAX,
  CODE_LABEL_MAX,
  CODE_MAX,
  CODE_MIN,
  CODES_MAX,
} from '../apps/desktop/src/shared/bases.js';
import { openDb } from '../packages/core/src/db/index.js';
import { ALICE, BOB, CARL, DORA, harness, RELAY, signIn } from './helpers/companion-login.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WIPE = '4242:3500:1796000000';
const WIPE2 = '4243:3500:1798000000';
const CODE_A = '83649175';
const CODE_B = '50213694';
const NOTE = 'Notiz-zum-Wiederfinden-k3v';
const NAMES: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CARL]: 'Carl', [DORA]: 'Dora' };
const LIMITS = {
  perToken: { burst: 100_000, perSec: 1000 },
  writesPerToken: { burst: 100_000, perSec: 1000 },
  teamReportsPerUser: { burst: 100_000, perSec: 1000 },
  mapWritesPerUser: { burst: 100_000, perSec: 1000 },
  baseWritesPerUser: { burst: 100_000, perSec: 1000 },
  codeRevealsPerUser: { burst: 100_000, perSec: 1000 },
  codeRevealsPerCode: { burst: 100_000, perSec: 1000 },
};

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(
  o: { limits?: object; codeKey?: Buffer | null; db?: ReturnType<typeof openDb>; dir?: string } = {},
) {
  const h = await harness({ limits: { ...LIMITS, ...o.limits }, codeKey: o.codeKey, db: o.db, dir: o.dir });
  closers.push(() => h.close());
  const tok = {
    alice: await signIn(h, ALICE),
    bob: await signIn(h, BOB),
    carl: await signIn(h, CARL),
    dora: await signIn(h, DORA),
  };
  const auth = (t: string) => `Bearer ${t}`;
  const report = async (t: string, self: string, members: string[], relay = RELAY) => {
    const r = await h.call('PUT', '/api/v1/team', {
      auth: auth(t),
      body: {
        server: { relay, name: 'Mein Rust-Server' },
        members: [self, ...members].map((steamId) => ({ steamId, name: NAMES[steamId] })),
        leader: '0',
      },
    });
    expect(r.status).toBe(200);
  };
  const q = (wipe = WIPE, relay = RELAY, more = '') =>
    `?relay=${encodeURIComponent(relay)}&wipe=${encodeURIComponent(wipe)}${more}`;
  const list = (t: string, wipe = WIPE, relay = RELAY) =>
    h.call('GET', `/api/v1/bases${q(wipe, relay)}`, { auth: auth(t) });
  const create = (t: string, body: Record<string, unknown> = {}, wipe = WIPE, relay = RELAY) =>
    h.call('POST', '/api/v1/bases', { auth: auth(t), body: { relay, wipe, name: 'Hauptbasis', note: NOTE, ...body } });
  const patch = (t: string, id: string, body: Record<string, unknown>, wipe = WIPE) =>
    h.call('PATCH', `/api/v1/bases/${id}${q(wipe)}`, { auth: auth(t), body });
  const del = (t: string, id: string, wipe = WIPE) =>
    h.call('DELETE', `/api/v1/bases/${id}${q(wipe)}`, { auth: auth(t) });
  const addCode = (t: string, id: string, label: string, code: string, wipe = WIPE) =>
    h.call('POST', `/api/v1/bases/${id}/codes${q(wipe)}`, { auth: auth(t), body: { label, code } });
  const reveal = (t: string, id: string, codeId: string, wipe = WIPE) =>
    h.call('GET', `/api/v1/bases/${id}/codes/${codeId}${q(wipe)}`, { auth: auth(t) });
  const patchCode = (t: string, id: string, codeId: string, body: Record<string, unknown>) =>
    h.call('PATCH', `/api/v1/bases/${id}/codes/${codeId}${q()}`, { auth: auth(t), body });
  const delCode = (t: string, id: string, codeId: string) =>
    h.call('DELETE', `/api/v1/bases/${id}/codes/${codeId}${q()}`, { auth: auth(t) });
  /** Alice und Bob im Team, Carl und Dora im anderen */
  const teams = async () => {
    await report(tok.alice, ALICE, [BOB]);
    await report(tok.bob, BOB, [ALICE]);
    await report(tok.carl, CARL, [DORA]);
    await report(tok.dora, DORA, [CARL]);
  };
  /** Alice legt eine Basis mit einem Code an */
  const aliceBase = async () => {
    const b = (await create(tok.alice)).json!.base;
    const c = (await addCode(tok.alice, b.id, 'Haupttor', CODE_A)).json!.code;
    return { b, c };
  };
  return { h, tok, auth, report, list, create, patch, del, addCode, reveal, patchCode, delCode, teams, aliceBase };
}

/** Alle Dateien der Datenbank (samt WAL) nach einem Text durchsuchen */
function inFiles(dir: string, needle: string): string[] {
  return ['rc.sqlite', 'rc.sqlite-wal', 'rc.sqlite-shm'].filter(
    (f) => existsSync(path.join(dir, f)) && readFileSync(path.join(dir, f)).includes(Buffer.from(needle)),
  );
}

describe('RCP-0055 Server: Sichtbarkeit und kein Orakel', () => {
  it('[AK Sicht] Team sieht Basen mit Bezeichnungen der Codes, nie Werte; anderes Team, Wipe und Server nie', async () => {
    const s = await setup();
    await s.teams();
    const made = await s.create(s.tok.alice);
    expect(made.status).toBe(201);
    expect(made.json).toMatchObject({ result: 'created', base: { name: 'Hauptbasis', owner: 'self', codes: [] } });
    const code = await s.addCode(s.tok.alice, made.json!.base.id, 'Haupttor', CODE_A);
    expect(code.status).toBe(201);
    expect(code.text).not.toContain(CODE_A);
    expect(code.json).toMatchObject({ result: 'created', code: { label: 'Haupttor', lastViewed: null } });

    const bob = await s.list(s.tok.bob);
    expect(bob.status).toBe(200);
    expect(bob.text).not.toContain(CODE_A);
    expect(bob.json).toMatchObject({
      bases: [{ name: 'Hauptbasis', note: NOTE, owner: 'Alice', writable: true, codes: [{ label: 'Haupttor' }] }],
      own: { count: 0, max: 20 },
      codes: { readable: true, max: 12 },
    });
    expect((await s.list(s.tok.carl)).json!.bases).toEqual([]);
    expect((await s.list(s.tok.bob, WIPE2)).json!.bases).toEqual([]);
    await s.report(s.tok.bob, BOB, [ALICE], 'relay-zwei');
    expect((await s.list(s.tok.bob, WIPE, 'relay-zwei')).json!.bases).toEqual([]);
  });

  it('[AK Orakel] fremde und unbekannte IDs antworten Wort für Wort gleich (Ändern, Löschen, Codes, Abruf)', async () => {
    const s = await setup();
    await s.teams();
    const { b, c } = await s.aliceBase();
    const unknown = String(Number(b.id) + 100);
    const unknownCode = String(Number(c.id) + 100);
    const pairs: [() => Promise<{ status: number; text: string }>, () => Promise<{ status: number; text: string }>][] =
      [
        [
          () => s.patch(s.tok.carl, b.id, { name: 'x', note: '', updatedAt: b.updatedAt }),
          () => s.patch(s.tok.carl, unknown, { name: 'x', note: '', updatedAt: b.updatedAt }),
        ],
        [() => s.del(s.tok.carl, b.id), () => s.del(s.tok.carl, unknown)],
        [() => s.addCode(s.tok.carl, b.id, 'x', '1234'), () => s.addCode(s.tok.carl, unknown, 'x', '1234')],
        [() => s.reveal(s.tok.carl, b.id, c.id), () => s.reveal(s.tok.carl, unknown, unknownCode)],
        [() => s.reveal(s.tok.carl, b.id, c.id), () => s.reveal(s.tok.carl, b.id, unknownCode)],
        [() => s.delCode(s.tok.carl, b.id, c.id), () => s.delCode(s.tok.carl, unknown, unknownCode)],
      ];
    for (const [foreign, missing] of pairs) {
      const x = await foreign();
      const y = await missing();
      expect(x.status).toBe(404);
      expect(x.text).toBe(y.text);
    }
    // Bob (im Team) bekommt für einen unbekannten Code an Alices Basis dasselbe 404
    expect((await s.reveal(s.tok.bob, b.id, unknownCode)).status).toBe(404);
    expect((await s.reveal(s.tok.bob, b.id, c.id)).json).toEqual({ code: CODE_A });
  });

  it('[AK no_report] ohne gültige eigene Meldung 403 `no_report`, Token der Kommandozeile 403 `no_user`', async () => {
    const s = await setup();
    for (const r of [await s.list(s.tok.alice), await s.create(s.tok.alice), await s.reveal(s.tok.alice, '1', '1')]) {
      expect(r.status).toBe(403);
      expect(r.json).toMatchObject({ error: 'no_report' });
    }
    const cli = await s.h.call('GET', `/api/v1/bases?relay=${RELAY}&wipe=${WIPE}`, { auth: s.auth(s.h.cli) });
    expect(cli.json).toMatchObject({ error: 'no_user' });
    await s.report(s.tok.alice, ALICE, []);
    expect((await s.list(s.tok.alice)).status).toBe(200);
    s.h.time.t += 31 * DAY;
    expect((await s.list(s.tok.alice)).json).toMatchObject({ error: 'no_report' });
  });
});

describe('RCP-0055 Server: Klartext nur mit frischer Beziehung', () => {
  it('[AK frisch] Besitzer immer; Teammitglied frisch ja, nach 24 h nein (403 `stale_team`), nach Austritt nicht sichtbar', async () => {
    const s = await setup();
    await s.teams();
    const { b, c } = await s.aliceBase();
    expect((await s.reveal(s.tok.bob, b.id, c.id)).json).toEqual({ code: CODE_A });
    // 25 h später meldet nur Alice neu: Bob liest die Basis weiter (30 Tage), bekommt den Code aber nicht
    s.h.time.t += 25 * HOUR;
    await s.report(s.tok.alice, ALICE, [BOB]);
    const seen = await s.list(s.tok.bob);
    expect(seen.json!.bases[0]).toMatchObject({ name: 'Hauptbasis', writable: false });
    const stale = await s.reveal(s.tok.bob, b.id, c.id);
    expect(stale.status).toBe(403);
    expect(stale.json).toMatchObject({ error: 'stale_team' });
    expect(stale.json!.text).toContain('Alice');
    expect(stale.text).not.toContain(CODE_A);
    expect((await s.patch(s.tok.bob, b.id, { name: 'x', note: '', updatedAt: b.updatedAt })).json).toMatchObject({
      error: 'stale_team',
    });
    expect((await s.addCode(s.tok.bob, b.id, 'Neu', '4711')).json).toMatchObject({ error: 'stale_team' });
    // umgekehrt: nur Bob meldet neu, Alice nicht: ebenso nein (beide Meldungen höchstens 24 h)
    s.h.time.t += 25 * HOUR;
    await s.report(s.tok.bob, BOB, [ALICE]);
    expect((await s.reveal(s.tok.bob, b.id, c.id)).json).toMatchObject({ error: 'stale_team' });
    // Alice selbst braucht nur ihre eigene gültige Meldung (hier 25 h alt)
    expect((await s.reveal(s.tok.alice, b.id, c.id)).json).toEqual({ code: CODE_A });
    // beide frisch: wieder ja
    await s.report(s.tok.alice, ALICE, [BOB]);
    expect((await s.reveal(s.tok.bob, b.id, c.id)).json).toEqual({ code: CODE_A });
    // Bob verlässt das Team: sieht nichts mehr (404 wie unbekannt)
    await s.report(s.tok.bob, BOB, []);
    expect((await s.reveal(s.tok.bob, b.id, c.id)).status).toBe(404);
    expect((await s.list(s.tok.bob)).json!.bases).toEqual([]);
  });

  it('[AK Veto] meldet ein Drittes Mitglied jünger Bob nicht mehr (Kick), bekommt Bob keinen Code', async () => {
    const s = await setup();
    await s.report(s.tok.alice, ALICE, [BOB, DORA]);
    await s.report(s.tok.bob, BOB, [ALICE, DORA]);
    await s.report(s.tok.dora, DORA, [ALICE, BOB]);
    const { b, c } = await s.aliceBase();
    expect((await s.reveal(s.tok.bob, b.id, c.id)).json).toEqual({ code: CODE_A });
    s.h.time.t += 60_000;
    await s.report(s.tok.dora, DORA, [ALICE]);
    expect((await s.reveal(s.tok.bob, b.id, c.id)).status).toBe(404);
    expect((await s.reveal(s.tok.dora, b.id, c.id)).json).toEqual({ code: CODE_A });
  });
});

describe('RCP-0055 Server: Abruf-Protokoll und Grenzen der Abrufe', () => {
  it('[AK Protokoll] „zuletzt angezeigt von“ in der Liste, nur aus der eigenen Sicht; je Code die letzten 20', async () => {
    const s = await setup();
    await s.teams();
    const { b, c } = await s.aliceBase();
    s.h.time.t += 1000;
    await s.reveal(s.tok.bob, b.id, c.id);
    const t = s.h.time.t;
    expect((await s.list(s.tok.alice)).json!.bases[0].codes[0]).toMatchObject({ lastViewed: { by: 'Bob', at: t } });
    s.h.time.t += 1000;
    await s.reveal(s.tok.alice, b.id, c.id);
    expect((await s.list(s.tok.bob)).json!.bases[0].codes[0].lastViewed).toEqual({ by: 'Alice', at: s.h.time.t });
    expect((await s.list(s.tok.alice)).json!.bases[0].codes[0].lastViewed).toEqual({ by: 'self', at: s.h.time.t });
    for (let i = 0; i < 25; i++) await s.reveal(s.tok.bob, b.id, c.id);
    const views = s.h.db.select().from(apiBaseCodeViews).all();
    expect(views).toHaveLength(BASE_LIMITS.viewsPerCode);
    expect(JSON.stringify(views)).not.toContain(CODE_A);
  });

  it('[AK Grenzen] Abrufe je Nutzer und je Code und Nutzer eng begrenzt (429); der Besitzer bleibt frei, fremde IDs zählen nicht', async () => {
    const s = await setup({
      limits: { codeRevealsPerUser: { burst: 5, perSec: 5 / 600 }, codeRevealsPerCode: { burst: 2, perSec: 2 / 600 } },
    });
    await s.teams();
    const { b, c } = await s.aliceBase();
    const c2 = (await s.addCode(s.tok.alice, b.id, 'Turm', CODE_B)).json!.code;
    for (let i = 0; i < 2; i++) expect((await s.reveal(s.tok.bob, b.id, c.id)).status).toBe(200);
    const perCode = await s.reveal(s.tok.bob, b.id, c.id);
    expect(perCode.status).toBe(429);
    expect(perCode.json!.text).toContain('Code');
    expect(perCode.headers.get('retry-after')).toBeTruthy();
    // Nacharbeit: der Eimer gilt je Code und Nutzer; Bobs Abrufe sperren die Besitzerin nie
    expect((await s.reveal(s.tok.alice, b.id, c.id)).status).toBe(200);
    expect((await s.reveal(s.tok.alice, b.id, c.id)).status).toBe(200);
    // je Nutzer: Bob hat 3 von 5 verbraucht
    for (let i = 0; i < 2; i++) expect((await s.reveal(s.tok.bob, b.id, c2.id)).status).toBe(200);
    expect((await s.reveal(s.tok.bob, b.id, c2.id)).status).toBe(429);
    // Carls Versuche (404) verbrauchen keinen Eimer eines Codes
    for (let i = 0; i < 3; i++) expect((await s.reveal(s.tok.carl, b.id, c.id)).status).toBe(404);
    // auf Vorrat nach zehn Minuten wieder
    s.h.time.t += 10 * 60_000;
    expect((await s.reveal(s.tok.bob, b.id, c.id)).status).toBe(200);
  });

  it('[AK Protokoll Besitzer] die Besitzerin sieht auch Abrufe ehemaliger Teammitglieder (ohne Namen), andere nicht', async () => {
    const s = await setup();
    await s.teams();
    const { b, c } = await s.aliceBase();
    s.h.time.t += 1000;
    await s.reveal(s.tok.bob, b.id, c.id);
    const t = s.h.time.t;
    // Bob verlässt das Team: Alice sieht seinen Abruf weiter, ohne Namen
    await s.report(s.tok.bob, BOB, []);
    const seen = await s.list(s.tok.alice);
    expect(seen.json!.bases[0].codes[0].lastViewed).toEqual({ by: 'ehemaliges Teammitglied', at: t });
    expect(seen.text).not.toContain(BOB);
    expect(seen.text).not.toContain('Bob');
    // Dora tritt Alices Team bei: Bobs Abruf bleibt für sie offen
    await s.report(s.tok.alice, ALICE, [DORA]);
    await s.report(s.tok.dora, DORA, [ALICE]);
    expect((await s.list(s.tok.dora)).json!.bases[0].codes[0].lastViewed).toBeNull();
  });
});

describe('RCP-0055 Server: Schutz in der Datenbank', () => {
  it('[AK verschlüsselt] in Datenbank und WAL steht nie ein Code; Notiz nach dem Löschen auch nicht', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0055-'));
    const s = await setup({ dir });
    await s.teams();
    const { b, c } = await s.aliceBase();
    const second = (await s.addCode(s.tok.alice, b.id, 'Turm', CODE_B)).json!.code;
    await s.reveal(s.tok.bob, b.id, c.id);
    await s.patchCode(s.tok.alice, b.id, second.id, { label: 'Turm neu', code: '29384756' });
    expect(inFiles(dir, CODE_A)).toEqual([]);
    expect(inFiles(dir, CODE_B)).toEqual([]);
    expect(inFiles(dir, '29384756')).toEqual([]);
    const rows = s.h.db.select().from(apiBaseCodes).all();
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r.secret.length).toBe(12 + 16 + 8);
    // zwei Codes mit gleichem Wert haben verschiedene Geheimtexte (eigener Nonce)
    const twin = (await s.addCode(s.tok.alice, b.id, 'Zwilling', CODE_A)).json!.code;
    const secrets = s.h.db.select().from(apiBaseCodes).all();
    expect(
      secrets.find((r) => r.id === Number(twin.id))!.secret.equals(secrets.find((r) => r.id === Number(c.id))!.secret),
    ).toBe(false);
    // Geheimtext an eine andere Basis oder einen anderen Code gebunden: lässt sich nicht öffnen
    const row = secrets.find((r) => r.id === Number(c.id))!;
    const key = randomBytes(32);
    const sealed = sealCode(key, 5, 7, CODE_A);
    expect(openCode(key, 5, 7, sealed)).toBe(CODE_A);
    expect(openCode(key, 6, 7, sealed)).toBeUndefined();
    expect(openCode(key, 5, 8, sealed)).toBeUndefined();
    expect(openCode(randomBytes(32), 5, 7, sealed)).toBeUndefined();
    expect(row.secret.includes(Buffer.from(CODE_A))).toBe(false);
    // die Notiz steht (erlaubt) in der Datenbank; nach dem Löschen der Basis nirgends mehr, auch nicht im WAL
    expect(inFiles(dir, NOTE).length).toBeGreaterThan(0);
    expect((await s.del(s.tok.alice, b.id)).status).toBe(200);
    expect(s.h.db.select().from(apiBaseCodes).all()).toEqual([]);
    expect(s.h.db.select().from(apiBaseCodeViews).all()).toEqual([]);
    expect(inFiles(dir, NOTE)).toEqual([]);
  });

  it('[AK Schlüssel] ohne Schlüssel: Basen ja, Codes 503 ohne Absturz; falscher Schlüssel: nicht lesbar, Log ohne Wert', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0055-'));
    const db = openDb(path.join(dir, 'rc.sqlite'));
    const first = await setup({ db, dir, codeKey: randomBytes(32) });
    await first.teams();
    const { b, c } = await first.aliceBase();
    await first.h.close();
    // ohne Schlüssel (fehlende Datei bei gespeicherten Codes)
    const none = await setup({ db, dir, codeKey: null });
    await none.teams();
    const listed = await none.list(none.tok.bob);
    expect(listed.json).toMatchObject({
      bases: [{ name: 'Hauptbasis', codes: [{ label: 'Haupttor' }] }],
      codes: { readable: false },
    });
    const r = await none.reveal(none.tok.bob, b.id, c.id);
    expect(r.status).toBe(503);
    expect(r.json).toMatchObject({ error: 'codes_unavailable' });
    expect((await none.addCode(none.tok.alice, b.id, 'Neu', '4711')).json).toMatchObject({
      error: 'codes_unavailable',
    });
    // Bezeichnung ändern geht ohne Schlüssel, Löschen auch
    expect((await none.patchCode(none.tok.alice, b.id, c.id, { label: 'Tor' })).status).toBe(200);
    await none.h.close();
    // falscher Schlüssel
    const wrong = await setup({ db, dir, codeKey: randomBytes(32) });
    await wrong.teams();
    // Nacharbeit: beim Start probeweise geöffnet; passt der Schlüssel nicht, gibt es weder Lesen noch Anlegen
    expect(wrong.h.bases.keyState()).toBe('mismatch');
    expect((await wrong.list(wrong.tok.alice)).json!.codes.readable).toBe(false);
    expect((await wrong.addCode(wrong.tok.alice, b.id, 'Neu', '4711')).json).toMatchObject({
      error: 'codes_unavailable',
    });
    const w = await wrong.reveal(wrong.tok.alice, b.id, c.id);
    expect(w.status).toBe(503);
    expect(wrong.h.logs.some((l) => l.includes(`Türcode #${c.id} nicht entschlüsselbar`))).toBe(true);
    expect(wrong.h.logs.join('\n')).not.toContain(CODE_A);
  });

  it('[AK Schlüsseldatei] angelegt mit 0600, nie neu bei gespeicherten Codes, falsche Länge bleibt unangetastet', () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'rc-0055-'));
    const file = path.join(dir, 'codes.key');
    const missing = loadCodeKey(file, true);
    expect(missing).toEqual({ ok: false, reason: 'missing' });
    expect(existsSync(file)).toBe(false);
    const made = loadCodeKey(file, false);
    expect(made.ok && made.created && made.key.length === 32).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const again = loadCodeKey(file, true);
    expect(again.ok && !again.created && made.ok && again.key.equals(made.key)).toBe(true);
    writeFileSync(file, Buffer.alloc(10, 1));
    expect(loadCodeKey(file, true)).toEqual({ ok: false, reason: 'invalid' });
    expect(readFileSync(file)).toEqual(Buffer.alloc(10, 1));
  });
});

describe('RCP-0055 Server: Wipe, Sperre, eigene löschen', () => {
  it('[AK Wipe] Codes früherer Wipes erst nach zwei Meldungen über die Basen (60 s, größere Wipe-Zeit); Karte, Dritte, unvollständige Kennungen nie', async () => {
    const s = await setup();
    await s.teams();
    await s.aliceBase();
    const codes = () => s.h.db.select().from(apiBaseCodes).all().length;
    const mapGet = (t: string, wipe: string, more = '') =>
      s.h.call('GET', `/api/v1/map/items?relay=${RELAY}&wipe=${encodeURIComponent(wipe)}${more}`, { auth: s.auth(t) });
    // Bob fragt mit einer anderen Kennung: trifft Alices Codes nicht
    expect((await s.list(s.tok.bob, WIPE2)).json!.bases).toEqual([]);
    s.h.time.t += 2 * 60_000;
    expect((await s.list(s.tok.bob, WIPE2)).json!.bases).toEqual([]);
    expect(codes()).toBe(1);
    // unvollständige Kennungen (Seed, Wipe-Zeit 0) ändern nichts, auch über die Basen nicht
    for (const bad of ['0:3500:1799000000', '4243:3500:0']) {
      expect((await mapGet(s.tok.alice, bad)).status).toBe(200);
      await s.list(s.tok.alice, bad);
    }
    expect((await s.list(s.tok.bob)).json!.bases).toHaveLength(1);
    // Alice meldet über die Karte zweimal eine neue Kennung: die Karte löst kein Löschen aus
    expect((await mapGet(s.tok.alice, WIPE2)).status).toBe(200);
    s.h.time.t += 2 * 60_000;
    await mapGet(s.tok.alice, WIPE2);
    expect(codes()).toBe(1);
    // die Basen: erste Meldung zählt nur, eine zweite nach weniger als 60 s auch nicht
    await s.list(s.tok.alice, WIPE2);
    s.h.time.t += 30_000;
    await s.list(s.tok.alice, WIPE2);
    expect(codes()).toBe(1);
    // nur lesend (`peek`, Stand „letzter bekannter Wipe“ eines zweiten Geräts) zählt nicht
    s.h.time.t += 40_000;
    await s.h.call('GET', `/api/v1/bases?relay=${RELAY}&wipe=${encodeURIComponent(WIPE)}&peek=1`, {
      auth: s.auth(s.tok.alice),
    });
    expect(codes()).toBe(1);
    // zweite Meldung derselben Kennung mindestens 60 s nach der ersten: jetzt gehen die Codes des alten Wipes
    await s.list(s.tok.alice, WIPE2);
    expect(codes()).toBe(0);
    // die Basis selbst (Name, Notiz) bleibt bis 30 Tage nach dem Wechsel, unsichtbar
    expect(s.h.db.select().from(apiBases).all()).toHaveLength(1);
    expect((await s.list(s.tok.bob)).json!.bases).toEqual([]);
    s.h.time.t += 31 * DAY;
    await s.report(s.tok.alice, ALICE, [BOB]);
    await s.list(s.tok.alice, WIPE2);
    expect(s.h.db.select().from(apiBases).all()).toEqual([]);
  });

  it('[AK ältere Kennung] eine ältere Kennung setzt nichts zurück und blendet nichts Altes ein; kleinere Wipe-Zeit wird nie gelöscht', async () => {
    const s = await setup();
    await s.teams();
    // Alice teilte im alten Wipe; dann meldet sie den neuen und teilt dort
    const old = (await s.create(s.tok.alice, { name: 'Alt' }, WIPE)).json!.base;
    await s.addCode(s.tok.alice, old.id, 'Tor', CODE_A, WIPE);
    const newer = (await s.create(s.tok.alice, { name: 'Neu' }, WIPE2)).json!.base;
    await s.addCode(s.tok.alice, newer.id, 'Tor', CODE_B, WIPE2);
    // ein zweites Gerät fragt mit der älteren Kennung: die gemerkte bleibt WIPE2, die alte Basis kommt nicht zurück
    for (let i = 0; i < 2; i++) {
      await s.list(s.tok.alice, WIPE);
      s.h.time.t += 2 * 60_000;
    }
    expect((await s.list(s.tok.bob, WIPE)).json!.bases).toEqual([]);
    expect((await s.list(s.tok.bob, WIPE2)).json!.bases.map((x: { name: string }) => x.name)).toEqual(['Neu']);
    // im älteren Wipe legt sie nichts an (es wäre unsichtbar)
    expect((await s.create(s.tok.alice, { name: 'Alt 2' }, WIPE)).status).toBe(400);
    // die Codes des neueren Wipes bleiben immer; die des alten erst nach zwei Meldungen von WIPE2
    expect(s.h.db.select().from(apiBaseCodes).all()).toHaveLength(2);
    await s.list(s.tok.alice, WIPE2);
    expect(s.h.db.select({ baseId: apiBaseCodes.baseId }).from(apiBaseCodes).all()).toEqual([
      { baseId: Number(newer.id) },
    ]);
  });

  it('[AK Sperre] `user block` löscht die geteilten Codes des Nutzers; seine Basen sind für andere unsichtbar', async () => {
    const s = await setup();
    await s.teams();
    const { b } = await s.aliceBase();
    const bobs = (await s.create(s.tok.bob, { name: 'Bobs Turm' })).json!.base;
    await s.addCode(s.tok.bob, bobs.id, 'Tor', CODE_B);
    // Bob legt auch einen Code an Alices Basis an: der gehört zur Basis (Alice) und bleibt bei Bobs Sperre
    await s.addCode(s.tok.bob, b.id, 'Hintertür', '61728394');
    const r = s.h.users.block(ALICE);
    expect(r).toMatchObject({ codes: 2 });
    expect(s.h.db.select({ baseId: apiBaseCodes.baseId }).from(apiBaseCodes).all()).toEqual([
      { baseId: Number(bobs.id) },
    ]);
    expect((await s.list(s.tok.bob)).json!.bases.map((x: { name: string }) => x.name)).toEqual(['Bobs Turm']);
    s.h.users.unblock(ALICE);
    expect((await s.list(s.tok.bob)).json!.bases[0].codes).toEqual([]);
  });

  it('[AK eigene löschen] `DELETE /api/v1/me/bases` löscht alle eigenen Basen und Codes, nur die eigenen', async () => {
    const s = await setup();
    await s.teams();
    await s.aliceBase();
    const bobs = (await s.create(s.tok.bob, { name: 'Bobs Turm' })).json!.base;
    await s.addCode(s.tok.bob, bobs.id, 'Tor', CODE_B);
    const r = await s.h.call('DELETE', '/api/v1/me/bases', { auth: s.auth(s.tok.alice) });
    expect(r.json).toEqual({ result: 'deleted', bases: 1, codes: 1 });
    expect((await s.list(s.tok.bob)).json!.bases.map((x: { name: string }) => x.name)).toEqual(['Bobs Turm']);
  });
});

describe('RCP-0055 Server: Eingaben, Grenzen, Log', () => {
  it('[AK Grenzen] wie in der App: 20 Basen, 12 Codes, 4 bis 8 Ziffern, Längen; Name je Besitzer eindeutig', async () => {
    expect(BASE_LIMITS).toMatchObject({
      name: BASE_NAME_MAX,
      note: BASE_NOTE_MAX,
      label: CODE_LABEL_MAX,
      codeMin: CODE_MIN,
      codeMax: CODE_MAX,
      perWipe: BASES_MAX,
      codesPerBase: CODES_MAX,
    });
    const s = await setup();
    await s.teams();
    const b = (await s.create(s.tok.alice)).json!.base;
    expect((await s.create(s.tok.alice, { name: 'HAUPTBASIS' })).json).toMatchObject({ error: 'name_taken' });
    expect((await s.create(s.tok.bob, { name: 'Hauptbasis' })).status).toBe(201);
    for (const bad of ['123', '123456789', '12a4', 12345]) {
      const r = await s.addCode(s.tok.alice, b.id, 'x', bad as string);
      expect(r.status).toBe(400);
      expect(r.text).not.toContain(String(bad));
    }
    expect((await s.create(s.tok.alice, { name: 'x'.repeat(41) })).status).toBe(400);
    expect((await s.create(s.tok.alice, { name: 'Lang', note: 'n'.repeat(2001) })).status).toBe(400);
    expect((await s.create(s.tok.alice, { name: 'Notiz voll', note: 'ä'.repeat(2000) })).status).toBe(201);
    for (let i = 0; i < 12; i++)
      expect((await s.addCode(s.tok.alice, b.id, `Tür ${i}`, `${1000 + i}`)).status).toBe(201);
    expect((await s.addCode(s.tok.alice, b.id, 'zu viel', '9999')).json).toMatchObject({ error: 'too_many' });
    for (let i = 0; i < 18; i++) expect((await s.create(s.tok.alice, { name: `B${i}` })).status).toBe(201);
    expect((await s.create(s.tok.alice, { name: 'eine mehr' })).json).toMatchObject({ error: 'too_many' });
    // Stand beim Ändern
    const old = await s.patch(s.tok.alice, b.id, { name: 'Neu', note: '', updatedAt: b.updatedAt - 1 });
    expect(old.status).toBe(409);
    expect(old.json).toMatchObject({ error: 'changed', base: { name: 'Hauptbasis' } });
  });

  it('[AK Marker] verknüpft nur sichtbare geteilte Marker; ein unsichtbarer bleibt beim Ändern ohne Angabe stehen', async () => {
    const s = await setup();
    await s.teams();
    const marker = await s.h.call('POST', '/api/v1/map/items', {
      auth: s.auth(s.tok.alice),
      body: { relay: RELAY, wipe: WIPE, kind: 'marker', name: 'Tor', color: 'red', icon: 'home', x: 100, y: 100 },
    });
    const mid = marker.json!.item.id;
    const carls = await s.h.call('POST', '/api/v1/map/items', {
      auth: s.auth(s.tok.carl),
      body: { relay: RELAY, wipe: WIPE, kind: 'marker', name: 'Carl', color: 'red', icon: 'home', x: 100, y: 100 },
    });
    expect((await s.create(s.tok.alice, { markerId: carls.json!.item.id })).status).toBe(400);
    const b = (await s.create(s.tok.alice, { markerId: mid })).json!.base;
    expect(b.markerId).toBe(mid);
    expect((await s.list(s.tok.bob)).json!.bases[0].markerId).toBe(mid);
    const changed = await s.patch(s.tok.bob, b.id, { name: 'Umbenannt', note: '', updatedAt: b.updatedAt });
    expect(changed.json!.base).toMatchObject({ name: 'Umbenannt', markerId: mid, updatedBy: 'self' });
  });

  it('[AK Log] kein Code, keine Notiz, kein Name einer Basis im Log; nur Nummern', async () => {
    const s = await setup();
    await s.teams();
    const { b, c } = await s.aliceBase();
    await s.reveal(s.tok.bob, b.id, c.id);
    await s.patchCode(s.tok.alice, b.id, c.id, { label: 'Tor', code: CODE_B });
    await s.reveal(s.tok.alice, b.id, c.id);
    await s.patch(s.tok.alice, b.id, { name: 'Umbenannt', note: `${NOTE}-2`, updatedAt: b.updatedAt });
    await s.addCode(s.tok.alice, b.id, 'falsch', '12');
    await s.delCode(s.tok.alice, b.id, c.id);
    await s.del(s.tok.alice, b.id);
    const text = s.h.logs.join('\n');
    for (const secret of [CODE_A, CODE_B, NOTE, 'Hauptbasis', 'Umbenannt', 'Haupttor', ALICE, BOB, RELAY]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toContain(`Türcode #${c.id} (Basis #${b.id}) abgerufen`);
    expect(text).toMatch(/Nutzer #\d+ \(Gerät #\d+\): Basis #\d+ gelöscht/);
  });
});
