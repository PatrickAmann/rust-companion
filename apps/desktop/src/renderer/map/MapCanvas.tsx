// Die Karte: Bild mit Ebenen, verschieben und zoomen, eigene Marker und Zonen anlegen, verschieben, bearbeiten, messen.
// Eine kleine eigene Lösung (CSS-Transform fürs Bild, SVG und HTML für die Ebenen) statt Leaflet, siehe RCP-0033.
// Dieselbe Komponente läuft im Hauptfenster und in der Minimap (`compact`).
import {
  IconArrowsMaximize,
  IconCircleDashed,
  IconCurrentLocation,
  IconMapPinPlus,
  IconMinus,
  IconPlus,
  IconRectangle,
  IconRuler2,
} from '@tabler/icons-react';
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';
import type { MapInfo, MapLayers as LayerFlags, MapState, MapTracks, MapViewport } from '../../shared/api.js';
import {
  clampToMap,
  distance,
  gridLabel,
  pixelsPerMeter,
  pixelToWorld,
  worldToPixel,
  type MapGeo,
  type Point,
} from '../../shared/mapgeo.js';
import {
  itemCenter,
  RADIUS_MAX,
  RADIUS_MIN,
  SIDE_MIN,
  type ItemColor,
  type MapItem,
  type MapItemInput,
} from '../../shared/mapitems.js';
import { ItemEditor } from './ItemEditor.js';
import { MapLayers, type ShownItem } from './MapLayers.js';

export type MapTool = 'none' | 'marker' | 'circle' | 'rect' | 'measure';

export interface MapCanvasHandle {
  /** Zentriert auf den Eintrag und öffnet ihn zum Bearbeiten */
  focusItem(id: number): void;
  startTool(tool: MapTool): void;
}

/** Ausschnitt: `s` = Bildschirmpixel je Bildpixel, `tx`/`ty` = Lage der Bildecke oben links im Kasten */
interface View {
  s: number;
  tx: number;
  ty: number;
}

/** Offenes Formular: `orig` ist der Stand beim Öffnen (ungespeicherte Änderungen), `updatedAt` der des Eintrags */
interface Editing {
  id: number | null;
  input: MapItemInput;
  orig: string;
  updatedAt: number | null;
}

/** Ab so vielen Bildschirmpixeln Bewegung ist es ein Ziehen, kein Klick */
const DRAG_PX = 4;
/** Größter Zoom: so viele Bildschirmpixel je Meter */
const ZOOM_MAX_PX_PER_M = 4;
/** Die Ebenen zeichnen den sichtbaren Ausschnitt plus Rand, in Stufen dieser Größe (Bildschirmpixel) */
const WINDOW_STEP = 256;
const POPUP_WIDTH = 264;
// mit der Wahl der Sichtbarkeit (RCP-0054) höher
const POPUP_HEIGHT = 470;
const TOOL_HINTS: Record<Exclude<MapTool, 'none'>, string> = {
  marker: 'Klick auf die Karte setzt einen Marker · Esc bricht ab',
  circle: 'Ziehen zeichnet den Kreis vom Mittelpunkt aus · Esc bricht ab',
  rect: 'Ziehen zeichnet das Rechteck · Esc bricht ab',
  measure: 'Zwei Punkte anklicken misst die Entfernung · Esc beendet',
};

const inputOf = (i: MapItem): MapItemInput => ({
  kind: i.kind,
  name: i.name,
  note: i.note,
  color: i.color,
  icon: i.icon,
  x: i.x,
  y: i.y,
  x2: i.x2,
  y2: i.y2,
  radius: i.radius,
  visibility: i.visibility,
});
const editingOf = (i: MapItem): Editing => {
  const input = inputOf(i);
  return { id: i.id, input, orig: JSON.stringify(input), updatedAt: i.updatedAt };
};

/** Verschiebt einen Eintrag um `d` Meter, soweit er dabei in der Karte bleibt */
export function shifted<T extends Pick<MapItemInput, 'x' | 'y' | 'x2' | 'y2'>>(i: T, d: Point, mapSize: number): T {
  const xs = i.x2 === null ? [i.x] : [i.x, i.x2];
  const ys = i.y2 === null ? [i.y] : [i.y, i.y2];
  const dx = Math.min(mapSize - Math.max(...xs), Math.max(-Math.min(...xs), d.x));
  const dy = Math.min(mapSize - Math.max(...ys), Math.max(-Math.min(...ys), d.y));
  return { ...i, x: i.x + dx, y: i.y + dy, x2: i.x2 === null ? null : i.x2 + dx, y2: i.y2 === null ? null : i.y2 + dy };
}

