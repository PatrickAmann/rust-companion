// Aktiver Server folgt dem Haupt-Account (RCP-0059). Meldet die App des Nutzers, dessen SteamID die des
// Haupt-Accounts ist, per Team-Meldung (`PUT /api/v1/team`) einen anderen Rust-Server als den aktiven, wechselt der
// Dienst dorthin, sofern der Haupt-Account für diesen Server ein Spieler-Token hat. Gewechselt wird über dieselbe
// Stelle wie bei der Handwahl (`App.setup.useServer`), höchstens einmal je 60 s (eine spätere Meldung wartet auf das
// Ende der Pause und wird dann neu geprüft). Abschaltbar durch Betreiber (`rust_state` `autoServer`, Standard an).
// Log ohne Relay-ID und ohne SteamID.
import { eq } from 'drizzle-orm';
import type { AppSetup, SetupAccount } from '@rust-companion/core/app.js';
import type { Db } from '@rust-companion/core/db/index.js';
import { accounts, rustState, servers } from '@rust-companion/core/db/schema.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';

export const AUTO_SERVER_KEY = 'autoServer';
/** höchstens ein Wechsel je so viele ms */
export const AUTO_SERVER_MIN_MS = 60_000;

/**
 * Warum die letzte Meldung des Haupt-Accounts nicht zum Wechsel führte: `unknown_server` der gemeldete Rust-Server ist
 * dem Companion-Server nicht bekannt (nie gekoppelt), `not_linked` der Haupt-Account hat für ihn kein Spieler-Token,
 * `expired` die Kopplung des Haupt-Accounts ist abgelaufen
 */
export type AutoServerHint = 'unknown_server' | 'not_linked' | 'expired';

export interface AutoServerState {
  enabled: boolean;
  hint: { code: AutoServerHint; server: string; at: number } | null;
  /** letzter automatischer Wechsel */
  last: { at: number; server: { id: number; name: string } } | null;
}

export interface AutoServer {
  /** nach jeder angenommenen Team-Meldung */
  reported(steamId: string, relayId: string, serverName: string): void;
  /** nach einer Handwahl (die Pause gilt auch dann) */
  manual(): void;
  state(): AutoServerState;
  setEnabled(on: boolean): AutoServerState;
  stop(): void;
}

export function createAutoServer(opts: {
  db: Db;
  setup: AppSetup;
  log: (area: string, text: string) => void;
  now?: () => number;
  /** Pause zwischen zwei Wechseln (Tests); Standard `AUTO_SERVER_MIN_MS` */
  minMs?: number;
}): AutoServer {
  const { db, setup, log } = opts;
  const now = opts.now ?? Date.now;
  const minMs = opts.minMs ?? AUTO_SERVER_MIN_MS;
  let lastSwitch = -Infinity;
  let last: AutoServerState['last'] = null;
  let hint: AutoServerState['hint'] = null;
  let pending: { steamId: string; relayId: string; serverName: string } | undefined;
  let timer: NodeJS.Timeout | undefined;

  const enabled = () => db.select().from(rustState).where(eq(rustState.key, AUTO_SERVER_KEY)).get()?.value !== '0';

  /**
   * Haupt-Account: der für den aktiven Server geltende; ohne ihn der gesetzte (`mainAccount`); ohne beide der einzige
   * gültig gekoppelte Account
   */
  function mainAccount(list: SetupAccount[]): SetupAccount | undefined {
    const main = list.find((a) => a.main);
    if (main) return main;
    const fingerprint = db.select().from(rustState).where(eq(rustState.key, 'mainAccount')).get()?.value;
    const set = fingerprint && db.select().from(accounts).where(eq(accounts.fingerprint, fingerprint)).get();
    if (set) return list.find((a) => a.steamId === set.steamId);
    const valid = list.filter((a) => a.status === 'active');
    return valid.length === 1 ? valid[0] : undefined;
  }

  function apply(steamId: string, relayId: string, serverName: string): void {
    if (!enabled()) return;
    const list = setup.accounts();
    const main = mainAccount(list);
    // nur Meldungen des Haupt-Accounts zählen; andere ändern auch den Hinweis nicht
    if (!main || main.steamId !== steamId) return;
    const name = printable(serverName, 100) || 'Rust-Server';
    const row = db.select().from(servers).where(eq(servers.relayId, relayId)).get();
    const active = db.select().from(rustState).where(eq(rustState.key, 'activeServer')).get()?.value;
    if (row && active === relayId) {
      hint = null;
      return;
    }
    if (!row) {
      hint = { code: 'unknown_server', server: name, at: now() };
      return;
    }
    if (main.status !== 'active') {
      hint = { code: 'expired', server: row.name, at: now() };
      return;
    }
    if (!main.servers.includes(row.id)) {
      hint = { code: 'not_linked', server: row.name, at: now() };
      return;
    }
    const wait = lastSwitch + minMs - now();
    if (wait > 0) {
      pending = { steamId, relayId, serverName };
      if (!timer) {
        timer = setTimeout(() => {
          timer = undefined;
          const p = pending;
          pending = undefined;
          if (p) apply(p.steamId, p.relayId, p.serverName);
        }, wait);
        timer.unref?.();
      }
      return;
    }
    const r = setup.useServer(row.id);
    if (r.code !== 'active') return;
    lastSwitch = now();
    hint = null;
    last = { at: lastSwitch, server: r.server };
    log('app', `Automatik: aktiver Server ${r.server.name} (folgt dem Haupt-Account)`);
    // Der Haupt-Account bleibt Haupt-Account: ohne gesetzten Haupt-Account gälte auf dem neuen Server sonst womöglich
    // ein anderer (der am frühesten gekoppelte mit Spieler-Token)
    if (setup.accounts().find((a) => a.main)?.id !== main.id) {
      const m = setup.setMain(main.id);
      if (m.code === 'main') log('app', `Automatik: Account #${main.id} bleibt Haupt-Account`);
    }
  }

  function state(): AutoServerState {
    return { enabled: enabled(), hint: enabled() ? hint : null, last };
  }

  return {
    reported(steamId, relayId, serverName) {
      try {
        apply(steamId, relayId, serverName);
      } catch (e) {
        log('app', `Automatik des aktiven Servers fehlgeschlagen: ${e instanceof Error ? e.name : 'Fehler'}`);
      }
    },
    manual() {
      lastSwitch = now();
      pending = undefined;
    },
    state,
    setEnabled(on) {
      const value = on ? '1' : '0';
      db.insert(rustState)
        .values({ key: AUTO_SERVER_KEY, value })
        .onConflictDoUpdate({ target: rustState.key, set: { value } })
        .run();
      if (!on) {
        pending = undefined;
        hint = null;
      }
      return state();
    },
    stop() {
      clearTimeout(timer);
      timer = undefined;
      pending = undefined;
    },
  };
}
