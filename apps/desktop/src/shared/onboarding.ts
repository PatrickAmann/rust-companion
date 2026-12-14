// Einrichtungs-Assistent (RCP-0058): Wege, Schritte und Zustand, ohne Importe (Oberfläche und Hauptprozess).

/** `solo` „Nur für mich“, `team` „Mit meinem Team“, `operator` „Ich betreibe den Server“ */
export type OnboardingPath = 'solo' | 'team' | 'operator';
export const ONBOARDING_PATHS: readonly OnboardingPath[] = ['solo', 'team', 'operator'];

/**
 * Schritte des Assistenten: `path` Wahl des Wegs, `link` eigene Rust+-Kopplung (RCP-0029), `companion`
 * Companion-Server mit Anmeldung per Steam (RCP-0052), `serverSetup` „Piscord“ (RCP-0059, früher „Server einrichten“,
 * RCP-0057), `tokens` eigene
 * Token für den Tracker (RCP-0041, RCP-0047), `client` „Log des Rust-Clients lesen“ (RCP-0037, RCP-0048), `summary`
 * Zusammenfassung.
 */
export type OnboardingStep = 'path' | 'link' | 'companion' | 'serverSetup' | 'tokens' | 'client' | 'summary';

/** `open`: weder beendet noch übersprungen; `finished`: mit „Fertig“ beendet; `skipped`: mit „Später“ geschlossen */
export type OnboardingStatus = 'open' | 'finished' | 'skipped';

export interface OnboardingState {
  /** zuletzt gewählter Weg; `null`: noch keiner */
  path: OnboardingPath | null;
  status: OnboardingStatus;
  /** Zeigt sich der Assistent von selbst? Nur ohne Rust+-Kopplung und solange `status` `open` ist */
  auto: boolean;
}

/** Was die Oberfläche ändern darf: Weg wählen, beenden oder überspringen (nie zurück auf `open`) */
export interface OnboardingPatch {
  path?: OnboardingPath;
  status?: 'finished' | 'skipped';
}

/** Schrittfolge je Weg; ohne Weg nur die Wahl */
export function onboardingSteps(path: OnboardingPath | null): OnboardingStep[] {
  if (path === 'solo') return ['path', 'link', 'tokens', 'client', 'summary'];
  if (path === 'team') return ['path', 'link', 'companion', 'client', 'summary'];
  if (path === 'operator') return ['path', 'link', 'companion', 'serverSetup', 'client', 'summary'];
  return ['path'];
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

export const ONBOARDING_PATH_LABEL: Record<OnboardingPath, string> = {
  solo: 'Nur für mich',
  team: 'Mit meinem Team',
  operator: 'Ich betreibe den Server',
};

export const ONBOARDING_STEP_LABEL: Record<OnboardingStep, string> = {
  path: 'Nutzungsart',
  link: 'Rust+-Account',
  companion: 'Companion-Server',
  serverSetup: 'Piscord',
  tokens: 'Tracker',
  client: 'Rust-Client',
  summary: 'Zusammenfassung',
};
