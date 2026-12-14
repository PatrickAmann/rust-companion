// Ansicht „Basen“ (RCP-0043): Notizen und Türcodes je Basis, je Server und Wipe.
// Türcodes sind Geheimnisse: Der Stand der Ansicht trägt nur ihre Bezeichnungen. Ein Wert kommt erst auf Klick
// („Anzeigen“) für genau einen Code in die Oberfläche und verschwindet nach `REVEAL_MS`, beim Verlassen der
// Ansicht, beim Verstecken des Fensters und bei jedem Wechsel von Basis, Server oder Wipe. Kopiert wird im
// Hauptprozess; der kopierte Wert kommt nicht hierher.
// RCP-0055: Basen und Codes sind privat oder geteilt (Companion-Server). Geteilte Codes fragt die Ansicht bei jedem
// Anzeigen beim Hauptprozess an, der sie jedes Mal vom Server holt; auch sie gelten nur `REVEAL_MS`.
import {
  IconBuildingCastle,
  IconCopy,
  IconEye,
  IconEyeOff,
  IconKey,
  IconMapPin,
  IconPencil,
  IconPlus,
  IconServer2,
  IconShare,
  IconTrash,
  IconUsers,
} from '@tabler/icons-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import type { ActionResult } from '../../shared/api.js';
import {
  BASE_NAME_MAX,
  BASE_NOTE_MAX,
  BASES_MAX,
  CODE_LABEL_MAX,
  CODE_MAX,
  CODE_MIN,
  CODES_MAX,
  REVEAL_MS,
  SHARE_CODE_WARNING,
  type BaseCodeLabel,
  type BaseContext,
  type BaseInput,
  type BaseMarkerChoice,
  type BaseShareResult,
  type BasesState,
  type BaseSummary,
  type BaseVisibility,
} from '../../shared/bases.js';
import { Notice, SkelLines, type Notice as NoticeData } from '../ui.js';
import { onChangedReload } from '../changed.js';
import { useNow } from '../alarms.js';
import { deviceState, useDevices } from '../devices.js';

const POLL_MS = 5_000;
const HIDDEN = '••••';
const CODE_PATTERN = new RegExp(`^\\d{${CODE_MIN},${CODE_MAX}}$`);

type Run = (action: Promise<ActionResult>, onOk?: () => void) => void;
/** Wie `Run`, aber eine Antwort mit `ask` (Rückfrage) geht an `onAsk` statt als Fehler in die Meldung */
type Share = (action: Promise<BaseShareResult>, onAsk: (ask: 'marker' | 'confirm', text: string) => void) => void;

const TIME = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
/** Kennung eines Codes in der Ansicht: private und geteilte Codes haben je eigene Nummern */
const keyOf = (c: BaseCodeLabel) => `${c.shared ? 's' : 'l'}${c.id}`;
/** Besitzer einer Basis in der Oberfläche */
const ownerText = (b: BaseSummary) =>
  !b.shared
    ? 'nur für mich sichtbar'
    : b.shared.owner === null
      ? 'geteilt · deine Basis'
      : `geteilt · von ${b.shared.owner}`;

/** Angezeigte Codes: nur im Speicher dieser Ansicht, je Code mit Ablaufzeit */
function useRevealed(scope: string) {
  const [shown, setShown] = useState<Record<string, { code: string; until: number }>>({});
  const [now, setNow] = useState(() => Date.now());
  /** Zählt jedes Verdecken: eine Antwort, die danach eintrifft, wird verworfen */
  const epoch = useRef(0);
  const hideAll = useCallback(() => {
    epoch.current++;
    setShown({});
  }, []);
  // Wechsel von Basis, Server oder Wipe und das Verlassen der Ansicht verdecken alles
  useEffect(() => hideAll, [scope, hideAll]);
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') hideAll();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [hideAll]);
  const any = Object.keys(shown).length > 0;
  useEffect(() => {
    if (!any) return;
    const timer = setInterval(() => {
      const t = Date.now();
      setNow(t);
      setShown((old) => {
        const next = Object.fromEntries(Object.entries(old).filter(([, v]) => v.until > t));
        return Object.keys(next).length === Object.keys(old).length ? old : next;
      });
    }, 500);
    return () => clearInterval(timer);
  }, [any]);
  return {
    shown,
    now,
    epoch,
    hideAll,
    show: (id: string, code: string) => {
      setNow(Date.now());
      setShown((old) => ({ ...old, [id]: { code, until: Date.now() + REVEAL_MS } }));
    },
    hide: (id: string) =>
      setShown((old) => {
        const next = { ...old };
        delete next[id];
        return next;
      }),
  };
}

