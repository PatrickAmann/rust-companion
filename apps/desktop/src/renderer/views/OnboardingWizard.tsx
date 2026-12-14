// Einrichtungs-Assistent (RCP-0058, seit RCP-0061 mit festem Ablauf): Rust+-Account, Companion-Server, „Piscord“ nur,
// wenn der Server dich als Betreiber meldet, Rust-Client, Zusammenfassung. Er ist nur Führung: jeder Schritt zeigt
// dieselben Bausteine wie die Einstellungen und liest den Stand aus deren Brücken-Aufrufen. Überlagert den Inhalt des
// Hauptfensters; kein eigenes Fenster.
import { IconCheck } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import type { AppState, AutoServerState, CompanionState, ServerSetupState } from '../../shared/api.js';
import { onboardingSteps, ONBOARDING_STEP_LABEL, type OnboardingStep } from '../../shared/onboarding.js';
import { onChangedReload } from '../changed.js';
import { Notice, type Actions } from '../ui.js';
import { Companion, RustAccount, RustClient, ServerSetup } from './SettingsView.js';

/** Der Stand ändert sich auch ohne Meldung (Anmeldung im Fenster, Rolle am Server): regelmäßig nachsehen */
const POLL_MS = 3_000;

/** Stand der Einstellungen, soweit der Assistent ihn zeigt; `undefined`: noch nicht geladen (oder nicht nötig) */
interface Status {
  companion?: CompanionState;
  setup?: ServerSetupState;
  client?: AutoServerState;
}

/**
 * Lädt den Stand der Schritte. `serverSetup()` lässt den Hauptprozess den Server fragen (höchstens alle 30 s, wie in
 * den Einstellungen): nur, wenn die App per Steam angemeldet ist. Ob du Betreiber bist, sagt allein der Server.
 */
function useStatus(): Status {
  const [status, setStatus] = useState<Status>({});
  const load = useCallback(() => {
    const quiet = <T,>(p: Promise<T>) => p.catch(() => undefined);
    return Promise.all([quiet(window.rc.companion()), quiet(window.rc.autoServer())])
      .then(async ([companion, client]) => {
        const setup = companion?.configured ? await quiet(window.rc.serverSetup()) : undefined;
        return { companion, setup, client };
      })
      .then(setStatus);
  }, []);
  useEffect(() => {
    void load();
    const off = onChangedReload(load);
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load]);
  return status;
}

/** Ist der Schritt erledigt, und was steht dazu in der Zeile? `null`: Schritt ohne eigenen Stand */
function stepState(step: OnboardingStep, app: AppState | undefined, s: Status): { done: boolean; text: string } | null {
  switch (step) {
    case 'link': {
      const account = app?.account;
      if (!account) return { done: false, text: 'nicht gekoppelt' };
      if (account.status === 'expired') return { done: false, text: `Kopplung von ${account.steamName} abgelaufen` };
      const n = app.servers.length;
      return {
        done: true,
        text: `gekoppelt als ${account.steamName}${n === 0 ? ', noch kein Server' : n === 1 ? ', 1 Server' : `, ${n} Server`}`,
      };
    }
    case 'companion': {
      const c = s.companion;
      if (!c) return { done: false, text: '…' };
      if (!c.configured || !c.account) {
        if (c.login.refusal === 'no_access') return { done: false, text: 'Kein Zugang (nicht im Team eines Nutzers)' };
        if (c.login.refusal === 'old_server')
          return { done: false, text: 'älterer Server, verlangt einen Beitrittscode' };
        return { done: false, text: 'nicht angemeldet' };
      }
      if (c.account.wrongAccount) return { done: false, text: 'angemeldet, aber mit einem anderen Steam-Account' };
      return { done: true, text: `angemeldet${c.account.name ? ` als ${c.account.name}` : ''} (${c.address ?? '—'})` };
    }
    case 'serverSetup': {
      const r = s.setup;
      if (!r) return { done: false, text: '…' };
      if (r.role === 'off') return { done: false, text: 'nicht am Companion-Server angemeldet' };
      if (r.role === 'unknown') return { done: false, text: 'Rolle wird abgefragt …' };
      if (r.role === 'notOperator') return { done: false, text: 'du bist kein Betreiber dieses Servers' };
      if (r.role === 'unsupported') return { done: false, text: 'ältere Server-Version, Einrichtung auf dem Host' };
      const active = r.servers.find((x) => x.active);
      const accounts = r.accounts.filter((a) => a.status !== 'expired').length;
      // RCP-0059: mit Piscord-Schalter erledigt, sobald der Bot verbunden ist und ein Rust+-Account für die Anzeige
      // gekoppelt ist (den aktiven Server wählt der Companion-Server selbst)
      const link = r.piscordLink;
      if (link) {
        if (!link.available)
          return { done: false, text: 'Betreiber, aber auf dem Host ist keine Piscord-Adresse gesetzt' };
        if (!link.enabled) return { done: false, text: 'Betreiber, Piscord aus' };
        if (link.status !== 'connected') return { done: false, text: 'Betreiber, Piscord noch nicht verbunden' };
        if (accounts === 0) return { done: false, text: 'Piscord verbunden, noch kein Rust+-Account für die Anzeige' };
        return { done: true, text: `Piscord verbunden${active ? `, aktiver Rust-Server ${active.name}` : ''}` };
      }
      if (accounts === 0) return { done: false, text: 'Betreiber, noch kein Rust+-Account am Server gekoppelt' };
      if (!active) return { done: false, text: 'Betreiber, noch kein aktiver Rust-Server' };
      return { done: true, text: `Betreiber, aktiver Rust-Server ${active.name}` };
    }
    case 'client': {
      const c = s.client;
      if (!c) return { done: false, text: '…' };
      if (!c.enabled) return { done: false, text: 'aus (Standard)' };
      const uses = [c.detect ? 'Erkennung' : null, c.fights ? 'Kämpfe' : null].filter(Boolean);
      return { done: true, text: uses.length ? `an: ${uses.join(', ')}` : 'an, aber beide Zwecke aus' };
    }
    default:
      return null;
  }
}

