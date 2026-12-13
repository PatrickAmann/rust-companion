// Team-Einträge der Karte am Companion-Server (RCP-0054): Abruf, lokale Kopie, Anlegen, Ändern, Löschen.
// Nur per Steam angemeldet (`companion.mapAccess()`); sonst gibt es keine Team-Einträge und die lokale Kopie wird
// verworfen. Abgerufen wird nur, solange eine Karte (Hauptfenster oder Minimap) fragt: `map.ts` ruft `read` bei
// jedem Stand der Oberfläche, der Abruf selbst läuft höchstens alle 15 s (nach eigener Änderung sofort) und schickt
// `rev` mit, damit der Server ohne Änderung nur die Marke zurückgibt.
//
// Die lokale Kopie (`rust_state` `desktopSharedMap`) hält den letzten Stand je Rust-Server und Wipe für den Betrieb
// ohne Verbindung zum Companion-Server: Die Karte zeigt ihn dann gekennzeichnet („Stand von …“), ändern lässt er sich
// nicht. Ins Log gehen nur feste Texte mit der Art eines Fehlers, nie Namen, Notizen oder Relay-IDs.
import type { Log } from '@rust-companion/core/log.js';
import type { ActionResult, MapItemResult, MapSharedState } from '../shared/api.js';
import { gridLabel } from '../shared/mapgeo.js';
import { itemCenter, parseItemInput, type MapItem, type MapItemInput } from '../shared/mapitems.js';
import {
  CompanionError,
  type CompanionAccountApi,
  type CompanionMapFields,
  type CompanionMapItem,
} from './companion-api.js';
import { problemText } from './companion.js';
import type { Store } from './settings.js';

/** Abruf höchstens so oft, solange eine Karte offen ist */
export const SHARED_POLL_MS = 15_000;
/** So lange nach dem letzten gelungenen Abruf gilt der Stand als aktuell (änderbar) */
export const SHARED_LIVE_MS = 45_000;
/** Höchstens so viele Rust-Server in der lokalen Kopie */
const STANDS_MAX = 5;
const CACHE_KEY = 'desktopSharedMap';
const OFFLINE = 'Ohne Verbindung zum Companion-Server lassen sich Team-Einträge nicht ändern.';

interface Stand {
  relay: string;
  wipe: string;
  rev: string;
  at: number;
  items: CompanionMapItem[];
  own: { count: number; max: number };
}

export interface SharedMapAccess {
  api: CompanionAccountApi;
  key: string;
  /** Zugang ohne Token (Adresse und SteamID), für die Anker geteilter Basen (Nacharbeit RCP-0055) */
  owner?: string;
}

/** Netzfehler, nach dem offen ist, ob der Server die Änderung ausgeführt hat (Nacharbeit RCP-0055) */
export const ambiguousError = (e: unknown): boolean =>
  e instanceof CompanionError && (e.kind === 'unreachable' || e.kind === 'timeout');

export interface SharedMap {
  /** Gibt es Team-Einträge (per Steam angemeldet, Server kennt den Weg)? Ohne Anfrage */
  available(): boolean;
  /** Stößt einen fälligen Abruf an (ohne zu warten) und liefert Einträge und Stand aus der lokalen Kopie */
  read(relay: string, wipe: string, mapSize: number): { items: MapItem[]; state: MapSharedState } | undefined;
  /** Eintrag der lokalen Kopie (positive Server-ID) */
  item(relay: string, wipe: string, mapSize: number, id: number): MapItem | undefined;
  create(relay: string, wipe: string, mapSize: number, input: MapItemInput): Promise<MapItemResult>;
  update(
    relay: string,
    wipe: string,
    mapSize: number,
    id: number,
    input: MapItemInput,
    expected: number | null,
  ): Promise<MapItemResult>;
  /** `ambiguous`: Netzfehler, ob der Server gelöscht hat, ist offen (dann `check`) */
  remove(
    relay: string,
    wipe: string,
    id: number,
    expected: number | null,
  ): Promise<ActionResult & { ambiguous?: true }>;
  /** Fragt den Server neu und sagt, ob der Team-Eintrag (positive Server-ID) noch da ist; `unknown`: nicht erreichbar */
  check(relay: string, wipe: string, id: number): Promise<'present' | 'absent' | 'unknown'>;
  /** Verwirft die lokale Kopie sofort (Abmelden, Entfernen des Servers; Nacharbeit RCP-0055) */
  forget(): void;
}

