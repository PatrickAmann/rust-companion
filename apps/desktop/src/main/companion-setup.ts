// „Server einrichten“ (RCP-0057): Betreiber koppeln Rust+-Accounts am Companion-Server, entkoppeln sie, wählen den
// Haupt-Account und den aktiven Rust-Server. Ob jemand Betreiber ist, sagt der Server (`GET /api/v1/setup`: 200 oder
// 403 `not_operator`); Nicht-Betreiber sehen nur einen Hinweis.
//
// Koppeln ist eine zweite, eigene Anmeldung für den Server: dasselbe Facepunch-Fenster wie bei der eigenen Kopplung
// der App (`login.ts`, eigene Sitzung nur im Speicher), der Code aus dem Rücksprung geht genau einmal im Rumpf von
// `POST /api/v1/setup/accounts` an den Server, der ihn bei Facepunch einlöst. Die App löst ihn nie selbst ein, kennt
// das Token des Servers also nie, und sie verwendet nie ihr eigenes gespeichertes Rust+-Token. Rücksprung und Code
// stehen nur in lokalen Variablen dieses Aufrufs: nie in der Datenbank, nie im Log, nie in einer Antwort an die
// Oberfläche. Ins Log gehen nur feste Texte mit Art und Statuscode.
//
// RCP-0060: Ist der Nutzer Betreiber, Piscord am Server verfügbar und dort noch kein gültiger Rust+-Account gekoppelt,
// bietet die App die Kopplung an (`offer`, ein Klick öffnet das Fenster). „Erneuern“ der eigenen Kopplung erneuert als
// Betreiber im selben Zug den Account gleicher SteamID am Server (`renewAlso`); das ist wieder die eigene Anmeldung für
// den Server, nie das Token der App.
//
// RCP-0059 (Abschnitt „Piscord“): Piscord am Server an/aus und Bot-Code einlösen (`PUT /api/v1/setup/piscord`), die
// Automatik des aktiven Servers (`PUT /api/v1/setup/auto`). Der Bot-Code ist ein Geheimnis wie der Code oben: er steht
// nur in diesem Aufruf, geht genau einmal im Rumpf an den Server, nie in Datenbank, Log oder Antwort an die Oberfläche.
import type { Log } from '@rust-companion/core/log.js';
import { CODE_PATTERN, codeFromInput } from '@rust-companion/core/rustplus/ports.js';
import type { ActionResult, ServerSetupResult, ServerSetupState } from '../shared/api.js';
import { BOT_CODE_RE, CompanionError, type CompanionSetup, type CompanionSetupApi } from './companion-api.js';
import { problemText, shortSteamId } from './companion.js';

/** So oft fragt die App den Server höchstens, solange die Einstellungen offen sind */
export const SETUP_POLL_MS = 30_000;
/** Hinweis „läuft ab“ und „Erneuern“ so lange vor dem Ablauf einer Kopplung */
export const EXPIRY_HINT_MS = 7 * 24 * 3_600_000;

export interface DesktopServerSetup {
  /** Stand für die Oberfläche; ist der letzte Abruf älter als 30 s, fragt die App im Hintergrund neu */
  state(): ServerSetupState;
  /** Fragt den Server sofort */
  refresh(): Promise<void>;
  /** Facepunch-Fenster öffnen und das Ergebnis an den Server übergeben */
  link(allowOther: boolean): Promise<ServerSetupResult>;
  /**
   * RCP-0060: nach dem Erneuern der eigenen Kopplung (SteamID `steamId`): ist der Nutzer Betreiber und am Server ein
   * Account derselben SteamID gekoppelt, gleich auch ihn erneuern (Fenster ohne weitere Rückfrage). `undefined`: nicht
   * zutreffend (kein Betreiber, kein solcher Account, kein Fenster), dann geschieht nichts.
   */
  renewAlso(steamId: string): Promise<ServerSetupResult | undefined>;
  unlink(id: number): Promise<ActionResult>;
  setMain(id: number): Promise<ActionResult>;
  setServer(id: number): Promise<ActionResult>;
  /** RCP-0059: Piscord am Server an/aus, optional mit Bot-Code (nur mit `enabled`) */
  setPiscord(enabled: boolean, code?: string): Promise<ActionResult>;
  /** RCP-0059: Automatik des aktiven Servers an/aus */
  setAuto(enabled: boolean): Promise<ActionResult>;
}

const kindOf = (e: unknown): string =>
  e instanceof CompanionError
    ? `${e.kind}${e.detail.status ? ` (HTTP ${e.detail.status})` : ''}${e.kind === 'refused' && e.detail.code ? ` ${e.detail.code}` : ''}`
    : 'Fehler';
