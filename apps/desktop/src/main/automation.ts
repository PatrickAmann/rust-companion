// Szenen, Regeln, Zeitpläne, Hotkeys und Oil-Rig-Timer (RCP-0042). Geschaltet werden ausschließlich Smart Switches
// über Rust+ (`devices.setSwitch`); nichts hiervon gibt etwas ins Spiel ein. Alles liegt als JSON in `rust_state`.
// Leitlinie: lieber einmal nicht schalten als falsch schalten, und nie einen Raid-Alarm verschlucken.
// Sicherheitsnetz der Regeln: nur bei bestätigter Verbindung und nur für den aktiven Server, Schonzeit nach dem Start,
// Abklingzeit je Regel, globale Bremse; Regeln reagieren nie auf Schalterwechsel (keine Schleifen).
import type { GameTimeSample } from '@rust-companion/core/gametime.js';
import type { Log } from '@rust-companion/core/log.js';
import { printable } from '@rust-companion/core/rustplus/ports.js';
import type { ActionResult, DeviceResult, DeviceSummary, EventKind, TeamMemberSummary } from '../shared/api.js';
import {
  clockText,
  COOLDOWN_MAX,
  COOLDOWN_MIN,
  daysText,
  NEAR_MAX,
  NEAR_MIN,
  OIL_MINUTES_DEFAULT,
  OIL_MINUTES_MAX,
  OIL_MINUTES_MIN,
  OIL_RIG_NAMES,
  OIL_WARN_DEFAULT,
  OIL_WARN_MAX,
  parseHotkey,
  RULES_MAX,
  SCENE_NAME_MAX,
  SCENE_STEPS_MAX,
  SCENES_MAX,
  type AutomationOptions,
  type AutomationState,
  type OilRigKind,
  type RuleAction,
  type RuleInput,
  type RuleSummary,
  type RuleTrigger,
  type RunNote,
  type SceneInput,
  type SceneRunResult,
  type SceneStep,
  type SceneSummary,
} from '../shared/automation.js';
import { createHotkeys, type HotkeyPort } from './hotkeys.js';
import type { LinkState } from './link.js';
import type { Notice } from './notify.js';
import {
  CLOCK_LATE_MS,
  clockDue,
  createPhaseWatch,
  createPushGate,
  lastOccurrence,
  nearest,
  presenceStep,
  type Presence,
} from './rules.js';
import type { Store } from './settings.js';

/**
 * Abstand zwischen zwei Schaltungen, über Szenen, Regeln und Hotkeys hinweg. Je Schaltung gehen zwei Anfragen an
 * Rust+ (`setEntityValue` und das Nachlesen). Nach den öffentlich bekannten Angaben hat jeder Spieler ein Budget von
 * 25 Anfragen, das sich mit 3 je Sekunde auffüllt (nicht am Server nachgemessen). 2 Anfragen je 700 ms sind 2,9 je
 * Sekunde: das liegt allein schon knapp am Nachschub und lässt den übrigen Abfragen der App keinen Raum. Der Abstand
 * ist darum nur eine Einzelgrenze; dass die Summe aller Anfragen unter dem Kontingent bleibt, stellt die gemeinsame
 * Drossel sicher (`throttle.ts`, RCP-0045: Vorrat 15, Nachschub 2 je Sekunde, Schalten hat Vorrang).
 */
export const SCENE_GAP_MS = 700;
/**
 * Obergrenze der Schaltungen je Minute aus Szenen, Regeln und Hotkeys zusammen (40 Schaltungen sind 80 Anfragen).
 * Der einzelne Klick auf einen Schalter in „Geräte“ zählt hier nicht mit; auch er geht aber durch die gemeinsame
 * Drossel. Die übrigen Abfragen der App kommen hinzu (Team 4, Marker 4, Zeit 2, Info 1 und je Gerät 1 je Minute,
 * dazu Kamera und Teamchat); die Drossel schiebt bei Bedarf die Geräterunde, die Marker und das Kartenbild auf.
 * Regeln und Hotkeys dürfen von der Obergrenze nur `SWITCHES_AUTO` nutzen: der Rest bleibt den Szenen des Nutzers.
 */
export const SWITCHES_PER_MINUTE = 40;
export const SWITCHES_AUTO = 30;
/** Ein Gerätestand gilt als bekannt, wenn er aus der bestehenden Verbindung stammt und höchstens so alt ist */
export const STAND_FRESH_MS = 90_000;
/** Nach einem angenommenen Hotkey verfallen weitere Drücke derselben Kombination so lange */
export const HOTKEY_COOLDOWN_MS = 3_000;
/** Abgelehnte Anmeldungen von Hotkeys versucht die App so oft erneut */
export const HOTKEY_RETRY_MS = 5 * 60_000;
/** Nach dem Start der App läuft so lange keine Regel */
export const GRACE_MS = 30_000;
/** Globale Bremse: mehr Ausführungen von Regeln in einer Minute halten alle Regeln an */
export const RULES_PER_MINUTE = 6;
export const PAUSE_MS = 10 * 60_000;
/** Läuft gerade eine andere Szene, wartet die Szene einer Regel höchstens so lange auf ihren Platz */
export const QUEUE_WAIT_MS = 30_000;
/** Push und Broadcast desselben Alarms gelten in diesem Fenster als eine Auslösung von „irgendein Alarm“ */
export const ALARM_DEDUPE_MS = 60_000;
/** Eine Vorwarnung, die mehr als so viel zu spät käme, entfällt */
const WARN_LATE_MS = 60_000;
/** Über alle Server: mehr nimmt die App nicht an (Größe des Eintrags in `rust_state`) */
const SCENES_TOTAL_MAX = 100;
const RULES_TOTAL_MAX = 200;
const OIL_RIGS_TOTAL_MAX = 100;
/** Szenen und Regeln eines Servers, der so lange nicht aktiv war, weichen, wenn der Platz gebraucht wird */
const SERVER_STALE_MS = 30 * 24 * 3_600_000;
const DAY_MS = 24 * 3_600_000;
const STORE_KEY = 'desktopAutomation';

/** Schalter einer Szene samt dem Gerät, an das er beim Speichern gebunden wurde */
interface StoredStep extends SceneStep {
  /** Name aus der Kopplung beim Speichern: ein anderes Gerät mit derselben Entity-ID ist nicht gemeint */
  paired?: string;
  /** Das Gerät fehlte einmal oder war ein anderes: bleibt „fehlt“, bis die Szene neu gespeichert wird */
  gone?: boolean;
}
interface StoredScene extends Omit<SceneInput, 'steps'> {
  id: number;
  relayId: string;
  steps: StoredStep[];
  last?: RunNote;
  /** Ein gespeicherter Hotkey genügte den Regeln nicht mehr und wurde beim Laden entfernt */
  hotkeyLost?: boolean;
}
/** Bindung eines Geräteverweises einer Regel (wie `StoredStep`) */
interface Ref {
  paired?: string;
  gone?: boolean;
}
interface StoredRule extends RuleInput {
  id: number;
  relayId: string;
  enabled: boolean;
  last?: RunNote;
  /** Smart Alarm des Auslösers bzw. Schalter der Aktion */
  refs?: { trigger?: Ref; action?: Ref };
}
interface OilRig {
  relayId: string;
  entityId: string;
  kind: OilRigKind;
  paired?: string;
}
/** Laufender Kisten-Countdown zu einem Empfänger */
interface OilRun {
  relayId: string;
  entityId: string;
  kind: OilRigKind;
  timerId: number;
  /** Schon behandelte Vorwarnungen (Minuten) */
  warned: number[];
}
interface Stored {
  nextId: number;
  scenes: StoredScene[];
  rules: StoredRule[];
  oilRigs: OilRig[];
  oilRuns: OilRun[];
  options: AutomationOptions;
  /** Wann welcher Server zuletzt der aktive war (auf den Tag genau) */
  seen: Record<string, number>;
}

export const DEFAULT_OPTIONS: AutomationOptions = {
  hotkeyNotify: true,
  hotkeySound: false,
  oilMinutes: OIL_MINUTES_DEFAULT,
  oilWarn: OIL_WARN_DEFAULT,
};

export interface AutomationMarker {
  id: number;
  name: string;
  grid: string | null;
  x: number;
  y: number;
}