export function OnboardingWizard(props: {
  state: AppState | undefined;
  notice: Notice | undefined;
  actions: Actions;
  /** Schließen nach „Fertig“ oder „Später“ (gespeichert ist es dann schon) */
  onClose: () => void;
}) {
  const { state, actions } = props;
  const [current, setCurrent] = useState<OnboardingStep>('link');
  const [note, setNote] = useState<string>();
  const status = useStatus();
  const steps = onboardingSteps(status.setup?.role === 'operator');
  // „Piscord“ fällt weg, wenn der Server dich nicht (mehr) als Betreiber meldet: dann gilt der nächste Schritt
  const step = steps.includes(current) ? current : 'client';
  const index = steps.indexOf(step);
  const own = stepState(step, state, status);

  const close = (status: 'finished' | 'skipped') => {
    setNote(undefined);
    window.rc
      .setOnboarding({ status })
      .then(props.onClose, (e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
  };
  const go = (to: number) => {
    setCurrent(steps[Math.max(0, Math.min(to, steps.length - 1))]!);
    document.querySelector('[data-testid=onboarding] .wbody')?.scrollTo({ top: 0 });
  };

  return (
    <div className="wlayer" data-testid="onboarding" data-step={step}>
      <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
        <div className="whead">
          <div>
            <h1 id="onboarding-title">Einrichtung</h1>
            <div className="sub">
              Rust+-Account koppeln und am Companion-Server anmelden. Jeder Schritt lässt sich überspringen und später
              in den Einstellungen nachholen.
            </div>
          </div>
          <button type="button" className="btn" data-testid="onboarding-later" onClick={() => close('skipped')}>
            Später
          </button>
        </div>
        <ol className="wsteps" aria-label="Schritte">
          {steps.map((st, i) => {
            const done = stepState(st, state, status)?.done ?? false;
            return (
              <li
                key={st}
                className={`${i === index ? 'on' : ''}${done ? ' done' : ''}`}
                aria-current={i === index ? 'step' : undefined}
                data-testid="onboarding-step"
                data-step={st}
                data-done={done}
              >
                <span className="wnum">{done ? <IconCheck size={12} stroke={2.5} aria-hidden="true" /> : i + 1}</span>
                {ONBOARDING_STEP_LABEL[st]}
              </li>
            );
          })}
        </ol>
        <div className="wbody">
          {own ? (
            <div className={`wstate${own.done ? ' ok' : ''}`} role="status" data-testid="onboarding-step-status">
              {own.done ? <IconCheck size={14} stroke={2.5} aria-hidden="true" /> : null}
              {own.done ? 'Erledigt: ' : 'Stand: '}
              {own.text}
            </div>
          ) : null}
          {step === 'link' ? (
            <div className="stack">
              <div className="k">
                Die App liest alles über Rust+, mit deinem eigenen Steam-Account. Ein eigenes Fenster zeigt die
                Anmeldung bei Steam; die App sieht dein Passwort nicht.
              </div>
              <Notice notice={props.notice} />
              <RustAccount state={state} actions={actions} compact />
              <div className="panel" data-testid="onboarding-pair-hint">
                <h2>Rust-Server koppeln</h2>
                <div className="k">
                  {state?.servers.length
                    ? `Gekoppelt: ${state.servers.map((s) => s.name).join(', ')}. Weitere Server koppelst du jederzeit im Spiel.`
                    : 'Noch kein Server gekoppelt. Im Spiel: Esc → Rust+ → „Pair with Server“. Der Server erscheint danach von selbst in der App.'}
                </div>
              </div>
            </div>
          ) : step === 'companion' ? (
            <div className="stack">
              <div className="k">
                Über den Companion-Server teilst du mit deinem Team die Trackerliste, Marker und Basen; nur so gibt es
                „Spieler &amp; Tracker“. Die Adresse bekommst du von dem, der ihn betreibt. Zugang hast du, wenn du im
                Spiel im Team eines Nutzers des Servers bist; wer sich auf einem neuen Server als Erster anmeldet, wird
                sein Betreiber.
              </div>
              <div className="m" data-testid="onboarding-companion-data">
                Was dabei an den Server geht: Name und Kennung des aktiven Rust-Servers und SteamIDs und Namen deines
                Teams aus Rust+; was du ausdrücklich teilst (Tracker, Marker, Basen, Türcodes) ebenso. Nie: dein
                Rust+-Token, Spieler-Token, Positionen, Spieler außerhalb deines Teams.
              </div>
              <Companion compact />
            </div>
          ) : step === 'serverSetup' ? (
            <div className="stack">
              <div className="k">
                Nur nötig, wenn der Companion-Server Daten in Piscord anzeigen soll: dafür braucht er den Bot-Code aus
                Piscord und einen eigenen Rust+-Account für die Anzeige. Den aktiven Rust-Server wählt er von selbst (er
                folgt dem Haupt-Account); die Piscord-Adresse setzt der Betreiber auf dem Host (RC_PISCORD_URL).
              </div>
              <div className="m" data-testid="onboarding-operator-hint">
                Diesen Schritt siehst du, weil der Companion-Server dich als Betreiber meldet (wer sich auf einem neuen
                Server als Erster angemeldet hat; weitere macht der Mensch am Host dazu).
              </div>
              <ServerSetup />
            </div>
          ) : step === 'client' ? (
            <div className="stack">
              <div className="k">
                Freiwillig und anfangs aus: Liest die App das Log des Rust-Clients auf diesem PC, erkennt sie den
                Server, auf dem du spielst, und wertet deine Kämpfe aus. Sie liest nur und gibt nichts ins Spiel ein.
              </div>
              <RustClient focus={0} />
            </div>
          ) : (
            <div className="stack" data-testid="onboarding-summary">
              <div className="k">
                Alles lässt sich später in den Einstellungen ändern, auch „Einrichtung erneut durchgehen“.
              </div>
              <div className="panel">
                <div className="loglist">
                  {steps.map((st) => {
                    const r = stepState(st, state, status);
                    if (!r) return null;
                    return (
                      <div
                        className="line"
                        key={st}
                        data-testid="onboarding-summary-row"
                        data-step={st}
                        data-done={r.done}
                      >
                        <div className="grow">
                          <span className="sel">{ONBOARDING_STEP_LABEL[st]}</span>
                          <div className="m">{r.text}</div>
                        </div>
                        <span className={`badge${r.done ? ' on' : ''}`}>
                          {r.done ? 'eingerichtet' : 'übersprungen'}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}
          {note ? (
            <div className="m warn" role="status">
              {note}
            </div>
          ) : null}
        </div>
        <div className="wfoot">
          {index > 0 ? (
            <button type="button" className="btn" data-testid="onboarding-back" onClick={() => go(index - 1)}>
              Zurück
            </button>
          ) : (
            <span />
          )}
          {step === 'summary' ? (
            <button type="button" className="btn pri" data-testid="onboarding-finish" onClick={() => close('finished')}>
              Fertig
            </button>
          ) : (
            <button
              type="button"
              className={`btn${own?.done ? ' pri' : ''}`}
              data-testid="onboarding-next"
              data-skip={!own?.done}
              onClick={() => go(index + 1)}
            >
              {own?.done ? 'Weiter' : 'Überspringen'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
