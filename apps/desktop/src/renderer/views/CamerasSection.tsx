// Abschnitt „Kameras“ der Ansicht „Geräte & Kameras“ (RCP-0036): Liste mit Vorschaubildern und die Live-Ansicht.
import {
  IconArrowDown,
  IconArrowLeft,
  IconArrowRight,
  IconArrowUp,
  IconChevronLeft,
  IconChevronRight,
  IconPencil,
  IconPlus,
  IconTrash,
  IconVideo,
  IconX,
} from '@tabler/icons-react';
import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import type { CameraSummary, CamerasState } from '../../shared/api.js';
import { PAN_STEP, useCameraLive, useThumb, type CamerasHandle } from '../cameras.js';
import { CLOCK, Notice, Skel, STAMP } from '../ui.js';

const ID_MAX = 32;
const NAME_MAX = 50;
const SECONDS = new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Große Live-Ansicht einer Kamera mit Umschalter; `onSelect(undefined)` schließt sie */
export function CameraStage(props: {
  relayId: string;
  cameras: CameraSummary[];
  id: string;
  onSelect: (id: string | undefined) => void;
}) {
  const { cameras, id, onSelect } = props;
  const canvas = useRef<HTMLCanvasElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const live = useCameraLive(props.relayId, id, canvas);
  const camera = cameras.find((c) => c.id === id);
  const { status } = live;
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    panel.current?.scrollIntoView({ block: 'nearest' });
    panel.current?.focus({ preventScroll: true });
  }, []);
  // von außen beendet oder die Kamera gibt es nicht mehr: Ansicht schließen
  const gone = live.ended || !camera;
  useEffect(() => {
    if (gone) onSelect(undefined);
  }, [gone, onSelect]);

  const pan = status?.control.pan ?? false;
  const onKey = (e: KeyboardEvent) => {
    if (e.target instanceof HTMLInputElement) return;
    if (e.key === 'Escape') return onSelect(undefined);
    if (!pan) return;
    const step: Record<string, [number, number]> = {
      ArrowLeft: [-PAN_STEP, 0],
      ArrowRight: [PAN_STEP, 0],
      ArrowUp: [0, PAN_STEP],
      ArrowDown: [0, -PAN_STEP],
    };
    const s = step[e.key];
    if (s) {
      e.preventDefault();
      live.pan(s[0], s[1]);
    }
  };
  const onDown = (e: PointerEvent<HTMLCanvasElement>) => {
    if (!pan || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDragging(true);
  };
  const onMove = (e: PointerEvent<HTMLCanvasElement>) => {
    if (dragging) live.drag(e.movementX, e.movementY);
  };

  const tone = !status
    ? 'k'
    : status.state === 'live'
      ? 'ok'
      : status.state === 'error'
        ? 'bad'
        : status.state === 'connecting'
          ? 'k'
          : 'warn';
  const since =
    status && (status.state === 'stalled' || status.state === 'offline') && status.lastAt !== null
      ? ` · letztes Bild ${SECONDS.format(status.lastAt)}`
      : '';
  const stale = !!status && status.state !== 'live' && live.hasImage;

  return (
    <div
      className="panel camstage"
      ref={panel}
      tabIndex={-1}
      onKeyDown={onKey}
      data-testid="camera-live"
      data-camera={id}
      data-state={status?.state ?? 'loading'}
    >
      <div className="camhead">
        <div className="grow">
          <div className="devname sel" data-testid="camera-live-name">
            {camera?.name ?? id}
          </div>
          <div className="m" data-testid="camera-live-state">
            Kennung {id} ·{' '}
            {status ? (
              <span className={tone}>
                ● {status.text}
                {since}
              </span>
            ) : (
              <Skel w="xs" />
            )}
          </div>
        </div>
        <button type="button" className="btn sm" data-testid="camera-live-close" onClick={() => onSelect(undefined)}>
          <IconX size={14} stroke={1.75} aria-hidden="true" />
          Schließen
        </button>
      </div>
      {cameras.length > 1 ? (
        <div className="chips" role="tablist" aria-label="Kamera wählen" data-testid="camera-switch">
          {cameras.map((c) => (
            <button
              type="button"
              key={c.id}
              role="tab"
              aria-selected={c.id === id}
              className={`chip${c.id === id ? ' on' : ''}`}
              data-camera={c.id}
              onClick={() => onSelect(c.id)}
            >
              {c.name}
            </button>
          ))}
        </div>
      ) : null}
      <div className={`camview${stale ? ' stale' : ''}${pan ? ' pan' : ''}${dragging ? ' dragging' : ''}`}>
        <canvas
          ref={canvas}
          width={160}
          height={90}
          className={live.hasImage ? '' : 'empty'}
          aria-label={`Bild der Kamera ${camera?.name ?? id}`}
          data-testid="camera-canvas"
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={() => setDragging(false)}
          onPointerCancel={() => setDragging(false)}
        />
        {live.hasImage ? null : (
          <div className="camwait" data-testid={status?.state === 'error' ? 'camera-error' : 'skeleton'}>
            {status?.state === 'error' || status?.state === 'offline' || status?.state === 'stalled' ? (
              <>
                <IconVideo size={28} stroke={1.5} aria-hidden="true" />
                <span>{status.text}</span>
                {status.state === 'error' ? (
                  <span className="m">Die App versucht es alle 10 Sekunden erneut.</span>
                ) : null}
              </>
            ) : (
              <>
                <Skel w="lg" tall />
                <span className="m">{status?.text ?? 'verbindet'}</span>
              </>
            )}
          </div>
        )}
      </div>
      <div className="camfoot">
        {pan ? (
          <div className="campad" data-testid="camera-controls">
            <button type="button" className="btn sm" aria-label="Nach links" onClick={() => live.pan(-PAN_STEP, 0)}>
              <IconArrowLeft size={15} stroke={1.75} aria-hidden="true" />
            </button>
            <button type="button" className="btn sm" aria-label="Nach oben" onClick={() => live.pan(0, PAN_STEP)}>
              <IconArrowUp size={15} stroke={1.75} aria-hidden="true" />
            </button>
            <button type="button" className="btn sm" aria-label="Nach unten" onClick={() => live.pan(0, -PAN_STEP)}>
              <IconArrowDown size={15} stroke={1.75} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="btn sm"
              aria-label="Nach rechts"
              data-testid="camera-right"
              onClick={() => live.pan(PAN_STEP, 0)}
            >
              <IconArrowRight size={15} stroke={1.75} aria-hidden="true" />
            </button>
            <span className="m">Auch mit den Pfeiltasten oder durch Ziehen im Bild.</span>
          </div>
        ) : (
          <span className="m" data-testid="camera-note">
            {status?.note ?? (status?.state === 'live' ? 'Feste Kamera, keine Steuerung.' : '')}
          </span>
        )}
        <span className="m grow camhint" data-testid="camera-hint">
          {status?.state === 'live' && status.players !== null && status.players > 0
            ? `${status.players} Spieler im Blickfeld · `
            : ''}
          Das Bild rechnet die App aus Rust+; Spieler und Bäume zeichnet es nicht ein.
        </span>
      </div>
    </div>
  );
}