/** Aufrufe der Oberfläche (über die Brücke); Eingaben kommen ungeprüft */
export interface AutomationApi {
  state(): AutomationState;
  saveScene(relayId: string, id: number | null, input: unknown): ActionResult;
  deleteScene(relayId: string, id: number): ActionResult;
  runScene(relayId: string, id: number): Promise<SceneRunResult>;
  saveRule(relayId: string, id: number | null, input: unknown): ActionResult;
  deleteRule(relayId: string, id: number): ActionResult;
  setRuleEnabled(relayId: string, id: number, on: boolean): ActionResult;
  /** Markiert einen Smart Alarm als Oil-Rig-Empfänger; `kind` = `null` hebt es auf */
  setOilRig(relayId: string, entityId: string, kind: unknown): ActionResult;
  setOptions(patch: unknown): AutomationOptions;
  /** Hebt die Pause der globalen Bremse auf */
  resumeRules(): ActionResult;
}

export interface Automation {
  api: AutomationApi;
  /** Beginnt die Schonzeit und meldet die Hotkeys des aktiven Servers an */
  start(): void;
  /** Meldet alle Hotkeys ab; eine laufende Szene bricht vor dem nächsten Schalter ab; danach wird nichts mehr gespeichert */
  stop(): void;
  /** Zeitpläne, Vorwarnungen, Pause der Bremse, Hotkeys nach einem Serverwechsel; der Hauptprozess ruft es alle 5 s */
  tick(): void;
  /**
   * Eine neue Verbindung steht (`onConnected`): Gerätestände, die ab jetzt eintreffen, gelten als frisch. Ohne das
   * merkte die Automation die Verbindung erst im nächsten Takt und hielte die ersten Stände für älter als sie.
   */
  connected(): void;
  /**
   * Ein Smart Alarm hat sich über die Verbindung gemeldet (Broadcast). Nur das löst Regeln für genau diesen Alarm
   * und den Oil-Rig-Timer aus; `entityId` = `null`: Alarm ohne zugeordnetes Gerät.
   */
  alarm(relayId: string, entityId: string | null): void;
  /**
   * Alarm-Push des aktiven Servers: löst höchstens „irgendein Alarm“ aus, nie eine Regel für einen bestimmten Alarm
   * und nie den Oil-Rig-Timer (der Titel sagt nicht, welches Gerät es war).
   */
  pushAlarm(relayId: string, title: string): void;
  /** Ist dieses vorhandene Gerät ein als Oil-Rig-Empfänger markierter Smart Alarm des aktiven Servers? */
  isOilRig(relayId: string, entityId: string): boolean;
  /** Neuer Team-Stand des aktiven Servers */
  team(relayId: string, members: TeamMemberSummary[]): void;
  /** Neue Probe der Uhrzeit im Spiel */
  gameTime(s: GameTimeSample): void;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const isEntityId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v);
const isInt = (v: unknown, min: number, max: number): v is number =>
  typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max;
const isNote = (v: unknown): v is RunNote =>
  isObject(v) && typeof v.at === 'number' && typeof v.ok === 'boolean' && typeof v.text === 'string';
const isId = (v: unknown): v is number => isInt(v, 1, Number.MAX_SAFE_INTEGER);

/** Form einer Szene (Typen, Längen, Anzahl); ob es die Schalter gibt, prüft `saveScene` */
function shapeScene(raw: unknown): SceneInput | string {
  if (!isObject(raw) || typeof raw.name !== 'string' || raw.name.length > 10 * SCENE_NAME_MAX) {
    return 'Ungültige Eingabe.';
  }
  const name = printable(raw.name, SCENE_NAME_MAX + 1);
  if (!name) return 'Bitte einen Namen angeben.';
  if (name.length > SCENE_NAME_MAX) return `Name zu lang (höchstens ${SCENE_NAME_MAX} Zeichen).`;
  if (!Array.isArray(raw.steps) || raw.steps.length > SCENE_STEPS_MAX) {
    return `Höchstens ${SCENE_STEPS_MAX} Schalter je Szene.`;
  }
  if (raw.steps.length === 0) return 'Bitte mindestens einen Schalter wählen.';
  const steps: SceneStep[] = [];
  for (const s of raw.steps as unknown[]) {
    if (!isObject(s) || !isEntityId(s.entityId) || typeof s.on !== 'boolean') return 'Ungültige Eingabe.';
    if (steps.some((x) => x.entityId === s.entityId)) return 'Jeder Schalter nur einmal je Szene.';
    steps.push({ entityId: s.entityId, on: s.on });
  }
  let hotkey: string | null = null;
  if (raw.hotkey !== null && raw.hotkey !== undefined) {
    const parsed = parseHotkey(raw.hotkey);
    if (!parsed.ok) return parsed.text;
    hotkey = parsed.hotkey;
  }
  return { name, steps, hotkey };
}

function shapeTrigger(raw: unknown): RuleTrigger | undefined {
  if (!isObject(raw)) return undefined;
  if (raw.type === 'alarm') {
    return raw.entityId === null || isEntityId(raw.entityId) ? { type: 'alarm', entityId: raw.entityId } : undefined;
  }
  if (raw.type === 'day' || raw.type === 'night') return { type: raw.type };
  if (raw.type === 'clock') {
    const days = Array.isArray(raw.days) ? (raw.days as unknown[]) : [];
    if (!isInt(raw.minute, 0, 1439) || days.length === 0 || days.length > 7) return undefined;
    if (!days.every((d) => isInt(d, 0, 6)) || new Set(days).size !== days.length) return undefined;
    return { type: 'clock', minute: raw.minute, days: (days as number[]).slice().sort((a, b) => a - b) };
  }
  if (raw.type === 'away' || raw.type === 'back') {
    return isId(raw.markerId) && isInt(raw.radius, NEAR_MIN, NEAR_MAX)
      ? { type: raw.type, markerId: raw.markerId, radius: raw.radius }
      : undefined;
  }
  return undefined;
}

function shapeAction(raw: unknown): RuleAction | undefined {
  if (!isObject(raw)) return undefined;
  if (raw.type === 'scene') return isId(raw.sceneId) ? { type: 'scene', sceneId: raw.sceneId } : undefined;
  if (raw.type === 'switch') {
    return isEntityId(raw.entityId) && typeof raw.on === 'boolean'
      ? { type: 'switch', entityId: raw.entityId, on: raw.on }
      : undefined;
  }
  return undefined;
}

/** Form einer Regel; ob es Gerät, Szene und Marker gibt, prüft `saveRule` */
function shapeRule(raw: unknown): RuleInput | string {
  if (!isObject(raw)) return 'Ungültige Eingabe.';
  const trigger = shapeTrigger(raw.trigger);
  const action = shapeAction(raw.action);
  if (!trigger || !action || typeof raw.notify !== 'boolean') return 'Ungültige Eingabe.';
  if (!isInt(raw.cooldownSec, COOLDOWN_MIN, COOLDOWN_MAX)) {
    return `Abklingzeit: ${COOLDOWN_MIN} Sekunden bis 24 Stunden.`;
  }
  return { trigger, action, notify: raw.notify, cooldownSec: raw.cooldownSec };
}

function shapeOptions(raw: unknown, base: AutomationOptions): AutomationOptions {
  const out = { ...base, oilWarn: [...base.oilWarn] };
  if (!isObject(raw)) return out;
  if (typeof raw.hotkeyNotify === 'boolean') out.hotkeyNotify = raw.hotkeyNotify;
  if (typeof raw.hotkeySound === 'boolean') out.hotkeySound = raw.hotkeySound;
  if (isInt(raw.oilMinutes, OIL_MINUTES_MIN, OIL_MINUTES_MAX)) out.oilMinutes = raw.oilMinutes;
  if (Array.isArray(raw.oilWarn) && raw.oilWarn.every((w) => isInt(w, 1, OIL_MINUTES_MAX))) {
    out.oilWarn = raw.oilWarn as number[];
  }
  // Vorwarnungen liegen vor dem Ablauf: absteigend, ohne Doppelte, höchstens drei
  out.oilWarn = [...new Set(out.oilWarn)]
    .filter((w) => w < out.oilMinutes)
    .sort((a, b) => b - a)
    .slice(0, OIL_WARN_MAX);
  return out;
}

const shapeRef = (raw: unknown): Ref | undefined => {
  if (!isObject(raw)) return undefined;
  const ref: Ref = {};
  if (typeof raw.paired === 'string' && raw.paired.length <= 200) ref.paired = raw.paired;
  if (raw.gone === true) ref.gone = true;
  return ref;
};

