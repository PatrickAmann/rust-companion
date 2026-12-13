// Geteilte Basen und Türcodes am unechten Companion-Server (RCP-0055, nur Probe-Modus): im Speicher, mit denselben
// Antworten wie der echte Server (nicht gefunden, nur lesen, Name vergeben, zu viele). Dresh (Bot) teilt eine Basis mit
// zwei Probe-Codes; sie ist mit seinem geteilten Marker verknüpft. Die Codes hier sind erfundene Probe-Werte; der
// unechte Server ist der einzige Ort, an dem sie stehen (wie beim echten Server dessen Datenbank).
import { CompanionError, type CompanionAccountApi, type CompanionBase } from './companion-api.js';

const HOUR_MS = 3_600_000;
/** Erfundene Codes der Probe-Basis von Dresh */
export const FAKE_SHARED_CODES = { gate: '2468', tower: '1357' };

interface Row {
  id: number;
  owner: string;
  relay: string;
  wipe: string;
  name: string;
  note: string;
  markerId: number | null;
  createdAt: number;
  updatedAt: number;
  updatedBy: string;
  codes: {
    id: number;
    label: string;
    value: string;
    createdAt: number;
    updatedAt: number;
    updatedBy: string;
    views: { by: string; at: number }[];
  }[];
}

/** Sicht eines Nutzers: wer fragt und wessen Basen er sieht */
export interface FakeDepotScope {
  steamId: string;
  visible: Set<string>;
}

type DepotApi = Required<
  Pick<
    CompanionAccountApi,
    | 'baseList'
    | 'createBase'
    | 'updateBase'
    | 'deleteBase'
    | 'createCode'
    | 'updateCode'
    | 'deleteCode'
    | 'readCode'
    | 'deleteMyBases'
  >
>;

