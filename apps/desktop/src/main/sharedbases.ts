// Geteilte Basen und Türcodes am Companion-Server (RCP-0055): Abruf, Anzeige zusammen mit den lokalen Basen, Wechsel
// der Sichtbarkeit in beide Richtungen, Anzeigen und Kopieren geteilter Codes.
//
// Nur per Steam angemeldet (`companion.mapAccess()`); sonst gibt es keine geteilten Basen, und die Ansicht zeigt die
// lokalen wie bisher. Der Stand der geteilten Basen liegt nur im Speicher (Name, Notiz, Bezeichnungen der Codes), nie
// auf der Festplatte; abgerufen wird höchstens alle 15 s, solange die Ansicht fragt, nach eigener Änderung sofort.
//
// Geteilte Codes sind Geheimnisse und werden nie lokal gehalten:
// - Den Wert eines geteilten Codes holt allein `fetchCode`, eine Anfrage je Aufruf; aufgerufen nur von `reveal`
//   (Antwort an die Oberfläche für genau einen Code), `copy` (über `local.copyFrom` in die Zwischenablage) und beim
//   Wechsel „geteilt“ → „privat“ (dann geht er sofort in die lokale Datenbank, wie ein privater Code).
// - Kein Zustandsobjekt, kein Cache, kein `rust_state` enthält einen Wert; `store` nimmt nur den Schalter
//   „Basen von Teammitgliedern zeigen“ und die bestätigte Rückfrage auf.
// - Das Modul kennt weder Benachrichtigungen noch das Protokoll; Log-Zeilen sind feste Texte mit der Art eines Fehlers.
import type { Log } from '@rust-companion/core/log.js';
import type { ActionResult } from '../shared/api.js';
import {
  BASES_MAX,
  CODES_MAX,
  SHARE_CODE_WARNING,
  type BaseCodeLabel,
  type BaseCodeSecret,
  type BaseContext,
  type BaseMarkerChoice,
  type BaseShareResult,
  type BasesState,
  type BaseSummary,
  type BaseVisibility,
  type SharedBaseInput,
} from '../shared/bases.js';
import type { DesktopBases } from './bases.js';
import { CompanionError, type CompanionBase, type CompanionBaseList } from './companion-api.js';
import { problemText } from './companion.js';
import type { Store } from './settings.js';
import { ambiguousError, type SharedMapAccess } from './sharedmap.js';

/** Abruf höchstens so oft, solange die Ansicht fragt */
export const BASES_POLL_MS = 15_000;
/** So lange nach dem letzten gelungenen Abruf gilt der Stand als aktuell (änderbar) */
export const BASES_LIVE_MS = 45_000;
const SHOW_KEY = 'desktopBasesShowTeam';
const ACK_KEY = 'desktopBasesShareAck';
const NO_TEAM = 'Geteilte Basen gibt es nur per Steam am Companion-Server angemeldet.';
const OFFLINE = 'Ohne Verbindung zum Companion-Server lassen sich geteilte Basen nicht ändern und Codes nicht abrufen.';
const CHANGED = { ok: false as const, text: 'Server oder Wipe haben gewechselt. Bitte noch einmal versuchen.' };
const PENDING = { ok: false as const, text: 'Die Serverinfo fehlt noch. Bitte gleich noch einmal versuchen.' };
const GONE = { ok: false as const, text: 'Die geteilte Basis gibt es nicht mehr.' };
const CODE_GONE = { ok: false as const, text: 'Den Code gibt es nicht mehr.' };
/** Nur die Art eines Fehlers fürs Log */
const kind = (e: unknown): string =>
  e instanceof CompanionError ? `${e.kind}${e.detail.code ? ` ${e.detail.code}` : ''}` : 'Fehler';
const refused = (e: unknown, code: string) =>
  e instanceof CompanionError && e.kind === 'refused' && e.detail.code === code;

interface Stand {
  key: string;
  relay: string;
  wipe: string;
  /** letzter gelungener Abruf */
  at: number;
  /** Beginn dieses Abrufs (eine eigene Basis gilt nur als „fehlt am Server“, wenn der Abruf nach ihrem Anker begann) */
  startedAt: number;
  list: CompanionBaseList;
}

export interface DesktopSharedBases {
  /** Stand der Ansicht: lokale und geteilte Basen zusammen, ohne Werte von Türcodes; stößt einen fälligen Abruf an */
  state(): BasesState;
  /** „privat“ → „geteilt“ (`local`: ID der lokalen Basis) oder „geteilt“ → „privat“ (`remote`: ID am Server) */
  setVisibility(
    ctx: BaseContext,
    from: 'local' | 'remote',
    id: number,
    visibility: BaseVisibility,
    marker?: BaseMarkerChoice,
  ): Promise<BaseShareResult>;
  /**
   * Code teilen (`team`: `baseId` ist der lokale Anker, `codeId` der private Code) oder zurückholen (`own`: IDs am
   * Server). Beim ersten Teilen nur mit `ack` (Rückfrage).
   */
  setCodeVisibility(
    ctx: BaseContext,
    baseId: number,
    codeId: number,
    visibility: BaseVisibility,
    ack: boolean,
  ): Promise<BaseShareResult>;
  /** Ändert eine geteilte Basis (eigene immer, fremde mit frischer Team-Beziehung) */
  save(ctx: BaseContext, remoteId: number, input: unknown): Promise<ActionResult>;
  remove(ctx: BaseContext, remoteId: number): Promise<ActionResult>;
  /** Legt einen geteilten Code an (`codeId` `null`, nur mit bestätigter Rückfrage) oder ändert ihn */
  saveCode(
    ctx: BaseContext,
    remoteBaseId: number,
    codeId: number | null,
    input: unknown,
    ack: boolean,
  ): Promise<BaseShareResult>;
  removeCode(ctx: BaseContext, remoteBaseId: number, codeId: number): Promise<ActionResult>;
  /** „Code zeigen“: fragt den Server, nichts wird gemerkt */
  reveal(ctx: BaseContext, remoteBaseId: number, codeId: number): Promise<BaseCodeSecret>;
  copy(ctx: BaseContext, remoteBaseId: number, codeId: number): Promise<ActionResult>;
  setShowTeam(on: boolean): ActionResult;
  /** „Meine geteilten Basen und Codes am Server löschen“ (alle Server) */
  deleteMine(): Promise<ActionResult>;
  /** Namen geteilter Basen je Team-Marker (negative ID), für das Kennzeichen auf der Karte */
  markerNames(relayId: string, wipe: string): Map<number, string>;
}

