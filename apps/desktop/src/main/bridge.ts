import { CHANNELS, type AppInfo, type AppState, type LinkResult, type Overview } from '../shared/api.js';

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
  ipc.handle(
    CHANNELS.useServer,
    guard((id) => (typeof id === 'number' && Number.isInteger(id) ? deps.useServer(id) : false)),
  );
}
