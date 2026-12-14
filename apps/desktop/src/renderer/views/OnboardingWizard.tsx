// Einrichtungs-Assistent (RCP-0058): führt je nach Nutzungsart durch die nötigen Einstellungen. Er ist nur Führung:
// jeder Schritt zeigt dieselben Bausteine wie die Einstellungen und liest den Stand aus deren Brücken-Aufrufen.
// Überlagert den Inhalt des Hauptfensters; kein eigenes Fenster.
import { IconCheck, IconServerCog, IconUser, IconUsersGroup, type Icon } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import type { AppState, AutoServerState, CompanionState, ServerSetupState, SteamKeyState } from '../../shared/api.js';
import {
  onboardingSteps,
  ONBOARDING_PATH_LABEL,
  ONBOARDING_STEP_LABEL,
  type OnboardingPath,
  type OnboardingStep,
} from '../../shared/onboarding.js';
import { onChangedReload } from '../changed.js';
import { Notice, type Actions } from '../ui.js';
import { Battlemetrics, Companion, RustAccount, RustClient, ServerSetup, Steam } from './SettingsView.js';

/** Der Stand ändert sich auch ohne Meldung (Anmeldung im Fenster, Rolle am Server): regelmäßig nachsehen */
const POLL_MS = 3_000;

const PATHS: { id: OnboardingPath; icon: Icon; text: string }[] = [
  {
    id: 'solo',
    icon: IconUser,
    text: 'Ohne Companion-Server. Alles bleibt auf diesem PC; für den Tracker kannst du eigene Token hinterlegen.',
  },
  {
    id: 'team',
    icon: IconUsersGroup,
    text: 'Mit einem Companion-Server, den jemand aus deinem Kreis betreibt: geteilte Trackerliste, Marker und Basen fürs Team. Die Adresse bekommst du vom Betreiber; Zugang hast du, wenn du im Spiel mit einem Nutzer des Servers im Team bist.',
  },
  {
    id: 'operator',
    icon: IconServerCog,
    text: 'Wie „Mit meinem Team“, danach richtest du den Companion-Server ein (Rust+-Account für den Server, aktiver Rust-Server). Das brauchst du nur für die Anzeige in Piscord.',
  },
];

/** Stand der Einstellungen, soweit der Assistent ihn zeigt; `undefined`: noch nicht geladen (oder nicht nötig) */
interface Status {
  companion?: CompanionState;
  setup?: ServerSetupState;
  bmToken?: boolean;
  steamKey?: SteamKeyState;
  client?: AutoServerState;
}

