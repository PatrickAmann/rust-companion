// Preload (Sandbox, CommonJS): gibt der Oberfläche genau die Aufrufe aus `DesktopApi`, sonst nichts.
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, type DesktopApi } from '../shared/api.js';

function subscribe<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: unknown, ...args: unknown[]) => cb(...(args as T));
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api: DesktopApi = {
  info: () => ipcRenderer.invoke(CHANNELS.info),
  state: () => ipcRenderer.invoke(CHANNELS.state),
  link: () => ipcRenderer.invoke(CHANNELS.link),
  unlink: () => ipcRenderer.invoke(CHANNELS.unlink),
  useServer: (id) => ipcRenderer.invoke(CHANNELS.useServer, id),
  overview: () => ipcRenderer.invoke(CHANNELS.overview),
  onChanged: (cb) => subscribe(CHANNELS.changed, cb),
  onTheme: (cb) => subscribe<[boolean]>(CHANNELS.theme, cb),
};

contextBridge.exposeInMainWorld('rc', api);