export function createSharedMap(opts: {
  store: Store;
  now: () => number;
  log: Log;
  /** Zugang, nur per Steam angemeldet */
  access: () => SharedMapAccess | undefined;
  /** 403 `no_report`: die App soll ihr Team neu melden */
  noReport: (relay: string) => void;
  /** Warum die App gerade kein Team meldet (Erklärung zu `no_report`) */
  blocker: () => string | undefined;
  /**
   * Ist diese Kennung aus der bestehenden, bestätigten Verbindung (Nacharbeit RCP-0055)? Sonst fragt die App nur lesend
   * (`peek`), der Server leitet daraus keinen Wipe ab. Ohne Angabe: ja.
   */
  confirmed?: (relay: string, wipe: string) => boolean;
  onChange: () => void;
}): SharedMap {
  const { store, now, log, onChange } = opts;
  /** Schlüssel der Anmeldung, zu der `stands` gehört */
  let key: string | undefined;
  let stands: Stand[] | undefined;
  let lastTry: { relay: string; wipe: string; at: number } | undefined;
  let busy = false;
  let again = false;
  let problem: { relay: string; wipe: string; text: string } | undefined;
  let problemKind: string | null = null;
  let pausedUntil = -Infinity;

  /** Lokale Kopie zur aktuellen Anmeldung; ohne Anmeldung oder bei anderem Schlüssel verworfen */
  function load(a: SharedMapAccess | undefined): Stand[] {
    if (!a) {
      if (key !== undefined || stands === undefined) {
        // abgemeldet oder anderer Zugang: der Stand gehört nicht mehr dazu
        if (store.read<unknown>(CACHE_KEY, null) !== null) store.write(CACHE_KEY, null);
        key = undefined;
        stands = [];
        problem = undefined;
        lastTry = undefined;
      }
      return [];
    }
    if (stands && key === a.key) return stands;
    const raw = store.read<{ key?: unknown; stands?: unknown } | null>(CACHE_KEY, null);
    key = a.key;
    stands = [];
    problem = undefined;
    lastTry = undefined;
    if (raw && raw.key === a.key && Array.isArray(raw.stands)) {
      for (const s of raw.stands.slice(0, STANDS_MAX)) {
        const v = s as Partial<Stand>;
        if (typeof v.relay !== 'string' || typeof v.wipe !== 'string' || typeof v.rev !== 'string') continue;
        if (typeof v.at !== 'number' || !Array.isArray(v.items) || !v.own) continue;
        stands.push(v as Stand);
      }
    }
    return stands;
  }
  const save = () => store.write(CACHE_KEY, { key, stands });
  const peek = (relay: string, wipe: string) => !(opts.confirmed?.(relay, wipe) ?? true);
  const standOf = (relay: string, wipe: string) => stands?.find((s) => s.relay === relay && s.wipe === wipe);
  function put(next: Stand): void {
    stands = [next, ...(stands ?? []).filter((s) => s.relay !== next.relay)].slice(0, STANDS_MAX);
    save();
  }
  /** Ändert einen Eintrag der Kopie nach einer eigenen Änderung (`null`: entfernt); der nächste Abruf holt alles */
  function patch(relay: string, wipe: string, id: number, item: CompanionMapItem | null): void {
    const s = standOf(relay, wipe);
    if (!s) return;
    const items = s.items.filter((i) => i.id !== id);
    if (item) items.push(item);
    items.sort((a, b) => a.id - b.id);
    put({ ...s, items, rev: '' });
  }

  function failed(relay: string, wipe: string, e: unknown): void {
    let text: string;
    if (e instanceof CompanionError && e.kind === 'refused' && e.detail.code === 'no_report') {
      opts.noReport(relay);
      // die Meldung geht gleich hinaus: dann nicht erst nach 15 s wieder fragen, sondern nach 3 s
      if (lastTry?.relay === relay && lastTry.wipe === wipe) lastTry.at = now() - SHARED_POLL_MS + 3_000;
      const why = opts.blocker();
      text = `Der Companion-Server kennt noch keine Team-Meldung von dir für diesen Server.${why ? ` ${why}` : ''}`;
    } else text = problemText(e);
    if (e instanceof CompanionError && e.kind === 'limited') {
      pausedUntil = Math.max(pausedUntil, now() + (e.detail.retryMs ?? SHARED_POLL_MS));
    }
    const kind = e instanceof CompanionError ? `${e.kind}${e.detail.code ? ` ${e.detail.code}` : ''}` : 'Fehler';
    if (kind !== problemKind) log('companion', `Team-Einträge der Karte: Abruf fehlgeschlagen (${kind})`);
    problemKind = kind;
    problem = { relay, wipe, text };
  }

  async function fetchNow(a: SharedMapAccess, relay: string, wipe: string): Promise<void> {
    const old = standOf(relay, wipe);
    try {
      const res = await a.api.mapItems!(relay, wipe, old?.rev || undefined, peek(relay, wipe));
      if (key !== a.key) return;
      const at = now();
      if (res.unchanged && old) put({ ...old, at });
      else if (!res.unchanged) put({ relay, wipe, rev: res.rev, at, items: res.items, own: res.own });
      if (problemKind !== null) log('companion', 'Team-Einträge der Karte: wieder abrufbar');
      problemKind = null;
      problem = undefined;
      if (!res.unchanged || !old || old.at + SHARED_LIVE_MS < at) onChange();
    } catch (e) {
      if (key !== a.key) return;
      failed(relay, wipe, e);
      onChange();
    }
  }

  function refresh(a: SharedMapAccess, relay: string, wipe: string, force: boolean): void {
    if (busy) {
      if (force) again = true;
      return;
    }
    const t = now();
    const same = lastTry && lastTry.relay === relay && lastTry.wipe === wipe;
    if (!force && same && t - lastTry!.at < SHARED_POLL_MS && t >= lastTry!.at) return;
    if (!force && t < pausedUntil) return;
    lastTry = { relay, wipe, at: t };
    busy = true;
    void fetchNow(a, relay, wipe).finally(() => {
      busy = false;
      if (again) {
        again = false;
        refresh(a, relay, wipe, true);
      }
    });
  }

  const live = (relay: string, wipe: string): boolean => {
    const s = standOf(relay, wipe);
    return !!s && !(problem?.relay === relay && problem.wipe === wipe) && now() - s.at <= SHARED_LIVE_MS;
  };

  /** Eintrag des Servers in der Form der Karte; Lage und Maße wie bei eigenen Einträgen geprüft (sonst weg) */
  function toItem(i: CompanionMapItem, mapSize: number, isLive: boolean): MapItem | undefined {
    const parsed = parseItemInput({ ...i, visibility: 'team' }, mapSize);
    if (!parsed.ok) return undefined;
    const owner = i.owner === 'self' ? null : i.owner;
    const readOnly = !isLive
      ? OFFLINE
      : i.writable
        ? null
        : `Nur lesen: Der Eintrag gehört ${owner ?? 'dir'}. Ändern geht erst wieder, wenn ihr beide in den letzten 24 Stunden mit der App am Companion-Server wart.`;
    const c = itemCenter(parsed.item);
    return {
      ...parsed.item,
      id: -i.id,
      grid: gridLabel(c.x, c.y, mapSize) ?? null,
      createdAt: i.createdAt,
      updatedAt: i.updatedAt,
      team: { owner, readOnly, updatedBy: i.updatedBy === 'self' ? null : i.updatedBy },
    };
  }

  const fieldsOf = (i: MapItemInput): CompanionMapFields => ({
    kind: i.kind,
    name: i.name,
    note: i.note,
    color: i.color,
    icon: i.icon,
    x: i.x,
    y: i.y,
    x2: i.x2,
    y2: i.y2,
    radius: i.radius,
  });
  /** Zugang für eine Änderung oder der Grund, warum es keine gibt */
  function writable(relay: string, wipe: string): SharedMapAccess | { ok: false; text: string } {
    const a = opts.access();
    if (!a || !a.api.mapItems)
      return { ok: false, text: 'Team-Einträge gibt es nur per Steam am Companion-Server angemeldet.' };
    load(a);
    if (problem?.relay === relay && problem.wipe === wipe) return { ok: false, text: `${OFFLINE} ${problem.text}` };
    return a;
  }
  /** Antwort auf eine abgelehnte Änderung; `changed`/`not_found` bringen die Kopie auf den Stand des Servers */
  function refusal(
    relay: string,
    wipe: string,
    id: number | null,
    e: unknown,
  ): { ok: false; text: string; stale?: true } {
    if (e instanceof CompanionError && e.kind === 'refused') {
      if (e.detail.code === 'changed') {
        if (id !== null && e.detail.item) patch(relay, wipe, id, e.detail.item);
        onChange();
        return {
          ok: false,
          stale: true,
          text: 'Der Eintrag wurde inzwischen geändert. Das Formular zeigt den neuen Stand.',
        };
      }
      if (e.detail.code === 'not_found') {
        if (id !== null) patch(relay, wipe, id, null);
        onChange();
        return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
      }
      if (e.detail.code === 'no_report') {
        failed(relay, wipe, e);
        return { ok: false, text: problem!.text };
      }
      if (e.detail.text)
        return { ok: false, text: `${e.detail.text.charAt(0).toUpperCase()}${e.detail.text.slice(1)}.` };
    }
    // nicht erreichbar, Token abgelehnt, unlesbar: der Stand gilt ab jetzt als „ohne Verbindung“ (nur lesen)
    if (!(e instanceof CompanionError && e.kind === 'refused')) {
      failed(relay, wipe, e);
      onChange();
      // Nacharbeit RCP-0055: ob die Änderung angekommen ist, zeigt erst ein neuer Abruf
      const a = opts.access();
      if (a && ambiguousError(e)) refresh(a, relay, wipe, true);
    }
    return { ok: false, text: problemText(e) };
  }
  const after = (a: SharedMapAccess, relay: string, wipe: string) => {
    onChange();
    refresh(a, relay, wipe, true);
  };

  return {
    available() {
      const a = opts.access();
      return !!a?.api.mapItems;
    },

    read(relay, wipe, mapSize) {
      const a = opts.access();
      const list = load(a);
      if (!a || !a.api.mapItems) return undefined;
      refresh(a, relay, wipe, false);
      const s = list.find((x) => x.relay === relay && x.wipe === wipe);
      const isLive = live(relay, wipe);
      const items = (s?.items ?? []).flatMap((i) => toItem(i, mapSize, isLive) ?? []);
      const p = problem?.relay === relay && problem.wipe === wipe ? problem.text : null;
      return {
        items,
        state: {
          at: s?.at ?? null,
          live: isLive,
          text: p,
          own: items.filter((i) => i.team?.owner === null).length,
          max: s?.own.max ?? 200,
        },
      };
    },

    item(relay, wipe, mapSize, id) {
      const a = opts.access();
      load(a);
      const found = standOf(relay, wipe)?.items.find((i) => i.id === id);
      return found && toItem(found, mapSize, live(relay, wipe));
    },

    async create(relay, wipe, mapSize, input) {
      const a = writable(relay, wipe);
      if ('ok' in a) return a;
      const parsed = parseItemInput(input, mapSize);
      if (!parsed.ok) return parsed;
      try {
        const created = await a.api.createMapItem!(relay, wipe, fieldsOf(parsed.item), peek(relay, wipe));
        if (key !== a.key) return { ok: false, text: 'Die Anmeldung hat gewechselt.' };
        patch(relay, wipe, created.id, created);
        after(a, relay, wipe);
        const item = toItem(created, mapSize, true);
        return item
          ? { ok: true, item }
          : { ok: false, text: 'Die Antwort des Companion-Servers passt nicht zur Karte.' };
      } catch (e) {
        return refusal(relay, wipe, null, e);
      }
    },

    async update(relay, wipe, mapSize, id, input, expected) {
      const a = writable(relay, wipe);
      if ('ok' in a) return a;
      const parsed = parseItemInput(input, mapSize);
      if (!parsed.ok) return parsed;
      const old = standOf(relay, wipe)?.items.find((i) => i.id === id);
      if (!old) return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
      if (old.kind !== parsed.item.kind) return { ok: false, text: 'Ungültige Eingabe.' };
      try {
        const updated = await a.api.updateMapItem!(
          relay,
          wipe,
          id,
          fieldsOf(parsed.item),
          expected ?? old.updatedAt,
          peek(relay, wipe),
        );
        if (key !== a.key) return { ok: false, text: 'Die Anmeldung hat gewechselt.' };
        patch(relay, wipe, id, updated);
        after(a, relay, wipe);
        const item = toItem(updated, mapSize, true);
        return item
          ? { ok: true, item }
          : { ok: false, text: 'Die Antwort des Companion-Servers passt nicht zur Karte.' };
      } catch (e) {
        return refusal(relay, wipe, id, e);
      }
    },

    async remove(relay, wipe, id, expected) {
      const a = writable(relay, wipe);
      if ('ok' in a) return a;
      const old = standOf(relay, wipe)?.items.find((i) => i.id === id);
      if (!old) return { ok: false, text: 'Der Eintrag ist nicht mehr vorhanden.' };
      try {
        await a.api.deleteMapItem!(relay, wipe, id, expected ?? old.updatedAt, peek(relay, wipe));
        if (key !== a.key) return { ok: false, text: 'Die Anmeldung hat gewechselt.' };
        patch(relay, wipe, id, null);
        after(a, relay, wipe);
        return { ok: true };
      } catch (e) {
        const r = refusal(relay, wipe, id, e);
        return ambiguousError(e) ? { ...r, ambiguous: true as const } : r;
      }
    },

    async check(relay, wipe, id) {
      const a = opts.access();
      if (!a || !a.api.mapItems) return 'unknown';
      load(a);
      try {
        const res = await a.api.mapItems(relay, wipe, undefined, peek(relay, wipe));
        if (res.unchanged || key !== a.key) return 'unknown';
        put({ relay, wipe, rev: res.rev, at: now(), items: res.items, own: res.own });
        problem = undefined;
        problemKind = null;
        onChange();
        return res.items.some((i) => i.id === id) ? 'present' : 'absent';
      } catch {
        return 'unknown';
      }
    },

    forget() {
      if (store.read<unknown>(CACHE_KEY, null) !== null) store.write(CACHE_KEY, null);
      key = undefined;
      stands = [];
      problem = undefined;
      lastTry = undefined;
    },
  };
}
