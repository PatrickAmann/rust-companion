// RCP-0054, Serverseite: im Team geteilte Marker und Zonen der Karte. Echte API und echte Team-Beziehung an 127.0.0.1,
// Steam im Speicher. Alice und Bob sind im Team, Carl spielt auf demselben Server in einem anderen Team.
import { afterEach, describe, expect, it } from 'vitest';
import { apiMapItems } from '../packages/core/src/db/schema.js';
import {
  MAP_COLORS,
  MAP_ICONS,
  MAP_KINDS,
  MAP_LIMITS,
  MAP_OLD_WIPE_MS,
  MAP_IDLE_MS,
} from '../apps/bot/src/mapitems.js';
import {
  ITEM_COLORS,
  ITEM_ICONS,
  ITEM_KINDS,
  ITEMS_MAX,
  NAME_MAX,
  NOTE_MAX,
  RADIUS_MAX,
  RADIUS_MIN,
  SIDE_MIN,
} from '../apps/desktop/src/shared/mapitems.js';
import { ALICE, BOB, CARL, DORA, harness, RELAY, signIn } from './helpers/companion-login.js';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WIPE = '4242:3500:1796000000';
const WIPE2 = '4243:3500:1798000000';
/** Nacharbeit RCP-0055: eine ältere Kennung ändert die gemerkte nicht (Abfragen damit sehen nur ihre Einträge) */
const WIPE0 = '4241:3500:1794000000';
const LIMITS = {
  perToken: { burst: 100_000, perSec: 1000 },
  writesPerToken: { burst: 100_000, perSec: 1000 },
  teamReportsPerUser: { burst: 100_000, perSec: 1000 },
  mapWritesPerUser: { burst: 100_000, perSec: 1000 },
};
const MARKER = {
  kind: 'marker',
  name: 'Basis',
  note: 'Airlock Nord, Code beim Leader',
  color: 'red',
  icon: 'home',
  x: 1200,
  y: 900,
};
const NAMES: Record<string, string> = { [ALICE]: 'Alice', [BOB]: 'Bob', [CARL]: 'Carl', [DORA]: 'Dora' };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const c of closers.splice(0)) await c();
});

async function setup(o: { limits?: object } = {}) {
  const h = await harness({ limits: { ...LIMITS, ...o.limits } });
  closers.push(() => h.close());
  const tok = {
    alice: await signIn(h, ALICE),
    bob: await signIn(h, BOB),
    carl: await signIn(h, CARL),
    dora: await signIn(h, DORA),
  };
  const auth = (t: string) => `Bearer ${t}`;
  /** Team-Meldung: `who` meldet sich und `members` für `relay` */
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
  const q = (relay = RELAY, wipe = WIPE, more = '') =>
    `?relay=${encodeURIComponent(relay)}&wipe=${encodeURIComponent(wipe)}${more}`;
  const list = (t: string, relay = RELAY, wipe = WIPE, rev?: string) =>
    h.call('GET', `/api/v1/map/items${q(relay, wipe, rev ? `&rev=${rev}` : '')}`, { auth: auth(t) });
  const create = (t: string, body: Record<string, unknown> = MARKER, relay = RELAY, wipe = WIPE) =>
    h.call('POST', '/api/v1/map/items', { auth: auth(t), body: { relay, wipe, ...body } });
  const patch = (t: string, id: string, body: Record<string, unknown>, relay = RELAY, wipe = WIPE) =>
    h.call('PATCH', `/api/v1/map/items/${id}${q(relay, wipe)}`, { auth: auth(t), body });
  const del = (t: string, id: string, updatedAt?: number, relay = RELAY, wipe = WIPE) =>
    h.call(
      'DELETE',
      `/api/v1/map/items/${id}${q(relay, wipe, updatedAt === undefined ? '' : `&updatedAt=${updatedAt}`)}`,
      {
        auth: auth(t),
      },
    );
  /** Alice und Bob im Team, Carl und Dora im anderen */
  const teams = async () => {
    await report(tok.alice, ALICE, [BOB]);
    await report(tok.bob, BOB, [ALICE]);
    await report(tok.carl, CARL, [DORA]);
    await report(tok.dora, DORA, [CARL]);
  };
  return { h, tok, auth, report, list, create, patch, del, teams };
}

