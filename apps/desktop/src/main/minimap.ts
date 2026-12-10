// Minimap: ein zweites, normales Fenster mit derselben Karte. Hier steht, was sich die App dazu merkt (offen, Lage,
// Größe, Deckkraft, Ebenen, Ausschnitt, Mitlaufen) und wann das Fenster auf- und zugeht; das Fenster selbst baut
// der Hauptprozess (`index.ts`). Grenze Easy Anti-Cheat: ein gewöhnliches Fenster mit Rahmen, nie über dem Spiel
// festgehalten, nie durchklickbar oder durchsichtig (siehe RCP-0034, Test über den Quelltext).
import type { MapLayers, MapViewport, MinimapState } from '../shared/api.js';
import { cleanLayers, DEFAULT_LAYERS } from './map.js';
import type { Store } from './settings.js';

export const OPACITY_MIN = 0.4;
export const MINIMAP_MIN_WIDTH = 320;
export const MINIMAP_MIN_HEIGHT = 300;
const DEFAULT_WIDTH = 460;
const DEFAULT_HEIGHT = 500;
/** Abstand zum Rand des Bildschirms beim ersten Öffnen und nach dem Zurückholen */
const INSET = 24;
/** So viel des Fensters muss auf einem Bildschirm liegen, damit es als erreichbar gilt (Titelleiste greifbar) */
const VISIBLE_WIDTH = 120;
const VISIBLE_HEIGHT = 60;
/** Windows legt die Oberkante eines Fensters teils knapp über die Arbeitsfläche: so viel darüber gilt noch */
const TOP_TOLERANCE = 30;
const PREFS_KEY = 'desktopMinimap';

export interface Bounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MinimapPrefs {
  /** War die Minimap zuletzt offen? Dann öffnet der Start sie wieder */
  open: boolean;
  /** Lage und Größe des Fensters (Bildschirmkoordinaten, damit auch der Monitor); `null`: noch nie geöffnet */
  bounds: Bounds | null;
  /** Fenster-Deckkraft, 0,4 bis 1 */
  opacity: number;
  /** Ausschnitt folgt dem eigenen Spieler */
  follow: boolean;
  layers: MapLayers;
  view: MapViewport | null;
  /** Zählt jedes „Zurücksetzen“ (die offene Minimap zeigt danach wieder die ganze Karte) */
  resets: number;
}

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function cleanBounds(raw: unknown): Bounds | null {
  if (!raw || typeof raw !== 'object') return null;
  const b = raw as Record<string, unknown>;
  if (!finite(b.x) || !finite(b.y) || !finite(b.width) || !finite(b.height)) return null;
  if (b.width < 1 || b.height < 1 || Math.abs(b.x) > 100_000 || Math.abs(b.y) > 100_000) return null;
  return { x: Math.round(b.x), y: Math.round(b.y), width: Math.round(b.width), height: Math.round(b.height) };
}

function cleanView(raw: unknown): MapViewport | null {
  if (!raw || typeof raw !== 'object') return null;
  const v = raw as Record<string, unknown>;
  if (!finite(v.x) || !finite(v.y) || !finite(v.zoom)) return null;
  if (v.zoom <= 0 || v.zoom > 100 || Math.abs(v.x) > 100_000 || Math.abs(v.y) > 100_000) return null;
  return { x: v.x, y: v.y, zoom: v.zoom };
}

const clampOpacity = (v: number) => Math.round(Math.min(1, Math.max(OPACITY_MIN, v)) * 100) / 100;

/** Liest gemerkte Angaben; alles Unbekannte oder Unbrauchbare fällt auf den Standard zurück */
export function cleanPrefs(raw: unknown): MinimapPrefs {
  const r = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return {
    open: r.open === true,
    bounds: cleanBounds(r.bounds),
    opacity: finite(r.opacity) ? clampOpacity(r.opacity) : 1,
    follow: r.follow === true,
    layers: { ...DEFAULT_LAYERS, ...cleanLayers(r.layers) },
    view: cleanView(r.view),
    resets: finite(r.resets) && r.resets >= 0 ? Math.floor(r.resets) % 1_000_000 : 0,
  };
}

/**
 * Lage des Fensters beim Öffnen: die gemerkte, wenn davon genug auf einem der Bildschirme liegt; sonst (Monitor
 * abgezogen, noch nie geöffnet) oben rechts auf dem Hauptbildschirm. `displays` sind die Arbeitsflächen.
 */