function CameraCard(props: {
  relayId: string;
  camera: CameraSummary;
  index: number;
  count: number;
  handle: CamerasHandle;
  onOpen: () => void;
}) {
  const { camera: c, handle, relayId } = props;
  const [mode, setMode] = useState<'view' | 'rename' | 'remove'>('view');
  const [name, setName] = useState('');
  const canvas = useRef<HTMLCanvasElement>(null);
  const has = useThumb(relayId, c.id, c.thumbAt, canvas);

  const save = (e: FormEvent) => {
    e.preventDefault();
    void handle.run(c.name, (id) => window.rc.renameCamera(id, c.id, name)).then((ok) => ok && setMode('view'));
  };

  return (
    <div className="panel cam" data-testid="camera-card" data-camera={c.id}>
      <button
        type="button"
        className="camthumb"
        aria-label={`${c.name} live ansehen`}
        data-testid="camera-open"
        onClick={props.onOpen}
      >
        <canvas ref={canvas} width={160} height={90} className={has ? '' : 'empty'} data-testid="camera-thumb" />
        {has === undefined ? (
          <span className="camwait" data-testid="skeleton">
            <Skel w="md" tall />
          </span>
        ) : has ? null : (
          <span className="camwait">
            <IconVideo size={24} stroke={1.5} aria-hidden="true" />
            <span className="m">noch kein Bild</span>
          </span>
        )}
      </button>
      <div>
        <div className="devname sel" data-testid="camera-name">
          {c.name}
        </div>
        <div className="m" data-testid="camera-state">
          Kennung {c.id} ·{' '}
          {c.open ? (
            <span className="ok">wird gezeigt</span>
          ) : c.thumbAt !== null ? (
            `Bild von ${new Date(c.thumbAt).toDateString() === new Date().toDateString() ? CLOCK.format(c.thumbAt) : STAMP.format(c.thumbAt)}`
          ) : (
            'noch nicht angesehen'
          )}
        </div>
      </div>
      {mode === 'rename' ? (
        <form className="devform" onSubmit={save}>
          <input
            className="input"
            value={name}
            maxLength={NAME_MAX}
            placeholder={c.id}
            aria-label="Neuer Name"
            data-testid="camera-name-input"
            autoFocus
            onChange={(e) => setName(e.target.value)}
            onKeyDown={(e) => e.key === 'Escape' && setMode('view')}
          />
          <button type="submit" className="btn sm pri" disabled={handle.busy} data-testid="camera-rename-save">
            Speichern
          </button>
          <button type="button" className="btn sm" onClick={() => setMode('view')}>
            Abbrechen
          </button>
        </form>
      ) : mode === 'remove' ? (
        <div className="devform">
          <span className="k grow">Aus der Liste entfernen? Im Spiel bleibt die Kamera bestehen.</span>
          <button
            type="button"
            className="btn sm danger"
            disabled={handle.busy}
            data-testid="camera-remove-confirm"
            onClick={() => void handle.run(c.name, (id) => window.rc.removeCamera(id, c.id))}
          >
            Entfernen
          </button>
          <button type="button" className="btn sm" onClick={() => setMode('view')}>
            Abbrechen
          </button>
        </div>
      ) : (
        <div className="devacts">
          <button
            type="button"
            className="link"
            data-testid="camera-rename"
            onClick={() => {
              setName(c.name === c.id ? '' : c.name);
              setMode('rename');
            }}
          >
            <IconPencil size={14} stroke={1.75} aria-hidden="true" />
            Umbenennen
          </button>
          <button type="button" className="link" data-testid="camera-remove" onClick={() => setMode('remove')}>
            <IconTrash size={14} stroke={1.75} aria-hidden="true" />
            Entfernen
          </button>
          {props.count > 1 ? (
            <span className="cammove">
              <button
                type="button"
                className="link"
                aria-label={`${c.name} nach vorn`}
                title="Nach vorn"
                disabled={props.index === 0 || handle.busy}
                data-testid="camera-move-up"
                onClick={() => void handle.run(c.name, (id) => window.rc.moveCamera(id, c.id, -1))}
              >
                <IconChevronLeft size={15} stroke={1.75} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="link"
                aria-label={`${c.name} nach hinten`}
                title="Nach hinten"
                disabled={props.index === props.count - 1 || handle.busy}
                data-testid="camera-move-down"
                onClick={() => void handle.run(c.name, (id) => window.rc.moveCamera(id, c.id, 1))}
              >
                <IconChevronRight size={15} stroke={1.75} aria-hidden="true" />
              </button>
            </span>
          ) : null}
        </div>
      )}
    </div>
  );
}