const names = (r: { json: Record<string, unknown> | null }) =>
  (r.json!.items as { name: string; owner: string }[]).map((i) => `${i.name}/${i.owner}`);

describe('RCP-0054 Server: Sichtbarkeit', () => {
  it('[AK Sichtbar] eigene und die des Teams; anderes Team nie; nach Austritt nicht mehr; anderer Server und Wipe nie', async () => {
    const s = await setup();
    await s.teams();
    const a = await s.create(s.tok.alice);
    expect(a.status).toBe(201);
    expect(a.json).toMatchObject({ result: 'created', item: { name: 'Basis', owner: 'self', writable: true } });
    expect(a.json!.item.id).toMatch(/^\d+$/);
    expect(a.json!.item).not.toHaveProperty('ownerId');
    expect((await s.create(s.tok.bob, { ...MARKER, name: 'Bobs Turm' })).status).toBe(201);
    expect((await s.create(s.tok.carl, { ...MARKER, name: 'Carls Lager' })).status).toBe(201);

    expect(names(await s.list(s.tok.alice))).toEqual(['Basis/self', 'Bobs Turm/Bob']);
    expect(names(await s.list(s.tok.bob))).toEqual(['Basis/Alice', 'Bobs Turm/self']);
    expect(names(await s.list(s.tok.carl))).toEqual(['Carls Lager/self']);
    expect(names(await s.list(s.tok.dora))).toEqual(['Carls Lager/Carl']);
    const full = await s.list(s.tok.bob);
    expect(full.json).toMatchObject({ unchanged: false, own: { count: 1, max: 200 } });
    expect(full.json!.items[0]).toMatchObject({ note: MARKER.note, updatedBy: 'Alice', writable: true });

    // anderer Wipe, anderer Rust-Server: nie
    expect(names(await s.list(s.tok.bob, RELAY, WIPE0))).toEqual([]);
    await s.report(s.tok.bob, BOB, [ALICE], 'relay-zwei');
    await s.report(s.tok.alice, ALICE, [BOB], 'relay-zwei');
    expect(names(await s.list(s.tok.bob, 'relay-zwei'))).toEqual([]);

    // Bob verlässt das Team (meldet Alice nicht mehr): beide sehen nur noch ihre eigenen
    await s.report(s.tok.bob, BOB, []);
    expect(names(await s.list(s.tok.alice))).toEqual(['Basis/self']);
    expect(names(await s.list(s.tok.bob))).toEqual(['Bobs Turm/self']);
    // Bob tritt Carls Team bei: Carl und Dora sehen ihn, gegenseitig (Veto: Dora meldet Bob nicht, also nur Carl? Carl
    // muss Bob melden, Dora auch, sonst verhindert Doras jüngere Meldung ohne Bob die Beziehung)
    await s.report(s.tok.carl, CARL, [DORA, BOB]);
    await s.report(s.tok.dora, DORA, [CARL, BOB]);
    await s.report(s.tok.bob, BOB, [CARL, DORA]);
    expect(names(await s.list(s.tok.carl))).toEqual(['Bobs Turm/Bob', 'Carls Lager/self']);
  });

  it('[AK no_report] ohne gültige eigene Meldung 403; Token der Kommandozeile 403 `no_user`; Meldung älter 30 Tage', async () => {
    const s = await setup();
    for (const r of [await s.list(s.tok.alice), await s.create(s.tok.alice)]) {
      expect(r.status).toBe(403);
      expect(r.json).toMatchObject({ error: 'no_report' });
    }
    await s.report(s.tok.alice, ALICE, []);
    expect((await s.list(s.tok.alice)).status).toBe(200);
    s.h.time.t += 31 * DAY;
    expect((await s.list(s.tok.alice)).json).toMatchObject({ error: 'no_report' });
    const cli = await s.h.call('GET', `/api/v1/map/items?relay=${RELAY}&wipe=${WIPE}`, { auth: s.auth(s.h.cli) });
    expect(cli.status).toBe(403);
    expect(cli.json).toMatchObject({ error: 'no_user' });
  });

  it('[AK Sperre] `user block` blendet die Einträge des Nutzers für andere aus; `unblock` zeigt sie wieder', async () => {
    const s = await setup();
    await s.teams();
    await s.create(s.tok.alice);
    expect(names(await s.list(s.tok.bob))).toEqual(['Basis/Alice']);
    s.h.users.block(ALICE);
    expect(names(await s.list(s.tok.bob))).toEqual([]);
    expect(s.h.db.select().from(apiMapItems).all()).toHaveLength(1);
    s.h.users.unblock(ALICE);
    expect(names(await s.list(s.tok.bob))).toEqual(['Basis/Alice']);
  });
});