const refused = (e: unknown, code: string): boolean =>
  e instanceof CompanionError && e.kind === 'refused' && e.detail.code === code;

const NOT_OPERATOR = 'Nur Betreiber des Companion-Servers richten ihn ein.';
/** RCP-0059: Texte zu den Fehlerkennungen von `PUT /setup/piscord` (ohne den Code) */
const PISCORD_REFUSED: Record<string, string> = {
  bot_code_invalid:
    'Piscord hat den Bot-Code abgelehnt (ungültig, abgelaufen oder schon benutzt). Erzeuge in Piscord unter Bots einen neuen Code; er gilt 24 Stunden und nur einmal.',
  piscord_unavailable:
    'Auf dem Host des Companion-Servers ist keine Piscord-Adresse gesetzt (RC_PISCORD_URL). Das erledigt der Betreiber dort.',
  piscord_unreachable: 'Piscord ist vom Companion-Server aus nicht erreichbar; nichts geändert.',
  piscord_refused: 'Piscord hat die Anmeldung des Bots abgelehnt; nichts geändert.',
  busy: 'Eine Änderung an Piscord läuft schon.',
};
/** RCP-0069: der Server löst gerade keinen Code ein, weil Facepunch abgelehnt hat (HTTP 423/429) */
const LINK_LOCKED =
  'Facepunch nimmt für den Companion-Server gerade keine Registrierung an. Bitte später erneut versuchen; weitere Versuche können die Sperre verlängern.';
const OTHER_ACCOUNT =
  'Im Facepunch-Fenster war ein anderer Steam-Account angemeldet als deiner. Willst du bewusst einen anderen Account koppeln (z. B. einen Zweit-Account für den Server), setze „Anderen Account koppeln“ und melde dich erneut an.';

