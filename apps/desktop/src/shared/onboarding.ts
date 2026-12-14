// Einrichtungs-Assistent (RCP-0058, seit RCP-0061 mit festem Ablauf): Schritte und Zustand, ohne Importe (Oberfläche
// und Hauptprozess).

/**
 * Schritte des Assistenten: `link` eigene Rust+-Kopplung (RCP-0029), `companion` Companion-Server mit Anmeldung per
 * Steam (RCP-0052), `serverSetup` „Piscord“ (RCP-0059; nur, wenn der Server dich als Betreiber meldet), `client` „Log
 * des Rust-Clients lesen“ (RCP-0037, RCP-0048), `summary` Zusammenfassung.
 */
export type OnboardingStep = 'link' | 'companion' | 'serverSetup' | 'client' | 'summary';

/** `open`: weder beendet noch übersprungen; `finished`: mit „Fertig“ beendet; `skipped`: mit „Später“ geschlossen */
export type OnboardingStatus = 'open' | 'finished' | 'skipped';

export interface OnboardingState {
  status: OnboardingStatus;
  /** Zeigt sich der Assistent von selbst? Nur ohne Rust+-Kopplung und solange `status` `open` ist */
  auto: boolean;
}

/** Was die Oberfläche ändern darf: beenden oder überspringen (nie zurück auf `open`) */
export interface OnboardingPatch {
  status?: 'finished' | 'skipped';
}

/**
 * Fester Ablauf (RCP-0061): Rust+-Account, Companion-Server, „Piscord“ nur, wenn der Server dich nach der Anmeldung
 * als Betreiber meldet (`operator`), dann Rust-Client und Zusammenfassung. Die App fragt nicht selbst nach der Rolle.
 */
export function onboardingSteps(operator: boolean): OnboardingStep[] {
  return operator
    ? ['link', 'companion', 'serverSetup', 'client', 'summary']
    : ['link', 'companion', 'client', 'summary'];
}

/** Von selbst zeigen: nur solange keine Rust+-Kopplung besteht und der Assistent weder beendet noch übersprungen ist */
export function onboardingAuto(status: OnboardingStatus, linked: boolean): boolean {
  return status === 'open' && !linked;
}

/**
 * Neuer Status nach „Fertig“ oder „Später“: ein einmal beendeter Assistent bleibt beendet, auch wenn ein erneuter
 * Durchgang mit „Später“ endet (beim erneuten Durchgehen wird nichts zurückgesetzt).
 */
export function nextOnboardingStatus(current: OnboardingStatus, wanted: 'finished' | 'skipped'): OnboardingStatus {
  return current === 'finished' ? 'finished' : wanted;
}

export const ONBOARDING_STEP_LABEL: Record<OnboardingStep, string> = {
  link: 'Rust+-Account',
  companion: 'Companion-Server',
  serverSetup: 'Piscord',
  client: 'Rust-Client',
  summary: 'Zusammenfassung',
};
