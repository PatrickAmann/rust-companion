// Einrichtungs-Assistent (RCP-0058): nur sein eigener Zustand (beendet/übersprungen) in `rust_state` unter
// `desktopOnboarding`. Alles, was der Assistent einrichtet, erledigen die vorhandenen Module über ihre Kanäle; hier
// steht kein Geheimnis und keine Logik der Schritte. RCP-0061: es gibt keine Wahl des Wegs mehr; ein Feld `path`
// älterer Einträge wird nicht gelesen und beim nächsten Schreiben weggelassen.
import {
  nextOnboardingStatus,
  onboardingAuto,
  type OnboardingState,
  type OnboardingStatus,
} from '../shared/onboarding.js';
import type { Store } from './settings.js';

export const ONBOARDING_KEY = 'desktopOnboarding';
const VERSION = 2;

interface Stored {
  status: OnboardingStatus;
}

export interface Onboarding {
  state(): OnboardingState;
  /** Übernimmt nur `finished`/`skipped`; Unbekanntes wird verworfen. Liefert den neuen Stand */
  set(patch: unknown): OnboardingState;
  /** Nur Probe-Modus: wieder wie beim ersten Start (offen) */
  reset(): OnboardingState;
}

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
    return { status: r.status === 'finished' || r.status === 'skipped' ? r.status : 'open' };
  };
  const view = (s: Stored): OnboardingState => ({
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
      if (p.status === 'finished' || p.status === 'skipped') next.status = nextOnboardingStatus(cur.status, p.status);
      if (next.status !== cur.status) write(next);
      return view(next);
    },
    reset() {
      const next: Stored = { status: 'open' };
      write(next);
      return view(next);
    },
  };
}
