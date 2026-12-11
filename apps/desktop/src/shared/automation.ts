// Szenen, Regeln, Zeitpläne, Hotkeys und Oil-Rig-Timer (RCP-0042): Typen der Brücke, Grenzen und die Prüfung
// einer Tastenkombination. Hauptprozess und Oberfläche nutzen dieselben Regeln.

export const SCENES_MAX = 20;
export const SCENE_STEPS_MAX = 20;
export const SCENE_NAME_MAX = 40;
export const RULES_MAX = 30;
/** Abklingzeit einer Regel in Sekunden */
export const COOLDOWN_MIN = 10;
export const COOLDOWN_MAX = 86_400;
export const COOLDOWN_DEFAULT = 60;
/** Umkreis der Regeln „Spielernähe“ in Metern */
export const NEAR_MIN = 10;
export const NEAR_MAX = 1000;
export const NEAR_DEFAULT = 80;
/** Dauer der gesperrten Kiste in Minuten (Annahme: 15) und Vorwarnungen */
export const OIL_MINUTES_MIN = 1;
export const OIL_MINUTES_MAX = 60;
export const OIL_MINUTES_DEFAULT = 15;
export const OIL_WARN_DEFAULT = [10, 5];
export const OIL_WARN_MAX = 3;

export interface SceneStep {
  entityId: string;
  /** Sollzustand */
  on: boolean;
}

/** Was die Oberfläche zum Anlegen oder Ändern einer Szene schickt */
export interface SceneInput {
  name: string;
  steps: SceneStep[];
  /** Tastenkombination wie `Ctrl+Alt+K`; `null`: keine */
  hotkey: string | null;
}

/** Ergebnis der letzten Ausführung */
export interface RunNote {
  /** ms seit Epoche */
  at: number;
  ok: boolean;
  text: string;
}

export interface SceneSummary {
  id: number;
  name: string;
  steps: (SceneStep & {
    /** Angezeigter Name des Schalters; bei `missing` die Entity-ID */
    name: string;
    /** Den Schalter gibt es in der App nicht mehr */
    missing: boolean;
  })[];
  hotkey: string | null;
  /** `active`: angemeldet; `failed`: das System hat die Kombination abgelehnt (anderes Programm); `none`: ohne Hotkey */
  hotkeyState: 'none' | 'active' | 'failed';
  /** Ein früher gespeicherter Hotkey genügt den Regeln nicht mehr und wurde entfernt (bis zum nächsten Speichern) */
  hotkeyLost: boolean;
  last: RunNote | null;
  /** Wird gerade ausgeführt */
  running: boolean;
}

export type SceneRunResult = { ok: boolean; text: string };

export type RuleTrigger =
  /** Smart Alarm ausgelöst; `entityId` = `null`: irgendein Alarm des Servers */
  | { type: 'alarm'; entityId: string | null }
  /** Tag bzw. Nacht beginnt im Spiel */
  | { type: 'day' }
  | { type: 'night' }
  /** Zeitplan: Uhrzeit des PCs (`minute` seit Mitternacht), an diesen Wochentagen (0 = Sonntag) */
  | { type: 'clock'; minute: number; days: number[] }
  /** Niemand vom Team mehr im Umkreis des eigenen Markers bzw. wieder jemand da */
  | { type: 'away'; markerId: number; radius: number }
  | { type: 'back'; markerId: number; radius: number };

export type RuleAction = { type: 'scene'; sceneId: number } | { type: 'switch'; entityId: string; on: boolean };

export interface RuleInput {
  trigger: RuleTrigger;
  action: RuleAction;
  /** Zusätzlich benachrichtigen */
  notify: boolean;
  cooldownSec: number;
}

export interface RuleSummary extends RuleInput {
  id: number;
  enabled: boolean;
  /** Die Regel als Satz: „Wenn …, dann …“ */
  text: string;
  /** Warum die Regel gerade nichts tun kann (Gerät, Szene oder Marker fehlt); sonst `null` */
  problem: string | null;
  last: RunNote | null;
}

export type OilRigKind = 'large' | 'small';
export const OIL_RIG_NAMES: Record<OilRigKind, string> = { large: 'Oil Rig (groß)', small: 'Oil Rig (klein)' };
/** Frequenzen der RF-Sender laut Plan (im Spiel prüfen) */
export const OIL_RIG_FREQUENCY: Record<OilRigKind, number> = { large: 4768, small: 4765 };

export interface AutomationOptions {
  /** Benachrichtigung, wenn ein Hotkey eine Szene ausgelöst hat */
  hotkeyNotify: boolean;
  /** Diese Benachrichtigung mit Ton */
  hotkeySound: boolean;
  /** Dauer der gesperrten Kiste in Minuten */
  oilMinutes: number;
  /** Vorwarnungen: Minuten vor dem Ablauf, absteigend */
  oilWarn: number[];
}