function BaseForm(props: {
  state: BasesState;
  base: BaseSummary | undefined;
  busy: boolean;
  onSave: (input: BaseInput, visibility: BaseVisibility) => void;
  onCancel: () => void;
}) {
  const { state, base } = props;
  const team = state.team?.available === true;
  const shared = base?.shared;
  /** Geräte und Kameras gehören zum eigenen PC: an fremden geteilten Basen nicht */
  const foreign = !!shared && shared.owner !== null;
  // Standard beim Anlegen: privat (ein versehentlich geteilter Code ließe sich nicht zurückholen)
  const [visibility, setVisibility] = useState<BaseVisibility>('own');
  const [name, setName] = useState(base?.name ?? '');
  const [note, setNote] = useState(base?.note ?? '');
  const [markerId, setMarkerId] = useState<number | null>(base?.marker?.id ?? null);
  const [devices, setDevices] = useState<string[]>(base?.devices.map((d) => d.entityId) ?? []);
  const [cameras, setCameras] = useState<string[]>(base?.cameras.map((c) => c.id) ?? []);
  // Marker, die schon zu einer anderen Basis gehören, stehen nicht zur Wahl
  const taken = new Set(state.bases.filter((b) => b.id !== base?.id).flatMap((b) => (b.marker ? [b.marker.id] : [])));
  // eine geteilte Basis zeigt nur auf geteilte Marker (negative IDs)
  const markers = state.choices.markers.filter((m) => !taken.has(m.id) && (!shared || m.id < 0));
  // gespeicherte Verweise, die es nicht mehr gibt, bleiben abwählbar
  const deviceRows = [
    ...state.choices.devices,
    ...(base?.devices.filter((d) => !state.choices.devices.some((c) => c.entityId === d.entityId)) ?? []),
  ];
  const cameraRows = [
    ...state.choices.cameras,
    ...(base?.cameras.filter((d) => !state.choices.cameras.some((c) => c.id === d.id)) ?? []),
  ];
  const toggle = (list: string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    props.onSave({ name, note, markerId, devices, cameras }, shared ? 'team' : visibility);
  };
  return (
    <form className="panel baseform" onSubmit={submit} data-testid="base-form">
      <h2>
        <IconBuildingCastle size={16} stroke={1.75} aria-hidden="true" />
        {base ? 'Basis bearbeiten' : 'Basis anlegen'}
      </h2>
      {!base && team ? (
        <div className="fld" data-testid="base-vis">
          <span className="k">Sichtbar für</span>
          <div className="chips" role="radiogroup" aria-label="Sichtbar für">
            <button
              type="button"
              role="radio"
              aria-checked={visibility === 'own'}
              className={`chip${visibility === 'own' ? ' on' : ''}`}
              data-testid="base-vis-own"
              onClick={() => setVisibility('own')}
            >
              Privat
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={visibility === 'team'}
              className={`chip${visibility === 'team' ? ' on' : ''}`}
              data-testid="base-vis-team"
              onClick={() => setVisibility('team')}
            >
              Geteilt
            </button>
          </div>
          <span className="m">
            {visibility === 'team'
              ? 'Name, Notiz und Marker liegen dann am Companion-Server, sichtbar für dein Team auf diesem Server. Codes bleiben privat, bis du sie einzeln teilst.'
              : 'Nur auf diesem PC. Teilen geht auch später.'}
          </span>
        </div>
      ) : shared ? (
        <div className="m" data-testid="base-vis-text">
          {shared.owner === null
            ? 'Geteilte Basis: Name, Notiz und Marker liegen am Companion-Server.'
            : `Geteilte Basis von ${shared.owner}: deine Änderungen sieht das ganze Team.`}
        </div>
      ) : null}
      <label className="fld">
        <span className="k">Name</span>
        <input
          className="input"
          value={name}
          maxLength={BASE_NAME_MAX}
          placeholder="z. B. Hauptbasis"
          data-testid="base-name"
          autoFocus
          onChange={(e) => setName(e.target.value)}
        />
      </label>
      <label className="fld">
        <span className="k">Notiz</span>
        <textarea
          className="input"
          value={note}
          maxLength={BASE_NOTE_MAX}
          rows={5}
          placeholder="Freier Text. Türcodes gehören nicht hierher, sondern in die Liste der Codes."
          data-testid="base-note"
          onChange={(e) => setNote(e.target.value)}
        />
        {shared || visibility === 'team' ? (
          <span className="m warn" data-testid="base-note-shared">
            Keine Codes in die Notiz schreiben: Notizen sind für das Team bis zu 30 Tage sichtbar und liegen
            unverschlüsselt am Server.
          </span>
        ) : null}
      </label>
      <label className="fld">
        <span className="k">Marker auf der Karte</span>
        <select
          className="input"
          value={markerId ?? ''}
          data-testid="base-marker"
          onChange={(e) => setMarkerId(e.target.value === '' ? null : Number(e.target.value))}
        >
          <option value="">Nicht verknüpft</option>
          {markers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
              {m.grid ? ` (${m.grid})` : ''}
            </option>
          ))}
        </select>
        <span className="m">
          {shared
            ? 'Eine geteilte Basis zeigt nur auf geteilte Marker der Karte.'
            : markers.length === 0
              ? 'Noch kein freier eigener Marker in diesem Wipe: Setze auf der Karte einen Marker an der Basis und verknüpfe ihn dann hier.'
              : 'Die Position der Basis ist die ihres Markers; die Karte zeigt dort ein Kennzeichen.'}
        </span>
      </label>
      {deviceRows.length > 0 && !foreign ? (
        <div className="fld">
          <span className="k">Geräte dieser Basis (nur Zuordnung)</span>
          <div className="basechecks">
            {deviceRows.map((d) => (
              <label className="layer" key={d.entityId}>
                <input
                  type="checkbox"
                  checked={devices.includes(d.entityId)}
                  data-testid="base-device"
                  data-entity={d.entityId}
                  onChange={() => setDevices((l) => toggle(l, d.entityId))}
                />
                <span>
                  {d.name}
                  <span className="m"> · {d.type ?? 'nicht mehr gekoppelt'}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
      {cameraRows.length > 0 && !foreign ? (
        <div className="fld">
          <span className="k">Kameras dieser Basis (nur Zuordnung)</span>
          <div className="basechecks">
            {cameraRows.map((c) => (
              <label className="layer" key={c.id}>
                <input
                  type="checkbox"
                  checked={cameras.includes(c.id)}
                  data-testid="base-camera"
                  data-camera={c.id}
                  onChange={() => setCameras((l) => toggle(l, c.id))}
                />
                <span>
                  {c.name ?? c.id}
                  <span className="m"> · {c.name === null ? 'nicht mehr eingetragen' : `Kennung ${c.id}`}</span>
                </span>
              </label>
            ))}
          </div>
        </div>
      ) : null}
      <div className="devform">
        <button type="submit" className="btn sm pri" disabled={props.busy || !name.trim()} data-testid="base-save">
          Speichern
        </button>
        <button type="button" className="btn sm" onClick={props.onCancel}>
          Abbrechen
        </button>
      </div>
    </form>
  );
}

/** Formular eines Türcodes; beim Ändern bleibt der Wert stehen, wenn das Feld leer bleibt */
function CodeForm(props: {
  label: string;
  editing: boolean;
  busy: boolean;
  onSave: (label: string, code: string | null) => void;
  onCancel: () => void;
}) {
  const [label, setLabel] = useState(props.label);
  // Das Code-Feld ist unkontrolliert: React spiegelte den Wert sonst ins Attribut `value` (und damit ins DOM).
  // Der Zustand kennt nur, ob die Eingabe gültig ist; gelesen wird der Wert erst beim Absenden, danach geleert.
  const codeRef = useRef<HTMLInputElement>(null);
  const [codeOk, setCodeOk] = useState(props.editing);
  const valid = label.trim() !== '' && codeOk;
  const onCode = (el: HTMLInputElement) => {
    const digits = el.value.replace(/\D/g, '');
    if (digits !== el.value) el.value = digits;
    setCodeOk(CODE_PATTERN.test(digits) || (props.editing && digits === ''));
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const el = codeRef.current;
    const value = el?.value.trim() ?? '';
    if (el) el.value = '';
    setCodeOk(props.editing);
    if (value !== '' && !CODE_PATTERN.test(value)) return;
    if (value === '' && !props.editing) return;
    props.onSave(label, value === '' ? null : value);
  };
  return (
    <form className="devform codeform" onSubmit={submit} data-testid="code-form">
      <input
        className="input"
        value={label}
        maxLength={CODE_LABEL_MAX}
        placeholder="Bezeichnung, z. B. Haupttor"
        aria-label="Bezeichnung"
        data-testid="code-label"
        autoFocus
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => e.key === 'Escape' && props.onCancel()}
      />
      <input
        className="input code"
        type="password"
        inputMode="numeric"
        ref={codeRef}
        maxLength={CODE_MAX}
        autoComplete="off"
        spellCheck={false}
        placeholder={props.editing ? 'Neuer Code (leer: bleibt)' : `Code (${CODE_MIN}–${CODE_MAX} Ziffern)`}
        aria-label="Code"
        data-testid="code-value"
        onChange={(e) => onCode(e.target)}
        onKeyDown={(e) => e.key === 'Escape' && props.onCancel()}
      />
      <button type="submit" className="btn sm pri" disabled={props.busy || !valid} data-testid="code-save">
        Speichern
      </button>
      <button type="button" className="btn sm" onClick={props.onCancel}>
        Abbrechen
      </button>
    </form>
  );
}

/** Rückfrage beim ersten Teilen eines Codes (Text aus `SHARE_CODE_WARNING`) */
function ShareWarning(props: { busy: boolean; onConfirm: () => void; onCancel: () => void }) {
  return (
    <div className="alertbar warnbox" role="alertdialog" aria-label="Code teilen?" data-testid="code-share-warning">
      <div className="grow">
        <b>Code teilen?</b>
        {SHARE_CODE_WARNING.map((line) => (
          <div key={line} className="k">
            {line}
          </div>
        ))}
      </div>
      <div className="devacts">
        <button
          type="button"
          className="btn sm danger"
          disabled={props.busy}
          data-testid="code-share-confirm"
          onClick={props.onConfirm}
        >
          Verstanden, teilen
        </button>
        <button type="button" className="btn sm" data-testid="code-share-cancel" onClick={props.onCancel}>
          Abbrechen
        </button>
      </div>
    </div>
  );
}

function Codes(props: {
  ctx: BaseContext;
  base: BaseSummary;
  state: BasesState;
  busy: boolean;
  run: Run;
  share: Share;
  fail: (text: string) => void;
}) {
  const { ctx, base, run } = props;
  const secrets = useRevealed(`${ctx.relayId}|${ctx.wipe}|${base.id}`);
  const [mode, setMode] = useState<{ kind: 'add' } | { kind: 'edit' | 'remove'; key: string }>();
  /** Neuer Code: privat oder geteilt (nur an geteilten Basen) */
  const [addVis, setAddVis] = useState<BaseVisibility>('own');
  /** Offene Rückfrage zum Teilen: was danach passiert */
  const [warn, setWarn] = useState<() => void>();
  const shared = base.shared;
  const own = !shared || shared.owner === null;
  /** Lokale Basis (privat) oder Anker der eigenen geteilten Basis: dort liegen private Codes */
  const localId = shared ? shared.anchor : base.id;
  const canPrivate = localId !== null && !shared?.missing;
  const canShared = !!shared && !shared.missing;
  const readOnly = shared?.readOnly ?? null;
  const acknowledged = props.state.team?.acknowledged === true;
  const privates = base.codes.filter((c) => !c.shared).length;
  const shareds = base.codes.length - privates;
  const reveal = (c: BaseCodeLabel) => {
    const asked = secrets.epoch.current;
    const ask =
      c.shared && shared
        ? window.rc.revealSharedCode(ctx, shared.id, c.id)
        : window.rc.revealBaseCode(ctx, localId ?? base.id, c.id);
    ask.then(
      (r) => {
        // inzwischen verdeckt (Ansicht verlassen, Fenster versteckt, andere Basis): die Antwort wird verworfen
        if (asked !== secrets.epoch.current) return;
        if (r.ok) secrets.show(keyOf(c), r.code);
        else props.fail(r.text);
      },
      () => props.fail('Der Code ließ sich nicht lesen.'),
    );
  };
  /** Teilen mit Rückfrage: ohne bestätigte Rückfrage erst fragen, sonst gleich */
  const withWarning = (go: (ack: boolean) => void) => {
    if (acknowledged) go(false);
    else setWarn(() => () => go(true));
  };
  const saveCode = (c: BaseCodeLabel | null, label: string, code: string | null, done: () => void) => {
    const toShared = c ? !!c.shared : addVis === 'team' || !canPrivate;
    if (toShared && shared) {
      const send = (ack: boolean) =>
        props.share(window.rc.saveSharedCode(ctx, shared.id, c ? c.id : null, { label, code }, ack), (kind, text) =>
          kind === 'confirm' ? setWarn(() => () => send(true)) : props.fail(text),
        );
      if (c) send(false);
      else withWarning(send);
      done();
      return;
    }
    run(window.rc.saveBaseCode(ctx, localId!, c ? c.id : null, { label, code }), done);
  };
  const lastViewed = (c: BaseCodeLabel) =>
    c.shared?.lastViewed
      ? `zuletzt angezeigt von ${c.shared.lastViewed.by}, ${TIME.format(c.shared.lastViewed.at)}`
      : null;
  return (
    <div className="panel" data-testid="base-codes">
      <h2>
        <IconKey size={16} stroke={1.75} aria-hidden="true" />
        Türcodes
      </h2>
      <div className="k">
        Codes bleiben verdeckt, bis du sie anzeigst, und werden nach {REVEAL_MS / 1000} Sekunden wieder verdeckt.
        {shared
          ? ' Private Codes stehen nur auf diesem PC; geteilte holt die App bei jedem Anzeigen vom Companion-Server und merkt sie sich nicht.'
          : ' Sie stehen nur in der Datenbank im Datenordner, nie im Log oder in Benachrichtigungen.'}{' '}
        <span data-testid="codes-expire">
          Codes gelten für einen Wipe: Meldet der Server einen neuen Wipe, löscht die App die alten Codes von selbst,
          ebenso beim Entfernen der Kopplung.
        </span>
      </div>
      {warn ? (
        <ShareWarning
          busy={props.busy}
          onCancel={() => setWarn(undefined)}
          onConfirm={() => {
            const go = warn;
            setWarn(undefined);
            go();
          }}
        />
      ) : null}
      {base.codes.length === 0 && mode?.kind !== 'add' ? (
        <div className="empty" data-testid="codes-empty">
          Noch kein Code eingetragen.
        </div>
      ) : null}
      {base.codes.map((c) => {
        const key = keyOf(c);
        const open = secrets.shown[key];
        const writable = c.shared ? !readOnly : true;
        if (mode?.kind === 'edit' && mode.key === key) {
          return (
            <div className="line" key={key}>
              <CodeForm
                label={c.label}
                editing
                busy={props.busy}
                onCancel={() => setMode(undefined)}
                onSave={(label, code) => {
                  secrets.hide(key);
                  saveCode(c, label, code, () => setMode(undefined));
                }}
              />
            </div>
          );
        }
        const seen = lastViewed(c);
        return (
          <div
            className="line coderow"
            key={key}
            data-testid="code-row"
            data-code={c.id}
            data-shared={c.shared ? 'true' : 'false'}
          >
            <div className="grow">
              <div className="devname" data-testid="code-name">
                {c.label}
                {shared ? (
                  <span className={`badge${c.shared ? ' acc' : ''}`} data-testid="code-vis">
                    {c.shared ? 'geteilt' : 'privat'}
                  </span>
                ) : null}
              </div>
              {open ? (
                <div className="m">wird in {Math.max(1, Math.ceil((open.until - secrets.now) / 1000))} s verdeckt</div>
              ) : seen ? (
                <div className="m" data-testid="code-seen">
                  {seen}
                </div>
              ) : null}
            </div>
            <span
              className={`codeval${open ? ' open' : ''}`}
              data-testid="code-shown"
              data-open={open ? 'true' : 'false'}
              aria-label={open ? undefined : 'Code verdeckt'}
            >
              {open ? open.code : HIDDEN}
            </span>
            {mode?.kind === 'remove' && mode.key === key ? (
              <div className="devacts">
                <button
                  type="button"
                  className="btn sm danger"
                  disabled={props.busy}
                  data-testid="code-delete-confirm"
                  onClick={() => {
                    secrets.hide(key);
                    run(
                      c.shared && shared
                        ? window.rc.deleteSharedCode(ctx, shared.id, c.id)
                        : window.rc.deleteBaseCode(ctx, localId!, c.id),
                      () => setMode(undefined),
                    );
                  }}
                >
                  {c.shared ? 'Für alle löschen' : 'Code löschen'}
                </button>
                <button type="button" className="btn sm" onClick={() => setMode(undefined)}>
                  Abbrechen
                </button>
              </div>
            ) : (
              <div className="devacts">
                <button
                  type="button"
                  className="link"
                  data-testid="code-toggle"
                  disabled={!open && !writable}
                  title={!open && !writable ? (readOnly ?? undefined) : undefined}
                  onClick={() => (open ? secrets.hide(key) : reveal(c))}
                >
                  {open ? (
                    <IconEyeOff size={14} stroke={1.75} aria-hidden="true" />
                  ) : (
                    <IconEye size={14} stroke={1.75} aria-hidden="true" />
                  )}
                  {open ? 'Verdecken' : 'Anzeigen'}
                </button>
                <button
                  type="button"
                  className="link"
                  data-testid="code-copy"
                  disabled={!writable}
                  title="In die Zwischenablage; sie wird danach von selbst geleert"
                  onClick={() =>
                    run(
                      c.shared && shared
                        ? window.rc.copySharedCode(ctx, shared.id, c.id)
                        : window.rc.copyBaseCode(ctx, localId!, c.id),
                    )
                  }
                >
                  <IconCopy size={14} stroke={1.75} aria-hidden="true" />
                  Kopieren
                </button>
                {own && shared && !shared.missing && writable ? (
                  <button
                    type="button"
                    className="link"
                    data-testid="code-vis-toggle"
                    title={c.shared ? 'Zurück auf diesen PC holen und am Server löschen' : 'Am Companion-Server teilen'}
                    disabled={
                      props.busy || (!c.shared && shareds >= CODES_MAX) || (!!c.shared && privates >= CODES_MAX)
                    }
                    onClick={() => {
                      secrets.hideAll();
                      if (c.shared) {
                        run(window.rc.setBaseCodeVisibility(ctx, shared.id, c.id, 'own', false));
                        return;
                      }
                      const send = (ack: boolean) =>
                        props.share(window.rc.setBaseCodeVisibility(ctx, localId!, c.id, 'team', ack), (kind, text) =>
                          kind === 'confirm' ? setWarn(() => () => send(true)) : props.fail(text),
                        );
                      withWarning(send);
                    }}
                  >
                    <IconShare size={14} stroke={1.75} aria-hidden="true" />
                    {c.shared ? 'Privat machen' : 'Teilen'}
                  </button>
                ) : null}
                {writable ? (
                  <>
                    <button
                      type="button"
                      className="link"
                      aria-label={`${c.label} bearbeiten`}
                      title="Bearbeiten"
                      data-testid="code-edit"
                      onClick={() => {
                        // ein angezeigter Code verschwindet sofort, auch eine noch ausstehende Antwort
                        secrets.hideAll();
                        setMode({ kind: 'edit', key });
                      }}
                    >
                      <IconPencil size={14} stroke={1.75} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className="link"
                      aria-label={`${c.label} löschen`}
                      title="Löschen"
                      data-testid="code-delete"
                      onClick={() => setMode({ kind: 'remove', key })}
                    >
                      <IconTrash size={14} stroke={1.75} aria-hidden="true" />
                    </button>
                  </>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
      {mode?.kind === 'add' ? (
        <div className="line codeadd">
          {canShared && canPrivate && !readOnly ? (
            <div className="chips" role="radiogroup" aria-label="Sichtbarkeit des Codes" data-testid="code-vis-choice">
              <button
                type="button"
                role="radio"
                aria-checked={addVis === 'own'}
                className={`chip${addVis === 'own' ? ' on' : ''}`}
                data-testid="code-vis-own"
                onClick={() => setAddVis('own')}
              >
                Privat
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={addVis === 'team'}
                className={`chip${addVis === 'team' ? ' on' : ''}`}
                data-testid="code-vis-team"
                onClick={() => setAddVis('team')}
              >
                Geteilt
              </button>
            </div>
          ) : null}
          <CodeForm
            label=""
            editing={false}
            busy={props.busy}
            onCancel={() => setMode(undefined)}
            onSave={(label, code) => saveCode(null, label, code, () => setMode(undefined))}
          />
        </div>
      ) : (canPrivate ? privates : 0) >= CODES_MAX && (canShared ? shareds : CODES_MAX) >= CODES_MAX ? (
        <div className="m">Mehr als {CODES_MAX} Codes je Basis nimmt die App nicht auf.</div>
      ) : canPrivate || (canShared && !readOnly) ? (
        <div className="acts flat">
          <button
            type="button"
            className="btn sm"
            data-testid="code-new"
            onClick={() => {
              setAddVis(canPrivate ? 'own' : 'team');
              setMode({ kind: 'add' });
            }}
            disabled={props.busy}
          >
            <IconPlus size={14} stroke={1.75} aria-hidden="true" />
            Code hinzufügen
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Detail(props: {
  ctx: BaseContext;
  base: BaseSummary;
  state: BasesState;
  busy: boolean;
  run: Run;
  share: Share;
  fail: (text: string) => void;
  onEdit: () => void;
  onDeleted: () => void;
  goMap: (at: { x: number; y: number }) => void;
}) {
  const { ctx, base, run } = props;
  const [removing, setRemoving] = useState(false);
  /** Offene Frage beim Teilen: die Basis zeigt auf einen privaten Marker */
  const [askMarker, setAskMarker] = useState<string>();
  const marker = base.marker;
  const shared = base.shared;
  /** Zustand der zugeordneten Geräte (RCP-0068): nur der Stand, den „Geräte & Kameras“ ohnehin zeigt */
  const devices = useDevices(ctx.relayId);
  const now = useNow(30_000);
  const team = props.state.team?.available === true;
  const editable = !shared || (shared.writable && !shared.missing);
  const toTeam = (choice?: BaseMarkerChoice) =>
    props.share(window.rc.setBaseVisibility(ctx, 'local', base.id, 'team', choice), (kind, text) =>
      kind === 'marker' ? setAskMarker(text) : props.fail(text),
    );
  return (
    <div className="stack wide basedetail" data-testid="base-detail" data-base={base.id}>
      <div className="panel basemain">
        <div className="basehead">
          <div className="grow">
            <div className="basename sel" data-testid="base-title">
              {base.name}
            </div>
            <div className="k" data-testid="base-marker-line">
              {marker
                ? `Marker „${marker.name}“${marker.grid ? ` · ${marker.grid}` : ''}`
                : 'Nicht mit einem Marker verknüpft'}
              {' · '}
              <span data-testid="base-owner">{ownerText(base)}</span>
              {shared?.updatedBy ? ` · zuletzt geändert von ${shared.updatedBy}` : ''}
            </div>
          </div>
          {marker ? (
            <button
              type="button"
              className="btn sm"
              data-testid="base-go-map"
              onClick={() => props.goMap({ x: marker.x, y: marker.y })}
            >
              <IconMapPin size={14} stroke={1.75} aria-hidden="true" />
              Auf der Karte zeigen
            </button>
          ) : null}
        </div>
        {shared?.readOnly ? (
          <div className="alertbar" role="status" data-testid="base-readonly">
            {shared.readOnly}
          </div>
        ) : null}
        {base.note ? (
          <div className="basenote sel" data-testid="base-note-text">
            {base.note}
          </div>
        ) : (
          <div className="m">Keine Notiz.</div>
        )}
        {askMarker ? (
          <div className="devform" data-testid="base-share-ask">
            <span className="k grow">{askMarker}</span>
            <button
              type="button"
              className="btn sm pri"
              disabled={props.busy}
              data-testid="base-share-marker"
              onClick={() => {
                setAskMarker(undefined);
                toTeam('share');
              }}
            >
              Marker mitteilen
            </button>
            <button
              type="button"
              className="btn sm"
              disabled={props.busy}
              data-testid="base-share-unlink"
              onClick={() => {
                setAskMarker(undefined);
                toTeam('unlink');
              }}
            >
              Verknüpfung lösen
            </button>
            <button type="button" className="btn sm" onClick={() => setAskMarker(undefined)}>
              Abbrechen
            </button>
          </div>
        ) : null}
        {shared?.missing ? (
          <div className="devacts">
            <button
              type="button"
              className="link"
              disabled={props.busy || shared.anchor === null}
              data-testid="base-keep-private"
              onClick={() => run(window.rc.setBaseVisibility(ctx, 'local', shared.anchor!, 'own'))}
            >
              Als private Basis behalten
            </button>
          </div>
        ) : removing ? (
          <div className="devform">
            <span className="k grow">
              Basis „{base.name}“ mit Notiz und {base.codes.length === 1 ? '1 Code' : `${base.codes.length} Codes`}{' '}
              löschen?{shared ? ' Die Basis verschwindet für das ganze Team.' : ''} Das lässt sich nicht rückgängig
              machen.
            </span>
            <button
              type="button"
              className="btn sm danger"
              disabled={props.busy}
              data-testid="base-delete-confirm"
              onClick={() =>
                run(
                  shared ? window.rc.deleteSharedBase(ctx, shared.id) : window.rc.deleteBase(ctx, base.id),
                  props.onDeleted,
                )
              }
            >
              {shared ? 'Für alle löschen' : 'Löschen'}
            </button>
            <button type="button" className="btn sm" onClick={() => setRemoving(false)}>
              Abbrechen
            </button>
          </div>
        ) : (
          <div className="devacts">
            {editable ? (
              <>
                <button type="button" className="link" data-testid="base-edit" onClick={props.onEdit}>
                  <IconPencil size={14} stroke={1.75} aria-hidden="true" />
                  Bearbeiten
                </button>
                <button type="button" className="link" data-testid="base-delete" onClick={() => setRemoving(true)}>
                  <IconTrash size={14} stroke={1.75} aria-hidden="true" />
                  Löschen
                </button>
              </>
            ) : null}
            {!shared && team ? (
              <button
                type="button"
                className="link"
                disabled={props.busy}
                data-testid="base-share"
                title="Name, Notiz und Marker am Companion-Server mit dem Team teilen; Codes bleiben privat"
                onClick={() => toTeam()}
              >
                <IconShare size={14} stroke={1.75} aria-hidden="true" />
                Mit dem Team teilen
              </button>
            ) : null}
            {shared && shared.owner === null && editable ? (
              <button
                type="button"
                className="link"
                disabled={props.busy}
                data-testid="base-unshare"
                title="Basis und geteilte Codes zurück auf diesen PC holen und am Server löschen"
                onClick={() => run(window.rc.setBaseVisibility(ctx, 'remote', shared.id, 'own'))}
              >
                <IconShare size={14} stroke={1.75} aria-hidden="true" />
                Privat machen
              </button>
            ) : null}
          </div>
        )}
      </div>
      <Codes
        key={base.id}
        ctx={ctx}
        base={base}
        state={props.state}
        busy={props.busy}
        run={run}
        share={props.share}
        fail={props.fail}
      />
      {base.devices.length > 0 || base.cameras.length > 0 ? (
        <div className="panel baserefs" data-testid="base-refs">
          <h2>Geräte und Kameras dieser Basis</h2>
          {base.devices.map((d) => {
            const live = devices.data?.devices.find((x) => x.entityId === d.entityId);
            const state = live ? deviceState(live, now) : null;
            return (
              <div className="line" key={`d${d.entityId}`} data-testid="base-ref">
                <div className="grow">
                  <div>{d.name}</div>
                  <div className="k">{d.type ?? 'nicht mehr gekoppelt'}</div>
                </div>
                {state ? (
                  <span className={state.tone} data-testid="base-ref-state">
                    {state.text}
                  </span>
                ) : null}
              </div>
            );
          })}
          {base.cameras.map((c) => (
            <div className="line" key={`c${c.id}`} data-testid="base-ref">
              <div className="grow">
                <div>{c.name ?? c.id}</div>
                <div className="k">
                  {c.name === null ? 'Kamera, nicht mehr eingetragen' : `Kamera · Kennung ${c.id}`}
                </div>
              </div>
            </div>
          ))}
          <div className="m">Nur eine Zuordnung: Schalten und Ansehen bleiben unter „Geräte &amp; Kameras“.</div>
        </div>
      ) : null}
    </div>
  );
}

export function BasesView(props: {
  name: string | undefined;
  goServers: () => void;
  goMap: (at: { x: number; y: number }) => void;
}) {
  const [state, setState] = useState<BasesState>();
  const [notice, setNotice] = useState<NoticeData>();
  const [busy, setBusy] = useState(false);
  const [selected, setSelected] = useState<number>();
  const [mode, setMode] = useState<'view' | 'new' | 'edit'>('view');
  const [dropping, setDropping] = useState(false);
  const pull = useCallback(() => window.rc.bases().then(setState, () => undefined), []);
  const reload = useCallback(() => void pull(), [pull]);
  useEffect(() => {
    reload();
    const off = onChangedReload(pull);
    const timer = setInterval(reload, POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [reload, pull]);

  const run: Run = (action, onOk) => {
    setBusy(true);
    setNotice(undefined);
    action
      .then(
        (r) => {
          if (r.ok) onOk?.();
          setNotice(r.ok ? (r.text ? { ok: true, text: r.text } : undefined) : { ok: false, text: r.text });
        },
        () => setNotice({ ok: false, text: 'Das hat nicht geklappt. Bitte noch einmal versuchen.' }),
      )
      .finally(() => {
        setBusy(false);
        reload();
      });
  };
  const share: Share = (action, onAsk) => {
    setBusy(true);
    setNotice(undefined);
    action
      .then(
        (r) => {
          if (!r.ok && r.ask) onAsk(r.ask, r.text);
          else setNotice(r.ok ? (r.text ? { ok: true, text: r.text } : undefined) : { ok: false, text: r.text });
        },
        () => setNotice({ ok: false, text: 'Das hat nicht geklappt. Bitte noch einmal versuchen.' }),
      )
      .finally(() => {
        setBusy(false);
        reload();
      });
  };
  const head = (sub: string, action?: boolean) => (
    <div className="head">
      <div>
        <h1>Basen</h1>
        <div className="sub" data-testid="bases-sub">
          {sub}
        </div>
      </div>
      {action ? (
        <button
          type="button"
          className="btn"
          data-testid="base-new"
          onClick={() => {
            setNotice(undefined);
            setMode('new');
          }}
        >
          <IconPlus size={16} stroke={1.75} aria-hidden="true" />
          Basis anlegen
        </button>
      ) : null}
    </div>
  );

  if (!state) {
    return (
      <section data-testid="view-bases">
        {head(props.name ?? 'Notizen und Türcodes je Basis')}
        <div className="panel">
          <SkelLines rows={4} />
        </div>
      </section>
    );
  }
  if (state.relayId === null) {
    return (
      <section data-testid="view-bases">
        {head('Notizen und Türcodes je Basis')}
        <div className="panel soon">
          <IconServer2 size={28} stroke={1.5} aria-hidden="true" />
          <div className="newsrv-title">Kein aktiver Server</div>
          <div className="k">Kopple einen Server oder wähle einen aus.</div>
          <button type="button" className="btn" onClick={props.goServers}>
            Zu den Servern
          </button>
        </div>
      </section>
    );
  }
  if (state.wipe === null) {
    return (
      <section data-testid="view-bases">
        {head(state.server ?? '')}
        <div className="panel soon" data-testid="bases-nowipe">
          <IconBuildingCastle size={28} stroke={1.5} aria-hidden="true" />
          <div className="newsrv-title">Der Wipe dieses Servers ist noch nicht bekannt</div>
          <div className="k">
            Basen gehören zu einem Wipe. Sobald die App einmal mit dem Server verbunden war, lassen sich hier Basen
            anlegen.
          </div>
        </div>
      </section>
    );
  }

  const ctx: BaseContext = { relayId: state.relayId, wipe: state.wipe };
  const current = state.bases.find((b) => b.id === selected) ?? state.bases[0];
  const team = state.team;
  const privateCount = state.bases.filter((b) => !b.shared).length;
  const full = privateCount >= BASES_MAX;
  const sub = team?.available
    ? `${state.server ?? ''} · ${privateCount} von ${BASES_MAX} privat · ${team.own} von ${team.max} geteilt in diesem Wipe`
    : `${state.server ?? ''} · ${privateCount} von ${BASES_MAX} in diesem Wipe · Teilen mit dem Team: per Steam am Companion-Server anmelden`;
  const older = state.older ?? state.previous;
  const pending = state.known === 'pending';
  return (
    <section data-testid="view-bases">
      {head(sub, mode === 'view' && !full && !pending)}
      {pending ? (
        <div className="alertbar" role="status" data-testid="bases-pending">
          Die Serverinfo dieser Verbindung fehlt noch oder meldet einen Wipe, der noch nicht bestätigt ist (das dauert
          bis zu einer Minute). Bis dahin lässt sich nichts ändern und kein Code anzeigen.
        </div>
      ) : state.known === 'last' ? (
        <div className="k" style={{ marginBottom: 12 }} role="status" data-testid="bases-last">
          Keine Verbindung: letzter bekannter Stand. Ob der Server inzwischen gewipt hat, zeigt erst die nächste
          Verbindung.
        </div>
      ) : null}
      <Notice notice={notice} />
      {team?.available ? (
        <div className="panel baseteam" data-testid="bases-team">
          <IconUsers size={16} stroke={1.75} aria-hidden="true" />
          <label className="layer grow">
            <input
              type="checkbox"
              checked={team.showTeam}
              data-testid="bases-show-team"
              onChange={(e) => run(window.rc.setBasesShowTeam(e.target.checked))}
            />
            <span>Basen von Teammitgliedern zeigen</span>
          </label>
          <span className="m" data-testid="bases-team-status">
            {team.text
              ? team.text
              : team.live
                ? 'Geteilte Basen: aktuell'
                : team.at
                  ? `Geteilte Basen: Stand von ${TIME.format(team.at)}, nur lesen`
                  : 'Geteilte Basen werden abgerufen …'}
          </span>
        </div>
      ) : null}
      {older > 0 ? (
        <div className="panel baseprev" data-testid="bases-previous">
          <div className="grow">
            <div className="devname">
              {state.previous > 0
                ? `Aus dem letzten Wipe ${state.previous === 1 ? 'lässt sich 1 Basis' : `lassen sich ${state.previous} Basen`} übernehmen`
                : `${older === 1 ? '1 Basis' : `${older} Basen`} aus früheren Wipes ${older === 1 ? 'ist' : 'sind'} noch gespeichert`}
            </div>
            <div className="k">
              {state.previous > 0
                ? 'Übernommen werden Name und Notiz. Türcodes nie: Sie gelten nach dem Wipe nicht mehr und sind gelöscht.'
                : 'Nur Name und Notiz; ihre Türcodes sind gelöscht. Zu übernehmen gibt es nichts (Namen schon vergeben oder kein Platz).'}
            </div>
          </div>
          {dropping ? (
            <>
              <button
                type="button"
                className="btn sm danger"
                disabled={busy}
                data-testid="bases-drop-confirm"
                onClick={() => run(window.rc.dropPreviousBases(ctx), () => setDropping(false))}
              >
                Endgültig löschen
              </button>
              <button type="button" className="btn sm" onClick={() => setDropping(false)}>
                Abbrechen
              </button>
            </>
          ) : (
            <>
              {state.previous > 0 ? (
                <button
                  type="button"
                  className="btn sm pri"
                  disabled={busy}
                  data-testid="bases-adopt"
                  onClick={() => run(window.rc.adoptBases(ctx))}
                >
                  Übernehmen
                </button>
              ) : null}
              <button type="button" className="btn sm" data-testid="bases-drop" onClick={() => setDropping(true)}>
                Alte Basen löschen
              </button>
            </>
          )}
        </div>
      ) : null}
      {mode !== 'view' ? (
        <BaseForm
          key={mode === 'edit' ? current?.id : 'new'}
          state={state}
          base={mode === 'edit' ? current : undefined}
          busy={busy}
          onCancel={() => setMode('view')}
          onSave={(input, visibility) => {
            const editing = mode === 'edit' && current ? current : undefined;
            if (editing?.shared) {
              const own = editing.shared.owner === null;
              run(
                window.rc.saveSharedBase(ctx, editing.shared.id, {
                  name: input.name,
                  note: input.note,
                  markerId: input.markerId,
                  ...(own && { devices: input.devices, cameras: input.cameras }),
                }),
                () => setMode('view'),
              );
              return;
            }
            setBusy(true);
            setNotice(undefined);
            window.rc
              .saveBase(ctx, editing ? editing.id : null, input)
              .then(
                (r) => {
                  if (r.ok) {
                    setSelected(r.id);
                    setMode('view');
                    // „Geteilt“ beim Anlegen: lokal angelegt, dann geteilt (scheitert das, bleibt sie privat)
                    if (!editing && visibility === 'team') {
                      return window.rc.setBaseVisibility(ctx, 'local', r.id, 'team', 'share').then((v) => {
                        setNotice(
                          v.ok
                            ? { ok: true, text: v.text ?? 'Basis geteilt.' }
                            : { ok: false, text: `Basis privat angelegt, aber nicht geteilt: ${v.text}` },
                        );
                      });
                    }
                  } else setNotice({ ok: false, text: r.text });
                  return undefined;
                },
                () => setNotice({ ok: false, text: 'Das hat nicht geklappt. Bitte noch einmal versuchen.' }),
              )
              .finally(() => {
                setBusy(false);
                reload();
              });
          }}
        />
      ) : state.bases.length === 0 || !current ? (
        <div className="panel soon" data-testid="bases-empty">
          <IconBuildingCastle size={28} stroke={1.5} aria-hidden="true" />
          <div className="newsrv-title">Noch keine Basis in diesem Wipe</div>
          <div className="k">
            Halte je Basis eine Notiz und die Türcodes fest. Codes bleiben verdeckt, bis du sie anzeigst.
          </div>
          <button type="button" className="btn pri" data-testid="base-new-empty" onClick={() => setMode('new')}>
            <IconPlus size={16} stroke={1.75} aria-hidden="true" />
            Basis anlegen
          </button>
        </div>
      ) : (
        <div className="basegrid">
          <div className="panel baselist" role="tablist" aria-label="Basen" data-testid="base-list">
            {state.bases.map((b) => (
              <button
                type="button"
                key={b.id}
                role="tab"
                aria-selected={b.id === current.id}
                className={`baserow${b.id === current.id ? ' on' : ''}`}
                data-testid="base-row"
                data-base={b.id}
                onClick={() => {
                  setNotice(undefined);
                  setSelected(b.id);
                }}
              >
                <span className="devname">{b.name}</span>
                <span className="m">
                  {b.shared ? (
                    <span className="badge acc" data-testid="base-row-shared">
                      {b.shared.owner === null ? 'geteilt' : `von ${b.shared.owner}`}
                    </span>
                  ) : null}
                  {[
                    b.marker?.grid ?? null,
                    b.codes.length === 1 ? '1 Code' : `${b.codes.length} Codes`,
                    b.devices.length === 0 ? null : b.devices.length === 1 ? '1 Gerät' : `${b.devices.length} Geräte`,
                    b.cameras.length === 0 ? null : b.cameras.length === 1 ? '1 Kamera' : `${b.cameras.length} Kameras`,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </button>
            ))}
          </div>
          <Detail
            key={current.id}
            ctx={ctx}
            base={current}
            state={state}
            busy={busy}
            run={run}
            share={share}
            fail={(text) => setNotice({ ok: false, text })}
            onEdit={() => {
              setNotice(undefined);
              setMode('edit');
            }}
            onDeleted={() => setSelected(undefined)}
            goMap={props.goMap}
          />
        </div>
      )}
    </section>
  );
}