describe('RCP-0054 Server: Ändern und Löschen', () => {
  it('[AK Ändern] wer sieht, ändert; fremde nur mit frischer Beziehung (409 `stale_team`), eigene immer', async () => {
    const s = await setup();
    await s.teams();
    const a = (await s.create(s.tok.alice)).json!.item;
    const b = (await s.create(s.tok.bob, { ...MARKER, name: 'Bobs Turm' })).json!.item;
    const r = await s.patch(s.tok.bob, a.id, { ...MARKER, name: 'Hauptbasis', updatedAt: a.updatedAt });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({
      result: 'updated',
      item: { name: 'Hauptbasis', owner: 'Alice', updatedBy: 'self' },
    });
    expect((await s.list(s.tok.alice)).json!.items[0]).toMatchObject({ name: 'Hauptbasis', updatedBy: 'Bob' });

    // 25 h später meldet nur Alice neu: Bob liest weiter (30 Tage), ändert Alices Einträge aber nicht mehr
    s.h.time.t += 25 * HOUR;
    await s.report(s.tok.alice, ALICE, [BOB]);
    const seen = await s.list(s.tok.bob);
    expect(names(seen)).toEqual(['Hauptbasis/Alice', 'Bobs Turm/self']);
    expect(seen.json!.items.map((i: { writable: boolean }) => i.writable)).toEqual([false, true]);
    const current = seen.json!.items[0];
    const stale = await s.patch(s.tok.bob, current.id, { ...MARKER, name: 'x', updatedAt: current.updatedAt });
    expect(stale.status).toBe(409);
    expect(stale.json).toMatchObject({ error: 'stale_team' });
    expect(stale.json!.text).toContain('gehört Alice');
    expect((await s.del(s.tok.bob, current.id, current.updatedAt)).json).toMatchObject({ error: 'stale_team' });
    // eigene immer, auch mit 25 h alter eigener Meldung
    expect((await s.patch(s.tok.bob, b.id, { ...MARKER, name: 'Turm 2', updatedAt: b.updatedAt })).status).toBe(200);
    // Alice ändert ihren eigenen Eintrag weiter
    expect(
      (await s.patch(s.tok.alice, current.id, { ...MARKER, name: 'Neu', updatedAt: current.updatedAt })).status,
    ).toBe(200);
  });

  it('[AK changed] veralteter Stand: 409 `changed` mit dem aktuellen Eintrag; Löschen ebenso', async () => {
    const s = await setup();
    await s.teams();
    const a = (await s.create(s.tok.alice)).json!.item;
    const first = await s.patch(s.tok.bob, a.id, { ...MARKER, name: 'Bob war hier', updatedAt: a.updatedAt });
    expect(first.status).toBe(200);
    const late = await s.patch(s.tok.alice, a.id, { ...MARKER, name: 'Alice zu spät', updatedAt: a.updatedAt });
    expect(late.status).toBe(409);
    expect(late.json).toMatchObject({ error: 'changed', item: { id: a.id, name: 'Bob war hier', updatedBy: 'Bob' } });
    expect((await s.del(s.tok.alice, a.id, a.updatedAt)).json).toMatchObject({ error: 'changed' });
    // PATCH ohne Stand: abgelehnt
    expect((await s.patch(s.tok.alice, a.id, { ...MARKER })).status).toBe(400);
    const ok = await s.del(s.tok.alice, a.id, first.json!.item.updatedAt);
    expect(ok.json).toEqual({ result: 'deleted', id: a.id });
    expect(names(await s.list(s.tok.bob))).toEqual([]);
  });

  it('[AK kein Orakel] fremde und unbekannte IDs antworten gleich; `rev` nur aus der eigenen Sicht', async () => {
    const s = await setup();
    await s.teams();
    const before = await s.list(s.tok.carl);
    const a = (await s.create(s.tok.alice)).json!.item;
    const fremd = await s.patch(s.tok.carl, a.id, { ...MARKER, updatedAt: a.updatedAt });
    const unbekannt = await s.patch(s.tok.carl, '987654', { ...MARKER, updatedAt: a.updatedAt });
    expect(fremd.status).toBe(404);
    expect(fremd.text).toBe(unbekannt.text);
    expect((await s.del(s.tok.carl, a.id)).text).toBe((await s.del(s.tok.carl, '987654')).text);
    // anderer Wipe für denselben Eintrag: auch für Alice selbst wie unbekannt
    expect((await s.del(s.tok.alice, a.id, undefined, RELAY, WIPE0)).text).toBe(unbekannt.text);
    // Carls Marke ändert sich durch Alices Einträge nicht, Bobs schon
    expect((await s.list(s.tok.carl, RELAY, WIPE, before.json!.rev)).json).toEqual({
      rev: before.json!.rev,
      unchanged: true,
    });
    const bob = await s.list(s.tok.bob);
    expect((await s.list(s.tok.bob, RELAY, WIPE, bob.json!.rev)).json).toMatchObject({ unchanged: true });
    await s.patch(s.tok.alice, a.id, { ...MARKER, name: 'anders', updatedAt: a.updatedAt });
    const after = await s.list(s.tok.bob, RELAY, WIPE, bob.json!.rev);
    expect(after.json).toMatchObject({ unchanged: false });
    expect(after.json!.rev).not.toBe(bob.json!.rev);
    expect((await s.list(s.tok.carl, RELAY, WIPE, before.json!.rev)).json!.unchanged).toBe(true);
    // eine leere Sicht hat für jeden dieselbe Marke (nichts darin unterscheidet Nutzer)
    expect(before.json!.rev).toBe((await s.list(s.tok.dora)).json!.rev);
  });
});

