import type { TagReport, TagProgress } from "./metadata";
import type { AlbumPreview, AlbumScope, AlbumResult, AlbumProgress } from "./organise";
import type {
  AppSnapshot,
  AutomaticSyncStatus,
  DeviceProfile,
  ExecutionReport,
  LibraryRecord,
  MountedVolume,
  ScanResult,
  SelectionRule,
  SyncProgress,
  PlanProgress,
  PlanPreview,
  SyncPlan,
  RecoveryDetail,
  RecoveryCleanupSummary,
  RecoveryRestoreSummary,
  RecoveryProgress,
  PlanMode,
} from "./types";

export type WindowCommand =
  | "playlists"
  | "workbench"
  | "about"
  | "help"
  | "settings"
  | "library"
  | "scan"
  | "organise"
  | "tags"
  | "refresh"
  | "review"
  | "find"
  | "switch"
  | "centre"
  | "shortcuts";

export interface RockSyncApi {
  musicPage(generation: string, offset: number): Promise<import("./music").MusicPage>;
  searchMusic(generation: string, query: string): Promise<number[]>;
  stopIndex(generation: string): Promise<void>;
  assignedTracks(profile: string): Promise<string[]>;
  playlists(): Promise<import("./music").Playlist[]>;
  editPlaylist(generation: string, command: import("./music").PlaylistEdit): Promise<string>;
  playlistDevice(
    profile: string,
    change?: ({ id: string } | { file: string }) & { enabled: boolean },
  ): Promise<import("./music").PlaylistDevice>;
  configureCatalogue(profile: string, volume: string, custom: boolean): Promise<void>;
  exchangePlaylist(
    generation: string,
    request: import("./music").PlaylistExchange,
  ): Promise<string | undefined>;
  audition(generation: string, name?: string): Promise<string | undefined>;
  checkTags(): Promise<TagReport>;
  stopTagCheck(): Promise<void>;
  onTagProgress(callback: (progress: TagProgress) => void): () => void;
  revealTrack(generationId: string, relativePath: string): Promise<void>;
  previewAlbums(scope?: AlbumScope): Promise<AlbumPreview>;
  applyAlbums(id: string, items: string[]): Promise<AlbumResult>;
  stopAlbums(): Promise<void>;
  onAlbumProgress(callback: (value: AlbumProgress) => void): () => void;
  setAppearance(theme: "light" | "dark"): Promise<void>;
  onCommand(callback: (command: WindowCommand) => void): () => void;
  getSnapshot(waitForRefresh?: boolean): Promise<AppSnapshot>;
  chooseLibrary(): Promise<{ library?: LibraryRecord; scan?: ScanResult; cancelled: boolean }>;
  scanLibrary(): Promise<ScanResult | undefined>;
  listVolumes(refresh?: boolean): Promise<MountedVolume[]>;
  scanDevice(profileId: string, volumeId: string): Promise<ScanResult>;
  chooseDeviceMusicDirectory(
    volumeId: string,
  ): Promise<{ relativePath?: string; cancelled: boolean }>;
  registerDevice(input: {
    volumeId: string;
    label: string;
    musicRelativePath: string;
  }): Promise<DeviceProfile>;
  setAutoSync(profileId: string, enabled: boolean): Promise<DeviceProfile>;
  renameDeviceProfile(profileId: string, label: string): Promise<DeviceProfile>;
  setSelectionRules(rules: SelectionRule[], profileId?: string): Promise<SelectionRule[]>;
  getSelectionRules(profileId: string): Promise<SelectionRule[]>;
  buildPlan(
    profileId: string,
    volumeId: string,
    removalPaths?: string[],
    mode?: PlanMode,
  ): Promise<PlanPreview | undefined>;
  reviewPlan(planId: string, operationIds: string[]): Promise<SyncPlan>;
  executePlan(planId: string): Promise<ExecutionReport>;
  finishEmptyPlan(id: string): Promise<void>;
  stopPlan(planId: string): Promise<void>;
  cancelPlan(planId: string): Promise<void>;
  cancelPlanning(): Promise<void>;
  onSyncProgress(callback: (progress: SyncProgress) => void): () => void;
  onPlanProgress(callback: (progress: PlanProgress) => void): () => void;
  onAutomaticInventory(
    callback: (inventory: {
      manual?: boolean;
      profileId: string;
      volumeId: string;
      volumes: MountedVolume[];
      scan: ScanResult;
      library: ScanResult;
      rules: SelectionRule[];
    }) => void,
  ): () => void;
  onAutomaticSyncStatus(callback: (status: AutomaticSyncStatus) => void): () => void;
  getRecoveryDetails(): Promise<RecoveryDetail[]>;
  restoreRecovery(jobId: string, operationId: string): Promise<RecoveryDetail>;
  restoreAllBackups(jobId: string, operationIds: string[]): Promise<RecoveryRestoreSummary>;
  stopRestoring(jobId: string): Promise<void>;
  onRecoveryProgress(callback: (progress: RecoveryProgress) => void): () => void;
  cleanupRecovery(jobId: string, operationId: string): Promise<RecoveryDetail>;
  cleanupAllRecovery(): Promise<RecoveryCleanupSummary>;
  exportRecoveryLog(jobId: string): Promise<{ path: string; contents: string }>;
}

declare global {
  interface Window {
    rocksync: RockSyncApi;
  }
}