/** Liest den gespeicherten Stand; was nicht der Form entspricht (fremde Hand an der Datenbank), fällt weg */
function load(store: Store, now: number): Stored {
  const raw = store.read<unknown>(STORE_KEY, null);
  const r = isObject(raw) ? raw : {};
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter(isObject) : []);
  const relay = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
  const scenes: StoredScene[] = [];
  for (const s of list(r.scenes).slice(0, SCENES_TOTAL_MAX)) {
    // ein Hotkey, der den (inzwischen strengeren) Regeln nicht genügt, fällt weg; die Szene bleibt
    const lost = s.hotkey !== null && s.hotkey !== undefined && !parseHotkey(s.hotkey).ok;
    const shaped = shapeScene(lost ? { ...s, hotkey: null } : s);
    if (typeof shaped === 'string' || !isId(s.id) || !relay(s.relayId)) continue;
    const rawSteps = s.steps as Record<string, unknown>[];
    scenes.push({
      ...shaped,
      steps: shaped.steps.map((step, i) => ({ ...step, ...shapeRef(rawSteps[i]) })),
      id: s.id,
      relayId: s.relayId,
      ...(isNote(s.last) && { last: s.last }),
      ...((lost || s.hotkeyLost === true) && { hotkeyLost: true }),
    });
  }
  const rules: StoredRule[] = [];
  for (const s of list(r.rules).slice(0, RULES_TOTAL_MAX)) {
    const shaped = shapeRule(s);
    if (typeof shaped === 'string' || !isId(s.id) || !relay(s.relayId)) continue;
    const refs = isObject(s.refs) ? { trigger: shapeRef(s.refs.trigger), action: shapeRef(s.refs.action) } : undefined;
    rules.push({
      ...shaped,
      id: s.id,
      relayId: s.relayId,
      enabled: s.enabled === true,
      ...(isNote(s.last) && { last: s.last }),
      ...(refs && { refs }),
    });
  }
  const isRig = (s: Record<string, unknown>) =>
    relay(s.relayId) && isEntityId(s.entityId) && (s.kind === 'large' || s.kind === 'small');
  const oilRigs = list(r.oilRigs)
    .filter(isRig)
    .slice(0, OIL_RIGS_TOTAL_MAX)
    .map((s) => ({
      relayId: s.relayId as string,
      entityId: s.entityId as string,
      kind: s.kind as OilRigKind,
      ...(typeof s.paired === 'string' && s.paired.length <= 200 && { paired: s.paired }),
    }));
  const oilRuns = list(r.oilRuns)
    .filter((s) => isRig(s) && isId(s.timerId) && Array.isArray(s.warned))
    .slice(0, OIL_RIGS_TOTAL_MAX)
    .map((s) => ({
      relayId: s.relayId as string,
      entityId: s.entityId as string,
      kind: s.kind as OilRigKind,
      timerId: s.timerId as number,
      warned: (s.warned as unknown[]).filter((w): w is number => isInt(w, 1, OIL_MINUTES_MAX)).slice(0, OIL_WARN_MAX),
    }));
  const ids = [...scenes, ...rules].map((x) => x.id);
  // Server ohne gemerkten Zeitpunkt (ältere Daten) gelten als eben gesehen
  const seen: Record<string, number> = {};
  const rawSeen = isObject(r.seen) ? r.seen : {};
  for (const id of new Set([...scenes, ...rules, ...oilRigs].map((x) => x.relayId))) {
    const at = rawSeen[id];
    seen[id] = typeof at === 'number' && Number.isFinite(at) && at <= now ? at : now;
  }
  return {
    nextId: Math.max(isId(r.nextId) ? r.nextId : 1, ...ids.map((id) => id + 1)),
    scenes,
    rules,
    oilRigs,
    oilRuns,
    options: shapeOptions(r.options, DEFAULT_OPTIONS),
    seen,
  };
}

/** `Nicht geschaltet: Gerät nicht erreichbar (…).` → `Gerät nicht erreichbar` */
const shortReason = (text: string | undefined): string =>
  (text ?? 'fehlgeschlagen')
    .replace(/^Nicht geschaltet: /, '')
    .replace(/\s*\(.*\)/, '')
    .replace(/\.$/, '');

type Origin = 'user' | 'hotkey' | 'rule';
/** Ergebnis einer Schaltanfrage: geschaltet bzw. Fehler des Geräts, oder gar nicht erst gesendet */
type SwitchOutcome = { sent: true; result: DeviceResult } | { sent: false; why: string; limit?: boolean };