describe('RCP-0054 Server: Grenzen und Prüfungen', () => {
  it('[AK Prüfung] Werte außerhalb werden abgelehnt, nicht gekürzt; wie die App', async () => {
    // dieselben Grenzen und dieselbe Auswahl wie `apps/desktop/src/shared/mapitems.ts`
    expect(MAP_LIMITS).toMatchObject({
      name: NAME_MAX,
      note: NOTE_MAX,
      radiusMin: RADIUS_MIN,
      radiusMax: RADIUS_MAX,
      sideMin: SIDE_MIN,
      perWipe: ITEMS_MAX,
    });
    expect([...MAP_COLORS].sort()).toEqual(Object.keys(ITEM_COLORS).sort());
    expect([...MAP_ICONS]).toEqual([...ITEM_ICONS]);
    expect([...MAP_KINDS]).toEqual([...ITEM_KINDS]);

    const s = await setup();
    await s.teams();
    const bad = async (body: Record<string, unknown>, wipe = WIPE) => {
      const r = await s.create(s.tok.alice, body, RELAY, wipe);
      expect(r.status, JSON.stringify(body)).toBe(400);
      return r.json!.text as string;
    };
    expect(await bad({ ...MARKER, name: 'x'.repeat(NAME_MAX + 1) })).toContain('höchstens 40');
    expect(await bad({ ...MARKER, note: 'x'.repeat(NOTE_MAX + 1) })).toContain('höchstens 300');
    await bad({ ...MARKER, name: '   ' });
    await bad({ ...MARKER, color: '#ff0000' });
    await bad({ ...MARKER, icon: 'bomb' });
    await bad({ ...MARKER, kind: 'polygon' });
    await bad({ ...MARKER, x: 3501 });
    await bad({ ...MARKER, y: -1 });
    await bad({ ...MARKER, x: '12' });
    await bad({ ...MARKER, radius: 50 });
    await bad({ ...MARKER, kind: 'circle', radius: RADIUS_MIN - 1 });
    await bad({ ...MARKER, kind: 'circle', radius: RADIUS_MAX + 1 });
    await bad({ ...MARKER, kind: 'rect', x2: MARKER.x + 5, y2: MARKER.y + 50 });
    await bad({ ...MARKER, kind: 'rect', x2: 4000, y2: 1000 });
    await bad(MARKER, 'kein-wipe');
    await bad(MARKER, '1:0:5');
    expect(
      (await s.h.call('POST', '/api/v1/map/items', { auth: s.auth(s.tok.alice), body: { ...MARKER, wipe: WIPE } }))
        .status,
    ).toBe(400);
    // Leerraum und Steuerzeichen werden bereinigt (kein Kürzen), Grenzen gelten danach
    const ok = await s.create(s.tok.alice, { ...MARKER, name: '  Ba\tsis  ', kind: 'rect', x2: 1000, y2: 1000 });
    expect(ok.json!.item).toMatchObject({ name: 'Ba sis', kind: 'rect', x: 1000, x2: 1200, y: 900, y2: 1000 });
    // die Art bleibt
    const changed = await s.patch(s.tok.alice, ok.json!.item.id, {
      ...MARKER,
      updatedAt: ok.json!.item.updatedAt,
    });
    expect(changed.status).toBe(400);
  });

  it('[AK Grenzen] 200 je Nutzer, Server und Wipe; 3 Rust-Server; 600 insgesamt; Änderungen je Nutzer begrenzt', async () => {
    const s = await setup();
    await s.teams();
    const aliceId = s.h.users.bySteamId(ALICE)!.id;
    const fill = (n: number, relay: string, wipe: string) => {
      for (let i = 0; i < n; i++) {
        s.h.db
          .insert(apiMapItems)
          .values({
            ownerId: aliceId,
            relayId: relay,
            wipe,
            kind: 'marker',
            name: `M${i}`,
            color: 'red',
            icon: 'pin',
            x: 10,
            y: 10,
            createdAt: s.h.time.t,
            updatedAt: s.h.time.t,
            updatedBy: aliceId,
          })
          .run();
      }
    };
    fill(199, RELAY, WIPE);
    expect((await s.create(s.tok.alice)).status).toBe(201);
    const full = await s.create(s.tok.alice);
    expect(full.status).toBe(409);
    expect(full.json).toMatchObject({ error: 'too_many' });
    // Bob hat seine eigene Grenze
    expect((await s.create(s.tok.bob)).status).toBe(201);
    // drei Server mit eigenen Einträgen, ein vierter nicht
    for (const relay of ['relay-zwei', 'relay-drei', 'relay-vier']) await s.report(s.tok.alice, ALICE, [BOB], relay);
    fill(1, 'relay-zwei', WIPE);
    fill(1, 'relay-drei', WIPE);
    const fourth = await s.create(s.tok.alice, MARKER, 'relay-vier');
    expect(fourth.status).toBe(409);
    expect(fourth.json).toMatchObject({ error: 'too_many_servers' });
    // insgesamt 600 (auch über frühere Wipes)
    fill(198, 'relay-zwei', WIPE2);
    fill(200, 'relay-drei', WIPE2);
    const total = await s.create(s.tok.alice, MARKER, 'relay-zwei');
    expect(total.status).toBe(409);
    expect(total.json!.text).toContain('600');

    // Änderungen je Nutzer: eigener Eimer
    const t = await setup({ limits: { mapWritesPerUser: { burst: 2, perSec: 0.001 } } });
    await t.teams();
    expect((await t.create(t.tok.alice)).status).toBe(201);
    expect((await t.create(t.tok.alice)).status).toBe(201);
    const limited = await t.create(t.tok.alice);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toMatch(/^\d+$/);
    expect((await t.list(t.tok.alice)).status).toBe(200);
  });
});