export function createFakeDepot(o: {
  now: () => number;
  bot: string;
  botName: string;
  relay: string;
  /** Team-Beziehung zu Dresh frisch (sonst nur lesen, keine Codes) */
  fresh: () => boolean;
  /** Geteilter Marker von Dresh in diesem Wipe (Server-ID) */
  botMarker: (wipe: string) => number | null;
}): { api(scope: (relay: string) => FakeDepotScope, self: () => string): DepotApi } {
  const rows: Row[] = [];
  let nextBase = 1;
  let nextCode = 1;
  const seed = (wipe: string) => {
    if (rows.some((r) => r.owner === o.bot && r.wipe === wipe)) return;
    const t = o.now() - 2 * HOUR_MS;
    const code = (label: string, value: string) => ({
      id: nextCode++,
      label,
      value,
      createdAt: t,
      updatedAt: t,
      updatedBy: o.bot,
      views: [] as { by: string; at: number }[],
    });
    rows.push({
      id: nextBase++,
      owner: o.bot,
      relay: o.relay,
      wipe,
      name: 'Dreshs Turm',
      note: 'Zweiter Eingang hinter dem Felsen. Schlüssel im Spind links.',
      markerId: o.botMarker(wipe),
      createdAt: t,
      updatedAt: t,
      updatedBy: o.bot,
      codes: [code('Haupttor', FAKE_SHARED_CODES.gate), code('Turmtür', FAKE_SHARED_CODES.tower)],
    });
  };
  const refused = (status: number, code: string, text: string) => new CompanionError('refused', { status, code, text });
  const notFound = () => refused(404, 'not_found', 'Basis oder Code nicht gefunden');
  const label = (sc: FakeDepotScope, who: string) =>
    who === sc.steamId ? 'self' : who === o.bot ? o.botName : sc.visible.has(who) ? 'Teammitglied' : null;
  const writable = (sc: FakeDepotScope, r: Row) => r.owner === sc.steamId || o.fresh();
  const wire = (sc: FakeDepotScope, r: Row): CompanionBase => ({
    id: r.id,
    name: r.name,
    note: r.note,
    markerId: r.markerId,
    owner: label(sc, r.owner) ?? 'Teammitglied',
    writable: writable(sc, r),
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
    updatedBy: label(sc, r.updatedBy),
    codes: r.codes.map((c) => {
      const seen = c.views.filter((v) => sc.visible.has(v.by)).at(-1);
      return {
        id: c.id,
        label: c.label,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        updatedBy: label(sc, c.updatedBy),
        lastViewed: seen ? { by: label(sc, seen.by) ?? 'Teammitglied', at: seen.at } : null,
      };
    }),
  });

  return {
    api(scope, self) {
      const view = (relay: string, wipe: string) => {
        const sc = scope(relay);
        if (relay === o.relay) seed(wipe);
        return { sc, shown: rows.filter((r) => r.relay === relay && r.wipe === wipe && sc.visible.has(r.owner)) };
      };
      const find = (relay: string, wipe: string, id: number, change: boolean) => {
        const { sc, shown } = view(relay, wipe);
        const r = shown.find((x) => x.id === id);
        if (!r) throw notFound();
        if (change && !writable(sc, r)) {
          throw refused(403, 'stale_team', `Nur lesen: Die Basis gehört ${label(sc, r.owner) ?? 'Teammitglied'}`);
        }
        return { sc, r };
      };
      return {
        async baseList(relay, wipe) {
          const { sc, shown } = view(relay, wipe);
          return {
            bases: shown.map((r) => wire(sc, r)),
            own: { count: shown.filter((r) => r.owner === sc.steamId).length, max: 20 },
            codes: { readable: true, max: 12 },
          };
        },
        async createBase(relay, wipe, f) {
          const { sc, shown } = view(relay, wipe);
          if (shown.some((r) => r.owner === sc.steamId && r.name.toLowerCase() === f.name.toLowerCase())) {
            throw refused(409, 'name_taken', 'Eine geteilte Basis mit diesem Namen gibt es schon');
          }
          const t = o.now();
          const row: Row = {
            id: nextBase++,
            owner: sc.steamId,
            relay,
            wipe,
            name: f.name,
            note: f.note,
            markerId: f.markerId ?? null,
            createdAt: t,
            updatedAt: t,
            updatedBy: sc.steamId,
            codes: [],
          };
          rows.push(row);
          return wire(sc, row);
        },
        async updateBase(relay, wipe, id, f, updatedAt) {
          const { sc, r } = find(relay, wipe, id, true);
          if (r.updatedAt !== updatedAt) throw refused(409, 'changed', 'Die Basis wurde inzwischen geändert');
          Object.assign(r, {
            name: f.name,
            note: f.note,
            ...(f.markerId !== undefined && { markerId: f.markerId }),
            updatedAt: Math.max(o.now(), r.updatedAt + 1),
            updatedBy: sc.steamId,
          });
          return wire(sc, r);
        },
        async deleteBase(relay, wipe, id) {
          const { r } = find(relay, wipe, id, true);
          rows.splice(rows.indexOf(r), 1);
        },
        async createCode(relay, wipe, baseId, text, value) {
          const { sc, r } = find(relay, wipe, baseId, true);
          if (r.codes.length >= 12) throw refused(409, 'too_many', 'Mehr als 12 Codes je Basis gehen nicht');
          const t = o.now();
          const c = {
            id: nextCode++,
            label: text,
            value,
            createdAt: t,
            updatedAt: t,
            updatedBy: sc.steamId,
            views: [],
          };
          r.codes.push(c);
          return wire(sc, r).codes.at(-1)!;
        },
        async updateCode(relay, wipe, baseId, codeId, text, value) {
          const { sc, r } = find(relay, wipe, baseId, true);
          const c = r.codes.find((x) => x.id === codeId);
          if (!c) throw notFound();
          Object.assign(c, {
            label: text,
            ...(value !== null && { value }),
            updatedAt: o.now(),
            updatedBy: sc.steamId,
          });
          return wire(sc, r).codes.find((x) => x.id === codeId)!;
        },
        async deleteCode(relay, wipe, baseId, codeId) {
          const { r } = find(relay, wipe, baseId, true);
          const i = r.codes.findIndex((x) => x.id === codeId);
          if (i < 0) throw notFound();
          r.codes.splice(i, 1);
        },
        async readCode(relay, wipe, baseId, codeId) {
          const { sc, r } = find(relay, wipe, baseId, true);
          const c = r.codes.find((x) => x.id === codeId);
          if (!c) throw notFound();
          c.views = [...c.views, { by: sc.steamId, at: o.now() }].slice(-20);
          return c.value;
        },
        async deleteMyBases() {
          const me = self();
          const mine = rows.filter((r) => r.owner === me);
          const codes = mine.reduce((n, r) => n + r.codes.length, 0);
          for (const r of mine) rows.splice(rows.indexOf(r), 1);
          return { bases: mine.length, codes };
        },
      };
    },
  };
}
