// Kameras des aktiven Servers in der Oberfläche (RCP-0036): Liste, Vorschaubilder, Live-Bild und Steuerung.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import type { ActionResult, CameraImage, CameraLive, CameraRays, CamerasState } from '../shared/api.js';
import {
  CAMERA_MATERIALS,
  findPlayers,
  metresOf,
  metresText,
  paintClear,
  paintOriginal,
  probeAt,
  validField,
  type CameraViewMode,
  type ClearState,
  type Painted,
} from '../shared/camera-paint.js';
import type { Notice } from './ui.js';
import { onChangedReload } from './changed.js';

const LIST_POLL_MS = 5_000;
/** Takt, in dem die Live-Ansicht nach dem neuesten Bild fragt (höchstens 10 Bilder je Sekunde) */
const FRAME_MS = 100;
/** Eingaben sammeln und höchstens so oft senden (der Hauptprozess drosselt ebenfalls) */
const INPUT_MS = 200;
/** Schritt eines Pfeils und Mausbewegung je gezogenem Bildschirmpixel, in Einheiten von Rust+ */
export const PAN_STEP = 2;
const DRAG_SCALE = 0.1;

const lastCameras = new Map<string, CamerasState>();

/** Zeichnet RGBA-Bytes in die Zeichenfläche; ihre Größe ist die des Rohbilds, das Skalieren macht das Layout */
export function drawImage(canvas: HTMLCanvasElement | null, image: CameraImage): void {
  if (!canvas) return;
  if (canvas.width !== image.width) canvas.width = image.width;
  if (canvas.height !== image.height) canvas.height = image.height;
  const pixels = new Uint8ClampedArray(image.width * image.height * 4);
  pixels.set(image.data.subarray(0, pixels.length));
  canvas.getContext('2d')?.putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
}

/** Zeichnet ein fertig gerechnetes Bild (RCP-0049) in die Zeichenfläche; ihre Größe ist die des Bildes */
function drawPainted(canvas: HTMLCanvasElement | null, image: Painted): void {
  if (!canvas) return;
  if (canvas.width !== image.width) canvas.width = image.width;
  if (canvas.height !== image.height) canvas.height = image.height;
  // ohne Kopie: das Feld gehört nur diesem Bild
  const pixels = new Uint8ClampedArray(image.rgba.buffer as ArrayBuffer, image.rgba.byteOffset, image.rgba.length);
  canvas.getContext('2d')?.putImageData(new ImageData(pixels, image.width, image.height), 0, 0);
}

/** Ein Spieler im Bild: Lage als Anteil des Bildes (0 bis 1) und Entfernung in Worten (leer ohne Reichweite) */
export interface PlayerMark {
  left: number;
  top: number;
  width: number;
  height: number;
  text: string;
}

/** Was die Darstellung „Klar“ zusätzlich zum Bild weiß */
export interface LiveScene {
  /** Maße des Kamerabilds (Bildpunkte der Kamera) */
  width: number;
  height: number;
  players: PlayerMark[];
  /** Spanne der Tiefe, auf die das Bild abgestimmt ist, in Worten; leer ohne Reichweite */
  depth: string;
  /** Tageslicht des Bildes (0 Nacht bis 1 Tag), für die Farbe des Himmels in der Legende */
  day: number;
}

/**
 * Zeichnet die Strahlen in der gewählten Darstellung und liest für „Klar“ die Spieler aus. Namen kennt das Bild
 * nicht; gemeldet werden nur Lage und Entfernung.
 */
function render(
  canvas: HTMLCanvasElement | null,
  rays: CameraRays,
  view: CameraViewMode,
  state: ClearState | undefined,
): LiveScene {
  const scene: LiveScene = { width: rays.width, height: rays.height, players: [], depth: '', day: rays.day ?? 1 };
  if (view === 'original') {
    drawPainted(canvas, paintOriginal(rays));
    return scene;
  }
  const painted = paintClear(rays, { day: rays.day, state });
  drawPainted(canvas, painted);
  const near = metresOf(painted.nearSteps, rays.far);
  const far = metresOf(painted.farSteps, rays.far);
  if (near !== null && far !== null) scene.depth = `${metresText(near)} bis ${metresText(far)}`;
  scene.players = findPlayers(rays).map((b) => {
    const metres = metresOf(b.steps, rays.far);
    return {
      left: b.x / rays.width,
      top: b.y / rays.height,
      width: b.width / rays.width,
      height: b.height / rays.height,
      text: metres === null ? '' : metresText(metres),
    };
  });
  return scene;
}

