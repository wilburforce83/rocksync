export type ScanRootKind = "library" | "device";
export type EntryKind = "file" | "directory";
export type EvidenceStatus = "complete" | "unreadable" | "inaccessible" | "unsupported";

export interface FileEvidence {
  /** Device browser hint only. The main process checks ownership again before removal. */
  managed?: boolean;
  relativePath: string;
  kind: "file";
  bytes: bigint;
  modifiedAtMs: number;
  /** Filesystem change time used to safely reuse an in-process content hash. */
  changedAtMs?: number;
  version?: string;
  sha256?: string;
  status: EvidenceStatus;
}

export interface DirectoryEvidence {
  relativePath: string;
  kind: "directory";
  bytes: bigint;
  modifiedAtMs: number;
  status: EvidenceStatus;
}

export type ScanEntry = FileEvidence | DirectoryEvidence;

export interface ScanResult {
  generationId: string;
  root: string;
  rootKind: ScanRootKind;
  complete: boolean;
  entries: ScanEntry[];
  errors: Array<{ relativePath: string; message: string }>;
  fileCount: number;
  folderCount: number;
  totalBytes: bigint;
  scannedAtMs: number;
}

export type SelectionState = "include" | "exclude";
export type SelectionScope = "folder" | "file";

export interface SelectionRule {
  relativePath: string;
  state: SelectionState;
  scope: SelectionScope;
}

export interface LibraryRecord {
  id: string;
  rootPath: string;
  lastScanGeneration?: string;
  lastScanComplete?: boolean;
  lastScanAtMs?: number;
}

export interface DeviceProfile {
  id: string;
  label: string;
  markerId: string;
  volumeId?: string;
  authorisedMusicPath: string;
  autoSyncEnabled: boolean;
  syncPaused?: boolean;
}

export interface PairDetails {
  sourceVersion?: string;
  deviceVersion?: string;
  sourceModifiedAtMs?: number;
  deviceModifiedAtMs?: number;
}

export interface ManagedEntry extends PairDetails {
  profileId: string;
  relativePath: string;
  sourceSha256: string;
  deviceSha256: string;
  libraryKey?: string;
  needsCheck?: boolean;
  bytes: bigint;
  verifiedAtMs: number;
}

export interface DeviceMarker {
  schemaVersion: 1;
  markerId: string;
}

export interface MountedVolume {
  id: string;
  volumeIdentity?: string;
  identitySource?: "os-volume-uuid" | "reported-device-id" | "unavailable";
  identityConfidence?: "high" | "medium" | "low";
  label: string;
  mountPath: string;
  isRemovable: boolean;
  isSystem: boolean;
  isReadOnly: boolean;
  isUSB?: boolean;
  usbDiskName?: string;
  filesystem?: string;
  allocationUnitBytes?: bigint;
  totalBytes?: bigint;
  freeBytes?: bigint;
  rockboxIndicator: "possible" | "not-found" | "unreadable";
}

export type ComparisonStatus =
  | "add"
  | "update"
  | "restore"
  | "unchanged"
  | "adopt"
  | "device-only"
  | "library-missing"
  | "collision"
  | "conflict"
  | "remove"
  | "retain"
  | "unknown";

export interface ComparisonInput {
  library?: FileEvidence;
  device?: FileEvidence;
  baseline?: FileEvidence;
  selected: boolean;
  managed: boolean;
  importApproved?: boolean;
  removalApproved?: boolean;
}

export interface ComparisonResult {
  relativePath: string;
  status: ComparisonStatus;
  reason: string;
  bytes: bigint;
  requiresApproval: boolean;
}

export type PlanDirection = "outbound" | "inbound" | "device";

export type TransferMethod = "rename" | "direct" | "staged";
export interface CopyCheckpoint {
  method: TransferMethod;
  step: "intent" | "created" | "flushed" | "publishing" | "verified";
  identity?: string;
  sha256?: string;
  destination?: string;
}

