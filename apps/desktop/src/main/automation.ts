// Szenen, Regeln, Zeitpläne, Hotkeys und Oil-Rig-Timer (RCP-0042). Geschaltet werden ausschließlich Smart Switches
// über Rust+ (`devices.setSwitch`); nichts hiervon gibt etwas ins Spiel ein. Alles liegt als JSON in `rust_state`.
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
import { clockDue, createPhaseWatch, nearest, presenceStep, type Presence } from './rules.js';
import type { Store } from './settings.js';

/**
 * Abstand zwischen zwei Schaltungen einer Szene. Je Schaltung gehen zwei Anfragen an Rust+ (`setEntityValue` und das
 * Nachlesen). Nach den öffentlich bekannten Angaben zu Rust+ hat jeder Spieler ein Budget von 25 Anfragen, das sich
 * mit 3 je Sekunde auffüllt (nicht am Server nachgemessen): 20 Schalter im Abstand von 500 ms verbrauchen höchstens
 * 40 in mindestens 9,5 s, in denen rund 28 nachkommen; für die übrigen Abfragen der App bleibt Luft.
 */
export const SCENE_GAP_MS = 500;
/** Nach einem angenommenen Hotkey verfallen weitere Drücke derselben Kombination so lange */
export const HOTKEY_COOLDOWN_MS = 3_000;
/** Nach dem Start der App läuft so lange keine Regel */
export const GRACE_MS = 30_000;
/** Globale Bremse: mehr Ausführungen von Regeln in einer Minute halten alle Regeln an */
export const RULES_PER_MINUTE = 6;
export const PAUSE_MS = 10 * 60_000;
/** Eine Vorwarnung, die mehr als so viel zu spät käme, entfällt */
const WARN_LATE_MS = 60_000;
/** Über alle Server: mehr nimmt die App nicht an (Größe des Eintrags in `rust_state`) */
const SCENES_TOTAL_MAX = 100;
const RULES_TOTAL_MAX = 200;
const OIL_RIGS_TOTAL_MAX = 100;
const STORE_KEY = 'desktopAutomation';

interface StoredScene extends SceneInput {
  id: number;
  relayId: string;
  last?: RunNote;
}
interface StoredRule extends RuleInput {
  id: number;
  relayId: string;
  enabled: boolean;
  last?: RunNote;
}
interface OilRig {
  relayId: string;
  entityId: string;
  kind: OilRigKind;
}
/** Laufender Kisten-Countdown zu einem Empfänger */
interface OilRun extends OilRig {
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
  /** Meldet alle Hotkeys ab; eine laufende Szene bricht vor dem nächsten Schalter ab */
  stop(): void;
  /** Zeitpläne, Vorwarnungen, Pause der Bremse, Hotkeys nach einem Serverwechsel; der Hauptprozess ruft es alle 5 s */
  tick(): void;
  /** Ein Smart Alarm hat ausgelöst (Broadcast); `entityId` = `null`: Alarm ohne zugeordnetes Gerät */
  alarm(relayId: string, entityId: string | null): void;
  /** Alarm-Push: gilt für die Smart Alarms des aktiven Servers, deren Name dem Titel entspricht */
  pushAlarm(relayId: string, title: string): void;
  /** Ist der Smart Alarm als Oil-Rig-Empfänger markiert? (Seine Auslösung ist kein Raid-Alarm.) */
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
    return isInt(raw.markerId, 1, Number.MAX_SAFE_INTEGER) && isInt(raw.radius, NEAR_MIN, NEAR_MAX)
      ? { type: raw.type, markerId: raw.markerId, radius: raw.radius }
      : undefined;
  }
  return undefined;
}

