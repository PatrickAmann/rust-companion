// Szenen, Regeln & Zeitpläne, Hotkeys und Oil-Rig-Timer in „Geräte & Kameras“ (RCP-0042).
import { IconKeyboard, IconPencil, IconPlus, IconTrash } from '@tabler/icons-react';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { DeviceSummary } from '../../shared/api.js';
import {
  clockText,
  COOLDOWN_DEFAULT,
  COOLDOWN_MAX,
  COOLDOWN_MIN,
  hotkeyFromEvent,
  hotkeyLabel,
  NEAR_DEFAULT,
  NEAR_MAX,
  NEAR_MIN,
  OIL_MINUTES_MAX,
  OIL_MINUTES_MIN,
  OIL_RIG_FREQUENCY,
  OIL_RIG_NAMES,
  parseHotkey,
  RULES_MAX,
  SCENE_NAME_MAX,
  SCENE_STEPS_MAX,
  SCENES_MAX,
  WEEKDAY_ORDER,
  WEEKDAYS,
  type AutomationState,
  type OilRigKind,
  type RuleInput,
  type RuleSummary,
  type RuleTrigger,
  type RunNote,
  type SceneInput,
  type SceneSummary,
} from '../../shared/automation.js';
import { SceneButton, stepsText, type AutomationHandle } from '../automation.js';
import { CLOCK, Skel, STAMP } from '../ui.js';

function Last(props: { last: RunNote | null; never: string }) {
  const { last } = props;
  if (!last) return <span>{props.never}</span>;
  return (
    <span data-testid="last-run">
      Zuletzt {STAMP.format(last.at)}: <span className={last.ok ? 'ok' : 'warn'}>{last.text}</span>
    </span>
  );
}

/** Nimmt eine Tastenkombination auf: Feld anklicken, Kombination drücken. Geprüft wird wie im Hauptprozess. */
function HotkeyField(props: { value: string | null; onChange: (hotkey: string | null) => void }) {
  const [capturing, setCapturing] = useState(false);
  const [hint, setHint] = useState<string>();
  const ref = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (capturing) ref.current?.focus();
  }, [capturing]);
  return (
    <div className="hkfield">
      {capturing ? (
        <button
          type="button"
          ref={ref}
          className="btn sm hkwait"
          data-testid="hotkey-capture"
          onBlur={() => setCapturing(false)}
          onKeyDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (e.key === 'Escape') return setCapturing(false);
            const combo = hotkeyFromEvent(e);
            if (combo === null) return;
            const parsed = parseHotkey(combo);
            if (!parsed.ok) return setHint(parsed.text);
            setHint(undefined);
            setCapturing(false);
            props.onChange(parsed.hotkey);
          }}
        >
          Kombination drücken … (Esc bricht ab)
        </button>
      ) : (
        <>
          {props.value ? (
            <kbd className="hk" data-testid="hotkey-value">
              {hotkeyLabel(props.value)}
            </kbd>
          ) : (
            <span className="k">kein Hotkey</span>
          )}
          <button
            type="button"
            className="btn sm"
            data-testid="hotkey-record"
            onClick={() => {
              setHint(undefined);
              setCapturing(true);
            }}
          >
            <IconKeyboard size={14} stroke={1.75} aria-hidden="true" />
            {props.value ? 'Ändern' : 'Aufnehmen'}
          </button>
          {props.value ? (
            <button type="button" className="link" data-testid="hotkey-clear" onClick={() => props.onChange(null)}>
              Entfernen
            </button>
          ) : null}
        </>
      )}
      {hint ? (
        <div className="m warn" role="status" data-testid="hotkey-hint">
          {hint}
        </div>
      ) : null}
    </div>
  );
}

