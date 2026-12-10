// Wege und Todes-Heatmap für die Karte: nur geladen, wenn eine der Ebenen an ist, und seltener als der Stand der
// Karte (die Wege wachsen langsam; alle 30 s, bei einer Meldung des Hauptprozesses höchstens alle 5 s).
import { useEffect, useState } from 'react';
import type { MapTracks } from '../../shared/api.js';

const TRACKS_POLL_MS = 30_000;
const TRACKS_MIN_MS = 5_000;

/** `options`: ändert sich mit Zeitraum und ausgeblendeten Mitgliedern (dann sofort neu laden) */
export function useTracks(
  relayId: string | null | undefined,
  wipe: string | undefined,
  paths: boolean,
  heat: boolean,
  options: string,
): MapTracks | undefined {
  const [data, setData] = useState<MapTracks>();
  useEffect(() => {
    if (!relayId || !wipe || (!paths && !heat)) return void setData(undefined);
    let stale = false;
    let last = 0;
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const load = () => {
      last = Date.now();
      window.rc.mapTracks({ relayId, wipe }, { paths, heat }).then(
        (t) => void (stale || setData(t)),
        () => undefined,
      );
    };
    const soon = () => {
      if (waiting) return;
      waiting = setTimeout(
        () => {
          waiting = undefined;
          load();
        },
        Math.max(0, TRACKS_MIN_MS - (Date.now() - last)),
      );
    };
    load();
    const off = window.rc.onChanged(soon);
    const timer = setInterval(load, TRACKS_POLL_MS);
    return () => {
      stale = true;
      off();
      clearInterval(timer);
      clearTimeout(waiting);
    };
  }, [relayId, wipe, paths, heat, options]);
  return data;
}
