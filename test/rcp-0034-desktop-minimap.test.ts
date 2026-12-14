// RCP-0034: Minimap als eigenes Fenster (gemerkter Zustand, Lage auf den Bildschirmen, Brücke, Grenze Easy Anti-Cheat).
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { registerBridge } from '../apps/desktop/src/main/bridge.js';
import { DEFAULT_LAYERS } from '../apps/desktop/src/main/map.js';
import {
  cleanPrefs,
  createMinimap,
  MINIMAP_MIN_HEIGHT,
  MINIMAP_MIN_WIDTH,
  OPACITY_MIN,
  placeWindow,
  type Bounds,
} from '../apps/desktop/src/main/minimap.js';
import { createStore } from '../apps/desktop/src/main/settings.js';
import { CHANNELS } from '../apps/desktop/src/shared/api.js';
import { openDb } from '../packages/core/src/db/index.js';

const root = path.resolve(import.meta.dirname, '..');
const PRIMARY: Bounds = { x: 0, y: 0, width: 1920, height: 1040 };
const SECOND: Bounds = { x: 1920, y: 0, width: 2560, height: 1400 };

function setup(db = openDb(':memory:'), displays = { all: [PRIMARY, SECOND], primary: PRIMARY }) {
  const win = {
    openWith: undefined as { bounds: Bounds; opacity: number } | undefined,
    calls: [] as string[],
  };
  let changes = 0;
  const minimap = createMinimap({
    store: createStore(db),
    onChange: () => void changes++,
    window: {
      isOpen: () => win.openWith !== undefined,
      open: (bounds, opacity) => {
        win.openWith = { bounds, opacity };
        win.calls.push('open');
      },
      close: () => {
        win.openWith = undefined;
        win.calls.push('close');
      },
      setOpacity: (opacity) => {
        win.openWith!.opacity = opacity;
        win.calls.push(`opacity ${opacity}`);
      },
      setBounds: (bounds) => {
        win.openWith!.bounds = bounds;
        win.calls.push('bounds');
      },
      displays: () => displays,
      opacitySupported: true,
    },
  });
  return { minimap, win, db, changes: () => changes };
}

