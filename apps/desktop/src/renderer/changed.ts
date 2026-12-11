// Gemeinsamer Helfer für „bei `rc:changed` neu laden“ (RCP-0045): höchstens alle `minMs` und nie überlappend.
// Der Hauptprozess meldet Änderungen gehäuft; ohne Bremse fragte jede Ansicht bei jeder Meldung alles neu ab.
import { CHANGED_MIN_MS, createReloader } from './reloader.js';

/**
 * Lädt bei jeder Meldung `rc:changed`, gebremst wie oben; liefert das Abmelden (für `useEffect`).
 * Aktionen des Nutzers laden weiterhin selbst und sofort, an dieser Bremse vorbei.
 */
export function onChangedReload(load: () => unknown, minMs = CHANGED_MIN_MS): () => void {
  const reloader = createReloader(load, minMs);
  const off = window.rc.onChanged(reloader.trigger);
  return () => {
    off();
    reloader.stop();
  };
}