export interface PlanOperation {
  playlistDependency?: boolean;
  playlist?: {
    id: string;
    library: string;
    directory: string;
    identity: string;
    tracks: { path: string; sha256: string; requires?: string }[];
  };
  /** Direct removal that unlinks the verified device copy and excludes its path. */
  removeAndExclude?: boolean;
  /** The library source has disappeared; the user must choose a resolution. */
  sourceMissing?: boolean;
  /** Operations with the same key are mutually exclusive and require one choice. */
  resolutionGroup?: string;
  method?: TransferMethod;
  sourceModifiedAtMs?: number;
  sourceChangedAtMs?: number;
  unavailable?: string;
  id: string;
  relativePath: string;
  direction: PlanDirection;
  action:
    | "publish"
    | "replace"
    | "retire"
    | "add"
    | "restore"
    | "update"
    | "remove"
    | "import"
    | "adopt"
    | "unmanage";
  reason: string;
  bytes: bigint;
  requiresApproval: boolean;
  approved?: boolean;
  sourceSha256?: string;
  expectedDestinationSha256?: string;
}

export interface SyncPlan {
  id: string;
  profileId: string;
  libraryRoot: string;
  deviceMusicRoot: string;
  libraryScanGeneration: string;
  deviceScanGeneration: string;
  createdAtMs: number;
  operations: PlanOperation[];
  blocked: boolean;
  blockReasons: string[];
  capacity?: CapacityResult;
  libraryEvidenceHash?: string;
  deviceEvidenceHash?: string;
  immutableHash: string;
}

export interface TransferInfo {
  usbMbps?: number;
  outboundBps?: number;
  inboundBps?: number;
}

export interface CheckStats {
  mode: PlanMode | "removal";
  elapsedMs: number;
  inventoryMs: number;
  skippedPairs: number;
  tagMatches?: { library: string; device: string }[];
  device: HashStats;
  library: HashStats;
}

export interface HashStats {
  files: number;
  hashed: number;
  bytes: bigint;
  elapsedMs: number;
}

export type PlanPreview = SyncPlan & { transferInfo?: TransferInfo; checks?: CheckStats };

export type PlanMode = "full" | "add-only" | "playlist" | "review";

export interface ExecutionReport {
  state: "completed" | "paused" | "cancelled" | "failed";
  completedOperations: number;
  verifiedBytes: bigint;
  error?: string;
}

export type CopyPhase = "staging" | "checking-stage" | "writing" | "checking-file" | "backup";

export interface DeviceChange {
  relativePath: string;
  bytes: bigint;
  sha256?: string;
  removed: boolean;
}

export interface SyncProgress {
  removing?: boolean;
  profileId?: string;
  changes?: DeviceChange[];
  planId: string;
  completed: number;
  total: number;
  relativePath: string;
  phase: CopyPhase | "preparing" | "committed";
  phaseBytes: bigint;
  fileBytes: bigint;
  verifiedBytes: bigint;
  totalBytes: bigint;
  elapsedMs: number;
  recentBps?: number;
  averageBps?: number;
}

export type PlanProgressPhase = "scanning-device" | "hashing-device" | "hashing-library";

export interface PlanProgress {
  phase: PlanProgressPhase;
  completed: number;
  total: number;
  relativePath?: string;
  reads?: { library: HashStats; device: HashStats };
}

export type AutomaticSyncState =
  | "checking"
  | "waiting"
  | "paused"
  | "syncing"
  | "completed"
  | "blocked"
  | "failed";

export interface AutomaticSyncStatus {
  planId?: string;
  state: AutomaticSyncState;
  profileId?: string;
  message: string;
  updatedAtMs: number;
}

export type SyncJobState =
  | "running"
  | "paused"
  | "completed"
  | "failed"
  | "cancelled"
  | "interrupted"
  | "resolved";