describe('RCP-0034 Lage des Fensters', () => {
  it('[AK Lage] die gemerkte Lage gilt, solange genug davon auf einem Bildschirm liegt', () => {
    const onSecond = { x: 2400, y: 200, width: 500, height: 520 };
    expect(placeWindow(onSecond, [PRIMARY, SECOND], PRIMARY)).toEqual(onSecond);
    // halb über den Rand hinaus ist in Ordnung
    const half = { x: -200, y: 300, width: 500, height: 520 };
    expect(placeWindow(half, [PRIMARY], PRIMARY)).toEqual(half);
  });

  it('[AK Lage] außerhalb aller Bildschirme (Monitor abgezogen): zurück auf den Hauptbildschirm, Größe bleibt', () => {
    const onSecond = { x: 2400, y: 200, width: 500, height: 520 };
    const back = placeWindow(onSecond, [PRIMARY], PRIMARY);
    expect(back).toEqual({ x: 1920 - 500 - 24, y: 24, width: 500, height: 520 });
    // Titelleiste über dem oberen Rand oder unter dem unteren: ebenfalls zurückholen
    expect(placeWindow({ x: 100, y: -300, width: 500, height: 520 }, [PRIMARY], PRIMARY).y).toBe(24);
    expect(placeWindow({ x: 100, y: 1030, width: 500, height: 520 }, [PRIMARY], PRIMARY).y).toBe(24);
    // nur ein schmaler Streifen ragt herein
    expect(placeWindow({ x: 1900, y: 100, width: 500, height: 520 }, [PRIMARY], PRIMARY).x).toBe(1920 - 500 - 24);
  });

  it('[N5, fehlende Tests] Oberkante knapp über der Arbeitsfläche, Monitor links, riesige Maße, keine Bildschirme', () => {
    // Windows legt die Oberkante teils ein paar Pixel über die Arbeitsfläche: das Fenster bleibt, wo es war
    const high = { x: 300, y: -8, width: 500, height: 520 };
    expect(placeWindow(high, [PRIMARY], PRIMARY)).toEqual(high);
    expect(placeWindow({ ...high, y: -30 }, [PRIMARY], PRIMARY).y).toBe(-30);
    expect(placeWindow({ ...high, y: -31 }, [PRIMARY], PRIMARY).y).toBe(24);
    // zweiter Monitor links vom Hauptbildschirm (negative Koordinaten)
    const left: Bounds = { x: -1920, y: 0, width: 1920, height: 1040 };
    const onLeft = { x: -1500, y: 100, width: 500, height: 520 };
    expect(placeWindow(onLeft, [PRIMARY, left], PRIMARY)).toEqual(onLeft);
    expect(placeWindow(onLeft, [PRIMARY], PRIMARY).x).toBe(1920 - 500 - 24);
    // Maße weit jenseits des Bildschirms werden auf ihn begrenzt
    const huge = placeWindow({ x: 100, y: 100, width: 1e9, height: 1e9 }, [PRIMARY], PRIMARY);
    expect(huge).toEqual({ x: 100, y: 100, width: 1920, height: 1040 });
    // keine Bildschirme gemeldet: der Hauptbildschirm gilt
    expect(placeWindow(onLeft, [], PRIMARY)).toEqual({ x: 1920 - 500 - 24, y: 24, width: 500, height: 520 });
    expect(placeWindow(null, [], PRIMARY).width).toBeGreaterThanOrEqual(MINIMAP_MIN_WIDTH);
  });

  it('[AK Lage] erstes Öffnen: Standardgröße oben rechts; nie größer als der Bildschirm, nie kleiner als das Mindestmaß', () => {
    const first = placeWindow(null, [PRIMARY], PRIMARY);
    expect(first.x + first.width).toBe(1920 - 24);
    expect(first.y).toBe(24);
    expect(first.width).toBeGreaterThanOrEqual(MINIMAP_MIN_WIDTH);
    const small = { x: 0, y: 0, width: 800, height: 600 };
    const big = placeWindow({ x: 5000, y: 5000, width: 3000, height: 3000 }, [small], small);
    expect(big).toEqual({ x: 0, y: 0, width: 800, height: 600 });
    const tiny = placeWindow({ x: 10, y: 10, width: 50, height: 40 }, [PRIMARY], PRIMARY);
    expect([tiny.width, tiny.height]).toEqual([MINIMAP_MIN_WIDTH, MINIMAP_MIN_HEIGHT]);
  });
});