export function createAutomation(opts: {
  store: Store;
  now: () => number;
  log: Log;
  onChange: () => void;
  /** Aktiver Server */
  active: () => { relayId: string; name: string } | undefined;
  /** Bestätigte Verbindung (siehe `link.ts`) */
  link: LinkState;
  connectionId: () => number | undefined;
  /** Geräte des aktiven Servers mit letztem Stand */
  devices: () => DeviceSummary[];
  setSwitch: (relayId: string, entityId: string, on: boolean) => Promise<DeviceResult>;
  /** Eigene Marker der Karte des laufenden Wipes; `undefined`: Karte (Wipe) noch nicht bekannt */
  markers: (relayId: string) => AutomationMarker[] | undefined;
  /** Schreibt ein Ereignis ins Protokoll */
  record: (e: { relayId: string; kind: EventKind; text: string; data: Record<string, unknown> }) => void;
  notify: (n: Notice) => void;
  /** Einstellung „Benachrichtigungen ohne Ton“ */
  silent: () => boolean;
  /** Ansage im Teamchat (nur mit der Einstellung aus RCP-0032) */
  say: (text: string) => void;
  /** Legt einen Timer für den aktiven Server an */
  startTimer: (name: string, ms: number) => ActionResult;
  /** Laufende Timer */
  timers: () => { id: number; relayId: string; name: string; endsAt: number }[];
  /** Globale Hotkeys; ohne Angabe gibt es keine */
  hotkeys?: HotkeyPort;
  /** Wartet zwischen zwei Schaltungen (Tests ersetzen es) */
  sleep?: (ms: number) => Promise<void>;
  /** Ruft `fn` nach `ms` auf und liefert das Abbrechen (Tests ersetzen es) */
  later?: (fn: () => void, ms: number) => () => void;
}): Automation {
  const { store, now, log, onChange, link } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref()));
  const later =
    opts.later ??
    ((fn: () => void, ms: number) => {
      const timer = setTimeout(fn, ms);
      timer.unref();
      return () => clearTimeout(timer);
    });
  const data = load(store, now());
  let stopped = false;
  /** Bis dahin läuft keine Regel; vor `start()` nie */
  let graceUntil = Infinity;
  /** Laufende Szene: höchstens eine zur Zeit */
  let running: { sceneId: number } | undefined;
  /** Szenen von Regeln, die auf das Ende der laufenden Szene warten */
  let waiters: ((free: boolean) => void)[] = [];
  /** Regeln, deren Aktion gerade wartet oder läuft: derselbe Auslöser stößt sie nicht noch einmal an */
  const busyRules = new Set<number>();
  let paused: { until: number } | undefined;
  /** Zeitpunkte der letzten Ausführungen von Regeln (globale Bremse) */
  let recent: number[] = [];
  /** Zeitpunkte der letzten Schaltanfragen (Obergrenze je Minute) und Ende der letzten (Abstand) */
  let switchTimes: number[] = [];
  let lastSwitchEnd: number | undefined;
  let switchQueue: Promise<unknown> = Promise.resolve();
  const fired = new Map<number, number>();
  /** Anwesenheit je Regel samt dem Bezugspunkt, für den sie gilt */
  const presence = new Map<number, { state: Presence; x: number; y: number; radius: number }>();
  const phases = createPhaseWatch();
  /** Auslöser (Zeitplan, Tag/Nacht), die an fehlender Verbindung oder der Schonzeit hingen: bis `until` nachholen */
  const pending = new Map<number, { until: number; why: string }>();
  const gate = createPushGate({ now, later });
  /** Noch nicht zugeordnete Auslösungen je Server: Broadcast und Push desselben Alarms zählen einmal */
  const seenAlarms = new Map<string, { broadcast: number[]; push: number[] }>();
  /** Bestehende Verbindung und seit wann die App sie kennt */
  let conn: { id: number; since: number } | undefined;
  let clockChecked: number | undefined;
  let hotkeyRelay: string | undefined;
  let hotkeyRetried = now();

  const failed = (what: string) => (e: unknown) => log('automation', `${what} fehlgeschlagen: ${String(e)}`);
  /** Nach `stop()` wird nichts mehr geschrieben: die Datenbank kann schon zu sein */
  const save = () => {
    if (stopped) return;
    try {
      store.write(STORE_KEY, data);
    } catch (e) {
      failed('Speichern')(e);
    }
  };
  const record = (relayId: string, kind: EventKind, text: string, d: Record<string, unknown>) => {
    if (stopped) return;
    try {
      opts.record({ relayId, kind, text, data: d });
    } catch (e) {
      failed('Ereignis')(e);
    }
  };
  const notify = (title: string, body: string, silent: boolean) => {
    if (stopped) return;
    try {
      opts.notify({ title: printable(title, 120), body: printable(body, 200), silent });
    } catch (e) {
      failed('Benachrichtigung')(e);
    }
  };
  const changed = () => void (stopped || onChange());

  const hotkeys = opts.hotkeys
    ? createHotkeys({
        port: opts.hotkeys,
        now,
        cooldownMs: HOTKEY_COOLDOWN_MS,
        onPress: (sceneId) => pressed(sceneId),
        onError: failed('Hotkey'),
      })
    : undefined;

  /** Angemeldet sind nur die Hotkeys der Szenen des aktiven Servers */
  function syncHotkeys(): void {
    const relayId = opts.active()?.relayId;
    const moved = relayId !== hotkeyRelay;
    hotkeyRelay = relayId;
    const wanted = new Map<string, number>();
    for (const s of data.scenes) if (s.relayId === relayId && s.hotkey) wanted.set(s.hotkey, s.id);
    hotkeys?.sync(wanted);
    // anderer Server: abgelehnte Anmeldungen gleich noch einmal versuchen
    if (moved) retryHotkeys();
  }

  function retryHotkeys(): void {
    hotkeyRetried = now();
    if (hotkeys?.retry()) changed();
  }

  /** Merkt, seit wann die bestehende Verbindung besteht (Alter der Gerätestände) */
  function touch(): void {
    const id = link.connected() ? opts.connectionId() : undefined;
    if (id === undefined) conn = undefined;
    else if (conn?.id !== id) conn = { id, since: now() };
  }

  // --- Bindung an Geräte ---

  const matches = (dev: DeviceSummary | undefined, kind: 'switch' | 'alarm', ref: Ref | undefined) =>
    !!dev && dev.kind === kind && !ref?.gone && (ref?.paired === undefined || ref.paired === dev.pairedName);

  /**
   * Gleicht die Verweise des aktiven Servers mit den vorhandenen Geräten ab. Fehlt ein Gerät oder trägt die
   * Entity-ID inzwischen ein anderes (anderer Name aus der Kopplung), gilt der Verweis dauerhaft als „fehlt“, bis
   * der Nutzer neu speichert; eine Oil-Rig-Markierung fällt weg. So bindet sich nichts still an ein neues Gerät.
   */
  function reconcile(): void {
    const relayId = opts.active()?.relayId;
    if (relayId === undefined) return;
    const devs = opts.devices();
    const find = (entityId: string) => devs.find((d) => d.entityId === entityId);
    let dirty = false;
    /** `true`: der Verweis gilt (und kennt jetzt sein Gerät) */
    const bind = (ref: Ref, entityId: string, kind: 'switch' | 'alarm'): boolean => {
      if (ref.gone) return false;
      const dev = find(entityId);
      if (!matches(dev, kind, ref)) {
        ref.gone = true;
        dirty = true;
        return false;
      }
      if (ref.paired === undefined) {
        ref.paired = dev!.pairedName;
        dirty = true;
      }
      return true;
    };
    const rigs = data.oilRigs.filter((o) => o.relayId !== relayId || bind(o, o.entityId, 'alarm'));
    if (rigs.length !== data.oilRigs.length) {
      data.oilRigs = rigs;
      dirty = true;
    }
    for (const s of data.scenes) {
      if (s.relayId === relayId) for (const step of s.steps) bind(step, step.entityId, 'switch');
    }
    for (const r of data.rules) {
      if (r.relayId !== relayId) continue;
      const refs = (r.refs ??= {});
      if (r.trigger.type === 'alarm' && r.trigger.entityId !== null) {
        bind((refs.trigger ??= {}), r.trigger.entityId, 'alarm');
      }
      if (r.action.type === 'switch') bind((refs.action ??= {}), r.action.entityId, 'switch');
    }
    const day = Math.floor(now() / DAY_MS) * DAY_MS;
    if (data.seen[relayId] !== day) {
      data.seen[relayId] = day;
      dirty = true;
    }
    if (dirty) save();
  }

  /** Gültiger Schalter eines Verweises; `undefined`: fehlt */
  const switchOf = (devs: DeviceSummary[], entityId: string, ref: Ref | undefined) => {
    const dev = devs.find((d) => d.entityId === entityId);
    return matches(dev, 'switch', ref) ? dev : undefined;
  };

  const rigOf = (relayId: string, entityId: string) =>
    data.oilRigs.find((o) => o.relayId === relayId && o.entityId === entityId);

  /** Markierung, die für ein vorhandenes Gerät des aktiven Servers gilt */
  function validRig(relayId: string, entityId: string): OilRig | undefined {
    if (opts.active()?.relayId !== relayId) return undefined;
    reconcile();
    const rig = rigOf(relayId, entityId);
    return rig &&
      matches(
        opts.devices().find((d) => d.entityId === entityId),
        'alarm',
        rig,
      )
      ? rig
      : undefined;
  }

  /** Räumt Server ab, die lange nicht aktiv waren, wenn der Platz über alle Server knapp wird */
  function evict(): void {
    const active = opts.active()?.relayId;
    const t = now();
    const stale = new Set(
      Object.entries(data.seen)
        .filter(([id, at]) => id !== active && t - at > SERVER_STALE_MS)
        .map(([id]) => id),
    );
    if (stale.size === 0) return;
    data.scenes = data.scenes.filter((s) => !stale.has(s.relayId));
    data.rules = data.rules.filter((r) => !stale.has(r.relayId));
    data.oilRigs = data.oilRigs.filter((o) => !stale.has(o.relayId));
    for (const id of stale) delete data.seen[id];
    log('automation', 'Szenen und Regeln lange nicht genutzter Server entfernt');
  }

  // --- Schalten ---

  /** Warum nicht (weiter) geschaltet werden kann; `undefined`: alles in Ordnung */
  function blocked(relayId: string, connectionId?: number): string | undefined {
    if (stopped) return 'die App wird beendet';
    if (opts.active()?.relayId !== relayId) return 'der Server ist nicht mehr der aktive';
    if (!link.connected()) return printable(link.text(), 80) || 'keine Verbindung';
    if (connectionId !== undefined && opts.connectionId() !== connectionId) return 'die Verbindung wurde neu aufgebaut';
    return undefined;
  }

  /** Stammt der Stand aus der bestehenden Verbindung und ist er frisch? Nur dann darf „passt schon“ gelten. */
  function standKnown(dev: DeviceSummary): boolean {
    touch();
    const t = now();
    return (
      dev.state === 'ok' &&
      dev.at !== null &&
      !!conn &&
      dev.at >= conn.since &&
      t >= dev.at &&
      t - dev.at <= STAND_FRESH_MS
    );
  }

  /**
   * Die einzige Stelle, über die Szenen, Regeln und Hotkeys schalten: nacheinander, mit Abstand zur vorigen Schaltung
   * und unter der Obergrenze je Minute. Der einzelne Klick in „Geräte“ geht daran vorbei direkt an `devices.setSwitch`;
   * beide Wege laufen durch die gemeinsame Drossel (`throttle.ts`). `check` wird unmittelbar vor dem Senden geprüft
   * (Abbruch der Szene).
   */
  function request(
    relayId: string,
    entityId: string,
    on: boolean,
    origin: Origin,
    check: () => string | undefined,
  ): Promise<SwitchOutcome> {
    const job = switchQueue.then(async (): Promise<SwitchOutcome> => {
      const since = lastSwitchEnd === undefined ? Infinity : now() - lastSwitchEnd;
      if (since >= 0 && since < SCENE_GAP_MS) await sleep(SCENE_GAP_MS);
      const why = check();
      if (why) return { sent: false, why };
      const t = now();
      switchTimes = switchTimes.filter((x) => t >= x && t - x < 60_000);
      if (switchTimes.length >= (origin === 'user' ? SWITCHES_PER_MINUTE : SWITCHES_AUTO)) {
        return {
          sent: false,
          limit: true,
          why:
            origin === 'user'
              ? `höchstens ${SWITCHES_PER_MINUTE} Schaltungen je Minute (Limit von Rust+), bitte kurz warten`
              : `zu viele Schaltungen in einer Minute (Limit von Rust+)`,
        };
      }
      switchTimes.push(t);
      try {
        return { sent: true, result: await opts.setSwitch(relayId, entityId, on) };
      } catch (e) {
        failed('Schalten')(e);
        return { sent: true, result: { ok: false, text: 'fehlgeschlagen' } };
      } finally {
        lastSwitchEnd = now();
      }
    });
    switchQueue = job.catch(() => undefined);
    return job;
  }

  // --- Szenen ---

  async function run(scene: StoredScene, origin: Origin): Promise<SceneRunResult> {
    const before = blocked(scene.relayId);
    if (before) return { ok: false, text: `Nicht ausgeführt: ${before}.` };
    if (running) return { ok: false, text: 'Nicht ausgeführt: Es läuft bereits eine Szene.' };
    reconcile();
    touch();
    const connectionId = opts.connectionId();
    running = { sceneId: scene.id };
    changed();
    let switched = 0;
    let skipped = 0;
    let aborted: string | undefined;
    const failures: string[] = [];
    try {
      for (const step of scene.steps) {
        aborted = blocked(scene.relayId, connectionId);
        if (aborted) break;
        const dev = switchOf(opts.devices(), step.entityId, step);
        if (!dev) {
          failures.push(`Gerät ${step.entityId}: fehlt`);
          continue;
        }
        if (standKnown(dev) && dev.on === step.on) {
          skipped++;
          continue;
        }
        const out = await request(scene.relayId, step.entityId, step.on, origin, () =>
          blocked(scene.relayId, connectionId),
        );
        if (!out.sent) {
          aborted = out.why;
          break;
        }
        if (out.result.ok) switched++;
        else failures.push(`${dev.name}: ${shortReason(out.result.text)}`);
      }
    } finally {
      running = undefined;
      // der nächste Wartende (Szene einer Regel) ist an der Reihe
      waiters.shift()?.(true);
    }
    const needed = scene.steps.length - skipped;
    const parts = [
      needed === 0 ? 'Nichts zu schalten, alle Schalter passen schon' : `${switched} von ${needed} geschaltet`,
      needed > 0 && skipped > 0 ? `${skipped} ${skipped === 1 ? 'passte' : 'passten'} schon` : '',
      ...failures.slice(0, 3),
      failures.length > 3 ? `und ${failures.length - 3} weitere Fehler` : '',
      aborted ? `abgebrochen: ${aborted}` : '',
    ];
    const result = { ok: failures.length === 0 && !aborted, text: parts.filter(Boolean).join(', ') };
    // die Szene kann inzwischen gelöscht sein
    const current = data.scenes.find((s) => s.id === scene.id);
    if (current) {
      current.last = { at: now(), ...result };
      save();
    }
    // eine Regel schreibt ihr eigenes Ereignis samt diesem Ergebnis
    if (origin !== 'rule') {
      record(
        scene.relayId,
        'device',
        `Szene „${scene.name}“${origin === 'hotkey' ? ' (Hotkey)' : ''}: ${result.text}`,
        { type: 'scene', sceneId: scene.id, origin, ok: result.ok },
      );
    }
    changed();
    return result;
  }

  /** Wartet, bis keine Szene mehr läuft; `false` nach `QUEUE_WAIT_MS` oder beim Beenden */
  async function freeSlot(): Promise<boolean> {
    const deadline = now() + QUEUE_WAIT_MS;
    while (running) {
      const left = deadline - now();
      if (stopped || left <= 0) return false;
      const free = await new Promise<boolean>((resolve) => {
        const waiter = (ok: boolean) => {
          cancel();
          resolve(ok);
        };
        const cancel = later(() => {
          waiters = waiters.filter((w) => w !== waiter);
          resolve(false);
        }, left);
        waiters.push(waiter);
      });
      if (!free) return false;
    }
    return !stopped;
  }

  /** Hotkey gedrückt: Szene ausführen und, weil das Fenster meist verdeckt ist, das Ergebnis melden */
  function pressed(sceneId: number): void {
    const scene = data.scenes.find((s) => s.id === sceneId);
    if (!scene || stopped) return;
    // Server gewechselt, aber noch nicht abgemeldet: jetzt abmelden und nichts tun
    if (opts.active()?.relayId !== scene.relayId) return syncHotkeys();
    void run(scene, 'hotkey').then((r) => {
      if (!data.options.hotkeyNotify) return;
      notify(`Szene „${scene.name}“`, r.text, !data.options.hotkeySound);
    }, failed('Szene'));
  }

  function sceneSummary(s: StoredScene, devs: DeviceSummary[]): SceneSummary {
    return {
      id: s.id,
      name: s.name,
      steps: s.steps.map((step) => {
        const dev = switchOf(devs, step.entityId, step);
        return { entityId: step.entityId, on: step.on, name: dev?.name ?? `Gerät ${step.entityId}`, missing: !dev };
      }),
      hotkey: s.hotkey,
      hotkeyState: s.hotkey && hotkeys ? hotkeys.state(s.hotkey) : 'none',
      hotkeyLost: s.hotkeyLost === true,
      last: s.last ?? null,
      running: running?.sceneId === s.id,
    };
  }

  // --- Regeln ---

  /** Name des Geräts eines Verweises; fehlt es, die Entity-ID */
  const refName = (devs: DeviceSummary[], entityId: string, kind: 'switch' | 'alarm', ref: Ref | undefined) => {
    const dev = devs.find((d) => d.entityId === entityId);
    return matches(dev, kind, ref) ? dev!.name : `Gerät ${entityId}`;
  };

  /** Kurzform des Auslösers für Ereignisse und Benachrichtigungen */
  function triggerShort(r: StoredRule, devs: DeviceSummary[]): string {
    const t = r.trigger;
    if (t.type === 'alarm') {
      return t.entityId === null ? 'Alarm' : `Alarm „${refName(devs, t.entityId, 'alarm', r.refs?.trigger)}“`;
    }
    if (t.type === 'day') return 'Tag beginnt';
    if (t.type === 'night') return 'Nacht beginnt';
    if (t.type === 'clock') return `${clockText(t.minute)} Uhr, ${daysText(t.days)}`;
    const marker = opts.markers(r.relayId)?.find((m) => m.id === t.markerId)?.name ?? 'Marker';
    return t.type === 'away' ? `alle weg von „${marker}“` : `jemand zurück bei „${marker}“`;
  }

  function ruleText(r: StoredRule, devs: DeviceSummary[]): string {
    const t = r.trigger;
    const marker = () => opts.markers(r.relayId)?.find((m) => m.id === (t as { markerId: number }).markerId)?.name;
    const when =
      t.type === 'alarm'
        ? t.entityId === null
          ? 'Wenn irgendein Alarm auslöst'
          : `Wenn der Alarm „${refName(devs, t.entityId, 'alarm', r.refs?.trigger)}“ auslöst`
        : t.type === 'day'
          ? 'Wenn im Spiel der Tag beginnt'
          : t.type === 'night'
            ? 'Wenn im Spiel die Nacht beginnt'
            : t.type === 'clock'
              ? `Um ${clockText(t.minute)} Uhr (${daysText(t.days)})`
              : t.type === 'away'
                ? `Wenn niemand vom Team mehr näher als ${t.radius} m an „${marker() ?? 'Marker fehlt'}“ ist`
                : `Wenn wieder jemand vom Team näher als ${t.radius} m an „${marker() ?? 'Marker fehlt'}“ ist`;
    const a = r.action;
    const then =
      a.type === 'scene'
        ? `Szene „${data.scenes.find((s) => s.id === a.sceneId && s.relayId === r.relayId)?.name ?? 'fehlt'}“ ausführen`
        : `„${refName(devs, a.entityId, 'switch', r.refs?.action)}“ ${a.on ? 'einschalten' : 'ausschalten'}`;
    return `${when}, dann ${then}`;
  }

  function ruleProblem(r: StoredRule, devs: DeviceSummary[]): string | null {
    const has = (entityId: string, kind: 'switch' | 'alarm', ref: Ref | undefined) =>
      matches(
        devs.find((d) => d.entityId === entityId),
        kind,
        ref,
      );
    const t = r.trigger;
    if (t.type === 'alarm' && t.entityId !== null && !has(t.entityId, 'alarm', r.refs?.trigger)) {
      return 'Den Smart Alarm gibt es in der App nicht mehr (entfernt oder neu gekoppelt). Bitte die Regel neu speichern.';
    }
    if (t.type === 'away' || t.type === 'back') {
      const markers = opts.markers(r.relayId);
      if (markers && !markers.some((m) => m.id === t.markerId)) {
        return 'Den Marker gibt es nicht mehr (gelöscht oder neuer Wipe).';
      }
    }
    const a = r.action;
    if (a.type === 'scene' && !data.scenes.some((s) => s.id === a.sceneId && s.relayId === r.relayId)) {
      return 'Die Szene gibt es nicht mehr.';
    }
    if (a.type === 'switch' && !has(a.entityId, 'switch', r.refs?.action)) {
      return 'Den Schalter gibt es in der App nicht mehr (entfernt oder neu gekoppelt). Bitte die Regel neu speichern.';
    }
    return null;
  }

  async function execute(rule: StoredRule): Promise<SceneRunResult> {
    const a = rule.action;
    if (a.type === 'scene') {
      const scene = data.scenes.find((s) => s.id === a.sceneId && s.relayId === rule.relayId);
      if (!scene) return { ok: false, text: 'Die Szene gibt es nicht mehr.' };
      const r = await run(scene, 'rule');
      return { ok: r.ok, text: `Szene „${scene.name}“: ${r.text}` };
    }
    reconcile();
    const dev = switchOf(opts.devices(), a.entityId, rule.refs?.action);
    if (!dev) return { ok: false, text: 'Den Schalter gibt es in der App nicht mehr.' };
    if (standKnown(dev) && dev.on === a.on) return { ok: true, text: `${dev.name} war schon ${a.on ? 'an' : 'aus'}` };
    const out = await request(rule.relayId, a.entityId, a.on, 'rule', () => blocked(rule.relayId));
    if (!out.sent) return { ok: false, text: `${dev.name}: nicht geschaltet, ${out.why}` };
    return out.result.ok
      ? { ok: true, text: `${dev.name} ${a.on ? 'eingeschaltet' : 'ausgeschaltet'}` }
      : { ok: false, text: `${dev.name}: ${shortReason(out.result.text)}` };
  }

  /** Merkt das Ergebnis an der Regel (ohne Ereignis) */
  function remember(id: number, ok: boolean, text: string): void {
    const rule = data.rules.find((r) => r.id === id);
    if (!rule || stopped) return;
    rule.last = { at: now(), ok, text };
    save();
    changed();
  }

  /**
   * Führt die Aktion aus. Ist sie eine Szene und läuft gerade eine andere, wartet sie bis zu 30 s auf ihren Platz
   * (ein Platz je Regel). Abklingzeit und Bremse zählen erst, wenn wirklich ausgeführt oder endgültig verworfen wird.
   */
  async function perform(rule: StoredRule, serverName: string): Promise<void> {
    busyRules.add(rule.id);
    try {
      const short = triggerShort(rule, opts.devices());
      if (rule.action.type === 'scene' && running) {
        remember(rule.id, true, 'Wartet: Es läuft gerade eine andere Szene.');
        if (!(await freeSlot())) {
          fired.set(rule.id, now());
          const text = `Verworfen: ${QUEUE_WAIT_MS / 1000} s lang lief eine andere Szene.`;
          record(rule.relayId, 'device', `Regel (${short}): ${text}`, { type: 'rule', ruleId: rule.id, ok: false });
          return remember(rule.id, false, text);
        }
        // während des Wartens kann sich alles geändert haben
        const why = blocked(rule.relayId);
        if (why) return remember(rule.id, false, `Nicht ausgeführt: ${why}.`);
        if (!data.rules.some((r) => r.id === rule.id && r.enabled)) return;
        if (paused) return remember(rule.id, false, 'Nicht ausgeführt: Regeln sind pausiert.');
      }
      const t = now();
      recent.push(t);
      fired.set(rule.id, t);
      const r = await execute(rule).catch((e: unknown) => {
        failed('Regel')(e);
        return { ok: false, text: 'fehlgeschlagen' };
      });
      if (stopped) return;
      record(rule.relayId, 'device', `Regel (${short}): ${r.text}`, { type: 'rule', ruleId: rule.id, ok: r.ok });
      if (rule.notify) notify(`Regel: ${short}`, `${r.text} · ${serverName}`, opts.silent());
      remember(rule.id, r.ok, r.text);
    } finally {
      busyRules.delete(rule.id);
    }
  }

  /**
   * Der Auslöser einer Regel ist eingetreten: prüft das Sicherheitsnetz und stößt die Aktion an.
   * `wait`: hängt es nur an der Verbindung oder der Schonzeit, kommt der Grund zurück und der Aufrufer darf es bis
   * zu einer Frist erneut versuchen (Zeitplan, Tag/Nacht); sonst steht der Grund sofort an der Regel.
   */
  function fire(rule: StoredRule, wait = false): string | undefined {
    if (stopped || !rule.enabled) return undefined;
    const active = opts.active();
    // nur für den Server, zu dem die Regel gehört, und nur, solange er der aktive ist
    if (!active || active.relayId !== rule.relayId) return undefined;
    if (busyRules.has(rule.id)) return undefined;
    const t = now();
    // Zeitpläne kennen keine Abklingzeit: `clockDue` lässt jeden Zeitpunkt genau einmal zu
    if (rule.trigger.type !== 'clock') {
      const last = fired.get(rule.id);
      if (last !== undefined && t >= last && t - last < rule.cooldownSec * 1000) return undefined;
    }
    const hold = !link.connected()
      ? 'keine Verbindung'
      : t < graceUntil
        ? 'Schonzeit nach dem Start der App'
        : undefined;
    if (hold) {
      if (wait) return hold;
      remember(rule.id, false, `Nicht ausgeführt: ${hold}.`);
      return undefined;
    }
    if (paused) {
      remember(rule.id, false, 'Nicht ausgeführt: Regeln sind pausiert.');
      return undefined;
    }
    recent = recent.filter((x) => t >= x && t - x < 60_000);
    if (recent.length >= RULES_PER_MINUTE) {
      paused = { until: t + PAUSE_MS };
      log('automation', 'Regeln pausiert (globale Bremse)');
      const text = `Regeln pausiert: mehr als ${RULES_PER_MINUTE} Ausführungen in einer Minute`;
      record(rule.relayId, 'device', text, { type: 'rules-paused' });
      notify('Regeln pausiert', `${text}. In „Geräte & Kameras“ lassen sie sich fortsetzen.`, opts.silent());
      remember(rule.id, false, 'Nicht ausgeführt: Regeln sind pausiert.');
      return undefined;
    }
    void perform(rule, active.name).catch(failed('Regel'));
    return undefined;
  }

  /** Auslöser, der bis `until` nachgeholt werden darf (Zeitplan, Tag/Nacht) */
  function fireOrKeep(rule: StoredRule, until: number): void {
    const why = fire(rule, true);
    if (why) pending.set(rule.id, { until, why });
    else pending.delete(rule.id);
  }

  function retryPending(t: number): void {
    for (const [id, p] of pending) {
      const rule = data.rules.find((r) => r.id === id && r.enabled);
      if (!rule || opts.active()?.relayId !== rule.relayId) {
        pending.delete(id);
        continue;
      }
      if (t > p.until) {
        pending.delete(id);
        remember(id, false, `Verworfen: ${CLOCK_LATE_MS / 1000} s lang ${p.why}.`);
        continue;
      }
      const why = fire(rule, true);
      if (why) p.why = why;
      else pending.delete(id);
    }
  }

  const rulesOf = (relayId: string) => data.rules.filter((r) => r.relayId === relayId && r.enabled);

  // --- Oil-Rig-Timer ---

  function oilAlarm(rig: OilRig): void {
    const timers = opts.timers();
    // Mehrfachauslösung: solange der Countdown dieses Empfängers läuft, startet kein zweiter
    if (data.oilRuns.some((r) => r.relayId === rig.relayId && r.entityId === rig.entityId)) {
      data.oilRuns = data.oilRuns.filter((r) => timers.some((x) => x.id === r.timerId));
      if (data.oilRuns.some((r) => r.relayId === rig.relayId && r.entityId === rig.entityId)) return;
    }
    const name = OIL_RIG_NAMES[rig.kind];
    const known = new Set(timers.map((x) => x.id));
    const result = opts.startTimer(name, data.options.oilMinutes * 60_000);
    if (!result.ok) {
      record(rig.relayId, 'timer', `${name}: Timer nicht gestartet (${shortReason(result.text)})`, { type: 'oilrig' });
      return;
    }
    const timer = opts
      .timers()
      .filter((x) => !known.has(x.id) && x.relayId === rig.relayId && x.name === name)
      .sort((a, b) => b.id - a.id)[0];
    if (!timer) return;
    data.oilRuns.push({ relayId: rig.relayId, entityId: rig.entityId, kind: rig.kind, timerId: timer.id, warned: [] });
    save();
    changed();
  }

  function oilTick(t: number): void {
    if (data.oilRuns.length === 0) return;
    const timers = opts.timers();
    let dirty = false;
    const keep: OilRun[] = [];
    for (const r of data.oilRuns) {
      const timer = timers.find((x) => x.id === r.timerId);
      // abgelaufen oder vom Nutzer abgebrochen: keine Vorwarnungen mehr
      if (!timer) {
        dirty = true;
        continue;
      }
      keep.push(r);
      const left = timer.endsAt - t;
      for (const w of data.options.oilWarn) {
        if (r.warned.includes(w) || left > w * 60_000) continue;
        r.warned.push(w);
        dirty = true;
        if (left <= w * 60_000 - WARN_LATE_MS) continue;
        const text = `${OIL_RIG_NAMES[r.kind]}: Kiste in ${w} min offen`;
        record(r.relayId, 'timer', text, { type: 'oilrig', minutes: w });
        notify(text, '', opts.silent());
        if (opts.active()?.relayId === r.relayId) opts.say(text);
      }
    }
    if (!dirty) return;
    data.oilRuns = keep;
    save();
    changed();
  }

  // --- Alarme ---

  /**
   * „Irgendein Alarm“ über Broadcast oder Push. Derselbe Alarm kommt meist auf beiden Wegen: die zweite Meldung
   * binnen `ALARM_DEDUPE_MS` hebt sich mit der ersten auf, unabhängig von der Abklingzeit der Regeln.
   */
  function anyAlarm(relayId: string, source: 'broadcast' | 'push'): void {
    const t = now();
    const seen = seenAlarms.get(relayId) ?? { broadcast: [], push: [] };
    seenAlarms.set(relayId, seen);
    const fresh = (list: number[]) => list.filter((at) => t >= at && t - at <= ALARM_DEDUPE_MS);
    seen.broadcast = fresh(seen.broadcast);
    seen.push = fresh(seen.push);
    const other = source === 'broadcast' ? seen.push : seen.broadcast;
    if (other.length > 0) return void other.shift();
    seen[source].push(t);
    for (const rule of rulesOf(relayId)) {
      if (rule.trigger.type === 'alarm' && rule.trigger.entityId === null) fire(rule);
    }
  }

  /** Broadcast eines Smart Alarms des aktiven Servers */
  function alarm(relayId: string, entityId: string | null): void {
    if (stopped || opts.active()?.relayId !== relayId) return;
    touch();
    const rig = entityId === null ? undefined : validRig(relayId, entityId);
    if (rig) {
      // den zugehörigen Push hält das Tor still (er ist kein Raid-Alarm)
      gate.broadcast(relayId);
      oilAlarm(rig);
    }
    if (entityId !== null) {
      for (const rule of rulesOf(relayId)) {
        const t = rule.trigger;
        if (t.type !== 'alarm' || t.entityId !== entityId) continue;
        const dev = opts.devices().find((d) => d.entityId === entityId);
        if (matches(dev, 'alarm', rule.refs?.trigger)) fire(rule);
      }
    }
    // ein Oil-Rig-Empfänger ist kein Raid: „irgendein Alarm“ meint ihn nicht
    if (!rig) anyAlarm(relayId, 'broadcast');
  }

  // --- Aufrufe der Oberfläche ---

  const WRONG_SERVER: ActionResult = { ok: false, text: 'Das geht nur für den aktiven Server.' };
  const owns = (relayId: string) => opts.active()?.relayId === relayId;

  const api: AutomationApi = {
    state() {
      const active = opts.active();
      const connection = { connected: link.connected(), text: link.text() };
      const t = now();
      touch();
      if (active?.relayId !== hotkeyRelay) syncHotkeys();
      const base = {
        connection,
        paused: paused && t < paused.until ? { until: paused.until } : null,
        graceUntil: Number.isFinite(graceUntil) && t < graceUntil ? graceUntil : null,
        options: { ...data.options, oilWarn: [...data.options.oilWarn] },
        hotkeys: !!hotkeys,
      };
      if (!active) return { ...base, server: null, relayId: null, scenes: [], rules: [], markers: null, oilRigs: [] };
      reconcile();
      const devs = opts.devices();
      return {
        ...base,
        server: active.name,
        relayId: active.relayId,
        scenes: data.scenes.filter((s) => s.relayId === active.relayId).map((s) => sceneSummary(s, devs)),
        rules: data.rules
          .filter((r) => r.relayId === active.relayId)
          .map((r): RuleSummary => ({
            id: r.id,
            enabled: r.enabled,
            trigger: r.trigger,
            action: r.action,
            notify: r.notify,
            cooldownSec: r.cooldownSec,
            text: ruleText(r, devs),
            problem: ruleProblem(r, devs),
            last: r.last ?? null,
          })),
        markers: opts.markers(active.relayId)?.map((m) => ({ id: m.id, name: m.name, grid: m.grid })) ?? null,
        oilRigs: data.oilRigs
          .filter((o) => o.relayId === active.relayId)
          .map((o) => ({ entityId: o.entityId, kind: o.kind })),
      };
    },
    saveScene(relayId, id, input) {
      if (!owns(relayId)) return WRONG_SERVER;
      const shaped = shapeScene(input);
      if (typeof shaped === 'string') return { ok: false, text: shaped };
      const mine = data.scenes.filter((s) => s.relayId === relayId);
      const old = id === null ? undefined : mine.find((s) => s.id === id);
      if (id !== null && !old) return { ok: false, text: 'Die Szene gibt es nicht mehr.' };
      if (running && running.sceneId === id) return { ok: false, text: 'Die Szene läuft gerade.' };
      if (!old && mine.length >= SCENES_MAX) return { ok: false, text: `Höchstens ${SCENES_MAX} Szenen je Server.` };
      if (!old && data.scenes.length >= SCENES_TOTAL_MAX) evict();
      if (!old && data.scenes.length >= SCENES_TOTAL_MAX) return { ok: false, text: 'Zu viele Szenen.' };
      const others = mine.filter((s) => s.id !== id);
      if (others.some((s) => s.name.toLowerCase() === shaped.name.toLowerCase())) {
        return { ok: false, text: 'Eine Szene mit diesem Namen gibt es schon.' };
      }
      const devs = opts.devices();
      const steps: StoredStep[] = [];
      for (const s of shaped.steps) {
        const dev = devs.find((d) => d.entityId === s.entityId && d.kind === 'switch');
        if (!dev) return { ok: false, text: `Gerät ${s.entityId} ist kein Smart Switch dieses Servers.` };
        // neu gespeichert: der Schalter ist das Gerät, das jetzt unter dieser ID gekoppelt ist
        steps.push({ ...s, paired: dev.pairedName });
      }
      if (shaped.hotkey) {
        if (!hotkeys) return { ok: false, text: 'Hotkeys stehen hier nicht zur Verfügung.' };
        const taken = others.find((s) => s.hotkey === shaped.hotkey);
        if (taken) return { ok: false, text: `Die Tastenkombination gehört schon zur Szene „${taken.name}“.` };
      }
      if (old) {
        Object.assign(old, shaped, { steps });
        delete old.hotkeyLost;
      } else data.scenes.push({ ...shaped, steps, id: data.nextId++, relayId });
      save();
      syncHotkeys();
      changed();
      if (shaped.hotkey && hotkeys?.state(shaped.hotkey) === 'failed') {
        return {
          ok: true,
          text: 'Gespeichert. Die Tastenkombination ließ sich nicht anmelden (von einem anderen Programm belegt?). Die App versucht es alle paar Minuten erneut.',
        };
      }
      return { ok: true };
    },
    deleteScene(relayId, id) {
      if (!owns(relayId)) return WRONG_SERVER;
      if (running?.sceneId === id) return { ok: false, text: 'Die Szene läuft gerade.' };
      const before = data.scenes.length;
      data.scenes = data.scenes.filter((s) => !(s.id === id && s.relayId === relayId));
      if (data.scenes.length === before) return { ok: false, text: 'Die Szene gibt es nicht mehr.' };
      save();
      syncHotkeys();
      changed();
      return { ok: true };
    },
    async runScene(relayId, id) {
      const scene = data.scenes.find((s) => s.id === id && s.relayId === relayId);
      if (!scene) return { ok: false, text: 'Die Szene gibt es nicht mehr.' };
      return run(scene, 'user');
    },
    saveRule(relayId, id, input) {
      if (!owns(relayId)) return WRONG_SERVER;
      const shaped = shapeRule(input);
      if (typeof shaped === 'string') return { ok: false, text: shaped };
      const mine = data.rules.filter((r) => r.relayId === relayId);
      const old = id === null ? undefined : mine.find((r) => r.id === id);
      if (id !== null && !old) return { ok: false, text: 'Die Regel gibt es nicht mehr.' };
      if (!old && mine.length >= RULES_MAX) return { ok: false, text: `Höchstens ${RULES_MAX} Regeln je Server.` };
      if (!old && data.rules.length >= RULES_TOTAL_MAX) evict();
      if (!old && data.rules.length >= RULES_TOTAL_MAX) return { ok: false, text: 'Zu viele Regeln.' };
      const devs = opts.devices();
      const find = (entityId: string, kind: 'switch' | 'alarm') =>
        devs.find((d) => d.entityId === entityId && d.kind === kind);
      const refs: NonNullable<StoredRule['refs']> = {};
      const t = shaped.trigger;
      if (t.type === 'alarm' && t.entityId !== null) {
        const dev = find(t.entityId, 'alarm');
        if (!dev) return { ok: false, text: 'Der Auslöser ist kein Smart Alarm dieses Servers.' };
        refs.trigger = { paired: dev.pairedName };
      }
      if (t.type === 'away' || t.type === 'back') {
        const markers = opts.markers(relayId);
        if (!markers) return { ok: false, text: 'Die Karte dieses Servers ist noch nicht bekannt (keine Verbindung).' };
        if (!markers.some((m) => m.id === t.markerId)) return { ok: false, text: 'Den Marker gibt es nicht.' };
      }
      const a = shaped.action;
      if (a.type === 'scene' && !data.scenes.some((s) => s.id === a.sceneId && s.relayId === relayId)) {
        return { ok: false, text: 'Die Szene gibt es nicht.' };
      }
      if (a.type === 'switch') {
        const dev = find(a.entityId, 'switch');
        if (!dev) return { ok: false, text: 'Das Ziel ist kein Smart Switch dieses Servers.' };
        refs.action = { paired: dev.pairedName };
      }
      if (old) {
        Object.assign(old, shaped, { refs });
        // geänderte Regel: Anwesenheit, Abklingzeit und Vorgemerktes beginnen neu
        presence.delete(old.id);
        fired.delete(old.id);
        pending.delete(old.id);
      } else data.rules.push({ ...shaped, refs, id: data.nextId++, relayId, enabled: true });
      save();
      changed();
      return { ok: true };
    },
    deleteRule(relayId, id) {
      if (!owns(relayId)) return WRONG_SERVER;
      const before = data.rules.length;
      data.rules = data.rules.filter((r) => !(r.id === id && r.relayId === relayId));
      if (data.rules.length === before) return { ok: false, text: 'Die Regel gibt es nicht mehr.' };
      presence.delete(id);
      fired.delete(id);
      pending.delete(id);
      save();
      changed();
      return { ok: true };
    },
    setRuleEnabled(relayId, id, on) {
      if (!owns(relayId)) return WRONG_SERVER;
      const rule = data.rules.find((r) => r.id === id && r.relayId === relayId);
      if (!rule) return { ok: false, text: 'Die Regel gibt es nicht mehr.' };
      rule.enabled = on;
      // wieder eingeschaltet: der nächste Stand wird nur übernommen
      presence.delete(id);
      pending.delete(id);
      save();
      changed();
      return { ok: true };
    },
    setOilRig(relayId, entityId, kind) {
      if (!owns(relayId)) return WRONG_SERVER;
      if (kind !== null && kind !== 'large' && kind !== 'small') return { ok: false, text: 'Ungültige Eingabe.' };
      const dev = opts.devices().find((d) => d.entityId === entityId && d.kind === 'alarm');
      if (kind !== null && !dev) return { ok: false, text: 'Das Gerät ist kein Smart Alarm dieses Servers.' };
      const rest = data.oilRigs.filter((o) => !(o.relayId === relayId && o.entityId === entityId));
      if (kind !== null && rest.length >= OIL_RIGS_TOTAL_MAX) return { ok: false, text: 'Zu viele Einträge.' };
      data.oilRigs = kind === null ? rest : [...rest, { relayId, entityId, kind, paired: dev!.pairedName }];
      save();
      changed();
      return { ok: true };
    },
    setOptions(patch) {
      data.options = shapeOptions(patch, data.options);
      save();
      changed();
      return { ...data.options, oilWarn: [...data.options.oilWarn] };
    },
    resumeRules() {
      if (!paused) return { ok: true };
      paused = undefined;
      recent = [];
      const active = opts.active();
      if (active) record(active.relayId, 'device', 'Regeln laufen wieder', { type: 'rules-resumed' });
      changed();
      return { ok: true };
    },
  };

  return {
    api,
    start() {
      graceUntil = now() + GRACE_MS;
      clockChecked = now();
      touch();
      syncHotkeys();
    },
    stop() {
      stopped = true;
      hotkeys?.stop();
      gate.stop();
      // wartende Szenen von Regeln geben auf
      const open = waiters;
      waiters = [];
      for (const w of open) w(false);
    },
    connected() {
      if (!stopped) touch();
    },
    tick() {
      if (stopped) return;
      const t = now();
      const active = opts.active();
      touch();
      if (active?.relayId !== hotkeyRelay) syncHotkeys();
      else if (t - hotkeyRetried >= HOTKEY_RETRY_MS || t < hotkeyRetried) retryHotkeys();
      reconcile();
      if (paused && t >= paused.until) {
        paused = undefined;
        recent = [];
        if (active) record(active.relayId, 'device', 'Regeln laufen wieder', { type: 'rules-resumed' });
        changed();
      }
      retryPending(t);
      const since = clockChecked;
      clockChecked = t;
      // ohne vorige Prüfung oder nach einem Sprung der Uhr zurück: nichts nachholen
      if (active && since !== undefined && t > since) {
        for (const rule of rulesOf(active.relayId)) {
          const trigger = rule.trigger;
          if (trigger.type !== 'clock' || !clockDue(since, t, trigger.minute, trigger.days)) continue;
          // hängt es an Verbindung oder Schonzeit, bleibt der Zeitpunkt bis 90 s nach der Uhrzeit vorgemerkt
          fireOrKeep(rule, lastOccurrence(t, trigger.minute).at + CLOCK_LATE_MS);
        }
      }
      oilTick(t);
    },
    alarm,
    isOilRig: (relayId, entityId) => !stopped && !!validRig(relayId, entityId),
    pushAlarm(relayId, rawTitle) {
      // Pushes anderer Server lösen nichts aus: Regeln gehören zum aktiven Server
      if (stopped || opts.active()?.relayId !== relayId) return;
      reconcile();
      // wie in `activity.ts`: der Name eines gewöhnlichen Smart Alarms (und keines Oil-Rig-Empfängers) macht den
      // Push sofort zum Alarm; still wird ein Push nie über den Namen
      const title = printable(rawTitle, 60);
      const named = opts.devices().filter((d) => d.kind === 'alarm' && (d.pairedName === title || d.name === title));
      if (named.length > 0 && !named.some((d) => rigOf(relayId, d.entityId))) return anyAlarm(relayId, 'push');
      // Zurückhalten lohnt nur, wenn der Broadcast eines Oil-Rig-Empfängers überhaupt kommen kann
      const canHold = link.connected() && data.oilRigs.some((o) => o.relayId === relayId);
      gate.push(relayId, canHold, (quiet) => {
        if (!quiet && !stopped) anyAlarm(relayId, 'push');
      });
    },
    team(relayId, members) {
      if (stopped || opts.active()?.relayId !== relayId) return;
      const rules = rulesOf(relayId).filter((r) => r.trigger.type === 'away' || r.trigger.type === 'back');
      if (rules.length === 0) return;
      const markers = opts.markers(relayId);
      const t = now();
      for (const rule of rules) {
        const trigger = rule.trigger as Extract<RuleTrigger, { type: 'away' | 'back' }>;
        const marker = markers?.find((m) => m.id === trigger.markerId);
        const distance = marker ? nearest(members, marker.x, marker.y) : undefined;
        // ohne Bezugspunkt oder mit unbrauchbarem Stand: nichts tun; der nächste brauchbare Stand zählt neu
        if (!marker || distance === undefined) {
          if (!marker) presence.delete(rule.id);
          continue;
        }
        const old = presence.get(rule.id);
        // verschobener Marker oder anderer Umkreis: der Stand gilt für einen anderen Ort und wird nur übernommen
        const same = old && old.x === marker.x && old.y === marker.y && old.radius === trigger.radius;
        const step = presenceStep(same ? old.state : undefined, t, distance, trigger.radius);
        presence.set(rule.id, { state: step.state, x: marker.x, y: marker.y, radius: trigger.radius });
        if (step.event === trigger.type) fire(rule);
      }
    },
    gameTime(s) {
      if (stopped) return;
      const phase = phases.feed(s);
      if (!phase || opts.active()?.relayId !== s.relayId) return;
      // der Wechsel selbst zählt; hängt es nur an Verbindung oder Schonzeit, bleibt er 90 s vorgemerkt
      for (const rule of rulesOf(s.relayId)) if (rule.trigger.type === phase) fireOrKeep(rule, now() + CLOCK_LATE_MS);
    },
  };
}
