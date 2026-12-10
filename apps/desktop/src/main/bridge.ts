import type { ActivityApi } from './activity.js';
import {
  CHANNELS,
  type AppInfo,
  type AppState,
  type DeviceResult,
  type DevicesState,
  type LinkResult,
  type Overview,
} from '../shared/api.js';

/** Höchstlänge eines Namens, den die Brücke annimmt (Zeichen vor dem Kürzen; der Kern der App prüft genauer) */
const NAME_INPUT_MAX = 200;
const BAD_INPUT: DeviceResult = { ok: false, text: 'Ungültige Eingabe.' };
/** Relay-ID wie in der Datenbank und Entity-ID als Ziffernfolge */
const isRelayId = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 200;
const isEntityId = (v: unknown): v is string => typeof v === 'string' && /^\d{1,20}$/.test(v);

/** Der Teil von `ipcMain`, den die Brücke braucht */
export interface IpcLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface BridgeDeps {
  info: () => AppInfo;
  state: () => AppState;
  link: () => Promise<LinkResult>;
  unlink: () => Promise<boolean>;
  useServer: (id: number) => boolean;
  overview: () => Promise<Overview>;
  devices: () => DevicesState;
  switchDevice: (relayId: string, entityId: string, on: boolean) => Promise<DeviceResult>;
  renameDevice: (relayId: string, entityId: string, name: string) => DeviceResult;
  removeDevice: (relayId: string, entityId: string) => DeviceResult;
  activity: ActivityApi;
  /** Nur im Probe-Modus vorhanden: Auslöser für den Rauchtest */
  probe?: (name: string, arg: unknown) => unknown;
  /** Nur Aufrufe aus dem eigenen Fenster werden beantwortet */
  trusted: (event: unknown) => boolean;
}

/** Meldet die Anfragen der Oberfläche an. Antworten enthalten keine Geheimnisse. */
export function registerBridge(ipc: IpcLike, deps: BridgeDeps): void {
  const guard =
    <T>(fn: (...args: unknown[]) => T) =>
    (event: unknown, ...args: unknown[]): T => {
      if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
      return fn(...args);
    };
  ipc.handle(CHANNELS.info, guard(deps.info));
  ipc.handle(CHANNELS.state, guard(deps.state));
  ipc.handle(CHANNELS.link, guard(deps.link));
  ipc.handle(CHANNELS.unlink, guard(deps.unlink));
  ipc.handle(CHANNELS.overview, guard(deps.overview));
  ipc.handle(CHANNELS.devices, guard(deps.devices));
  ipc.handle(
    CHANNELS.switchDevice,
    guard((relayId, entityId, on) =>
      isRelayId(relayId) && isEntityId(entityId) && typeof on === 'boolean'
        ? deps.switchDevice(relayId, entityId, on)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.renameDevice,
    guard((relayId, entityId, name) =>
      isRelayId(relayId) && isEntityId(entityId) && typeof name === 'string' && name.length <= NAME_INPUT_MAX
        ? deps.renameDevice(relayId, entityId, name)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.removeDevice,
    guard((relayId, entityId) =>
      isRelayId(relayId) && isEntityId(entityId) ? deps.removeDevice(relayId, entityId) : BAD_INPUT,
    ),
  );
  const act = deps.activity;
  ipc.handle(
    CHANNELS.alarms,
    guard(() => act.state()),
  );
  ipc.handle(
    CHANNELS.events,
    guard((query) => act.events(query)),
  );
  ipc.handle(
    CHANNELS.markAlarmsRead,
    guard(() => act.markRead()),
  );
  ipc.handle(
    CHANNELS.createTimer,
    guard((name, minutes) =>
      typeof name === 'string' && name.length <= NAME_INPUT_MAX && typeof minutes === 'number'
        ? act.createTimer(name, minutes)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.cancelTimer,
    guard((id) => (typeof id === 'number' && Number.isInteger(id) && id > 0 ? act.cancelTimer(id) : BAD_INPUT)),
  );
  ipc.handle(
    CHANNELS.setWipe,
    guard((relayId, at) =>
      isRelayId(relayId) && (at === null || (typeof at === 'number' && Number.isFinite(at)))
        ? act.setWipe(relayId, at)
        : BAD_INPUT,
    ),
  );
  ipc.handle(
    CHANNELS.settings,
    guard(() => act.settings()),
  );
  // unbekannte Schlüssel und falsche Typen verwirft `setSettings`
  ipc.handle(
    CHANNELS.setSettings,
    guard((patch) => act.setSettings(patch)),
  );
  ipc.handle(
    CHANNELS.testNotification,
    guard(() => act.testNotification()),
  );
  const probe = deps.probe;
  if (probe) {
    ipc.handle(
      CHANNELS.probe,
      guard((name, arg) => (typeof name === 'string' && name.length <= 40 ? probe(name, arg) : null)),
    );
  }
  ipc.handle(
    CHANNELS.useServer,
    guard((id) => (typeof id === 'number' && Number.isInteger(id) ? deps.useServer(id) : false)),
  );
}