export interface AutomationState {
  /** Name des aktiven Servers; `null` ohne aktiven Server */
  server: string | null;
  relayId: string | null;
  connection: { connected: boolean; text: string };
  scenes: SceneSummary[];
  rules: RuleSummary[];
  /** Die globale Bremse hat die Regeln angehalten (bis `until`, ms seit Epoche) */
  paused: { until: number } | null;
  /** Schonzeit nach dem Start der App: bis dahin läuft keine Regel */
  graceUntil: number | null;
  /** Eigene Marker der Karte als Bezugspunkte; `null`: die Karte dieses Wipes ist noch nicht bekannt */
  markers: { id: number; name: string; grid: string | null }[] | null;
  /** Smart Alarms, die als Oil-Rig-Empfänger markiert sind */
  oilRigs: { entityId: string; kind: OilRigKind }[];
  options: AutomationOptions;
  /** Globale Hotkeys stehen zur Verfügung */
  hotkeys: boolean;
}

export const WEEKDAYS = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'] as const;
/** Reihenfolge der Anzeige: Montag zuerst */
export const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;

export const clockText = (minute: number): string =>
  `${String(Math.floor(minute / 60)).padStart(2, '0')}:${String(minute % 60).padStart(2, '0')}`;

/** `täglich`, `Mo–Fr` oder die einzelnen Tage */
export function daysText(days: readonly number[]): string {
  const set = new Set(days);
  if (set.size === 7) return 'täglich';
  if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return 'Mo–Fr';
  if (set.size === 2 && set.has(0) && set.has(6)) return 'Sa, So';
  return WEEKDAY_ORDER.filter((d) => set.has(d))
    .map((d) => WEEKDAYS[d])
    .join(', ');
}

// --- Tastenkombinationen ---

const MODS = ['Ctrl', 'Alt', 'Shift'] as const;
const F_KEY = /^F([1-9]|1\d|2[0-4])$/;
const CHAR_KEY = /^[A-Z0-9]$/;

export type HotkeyResult = { ok: true; hotkey: string } | { ok: false; text: string };

/**
 * Prüft eine Tastenkombination und bringt sie in die feste Form `Ctrl+Alt+Shift+<Taste>` (zugleich ein gültiger
 * Electron-Accelerator). Erlaubt ist nur, was beim Spielen und Tippen nicht von selbst entsteht:
 * F13–F24 (auch allein), F1–F12 nur zusammen mit Strg (zusätzlich Alt oder Umschalt erlaubt), Buchstaben und Ziffern
 * nur mit Strg, Alt und Umschalt zugleich. Strg+Alt allein ist auf deutschen Tastaturen AltGr (`@`, `€`), Alt oder
 * Umschalt mit einer Bewegungstaste drückt man im Spiel ständig: beides bliebe sonst systemweit an der App hängen.
 */
export function parseHotkey(raw: unknown): HotkeyResult {
  const bad = (text: string): HotkeyResult => ({ ok: false, text });
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 40) return bad('Ungültige Tastenkombination.');
  const parts = raw.split('+');
  const key = parts.pop()!;
  const mods = new Set<string>();
  for (const p of parts) {
    if (!(MODS as readonly string[]).includes(p) || mods.has(p)) return bad('Ungültige Tastenkombination.');
    mods.add(p);
  }
  const f = F_KEY.exec(key);
  if (!f && !CHAR_KEY.test(key)) {
    return bad('Nur Buchstaben, Ziffern und F1 bis F24 lassen sich belegen.');
  }
  if (f) {
    if (Number(f[1]) <= 12 && !mods.has('Ctrl')) return bad('F1 bis F12 nur zusammen mit Strg.');
  } else if (mods.size < 3) {
    return bad('Buchstaben und Ziffern nur mit Strg, Alt und Umschalt zusammen.');
  }
  return { ok: true, hotkey: [...MODS.filter((m) => mods.has(m)), key].join('+') };
}

/** Anzeige einer geprüften Kombination, z. B. `Strg + Alt + K` */
export const hotkeyLabel = (hotkey: string): string =>
  hotkey
    .split('+')
    .map((p) => (p === 'Ctrl' ? 'Strg' : p === 'Shift' ? 'Umschalt' : p))
    .join(' + ');

/**
 * Tastendruck in der Oberfläche (Aufnahme): die Kombination in der Form von `parseHotkey`; `null`, solange nur
 * Strg/Alt/Umschalt gedrückt sind oder die Taste nicht belegbar ist. Buchstaben nach dem Zeichen der Tastatur
 * (`key`, damit Y und Z auf deutscher Tastatur stimmen), sonst nach der Lage der Taste (`code`).
 */
export function hotkeyFromEvent(e: {
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  key: string;
  code: string;
}): string | null {
  if (e.metaKey) return null;
  const m = /^(?:Key([A-Z])|Digit(\d)|(F\d{1,2}))$/.exec(e.code);
  const letter = /^[a-zA-Z]$/.test(e.key) ? e.key.toUpperCase() : undefined;
  const key = m?.[3] ?? m?.[2] ?? letter ?? m?.[1];
  if (!key) return null;
  return [e.ctrlKey ? 'Ctrl' : '', e.altKey ? 'Alt' : '', e.shiftKey ? 'Shift' : '', key].filter(Boolean).join('+');
}
