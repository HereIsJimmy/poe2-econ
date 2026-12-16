import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type Api } from '@shared/ipc'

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
  notifyRendered: () => ipcRenderer.send(IPC.notifyRendered)
}

contextBridge.exposeInMainWorld('api', api)
