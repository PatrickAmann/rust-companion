// Stand der Minimap in der Oberfläche (Hauptfenster und Fenster der Minimap): bei `rc:changed` und alle 5 s.
import { useCallback, useEffect, useState } from 'react';
import type { MinimapPatch, MinimapState } from '../../shared/api.js';
import { onChangedReload } from '../changed.js';

const MINIMAP_POLL_MS = 5_000;

export interface MinimapHandle {
  data: MinimapState | undefined;
  error: string | undefined;
  set: (patch: MinimapPatch) => void;
  reset: () => void;
}

export function useMinimap(): MinimapHandle {
  const [data, setData] = useState<MinimapState>();
  const [error, setError] = useState<string>();
  const fail = useCallback((e: unknown) => setError(e instanceof Error ? e.message : String(e)), []);
  const take = useCallback((s: MinimapState) => {
    setData(s);
    setError(undefined);
  }, []);
  const pull = useCallback(() => window.rc.minimap().then(take, fail), [take, fail]);
  const load = useCallback(() => void pull(), [pull]);
  useEffect(() => {
    load();
    const off = onChangedReload(pull);
    const timer = setInterval(load, MINIMAP_POLL_MS);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [load, pull]);
  return {
    data,
    error,
    set: useCallback((patch) => void window.rc.setMinimap(patch).then(take, fail), [take, fail]),
    reset: useCallback(() => void window.rc.resetMinimap().then(take, fail), [take, fail]),
  };
}
