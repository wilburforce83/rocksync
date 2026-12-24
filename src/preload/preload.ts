import { contextBridge, ipcRenderer } from "electron";
import type { RockSyncApi } from "../shared/ipc";
import type { SelectionRule } from "../shared/types";

const api: RockSyncApi = {
  getSnapshot: () => ipcRenderer.invoke("app:get-snapshot"),
  chooseLibrary: () => ipcRenderer.invoke("library:choose"),
  scanLibrary: () => ipcRenderer.invoke("library:scan"),
  listVolumes: () => ipcRenderer.invoke("device:list-volumes"),
  chooseDeviceMusicDirectory: (volumeId: string) =>
    ipcRenderer.invoke("device:choose-music-directory", volumeId),
  registerDevice: (input) => ipcRenderer.invoke("device:register", input),
  setSelectionRules: (rules: SelectionRule[], profileId?: string) =>
    ipcRenderer.invoke("selection:set-rules", rules, profileId),
  getSelectionRules: (profileId: string) => ipcRenderer.invoke("selection:get-rules", profileId),
  buildPlan: (profileId: string, volumeId: string) =>
    ipcRenderer.invoke("plan:build", profileId, volumeId),
  reviewPlan: (planId: string, operationIds: string[]) =>
    ipcRenderer.invoke("plan:review", planId, operationIds),
  executePlan: (planId: string) => ipcRenderer.invoke("plan:execute", planId),
  setTheme: (theme) => ipcRenderer.invoke("settings:set-theme", theme),
};

contextBridge.exposeInMainWorld("rocksync", api);