describe('RCP-0034 gemerkter Zustand', () => {
  it('[AK Zustand] Standard und Bereinigung gemerkter Angaben', () => {
    expect(cleanPrefs(undefined)).toEqual({
      open: false,
      bounds: null,
      opacity: 1,
      follow: false,
      layers: DEFAULT_LAYERS,
      view: null,
      resets: 0,
    });
    // Zeichenketten und Unfug in der gemerkten Lage
    for (const bounds of [
      { x: '10', y: 0, width: 400, height: 400 },
      { x: 0, y: 0, width: '400', height: 400 },
      { x: 0, y: 0, width: 400, height: Number.POSITIVE_INFINITY },
      { x: 1e9, y: 0, width: 400, height: 400 },
      'oben rechts',
      [0, 0, 400, 400],
    ]) {
      expect(cleanPrefs({ bounds }).bounds, JSON.stringify(bounds)).toBeNull();
    }
    expect(cleanPrefs({ resets: -1 }).resets).toBe(0);
    expect(cleanPrefs({ resets: 2.7 }).resets).toBe(2);
    const p = cleanPrefs({
      open: 'ja',
      bounds: { x: 1.4, y: 2, width: 300.6, height: 200 },
      opacity: 0.1,
      follow: true,
      layers: { grid: false, hack: true },
      view: { x: 10, y: 20, zoom: 0 },
    });
    expect(p).toMatchObject({
      open: false,
      bounds: { x: 1, y: 2, width: 301, height: 200 },
      opacity: OPACITY_MIN,
      follow: true,
      view: null,
    });
    expect(p.layers).toEqual({ ...DEFAULT_LAYERS, grid: false });
    expect(cleanPrefs({ bounds: { x: 'a', y: 0, width: 1, height: 1 } }).bounds).toBeNull();
    expect(cleanPrefs({ bounds: { x: 0, y: 0, width: 0, height: 10 } }).bounds).toBeNull();
    expect(cleanPrefs({ opacity: 7 }).opacity).toBe(1);
  });

  it('[AK Öffnen] öffnen und schließen über die Oberfläche; beim Start wieder offen, wenn sie es beim Beenden war', () => {
    const s = setup();
    s.minimap.start();
    expect(s.win.calls).toEqual([]);
    expect(s.minimap.state()).toMatchObject({ open: false, opacity: 1, follow: false, view: null });
    expect(s.minimap.set({ open: true })).toMatchObject({ open: true });
    expect(s.win.openWith!.bounds).toEqual(placeWindow(null, [PRIMARY, SECOND], PRIMARY));
    expect(s.changes()).toBe(1);
    // schon offen: kein zweites Fenster
    s.minimap.set({ open: true });
    expect(s.win.calls).toEqual(['open']);
    // verschoben auf den zweiten Monitor; die App endet (kein `closedByUser`): der nächste Start öffnet dort wieder
    const moved = { x: 2500, y: 150, width: 600, height: 640 };
    s.minimap.moved(moved);
    const next = setup(s.db);
    next.minimap.start();
    expect(next.win.openWith).toEqual({ bounds: moved, opacity: 1 });
    // der Nutzer schließt das Fenster selbst: der nächste Start lässt es zu
    next.win.openWith = undefined;
    next.minimap.closedByUser();
    const third = setup(s.db);
    third.minimap.start();
    expect(third.win.calls).toEqual([]);
    // schließen über die Oberfläche
    third.minimap.set({ open: true });
    expect(third.minimap.set({ open: false })).toMatchObject({ open: false });
    expect(third.win.calls).toEqual(['open', 'close']);
    expect(cleanPrefs(createStore(s.db).read('desktopMinimap', {})).open).toBe(false);
  });

  it('[AK Lage] ein abgezogener Monitor holt die Minimap beim nächsten Start auf den Hauptbildschirm', () => {
    const s = setup();
    s.minimap.set({ open: true });
    s.minimap.moved({ x: 2500, y: 150, width: 600, height: 640 });
    const alone = setup(s.db, { all: [PRIMARY], primary: PRIMARY });
    alone.minimap.start();
    expect(alone.win.openWith!.bounds).toEqual({ x: 1920 - 600 - 24, y: 24, width: 600, height: 640 });
  });

  it('[AK Einstellungen] Deckkraft 40 bis 100 %, Mitlaufen, Ebenen; gemerkt und sofort am Fenster', () => {
    const s = setup();
    s.minimap.set({ open: true, opacity: 0.7, follow: true, layers: { team: false, unbekannt: true } });
    expect(s.win.openWith!.opacity).toBe(0.7);
    expect(s.minimap.state()).toMatchObject({ opacity: 0.7, follow: true, opacitySupported: true });
    expect(s.minimap.state().layers).toEqual({ ...DEFAULT_LAYERS, team: false });
    s.minimap.set({ opacity: 0.05 });
    expect(s.win.calls.at(-1)).toBe(`opacity ${OPACITY_MIN}`);
    s.minimap.set({ opacity: 3 });
    expect(s.minimap.state().opacity).toBe(1);
    // falsche Typen und Unbekanntes ändern nichts und melden nichts
    const before = s.changes();
    for (const bad of [null, 'open', 42, { opacity: '0.5' }, { follow: 'ja' }, { layers: 'alle' }, { open: 1 }]) {
      s.minimap.set(bad);
    }
    expect(s.changes()).toBe(before);
    expect(s.minimap.state()).toMatchObject({ open: true, opacity: 1, follow: true });
    // ein neues Modul auf derselben Datenbank liest denselben Stand
    expect(setup(s.db).minimap.state()).toMatchObject({ open: false, opacity: 1, follow: true });
    expect(setup(s.db).minimap.state().layers.team).toBe(false);
  });

  it('[AK Ausschnitt] Zoom und Ausschnitt werden gemerkt, ohne die Fenster bei jedem Verschieben zu benachrichtigen', () => {
    const s = setup();
    const before = s.changes();
    expect(s.minimap.set({ view: { x: 1800, y: 2300, zoom: 0.5 } }).view).toEqual({ x: 1800, y: 2300, zoom: 0.5 });
    expect(s.changes()).toBe(before);
    for (const bad of [{ x: 1, y: 2, zoom: -1 }, { x: 'a', y: 2, zoom: 1 }, { x: 1e9, y: 2, zoom: 1 }, null, 'x']) {
      expect(s.minimap.set({ view: bad }).view).toEqual({ x: 1800, y: 2300, zoom: 0.5 });
    }
    expect(setup(s.db).minimap.state().view).toEqual({ x: 1800, y: 2300, zoom: 0.5 });
  });

  it('[M3] eine Änderung ohne neuen Inhalt schreibt nichts in die Datenbank', () => {
    const db = openDb(':memory:');
    const store = createStore(db);
    let writes = 0;
    const counting = { read: store.read, write: (k: string, v: unknown) => (writes++, store.write(k, v)) };
    const minimap = createMinimap({
      store: counting,
      onChange: () => {},
      window: {
        isOpen: () => false,
        open: () => {},
        close: () => {},
        setOpacity: () => {},
        setBounds: () => {},
        displays: () => ({ all: [PRIMARY], primary: PRIMARY }),
        opacitySupported: true,
      },
    });
    minimap.set({ view: { x: 1, y: 2, zoom: 0.5 }, follow: true });
    expect(writes).toBe(1);
    for (let i = 0; i < 5; i++) minimap.set({ view: { x: 1, y: 2, zoom: 0.5 }, follow: true, opacity: 1 });
    minimap.set({});
    minimap.set(null);
    expect(writes).toBe(1);
    minimap.set({ view: { x: 1, y: 3, zoom: 0.5 } });
    expect(writes).toBe(2);
  });

  it('[AK Zurücksetzen] holt das Fenster in Standardgröße auf den Hauptbildschirm und vergisst den Ausschnitt', () => {
    const s = setup();
    s.minimap.set({ open: true, view: { x: 1, y: 2, zoom: 1 } });
    s.minimap.moved({ x: 2500, y: 150, width: 900, height: 900 });
    const before = s.minimap.state().resets;
    const state = s.minimap.reset();
    expect(state.view).toBeNull();
    // [M4] der Zähler sagt der offenen Minimap, dass sie mit der ganzen Karte neu beginnt
    expect(state.resets).toBe(before + 1);
    expect(s.win.openWith!.bounds).toEqual(placeWindow(null, [PRIMARY, SECOND], PRIMARY));
    expect(s.win.calls.at(-1)).toBe('bounds');
    // auch bei geschlossenem Fenster
    const closed = setup();
    closed.minimap.moved({ x: 2500, y: 150, width: 900, height: 900 });
    closed.minimap.reset();
    closed.minimap.set({ open: true });
    expect(closed.win.openWith!.bounds).toEqual(placeWindow(null, [PRIMARY, SECOND], PRIMARY));
    // unbrauchbare Maße aus dem Fenster werden nicht gemerkt
    closed.minimap.moved({ x: Number.NaN, y: 0, width: 10, height: 10 });
    expect(cleanPrefs(createStore(closed.db).read('desktopMinimap', {})).bounds).toEqual(
      placeWindow(null, [PRIMARY, SECOND], PRIMARY),
    );
  });
});

