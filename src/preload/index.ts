import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type Api } from '@shared/ipc'
import type { LinkPanelRequest, LinkPanelState } from '@shared/types'

// Subscribes to a main -> renderer channel; only the data is passed on, never the IPC event object.
function subscribe<T>(channel: string, cb: (data: T) => void): () => void {
  const listener = (_e: Electron.IpcRendererEvent, data: T): void => cb(data)
  ipcRenderer.on(channel, listener)
  return () => void ipcRenderer.removeListener(channel, listener)
}

const api: Api = {
  platform: 'electron',
  getLeagues: () => ipcRenderer.invoke(IPC.getLeagues),
  getSettings: () => ipcRenderer.invoke(IPC.getSettings),
  updateSettings: (patch) => ipcRenderer.invoke(IPC.updateSettings, patch),
  listEnvironments: () => ipcRenderer.invoke(IPC.listEnvironments),
  resolveEnvironment: (req) => ipcRenderer.invoke(IPC.resolveEnvironment, req),
  readEnvironmentsText: () => ipcRenderer.invoke(IPC.readEnvironmentsText),
  saveEnvironmentsText: (text) => ipcRenderer.invoke(IPC.saveEnvironmentsText, text),
  openEnvironmentsFile: () => ipcRenderer.invoke(IPC.openEnvironmentsFile),
  notifyRendered: () => ipcRenderer.send(IPC.notifyRendered),
  hasLinkPanel: true,
  openLinkPanel: (req) => ipcRenderer.send(IPC.linkPanelOpen, req),
  closeLinkPanel: () => ipcRenderer.send(IPC.linkPanelClose),
  setLinkPanelBounds: (rect) => ipcRenderer.send(IPC.linkPanelSetBounds, rect),
  linkPanelBack: () => ipcRenderer.send(IPC.linkPanelBack),
  linkPanelOpenExternal: () => ipcRenderer.send(IPC.linkPanelOpenExternal),
  onLinkPanelState: (cb) => subscribe<LinkPanelState>(IPC.linkPanelState, cb),
  onLinkPanelSmokeOpen: (cb) => subscribe<LinkPanelRequest>(IPC.linkPanelSmokeOpen, cb)
}

contextBridge.exposeInMainWorld('api', api)