describe('RCP-0054 Server: Wipe', () => {
  it('[AK Wipe] frühere Wipes je Besitzer nicht mehr ausgeliefert, nach 30 Tagen gelöscht; eine falsche Kennung trifft nur die eigenen', async () => {
    const s = await setup();
    await s.teams();
    await s.create(s.tok.alice);
    await s.create(s.tok.bob, { ...MARKER, name: 'Bobs Turm' });
    // Alice meldet als Erste den neuen Wipe (erlaubt, auch ohne dass ihn je ein anderer gemeldet hat)
    expect(names(await s.list(s.tok.alice, RELAY, WIPE2))).toEqual([]);
    expect((await s.create(s.tok.alice, { ...MARKER, name: 'Neu' }, RELAY, WIPE2)).status).toBe(201);
    // Bob ist noch im alten Wipe: Alices alter Eintrag gilt für sie nicht mehr und wird nicht ausgeliefert
    expect(names(await s.list(s.tok.bob, RELAY, WIPE))).toEqual(['Bobs Turm/self']);
    // Carl (anderes Team) mit falscher Kennung ändert an all dem nichts
    await s.list(s.tok.carl, RELAY, '1:3500:1');
    s.h.time.t += MAP_OLD_WIPE_MS + HOUR;
    await s.report(s.tok.alice, ALICE, [BOB]);
    await s.report(s.tok.bob, BOB, [ALICE]);
    s.h.map.cleanup(true);
    const rows = s.h.db.select().from(apiMapItems).all();
    expect(rows.map((r) => `${r.name}:${r.wipe === WIPE ? 'alt' : 'neu'}`).sort()).toEqual([
      'Bobs Turm:alt',
      'Neu:neu',
    ]);
    // Bob wechselt in den neuen Wipe: Alices neuer Eintrag ja, sein alter gilt jetzt als früherer Wipe
    expect(names(await s.list(s.tok.bob, RELAY, WIPE2))).toEqual(['Neu/Alice']);
    // lange nicht abgerufen: weg
    s.h.time.t += MAP_IDLE_MS + HOUR;
    s.h.map.cleanup(true);
    expect(s.h.db.select().from(apiMapItems).all()).toEqual([]);
  });

  it('[AK Log] Namen und Notizen nie im Log, Nutzer nur als Nummer', async () => {
    const s = await setup();
    await s.teams();
    const a = (await s.create(s.tok.alice)).json!.item;
    await s.patch(s.tok.bob, a.id, { ...MARKER, name: 'Geheimbasis', note: 'Notiz zwei', updatedAt: a.updatedAt });
    const log = s.h.logs.join('\n');
    expect(log).toMatch(/Nutzer #\d+ \(Gerät #\d+\): Karteneintrag #\d+ angelegt/);
    expect(log).toMatch(/Karteneintrag #\d+ geändert/);
    for (const secret of ['Basis', 'Airlock', 'Geheimbasis', 'Notiz zwei', RELAY, ALICE, BOB]) {
      expect(log).not.toContain(secret);
    }
  });
});