describe('RCP-0034 Brücke', () => {
  it('[AK Brücke] Stand, Ändern und Zurücksetzen nur für die eigenen Fenster', () => {
    const handlers = new Map<string, (event: unknown, ...args: unknown[]) => unknown>();
    const calls: unknown[][] = [];
    const deps = {
      activity: {},
      map: {},
      minimap: {
        state: () => (calls.push(['state']), 'stand'),
        set: (p: unknown) => (calls.push(['set', p]), 'neu'),
        reset: () => (calls.push(['reset']), 'zurück'),
      },
      // Hauptfenster und Minimap sind eigene Fenster, das Login-Fenster nicht
      trusted: (e: unknown) => e === 'hauptfenster' || e === 'minimap',
    };
    registerBridge({ handle: (c, l) => void handlers.set(c, l) }, deps as never);
    expect(handlers.get(CHANNELS.minimap)!('hauptfenster')).toBe('stand');
    expect(handlers.get(CHANNELS.minimap)!('minimap')).toBe('stand');
    expect(handlers.get(CHANNELS.setMinimap)!('minimap', { follow: true })).toBe('neu');
    expect(handlers.get(CHANNELS.resetMinimap)!('hauptfenster')).toBe('zurück');
    expect(calls).toEqual([['state'], ['state'], ['set', { follow: true }], ['reset']]);
    for (const channel of [CHANNELS.minimap, CHANNELS.setMinimap, CHANNELS.resetMinimap, CHANNELS.map]) {
      expect(() => handlers.get(channel)!('login-fenster', { open: true })).toThrow('Aufruf nicht erlaubt');
    }
    expect(calls).toHaveLength(4);
  });
});