export function createCompanionSetup(opts: {
  /** Zugang zum hinterlegten Server (`companion.setupAccess()`); `undefined`: keiner oder ohne die Wege */
  access: () => { api: CompanionSetupApi; key: string } | undefined;
  /** Ist ein Companion-Server hinterlegt? */
  configured: () => boolean;
  /**
   * Öffnet das Facepunch-Anmeldefenster (dasselbe wie bei der eigenen Kopplung, `login.ts`) und liefert die Adresse des
   * Rücksprungs mit Code; `null`: geschlossen. Ohne Angabe gibt es kein Koppeln (Tests ohne Fenster).
   */
  window?: () => Promise<string | null>;
  now: () => number;
  log: Log;
  onChange: () => void;
}): DesktopServerSetup {
  const { now, log, onChange } = opts;
  let key: string | undefined;
  let data: { value: CompanionSetup; at: number } | undefined;
  let role: ServerSetupState['role'] = 'unknown';
  let problem: string | null = null;
  let lastTry = -Infinity;
  let fetching = false;
  let busy: ServerSetupState['busy'] = null;

  /** Neuer Server oder neues Token: alter Stand gilt nicht mehr */
  function current(): { api: CompanionSetupApi; key: string } | undefined {
    const a = opts.access();
    if (a?.key !== key) {
      key = a?.key;
      data = undefined;
      role = 'unknown';
      problem = null;
      lastTry = -Infinity;
    }
    return a;
  }

  async function refresh(): Promise<void> {
    const a = current();
    if (!a || fetching) return;
    fetching = true;
    lastTry = now();
    try {
      const value = await a.api.setup();
      if (current()?.key !== a.key) return;
      data = { value, at: now() };
      role = 'operator';
      problem = null;
    } catch (e) {
      if (current()?.key !== a.key) return;
      if (refused(e, 'not_operator')) {
        role = 'notOperator';
        data = undefined;
        problem = null;
      } else if (e instanceof CompanionError && e.kind === 'refused' && e.detail.status === 404) {
        role = 'unsupported';
        data = undefined;
        problem = null;
      } else {
        log('companion', `Server einrichten: Abruf fehlgeschlagen: ${kindOf(e)}`);
        problem = problemText(e);
      }
    } finally {
      fetching = false;
      onChange();
    }
  }

  function state(): ServerSetupState {
    const a = current();
    const base = {
      accounts: [],
      servers: [],
      connection: null,
      piscord: null,
      piscordLink: null,
      autoServer: null,
      at: null,
      busy,
      canLink: opts.window !== undefined,
      offer: false,
    };
    if (!opts.configured()) return { ...base, role: 'off', problem: null };
    if (!a) return { ...base, role: 'unsupported', problem: null };
    if (!fetching && now() - lastTry >= SETUP_POLL_MS) void refresh();
    if (role !== 'operator' || !data) return { ...base, role, problem };
    const t = now();
    const v = data.value;
    const count = (ids: number[], known: Set<number>) => ids.filter((x) => known.has(x)).length;
    const serverIds = new Set(v.servers.map((s) => s.id));
    const accountIds = new Set(v.accounts.map((s) => s.id));
    // RCP-0060: Angebot nur mit Piscord am Server (Adresse gesetzt; ältere Server: `piscord`) und ohne gültigen Account
    const piscordReady = v.piscordLink ? v.piscordLink.available : v.piscord;
    const offer = base.canLink && piscordReady && !v.accounts.some((x) => x.status === 'active');
    return {
      ...base,
      offer,
      role,
      problem,
      at: data.at,
      piscord: v.piscord,
      piscordLink: v.piscordLink ? { ...v.piscordLink } : null,
      autoServer: v.autoServer
        ? {
            enabled: v.autoServer.enabled,
            hint: v.autoServer.hint ? { ...v.autoServer.hint } : null,
            last: v.autoServer.last ? { at: v.autoServer.last.at, server: v.autoServer.last.server.name } : null,
          }
        : null,
      accounts: v.accounts.map((x) => ({
        id: x.id,
        steamName: x.steamName,
        steamId: shortSteamId(x.steamId),
        status: x.status,
        expiresAt: x.expiresAt,
        linkedAt: x.linkedAt,
        main: x.main,
        via: x.via,
        servers: count(x.servers, serverIds),
        expiresSoon: x.status === 'expired' || x.expiresAt - t <= EXPIRY_HINT_MS,
      })),
      servers: v.servers.map((s) => ({
        id: s.id,
        name: s.name,
        active: s.active,
        pairedAt: s.pairedAt,
        accounts: count(s.accounts, accountIds),
      })),
      connection: {
        server: v.connection.server?.name ?? null,
        connected: v.connection.connected,
        since: v.connection.since,
        reason: v.connection.reason,
      },
    };
  }

  /** Gemeinsamer Ablauf der Änderungen: Fehler als Text, danach neu fragen */
  async function change(what: string, fn: (api: CompanionSetupApi) => Promise<string>): Promise<ActionResult> {
    const a = current();
    if (!a) return { ok: false, text: 'Kein Companion-Server mit Einrichtung hinterlegt.' };
    if (busy) return { ok: false, text: 'Eine Kopplung läuft gerade.' };
    try {
      const text = await fn(a.api);
      await refresh();
      return { ok: true, text };
    } catch (e) {
      log('companion', `Server einrichten: ${what} fehlgeschlagen: ${kindOf(e)}`);
      if (refused(e, 'not_operator')) {
        role = 'notOperator';
        onChange();
        return { ok: false, text: NOT_OPERATOR };
      }
      void refresh();
      return { ok: false, text: problemText(e) };
    }
  }

  /** Facepunch-Fenster öffnen und den Code einmal an den Server geben (Koppeln und Erneuern) */
  async function linkNow(allowOther: boolean): Promise<ServerSetupResult> {
    const a = current();
    if (!a) return { ok: false, text: 'Kein Companion-Server mit Einrichtung hinterlegt.' };
    if (!opts.window) return { ok: false, text: 'Koppeln geht nur in der App mit Anmeldefenster.' };
    if (role === 'notOperator') return { ok: false, text: NOT_OPERATOR };
    if (busy) return { ok: false, text: 'Eine Kopplung läuft gerade.' };
    busy = 'window';
    onChange();
    try {
      // Rücksprung und Code nur in diesem Aufruf: nirgends gespeichert, nie im Log
      const returned = await opts.window();
      if (returned === null) return { ok: false, text: 'Abgebrochen.' };
      const code = codeFromInput(returned);
      if (!CODE_PATTERN.test(code)) {
        return { ok: false, text: 'Die Anmeldung lieferte keinen gültigen Code. Bitte noch einmal koppeln.' };
      }
      if (current()?.key !== a.key) return { ok: false, text: 'Der Companion-Server wurde inzwischen geändert.' };
      busy = 'link';
      onChange();
      const r = await a.api.setupLink(code, allowOther === true);
      log('companion', `Server einrichten: Rust+-Account ${r.renewed ? 'erneuert' : 'gekoppelt'}`);
      await refresh();
      return {
        ok: true,
        text: `${r.account.steamName || 'Account'} ist am Companion-Server ${r.renewed ? 'erneuert' : 'gekoppelt'}, gültig bis ${new Date(r.account.expiresAt).toLocaleDateString('de-DE')}.`,
      };
    } catch (e) {
      log('companion', `Server einrichten: Koppeln fehlgeschlagen: ${kindOf(e)}`);
      if (refused(e, 'other_account')) return { ok: false, other: true, text: OTHER_ACCOUNT };
      if (refused(e, 'link_locked')) return { ok: false, text: LINK_LOCKED };
      if (refused(e, 'not_operator')) {
        role = 'notOperator';
        return { ok: false, text: NOT_OPERATOR };
      }
      return { ok: false, text: problemText(e) };
    } finally {
      busy = null;
      onChange();
    }
  }

  return {
    state,
    refresh,

    link: (allowOther) => linkNow(allowOther),

    async renewAlso(steamId) {
      if (!opts.window || !current()) return undefined;
      // der Stand kann älter sein (oder fehlen): einmal frisch fragen, dann entscheiden
      await refresh();
      if (role !== 'operator' || !data?.value.accounts.some((x) => x.steamId === steamId)) return undefined;
      return linkNow(false);
    },

    unlink: (id) =>
      change('Entkoppeln', async (api) => {
        const r = await api.setupUnlink(id);
        log('companion', 'Server einrichten: Rust+-Account entkoppelt');
        return r.unregistered
          ? 'Kopplung am Companion-Server entfernt.'
          : 'Kopplung am Companion-Server entfernt (die Abmeldung bei Facepunch ist fehlgeschlagen).';
      }),

    setMain: (id) =>
      change('Haupt-Account', async (api) => {
        const r = await api.setupMain(id);
        log('companion', 'Server einrichten: Haupt-Account gesetzt');
        return `Haupt-Account: ${r.steamName || 'Account'}.`;
      }),

    setServer: (id) =>
      change('Aktiver Server', async (api) => {
        const r = await api.setupServer(id);
        log('companion', 'Server einrichten: aktiver Server gesetzt');
        return `Aktiver Server am Companion-Server: ${r.name}. Piscord zeigt jetzt diesen Server, und sein Team gilt als das Team des Servers.`;
      }),

    async setPiscord(enabled, code) {
      const a = current();
      if (!a) return { ok: false, text: 'Kein Companion-Server mit Einrichtung hinterlegt.' };
      if (role === 'notOperator') return { ok: false, text: NOT_OPERATOR };
      if (busy) return { ok: false, text: 'Eine Änderung läuft gerade.' };
      // der Code nur in diesem Aufruf; eine andere Form geht nicht hinaus (und steht in keiner Meldung)
      const secret = code === undefined ? undefined : code.trim();
      if (secret !== undefined && !enabled) return { ok: false, text: 'Ein Bot-Code gilt nur zusammen mit „aktiv“.' };
      if (secret !== undefined && !BOT_CODE_RE.test(secret)) {
        return {
          ok: false,
          text: 'Das sieht nicht wie ein Bot-Code aus Piscord aus (8 bis 128 Zeichen aus Buchstaben, Ziffern, - und _).',
        };
      }
      busy = 'piscord';
      onChange();
      try {
        const r = await a.api.setupPiscord(enabled, secret);
        log(
          'companion',
          `Piscord: ${r.result === 'redeemed' ? 'Bot-Code eingelöst' : r.result === 'enabled' ? 'eingeschaltet' : 'ausgeschaltet'}`,
        );
        await refresh();
        if (r.result === 'disabled')
          return { ok: true, text: 'Piscord ist aus: der Companion-Server ist nicht mehr mit Piscord verbunden.' };
        if (r.result === 'redeemed')
          return { ok: true, text: 'Bot-Code eingelöst: der Bot ist jetzt mit Piscord verbunden.' };
        return {
          ok: true,
          text:
            r.link.status === 'connected'
              ? 'Piscord ist an und verbunden.'
              : r.link.status === 'needs_code'
                ? 'Piscord ist an, aber der Bot braucht noch einen Bot-Code.'
                : 'Piscord ist an; der Companion-Server verbindet sich noch.',
        };
      } catch (e) {
        log('companion', `Piscord: Änderung fehlgeschlagen: ${kindOf(e)}`);
        if (refused(e, 'not_operator')) {
          role = 'notOperator';
          return { ok: false, text: NOT_OPERATOR };
        }
        const known =
          e instanceof CompanionError && e.kind === 'refused' ? PISCORD_REFUSED[e.detail.code ?? ''] : undefined;
        void refresh();
        return { ok: false, text: known ?? problemText(e) };
      } finally {
        busy = null;
        onChange();
      }
    },

    setAuto: (enabled) =>
      change('Automatik', async (api) => {
        const r = await api.setupAuto(enabled);
        log('companion', `Piscord: Automatik des aktiven Servers ${r.enabled ? 'an' : 'aus'}`);
        return r.enabled
          ? 'Der aktive Server folgt jetzt dem Haupt-Account.'
          : 'Automatik aus: der aktive Server bleibt, bis du ihn von Hand wählst.';
      }),
  };
}