function shapeAction(raw: unknown): RuleAction | undefined {
  if (!isObject(raw)) return undefined;
  if (raw.type === 'scene') {
    return isInt(raw.sceneId, 1, Number.MAX_SAFE_INTEGER) ? { type: 'scene', sceneId: raw.sceneId } : undefined;
  }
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

/** Liest den gespeicherten Stand; was nicht der Form entspricht (fremde Hand an der Datenbank), fällt weg */
function load(store: Store): Stored {
  const raw = store.read<unknown>(STORE_KEY, null);
  const r = isObject(raw) ? raw : {};
  const list = (v: unknown) => (Array.isArray(v) ? (v as unknown[]).filter(isObject) : []);
  const relay = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
  const scenes: StoredScene[] = [];
  for (const s of list(r.scenes).slice(0, SCENES_TOTAL_MAX)) {
    const shaped = shapeScene(s);
    if (typeof shaped === 'string' || !isInt(s.id, 1, Number.MAX_SAFE_INTEGER) || !relay(s.relayId)) continue;
    scenes.push({ ...shaped, id: s.id, relayId: s.relayId, ...(isNote(s.last) && { last: s.last }) });
  }
  const rules: StoredRule[] = [];
  for (const s of list(r.rules).slice(0, RULES_TOTAL_MAX)) {
    const shaped = shapeRule(s);
    if (typeof shaped === 'string' || !isInt(s.id, 1, Number.MAX_SAFE_INTEGER) || !relay(s.relayId)) continue;
    rules.push({
      ...shaped,
      id: s.id,
      relayId: s.relayId,
      enabled: s.enabled === true,
      ...(isNote(s.last) && { last: s.last }),
    });
  }
  const isRig = (s: Record<string, unknown>) =>
    relay(s.relayId) && isEntityId(s.entityId) && (s.kind === 'large' || s.kind === 'small');
  const oilRigs = list(r.oilRigs)
    .filter(isRig)
    .slice(0, OIL_RIGS_TOTAL_MAX)
    .map((s) => ({ relayId: s.relayId as string, entityId: s.entityId as string, kind: s.kind as OilRigKind }));
  const oilRuns = list(r.oilRuns)
    .filter((s) => isRig(s) && isInt(s.timerId, 1, Number.MAX_SAFE_INTEGER) && Array.isArray(s.warned))
    .slice(0, OIL_RIGS_TOTAL_MAX)
    .map((s) => ({
      relayId: s.relayId as string,
      entityId: s.entityId as string,
      kind: s.kind as OilRigKind,
      timerId: s.timerId as number,
      warned: (s.warned as unknown[]).filter((w): w is number => isInt(w, 1, OIL_MINUTES_MAX)).slice(0, OIL_WARN_MAX),
    }));
  const ids = [...scenes, ...rules].map((x) => x.id);
  return {
    nextId: Math.max(isInt(r.nextId, 1, Number.MAX_SAFE_INTEGER) ? r.nextId : 1, ...ids.map((id) => id + 1)),
    scenes,
    rules,
    oilRigs,
    oilRuns,
    options: shapeOptions(r.options, DEFAULT_OPTIONS),
  };
}

/** `Nicht geschaltet: Gerät nicht erreichbar (…).` → `Gerät nicht erreichbar` */
const shortReason = (text: string | undefined): string =>
  (text ?? 'fehlgeschlagen')
    .replace(/^Nicht geschaltet: /, '')
    .replace(/\s*\(.*\)/, '')
    .replace(/\.$/, '');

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
}): Automation {
  const { store, now, log, onChange, link } = opts;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => void setTimeout(r, ms).unref()));
  const data = load(store);
  let stopped = false;
  /** Bis dahin läuft keine Regel; vor `start()` nie */
  let graceUntil = Infinity;
  /** Laufende Szene: höchstens eine zur Zeit */
  let running: { sceneId: number } | undefined;
  let paused: { until: number } | undefined;
  /** Zeitpunkte der letzten Ausführungen von Regeln (globale Bremse) */
  let recent: number[] = [];
  const fired = new Map<number, number>();
  const presence = new Map<number, Presence>();
  const phases = createPhaseWatch();
  let clockChecked: number | undefined;
  let hotkeyRelay: string | undefined;

  const save = () => store.write(STORE_KEY, data);
  const failed = (what: string) => (e: unknown) => log('automation', `${what} fehlgeschlagen: ${String(e)}`);
  const record = (relayId: string, kind: EventKind, text: string, d: Record<string, unknown>) => {
    try {
      opts.record({ relayId, kind, text, data: d });
    } catch (e) {
      failed('Ereignis')(e);
    }
  };
  const notify = (title: string, body: string, silent: boolean) => {
    try {
      opts.notify({ title: printable(title, 120), body: printable(body, 200), silent });
    } catch (e) {
      failed('Benachrichtigung')(e);
    }
  };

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
    hotkeyRelay = relayId;
    const wanted = new Map<string, number>();
    for (const s of data.scenes) if (s.relayId === relayId && s.hotkey) wanted.set(s.hotkey, s.id);
    hotkeys?.sync(wanted);
  }

  const deviceName = (devs: DeviceSummary[], entityId: string) =>
    devs.find((d) => d.entityId === entityId)?.name ?? `Gerät ${entityId}`;

  // --- Szenen ---

  /** Warum die Szene nicht (weiter) laufen kann; `undefined`: alles in Ordnung */
  function blocked(relayId: string, connectionId?: number): string | undefined {
    if (stopped) return 'die App wird beendet';
    if (opts.active()?.relayId !== relayId) return 'der Server ist nicht mehr der aktive';
    if (!link.connected()) return printable(link.text(), 80) || 'keine Verbindung';
    if (connectionId !== undefined && opts.connectionId() !== connectionId) return 'die Verbindung wurde neu aufgebaut';
    return undefined;
  }

  async function run(scene: StoredScene, origin: 'user' | 'hotkey' | 'rule'): Promise<SceneRunResult> {
    const before = blocked(scene.relayId);
    if (before) return { ok: false, text: `Nicht ausgeführt: ${before}.` };
    if (running) return { ok: false, text: 'Nicht ausgeführt: Es läuft bereits eine Szene.' };
    const connectionId = opts.connectionId();
    running = { sceneId: scene.id };
    onChange();
    let switched = 0;
    let skipped = 0;
    let asked = false;
    let aborted: string | undefined;
    const failures: string[] = [];
    try {
      for (const step of scene.steps) {
        aborted = blocked(scene.relayId, connectionId);
        if (aborted) break;
        const dev = opts.devices().find((d) => d.entityId === step.entityId);
        if (!dev || dev.kind !== 'switch') {
          failures.push(`${dev?.name ?? `Gerät ${step.entityId}`}: fehlt`);
          continue;
        }
        if (dev.state === 'ok' && dev.on === step.on) {
          skipped++;
          continue;
        }
        if (asked) {
          await sleep(SCENE_GAP_MS);
          aborted = blocked(scene.relayId, connectionId);
          if (aborted) break;
        }
        asked = true;
        let result: DeviceResult;
        try {
          result = await opts.setSwitch(scene.relayId, step.entityId, step.on);
        } catch (e) {
          failed('Schalten')(e);
          result = { ok: false, text: 'fehlgeschlagen' };
        }
        if (result.ok) switched++;
        else failures.push(`${dev.name}: ${shortReason(result.text)}`);
      }
    } finally {
      running = undefined;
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
        {
          type: 'scene',
          sceneId: scene.id,
          origin,
          ok: result.ok,
        },
      );
    }
    onChange();
    return result;
  }

  /** Hotkey gedrückt: Szene ausführen und, weil das Fenster meist verdeckt ist, das Ergebnis melden */
  function pressed(sceneId: number): void {
    const scene = data.scenes.find((s) => s.id === sceneId);
    if (!scene || stopped) return;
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
        const dev = devs.find((d) => d.entityId === step.entityId);
        const missing = !dev || dev.kind !== 'switch';
        return { ...step, name: missing ? `Gerät ${step.entityId}` : dev.name, missing };
      }),
      hotkey: s.hotkey,
      hotkeyState: s.hotkey && hotkeys ? hotkeys.state(s.hotkey) : 'none',
      last: s.last ?? null,
      running: running?.sceneId === s.id,
    };
  }

  // --- Regeln ---

  /** Kurzform des Auslösers für Ereignisse und Benachrichtigungen */
  function triggerShort(t: RuleTrigger, relayId: string, devs: DeviceSummary[]): string {
    if (t.type === 'alarm') return t.entityId === null ? 'Alarm' : `Alarm „${deviceName(devs, t.entityId)}“`;
    if (t.type === 'day') return 'Tag beginnt';
    if (t.type === 'night') return 'Nacht beginnt';
    if (t.type === 'clock') return `${clockText(t.minute)} Uhr, ${daysText(t.days)}`;
    const marker = opts.markers(relayId)?.find((m) => m.id === t.markerId)?.name ?? 'Marker';
    return t.type === 'away' ? `alle weg von „${marker}“` : `jemand zurück bei „${marker}“`;
  }

  function ruleText(r: StoredRule, devs: DeviceSummary[]): string {
    const t = r.trigger;
    const marker = () => opts.markers(r.relayId)?.find((m) => m.id === (t as { markerId: number }).markerId)?.name;
    const when =
      t.type === 'alarm'
        ? t.entityId === null
          ? 'Wenn irgendein Alarm auslöst'
          : `Wenn der Alarm „${deviceName(devs, t.entityId)}“ auslöst`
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
        : `„${deviceName(devs, a.entityId)}“ ${a.on ? 'einschalten' : 'ausschalten'}`;
    return `${when}, dann ${then}`;
  }

  function ruleProblem(r: StoredRule, devs: DeviceSummary[]): string | null {
    const has = (entityId: string, kind: 'switch' | 'alarm') =>
      devs.some((d) => d.entityId === entityId && d.kind === kind);
    const t = r.trigger;
    if (t.type === 'alarm' && t.entityId !== null && !has(t.entityId, 'alarm')) {
      return 'Den Smart Alarm gibt es in der App nicht mehr.';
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
    if (a.type === 'switch' && !has(a.entityId, 'switch')) return 'Den Schalter gibt es in der App nicht mehr.';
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
    const dev = opts.devices().find((d) => d.entityId === a.entityId);
    if (!dev || dev.kind !== 'switch') return { ok: false, text: 'Den Schalter gibt es in der App nicht mehr.' };
    if (dev.state === 'ok' && dev.on === a.on)
      return { ok: true, text: `${dev.name} war schon ${a.on ? 'an' : 'aus'}` };
    const r = await opts.setSwitch(rule.relayId, a.entityId, a.on);
    return r.ok
      ? { ok: true, text: `${dev.name} ${a.on ? 'eingeschaltet' : 'ausgeschaltet'}` }
      : { ok: false, text: `${dev.name}: ${shortReason(r.text)}` };
  }

  /** Merkt das Ergebnis an der Regel (ohne Ereignis) */
  function remember(id: number, ok: boolean, text: string): void {
    const rule = data.rules.find((r) => r.id === id);
    if (!rule) return;
    rule.last = { at: now(), ok, text };
    save();
    onChange();
  }

  /** Der Auslöser einer Regel ist eingetreten: prüft das Sicherheitsnetz und führt die Aktion aus */
  function fire(rule: StoredRule): void {
    if (stopped || !rule.enabled) return;
    const active = opts.active();
    // nur für den Server, zu dem die Regel gehört, und nur, solange er der aktive ist
    if (!active || active.relayId !== rule.relayId) return;
    const t = now();
    const last = fired.get(rule.id);
    if (last !== undefined && t >= last && t - last < rule.cooldownSec * 1000) return;
    if (!link.connected()) return remember(rule.id, false, 'Nicht ausgeführt: keine Verbindung.');
    if (t < graceUntil) return remember(rule.id, false, 'Nicht ausgeführt: Schonzeit nach dem Start der App.');
    if (paused) return remember(rule.id, false, 'Nicht ausgeführt: Regeln sind pausiert.');
    recent = recent.filter((x) => t >= x && t - x < 60_000);
    if (recent.length >= RULES_PER_MINUTE) {
      paused = { until: t + PAUSE_MS };
      log('automation', 'Regeln pausiert (globale Bremse)');
      const text = `Regeln pausiert: mehr als ${RULES_PER_MINUTE} Ausführungen in einer Minute`;
      record(rule.relayId, 'device', text, { type: 'rules-paused' });
      notify('Regeln pausiert', `${text}. In „Geräte & Kameras“ lassen sie sich fortsetzen.`, opts.silent());
      return remember(rule.id, false, 'Nicht ausgeführt: Regeln sind pausiert.');
    }
    recent.push(t);
    fired.set(rule.id, t);
    const short = triggerShort(rule.trigger, rule.relayId, opts.devices());
    void execute(rule)
      .catch((e: unknown) => {
        failed('Regel')(e);
        return { ok: false, text: 'fehlgeschlagen' };
      })
      .then((r) => {
        if (stopped) return;
        record(rule.relayId, 'device', `Regel (${short}): ${r.text}`, { type: 'rule', ruleId: rule.id, ok: r.ok });
        if (rule.notify) notify(`Regel: ${short}`, `${r.text} · ${active.name}`, opts.silent());
        remember(rule.id, r.ok, r.text);
      });
  }

  const rulesOf = (relayId: string) => data.rules.filter((r) => r.relayId === relayId && r.enabled);

  // --- Oil-Rig-Timer ---

  function oilAlarm(rig: OilRig): void {
    const active = opts.active();
    // Timer gehören zum aktiven Server; ein Push eines anderen Servers startet keinen
    if (!active || active.relayId !== rig.relayId) return;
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
    data.oilRuns.push({ ...rig, timerId: timer.id, warned: [] });
    save();
    onChange();
  }

  function oilTick(t: number): void {
    if (data.oilRuns.length === 0) return;
    const timers = opts.timers();
    let changed = false;
    const keep: OilRun[] = [];
    for (const r of data.oilRuns) {
      const timer = timers.find((x) => x.id === r.timerId);
      // abgelaufen oder vom Nutzer abgebrochen: keine Vorwarnungen mehr
      if (!timer) {
        changed = true;
        continue;
      }
      keep.push(r);
      const left = timer.endsAt - t;
      for (const w of data.options.oilWarn) {
        if (r.warned.includes(w) || left > w * 60_000) continue;
        r.warned.push(w);
        changed = true;
        if (left <= w * 60_000 - WARN_LATE_MS) continue;
        const text = `${OIL_RIG_NAMES[r.kind]}: Kiste in ${w} min offen`;
        record(r.relayId, 'timer', text, { type: 'oilrig', minutes: w });
        notify(text, '', opts.silent());
        if (opts.active()?.relayId === r.relayId) opts.say(text);
      }
    }
    if (!changed) return;
    data.oilRuns = keep;
    save();
    onChange();
  }

  /** Ein Smart Alarm hat ausgelöst: Oil-Rig-Timer und Regeln mit diesem Auslöser */
  function alarm(relayId: string, entityId: string | null): void {
    if (stopped) return;
    const rig =
      entityId === null ? undefined : data.oilRigs.find((o) => o.relayId === relayId && o.entityId === entityId);
    if (rig) oilAlarm(rig);
    for (const rule of rulesOf(relayId)) {
      const t = rule.trigger;
      if (t.type !== 'alarm') continue;
      // ein Oil-Rig-Empfänger ist kein Raid: „irgendein Alarm“ meint ihn nicht
      if (t.entityId === null ? !rig : t.entityId === entityId) fire(rule);
    }
  }

  // --- Aufrufe der Oberfläche ---

  const WRONG_SERVER: ActionResult = { ok: false, text: 'Das geht nur für den aktiven Server.' };
  const owns = (relayId: string) => opts.active()?.relayId === relayId;

  const api: AutomationApi = {
    state() {
      const active = opts.active();
      const connection = { connected: link.connected(), text: link.text() };
      const t = now();
      const base = {
        connection,
        paused: paused && t < paused.until ? { until: paused.until } : null,
        graceUntil: Number.isFinite(graceUntil) && t < graceUntil ? graceUntil : null,
        options: { ...data.options, oilWarn: [...data.options.oilWarn] },
        hotkeys: !!hotkeys,
      };
      if (!active) return { ...base, server: null, relayId: null, scenes: [], rules: [], markers: null, oilRigs: [] };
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
      if (!old && data.scenes.length >= SCENES_TOTAL_MAX) return { ok: false, text: 'Zu viele Szenen.' };
      const others = mine.filter((s) => s.id !== id);
      if (others.some((s) => s.name.toLowerCase() === shaped.name.toLowerCase())) {
        return { ok: false, text: 'Eine Szene mit diesem Namen gibt es schon.' };
      }
      const devs = opts.devices();
      const unknown = shaped.steps.find((s) => !devs.some((d) => d.entityId === s.entityId && d.kind === 'switch'));
      if (unknown) return { ok: false, text: `Gerät ${unknown.entityId} ist kein Smart Switch dieses Servers.` };
      if (shaped.hotkey) {
        if (!hotkeys) return { ok: false, text: 'Hotkeys stehen hier nicht zur Verfügung.' };
        const taken = others.find((s) => s.hotkey === shaped.hotkey);
        if (taken) return { ok: false, text: `Die Tastenkombination gehört schon zur Szene „${taken.name}“.` };
      }
      if (old) Object.assign(old, shaped);
      else data.scenes.push({ ...shaped, id: data.nextId++, relayId });
      save();
      syncHotkeys();
      onChange();
      if (shaped.hotkey && hotkeys?.state(shaped.hotkey) === 'failed') {
        return {
          ok: true,
          text: 'Gespeichert. Die Tastenkombination ließ sich nicht anmelden (von einem anderen Programm belegt?).',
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
      onChange();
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
      if (!old && data.rules.length >= RULES_TOTAL_MAX) return { ok: false, text: 'Zu viele Regeln.' };
      const devs = opts.devices();
      const has = (entityId: string, kind: 'switch' | 'alarm') =>
        devs.some((d) => d.entityId === entityId && d.kind === kind);
      const t = shaped.trigger;
      if (t.type === 'alarm' && t.entityId !== null && !has(t.entityId, 'alarm')) {
        return { ok: false, text: 'Der Auslöser ist kein Smart Alarm dieses Servers.' };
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
      if (a.type === 'switch' && !has(a.entityId, 'switch')) {
        return { ok: false, text: 'Das Ziel ist kein Smart Switch dieses Servers.' };
      }
      if (old) {
        Object.assign(old, shaped);
        // geänderte Regel: Anwesenheit und Abklingzeit beginnen neu
        presence.delete(old.id);
        fired.delete(old.id);
      } else data.rules.push({ ...shaped, id: data.nextId++, relayId, enabled: true });
      save();
      onChange();
      return { ok: true };
    },
    deleteRule(relayId, id) {
      if (!owns(relayId)) return WRONG_SERVER;
      const before = data.rules.length;
      data.rules = data.rules.filter((r) => !(r.id === id && r.relayId === relayId));
      if (data.rules.length === before) return { ok: false, text: 'Die Regel gibt es nicht mehr.' };
      presence.delete(id);
      fired.delete(id);
      save();
      onChange();
      return { ok: true };
    },
    setRuleEnabled(relayId, id, on) {
      if (!owns(relayId)) return WRONG_SERVER;
      const rule = data.rules.find((r) => r.id === id && r.relayId === relayId);
      if (!rule) return { ok: false, text: 'Die Regel gibt es nicht mehr.' };
      rule.enabled = on;
      // wieder eingeschaltet: der nächste Stand wird nur übernommen
      presence.delete(id);
      save();
      onChange();
      return { ok: true };
    },
    setOilRig(relayId, entityId, kind) {
      if (!owns(relayId)) return WRONG_SERVER;
      if (kind !== null && kind !== 'large' && kind !== 'small') return { ok: false, text: 'Ungültige Eingabe.' };
      if (kind !== null && !opts.devices().some((d) => d.entityId === entityId && d.kind === 'alarm')) {
        return { ok: false, text: 'Das Gerät ist kein Smart Alarm dieses Servers.' };
      }
      const rest = data.oilRigs.filter((o) => !(o.relayId === relayId && o.entityId === entityId));
      if (kind !== null && rest.length >= OIL_RIGS_TOTAL_MAX) return { ok: false, text: 'Zu viele Einträge.' };
      data.oilRigs = kind === null ? rest : [...rest, { relayId, entityId, kind }];
      save();
      onChange();
      return { ok: true };
    },
    setOptions(patch) {
      data.options = shapeOptions(patch, data.options);
      save();
      onChange();
      return { ...data.options, oilWarn: [...data.options.oilWarn] };
    },
    resumeRules() {
      if (!paused) return { ok: true };
      paused = undefined;
      recent = [];
      const active = opts.active();
      if (active) record(active.relayId, 'device', 'Regeln laufen wieder', { type: 'rules-resumed' });
      onChange();
      return { ok: true };
    },
  };

  return {
    api,
    start() {
      graceUntil = now() + GRACE_MS;
      clockChecked = now();
      syncHotkeys();
    },
    stop() {
      stopped = true;
      hotkeys?.stop();
    },
    tick() {
      if (stopped) return;
      const t = now();
      const active = opts.active();
      if (active?.relayId !== hotkeyRelay) syncHotkeys();
      if (paused && t >= paused.until) {
        paused = undefined;
        recent = [];
        if (active) record(active.relayId, 'device', 'Regeln laufen wieder', { type: 'rules-resumed' });
        onChange();
      }
      const since = clockChecked;
      clockChecked = t;
      // ohne vorige Prüfung oder nach einem Sprung der Uhr zurück: nichts nachholen
      if (active && since !== undefined && t > since) {
        for (const rule of rulesOf(active.relayId)) {
          if (rule.trigger.type === 'clock' && clockDue(since, t, rule.trigger.minute, rule.trigger.days)) fire(rule);
        }
      }
      oilTick(t);
    },
    alarm,
    isOilRig: (relayId, entityId) => data.oilRigs.some((o) => o.relayId === relayId && o.entityId === entityId),
    pushAlarm(relayId, rawTitle) {
      // Pushes anderer Server lösen nichts aus: Regeln und Oil-Rig-Timer gehören zum aktiven Server
      if (stopped || opts.active()?.relayId !== relayId) return;
      const title = printable(rawTitle, 60);
      const hits = opts.devices().filter((d) => d.kind === 'alarm' && (d.pairedName === title || d.name === title));
      if (hits.length === 0) return alarm(relayId, null);
      for (const d of hits) alarm(relayId, d.entityId);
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
        if (distance === undefined) {
          if (!marker) presence.delete(rule.id);
          continue;
        }
        const step = presenceStep(presence.get(rule.id), t, distance, trigger.radius);
        presence.set(rule.id, step.state);
        if (step.event === trigger.type) fire(rule);
      }
    },
    gameTime(s) {
      if (stopped) return;
      const phase = phases.feed(s);
      if (!phase || opts.active()?.relayId !== s.relayId) return;
      for (const rule of rulesOf(s.relayId)) if (rule.trigger.type === phase) fire(rule);
    },
  };
}
