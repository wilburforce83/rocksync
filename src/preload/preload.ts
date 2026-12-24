import { contextBridge, ipcRenderer } from "electron";
import type { RockSyncApi } from "../shared/ipc";
import type { SelectionRule } from "../shared/types";

const api: RockSyncApi = {
  getSnapshot: () => ipcRenderer.invoke("app:get-snapshot"),
  chooseLibrary: () => ipcRenderer.invoke("library:choose"),
  scanLibrary: () => ipcRenderer.invoke("library:scan"),
  listVolumes: () => ipcRenderer.invoke("device:list-volumes"),
  setSelectionRules: (rules: SelectionRule[]) => ipcRenderer.invoke("selection:set-rules", rules),
  setTheme: (theme) => ipcRenderer.invoke("settings:set-theme", theme),
};

contextBridge.exposeInMainWorld("rocksync", api);