/** Lädt nur, was die Schritte des Wegs brauchen */
function useStatus(path: OnboardingPath | null): Status {
  const [status, setStatus] = useState<Status>({});
  const load = useCallback(() => {
    const quiet = <T,>(p: Promise<T>) => p.catch(() => undefined);
    const team = path === 'team' || path === 'operator';
    return Promise.all([
      team ? quiet(window.rc.companion()) : undefined,
      // `serverSetup()` lässt den Hauptprozess den Server fragen (höchstens alle 30 s): nur auf dem Weg „Betreiber“
      path === 'operator' ? quiet(window.rc.serverSetup()) : undefined,
      path === 'solo' ? quiet(window.rc.tracker().then((t) => t.token)) : undefined,
      path === 'solo' ? quiet(window.rc.steamKey()) : undefined,
      path ? quiet(window.rc.autoServer()) : undefined,
    ]).then(([companion, setup, bmToken, steamKey, client]) =>
      setStatus({ companion, setup, bmToken, steamKey, client }),
    );
  }, [path]);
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
      if (!c.configured) return { done: false, text: 'nicht eingerichtet' };
      if (c.account?.via !== 'steam') return { done: false, text: 'Geräte-Token von Hand, nicht per Steam angemeldet' };
      if (c.account.wrongAccount) return { done: false, text: 'angemeldet, aber mit einem anderen Steam-Account' };
      return { done: true, text: `angemeldet${c.account.name ? ` als ${c.account.name}` : ''} (${c.address ?? '—'})` };
    }
    case 'serverSetup': {
      const r = s.setup;
      if (!r) return { done: false, text: '…' };
      if (r.role === 'off') return { done: false, text: 'kein Companion-Server hinterlegt' };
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
    case 'tokens': {
      if (s.bmToken === undefined || s.steamKey === undefined) return { done: false, text: '…' };
      const parts = [
        s.bmToken ? 'Battlemetrics-Token hinterlegt' : 'kein Battlemetrics-Token',
        s.steamKey.key ? 'Steam-Schlüssel hinterlegt' : 'kein Steam-Schlüssel',
      ];
      return { done: s.bmToken || s.steamKey.key, text: parts.join(', ') };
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
  /** zuletzt gewählter Weg (Vorauswahl beim erneuten Durchgehen) */
  path: OnboardingPath | null;
  state: AppState | undefined;
  notice: Notice | undefined;
  actions: Actions;
  /** Schließen nach „Fertig“ oder „Später“ (gespeichert ist es dann schon) */
  onClose: () => void;
}) {
  const { state, actions } = props;
  const [path, setPath] = useState<OnboardingPath | null>(props.path);
  const [index, setIndex] = useState(0);
  const [note, setNote] = useState<string>();
  const status = useStatus(path);
  const steps = onboardingSteps(path);
  const step = steps[Math.min(index, steps.length - 1)]!;
  const own = stepState(step, state, status);

  const close = (status: 'finished' | 'skipped') => {
    setNote(undefined);
    window.rc
      .setOnboarding({ status })
      .then(props.onClose, (e: unknown) => setNote(e instanceof Error ? e.message : String(e)));
  };
  const choose = (p: OnboardingPath) => {
    setPath(p);
    // gemerkt wird die Wahl sofort: „Später“ und ein erneuter Durchgang beginnen mit ihr
    void window.rc.setOnboarding({ path: p }).catch(() => undefined);
  };
  const go = (to: number) => {
    setIndex(Math.max(0, Math.min(to, steps.length - 1)));
    document.querySelector('[data-testid=onboarding] .wbody')?.scrollTo({ top: 0 });
  };

  return (
    <div className="wlayer" data-testid="onboarding" data-step={step} data-path={path ?? ''}>
      <div className="wizard" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
        <div className="whead">
          <div>
            <h1 id="onboarding-title">Einrichtung</h1>
            <div className="sub">
              {path ? `Weg: ${ONBOARDING_PATH_LABEL[path]}` : 'Wie willst du die App nutzen?'} · Jeder Schritt lässt
              sich überspringen und später in den Einstellungen nachholen.
            </div>
          </div>
          <button type="button" className="btn" data-testid="onboarding-later" onClick={() => close('skipped')}>
            Später
          </button>
        </div>
        <ol className="wsteps" aria-label="Schritte">
          {steps.map((st, i) => {
            const done = stepState(st, state, status)?.done ?? (st === 'path' && path !== null);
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
          {path ? null : <li className="wmore">…</li>}
        </ol>
        <div className="wbody">
          {own ? (
            <div className={`wstate${own.done ? ' ok' : ''}`} role="status" data-testid="onboarding-step-status">
              {own.done ? <IconCheck size={14} stroke={2.5} aria-hidden="true" /> : null}
              {own.done ? 'Erledigt: ' : 'Stand: '}
              {own.text}
            </div>
          ) : null}
          {step === 'path' ? (
            <div className="wpaths" role="radiogroup" aria-label="Nutzungsart">
              {PATHS.map((p) => {
                const Glyph = p.icon;
                return (
                  <button
                    type="button"
                    key={p.id}
                    role="radio"
                    aria-checked={path === p.id}
                    className={`panel wpath${path === p.id ? ' on' : ''}`}
                    data-testid={`onboarding-path-${p.id}`}
                    onClick={() => choose(p.id)}
                  >
                    <Glyph size={22} stroke={1.75} aria-hidden="true" />
                    <span className="wpath-title">{ONBOARDING_PATH_LABEL[p.id]}</span>
                    <span className="k">{p.text}</span>
                  </button>
                );
              })}
            </div>
          ) : step === 'link' ? (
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
                Die Adresse bekommst du von dem, der den Companion-Server betreibt. Zugang hast du, wenn du im Spiel im
                Team eines Nutzers des Servers bist; wer sich auf einem neuen Server als Erster anmeldet, wird sein
                Betreiber.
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
                Betreiber ist, wer sich auf einem neuen Companion-Server als Erster angemeldet hat; weitere macht der
                Mensch am Host dazu („node dist/main.js user operator &lt;SteamID&gt;“ oder RC_API_OPERATORS). Die App
                prüft die Rolle hier von selbst neu.
              </div>
              {status.setup?.role === 'off' ? (
                <div className="panel warnpanel" data-testid="onboarding-setup-missing">
                  <div className="k">
                    Zuerst den Companion-Server eintragen und anmelden (Schritt „Companion-Server“). Ohne ihn lässt sich
                    hier nichts einrichten; du kannst den Schritt überspringen.
                  </div>
                </div>
              ) : status.setup?.role === 'notOperator' ? (
                <div className="panel warnpanel" data-testid="onboarding-not-operator">
                  <div className="k">
                    Du bist kein Betreiber dieses Companion-Servers. Das ist kein Fehler: den Server richtet dann ein
                    Betreiber ein, und du nutzt ihn mit deinem Gerät. Überspringe diesen Schritt.
                  </div>
                </div>
              ) : null}
              <ServerSetup />
            </div>
          ) : step === 'tokens' ? (
            <div className="stack">
              <div className="k">
                Freiwillig: Mit eigenen Token zeigt „Spieler &amp; Tracker“ Online-Liste und getrackte Spieler
                (Battlemetrics) und findet zu einer SteamID den Profilnamen (Steam). Beides lässt sich jederzeit in den
                Einstellungen nachtragen.
              </div>
              <Battlemetrics />
              <Steam focus={0} />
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
                {path ? `Weg: ${ONBOARDING_PATH_LABEL[path]}. ` : ''}Alles lässt sich später in den Einstellungen
                ändern, auch „Einrichtung erneut durchgehen“.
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
              className={`btn${step === 'path' || own?.done ? ' pri' : ''}`}
              disabled={step === 'path' && !path}
              data-testid="onboarding-next"
              data-skip={step !== 'path' && !own?.done}
              onClick={() => go(index + 1)}
            >
              {step === 'path' || own?.done ? 'Weiter' : 'Überspringen'}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