function SceneForm(props: {
  scene: SceneSummary | null;
  switches: DeviceSummary[];
  hotkeys: boolean;
  onSave: (input: SceneInput) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { scene, switches } = props;
  const [name, setName] = useState(scene?.name ?? '');
  /** Sollzustand je Schalter; fehlt der Eintrag, gehört der Schalter nicht zur Szene */
  const [steps, setSteps] = useState<Map<string, boolean>>(
    () => new Map(scene?.steps.filter((s) => !s.missing).map((s) => [s.entityId, s.on])),
  );
  const [hotkey, setHotkey] = useState(scene?.hotkey ?? null);
  const [busy, setBusy] = useState(false);
  const set = (entityId: string, on: boolean | null) =>
    setSteps((old) => {
      const next = new Map(old);
      if (on === null) next.delete(entityId);
      else next.set(entityId, on);
      return next;
    });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    // Reihenfolge wie in der Geräteliste
    const list = switches
      .filter((d) => steps.has(d.entityId))
      .map((d) => ({ entityId: d.entityId, on: steps.get(d.entityId)! }));
    void props.onSave({ name, steps: list, hotkey }).finally(() => setBusy(false));
  };
  const missing = scene?.steps.filter((s) => s.missing).length ?? 0;
  return (
    <form className="panel sceneform" onSubmit={submit} data-testid="scene-form">
      <div className="ttl">{scene ? 'Szene bearbeiten' : 'Neue Szene'}</div>
      <input
        className="input"
        value={name}
        maxLength={SCENE_NAME_MAX}
        placeholder="Name, z. B. Abend"
        aria-label="Name der Szene"
        data-testid="scene-name"
        autoFocus
        onChange={(e) => setName(e.target.value)}
      />
      <div className="k">Welche Schalter soll die Szene setzen?</div>
      <div className="steplist">
        {switches.map((d) => {
          const value = steps.get(d.entityId);
          return (
            <div className="steprow" key={d.entityId} data-testid="scene-step" data-entity={d.entityId}>
              <span className="grow sel">{d.name}</span>
              <div className="chips" role="group" aria-label={d.name}>
                {(
                  [
                    ['none', 'nicht dabei', null],
                    ['on', 'an', true],
                    ['off', 'aus', false],
                  ] as const
                ).map(([id, label, v]) => (
                  <button
                    type="button"
                    key={id}
                    className={`chip${(value ?? null) === v ? ' on' : ''}`}
                    aria-pressed={(value ?? null) === v}
                    data-testid={`scene-step-${id}`}
                    onClick={() => set(d.entityId, v)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          );
        })}
      </div>
      {missing > 0 ? (
        <div className="m warn">
          {missing === 1 ? 'Ein Schalter' : `${missing} Schalter`} dieser Szene gibt es nicht mehr; beim Speichern
          {missing === 1 ? ' fällt er' : ' fallen sie'} weg.
        </div>
      ) : null}
      {props.hotkeys ? (
        <>
          <div className="k">Globaler Hotkey (optional)</div>
          <HotkeyField value={hotkey} onChange={setHotkey} />
          <div className="m">
            Erlaubt sind Strg + Alt + Umschalt + Buchstabe oder Ziffer, Strg + F1 bis F12 und F13 bis F24. Wirkt auch,
            wenn Rust im Vordergrund ist: Die App erhält nur den Tastendruck, ins Spiel geht nichts. Die Kombination
            steht dann keinem anderen Programm mehr zur Verfügung, auch dem Spiel nicht.
          </div>
        </>
      ) : null}
      <div className="devform">
        <button
          type="submit"
          className="btn sm pri"
          disabled={busy || !name.trim() || steps.size === 0 || steps.size > SCENE_STEPS_MAX}
          data-testid="scene-save"
        >
          Speichern
        </button>
        <button type="button" className="btn sm" onClick={props.onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

function SceneCard(props: { scene: SceneSummary; handle: AutomationHandle; onEdit: () => void }) {
  const { scene, handle } = props;
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="panel dev" data-testid="scene-card" data-scene={scene.name}>
      <div className="top">
        <div className="grow">
          <div className="sel devname">{scene.name}</div>
          <div className="m sel" data-testid="scene-steps">
            {stepsText(scene)}
          </div>
        </div>
        <SceneButton scene={scene} handle={handle} />
      </div>
      {scene.steps.some((s) => s.missing) ? (
        <div className="m warn">Mindestens einen Schalter dieser Szene gibt es nicht mehr.</div>
      ) : null}
      <div className="k">
        <Last last={scene.last} never="Noch nie ausgeführt" />
      </div>
      {scene.hotkey ? (
        <div className="k" data-testid="scene-hotkey">
          <kbd className="hk">{hotkeyLabel(scene.hotkey)}</kbd>{' '}
          {scene.hotkeyState === 'failed' ? (
            <span className="warn">nicht angemeldet: von einem anderen Programm belegt (neuer Versuch alle 5 min)</span>
          ) : null}
        </div>
      ) : null}
      {scene.hotkeyLost ? (
        <div className="m warn" data-testid="scene-hotkey-lost">
          Der frühere Hotkey dieser Szene ist nicht mehr erlaubt und wurde entfernt. Unter „Bearbeiten“ lässt sich ein
          neuer aufnehmen.
        </div>
      ) : null}
      {confirm ? (
        <div className="devform">
          <span className="k grow">Szene löschen? Regeln, die sie ausführen, tun dann nichts mehr.</span>
          <button
            type="button"
            className="btn sm danger"
            data-testid="scene-delete-confirm"
            onClick={() => void handle.act((relayId) => window.rc.deleteScene(relayId, scene.id))}
          >
            Löschen
          </button>
          <button type="button" className="btn sm" onClick={() => setConfirm(false)}>
            Abbrechen
          </button>
        </div>
      ) : (
        <div className="devacts">
          <button type="button" className="link" data-testid="scene-edit" onClick={props.onEdit}>
            <IconPencil size={14} stroke={1.75} aria-hidden="true" />
            Bearbeiten
          </button>
          <button type="button" className="link" data-testid="scene-delete" onClick={() => setConfirm(true)}>
            <IconTrash size={14} stroke={1.75} aria-hidden="true" />
            Löschen
          </button>
        </div>
      )}
    </div>
  );
}

/** Abschnitt „Szenen“ oben in „Geräte & Kameras“ */
export function ScenesSection(props: { handle: AutomationHandle; devices: DeviceSummary[] | undefined }) {
  const { handle } = props;
  const data = handle.data;
  /** `null`: neue Szene; Zahl: diese Szene wird bearbeitet */
  const [editing, setEditing] = useState<number | null>();
  const switches = props.devices?.filter((d) => d.kind === 'switch') ?? [];
  if (data && props.devices && switches.length === 0 && data.scenes.length === 0) return null;
  const edited = typeof editing === 'number' ? data?.scenes.find((s) => s.id === editing) : undefined;
  const anyHotkey = data?.scenes.some((s) => s.hotkey) ?? false;
  return (
    <div className="devgroup" data-testid="scenes">
      <div className="ttl">
        Szenen <span>{data ? data.scenes.length : ''}</span>
        {data && editing === undefined && data.scenes.length < SCENES_MAX ? (
          <button type="button" className="link" data-testid="scene-new" onClick={() => setEditing(null)}>
            <IconPlus size={14} stroke={1.75} aria-hidden="true" />
            Neue Szene
          </button>
        ) : null}
      </div>
      {!data || !props.devices ? (
        <div className="devgrid" aria-busy="true">
          <div className="panel dev" data-testid="skeleton">
            <Skel w="lg" tall />
            <Skel w="md" />
          </div>
        </div>
      ) : (
        <>
          {editing !== undefined && (editing === null || edited) ? (
            <SceneForm
              key={editing ?? 'new'}
              scene={edited ?? null}
              switches={switches}
              hotkeys={data.hotkeys}
              onCancel={() => setEditing(undefined)}
              onSave={async (input) => {
                const ok = await handle.act((relayId) => window.rc.saveScene(relayId, editing, input));
                if (ok) setEditing(undefined);
                return ok;
              }}
            />
          ) : null}
          {data.scenes.length === 0 && editing === undefined ? (
            <div className="k" data-testid="scenes-empty">
              Eine Szene setzt mehrere Schalter auf einmal, z. B. „Abend“: Licht an, Tor zu.
            </div>
          ) : (
            <div className="devgrid">
              {data.scenes
                .filter((s) => s.id !== editing)
                .map((s) => (
                  <SceneCard key={s.id} scene={s} handle={handle} onEdit={() => setEditing(s.id)} />
                ))}
            </div>
          )}
          {anyHotkey ? (
            <div className="hkopts" data-testid="hotkey-options">
              <span className="k">Nach einem Hotkey:</span>
              {(
                [
                  ['hotkeyNotify', 'Benachrichtigung'],
                  ['hotkeySound', 'mit Ton'],
                ] as const
              ).map(([key, label]) => (
                <label className="layer" key={key}>
                  <input
                    type="checkbox"
                    checked={data.options[key]}
                    disabled={key === 'hotkeySound' && !data.options.hotkeyNotify}
                    data-testid={`option-${key}`}
                    onChange={(e) =>
                      void window.rc.setAutomationOptions({ [key]: e.target.checked }).then(() => handle.reload())
                    }
                  />
                  {label}
                </label>
              ))}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

// --- Regeln & Zeitpläne ---

type TriggerType = RuleTrigger['type'];
const TRIGGERS: { id: TriggerType; label: string }[] = [
  { id: 'alarm', label: 'ein Smart Alarm auslöst' },
  { id: 'night', label: 'im Spiel die Nacht beginnt' },
  { id: 'day', label: 'im Spiel der Tag beginnt' },
  { id: 'clock', label: 'es eine bestimmte Uhrzeit ist (Zeitplan)' },
  { id: 'away', label: 'niemand vom Team mehr in der Nähe ist' },
  { id: 'back', label: 'wieder jemand vom Team in der Nähe ist' },
];

interface Draft {
  trigger: TriggerType;
  /** Leer: irgendein Alarm */
  alarmId: string;
  time: string;
  days: number[];
  markerId: string;
  radius: string;
  action: 'scene' | 'switch';
  sceneId: string;
  switchId: string;
  on: boolean;
  cooldown: string;
  notify: boolean;
}

function draftOf(rule: RuleSummary | null, data: AutomationState, switches: DeviceSummary[]): Draft {
  const t = rule?.trigger;
  const a = rule?.action;
  return {
    trigger: t?.type ?? 'alarm',
    alarmId: t?.type === 'alarm' ? (t.entityId ?? '') : '',
    time: t?.type === 'clock' ? clockText(t.minute) : '18:00',
    days: t?.type === 'clock' ? t.days : [0, 1, 2, 3, 4, 5, 6],
    markerId: String(t?.type === 'away' || t?.type === 'back' ? t.markerId : (data.markers?.[0]?.id ?? '')),
    radius: String(t?.type === 'away' || t?.type === 'back' ? t.radius : NEAR_DEFAULT),
    action: a?.type ?? (data.scenes.length > 0 ? 'scene' : 'switch'),
    sceneId: String(a?.type === 'scene' ? a.sceneId : (data.scenes[0]?.id ?? '')),
    switchId: a?.type === 'switch' ? a.entityId : (switches[0]?.entityId ?? ''),
    on: a?.type === 'switch' ? a.on : true,
    cooldown: String(rule?.cooldownSec ?? COOLDOWN_DEFAULT),
    notify: rule?.notify ?? false,
  };
}

/** Die Eingabe für den Hauptprozess oder, was noch fehlt */
function inputOf(d: Draft): RuleInput | string {
  let trigger: RuleTrigger;
  if (d.trigger === 'alarm') trigger = { type: 'alarm', entityId: d.alarmId || null };
  else if (d.trigger === 'day' || d.trigger === 'night') trigger = { type: d.trigger };
  else if (d.trigger === 'clock') {
    const m = /^(\d{2}):(\d{2})$/.exec(d.time);
    if (!m) return 'Bitte eine Uhrzeit angeben.';
    if (d.days.length === 0) return 'Bitte mindestens einen Wochentag wählen.';
    trigger = { type: 'clock', minute: Number(m[1]) * 60 + Number(m[2]), days: d.days };
  } else {
    if (!d.markerId) return 'Bitte zuerst auf der Karte einen eigenen Marker setzen.';
    const radius = Number(d.radius);
    if (!Number.isInteger(radius) || radius < NEAR_MIN || radius > NEAR_MAX) {
      return `Umkreis: ${NEAR_MIN} bis ${NEAR_MAX} m.`;
    }
    trigger = { type: d.trigger, markerId: Number(d.markerId), radius };
  }
  if (d.action === 'scene' && !d.sceneId) return 'Bitte eine Szene wählen.';
  if (d.action === 'switch' && !d.switchId) return 'Bitte einen Schalter wählen.';
  const cooldownSec = Number(d.cooldown);
  if (!Number.isInteger(cooldownSec) || cooldownSec < COOLDOWN_MIN || cooldownSec > COOLDOWN_MAX) {
    return `Abklingzeit: ${COOLDOWN_MIN} bis ${COOLDOWN_MAX} Sekunden.`;
  }
  return {
    trigger,
    action:
      d.action === 'scene'
        ? { type: 'scene', sceneId: Number(d.sceneId) }
        : { type: 'switch', entityId: d.switchId, on: d.on },
    notify: d.notify,
    cooldownSec,
  };
}

function RuleForm(props: {
  rule: RuleSummary | null;
  data: AutomationState;
  devices: DeviceSummary[];
  onSave: (input: RuleInput) => Promise<boolean>;
  onCancel: () => void;
}) {
  const { data } = props;
  const switches = props.devices.filter((d) => d.kind === 'switch');
  const alarms = props.devices.filter((d) => d.kind === 'alarm');
  const [d, setD] = useState<Draft>(() => draftOf(props.rule, data, switches));
  const [busy, setBusy] = useState(false);
  const put = (patch: Partial<Draft>) => setD((old) => ({ ...old, ...patch }));
  const input = inputOf(d);
  const near = d.trigger === 'away' || d.trigger === 'back';
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (typeof input === 'string') return;
    setBusy(true);
    void props.onSave(input).finally(() => setBusy(false));
  };
  return (
    <form className="panel ruleform" onSubmit={submit} data-testid="rule-form">
      <div className="ttl">{props.rule ? 'Regel bearbeiten' : 'Neue Regel'}</div>
      <div className="sentence">
        <b>Wenn</b>
        <select
          className="input"
          value={d.trigger}
          aria-label="Auslöser"
          data-testid="rule-trigger"
          onChange={(e) => put({ trigger: e.target.value as TriggerType })}
        >
          {TRIGGERS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      {d.trigger === 'alarm' ? (
        <div className="sentence sub">
          <span className="k">und zwar</span>
          <select
            className="input"
            value={d.alarmId}
            aria-label="Smart Alarm"
            data-testid="rule-alarm"
            onChange={(e) => put({ alarmId: e.target.value })}
          >
            <option value="">irgendeiner</option>
            {alarms.map((a) => (
              <option key={a.entityId} value={a.entityId}>
                {a.name}
              </option>
            ))}
          </select>
        </div>
      ) : d.trigger === 'clock' ? (
        <div className="sentence sub">
          <span className="k">um</span>
          <input
            className="input"
            type="time"
            value={d.time}
            aria-label="Uhrzeit"
            data-testid="rule-time"
            onChange={(e) => put({ time: e.target.value })}
          />
          <span className="k">Uhr (Zeit dieses PCs) am</span>
          <div className="chips" role="group" aria-label="Wochentage">
            {WEEKDAY_ORDER.map((day) => (
              <button
                type="button"
                key={day}
                className={`chip${d.days.includes(day) ? ' on' : ''}`}
                aria-pressed={d.days.includes(day)}
                data-testid="rule-day"
                onClick={() => put({ days: d.days.includes(day) ? d.days.filter((x) => x !== day) : [...d.days, day] })}
              >
                {WEEKDAYS[day]}
              </button>
            ))}
          </div>
        </div>
      ) : near ? (
        <>
          <div className="sentence sub">
            <span className="k">näher als</span>
            <input
              className="input num"
              type="number"
              min={NEAR_MIN}
              max={NEAR_MAX}
              value={d.radius}
              aria-label="Umkreis in Metern"
              data-testid="rule-radius"
              onChange={(e) => put({ radius: e.target.value })}
            />
            <span className="k">m am Marker</span>
            <select
              className="input"
              value={d.markerId}
              aria-label="Marker"
              data-testid="rule-marker"
              onChange={(e) => put({ markerId: e.target.value })}
            >
              {(data.markers ?? []).length === 0 ? <option value="">kein eigener Marker</option> : null}
              {(data.markers ?? []).map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                  {m.grid ? ` (${m.grid})` : ''}
                </option>
              ))}
            </select>
          </div>
          <div className="m">
            Rust+ kennt die Lage der Geräte nicht: Bezugspunkt ist ein eigener Marker der Karte (z. B. deine Basis). Es
            zählt, wer online und am Leben ist. „Niemand mehr da“ gilt erst nach einer Minute, mit etwas Abstand zum
            Rand; ohne frische Team-Daten passiert nichts.
          </div>
        </>
      ) : (
        <div className="m">
          {d.trigger === 'night' ? 'Sonnenuntergang' : 'Sonnenaufgang'} laut Server. Nur der Wechsel selbst löst aus;
          startet die App mittendrin, wird nichts nachgeholt.
        </div>
      )}
      <div className="sentence">
        <b>dann</b>
        <select
          className="input"
          value={d.action}
          aria-label="Aktion"
          data-testid="rule-action"
          onChange={(e) => put({ action: e.target.value as Draft['action'] })}
        >
          <option value="scene">die Szene ausführen</option>
          <option value="switch">den Schalter setzen</option>
        </select>
        {d.action === 'scene' ? (
          <select
            className="input"
            value={d.sceneId}
            aria-label="Szene"
            data-testid="rule-scene"
            onChange={(e) => put({ sceneId: e.target.value })}
          >
            {data.scenes.length === 0 ? <option value="">noch keine Szene</option> : null}
            {data.scenes.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        ) : (
          <>
            <select
              className="input"
              value={d.switchId}
              aria-label="Schalter"
              data-testid="rule-switch"
              onChange={(e) => put({ switchId: e.target.value })}
            >
              {switches.length === 0 ? <option value="">kein Schalter</option> : null}
              {switches.map((s) => (
                <option key={s.entityId} value={s.entityId}>
                  {s.name}
                </option>
              ))}
            </select>
            <select
              className="input"
              value={d.on ? 'on' : 'off'}
              aria-label="Zustand"
              data-testid="rule-on"
              onChange={(e) => put({ on: e.target.value === 'on' })}
            >
              <option value="on">an</option>
              <option value="off">aus</option>
            </select>
          </>
        )}
      </div>
      <div className="sentence sub">
        {d.trigger === 'clock' ? null : (
          <>
            <span className="k">Frühestens wieder nach</span>
            <input
              className="input num"
              type="number"
              min={COOLDOWN_MIN}
              max={COOLDOWN_MAX}
              value={d.cooldown}
              aria-label="Abklingzeit in Sekunden"
              data-testid="rule-cooldown"
              onChange={(e) => put({ cooldown: e.target.value })}
            />
            <span className="k">Sekunden</span>
          </>
        )}
        <label className="layer">
          <input
            type="checkbox"
            checked={d.notify}
            data-testid="rule-notify"
            onChange={(e) => put({ notify: e.target.checked })}
          />
          zusätzlich benachrichtigen
        </label>
      </div>
      {typeof input === 'string' ? (
        <div className="m warn" data-testid="rule-missing">
          {input}
        </div>
      ) : null}
      <div className="devform">
        <button
          type="submit"
          className="btn sm pri"
          disabled={busy || typeof input === 'string'}
          data-testid="rule-save"
        >
          Speichern
        </button>
        <button type="button" className="btn sm" onClick={props.onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

function RuleRow(props: { rule: RuleSummary; handle: AutomationHandle; onEdit: () => void }) {
  const { rule, handle } = props;
  const [confirm, setConfirm] = useState(false);
  return (
    <div className="line rulerow" data-testid="rule" data-enabled={rule.enabled}>
      <button
        type="button"
        role="switch"
        className={`toggle${rule.enabled ? ' on' : ''}`}
        aria-checked={rule.enabled}
        aria-label={`Regel ${rule.enabled ? 'ausschalten' : 'einschalten'}`}
        data-testid="rule-toggle"
        onClick={() => void handle.act((relayId) => window.rc.setRuleEnabled(relayId, rule.id, !rule.enabled))}
      />
      <div className="grow">
        <div className={`sel${rule.enabled ? '' : ' k'}`} data-testid="rule-text">
          {rule.text}
        </div>
        <div className="m sel">
          {rule.problem ? (
            <span className="warn" data-testid="rule-problem">
              {rule.problem}
            </span>
          ) : (
            <Last last={rule.last} never="Noch nie ausgelöst" />
          )}
          {rule.trigger.type === 'clock' ? '' : ` · Abklingzeit ${rule.cooldownSec} s`}
          {rule.notify ? ' · mit Benachrichtigung' : ''}
        </div>
        {confirm ? (
          <div className="devform">
            <span className="k grow">Regel löschen?</span>
            <button
              type="button"
              className="btn sm danger"
              data-testid="rule-delete-confirm"
              onClick={() => void handle.act((relayId) => window.rc.deleteRule(relayId, rule.id))}
            >
              Löschen
            </button>
            <button type="button" className="btn sm" onClick={() => setConfirm(false)}>
              Abbrechen
            </button>
          </div>
        ) : null}
      </div>
      {confirm ? null : (
        <div className="devacts">
          <button
            type="button"
            className="link"
            aria-label="Regel bearbeiten"
            data-testid="rule-edit"
            onClick={props.onEdit}
          >
            <IconPencil size={14} stroke={1.75} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="link"
            aria-label="Regel löschen"
            data-testid="rule-delete"
            onClick={() => setConfirm(true)}
          >
            <IconTrash size={14} stroke={1.75} aria-hidden="true" />
          </button>
        </div>
      )}
    </div>
  );
}

function OilRigPanel(props: { data: AutomationState; alarms: DeviceSummary[]; handle: AutomationHandle }) {
  const { data, handle } = props;
  const [minutes, setMinutes] = useState(String(data.options.oilMinutes));
  const [warn, setWarn] = useState(data.options.oilWarn.join(', '));
  const parsedWarn = warn
    .split(/[,;\s]+/)
    .filter(Boolean)
    .map(Number);
  const valid =
    Number.isInteger(Number(minutes)) &&
    Number(minutes) >= OIL_MINUTES_MIN &&
    Number(minutes) <= OIL_MINUTES_MAX &&
    parsedWarn.every((w) => Number.isInteger(w) && w >= 1 && w < Number(minutes));
  const changed = minutes !== String(data.options.oilMinutes) || warn !== data.options.oilWarn.join(', ');
  return (
    <div className="panel" data-testid="oilrig">
      <div className="ttl">Oil-Rig-Timer</div>
      <div className="k">
        Ein RF-Empfänger im Spiel, an einen Smart Alarm angeschlossen, meldet den Start der gesperrten Kiste. Markiere
        den Smart Alarm hier: Löst er aus, startet die App den Countdown bis zum Öffnen der Kiste und warnt vorher.
      </div>
      {props.alarms.length === 0 ? (
        <div className="k empty">Noch kein Smart Alarm gekoppelt.</div>
      ) : (
        props.alarms.map((a) => (
          <div className="line" key={a.entityId} data-testid="oilrig-alarm">
            <div className="grow sel">{a.name}</div>
            <select
              className="input"
              value={data.oilRigs.find((o) => o.entityId === a.entityId)?.kind ?? ''}
              aria-label={`Oil Rig für ${a.name}`}
              data-testid="oilrig-kind"
              onChange={(e) =>
                void handle.act((relayId) =>
                  window.rc.setOilRig(relayId, a.entityId, (e.target.value || null) as OilRigKind | null),
                )
              }
            >
              <option value="">kein Oil-Rig-Empfänger</option>
              <option value="large">{OIL_RIG_NAMES.large}</option>
              <option value="small">{OIL_RIG_NAMES.small}</option>
            </select>
          </div>
        ))
      )}
      <form
        className="oilform"
        onSubmit={(e) => {
          e.preventDefault();
          void window.rc.setAutomationOptions({ oilMinutes: Number(minutes), oilWarn: parsedWarn }).then((o) => {
            setMinutes(String(o.oilMinutes));
            setWarn(o.oilWarn.join(', '));
            return handle.reload();
          });
        }}
      >
        <div className="sentence">
          <span className="k">Kiste öffnet nach</span>
          <input
            className="input num"
            type="number"
            min={OIL_MINUTES_MIN}
            max={OIL_MINUTES_MAX}
            value={minutes}
            aria-label="Dauer der gesperrten Kiste in Minuten"
            data-testid="oilrig-minutes"
            onChange={(e) => setMinutes(e.target.value)}
          />
          <span className="k">min</span>
        </div>
        <div className="sentence">
          <span className="k">Vorwarnung bei</span>
          <input
            className="input num"
            value={warn}
            maxLength={20}
            aria-label="Vorwarnungen in Minuten vor dem Öffnen"
            data-testid="oilrig-warn"
            onChange={(e) => setWarn(e.target.value)}
          />
          <span className="k">min Rest</span>
          <button type="submit" className="btn sm" disabled={!changed || !valid} data-testid="oilrig-save">
            Übernehmen
          </button>
        </div>
      </form>
      <div className="m">
        Laut Plan senden die Oil Rigs auf den Frequenzen {OIL_RIG_FREQUENCY.large} (groß) und {OIL_RIG_FREQUENCY.small}{' '}
        (klein) und die Kiste bleibt 15 Minuten gesperrt; bitte beides im Spiel prüfen. Die App zählt nur ab der eigenen
        Auslösung, sie kennt weder Kiste noch Position. Ansage im Teamchat nur mit der Einstellung „Teamchat“.
      </div>
    </div>
  );
}

/** Unteransicht „Regeln & Zeitpläne“ in „Geräte & Kameras“ */
export function RulesSection(props: { handle: AutomationHandle; devices: DeviceSummary[] | undefined }) {
  const { handle } = props;
  const data = handle.data;
  const [editing, setEditing] = useState<number | null>();
  if (!data || !props.devices) {
    return (
      <div className="cols2" aria-busy="true" data-testid="rules">
        {[0, 1].map((i) => (
          <div className="panel skelcol" key={i} data-testid="skeleton">
            <Skel w="lg" tall />
            <Skel w="md" />
            <Skel w="lg" />
          </div>
        ))}
      </div>
    );
  }
  const edited = typeof editing === 'number' ? data.rules.find((r) => r.id === editing) : undefined;
  const save = async (input: RuleInput) => {
    const ok = await handle.act((relayId) => window.rc.saveRule(relayId, editing ?? null, input));
    if (ok) setEditing(undefined);
    return ok;
  };
  return (
    <div data-testid="rules">
      {data.paused ? (
        <div className="alertbar" role="alert" data-testid="rules-paused">
          <span>
            Regeln sind bis {CLOCK.format(data.paused.until)} pausiert: zu viele Ausführungen in einer Minute. Prüfe die
            Regeln, bevor du fortsetzt.
          </span>
          <button
            type="button"
            className="btn sm"
            data-testid="rules-resume"
            onClick={() => void handle.act(() => window.rc.resumeRules())}
          >
            Fortsetzen
          </button>
        </div>
      ) : null}
      <div className="cols2">
        <div className="stack wide">
          <div className="panel" data-testid="rule-list">
            <div className="ttl left">
              Regeln &amp; Zeitpläne <span>{data.rules.length}</span>
              {editing === undefined && data.rules.length < RULES_MAX ? (
                <button type="button" className="link" data-testid="rule-new" onClick={() => setEditing(null)}>
                  <IconPlus size={14} stroke={1.75} aria-hidden="true" />
                  Neue Regel
                </button>
              ) : null}
            </div>
            <div className="k">
              Regeln schalten ausschließlich Smart Switches über Rust+. Sie laufen nur, solange diese App läuft und mit
              dem Server verbunden ist: Ist der PC aus, passiert nichts.
              {data.graceUntil ? ' Nach dem Start der App warten sie 30 Sekunden.' : ''}
            </div>
            {data.rules.length === 0 ? (
              <div className="k empty" data-testid="rules-empty">
                Noch keine Regel. Beispiel: „Wenn der Alarm auslöst, dann Szene Abwehr ausführen“.
              </div>
            ) : (
              <div className="rulelist">
                {data.rules.map((r) => (
                  <RuleRow key={r.id} rule={r} handle={handle} onEdit={() => setEditing(r.id)} />
                ))}
              </div>
            )}
          </div>
          {editing !== undefined && (editing === null || edited) ? (
            <RuleForm
              key={editing ?? 'new'}
              rule={edited ?? null}
              data={data}
              devices={props.devices}
              onSave={save}
              onCancel={() => setEditing(undefined)}
            />
          ) : null}
        </div>
        <OilRigPanel data={data} alarms={props.devices.filter((d) => d.kind === 'alarm')} handle={handle} />
      </div>
    </div>
  );
}