export interface CamerasHandle {
  data: CamerasState | undefined;
  error: string | undefined;
  notice: Notice | undefined;
  busy: boolean;
  /** Führt eine Änderung aus und lädt die Liste neu; `label` steht vor der Meldung */
  run: (label: string, action: (relayId: string) => Promise<ActionResult>) => Promise<boolean>;
}

/** Liest die Kameras des Servers `relayId`, bei `rc:changed` und alle 5 s */
export function useCameras(relayId: string | undefined): CamerasHandle {
  const [data, setData] = useState<CamerasState | undefined>(() =>
    relayId === undefined ? undefined : lastCameras.get(relayId),
  );
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      window.rc.cameras().then(
        (d) => {
          if ((d.relayId ?? undefined) !== relayId) return;
          if (d.relayId !== null) lastCameras.set(d.relayId, d);
          setData(d);
          setError(undefined);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [relayId],
  );

  useEffect(() => {
    let alive = true;
    const guarded = () => void (alive && load());
    guarded();
    const off = onChangedReload(() => (alive ? load() : undefined));
    const timer = setInterval(guarded, LIST_POLL_MS);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [load]);

  const run: CamerasHandle['run'] = async (label, action) => {
    if (relayId === undefined) return false;
    setNotice(undefined);
    setBusy(true);
    let ok = false;
    try {
      const result = await action(relayId);
      ok = result.ok;
      if (result.text) setNotice({ ok: result.ok, text: label ? `${label}: ${result.text}` : result.text });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setBusy(false);
      await load();
    }
    return ok;
  };

  return { data, error, notice, busy, run };
}

/** Letztes Vorschaubild einer Kamera; `undefined`, solange es geladen wird, `null` ohne Bild */
export function useThumb(
  relayId: string,
  id: string,
  thumbAt: number | null,
  canvas: RefObject<HTMLCanvasElement | null>,
): boolean | undefined {
  const [has, setHas] = useState<boolean | undefined>(thumbAt === null ? false : undefined);
  useEffect(() => {
    if (thumbAt === null) return setHas(false);
    let alive = true;
    window.rc.cameraThumb(relayId, id).then(
      (image) => {
        if (!alive) return;
        if (image) drawImage(canvas.current, image);
        setHas(!!image);
      },
      () => alive && setHas(false),
    );
    return () => {
      alive = false;
    };
  }, [relayId, id, thumbAt, canvas]);
  return has;
}

/** Stand der Live-Ansicht ohne Bild; `lastAt` ist der Stand beim letzten Wechsel des Zustands */
export type LiveStatus = Pick<CameraLive, 'state' | 'text' | 'lastAt' | 'control' | 'note' | 'players'>;

export interface LiveHandle {
  /** `undefined`, bis der Hauptprozess zum ersten Mal geantwortet hat */
  status: LiveStatus | undefined;
  /** Es ist schon ein Bild gezeichnet */
  hasImage: boolean;
  /** Die Ansicht wurde von außen beendet (Kamera entfernt, anderes Fenster zeigt eine Kamera) */
  ended: boolean;
  /** Schwenkt um die Mausbewegung (gesammelt, höchstens 5 Meldungen je Sekunde) */
  pan: (dx: number, dy: number) => void;
  /** Schwenkt um gezogene Bildschirmpixel */
  drag: (px: number, py: number) => void;
  /** Maße, Spieler und Tiefe des gezeigten Bildes (RCP-0049); `undefined` ohne Bild */
  scene: LiveScene | undefined;
  /** Was an der Stelle (Anteile des Bildes, 0 bis 1) liegt, in Worten: Entfernung und Material; leer ohne Bild */
  probe: (fx: number, fy: number) => string;
}

/**
 * Zeigt die Kamera `id` live in `canvas`: meldet die Ansicht an, fragt in kurzem Takt nach dem neuesten Bild
 * (nie mehr als eine offene Frage; ist das Fenster nicht sichtbar, gar nicht) und meldet sie beim Verlassen ab.
 */
export function useCameraLive(
  relayId: string | undefined,
  id: string | undefined,
  canvas: RefObject<HTMLCanvasElement | null>,
  view: CameraViewMode = 'klar',
): LiveHandle {
  const [scene, setScene] = useState<LiveScene>();
  /** Letzte Strahlen und die geglättete Tiefenspanne dieser Ansicht */
  const last = useRef<CameraRays | undefined>(undefined);
  const range = useRef<ClearState | undefined>(undefined);
  const viewRef = useRef(view);
  const sceneKey = useRef('');
  const show = useCallback(
    (rays: CameraRays, smooth: boolean) => {
      if (!smooth) range.current = undefined;
      range.current ??= { near: Number.NaN, far: Number.NaN };
      const next = render(canvas.current, rays, viewRef.current, range.current);
      const key = JSON.stringify(next);
      if (key === sceneKey.current) return;
      sceneKey.current = key;
      setScene(next);
    },
    [canvas],
  );
  // Wechsel der Darstellung: das vorhandene Bild sofort neu zeichnen
  useEffect(() => {
    viewRef.current = view;
    if (last.current) show(last.current, false);
  }, [view, show]);
  const [status, setStatus] = useState<LiveStatus>();
  const [hasImage, setHasImage] = useState(false);
  const [ended, setEnded] = useState(false);
  const pending = useRef({ dx: 0, dy: 0 });

  useEffect(() => {
    setStatus(undefined);
    setHasImage(false);
    setEnded(false);
    pending.current = { dx: 0, dy: 0 };
    last.current = undefined;
    range.current = undefined;
    sceneKey.current = '';
    setScene(undefined);
    if (relayId === undefined || id === undefined) return;
    let alive = true;
    let since = 0;
    let asking = false;
    let opened = false;
    let key = '';
    void window.rc.openCamera(relayId, id).then(
      (r) => {
        opened = true;
        if (alive && !r.ok) setEnded(true);
      },
      () => alive && setEnded(true),
    );
    const pull = async () => {
      if (!alive || asking || !opened || document.visibilityState !== 'visible') return;
      asking = true;
      try {
        const f = await window.rc.cameraFrame(since, viewRef.current);
        if (!alive) return;
        if (f.id !== id) return setEnded(true);
        // die Strahlen kommen vom Hauptprozess; was nicht zu den Maßen passt, wird nicht gezeichnet
        if (f.rays && validField(f.rays)) {
          since = f.seq;
          const first = last.current === undefined;
          last.current = f.rays;
          show(f.rays, !first);
          setHasImage(true);
        }
        const next = `${f.state}|${f.text}|${f.control.pan}|${f.note ?? ''}|${f.players}`;
        if (next !== key) {
          key = next;
          setStatus({
            state: f.state,
            text: f.text,
            lastAt: f.lastAt,
            control: f.control,
            note: f.note,
            players: f.players,
          });
        }
      } catch {
        // die nächste Frage folgt gleich
      } finally {
        asking = false;
      }
    };
    const frames = setInterval(() => void pull(), FRAME_MS);
    const inputs = setInterval(() => {
      const { dx, dy } = pending.current;
      if (dx === 0 && dy === 0) return;
      pending.current = { dx: 0, dy: 0 };
      void window.rc.cameraInput(Math.max(-100, Math.min(100, dx)), Math.max(-100, Math.min(100, dy))).catch(() => {});
    }, INPUT_MS);
    return () => {
      alive = false;
      clearInterval(frames);
      clearInterval(inputs);
      void window.rc.closeCamera().catch(() => {});
    };
  }, [relayId, id, canvas, show]);

  const probe = useCallback((fx: number, fy: number): string => {
    const rays = last.current;
    if (!rays) return '';
    const hit = probeAt(rays, Math.floor(fx * rays.width), Math.floor(fy * rays.height));
    if (!hit) return '';
    if (hit.sky) return 'Himmel';
    const metres = metresOf(hit.steps, rays.far);
    const label = CAMERA_MATERIALS[hit.material]?.label ?? '';
    return metres === null ? label : `${metresText(metres)} · ${label}`;
  }, []);

  const pan = useCallback((dx: number, dy: number) => {
    pending.current = { dx: pending.current.dx + dx, dy: pending.current.dy + dy };
  }, []);
  const drag = useCallback((px: number, py: number) => pan(px * DRAG_SCALE, -py * DRAG_SCALE), [pan]);
  return { status, hasImage, ended, pan, drag, scene, probe };
}
