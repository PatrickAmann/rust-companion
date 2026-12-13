// RCP-0053: Piscord trackt nicht mehr (`!rust track`/`untrack`/`bm` antworten nur mit einem festen Satz). Ältere
// Tests, die Einträge als Vorbereitung über diese Befehle anlegten, legen sie hiermit so an, wie es jetzt die App
// über die API tut: als Nutzer des Haupt-Accounts auf dem aktiven Server. Die Syntax der früheren Befehle bleibt,
// damit die Tests lesbar bleiben (Listennummern aus dem letzten Abruf, Namen, BM-IDs, Gruppe in "…").
import { and, eq } from 'drizzle-orm';
import type { App } from '../../packages/core/src/app.js';
import type { Db } from '../../packages/core/src/db/index.js';
import { bmServers, bmTracked } from '../../packages/core/src/db/schema.js';
import { neutral } from '../../packages/core/src/rustplus/ports.js';

function split(args: string): { ref: string; group: string } {
  const text = args.trim();
  const quoted = /^"([^"]*)"\s*(.*)$/s.exec(text);
  const [ref, rest] = quoted
    ? [quoted[1]!.trim(), quoted[2]!.trim()]
    : [text.split(/\s+/)[0] ?? '', text.split(/\s+/).slice(1).join(' ')];
  const g = /^"([^"]*)"$/.exec(rest);
  return { ref, group: g ? g[1]!.trim() : rest };
}

/**
 * Trackt wie früher `!rust track <args>` und liefert die Antwort des Kerns. Listennummern und Namen gelten für die
 * Online-Liste des letzten Abrufs (ohne Anfrage an Battlemetrics, wie früher); BM-IDs ab 100000 und Adressen gehen über
 * die Trackerliste des Haupt-Accounts (mit `player()`, wie früher).
 */
export async function trackAsApp(db: Db, app: App, args: string): Promise<string> {
  const scope = app.tracker.mainScope('cli');
  if (!scope) return 'kein Server gekoppelt';
  const { ref, group } = split(args);
  const list = app.tracker.servers.last(scope.relayId)?.players ?? [];
  let hit: { id: string; name: string } | undefined;
  if (/^\d+$/.test(ref) && Number(ref) < 100_000) {
    hit = list[Number(ref) - 1];
    if (!hit) return 'nicht gefunden';
  } else if (!/^\d+$/.test(ref) && !/battlemetrics\.com\/players\//.test(ref)) {
    const w = ref.toLowerCase();
    const exact = list.filter((p) => p.name.toLowerCase() === w);
    const hits = exact.length > 0 ? exact : list.filter((p) => p.name.toLowerCase().includes(w));
    if (hits.length !== 1) return hits.length === 0 ? 'nicht gefunden' : 'mehrdeutig';
    hit = hits[0];
  }
  if (!hit) {
    const r = await app.tracker.scoped(scope).track(ref, group);
    return r.text;
  }
  const wanted = neutral(group || 'Allgemein', 32) || 'Allgemein';
  const groupKey = wanted.toLowerCase();
  const visible = app.tracker.scoped(scope).state().groups;
  const groupName = visible.find((g) => g.key === groupKey)?.name ?? wanted;
  if (visible.find((g) => g.key === groupKey)?.members.some((m) => m.id === hit.id)) {
    return `schon getrackt: ${hit.name} (${groupName})`;
  }
  db.insert(bmTracked)
    .values({
      bmPlayerId: hit.id,
      groupKey,
      groupName,
      name: hit.name,
      lastSeen: null,
      ownerId: scope.owner,
      relayId: scope.relayId,
      origin: 'cli',
    })
    .run();
  return `getrackt: ${hit.name} (Gruppe ${groupName})`;
}

/** Entfernt wie die App (`DELETE /tracker/<id>`): alle sichtbaren Einträge des Spielers */
export function untrackAsApp(app: App, playerId: string): string {
  const scope = app.tracker.mainScope('cli');
  if (!scope) return 'kein Server gekoppelt';
  return app.tracker.scoped(scope).untrack(playerId).text;
}

/** Setzt die Zuordnung des Rust-Servers wie die App (`PUT /servers/<relay>/bm`) */
export async function mapAsApp(app: App, relayId: string, bmId: string): Promise<string> {
  const r = await app.tracker.servers.setMapping(relayId, bmId);
  return r.code === 'mapped' ? `zugeordnet: ${r.name} (ID ${r.bmId})` : r.text;
}

/** Einträge im Datenbestand (für Prüfungen) */
export function trackedRows(db: Db, relayId?: string) {
  return relayId === undefined
    ? db.select().from(bmTracked).all()
    : db.select().from(bmTracked).where(eq(bmTracked.relayId, relayId)).all();
}

/** Zuordnung eines Rust-Servers im Datenbestand */
export function mappingRow(db: Db, relayId: string) {
  return db
    .select()
    .from(bmServers)
    .where(and(eq(bmServers.relayId, relayId)))
    .get();
}
