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
  devices: () => ipcRenderer.invoke(CHANNELS.devices),
  switchDevice: (relayId, entityId, on) => ipcRenderer.invoke(CHANNELS.switchDevice, relayId, entityId, on),
  renameDevice: (relayId, entityId, name) => ipcRenderer.invoke(CHANNELS.renameDevice, relayId, entityId, name),
  removeDevice: (relayId, entityId) => ipcRenderer.invoke(CHANNELS.removeDevice, relayId, entityId),
  alarms: () => ipcRenderer.invoke(CHANNELS.alarms),
  events: (query) => ipcRenderer.invoke(CHANNELS.events, query),
  markAlarmsRead: () => ipcRenderer.invoke(CHANNELS.markAlarmsRead),
  createTimer: (name, minutes) => ipcRenderer.invoke(CHANNELS.createTimer, name, minutes),
  cancelTimer: (id) => ipcRenderer.invoke(CHANNELS.cancelTimer, id),
  setWipe: (relayId, at) => ipcRenderer.invoke(CHANNELS.setWipe, relayId, at),
  settings: () => ipcRenderer.invoke(CHANNELS.settings),
  setSettings: (patch) => ipcRenderer.invoke(CHANNELS.setSettings, patch),
  testNotification: () => ipcRenderer.invoke(CHANNELS.testNotification),
  map: () => ipcRenderer.invoke(CHANNELS.map),
  mapImage: (id) => ipcRenderer.invoke(CHANNELS.mapImage, id),
  reloadMap: () => ipcRenderer.invoke(CHANNELS.reloadMap),
  saveMapItem: (ctx, id, input, updatedAt) => ipcRenderer.invoke(CHANNELS.saveMapItem, ctx, id, input, updatedAt),
  deleteMapItem: (ctx, id) => ipcRenderer.invoke(CHANNELS.deleteMapItem, ctx, id),
  setMapLayers: (patch) => ipcRenderer.invoke(CHANNELS.setMapLayers, patch),
  minimap: () => ipcRenderer.invoke(CHANNELS.minimap),
  setMinimap: (patch) => ipcRenderer.invoke(CHANNELS.setMinimap, patch),
  resetMinimap: () => ipcRenderer.invoke(CHANNELS.resetMinimap),
  stats: (query) => ipcRenderer.invoke(CHANNELS.stats, query),
  resetStats: (wipeId) => ipcRenderer.invoke(CHANNELS.resetStats, wipeId),
  mapTracks: (ctx, want) => ipcRenderer.invoke(CHANNELS.mapTracks, ctx, want),
  setMapPaths: (patch) => ipcRenderer.invoke(CHANNELS.setMapPaths, patch),
  cameras: () => ipcRenderer.invoke(CHANNELS.cameras),
  addCamera: (relayId, id, name) => ipcRenderer.invoke(CHANNELS.addCamera, relayId, id, name),
  renameCamera: (relayId, id, name) => ipcRenderer.invoke(CHANNELS.renameCamera, relayId, id, name),
  removeCamera: (relayId, id) => ipcRenderer.invoke(CHANNELS.removeCamera, relayId, id),
  moveCamera: (relayId, id, by) => ipcRenderer.invoke(CHANNELS.moveCamera, relayId, id, by),
  cameraThumb: (relayId, id) => ipcRenderer.invoke(CHANNELS.cameraThumb, relayId, id),
  openCamera: (relayId, id) => ipcRenderer.invoke(CHANNELS.openCamera, relayId, id),
  closeCamera: () => ipcRenderer.invoke(CHANNELS.closeCamera),
  cameraFrame: (since) => ipcRenderer.invoke(CHANNELS.cameraFrame, since),
  cameraInput: (dx, dy) => ipcRenderer.invoke(CHANNELS.cameraInput, dx, dy),
  autoServer: () => ipcRenderer.invoke(CHANNELS.autoServer),
  setAutoServer: (patch) => ipcRenderer.invoke(CHANNELS.setAutoServer, patch),
  update: () => ipcRenderer.invoke(CHANNELS.update),
  setUpdateCheck: (enabled) => ipcRenderer.invoke(CHANNELS.setUpdateCheck, enabled),
  dismissUpdate: () => ipcRenderer.invoke(CHANNELS.dismissUpdate),
  openRelease: () => ipcRenderer.invoke(CHANNELS.openRelease),
  probe: (name, arg) => ipcRenderer.invoke(CHANNELS.probe, name, arg),
  onNavigate: (cb) => subscribe<[string]>(CHANNELS.navigate, cb),
  onSpeak: (cb) => subscribe<[string]>(CHANNELS.speak, cb),
  onChanged: (cb) => subscribe(CHANNELS.changed, cb),
  onTheme: (cb) => subscribe<[boolean]>(CHANNELS.theme, cb),
};

contextBridge.exposeInMainWorld('rc', api);
