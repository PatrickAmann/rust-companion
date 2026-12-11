// Globale Hotkeys hinter einem Port: der Hauptprozess meldet sie bei Electron (`globalShortcut`) an, Tests und der
// Probe-Modus nutzen die Fassung im Speicher (dort wird nie eine echte Taste belegt).

export interface HotkeyPort {
  /** Meldet die Kombination systemweit an; `false`: abgelehnt (z. B. von einem anderen Programm belegt) */
  register(hotkey: string, onPress: () => void): boolean;
  unregister(hotkey: string): void;
  unregisterAll(): void;
}

export interface MemoryHotkeys extends HotkeyPort {
  /** Löst die Kombination aus, als wäre sie gedrückt worden; `false`, wenn sie nicht angemeldet ist */
  press(hotkey: string): boolean;
  registered(): string[];
}

/** Port ohne System: `taken` sind Kombinationen, die „ein anderes Programm“ belegt */
export function memoryHotkeys(taken: readonly string[] = []): MemoryHotkeys {
  const map = new Map<string, () => void>();
  return {
    register(hotkey, onPress) {
      if (taken.includes(hotkey) || map.has(hotkey)) return false;
      map.set(hotkey, onPress);
      return true;
    },
    unregister: (hotkey) => void map.delete(hotkey),
    unregisterAll: () => map.clear(),
    press(hotkey) {
      const cb = map.get(hotkey);
      cb?.();
      return !!cb;
    },
    registered: () => [...map.keys()],
  };
}

export interface Hotkeys {
  /** Bringt die Anmeldungen auf diesen Stand (Kombination → Kennung); schon angemeldete bleiben, wie sie sind */
  sync(wanted: Map<string, number>): void;
  state(hotkey: string): 'active' | 'failed' | 'none';
  /** Versucht abgelehnte Anmeldungen erneut; `true`, wenn sich dabei etwas geändert hat */
  retry(): boolean;
  /** Meldet alle ab */
  stop(): void;
}

/**
 * Hält die Anmeldungen und bremst: je Kombination gilt nach einem angenommenen Druck die Abklingzeit, weitere
 * Drücke bis dahin verfallen (gehaltene Taste, Rate-Limit von Rust+).
 */
export function createHotkeys(opts: {
  port: HotkeyPort;
  now: () => number;
  cooldownMs: number;
  onPress: (id: number, hotkey: string) => void;
  onError: (e: unknown) => void;
}): Hotkeys {
  const { port, now } = opts;
  const entries = new Map<string, { id: number; ok: boolean; last?: number }>();
  let stopped = false;

  function press(hotkey: string): void {
    const entry = entries.get(hotkey);
    if (stopped || !entry?.ok) return;
    const t = now();
    if (entry.last !== undefined && t >= entry.last && t - entry.last < opts.cooldownMs) return;
    entry.last = t;
    try {
      opts.onPress(entry.id, hotkey);
    } catch (e) {
      opts.onError(e);
    }
  }

  return {
    sync(wanted) {
      if (stopped) return;
      for (const [hotkey, entry] of entries) {
        if (wanted.has(hotkey)) continue;
        if (entry.ok) port.unregister(hotkey);
        entries.delete(hotkey);
      }
      for (const [hotkey, id] of wanted) {
        const entry = entries.get(hotkey);
        if (entry) {
          entry.id = id;
          continue;
        }
        let ok = false;
        try {
          ok = port.register(hotkey, () => press(hotkey));
        } catch (e) {
          opts.onError(e);
        }
        entries.set(hotkey, { id, ok });
      }
    },
    retry() {
      if (stopped) return false;
      let changed = false;
      for (const [hotkey, entry] of entries) {
        if (entry.ok) continue;
        try {
          entry.ok = port.register(hotkey, () => press(hotkey));
        } catch (e) {
          opts.onError(e);
        }
        changed ||= entry.ok;
      }
      return changed;
    },
    state: (hotkey) => {
      const entry = entries.get(hotkey);
      return entry ? (entry.ok ? 'active' : 'failed') : 'none';
    },
    stop() {
      stopped = true;
      entries.clear();
      try {
        port.unregisterAll();
      } catch (e) {
        opts.onError(e);
      }
    },
  };
}