export function placeWindow(saved: Bounds | null, displays: Bounds[], primary: Bounds): Bounds {
  const fits = (b: Bounds, d: Bounds) =>
    Math.min(b.x + b.width, d.x + d.width) - Math.max(b.x, d.x) >= Math.min(VISIBLE_WIDTH, b.width) &&
    // die Oberkante (Titelleiste) muss auf dem Bildschirm liegen
    b.y >= d.y - TOP_TOLERANCE &&
    b.y <= d.y + d.height - VISIBLE_HEIGHT;
  const size = (want: number, min: number, max: number) => Math.max(Math.min(min, max), Math.min(want, max));
  if (saved) {
    const home = displays.find((d) => fits(saved, d));
    if (home) {
      return {
        x: saved.x,
        y: saved.y,
        width: size(saved.width, MINIMAP_MIN_WIDTH, home.width),
        height: size(saved.height, MINIMAP_MIN_HEIGHT, home.height),
      };
    }
  }
  const width = size(saved?.width ?? DEFAULT_WIDTH, MINIMAP_MIN_WIDTH, primary.width);
  const height = size(saved?.height ?? DEFAULT_HEIGHT, MINIMAP_MIN_HEIGHT, primary.height);
  return {
    x: Math.max(primary.x, primary.x + primary.width - width - INSET),
    y: Math.min(primary.y + INSET, Math.max(primary.y, primary.y + primary.height - height)),
    width,
    height,
  };
}

/** Was die Steuerung vom Fenster braucht (der Hauptprozess setzt es mit einem `BrowserWindow` um) */
export interface MinimapWindowPort {
  isOpen(): boolean;
  open(bounds: Bounds, opacity: number): void;
  close(): void;
  setOpacity(opacity: number): void;
  setBounds(bounds: Bounds): void;
  /** Arbeitsflächen aller Bildschirme und die des Hauptbildschirms */
  displays(): { all: Bounds[]; primary: Bounds };
  /** Wirkt die Fenster-Deckkraft auf dieser Plattform? */
  opacitySupported: boolean;
}

export interface Minimap {
  /** Start der App: öffnet die Minimap wieder, wenn sie beim Beenden offen war */
  start(): void;
  state(): MinimapState;
  /** Änderung aus der Oberfläche (ungeprüft): öffnen/schließen, Deckkraft, Mitlaufen, Ebenen, Ausschnitt */
  set(patch: unknown): MinimapState;
  /** Holt das Fenster in Standardgröße auf den Hauptbildschirm zurück */
  reset(): MinimapState;
  /** Das Fenster wurde verschoben oder in der Größe geändert */
  moved(bounds: Bounds): void;
  /** Der Nutzer hat das Fenster der Minimap geschlossen (nicht: die App wird beendet) */
  closedByUser(): void;
}

export function createMinimap(opts: { store: Store; window: MinimapWindowPort; onChange: () => void }): Minimap {
  const { store, window: win, onChange } = opts;
  const prefs = () => cleanPrefs(store.read<unknown>(PREFS_KEY, {}));
  const save = (next: MinimapPrefs) => store.write(PREFS_KEY, next);
  const state = (): MinimapState => {
    const p = prefs();
    return {
      open: win.isOpen(),
      opacity: p.opacity,
      opacitySupported: win.opacitySupported,
      follow: p.follow,
      layers: p.layers,
      view: p.view,
      resets: p.resets,
    };
  };
  function show(p: MinimapPrefs): void {
    if (win.isOpen()) return;
    const d = win.displays();
    win.open(placeWindow(p.bounds, d.all, d.primary), p.opacity);
  }

  return {
    state,
    start() {
      const p = prefs();
      if (p.open) show(p);
    },
    set(patch) {
      const r = patch && typeof patch === 'object' ? (patch as Record<string, unknown>) : {};
      const p = prefs();
      const next: MinimapPrefs = { ...p };
      let visible = false;
      if (typeof r.open === 'boolean') {
        next.open = r.open;
        visible ||= r.open !== win.isOpen();
      }
      if (finite(r.opacity) && clampOpacity(r.opacity) !== p.opacity) {
        next.opacity = clampOpacity(r.opacity);
        visible = true;
      }
      if (typeof r.follow === 'boolean' && r.follow !== p.follow) {
        next.follow = r.follow;
        visible = true;
      }
      const layers = cleanLayers(r.layers);
      if (Object.keys(layers).length > 0) {
        next.layers = { ...p.layers, ...layers };
        visible = true;
      }
      // der Ausschnitt ändert sich laufend beim Verschieben: merken, aber nicht an die Fenster melden
      const view = r.view === undefined ? undefined : cleanView(r.view);
      if (view) next.view = view;
      // nichts geändert: nichts schreiben
      if (JSON.stringify(next) !== JSON.stringify(p)) save(next);
      if (next.opacity !== p.opacity && win.isOpen()) win.setOpacity(next.opacity);
      if (typeof r.open === 'boolean') {
        if (r.open) show(next);
        else if (win.isOpen()) win.close();
      }
      if (visible) onChange();
      return state();
    },
    reset() {
      const p = prefs();
      const d = win.displays();
      const bounds = placeWindow(null, d.all, d.primary);
      // der Zähler lässt die offene Minimap neu mit der ganzen Karte beginnen (sonst meldete sie den alten Ausschnitt wieder)
      save({ ...p, bounds, view: null, resets: p.resets + 1 });
      if (win.isOpen()) win.setBounds(bounds);
      onChange();
      return state();
    },
    moved(bounds) {
      const clean = cleanBounds(bounds);
      if (clean) save({ ...prefs(), bounds: clean });
    },
    closedByUser() {
      save({ ...prefs(), open: false });
      onChange();
    },
  };
}
