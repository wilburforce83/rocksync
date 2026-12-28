import { contextBridge, ipcRenderer } from "electron";
import type { RockSyncApi } from "../shared/ipc";
import type { SelectionRule, RecoveryProgress } from "../shared/types";

const api: RockSyncApi = {
  musicPage: (generation, offset) => ipcRenderer.invoke("music:page", generation, offset),
  searchMusic: (generation, query) => ipcRenderer.invoke("music:search", generation, query),
  stopIndex: (generation) => ipcRenderer.invoke("music:stop", generation),
  assignedTracks: (profile) => ipcRenderer.invoke("playlist:tracks", profile),
  playlists: () => ipcRenderer.invoke("playlist:list"),
  editPlaylist: (generation, command) => ipcRenderer.invoke("playlist:edit", generation, command),
  playlistDevice: (id, change) => ipcRenderer.invoke("playlist:device", id, change),
  configureCatalogue: (id, volume, custom) =>
    ipcRenderer.invoke("playlist:configure", id, volume, custom),
  exchangePlaylist: (generation, request) =>
    ipcRenderer.invoke("playlist:exchange", generation, request),
  audition: (generation, name) => ipcRenderer.invoke("music:audition", generation, name),
  checkTags: () => ipcRenderer.invoke("tags:check"),
  stopTagCheck: () => ipcRenderer.invoke("tags:stop"),
  revealTrack: (generationId, relativePath) =>
    ipcRenderer.invoke("tags:reveal", generationId, relativePath),
  onTagProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) =>
      callback(value);
    ipcRenderer.on("tags:progress", listener);
    return () => ipcRenderer.removeListener("tags:progress", listener);
  },
  previewAlbums: (scope) => ipcRenderer.invoke("organise:preview", scope),
  applyAlbums: (id, items) => ipcRenderer.invoke("organise:apply", id, items),
  stopAlbums: () => ipcRenderer.invoke("organise:stop"),
  onAlbumProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, value: Parameters<typeof callback>[0]) =>
      callback(value);
    ipcRenderer.on("organise:progress", listener);
    return () => ipcRenderer.removeListener("organise:progress", listener);
  },
  setAppearance: (theme) => ipcRenderer.invoke("window:appearance", theme),
  onCommand: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      command: import("../shared/ipc").WindowCommand,
    ) => callback(command);
    ipcRenderer.on("window:command", listener);
    return () => ipcRenderer.removeListener("window:command", listener);
  },
  getSnapshot: (waitForRefresh) => ipcRenderer.invoke("app:get-snapshot", waitForRefresh),
  chooseLibrary: () => ipcRenderer.invoke("library:choose"),
  scanLibrary: () => ipcRenderer.invoke("library:scan"),
  listVolumes: (refresh = true) => ipcRenderer.invoke("device:list-volumes", refresh),
  scanDevice: (profileId: string, volumeId: string) =>
    ipcRenderer.invoke("device:scan", profileId, volumeId),
  chooseDeviceMusicDirectory: (volumeId: string) =>
    ipcRenderer.invoke("device:choose-music-directory", volumeId),
  registerDevice: (input) => ipcRenderer.invoke("device:register", input),
  setAutoSync: (profileId: string, enabled: boolean) =>
    ipcRenderer.invoke("device:set-auto-sync", profileId, enabled),
  renameDeviceProfile: (profileId: string, label: string) =>
    ipcRenderer.invoke("device:rename-profile", profileId, label),
  setSelectionRules: (rules: SelectionRule[], profileId?: string) =>
    ipcRenderer.invoke("selection:set-rules", rules, profileId),
  getSelectionRules: (profileId: string) => ipcRenderer.invoke("selection:get-rules", profileId),
  buildPlan: (
    profileId: string,
    volumeId: string,
    removalPaths?: string[],
    playlistOnly?: boolean,
  ) => ipcRenderer.invoke("plan:build", profileId, volumeId, removalPaths, playlistOnly),
  reviewPlan: (planId: string, operationIds: string[]) =>
    ipcRenderer.invoke("plan:review", planId, operationIds),
  executePlan: (planId: string) => ipcRenderer.invoke("plan:execute", planId),
  finishEmptyPlan: (id) => ipcRenderer.invoke("plan:finish-empty", id),
  stopPlan: (planId) => ipcRenderer.invoke("plan:stop", planId),
  cancelPlan: (planId: string) => ipcRenderer.invoke("plan:cancel", planId),
  cancelPlanning: () => ipcRenderer.invoke("plan:cancel-build"),
  onSyncProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: unknown) => {
      if (progress && typeof progress === "object")
        callback(progress as Parameters<typeof callback>[0]);
    };
    ipcRenderer.on("sync:progress", listener);
    return () => ipcRenderer.removeListener("sync:progress", listener);
  },
  onPlanProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: unknown) => {
      if (progress && typeof progress === "object")
        callback(progress as Parameters<typeof callback>[0]);
    };
    ipcRenderer.on("plan:progress", listener);
    return () => ipcRenderer.removeListener("plan:progress", listener);
  },
  onAutomaticInventory: (callback) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      inventory: Parameters<typeof callback>[0],
    ) => callback(inventory);
    ipcRenderer.on("sync:inventory", listener);
    return () => ipcRenderer.removeListener("sync:inventory", listener);
  },
  onAutomaticSyncStatus: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: unknown) => {
      if (status && typeof status === "object") callback(status as Parameters<typeof callback>[0]);
    };
    ipcRenderer.on("sync:auto-status", listener);
    return () => ipcRenderer.removeListener("sync:auto-status", listener);
  },
  getRecoveryDetails: () => ipcRenderer.invoke("recovery:list"),
  restoreRecovery: (jobId: string, operationId: string) =>
    ipcRenderer.invoke("recovery:restore", jobId, operationId),
  restoreAllBackups: (jobId, operationIds) =>
    ipcRenderer.invoke("recovery:restore-all", jobId, operationIds),
  stopRestoring: (jobId) => ipcRenderer.invoke("recovery:stop", jobId),
  onRecoveryProgress: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, progress: RecoveryProgress) =>
      callback(progress);
    ipcRenderer.on("recovery:progress", listener);
    return () => ipcRenderer.removeListener("recovery:progress", listener);
  },
  cleanupRecovery: (jobId: string, operationId: string) =>
    ipcRenderer.invoke("recovery:cleanup", jobId, operationId),
  cleanupAllRecovery: () => ipcRenderer.invoke("recovery:cleanup-all"),
  exportRecoveryLog: (jobId: string) => ipcRenderer.invoke("recovery:export-log", jobId),
};

contextBridge.exposeInMainWorld("rocksync", api);
