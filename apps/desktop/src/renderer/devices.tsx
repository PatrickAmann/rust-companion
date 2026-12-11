// Geräte des aktiven Servers in der Oberfläche: Abruf, Aktionen und gemeinsame Bausteine (Übersicht und „Geräte & Kameras“).
import { useCallback, useEffect, useState } from 'react';
import type { DeviceResult, DevicesState, DeviceSummary, StorageSummary } from '../shared/api.js';
import { duration, type Notice } from './ui.js';
import { onChangedReload } from './changed.js';

const DEVICES_POLL_MS = 5_000;
const DAY_MS = 24 * 3_600_000;

/** Letzter Stand je Server, damit die Ansicht beim Zurückkehren sofort Werte zeigt */
const lastDevices = new Map<string, DevicesState>();

export interface DevicesHandle {
  /** `undefined`, solange noch nichts gelesen ist (oder der Hauptprozess noch den vorigen Server meldet) */
  data: DevicesState | undefined;
  error: string | undefined;
  /** Ergebnis der letzten Aktion */
  notice: Notice | undefined;
  /** Geräte, für die gerade eine Aktion läuft */
  pending: ReadonlySet<string>;
  toggle: (d: DeviceSummary) => void;
  rename: (d: DeviceSummary, name: string) => Promise<boolean>;
  remove: (d: DeviceSummary) => void;
}

/** Liest die Geräte des Servers `relayId` (der in der Oberfläche gezeigte), bei `rc:changed` und alle 5 s */
export function useDevices(relayId: string | undefined): DevicesHandle {
  const [data, setData] = useState<DevicesState | undefined>(() =>
    relayId === undefined ? undefined : lastDevices.get(relayId),
  );
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<Notice>();
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(
    () =>
      window.rc.devices().then(
        (d) => {
          // Antworten für einen anderen Server (Wechsel läuft noch) nicht anzeigen
          if ((d.relayId ?? undefined) !== relayId) return;
          if (d.relayId !== null) lastDevices.set(d.relayId, d);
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
    const timer = setInterval(guarded, DEVICES_POLL_MS);
    return () => {
      alive = false;
      off();
      clearInterval(timer);
    };
  }, [load]);

  async function run(d: DeviceSummary, action: (relayId: string) => Promise<DeviceResult>): Promise<boolean> {
    if (relayId === undefined) return false;
    setNotice(undefined);
    setPending((p) => new Set(p).add(d.entityId));
    let ok = false;
    try {
      const result = await action(relayId);
      ok = result.ok;
      if (result.text) setNotice({ ok: result.ok, text: `${d.name}: ${result.text}` });
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : String(e) });
    } finally {
      setPending((p) => {
        const next = new Set(p);
        next.delete(d.entityId);
        return next;
      });
      await load();
    }
    return ok;
  }

  return {
    data,
    error,
    notice,
    pending,
    toggle: (d) => void run(d, (id) => window.rc.switchDevice(id, d.entityId, !(d.state === 'ok' && d.on === true))),
    rename: (d, name) => run(d, (id) => window.rc.renameDevice(id, d.entityId, name)),
    remove: (d) => void run(d, (id) => window.rc.removeDevice(id, d.entityId)),
  };
}

/** Upkeep eines Tool Cupboards; `null` für andere Behälter */
export function upkeep(s: StorageSummary, now: number): { text: string; tone: 'k' | 'warn' | 'bad' } | null {
  if (!s.cupboard) return null;
  const left = s.protectionExpiry - now;
  if (s.protectionExpiry === 0 || left <= 0) return { text: 'Upkeep verfällt', tone: 'bad' };
  return { text: `Upkeep reicht noch ${duration(left)}`, tone: left < DAY_MS ? 'warn' : 'k' };
}

/** Kurzer Zustand eines Geräts; `null`, solange er zum ersten Mal gelesen wird */
export function deviceState(d: DeviceSummary, now: number): { text: string; tone: 'k' | 'ok' | 'warn' | 'bad' } | null {
  if (d.state === 'pending') return null;
  if (d.state === 'unreachable') return { text: 'nicht erreichbar', tone: 'warn' };
  if (d.foreign) return { text: 'anderer Account, im Spiel neu koppeln', tone: 'k' };
  if (d.state === 'unknown') return { text: 'Zustand unbekannt', tone: 'k' };
  if (d.kind === 'switch') return d.on ? { text: 'an', tone: 'ok' } : { text: 'aus', tone: 'k' };
  if (d.kind === 'alarm') return d.on ? { text: 'ausgelöst', tone: 'bad' } : { text: 'bereit', tone: 'k' };
  if (d.kind === 'storage' && d.storage) {
    return upkeep(d.storage, now) ?? { text: `${d.storage.slots} von ${d.storage.capacity} Plätzen belegt`, tone: 'k' };
  }
  return { text: 'gekoppelt', tone: 'k' };
}

/** Schalter für einen Smart Switch: gesperrt ohne Verbindung, ohne Stand und während des Schaltens */
export function Toggle(props: { device: DeviceSummary; connected: boolean; busy: boolean; onToggle: () => void }) {
  const { device: d, connected, busy } = props;
  const working = busy || d.busy;
  const on = d.state === 'ok' && d.on === true;
  return (
    <button
      type="button"
      role="switch"
      className={`toggle${on ? ' on' : ''}${working ? ' busy' : ''}`}
      aria-checked={on}
      aria-label={`${d.name} ${on ? 'ausschalten' : 'einschalten'}`}
      aria-busy={working}
      data-testid="device-toggle"
      disabled={working || !connected || d.state !== 'ok'}
      onClick={props.onToggle}
    />
  );
}