type Drag =
  | { kind: 'pan'; x: number; y: number; tx: number; ty: number; moved: boolean }
  | {
      kind: 'item';
      id: number;
      x: number;
      y: number;
      start: Point;
      moved: boolean;
      /** Der Eintrag ist im Formular offen: das Ziehen ändert die Angaben dort (Stand beim Anfassen) */
      form?: MapItemInput;
    }
  | { kind: 'draw'; shape: 'circle' | 'rect'; x: number; y: number; a: Point; moved: boolean };

export const MapCanvas = forwardRef<
  MapCanvasHandle,
  {
    state: MapState & { map: MapInfo };
    imageUrl: string | undefined;
    layers: LayerFlags;
    /** Minimap: kleinere Werkzeuge, keine Anzeige unter dem Mauszeiger außer dem Planquadrat */
    compact?: boolean;
    /**
     * Breite links und rechts, die schwebende Felder verdecken (RCP-0064): „ganze Karte“ passt das Bild in die Mitte
     * dazwischen ein
     */
    pad?: number;
    /** Höhe oben, die der schwebende Kopf verdeckt (RCP-0064) */
    padTop?: number;
    /** Ausschnitt beim ersten Zeichnen; ohne Angabe die ganze Karte */
    initialView?: MapViewport | null;
    /** Meldet den Ausschnitt, kurz nachdem ihn der Nutzer (oder das Mitlaufen) geändert hat */
    onView?: (v: MapViewport) => void;
    /** Rückt den Ausschnitt auf den eigenen Spieler, sobald sich dessen Position ändert */
    follow?: boolean;
    /** Liest den Stand neu und liefert ihn */
    reload: () => Promise<MapState | undefined>;
    /** Wege und Todes-Heatmap, wenn die Ebenen an sind (siehe `useTracks`) */
    tracks?: MapTracks;
  }
