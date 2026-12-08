import { contextBridge, ipcRenderer } from "electron";
import type {
  IPC_CHANNELS as SharedIpcChannels,
  BolivarBrowserApi,
  ActionResult,
  BrowserCommand,
  BrowserLayout,
  BrowserSnapshot,
  DownloadConfig,
  DownloadProgress,
} from "../types/ipc";

// Sandboxed preloads cannot require local modules, so keep these runtime channels inline.
const IPC_CHANNELS: typeof SharedIpcChannels = {
  navigate: "browser:navigate",
  command: "browser:command",
  saveHtml: "browser:save-html",
  openSavedFolder: "browser:open-saved-folder",
  setLayout: "browser:set-layout",
  state: "browser:state",
  notification: "browser:notification",
  downloadStart: "downloads:start",
  downloadResume: "downloads:resume",
  downloadStop: "downloads:stop",
  chooseDownloadFolder: "downloads:choose-folder",
  downloadProgress: "downloads:progress",
  downloadComplete: "downloads:complete",
  setBrowserViewVisible: "browser:set-view-visible",
};

function addressLabel(value: string): string {
  if (!value) return "[vacía]";
  try {
    const url = new URL(/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value) ? value : `https://${value}`);
    return url.origin === "null"
      ? `${url.protocol}//${url.pathname}`
      : `${url.origin}${url.pathname}`;
  } catch {
    return `[dirección no válida; ${value.length} caracteres]`;
  }
}

const api: BolivarBrowserApi = {
  navigate: async (url) => {
    console.log(
      "[Bolivar Browser][preload] enviando IPC browser:navigate",
      JSON.stringify({ address: addressLabel(url) }),
    );
    try {
      const result = await ipcRenderer.invoke(IPC_CHANNELS.navigate, url);
      console.log(
        "[Bolivar Browser][preload] respuesta de IPC browser:navigate",
        JSON.stringify(result),
      );
      return result;
    } catch (error) {
      console.error("[Bolivar Browser][preload] fallo de IPC browser:navigate", error);
      throw error;
    }
  },
  command: (command: BrowserCommand) =>
    ipcRenderer.invoke(IPC_CHANNELS.command, command),
  saveHtml: () => ipcRenderer.invoke(IPC_CHANNELS.saveHtml),
  openSavedFolder: () => ipcRenderer.invoke(IPC_CHANNELS.openSavedFolder),
  startDownload: (config: DownloadConfig) =>
    ipcRenderer.invoke(IPC_CHANNELS.downloadStart, config),
  resumeDownload: (destination: string) =>
    ipcRenderer.invoke(IPC_CHANNELS.downloadResume, destination),
  stopDownload: () => ipcRenderer.invoke(IPC_CHANNELS.downloadStop),
  chooseDownloadFolder: () =>
    ipcRenderer.invoke(IPC_CHANNELS.chooseDownloadFolder),
  setBrowserViewVisible: (visible: boolean) =>
    ipcRenderer.invoke(IPC_CHANNELS.setBrowserViewVisible, visible),
  setLayout: (layout: BrowserLayout) =>
    ipcRenderer.send(IPC_CHANNELS.setLayout, layout),
  onState: (callback: (state: BrowserSnapshot) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: BrowserSnapshot,
    ): void => callback(state);
    ipcRenderer.on(IPC_CHANNELS.state, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.state, listener);
  },
  onNotification: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      message: string,
    ): void => callback(message);
    ipcRenderer.on(IPC_CHANNELS.notification, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.notification, listener);
  },
  onDownloadProgress: (callback: (progress: DownloadProgress) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      progress: DownloadProgress,
    ): void => callback(progress);
    ipcRenderer.on(IPC_CHANNELS.downloadProgress, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.downloadProgress, listener);
  },
  onDownloadComplete: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      result: ActionResult,
    ): void => callback(result);
    ipcRenderer.on(IPC_CHANNELS.downloadComplete, listener);
    return () => ipcRenderer.removeListener(IPC_CHANNELS.downloadComplete, listener);
  },
};

contextBridge.exposeInMainWorld("bolivarBrowser", api);
console.log("[Bolivar Browser][preload] puente bolivarBrowser expuesto");
