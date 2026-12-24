import { contextBridge, ipcRenderer } from "electron";
import type { RockSyncApi } from "../shared/ipc";
import type { SelectionRule } from "../shared/types";

const api: RockSyncApi = {
  getSnapshot: () => ipcRenderer.invoke("app:get-snapshot"),
  chooseLibrary: () => ipcRenderer.invoke("library:choose"),
  scanLibrary: () => ipcRenderer.invoke("library:scan"),
  listVolumes: () => ipcRenderer.invoke("device:list-volumes"),
  scanDevice: (profileId: string, volumeId: string) =>
    ipcRenderer.invoke("device:scan", profileId, volumeId),
  chooseDeviceMusicDirectory: (volumeId: string) =>
    ipcRenderer.invoke("device:choose-music-directory", volumeId),
  registerDevice: (input) => ipcRenderer.invoke("device:register", input),
  setAutoSync: (profileId: string, enabled: boolean) =>
    ipcRenderer.invoke("device:set-auto-sync", profileId, enabled),
  setSelectionRules: (rules: SelectionRule[], profileId?: string) =>
    ipcRenderer.invoke("selection:set-rules", rules, profileId),
  getSelectionRules: (profileId: string) => ipcRenderer.invoke("selection:get-rules", profileId),
  buildPlan: (profileId: string, volumeId: string) =>
    ipcRenderer.invoke("plan:build", profileId, volumeId),
  reviewPlan: (planId: string, operationIds: string[]) =>
    ipcRenderer.invoke("plan:review", planId, operationIds),
  executePlan: (planId: string) => ipcRenderer.invoke("plan:execute", planId),
  cancelPlan: (planId: string) => ipcRenderer.invoke("plan:cancel", planId),
  onSyncProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: unknown) => {
      if (progress && typeof progress === "object")
        callback(progress as Parameters<typeof callback>[0]);
    };
    ipcRenderer.on("sync:progress", listener);
    return () => ipcRenderer.removeListener("sync:progress", listener);
  },
  setTheme: (theme) => ipcRenderer.invoke("settings:set-theme", theme),
};

contextBridge.exposeInMainWorld("rocksync", api);