export function createSharedBases(opts: {
  store: Store;
  now: () => number;
  log: Log;
  local: DesktopBases;
  /** Zugang, nur per Steam angemeldet */
  access: () => SharedMapAccess | undefined;
  /** 403 `no_report`: die App soll ihr Team neu melden */
  noReport: (relay: string) => void;
  /** Warum die App gerade kein Team meldet */
  blocker: () => string | undefined;
  /** Teilt einen privaten Marker der Karte (RCP-0054) und liefert seine Team-ID (negativ) */
  shareMarker?: (ctx: BaseContext, markerId: number) => Promise<{ ok: true; id: number } | { ok: false; text: string }>;
  onChange: () => void;
}): DesktopSharedBases {
  const { store, now, log, local, onChange } = opts;
  let stand: Stand | undefined;
  let lastTry: { key: string; relay: string; wipe: string; at: number } | undefined;
  let busy = false;
  let again = false;
  let problem: { key: string; relay: string; wipe: string; text: string } | undefined;
  let problemKind: string | null = null;
  let pausedUntil = -Infinity;

  const usable = (a: SharedMapAccess | undefined): a is SharedMapAccess => !!a?.api.baseList;
  /** Zugang, zu dem ein Anker gehört (Adresse und SteamID; Nacharbeit RCP-0055) */
  const ownerKey = (a: SharedMapAccess) => a.owner ?? a.key;
  /** Anker dieses Zugangs; Anker anderer Zugänge oder ohne Zugang werden nie einer Basis am Server zugeordnet */
  const mineAnchors = (a: SharedMapAccess, relay: string, wipe: string) =>
    local.anchors(relay, wipe).filter((x) => x.remoteKey === ownerKey(a));
  /**
   * Nur eine Kennung aus der bestehenden, bestätigten Verbindung gilt dem Server als Meldung; sonst nur lesen
   * (Nacharbeit RCP-0055)
   */
  const peekFor = (relay: string, wipe: string) => local.liveWipe(relay) !== wipe;
  const showTeam = () => store.read<unknown>(SHOW_KEY, true) !== false;
  const acknowledged = () => store.read<unknown>(ACK_KEY, false) === true;
  const standOf = (a: SharedMapAccess, relay: string, wipe: string) =>
    stand && stand.key === a.key && stand.relay === relay && stand.wipe === wipe ? stand : undefined;
  const problemOf = (a: SharedMapAccess, relay: string, wipe: string) =>
    problem && problem.key === a.key && problem.relay === relay && problem.wipe === wipe ? problem.text : null;
  const live = (a: SharedMapAccess, relay: string, wipe: string) => {
    const s = standOf(a, relay, wipe);
    return !!s && problemOf(a, relay, wipe) === null && now() - s.at <= BASES_LIVE_MS;
  };

  function failed(a: SharedMapAccess, relay: string, wipe: string, e: unknown): string {
    let text: string;
    if (refused(e, 'no_report')) {
      opts.noReport(relay);
      if (lastTry?.relay === relay && lastTry.wipe === wipe) lastTry.at = now() - BASES_POLL_MS + 3_000;
      const why = opts.blocker();
      text = `Der Companion-Server kennt noch keine Team-Meldung von dir für diesen Server.${why ? ` ${why}` : ''}`;
    } else text = problemText(e);
    if (e instanceof CompanionError && e.kind === 'limited') {
      pausedUntil = Math.max(pausedUntil, now() + (e.detail.retryMs ?? BASES_POLL_MS));
    }
    if (kind(e) !== problemKind) log('companion', `Geteilte Basen: Abruf fehlgeschlagen (${kind(e)})`);
    problemKind = kind(e);
    problem = { key: a.key, relay, wipe, text };
    return text;
  }

  async function fetchNow(a: SharedMapAccess, relay: string, wipe: string): Promise<void> {
    const startedAt = now();
    try {
      const list = await a.api.baseList!(relay, wipe, peekFor(relay, wipe));
      if (opts.access()?.key !== a.key) return;
      stand = { key: a.key, relay, wipe, at: now(), startedAt, list };
      if (problemKind !== null) log('companion', 'Geteilte Basen: wieder abrufbar');
      problemKind = null;
      problem = undefined;
    } catch (e) {
      if (opts.access()?.key !== a.key) return;
      failed(a, relay, wipe, e);
    }
    onChange();
  }

  function refresh(a: SharedMapAccess, relay: string, wipe: string, force: boolean): void {
    if (busy) {
      if (force) again = true;
      return;
    }
    const t = now();
    const same = lastTry && lastTry.key === a.key && lastTry.relay === relay && lastTry.wipe === wipe;
    if (!force && same && t - lastTry!.at < BASES_POLL_MS && t >= lastTry!.at) return;
    if (!force && t < pausedUntil) return;
    lastTry = { key: a.key, relay, wipe, at: t };
    busy = true;
    void fetchNow(a, relay, wipe).finally(() => {
      busy = false;
      if (again) {
        again = false;
        refresh(a, relay, wipe, true);
      }
    });
  }
  /**
   * Nach einem Netzfehler bei einer Änderung: Stand neu abrufen und warten; `undefined`, wenn das auch nicht geht
   * (dann ist offen, ob die Änderung angekommen ist)
   */
  async function recheck(a: SharedMapAccess, ctx: BaseContext): Promise<Stand | undefined> {
    await fetchNow(a, ctx.relayId, ctx.wipe);
    return problemOf(a, ctx.relayId, ctx.wipe) === null ? standOf(a, ctx.relayId, ctx.wipe) : undefined;
  }
  /** Nach einer eigenen Änderung: sofort neu abrufen */
  const after = (a: SharedMapAccess, ctx: BaseContext) => {
    onChange();
    refresh(a, ctx.relayId, ctx.wipe, true);
  };

  /** Server und Wipe der Ansicht (wie `bases.ts`: nur, solange sie gelten, und nicht vor der Serverinfo) */
  function scoped(ctx: BaseContext): { st: BasesState } | { no: { ok: false; text: string } } {
    const st = local.state();
    if (st.relayId !== ctx.relayId || st.wipe !== ctx.wipe) return { no: CHANGED };
    if (st.known === 'pending') return { no: PENDING };
    return { st };
  }
  /**
   * Zugang und frischer Stand für eine Änderung (`read`: für das Abrufen eines Codes), oder der Grund, warum es keine
   * gibt. Ändern nur mit bestätigter Verbindung zum Rust-Server (Nacharbeit RCP-0055)
   */
  function writable(
    ctx: BaseContext,
    read = false,
  ): { a: SharedMapAccess; s: Stand; st: BasesState } | { ok: false; text: string } {
    const at = scoped(ctx);
    if ('no' in at) return at.no;
    if (!read && at.st.known !== 'live') {
      return {
        ok: false,
        text: 'Geteilte Basen lassen sich nur mit bestehender Verbindung zum Rust-Server ändern (Wipe dieser Verbindung).',
      };
    }
    const a = opts.access();
    if (!usable(a)) return { ok: false, text: NO_TEAM };
    const s = standOf(a, ctx.relayId, ctx.wipe);
    const p = problemOf(a, ctx.relayId, ctx.wipe);
    if (p !== null) return { ok: false, text: `${OFFLINE} ${p}` };
    if (!s || now() - s.at > BASES_LIVE_MS) {
      refresh(a, ctx.relayId, ctx.wipe, false);
      return {
        ok: false,
        text: 'Der Stand der geteilten Basen wird gerade abgerufen. Bitte gleich noch einmal versuchen.',
      };
    }
    return { a, s, st: at.st };
  }
  const baseOf = (s: Stand, id: number) => s.list.bases.find((b) => b.id === id);
  const ownerOf = (b: CompanionBase) => (b.owner === 'self' ? null : b.owner);
  const staleText = (owner: string) =>
    `Der Code gehört ${owner}; dessen App war seit über einem Tag nicht am Companion-Server. Codes und Änderungen gehen erst wieder, wenn ${owner} die App startet (und deine eigene App in den letzten 24 Stunden verbunden war).`;
  /** Antwort auf eine abgelehnte Anfrage: feste Texte, nie ein Wert */
  function refusal(
    a: SharedMapAccess,
    ctx: BaseContext,
    e: unknown,
    owner?: string | null,
  ): { ok: false; text: string } {
    if (e instanceof CompanionError && e.kind === 'refused') {
      if (refused(e, 'stale_team')) return { ok: false, text: staleText(owner ?? 'einem Teammitglied') };
      if (refused(e, 'not_found')) {
        after(a, ctx);
        return GONE;
      }
      if (refused(e, 'changed')) {
        after(a, ctx);
        return { ok: false, text: 'Die Basis wurde inzwischen geändert. Die Ansicht zeigt den neuen Stand.' };
      }
      if (refused(e, 'no_report')) return { ok: false, text: failed(a, ctx.relayId, ctx.wipe, e) };
      if (refused(e, 'codes_unavailable')) {
        return {
          ok: false,
          text: 'Der Companion-Server kann Türcodes gerade nicht lesen (Schlüsseldatei fehlt oder passt nicht). Bitte den Betreiber fragen.',
        };
      }
      return { ok: false, text: problemText(e) };
    }
    if (!(e instanceof CompanionError && e.kind === 'limited')) {
      failed(a, ctx.relayId, ctx.wipe, e);
      onChange();
    }
    return { ok: false, text: problemText(e) };
  }
  /**
   * Der Wert eines geteilten Codes, eine Anfrage beim Server. Einzige Stelle, die ihn holt; nur `reveal`, `copy` und
   * der Wechsel „geteilt“ → „privat“ rufen sie auf.
   */
  async function fetchCode(
    a: SharedMapAccess,
    ctx: BaseContext,
    b: CompanionBase,
    codeId: number,
  ): Promise<BaseCodeSecret> {
    try {
      const code = await a.api.readCode!(ctx.relayId, ctx.wipe, b.id, codeId, peekFor(ctx.relayId, ctx.wipe));
      return { ok: true, code };
    } catch (e) {
      log('companion', `Geteilte Basen: Code nicht abgerufen (${kind(e)})`);
      return refusal(a, ctx, e, ownerOf(b));
    }
  }

  /** Geteilter Code: Zugang, Basis, Recht zum Abrufen */
  function codeAccess(
    ctx: BaseContext,
    remoteBaseId: number,
    codeId: number,
  ): { a: SharedMapAccess; b: CompanionBase } | { ok: false; text: string } {
    const w = writable(ctx, true);
    if ('ok' in w) return w;
    const b = baseOf(w.s, remoteBaseId);
    if (!b) return GONE;
    if (!b.codes.some((c) => c.id === codeId)) return CODE_GONE;
    if (!b.writable) return { ok: false, text: staleText(b.owner) };
    return { a: w.a, b };
  }

  /**
   * Anker ohne Zugang (vor der Nacharbeit angelegt): gehört die Basis am Server dem Nutzer, einmal diesem Zugang
   * zuordnen; sonst (frischer Stand ohne sie) als private Basis zeigen. Nichts wird gelöscht.
   */
  function adoptLegacy(a: SharedMapAccess, ctx: BaseContext): boolean {
    const s = standOf(a, ctx.relayId, ctx.wipe);
    if (!s || !live(a, ctx.relayId, ctx.wipe)) return false;
    let changed = false;
    for (const anchor of local.anchors(ctx.relayId, ctx.wipe)) {
      if (anchor.remoteKey !== null) continue;
      const b = baseOf(s, anchor.remoteId);
      if (b?.owner === 'self') changed = local.claimAnchor(ctx, anchor.id, ownerKey(a)).ok || changed;
      else if (s.startedAt > anchor.updatedAt) {
        changed = local.unanchor(ctx, anchor.id, { name: anchor.name, note: '', markerId: null }).ok || changed;
      }
    }
    return changed;
  }

  function summaries(st: BasesState, a: SharedMapAccess | undefined): BaseSummary[] {
    if (!st.relayId || !st.wipe) return [];
    const all = local.anchors(st.relayId, st.wipe);
    const anchors = a ? all.filter((x) => x.remoteKey === ownerKey(a)) : all;
    const s = a ? standOf(a, st.relayId, st.wipe) : undefined;
    const isLive = !!a && live(a, st.relayId, st.wipe);
    const p = a ? problemOf(a, st.relayId, st.wipe) : null;
    const offline = !a ? NO_TEAM : `${OFFLINE}${p ? ` ${p}` : ''}`;
    const out: BaseSummary[] = [];
    const used = new Set<number>();
    for (const b of s?.list.bases ?? []) {
      const own = b.owner === 'self';
      if (!own && !showTeam()) continue;
      const anchor = own ? anchors.find((x) => x.remoteId === b.id) : undefined;
      if (anchor) used.add(anchor.id);
      const codes: BaseCodeLabel[] = [
        ...(anchor?.codes ?? []),
        ...b.codes.map((c) => ({
          id: c.id,
          label: c.label,
          shared: {
            lastViewed: c.lastViewed && {
              by: c.lastViewed.by === 'self' ? 'dir' : c.lastViewed.by,
              at: c.lastViewed.at,
            },
            updatedBy: c.updatedBy === 'self' ? null : c.updatedBy,
          },
        })),
      ];
      out.push({
        id: anchor?.id ?? -b.id,
        name: b.name,
        note: b.note,
        marker: b.markerId === null ? null : (st.choices.markers.find((m) => m.id === -b.markerId!) ?? null),
        codes,
        devices: anchor?.devices ?? [],
        cameras: anchor?.cameras ?? [],
        visibility: 'team',
        createdAt: b.createdAt,
        updatedAt: b.updatedAt,
        shared: {
          id: b.id,
          anchor: anchor?.id ?? null,
          owner: ownerOf(b),
          writable: b.writable && isLive,
          readOnly: !isLive ? offline : b.writable ? null : staleText(b.owner),
          missing: false,
          updatedBy: b.updatedBy === 'self' ? null : b.updatedBy,
        },
      });
    }
    // eigene Anker ohne geteilte Basis im Stand: nicht abrufbar, am Server nicht mehr vorhanden oder eines anderen
    // Zugangs (andere Adresse oder anderer Steam-Account; nie einer Basis gleicher ID zugeordnet)
    for (const anchor of all) {
      if (used.has(anchor.id)) continue;
      const other = !!a && anchor.remoteKey !== ownerKey(a);
      const missing = other || (!!s && isLive && s.startedAt > anchor.updatedAt);
      out.push({
        ...anchor,
        note: '',
        marker: null,
        shared: {
          id: anchor.remoteId,
          anchor: anchor.id,
          owner: null,
          writable: false,
          readOnly: other
            ? 'Diese geteilte Basis gehört zu einem anderen Companion-Zugang (andere Adresse oder anderer Steam-Account). Behalte sie als private Basis.'
            : missing
              ? 'Der Companion-Server kennt diese geteilte Basis nicht mehr (gelöscht oder aufgeräumt). Behalte sie als private Basis.'
              : offline,
          missing,
          updatedBy: null,
        },
      });
    }
    return out;
  }

  return {
    state() {
      let st = local.state();
      const a = opts.access();
      const ok = usable(a);
      if (ok && st.relayId && st.wipe && st.known !== 'pending') {
        refresh(a, st.relayId, st.wipe, false);
        if (adoptLegacy(a, { relayId: st.relayId, wipe: st.wipe })) st = local.state();
      }
      const s = ok && st.relayId && st.wipe ? standOf(a, st.relayId, st.wipe) : undefined;
      const p = ok && st.relayId && st.wipe ? problemOf(a, st.relayId, st.wipe) : null;
      const shared = summaries(st, ok ? a : undefined);
      return {
        ...st,
        bases: [...st.bases, ...shared],
        team: {
          available: ok,
          text: ok ? p : null,
          live: ok && !!st.relayId && !!st.wipe && live(a, st.relayId, st.wipe),
          at: s?.at ?? null,
          showTeam: showTeam(),
          acknowledged: acknowledged(),
          own: s?.list.own.count ?? 0,
          max: s?.list.own.max ?? BASES_MAX,
          codesReadable: s?.list.codes.readable ?? true,
        },
      };
    },

    async setVisibility(ctx, from, id, visibility, marker) {
      if (from === 'local' && visibility === 'own') {
        // Anker, der keiner eigenen geteilten Basis dieses Zugangs zugeordnet ist: als private Basis behalten
        const at = scoped(ctx);
        if ('no' in at) return at.no;
        const anchor = local.anchors(ctx.relayId, ctx.wipe).find((x) => x.id === id);
        if (!anchor) return GONE;
        const a = opts.access();
        const s = usable(a) ? standOf(a, ctx.relayId, ctx.wipe) : undefined;
        const other = usable(a) && anchor.remoteKey !== ownerKey(a);
        const gone =
          usable(a) &&
          !!s &&
          live(a, ctx.relayId, ctx.wipe) &&
          s.startedAt > anchor.updatedAt &&
          !baseOf(s, anchor.remoteId);
        if (!other && !gone) return { ok: false, text: 'Dafür „Privat machen“ an der geteilten Basis.' };
        const kept = local.unanchor(ctx, anchor.id, { name: anchor.name, note: '', markerId: null });
        return kept.ok ? { ok: true, text: 'Als private Basis behalten (ohne Notiz).' } : kept;
      }
      const w = writable(ctx);
      if ('ok' in w) return w;
      const { a, s, st } = w;
      if (from === 'local' && visibility === 'team') {
        const base = st.bases.find((b) => b.id === id);
        if (!base) return { ok: false, text: 'Die Basis gibt es nicht mehr.' };
        if (s.list.own.count >= s.list.own.max) {
          return { ok: false, text: `Mehr als ${s.list.own.max} geteilte Basen je Wipe gehen nicht.` };
        }
        // eine geteilte Basis zeigt nie auf einen privaten Marker: mitteilen oder Verknüpfung lösen
        let teamMarker: number | null = null;
        if (base.marker && base.marker.id < 0) teamMarker = base.marker.id;
        else if (base.marker) {
          if (marker === undefined) {
            return {
              ok: false,
              ask: 'marker',
              text: `Die Basis ist mit deinem privaten Marker „${base.marker.name}“ verknüpft. Eine geteilte Basis zeigt nur auf geteilte Marker: Marker mitteilen oder Verknüpfung lösen?`,
            };
          }
          if (marker === 'share') {
            if (!opts.shareMarker) return { ok: false, text: 'Der Marker lässt sich hier nicht teilen.' };
            const shared = await opts.shareMarker(ctx, base.marker.id);
            if (!shared.ok) return { ok: false, text: `Der Marker ließ sich nicht teilen: ${shared.text}` };
            teamMarker = shared.id;
          }
        }
        let made: CompanionBase;
        try {
          made = await a.api.createBase!(ctx.relayId, ctx.wipe, {
            name: base.name,
            note: base.note,
            markerId: teamMarker === null ? null : -teamMarker,
          });
        } catch (e) {
          if (refused(e, 'name_taken'))
            return { ok: false, text: 'Eine geteilte Basis mit diesem Namen gibt es schon.' };
          const r = refusal(a, ctx, e);
          if (!ambiguousError(e)) return r;
          // Nacharbeit RCP-0055: vielleicht angelegt; neu abrufen und eine eigene, noch unverankerte gleichen Namens
          // übernehmen, sonst bleibt alles lokal
          const fresh = await recheck(a, ctx);
          const anchored = new Set(mineAnchors(a, ctx.relayId, ctx.wipe).map((x) => x.remoteId));
          const found = fresh?.list.bases.find(
            (b) => b.owner === 'self' && !anchored.has(b.id) && b.name.toLowerCase() === base.name.toLowerCase(),
          );
          if (!found) return r;
          made = found;
        }
        const anchored = local.anchor(ctx, id, made.id, ownerKey(a));
        if (!anchored.ok) {
          // lokal ging es nicht: die neue geteilte Basis wieder weg, damit nichts doppelt ist
          try {
            await a.api.deleteBase!(ctx.relayId, ctx.wipe, made.id, made.updatedAt);
          } catch (e) {
            log('companion', `Geteilte Basen: Rücknahme fehlgeschlagen (${kind(e)})`);
          }
          after(a, ctx);
          return anchored;
        }
        s.list = { ...s.list, bases: [...s.list.bases, made], own: { ...s.list.own, count: s.list.own.count + 1 } };
        after(a, ctx);
        return {
          ok: true,
          text: 'Basis geteilt. Ihre Codes bleiben privat, bis du sie einzeln teilst.',
        };
      }
      if (from === 'remote' && visibility === 'own') {
        const b = baseOf(s, id);
        const anchor = mineAnchors(a, ctx.relayId, ctx.wipe).find((x) => x.remoteId === id);
        if (!b) return GONE;
        if (b.owner !== 'self')
          return { ok: false, text: 'Nur eigene geteilte Basen lassen sich auf „privat“ stellen.' };
        const privates = st.bases.filter((x) => !x.shared);
        if (privates.some((x) => x.name.toLowerCase() === b.name.toLowerCase())) {
          return { ok: false, text: 'Eine private Basis mit diesem Namen gibt es schon.' };
        }
        if (privates.length >= BASES_MAX)
          return { ok: false, text: `Mehr als ${BASES_MAX} Basen je Wipe gehen nicht.` };
        if ((anchor?.codes.length ?? 0) + b.codes.length > CODES_MAX) {
          return { ok: false, text: `Zusammen wären es mehr als ${CODES_MAX} Codes; lösch erst einen.` };
        }
        // erst alle Werte holen; scheitert einer, ändert sich nichts
        const values: { label: string; code: string }[] = [];
        for (const c of b.codes) {
          const got = await fetchCode(a, ctx, b, c.id);
          if (!got.ok) {
            values.length = 0;
            return { ok: false, text: `Nicht zurückgeholt, nichts geändert: ${got.text}` };
          }
          values.push({ label: c.label, code: got.code });
        }
        const made = anchor ? undefined : local.newAnchor(ctx, b.id, b.name, ownerKey(a));
        if (made && !made.ok) return made;
        const anchorId = anchor?.id ?? (made as { ok: true; id: number }).id;
        const inserted: number[] = [];
        const undo = () => {
          for (const c of inserted) local.removeCode(ctx, anchorId, c);
          if (made) local.dropAnchor(ctx, anchorId);
        };
        for (const v of values) {
          const r = local.insertCode(ctx, anchorId, v);
          if (!r.ok) {
            values.length = 0;
            undo();
            return { ok: false, text: `Nicht zurückgeholt, nichts geändert: ${r.text}` };
          }
          inserted.push(r.id);
        }
        values.length = 0;
        const markerId =
          b.markerId !== null && st.choices.markers.some((m) => m.id === -b.markerId!) ? -b.markerId : null;
        const back = local.unanchor(ctx, anchorId, { name: b.name, note: b.note, markerId });
        if (!back.ok) {
          undo();
          return { ok: false, text: `Nicht zurückgeholt, nichts geändert: ${back.text}` };
        }
        try {
          await a.api.deleteBase!(ctx.relayId, ctx.wipe, b.id, b.updatedAt);
        } catch (e) {
          // Nacharbeit RCP-0055: nach einem Netzfehler erst nachsehen; weg → die lokale Kopie bleibt (Erfolg), nicht
          // feststellbar → sie bleibt auch (doppelt ist besser als weg), noch da → zurücknehmen
          const fresh = ambiguousError(e) ? await recheck(a, ctx) : s;
          if (ambiguousError(e) && fresh && !baseOf(fresh, b.id)) {
            after(a, ctx);
            return { ok: true, text: 'Die Basis ist wieder privat; ihre Codes stehen nur noch auf diesem PC.' };
          }
          if (ambiguousError(e) && !fresh) {
            onChange();
            return {
              ok: false,
              text: 'Der Companion-Server war nicht erreichbar. Die Basis steht jetzt privat auf diesem PC; ob die geteilte noch besteht, zeigt der nächste Abruf (dann ggf. eine der beiden löschen).',
            };
          }
          if (!refused(e, 'not_found')) {
            // am Server blieb sie: die lokale Kopie wieder zurücknehmen (Anker wie vorher, eingefügte Codes weg)
            const again2 = local.anchor(ctx, anchorId, b.id, ownerKey(a));
            if (!again2.ok) log('app', 'Basen: Rücknahme des Ankers fehlgeschlagen');
            undo();
            after(a, ctx);
            const r = refusal(a, ctx, e);
            return { ok: false, text: `Nicht zurückgeholt, die geteilte Basis bleibt: ${r.text}` };
          }
        }
        s.list = { ...s.list, bases: s.list.bases.filter((x) => x.id !== b.id) };
        after(a, ctx);
        return { ok: true, text: 'Die Basis ist wieder privat; ihre Codes stehen nur noch auf diesem PC.' };
      }
      return { ok: false, text: 'Ungültige Eingabe.' };
    },

    async setCodeVisibility(ctx, baseId, codeId, visibility, ack) {
      const w = writable(ctx);
      if ('ok' in w) return w;
      const { a, s } = w;
      if (visibility === 'team') {
        const anchor = mineAnchors(a, ctx.relayId, ctx.wipe).find((x) => x.id === baseId);
        if (!anchor) return { ok: false, text: 'Ein Code lässt sich nur an einer geteilten Basis teilen.' };
        const b = baseOf(s, anchor.remoteId);
        if (!b) return GONE;
        if (!anchor.codes.some((c) => c.id === codeId)) return CODE_GONE;
        if (b.codes.length >= CODES_MAX)
          return { ok: false, text: `Mehr als ${CODES_MAX} geteilte Codes je Basis gehen nicht.` };
        if (!acknowledged() && !ack) return { ok: false, ask: 'confirm', text: SHARE_CODE_WARNING.join(' ') };
        if (!acknowledged()) store.write(ACK_KEY, true);
        const r = await local.handOver(ctx, baseId, codeId, async (label, code) => {
          try {
            await a.api.createCode!(ctx.relayId, ctx.wipe, b.id, label, code);
            return { ok: true };
          } catch (e) {
            const r = refusal(a, ctx, e, ownerOf(b));
            if (!ambiguousError(e)) return r;
            // Nacharbeit RCP-0055: vielleicht angelegt; nur wenn der neue Stand einen neuen Code dieser Bezeichnung
            // zeigt, gilt er als geteilt (dann wird er lokal gelöscht), sonst bleibt er lokal
            const before = new Set(b.codes.map((c) => c.id));
            const fresh = await recheck(a, ctx);
            const now2 = fresh && baseOf(fresh, b.id);
            return now2?.codes.some((c) => !before.has(c.id) && c.label === label) ? { ok: true } : r;
          }
        });
        after(a, ctx);
        return r.ok ? { ok: true, text: 'Code geteilt. Auf diesem PC steht er nicht mehr.' } : r;
      }
      const b = baseOf(s, baseId);
      if (!b) return GONE;
      if (b.owner !== 'self') return { ok: false, text: 'Nur Codes eigener Basen lassen sich auf „privat“ stellen.' };
      if (!b.codes.some((c) => c.id === codeId)) return CODE_GONE;
      const label = b.codes.find((c) => c.id === codeId)!.label;
      const anchor = mineAnchors(a, ctx.relayId, ctx.wipe).find((x) => x.remoteId === b.id);
      if ((anchor?.codes.length ?? 0) >= CODES_MAX) {
        return { ok: false, text: `Mehr als ${CODES_MAX} private Codes je Basis gehen nicht.` };
      }
      const got = await fetchCode(a, ctx, b, codeId);
      if (!got.ok) return { ok: false, text: `Nicht zurückgeholt: ${got.text}` };
      const made = anchor ? undefined : local.newAnchor(ctx, b.id, b.name, ownerKey(a));
      if (made && !made.ok) return made;
      const anchorId = anchor?.id ?? (made as { ok: true; id: number }).id;
      const inserted = local.insertCode(ctx, anchorId, { label, code: got.code });
      if (!inserted.ok) {
        if (made) local.dropAnchor(ctx, anchorId);
        return { ok: false, text: `Nicht zurückgeholt: ${inserted.text}` };
      }
      try {
        await a.api.deleteCode!(ctx.relayId, ctx.wipe, b.id, codeId);
      } catch (e) {
        // Nacharbeit RCP-0055: nach einem Netzfehler erst nachsehen (wie bei der Basis)
        const fresh = ambiguousError(e) ? await recheck(a, ctx) : s;
        const still = fresh ? baseOf(fresh, b.id)?.codes.some((c) => c.id === codeId) === true : true;
        if (ambiguousError(e) && fresh && !still) {
          after(a, ctx);
          return { ok: true, text: 'Der Code ist wieder privat und steht nur auf diesem PC.' };
        }
        if (ambiguousError(e) && !fresh) {
          onChange();
          return {
            ok: false,
            text: 'Der Companion-Server war nicht erreichbar. Der Code steht jetzt privat auf diesem PC; ob der geteilte noch besteht, zeigt der nächste Abruf.',
          };
        }
        if (!refused(e, 'not_found')) {
          local.removeCode(ctx, anchorId, inserted.id);
          if (made) local.dropAnchor(ctx, anchorId);
          after(a, ctx);
          return { ok: false, text: `Nicht zurückgeholt, der Code bleibt geteilt: ${refusal(a, ctx, e).text}` };
        }
      }
      after(a, ctx);
      return { ok: true, text: 'Der Code ist wieder privat und steht nur auf diesem PC.' };
    },

    async save(ctx, remoteId, input) {
      const w = writable(ctx);
      if ('ok' in w) return w;
      const { a, s, st } = w;
      const b = baseOf(s, remoteId);
      if (!b) return GONE;
      if (!b.writable) return { ok: false, text: staleText(b.owner) };
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, text: 'Ungültige Eingabe.' };
      const r = input as Partial<SharedBaseInput>;
      if (typeof r.name !== 'string' || (r.note !== undefined && typeof r.note !== 'string')) {
        return { ok: false, text: 'Ungültige Eingabe.' };
      }
      const markerId = r.markerId ?? null;
      if (markerId !== null && !(typeof markerId === 'number' && Number.isInteger(markerId) && markerId < 0)) {
        return { ok: false, text: 'Eine geteilte Basis zeigt nur auf geteilte Marker.' };
      }
      if (markerId !== null && !st.choices.markers.some((m) => m.id === markerId)) {
        return { ok: false, text: 'Den Marker gibt es auf dieser Karte nicht (mehr).' };
      }
      const anchor =
        b.owner === 'self' ? mineAnchors(a, ctx.relayId, ctx.wipe).find((x) => x.remoteId === b.id) : undefined;
      // Geräte und Kameras gehören zum eigenen PC (nur am Anker); vorab prüfen, damit nichts halb gespeichert wird
      if (anchor && (r.devices !== undefined || r.cameras !== undefined)) {
        const check = local.saveAnchor(ctx, anchor.id, {
          name: anchor.name,
          devices: r.devices ?? anchor.devices.map((d) => d.entityId),
          cameras: r.cameras ?? anchor.cameras.map((c) => c.id),
        });
        if (!check.ok) return check;
      }
      // einen Marker, den du nicht siehst, lässt die App stehen
      const send = b.markerId !== null || markerId !== null ? { markerId: markerId === null ? null : -markerId } : {};
      try {
        await a.api.updateBase!(
          ctx.relayId,
          ctx.wipe,
          b.id,
          { name: r.name, note: r.note ?? '', ...send },
          b.updatedAt,
        );
      } catch (e) {
        if (refused(e, 'name_taken')) return { ok: false, text: 'Eine geteilte Basis mit diesem Namen gibt es schon.' };
        return refusal(a, ctx, e, ownerOf(b));
      }
      if (anchor) {
        local.saveAnchor(ctx, anchor.id, {
          name: r.name,
          devices: r.devices ?? anchor.devices.map((d) => d.entityId),
          cameras: r.cameras ?? anchor.cameras.map((c) => c.id),
        });
      }
      after(a, ctx);
      return { ok: true };
    },

    async remove(ctx, remoteId) {
      const w = writable(ctx);
      if ('ok' in w) return w;
      const { a, s } = w;
      const b = baseOf(s, remoteId);
      const anchor = mineAnchors(a, ctx.relayId, ctx.wipe).find((x) => x.remoteId === remoteId);
      if (!b) return GONE;
      if (!b.writable) return { ok: false, text: staleText(b.owner) };
      try {
        await a.api.deleteBase!(ctx.relayId, ctx.wipe, b.id, b.updatedAt);
      } catch (e) {
        if (!refused(e, 'not_found')) return refusal(a, ctx, e, ownerOf(b));
      }
      if (anchor) local.dropAnchor(ctx, anchor.id);
      s.list = { ...s.list, bases: s.list.bases.filter((x) => x.id !== b.id) };
      after(a, ctx);
      return { ok: true };
    },

    async saveCode(ctx, remoteBaseId, codeId, input, ack) {
      const w = writable(ctx);
      if ('ok' in w) return w;
      const { a, s } = w;
      const b = baseOf(s, remoteBaseId);
      if (!b) return GONE;
      if (!b.writable) return { ok: false, text: staleText(b.owner) };
      if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, text: 'Ungültige Eingabe.' };
      const r = input as { label?: unknown; code?: unknown };
      const code = r.code ?? null;
      if (typeof r.label !== 'string' || (code !== null && typeof code !== 'string')) {
        return { ok: false, text: 'Ungültige Eingabe.' };
      }
      if (code !== null && !/^\d{4,8}$/.test(code.trim())) {
        return { ok: false, text: 'Ein Code besteht aus 4 bis 8 Ziffern.' };
      }
      try {
        if (codeId === null) {
          if (code === null) return { ok: false, text: 'Ein Code besteht aus 4 bis 8 Ziffern.' };
          if (b.codes.length >= CODES_MAX)
            return { ok: false, text: `Mehr als ${CODES_MAX} Codes je Basis gehen nicht.` };
          // ein neuer geteilter Code ist ein Teilen: erst nach der Rückfrage
          if (!acknowledged() && !ack) return { ok: false, ask: 'confirm', text: SHARE_CODE_WARNING.join(' ') };
          if (!acknowledged()) store.write(ACK_KEY, true);
          await a.api.createCode!(ctx.relayId, ctx.wipe, b.id, r.label.trim(), code.trim());
        } else {
          if (!b.codes.some((c) => c.id === codeId)) return CODE_GONE;
          await a.api.updateCode!(
            ctx.relayId,
            ctx.wipe,
            b.id,
            codeId,
            r.label.trim(),
            code === null ? null : code.trim(),
          );
        }
      } catch (e) {
        return refusal(a, ctx, e, ownerOf(b));
      }
      after(a, ctx);
      return { ok: true };
    },

    async removeCode(ctx, remoteBaseId, codeId) {
      const w = writable(ctx);
      if ('ok' in w) return w;
      const { a, s } = w;
      const b = baseOf(s, remoteBaseId);
      if (!b) return GONE;
      if (!b.writable) return { ok: false, text: staleText(b.owner) };
      if (!b.codes.some((c) => c.id === codeId)) return CODE_GONE;
      try {
        await a.api.deleteCode!(ctx.relayId, ctx.wipe, b.id, codeId);
      } catch (e) {
        if (!refused(e, 'not_found')) return refusal(a, ctx, e, ownerOf(b));
      }
      after(a, ctx);
      return { ok: true };
    },

    async reveal(ctx, remoteBaseId, codeId) {
      const c = codeAccess(ctx, remoteBaseId, codeId);
      if ('ok' in c) return c;
      const r = await fetchCode(c.a, ctx, c.b, codeId);
      // „zuletzt angezeigt“ ändert sich
      refresh(c.a, ctx.relayId, ctx.wipe, true);
      return r;
    },

    async copy(ctx, remoteBaseId, codeId) {
      const c = codeAccess(ctx, remoteBaseId, codeId);
      if ('ok' in c) return c;
      const r = await local.copyFrom(() => fetchCode(c.a, ctx, c.b, codeId));
      refresh(c.a, ctx.relayId, ctx.wipe, true);
      return r;
    },

    setShowTeam(on) {
      store.write(SHOW_KEY, on);
      onChange();
      return { ok: true };
    },

    async deleteMine() {
      const a = opts.access();
      if (!usable(a) || !a.api.deleteMyBases) return { ok: false, text: NO_TEAM };
      let r: { bases: number; codes: number };
      try {
        r = await a.api.deleteMyBases();
      } catch (e) {
        log('companion', `Geteilte Basen: Löschen fehlgeschlagen (${kind(e)})`);
        return { ok: false, text: problemText(e) };
      }
      const kept = local.unanchorAll(ownerKey(a));
      stand = undefined;
      lastTry = undefined;
      onChange();
      const what = `${r.bases === 1 ? '1 geteilte Basis' : `${r.bases} geteilte Basen`} und ${r.codes === 1 ? '1 Code' : `${r.codes} Codes`}`;
      return {
        ok: true,
        text: `Am Companion-Server gelöscht: ${what}.${kept > 0 ? ` ${kept === 1 ? '1 Basis bleibt' : `${kept} Basen bleiben`} als private Basis auf diesem PC (ohne Notiz und geteilte Codes).` : ''}`,
      };
    },

    markerNames(relayId, wipe) {
      const out = new Map<number, string>();
      const a = opts.access();
      if (!usable(a)) return out;
      const s = standOf(a, relayId, wipe);
      for (const b of s?.list.bases ?? []) {
        if (b.markerId === null || (b.owner !== 'self' && !showTeam())) continue;
        out.set(-b.markerId, b.name);
      }
      return out;
    },
  };
}
