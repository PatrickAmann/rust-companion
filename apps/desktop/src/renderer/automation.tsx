// Szenen, Regeln und Hotkeys in der Oberfläche (RCP-0042): Abruf des Stands und gemeinsame Bausteine.
import { IconPlayerPlay } from '@tabler/icons-react';
import { useCallback, useEffect, useState } from 'react';
import type { ActionResult } from '../shared/api.js';
import type { AutomationState, SceneSummary } from '../shared/automation.js';
import type { Notice } from './ui.js';
import { onChangedReload } from './changed.js';

const POLL_MS = 5_000;

/** Letzter Stand je Server, damit die Ansicht beim Zurückkehren sofort Werte zeigt */
const lastState = new Map<string, AutomationState>();

export interface AutomationHandle {
  /** `undefined`, solange noch nichts gelesen ist (oder der Hauptprozess noch den vorigen Server meldet) */
  data: AutomationState | undefined;
  error: string | undefined;
  /** Ergebnis der letzten Aktion */
  notice: Notice | undefined;
  /** Szenen, deren Ausführung diese Ansicht gerade angestoßen hat */
  pending: ReadonlySet<number>;
  reload: () => Promise<void>;
  clearNotice: () => void;
  /** Führt die Szene aus und zeigt das Gesamtergebnis */
  run: (scene: SceneSummary) => void;
  /** Führt eine Änderung aus; `true` bei Erfolg. Fehler und Hinweise stehen danach in `notice` */
  act: (action: (relayId: string) => Promise<ActionResult>, done?: string) => Promise<boolean>;
}

/** Liest Szenen und Regeln des Servers `relayId` (der in der Oberfläche gezeigte), bei `rc:changed` und alle 5 s */
export function useAutomation(relayId: string | undefined): AutomationHandle {
  const [data, setData] = useState<AutomationState | undefined>(() =>
    relayId === undefined ? undefined : lastState.get(relayId),
  );
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [pending, setPending] = useState<ReadonlySet<number>>(new Set());

  const reload = useCallback(
    () =>
      window.rc.automation().then(
        (a) => {
          // Antworten für einen anderen Server (Wechsel läuft noch) nicht anzeigen
          if ((a.relayId ?? undefined) !== relayId) return;
          if (a.relayId !== null) lastState.set(a.relayId, a);
          setData(a);
          setError(undefined);
        },
        (e: unknown) => setError(e instanceof Error ? e.message : String(e)),
      ),
    [relayId],
  );

  useEffect(() => {
    let alive = true;
    const guarded = () => void (alive && reload());
    guarded();
    const off = onChangedReload(() => (alive ? reload() : undefined));
    const timer = setInterval(guarded, POLL_MS);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [reload]);

  const fail = (e: unknown) => setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });

  return {
    data,
    error,
    notice,
    pending,
    reload,
    clearNotice: () => setNotice(undefined),
    run(scene) {
      if (relayId === undefined) return;
      setNotice(undefined);
      setPending((p) => new Set(p).add(scene.id));
      window.rc
        .runScene(relayId, scene.id)
        .then((r) => setNotice({ ok: r.ok, text: `${scene.name}: ${r.text}` }), fail)
        .finally(() => {
          setPending((p) => {
            const next = new Set(p);
            next.delete(scene.id);
            return next;
          });
          void reload();
        });
    },
    async act(action, done) {
      if (relayId === undefined) return false;
      setNotice(undefined);
      let ok = false;
      try {
        const r = await action(relayId);
        ok = r.ok;
        const text = r.text ?? (r.ok ? done : undefined);
        if (text) setNotice({ ok: r.ok, text });
      } catch (e) {
        fail(e);
      }
      await reload();
      return ok;
    },
  };
}

/** `Licht an · Tor aus` */
export const stepsText = (scene: SceneSummary): string =>
  scene.steps.map((s) => `${s.name} ${s.on ? 'an' : 'aus'}`).join(' · ');

/** Knopf, der eine Szene ausführt; gesperrt ohne Verbindung und solange eine Szene läuft */
export function SceneButton(props: {
  scene: SceneSummary;
  handle: AutomationHandle;
  /** Kleine Fassung für die Übersicht */
  chip?: boolean;
}) {
  const { scene, handle } = props;
  const anyRunning = handle.pending.size > 0 || (handle.data?.scenes.some((s) => s.running) ?? false);
  const working = handle.pending.has(scene.id) || scene.running;
  return (
    <button
      type="button"
      className={props.chip ? 'chip' : 'btn sm pri'}
      title={stepsText(scene)}
      aria-busy={working}
      disabled={anyRunning || !handle.data?.connection.connected}
      data-testid="scene-run"
      data-scene={scene.name}
      onClick={() => handle.run(scene)}
    >
      {props.chip ? null : <IconPlayerPlay size={13} stroke={2} aria-hidden="true" />}
      {props.chip ? scene.name : working ? 'Läuft …' : 'Ausführen'}
    </button>
  );
}