/** Alle Quelltexte der Desktop-App */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    if (statSync(file).isDirectory()) return sources(file);
    return /\.(ts|tsx|html|css)$/.test(name) ? [file] : [];
  });
}

describe('RCP-0034 Grenze Easy Anti-Cheat', () => {
  const files = sources(path.join(root, 'apps/desktop/src'));
  const read = (file: string) => readFileSync(file, 'utf8');

  // Facepunch hat bei rustplus-desktop die Karte dauerhaft über dem Spiel entfernen lassen (PLAN, Phase 4)
  const forbidden = [
    /alwaysOnTop/i,
    /setAlwaysOnTop/i,
    /moveTop\(/,
    /setIgnoreMouseEvents/i,
    /transparent\s*:\s*true/,
    /frame\s*:\s*false/,
    /thickFrame/,
    /setVisibleOnAllWorkspaces/i,
    /visibleOnAllWorkspaces/i,
    /focusable\s*:\s*false/,
    /setFocusable\(/,
    /kiosk\s*:\s*true/,
    /setKiosk\(/,
    /setFullScreen/i,
    /simpleFullscreen/i,
    /fullscreen\s*:\s*true/i,
    /backgroundMaterial/,
    /vibrancy/i,
    /setSkipTaskbar|skipTaskbar\s*:\s*true/,
    /type\s*:\s*['"](toolbar|panel|dock|splash|notification|desktop)['"]/,
  ];

  it('[AK Grenze] kein Fenster über dem Spiel: nichts im Quelltext hält ein Fenster oben, macht es durchklickbar, durchsichtig oder rahmenlos', () => {
    expect(files.length).toBeGreaterThan(30);
    for (const file of files) {
      const text = read(file);
      for (const pattern of forbidden) {
        expect(pattern.test(text), `${path.relative(root, file)} enthält ${String(pattern)}`).toBe(false);
      }
    }
    // die Muster greifen (Gegenprobe an Beispielen, die es in der App nicht geben darf)
    for (const sample of [
      'win.setAlwaysOnTop(true)',
      '{ alwaysOnTop: true }',
      'win.moveTop()',
      'win.setIgnoreMouseEvents(true, { forward: true })',
      '{ transparent: true }',
      '{ frame: false }',
      '{ thickFrame: false }',
      'win.setFullScreen(true)',
      '{ simpleFullscreen: true }',
      'win.setKiosk(true)',
      'win.setFocusable(false)',
      "{ backgroundMaterial: 'acrylic' }",
      "{ vibrancy: 'hud' }",
      "{ type: 'toolbar' }",
    ]) {
      expect(
        forbidden.some((p) => p.test(sample)),
        sample,
      ).toBe(true);
    }
  });

  it('[AK Grenze] das Fenster der Minimap wird nur mit einer festen Liste von Optionen gebaut', () => {
    const index = read(path.join(root, 'apps/desktop/src/main/index.ts'));
    const body = /function createMinimapWindow\([^)]*\): void \{([\s\S]*?)\n\}\n/.exec(index)![1]!;
    const options = /new BrowserWindow\(\{([\s\S]*?)\n  \}\);/.exec(body)![1]!;
    const lines = options
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    // jede Zeile ist genau eine erlaubte Option; ein weiterer Schlüssel, ein weiteres `...` oder eine Variable
    // (z. B. ein kopiertes `titleBarStyle`, `parent`, `modal`, `fullscreen`) fällt hier auf
    expect(lines).toEqual([
      '...bounds,',
      'minWidth: MINIMAP_MIN_WIDTH,',
      'minHeight: MINIMAP_MIN_HEIGHT,',
      'show: false,',
      "title: 'Minimap – rust-companion',",
      // RCP-0039: das App-Icon (nur unter Linux eine Datei, sonst `undefined`)
      'icon: windowIcon(),',
      'backgroundColor: background(),',
      'webPreferences: webPreferences(),',
    ]);
    // `bounds` trägt nur Lage und Größe
    const minimap = read(path.join(root, 'apps/desktop/src/main/minimap.ts'));
    expect(/export interface Bounds \{([^}]*)\}/.exec(minimap)![1]!.replace(/\s+/g, ' ').trim()).toBe(
      'x: number; y: number; width: number; height: number;',
    );
    // am Fenster der Minimap ruft der Hauptprozess nur das hier auf
    const calls = [...body.matchAll(/\bwin\.(\w+)\(/g)].map((m) => m[1]).sort();
    expect([...new Set(calls)]).toEqual(['getNormalBounds', 'isDestroyed', 'on', 'setOpacity']);
    const onWindow = [...index.matchAll(/minimapWindow\?\.(\w+)\(/g)].map((m) => m[1]).sort();
    expect([...new Set(onWindow)]).toEqual(['close', 'setBounds', 'setOpacity']);
    // bewusste Ausnahme: das Hauptfenster zeichnet seine Titelleiste selbst (`titleBarStyle: 'hidden'` mit den
    // Fensterknöpfen des Systems, RCP-0028); nur dort und nur einmal
    expect(index.match(/titleBarStyle/g)).toHaveLength(1);
    expect(/function createWindow\(\): void \{[\s\S]*?titleBarStyle: 'hidden',[\s\S]*?\n\}\n/.test(index)).toBe(true);
    expect(body).not.toContain('titleBar');
    expect(files.filter((f) => /titleBarStyle/.test(read(f))).map((f) => path.basename(f))).toEqual(['index.ts']);
  });

  it('[AK Sicherheit] beide Fenster der App teilen sich dieselben abgeschotteten Einstellungen; nur das Login-Fenster ist anders', () => {
    const index = read(path.join(root, 'apps/desktop/src/main/index.ts'));
    expect(index.match(/new BrowserWindow\(/g)).toHaveLength(2);
    expect(index.match(/webPreferences: webPreferences\(\)/g)).toHaveLength(2);
    const prefs = /const webPreferences = \(\) => \(\{([^}]*)\}\)/.exec(index)![1]!;
    expect(prefs).toContain('contextIsolation: true');
    expect(prefs).toContain('sandbox: true');
    expect(prefs).toContain('nodeIntegration: false');
    expect(prefs).toContain('webSecurity: true');
    // sonst öffnen nur die beiden Login-Fenster (Kopplung, Anmeldung am Companion-Server, RCP-0052) ein Fenster
    const openers = files.filter((f) => /new BrowserWindow\(/.test(read(f))).map((f) => path.basename(f));
    expect(openers.sort()).toEqual(['companion-login.ts', 'index.ts', 'login.ts']);
    for (const login of ['login.ts', 'companion-login.ts']) {
      const code = read(path.join(root, 'apps/desktop/src/main', login));
      for (const p of ['contextIsolation: true', 'sandbox: true', 'nodeIntegration: false', 'webSecurity: true']) {
        expect(code, login).toContain(p);
      }
      expect(code, login).not.toContain('preload');
      expect(code, login).not.toContain('persist:');
      // verbotene Optionen (Nacharbeit RCP-0052)
      for (const bad of [
        'webviewTag',
        'nodeIntegrationInSubFrames',
        'nodeIntegrationInWorker',
        'allowRunningInsecureContent',
        'sandbox: false',
        'webSecurity: false',
        'contextIsolation: false',
        'nodeIntegration: true',
        'experimentalFeatures',
      ]) {
        expect(code, `${login}: ${bad}`).not.toContain(bad);
      }
      // Schließen nie blockierbar, keine neuen Fenster
      expect(code, login).toMatch(/on\('will-prevent-unload', \(e\) => e\.preventDefault\(\)\)/);
      expect(code, login).toContain("setWindowOpenHandler(() => ({ action: 'deny' }))");
      // RCP-0060: beide nutzen die geteilte Sitzung (nur im Speicher), nie eine eigene Partition
      expect(code, login).toContain('const ses = loginSession();');
      expect(code, login).toContain('session: ses,');
      expect(code, login).not.toContain('fromPartition');
    }
    // RCP-0060: die geteilte Sitzung: nicht dauerhaft, keine Berechtigungen, keine Downloads, Sperrregeln je Fenster
    const shared = read(path.join(root, 'apps/desktop/src/main/login-session.ts'));
    expect(shared).not.toContain('persist:');
    expect(shared.match(/fromPartition\(/g)).toHaveLength(1);
    expect(shared).toContain('setPermissionRequestHandler((_wc, _permission, callback) => callback(false))');
    expect(shared).toContain('setPermissionCheckHandler(() => false)');
    expect(shared).toMatch(/on\('will-download', \(e, item\) => \{\s*e\.preventDefault\(\);\s*item\.cancel\(\);/);
    expect(shared).toContain('callback({ cancel: rule ? rule(details.url) : false })');
    // nur die Anmeldefenster nutzen sie; die Fenster der App nie
    expect(
      files
        .filter((f) => /loginSession\(/.test(read(f)))
        .map((f) => path.basename(f))
        .sort(),
    ).toEqual(['companion-login.ts', 'login-session.ts', 'login.ts']);
    expect(files.filter((f) => /fromPartition\(/.test(read(f))).map((f) => path.basename(f))).toEqual([
      'login-session.ts',
    ]);
    // Anmelde-Fenster des Companion-Servers: Navigationsregel, Ende, Downloads, Berechtigungsprüfung, Titel
    const comp = read(path.join(root, 'apps/desktop/src/main/companion-login.ts'));
    expect(comp).toContain("wc.on('will-navigate', (e) => guard(e))");
    expect(comp).toContain("wc.on('will-redirect', (e) => guard(e))");
    expect(comp).toMatch(/if \(!companionNavAllowed\(e\.url, opts\.address\)\) e\.preventDefault\(\)/);
    expect(comp).toMatch(/if \(check\(e\.url\)\) return e\.preventDefault\(\)/);
    // RCP-0060: keine Anfrage an Facepunch aus diesem Fenster (geteilte Steam-Sitzung)
    expect(comp).toContain('const unrestrict = restrictRequests(wc, companionRequestBlocked);');
    expect(comp).toContain('unrestrict();');
    expect(comp).toContain('win.setTitle(companionLoginTitle(url, opts.address))');
    expect(comp).toContain("win.on('page-title-updated', (e) => e.preventDefault())");
    // RCP-0057: „Server einrichten“ öffnet kein eigenes Fenster, sondern dasselbe Login-Fenster der Kopplung (`login.ts`)
    // mit Facepunchs Anmeldung; nur der Titel unterscheidet sich, der Rücksprung geht an den Kern, nicht an die Brücke
    expect(index).toMatch(
      /companionSetupWindow: \(\) =>\s*mainWindow && !mainWindow\.isDestroyed\(\)\s*\? captureLogin\(\{/,
    );
    expect(read(path.join(root, 'apps/desktop/src/main/companion-setup.ts'))).not.toMatch(/BrowserWindow|electron/);
    // die App bietet nie ein Client-Zertifikat an
    expect(index).toMatch(
      /app\.on\('select-client-certificate', \(e, _wc, _url, _list, callback\) => \{\s*e\.preventDefault\(\);\s*callback\(\);/,
    );
    // eine Oberfläche, eine CSP: die Minimap lädt dieselbe `index.html`
    expect(files.filter((f) => f.endsWith('.html')).map((f) => path.basename(f))).toEqual(['index.html']);
    const html = read(path.join(root, 'apps/desktop/src/renderer/index.html'));
    expect(html).toContain("default-src 'self'");
    expect(html).toContain("script-src 'self';");
    expect(html).not.toMatch(/https?:/);
  });
});
