// Einrichtungs-Assistent (RCP-0058): nur sein eigener Zustand (gewählter Weg, beendet/übersprungen) in `rust_state`
// unter `desktopOnboarding`. Alles, was der Assistent einrichtet, erledigen die vorhandenen Module über ihre Kanäle;
// hier steht kein Geheimnis und keine Logik der Schritte.
import {
  nextOnboardingStatus,
  onboardingAuto,
  ONBOARDING_PATHS,
  type OnboardingPath,
  type OnboardingState,
  type OnboardingStatus,
} from '../shared/onboarding.js';
import type { Store } from './settings.js';

export const ONBOARDING_KEY = 'desktopOnboarding';
const VERSION = 1;

interface Stored {
  path: OnboardingPath | null;
  status: OnboardingStatus;
}

export interface Onboarding {
  state(): OnboardingState;
  /** Übernimmt nur einen bekannten Weg und `finished`/`skipped`; Unbekanntes wird verworfen. Liefert den neuen Stand */
  set(patch: unknown): OnboardingState;
  /** Nur Probe-Modus: wieder wie beim ersten Start (offen, ohne Weg) */
  reset(): OnboardingState;
}

const isPath = (v: unknown): v is OnboardingPath => ONBOARDING_PATHS.includes(v as OnboardingPath);

export function createOnboarding(opts: {
  store: Store;
  /** Besteht eine Rust+-Kopplung der App (auch abgelaufen)? */
  linked: () => boolean;
  /** `RC_DESKTOP_NO_ONBOARDING=1` (Tests): nie von selbst zeigen; von Hand bleibt er startbar */
  noAuto?: boolean;
}): Onboarding {
  const read = (): Stored => {
    const raw = opts.store.read<unknown>(ONBOARDING_KEY, null);
    const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    return {
      path: isPath(r.path) ? r.path : null,
      status: r.status === 'finished' || r.status === 'skipped' ? r.status : 'open',
    };
  };
  const view = (s: Stored): OnboardingState => ({
    path: s.path,
    status: s.status,
    auto: !opts.noAuto && onboardingAuto(s.status, opts.linked()),
  });
  const write = (s: Stored) => opts.store.write(ONBOARDING_KEY, { v: VERSION, ...s });
  return {
    state: () => view(read()),
    set(patch) {
      const cur = read();
      if (!patch || typeof patch !== 'object') return view(cur);
      const p = patch as Record<string, unknown>;
      const next: Stored = { ...cur };
      if (isPath(p.path)) next.path = p.path;
      if (p.status === 'finished' || p.status === 'skipped') next.status = nextOnboardingStatus(cur.status, p.status);
      if (next.path !== cur.path || next.status !== cur.status) write(next);
      return view(next);
    },
    reset() {
      const next: Stored = { path: null, status: 'open' };
      write(next);
      return view(next);
    },
  };
}
