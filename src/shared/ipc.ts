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
} from "./types";

export interface RockSyncApi {
  getSnapshot(): Promise<AppSnapshot>;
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
  setAutomaticSyncPaused(paused: boolean): Promise<boolean>;
  setSelectionRules(rules: SelectionRule[], profileId?: string): Promise<SelectionRule[]>;
  getSelectionRules(profileId: string): Promise<SelectionRule[]>;
  buildPlan(profileId: string, volumeId: string): Promise<PlanPreview | undefined>;
  reviewPlan(planId: string, operationIds: string[]): Promise<SyncPlan>;
  executePlan(planId: string): Promise<ExecutionReport>;
  cancelPlan(planId: string): Promise<void>;
  cancelPlanning(): Promise<void>;
  onSyncProgress(callback: (progress: SyncProgress) => void): () => void;
  onPlanProgress(callback: (progress: PlanProgress) => void): () => void;
  onAutomaticSyncStatus(callback: (status: AutomaticSyncStatus) => void): () => void;
  setTheme(theme: "light" | "dark" | "system"): Promise<void>;
  getRecoveryDetails(): Promise<RecoveryDetail[]>;
  restoreRecovery(jobId: string, operationId: string): Promise<RecoveryDetail>;
  cleanupRecovery(jobId: string, operationId: string): Promise<RecoveryDetail>;
  cleanupAllRecovery(): Promise<RecoveryCleanupSummary>;
  exportRecoveryLog(jobId: string): Promise<{ path: string; contents: string }>;
}

declare global {
  interface Window {
    rocksync: RockSyncApi;
  }
}
