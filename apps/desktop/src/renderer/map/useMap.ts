// Abruf der Karte in der Oberfläche: kleiner Stand alle 5 s und bei `rc:changed`, das Bild einmal je Karte.
import { useCallback, useEffect, useState } from 'react';
import type { MapState } from '../../shared/api.js';
import { onChangedReload } from '../changed.js';

const MAP_POLL_MS = 5_000;
/** Ein gescheiterter Abruf des Bilds wird nach dieser Zeit wiederholt */
const IMAGE_RETRY_MS = 5_000;

/** Das zuletzt geladene Bild bleibt je Fenster stehen, damit ein Wechsel der Ansicht es nicht neu holt */
let cached: { id: string; url: string } | undefined;

export interface MapHandle {
  data: MapState | undefined;
  error: string | undefined;
  /** Objekt-URL des Bilds zur Karte `data.map.id`; `undefined`, solange es lädt */
  imageUrl: string | undefined;
  /** Liest den Stand neu und liefert ihn (`undefined` bei einem Fehler) */
  reload: () => Promise<MapState | undefined>;
}

export function useMap(): MapHandle {
  const [data, setData] = useState<MapState>();
  const [error, setError] = useState<string>();
  const [image, setImage] = useState(cached);
  /** Zählt gescheiterte Abrufe des Bilds: jeder stößt nach einer Pause den nächsten an */
  const [attempt, setAttempt] = useState(0);

  const reload = useCallback(
    () =>
      window.rc.map().then(
        (s): MapState | undefined => {
          setData(s);
          setError(undefined);
          return s;
        },
        (e: unknown) => {
          setError(e instanceof Error ? e.message : String(e));
          return undefined;
        },
      ),
    [],
  );

  useEffect(() => {
    void reload();
    const off = onChangedReload(reload);
    const timer = setInterval(() => void reload(), MAP_POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [reload]);

  const id = data?.map?.id;
  useEffect(() => {
    if (!id || cached?.id === id) return void setImage(cached);
    let stale = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    window.rc.mapImage(id).then(
      (img) => {
        // `null`: die Karte ist inzwischen eine andere; der nächste Stand bringt ihre Kennung
        if (stale || !img) return;
        const url = URL.createObjectURL(new Blob([new Uint8Array(img.bytes)], { type: img.type }));
        if (cached) URL.revokeObjectURL(cached.url);
        cached = { id, url };
        setImage(cached);
      },
      () => {
        if (!stale) timer = setTimeout(() => setAttempt((n) => n + 1), IMAGE_RETRY_MS);
      },
    );
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [id, attempt]);

  return { data, error, imageUrl: id && image?.id === id ? image.url : undefined, reload };
}