function AddCamera(props: { handle: CamerasHandle; full: boolean; max: number }) {
  const { handle } = props;
  const [id, setId] = useState('');
  const [name, setName] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void handle
      .run('', (relayId) => window.rc.addCamera(relayId, id.trim(), name))
      .then((ok) => {
        if (!ok) return;
        setId('');
        setName('');
      });
  };
  if (props.full) {
    return <div className="m">Mehr als {props.max} Kameras je Server nimmt die App nicht auf.</div>;
  }
  return (
    <form className="camadd" onSubmit={submit} data-testid="camera-add">
      <input
        className="input"
        value={id}
        maxLength={ID_MAX}
        placeholder="Kennung der Kamera"
        aria-label="Kennung der Kamera"
        spellCheck={false}
        data-testid="camera-id-input"
        onChange={(e) => setId(e.target.value)}
      />
      <input
        className="input"
        value={name}
        maxLength={NAME_MAX}
        placeholder="Name (optional)"
        aria-label="Name (optional)"
        data-testid="camera-newname-input"
        onChange={(e) => setName(e.target.value)}
      />
      <button type="submit" className="btn sm pri" disabled={handle.busy || !id.trim()} data-testid="camera-add-save">
        <IconPlus size={14} stroke={1.75} aria-hidden="true" />
        Hinzufügen
      </button>
    </form>
  );
}

/** Liste der Kameras mit Vorschaubild; `onOpen` öffnet die Live-Ansicht */
export function CameraList(props: {
  relayId: string;
  data: CamerasState | undefined;
  handle: CamerasHandle;
  onOpen: (id: string) => void;
}) {
  const { data, handle } = props;
  return (
    <div className="devgroup" data-testid="cameras">
      <div className="ttl">Kameras {data && data.cameras.length > 0 ? <span>{data.cameras.length}</span> : null}</div>
      {!data ? (
        <div className="camgrid" aria-busy="true">
          <div className="panel cam" data-testid="skeleton">
            <Skel w="lg" tall />
            <Skel w="md" />
          </div>
        </div>
      ) : (
        <>
          {data.cameras.length === 0 ? (
            <div className="panel soon camempty" data-testid="cameras-empty">
              <IconVideo size={28} stroke={1.5} aria-hidden="true" />
              <div className="newsrv-title">Noch keine Kamera eingetragen</div>
              <div className="k">
                Kameras werden nicht gekoppelt: Trage die Kennung ein, die die Kamera im Spiel hat
                <br />
                (dieselbe wie an der Computerstation). CCTV und schwenkbare Kameras gehen beide.
              </div>
            </div>
          ) : (
            <div className="camgrid">
              {data.cameras.map((c, i) => (
                <CameraCard
                  key={c.id}
                  relayId={props.relayId}
                  camera={c}
                  index={i}
                  count={data.cameras.length}
                  handle={handle}
                  onOpen={() => props.onOpen(c.id)}
                />
              ))}
            </div>
          )}
          <Notice notice={handle.notice} />
          <AddCamera handle={handle} full={data.cameras.length >= data.max} max={data.max} />
        </>
      )}
    </div>
  );
}