>(function MapCanvas(props, ref) {
  const { state, layers, compact, reload } = props;
  const pad = props.pad ?? 0;
  const padTop = props.padTop ?? 0;
  const map = state.map;
  const ctx = useMemo(() => ({ relayId: state.relayId ?? '', wipe: map.wipe }), [state.relayId, map.wipe]);
  // nur die Maße: `map` ist bei jedem Abruf ein neues Objekt, die Rechnung soll davon nicht neu anlaufen
  const geo = useMemo(
    (): MapGeo => ({ width: map.width, height: map.height, oceanMargin: map.oceanMargin, mapSize: map.mapSize }),
    [map.width, map.height, map.oceanMargin, map.mapSize],
  );
  const ppm = pixelsPerMeter(geo).x;
  const boxRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number }>();
  const [view, setViewState] = useState<View>();
  const viewRef = useRef<View | undefined>(undefined);
  const sizeRef = useRef<{ w: number; h: number } | undefined>(undefined);
  const [tool, setTool] = useState<MapTool>('none');
  const [editing, setEditing] = useState<Editing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [cursor, setCursor] = useState<Point>();
  const [measure, setMeasure] = useState<Point[]>([]);
  /** Eintrag, der gerade gezogen wird, mit seiner Verschiebung in Metern */
  const [moving, setMoving] = useState<{ id: number; d: Point }>();
  const [draft, setDraft] = useState<{ shape: 'circle' | 'rect'; a: Point; b: Point }>();
  const [loaded, setLoaded] = useState(false);
  const drag = useRef<Drag | undefined>(undefined);
  const lastColor = useRef<ItemColor>('red');

  const fit = useCallback(
    (box: { w: number; h: number }): View => {
      // ist der Kasten schmaler als die Felder, gilt wieder die ganze Breite
      const free = box.w - 2 * pad >= 200 ? box.w - 2 * pad : box.w;
      const top = box.h - padTop >= 200 ? padTop : 0;
      const s = Math.min(free / geo.width, (box.h - top) / geo.height);
      return { s, tx: (box.w - geo.width * s) / 2, ty: top + (box.h - top - geo.height * s) / 2 };
    },
    [geo, pad, padTop],
  );
  const limit = useCallback(
    (v: View, box: { w: number; h: number }): View => {
      const base = fit(box).s;
      const s = Math.min(Math.max(ZOOM_MAX_PX_PER_M / ppm, base * 2), Math.max(base * 0.6, v.s));
      // die Bildmitte des Kastens bleibt über dem Bild
      const tx = Math.min(box.w / 2, Math.max(box.w / 2 - geo.width * s, v.tx));
      const ty = Math.min(box.h / 2, Math.max(box.h / 2 - geo.height * s, v.ty));
      return { s, tx, ty };
    },
    [fit, ppm, geo],
  );
  const setView = useCallback(
    (next: View | ((v: View) => View)) => {
      const box = sizeRef.current;
      const old = viewRef.current;
      if (!box) return;
      const wanted = typeof next === 'function' ? (old ? next(old) : undefined) : next;
      if (!wanted) return;
      const v = limit(wanted, box);
      // gleicher Ausschnitt: nichts neu zeichnen, nichts melden
      if (old && old.s === v.s && old.tx === v.tx && old.ty === v.ty) return;
      viewRef.current = v;
      setViewState(v);
    },
    [limit],
  );
  const centerOn = useCallback(
    (p: Point, minZoom?: number) => {
      const box = sizeRef.current;
      const old = viewRef.current;
      if (!box || !old) return;
      const s = minZoom === undefined ? old.s : Math.max(old.s, minZoom / ppm);
      const px = worldToPixel(geo, p.x, p.y);
      setView({ s, tx: box.w / 2 - px.x * s, ty: box.h / 2 - px.y * s });
    },
    [geo, ppm, setView],
  );

  /** Ausschnitt als Mitte in Spielkoordinaten und Zoom in Bildschirmpixeln je Meter */
  const viewportOf = useCallback(
    (v: View, box: { w: number; h: number }): MapViewport => {
      const c = pixelToWorld(geo, (box.w / 2 - v.tx) / v.s, (box.h / 2 - v.ty) / v.s);
      return { x: Math.round(c.x), y: Math.round(c.y), zoom: Math.round(v.s * ppm * 10_000) / 10_000 };
    },
    [geo, ppm],
  );
  /** Zuletzt gemeldeter Ausschnitt; der erste (gemerkt oder ganze Karte) gilt als gemeldet */
  const reported = useRef<string | undefined>(undefined);

  // Größe des Kastens; der erste Ausschnitt ist der gemerkte oder die ganze Karte
  const initial = useRef(props.initialView);
  useLayoutEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const apply = () => {
      const box = { w: el.clientWidth, h: el.clientHeight };
      if (box.w < 1 || box.h < 1) return;
      const before = sizeRef.current;
      if (before && before.w === box.w && before.h === box.h && viewRef.current) return;
      sizeRef.current = box;
      setSize(box);
      const old = viewRef.current;
      if (!old) {
        const saved = initial.current;
        if (saved && saved.zoom > 0) {
          const s = saved.zoom / ppm;
          const px = worldToPixel(geo, saved.x, saved.y);
          setView({ s, tx: box.w / 2 - px.x * s, ty: box.h / 2 - px.y * s });
        } else setView(fit(box));
        if (viewRef.current) reported.current = JSON.stringify(viewportOf(viewRef.current, box));
      } else if (before) {
        // Fenstergröße geändert: die Mitte bleibt
        setView({ s: old.s, tx: old.tx + (box.w - before.w) / 2, ty: old.ty + (box.h - before.h) / 2 });
      }
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(el);
    return () => observer.disconnect();
  }, [fit, geo, ppm, setView, viewportOf]);

  // Ausschnitt melden, wenn er sich wirklich geändert hat
  const onView = props.onView;
  useEffect(() => {
    if (!onView || !view || !size) return;
    const next = viewportOf(view, size);
    const key = JSON.stringify(next);
    if (key === reported.current) return;
    const timer = setTimeout(() => {
      reported.current = key;
      onView(next);
    }, 400);
    return () => clearTimeout(timer);
  }, [onView, view, size, viewportOf]);

  // Mitlaufen: nur wenn sich die eigene Position ändert (oder es eingeschaltet wird); dazwischen frei verschiebbar
  const me = state.team.find((m) => m.steamId === state.self);
  const meX = me?.x;
  const meY = me?.y;
  const ready = !!view;
  const centerRef = useRef(centerOn);
  const followed = useRef(false);
  useEffect(() => {
    centerRef.current = centerOn;
  }, [centerOn]);
  useEffect(() => {
    if (!props.follow || !ready || meX === undefined || meY === undefined) return;
    centerRef.current({ x: meX, y: meY });
    // das Zentrieren gleich nach dem Öffnen ist kein vom Nutzer geänderter Ausschnitt: nicht melden
    const v = viewRef.current;
    const box = sizeRef.current;
    if (!followed.current && v && box) reported.current = JSON.stringify(viewportOf(v, box));
    followed.current = true;
  }, [props.follow, ready, meX, meY, viewportOf]);

  const zoomAt = useCallback(
    (factor: number, bx: number, by: number) =>
      setView((v) => {
        const box = sizeRef.current!;
        const s = limit({ ...v, s: v.s * factor }, box).s;
        return { s, tx: bx - ((bx - v.tx) * s) / v.s, ty: by - ((by - v.ty) * s) / v.s };
      }),
    [limit, setView],
  );
  const zoomCenter = (factor: number) => size && zoomAt(factor, size.w / 2, size.h / 2);

  // Mausrad: eigener Zuhörer, weil React das Rad passiv anmeldet (die Seite würde mitrollen).
  // Mehrere Schritte innerhalb eines Bilds werden zu einem Zoom zusammengefasst.
  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    let pending: { factor: number; x: number; y: number } | undefined;
    let frame = 0;
    const onWheel = (e: WheelEvent) => {
      if ((e.target as Element).closest('.mappopup')) return;
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const step = Math.exp(-e.deltaY * 0.0015);
      pending = { factor: (pending?.factor ?? 1) * step, x: e.clientX - rect.left, y: e.clientY - rect.top };
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const p = pending;
        pending = undefined;
        if (p) zoomAt(p.factor, p.x, p.y);
      });
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', onWheel);
      cancelAnimationFrame(frame);
    };
  }, [zoomAt]);

  const closeEditor = useCallback(() => {
    setEditing(undefined);
    setError(undefined);
  }, []);

  // Esc: erst ein laufendes Ziehen, dann das Formular, das Zeichnen, das Werkzeug, die Messung
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      const d = drag.current;
      if (d?.kind === 'item' && d.moved) {
        drag.current = undefined;
        setMoving(undefined);
        // im Formular gezogen: zurück auf die Lage beim Anfassen
        const from = d.form;
        if (from) setEditing((ed) => (ed && ed.id === d.id ? { ...ed, input: { ...ed.input, ...posOf(from) } } : ed));
        return;
      }
      if (editing) return closeEditor();
      if (draft) {
        drag.current = undefined;
        return setDraft(undefined);
      }
      if (tool !== 'none') {
        setTool('none');
        return setMeasure([]);
      }
      setMeasure([]);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, draft, tool, closeEditor]);

  /** Spielkoordinaten zu einer Stelle im Fenster */
  const worldAt = (clientX: number, clientY: number): Point | undefined => {
    const el = boxRef.current;
    const v = viewRef.current;
    if (!el || !v) return undefined;
    const rect = el.getBoundingClientRect();
    return pixelToWorld(geo, (clientX - rect.left - v.tx) / v.s, (clientY - rect.top - v.ty) / v.s);
  };
  const inWorld = (p: Point) => p.x >= 0 && p.x <= geo.mapSize && p.y >= 0 && p.y <= geo.mapSize;

  const blank = (kind: MapItemInput['kind'], at: Point): MapItemInput => ({
    kind,
    name: '',
    note: '',
    color: lastColor.current,
    icon: 'pin',
    x: at.x,
    y: at.y,
    x2: null,
    y2: null,
    radius: null,
    // RCP-0054: per Steam am Companion-Server angemeldet ist „Team“ der Standard
    visibility: state.shared ? 'team' : 'own',
  });
  const openDraft = (input: MapItemInput) => {
    setError(undefined);
    setEditing({ id: null, input, orig: JSON.stringify(input), updatedAt: null });
    setTool('none');
  };
  const dirty = !!editing && JSON.stringify(editing.input) !== editing.orig;

  const startTool = (next: MapTool) => {
    closeEditor();
    setDraft(undefined);
    setMeasure([]);
    setTool((t) => (t === next ? 'none' : next));
  };

  useImperativeHandle(ref, () => ({
    startTool,
    focusItem(id) {
      const item = state.items.find((i) => i.id === id);
      if (!item) return;
      centerOn(itemCenter(item), 0.3);
      setTool('none');
      setError(undefined);
      setEditing(editingOf(item));
    },
  }));

  const capture = (e: ReactPointerEvent) => {
    try {
      boxRef.current?.setPointerCapture(e.pointerId);
    } catch {
      // ohne Zeiger-Bindung geht es auch (das Ziehen endet dann am Rand des Kastens)
    }
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const v = viewRef.current;
    if (e.button !== 0 || !v) return;
    const target = (e.target as Element).closest('[data-item]');
    const world = worldAt(e.clientX, e.clientY);
    if (!world) return;
    const base = { x: e.clientX, y: e.clientY, moved: false };
    const itemId = target ? Number(target.getAttribute('data-item')) : NaN;
    if (tool === 'none' && Number.isInteger(itemId)) {
      drag.current = {
        kind: 'item',
        id: itemId,
        start: world,
        form: editing?.id === itemId ? editing.input : undefined,
        ...base,
      };
    } else if (tool === 'circle' || tool === 'rect') {
      if (!inWorld(world)) return;
      drag.current = { kind: 'draw', shape: tool, a: world, ...base };
      setDraft({ shape: tool, a: world, b: world });
    } else {
      drag.current = { kind: 'pan', tx: v.tx, ty: v.ty, ...base };
    }
    capture(e);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const world = worldAt(e.clientX, e.clientY);
    setCursor(world && inWorld(world) ? world : undefined);
    const d = drag.current;
    if (!d || !world) return;
    if (!d.moved && Math.hypot(e.clientX - d.x, e.clientY - d.y) < DRAG_PX) return;
    d.moved = true;
    if (d.kind === 'pan') {
      const v = viewRef.current;
      if (v) setView({ s: v.s, tx: d.tx + e.clientX - d.x, ty: d.ty + e.clientY - d.y });
    } else if (d.kind === 'item') {
      const delta = { x: world.x - d.start.x, y: world.y - d.start.y };
      const from = d.form;
      // im Formular offen: die neue Lage gehört zu den ungespeicherten Angaben dort
      if (from) {
        const to = posOf(shifted(from, delta, geo.mapSize));
        setEditing((ed) => (ed && ed.id === d.id ? { ...ed, input: { ...ed.input, ...to } } : ed));
      } else setMoving({ id: d.id, d: delta });
    } else {
      setDraft({ shape: d.shape, a: d.a, b: clampToMap(world, geo.mapSize) });
    }
  };

  const finishDraw = (d: Extract<Drag, { kind: 'draw' }>, end: Point) => {
    setDraft(undefined);
    const b = clampToMap(end, geo.mapSize);
    if (d.shape === 'circle') {
      const radius = d.moved ? Math.min(RADIUS_MAX, Math.max(RADIUS_MIN, Math.round(distance(d.a, b)))) : 100;
      return openDraft({ ...blank('circle', d.a), radius });
    }
    // ohne Ziehen: ein Quadrat von 200 m um den Klick
    const [p, q] = d.moved
      ? [d.a, b]
      : [
          { x: d.a.x - 100, y: d.a.y - 100 },
          { x: d.a.x + 100, y: d.a.y + 100 },
        ];
    /** Kante von `lo` bis `hi`, mindestens `SIDE_MIN` lang und ganz in der Karte (auch am Rand begonnen) */
    const side = (u: number, v: number): [number, number] => {
      let lo = Math.max(0, Math.min(u, v));
      let hi = Math.min(geo.mapSize, Math.max(u, v));
      if (hi - lo < SIDE_MIN) {
        hi = Math.min(geo.mapSize, lo + SIDE_MIN);
        lo = Math.max(0, hi - SIDE_MIN);
      }
      return [lo, hi];
    };
    const [x, x2] = side(p.x, q.x);
    const [y, y2] = side(p.y, q.y);
    openDraft({ ...blank('rect', { x, y }), x2, y2 });
  };

  const moveItem = (id: number, d: Point) => {
    const item = state.items.find((i) => i.id === id);
    if (!item) return setMoving(undefined);
    // nur lesbare Team-Einträge (RCP-0054) bleiben, wo sie sind
    if (item.team?.readOnly) {
      setError(item.team.readOnly);
      return setMoving(undefined);
    }
    const next = shifted(inputOf(item), d, geo.mapSize);
    window.rc
      .saveMapItem(ctx, id, next, item.updatedAt)
      .then(
        (r) => setError(r.ok ? undefined : r.text),
        () => undefined,
      )
      .then(reload)
      .finally(() => setMoving(undefined));
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    drag.current = undefined;
    if (!d) return;
    const world = worldAt(e.clientX, e.clientY);
    if (d.kind === 'draw') return world ? finishDraw(d, world) : setDraft(undefined);
    if (d.kind === 'item') {
      // im Formular gezogen: die Lage steht schon dort und wird mit „Speichern“ übernommen
      if (d.form) return;
      if (d.moved && world) return moveItem(d.id, { x: world.x - d.start.x, y: world.y - d.start.y });
      setMoving(undefined);
      const item = state.items.find((i) => i.id === d.id);
      // ein anderes Formular mit ungespeicherten Änderungen bleibt offen
      if (item && !dirty) {
        setError(undefined);
        setEditing(editingOf(item));
      }
      return;
    }
    if (d.moved || !world || !inWorld(world)) return;
    if (tool === 'marker') openDraft(blank('marker', world));
    else if (tool === 'measure') setMeasure((m) => (m.length === 1 ? [m[0]!, world] : [world]));
  };

  const onContextMenu = (e: ReactMouseEvent) => {
    e.preventDefault();
    // ungespeicherte Änderungen im offenen Formular gehen nicht durch einen Rechtsklick verloren
    if (dirty) return;
    const world = worldAt(e.clientX, e.clientY);
    // Rechtsklick legt an der Stelle einen Marker an
    if (world && inWorld(world) && !(e.target as Element).closest('[data-item]')) openDraft(blank('marker', world));
  };

  const onDoubleClick = (e: ReactMouseEvent) => {
    const el = boxRef.current;
    if (!el || tool !== 'none' || (e.target as Element).closest('[data-item]')) return;
    const rect = el.getBoundingClientRect();
    zoomAt(e.shiftKey ? 0.5 : 2, e.clientX - rect.left, e.clientY - rect.top);
  };

  const save = () => {
    if (!editing || busy) return;
    const { id } = editing;
    setBusy(true);
    lastColor.current = editing.input.color;
    window.rc
      .saveMapItem(ctx, id, editing.input, editing.updatedAt)
      .then(
        async (r) => {
          const fresh = await reload();
          if (r.ok) return closeEditor();
          // inzwischen anderswo geändert (anderes Fenster): das Formular zeigt den neuen Stand
          const item = r.stale ? fresh?.items.find((i) => i.id === id) : undefined;
          if (item) setEditing(editingOf(item));
          setError(r.text);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setBusy(false));
  };
  const remove = () => {
    if (!editing || editing.id === null || busy) return;
    setBusy(true);
    window.rc
      .deleteMapItem(ctx, editing.id, editing.updatedAt)
      .then(
        async (r) => {
          if (!r.ok) setError(r.text);
          await reload();
          if (r.ok) closeEditor();
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      )
      .finally(() => setBusy(false));
  };

  /** Einträge, wie sie gerade aussehen: mit den Angaben aus dem offenen Formular, der Verschiebung und dem Entwurf */
  const shown = useMemo((): ShownItem[] => {
    const out: ShownItem[] = state.items.map((i) => {
      const extra = { id: i.id, base: i.base, team: i.team };
      if (editing?.id === i.id) return { ...editing.input, ...extra };
      if (moving?.id === i.id) return shifted({ ...inputOf(i), ...extra }, moving.d, geo.mapSize);
      return { ...inputOf(i), ...extra };
    });
    if (editing && editing.id === null) out.push({ ...editing.input, id: null });
    return out;
  }, [state.items, editing, moving, geo.mapSize]);

  const screen = (p: Point): Point => {
    const px = worldToPixel(geo, p.x, p.y);
    return view ? { x: view.tx + px.x * view.s, y: view.ty + px.y * view.s } : { x: 0, y: 0 };
  };

  let popup: CSSProperties | undefined;
  if (editing && view && size) {
    const a = screen(itemCenter(editing.input));
    const right = a.x + 22;
    const left = right + POPUP_WIDTH > size.w - 8 ? a.x - 22 - POPUP_WIDTH : right;
    popup = {
      left: Math.max(8, Math.min(size.w - POPUP_WIDTH - 8, left)),
      top: Math.max(8, Math.min(size.h - POPUP_HEIGHT - 8, a.y - 60)),
      width: Math.min(POPUP_WIDTH, size.w - 16),
      maxHeight: size.h - 16,
    };
  }

  // Fenster der Ebenen: sichtbarer Ausschnitt plus Rand, in Stufen (ändert sich beim Verschieben nur selten)
  const snap = (v: number, up: boolean) =>
    (up ? Math.ceil(v / WINDOW_STEP) + 1 : Math.floor(v / WINDOW_STEP) - 1) * WINDOW_STEP;
  const win =
    view && size
      ? {
          x0: snap(-view.tx, false),
          y0: snap(-view.ty, false),
          x1: snap(size.w - view.tx, true),
          y1: snap(size.h - view.ty, true),
        }
      : undefined;

  const rubber = measure.length === 1 && cursor ? [measure[0]!, cursor] : measure.length === 2 ? measure : undefined;
  const meters = rubber ? distance(rubber[0]!, rubber[1]!) : undefined;
  const editCenter = editing ? itemCenter(editing.input) : undefined;
  const editGrid = editCenter ? gridLabel(editCenter.x, editCenter.y, geo.mapSize) : undefined;

  const toolButton = (id: Exclude<MapTool, 'none'>, label: string, Glyph: typeof IconPlus) => (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={tool === id}
      className={tool === id ? 'on' : undefined}
      data-testid={`map-tool-${id}`}
      onClick={() => startTool(id)}
    >
      <Glyph size={compact ? 15 : 17} stroke={1.75} aria-hidden="true" />
    </button>
  );

  return (
    <div
      ref={boxRef}
      className={`mapbox${compact ? ' compact' : ''}${tool !== 'none' ? ' adding' : ''}`}
      data-testid="map-box"
      data-zoom={view ? (view.s * ppm).toFixed(4) : undefined}
      data-pan={view ? `${Math.round(view.tx)},${Math.round(view.ty)}` : undefined}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => {
        drag.current = undefined;
        setDraft(undefined);
        setMoving(undefined);
      }}
      onPointerLeave={() => setCursor(undefined)}
      onContextMenu={onContextMenu}
      onDoubleClick={onDoubleClick}
    >
      {view && win ? (
        <div className="mapmove" style={{ transform: `translate(${view.tx}px, ${view.ty}px)` }}>
          {props.imageUrl ? (
            <img
              src={props.imageUrl}
              alt=""
              draggable={false}
              width={geo.width}
              height={geo.height}
              style={{ transform: `scale(${view.s})` }}
              data-testid="map-image"
              data-loaded={loaded}
              onLoad={() => setLoaded(true)}
            />
          ) : null}
          <MapLayers
            geo={geo}
            monuments={map.monuments}
            s={view.s}
            x0={win.x0}
            y0={win.y0}
            x1={win.x1}
            y1={win.y1}
            layers={layers}
            team={state.team}
            deaths={state.deaths}
            markers={state.markers}
            items={shown}
            self={state.self}
            activeId={editing ? editing.id : undefined}
            tracks={props.tracks?.tracks}
            heat={props.tracks?.heat}
          />
        </div>
      ) : null}
      {view && size && (draft || rubber) ? (
        <svg className="mapdraw" width={size.w} height={size.h} aria-hidden="true">
          {draft?.shape === 'circle' ? (
            <circle
              cx={screen(draft.a).x}
              cy={screen(draft.a).y}
              r={Math.min(RADIUS_MAX, distance(draft.a, draft.b)) * ppm * view.s}
            />
          ) : draft ? (
            <rect
              x={Math.min(screen(draft.a).x, screen(draft.b).x)}
              y={Math.min(screen(draft.a).y, screen(draft.b).y)}
              width={Math.abs(screen(draft.a).x - screen(draft.b).x)}
              height={Math.abs(screen(draft.a).y - screen(draft.b).y)}
            />
          ) : null}
          {rubber ? (
            <g className="measure" data-testid="map-measure">
              <line
                x1={screen(rubber[0]!).x}
                y1={screen(rubber[0]!).y}
                x2={screen(rubber[1]!).x}
                y2={screen(rubber[1]!).y}
              />
              <circle cx={screen(rubber[0]!).x} cy={screen(rubber[0]!).y} r={4} />
              <circle cx={screen(rubber[1]!).x} cy={screen(rubber[1]!).y} r={4} />
            </g>
          ) : null}
        </svg>
      ) : null}
      {!props.imageUrl || !loaded ? (
        <div className="maploading" data-testid="skeleton">
          Kartenbild wird geladen …
        </div>
      ) : null}
      <div
        className="maptools"
        onPointerDown={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onContextMenu={(e) => e.stopPropagation()}
      >
        {toolButton('marker', 'Marker setzen', IconMapPinPlus)}
        {toolButton('circle', 'Zone als Kreis zeichnen', IconCircleDashed)}
        {toolButton('rect', 'Zone als Rechteck zeichnen', IconRectangle)}
        {toolButton('measure', 'Entfernung messen', IconRuler2)}
        <span className="gap" />
        <button
          type="button"
          title="Vergrößern"
          aria-label="Vergrößern"
          data-testid="map-zoom-in"
          onClick={() => zoomCenter(1.6)}
        >
          <IconPlus size={compact ? 15 : 17} stroke={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Verkleinern"
          aria-label="Verkleinern"
          data-testid="map-zoom-out"
          onClick={() => zoomCenter(1 / 1.6)}
        >
          <IconMinus size={compact ? 15 : 17} stroke={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          title="Ganze Karte"
          aria-label="Ganze Karte"
          data-testid="map-fit"
          onClick={() => size && setView(fit(size))}
        >
          <IconArrowsMaximize size={compact ? 15 : 17} stroke={1.75} aria-hidden="true" />
        </button>
        <button
          type="button"
          title={me ? 'Auf mich zentrieren' : 'Eigene Position unbekannt'}
          aria-label="Auf mich zentrieren"
          data-testid="map-center-me"
          disabled={!me}
          onClick={() => me && centerOn(me, 0.3)}
        >
          <IconCurrentLocation size={compact ? 15 : 17} stroke={1.75} aria-hidden="true" />
        </button>
      </div>
      {tool !== 'none' ? (
        <div className="addhint" data-testid="map-hint">
          {TOOL_HINTS[tool]}
        </div>
      ) : null}
      <div className="mapread" data-testid="map-readout">
        {meters !== undefined ? <b>{Math.round(meters)} m</b> : null}
        {cursor ? (
          <span>
            {gridLabel(cursor.x, cursor.y, geo.mapSize) ?? '–'}
            {compact ? '' : ` · x ${Math.round(cursor.x)} · y ${Math.round(cursor.y)}`}
          </span>
        ) : meters === undefined ? (
          <span className="idle">Planquadrat unter dem Mauszeiger</span>
        ) : null}
      </div>
      {error && !editing ? (
        <div className="maperror" role="alert" data-testid="map-error">
          {error}
        </div>
      ) : null}
      {editing && popup ? (
        <ItemEditor
          key={`${editing.id ?? 'draft'}:${editing.updatedAt ?? 0}`}
          id={editing.id}
          input={editing.input}
          grid={editGrid ?? null}
          mapSize={geo.mapSize}
          style={popup}
          busy={busy}
          error={error}
          onChange={(input) => setEditing({ ...editing, input })}
          onSave={save}
          onDelete={remove}
          onClose={closeEditor}
          teamAvailable={state.shared !== null}
          team={editing.id === null ? undefined : state.items.find((i) => i.id === editing.id)?.team}
        />
      ) : null}
    </div>
  );
});

/** Nur die Lage eines Eintrags */
function posOf(i: Pick<MapItemInput, 'x' | 'y' | 'x2' | 'y2'>): Pick<MapItemInput, 'x' | 'y' | 'x2' | 'y2'> {
  return { x: i.x, y: i.y, x2: i.x2, y2: i.y2 };
}
