// Preload (Sandbox, CommonJS): gibt der Oberfläche genau die Aufrufe aus `DesktopApi`, sonst nichts.
import { contextBridge, ipcRenderer } from 'electron';
import { CHANNELS, type DesktopApi } from '../shared/api.js';

const api: DesktopApi = {
  info: () => ipcRenderer.invoke(CHANNELS.info),
  servers: () => ipcRenderer.invoke(CHANNELS.servers),
  onTheme(cb) {
    const listener = (_e: unknown, dark: boolean) => cb(dark);
    ipcRenderer.on(CHANNELS.theme, listener);
    return () => ipcRenderer.removeListener(CHANNELS.theme, listener);
  },
};

contextBridge.exposeInMainWorld('rc', api);
