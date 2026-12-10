import { CHANNELS, type AppInfo, type ServerSummary } from '../shared/api.js';

/** Der Teil von `ipcMain`, den die Brücke braucht */
export interface IpcLike {
  handle(channel: string, listener: (event: unknown, ...args: unknown[]) => unknown): void;
}

export interface BridgeDeps {
  info: () => AppInfo;
  servers: () => ServerSummary[];
  /** Nur Aufrufe aus dem eigenen Fenster werden beantwortet */
  trusted: (event: unknown) => boolean;
}

/** Meldet die Anfragen der Oberfläche an. Antworten enthalten keine Geheimnisse. */
export function registerBridge(ipc: IpcLike, deps: BridgeDeps): void {
  const guard =
    <T>(fn: () => T) =>
    (event: unknown): T => {
      if (!deps.trusted(event)) throw new Error('Aufruf nicht erlaubt');
      return fn();
    };
  ipc.handle(CHANNELS.info, guard(deps.info));
  ipc.handle(CHANNELS.servers, guard(deps.servers));
}