export interface RecoveryOperation {
  copy?: CopyCheckpoint;
  jobId: string;
  operationId: string;
  relativePath: string;
  state: string;
  tempPath?: string;
  backupPath?: string;
  expectedSha256?: string;
  expectedBytes?: bigint;
  message?: string;
  updatedAtMs: number;
}

export interface RecoveryJob {
  deviceAvailable?: boolean;
  jobId: string;
  profileId: string;
  state: SyncJobState;
  createdAtMs: number;
  operations: RecoveryOperation[];
  storageBytes?: bigint;
}

export interface RecoveryFileStatus {
  needsReview?: boolean;
  jobId: string;
  operationId: string;
  relativePath: string;
  state: string;
  backupPath?: string;
  temporaryPath?: string;
  backupBytes: bigint;
  backupSha256?: string;
  backupVerified: boolean;
  destinationState: "missing" | "matches-backup" | "different" | "unavailable";
  message?: string;
}

export interface RecoveryDetail {
  job: RecoveryJob;
  files: RecoveryFileStatus[];
}

export interface CapacitySnapshot {
  capacityBytes: bigint;
  freeBytes: bigint;
  reserveBytes: bigint;
  temporaryPeakBytes: bigint;
  measured: boolean;
  allocationUnitBytes?: bigint;
  allocationMeasured?: boolean;
  existingManagedBytes?: bigint;
  unmanagedMusicBytes?: bigint;
  otherBytes?: bigint;
  masterFreeBytes?: bigint;
  masterReserveBytes?: bigint;
  masterAllocationUnitBytes?: bigint;
  masterMeasured?: boolean;
}

export interface CapacityResult {
  additionsBytes: bigint;
  releasesBytes: bigint;
  projectedFreeBytes: bigint;
  peakFreeBytes: bigint;
  fits: boolean;
  reason?: string;
  totalBytes?: bigint;
  freeBytes?: bigint;
  reserveBytes?: bigint;
  existingManagedBytes?: bigint;
  unmanagedMusicBytes?: bigint;
  otherBytes?: bigint;
  incomingBytes?: bigint;
  masterFreeBytes?: bigint;
  masterProjectedFreeBytes?: bigint;
  masterFits?: boolean;
  temporaryBytes?: bigint;
  rollbackBytes?: bigint;
  allocationUnitBytes?: bigint;
  allocationEstimated?: boolean;
}

export interface AppSnapshot {
  pendingAlbums?: Record<string, number>;
  refreshing?: boolean;
  library?: LibraryRecord;
  scan?: ScanResult;
  rules: SelectionRule[];
  volumes: MountedVolume[];
  deviceProfiles: DeviceProfile[];
  activeProfileId: string;
  writePolicy: "review-required";
  recoveryJobs: RecoveryJob[];
}

export interface RecoveryRestoreSummary {
  restored: number;
  skipped: Array<{ operationId: string; message: string }>;
  stopped?: string;
}

export interface RecoveryProgress {
  jobId: string;
  current: number;
  total: number;
  relativePath: string;
}

export interface RecoveryCleanupSummary {
  cleanedOperations: number;
  failedOperations: number;
  remainingJobs: number;
  errors: string[];
}

export function serialiseScan(scan: ScanResult): SerializedScanResult {
  return {
    ...scan,
    totalBytes: scan.totalBytes.toString(),
    entries: scan.entries.map((entry) => ({
      ...entry,
      bytes: entry.bytes.toString(),
    })),
  };
}

export interface SerializedScanResult extends Omit<ScanResult, "totalBytes" | "entries"> {
  totalBytes: string;
  entries: Array<
    Omit<ScanEntry, "bytes"> & {
      bytes: string;
    }
  >;
}

export function deserialiseScan(scan: SerializedScanResult): ScanResult {
  return {
    ...scan,
    totalBytes: BigInt(scan.totalBytes),
    entries: scan.entries.map((entry) => ({
      ...entry,
      bytes: BigInt(entry.bytes),
    })) as ScanEntry[],
  };
}
