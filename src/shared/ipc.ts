import type {
  AppSnapshot,
  DeviceProfile,
  ExecutionReport,
  LibraryRecord,
  MountedVolume,
  ScanResult,
  SelectionRule,
  SyncProgress,
  SyncPlan,
} from "./types";

export interface RockSyncApi {
  getSnapshot(): Promise<AppSnapshot>;
  chooseLibrary(): Promise<{ library?: LibraryRecord; scan?: ScanResult; cancelled: boolean }>;
  scanLibrary(): Promise<ScanResult | undefined>;
  listVolumes(): Promise<MountedVolume[]>;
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
  setSelectionRules(rules: SelectionRule[], profileId?: string): Promise<SelectionRule[]>;
  getSelectionRules(profileId: string): Promise<SelectionRule[]>;
  buildPlan(profileId: string, volumeId: string): Promise<SyncPlan | undefined>;
  reviewPlan(planId: string, operationIds: string[]): Promise<SyncPlan>;
  executePlan(planId: string): Promise<ExecutionReport>;
  cancelPlan(planId: string): Promise<void>;
  onSyncProgress(callback: (progress: SyncProgress) => void): () => void;
  setTheme(theme: "light" | "dark" | "system"): Promise<void>;
}

declare global {
  interface Window {
    rocksync: RockSyncApi;
  }
}
