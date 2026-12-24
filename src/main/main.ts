import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  session,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import path from "node:path";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import started from "electron-squirrel-startup";
import { AppDatabase } from "../db/database";
import { listMountedVolumes, preserveConfidentVolumeIdentities } from "../devices/volumes";
import { readDeviceMarker, registerDevice } from "../devices/registration";
import { scanDirectory, sha256File } from "../filesystem/scan";
import { readCapacity } from "../filesystem/space";
import { assertNoLinkComponents } from "../filesystem/paths";
import { validateRelativePath } from "../filesystem/path-guard";
import { normaliseRelativePath } from "../domain/selection";
import { buildPlan as buildDomainPlan } from "../domain/planner";
import { isSafeAutomaticAddPlan } from "../domain/autosync";
import { createImmutablePlan, hashEvidence } from "../domain/plan";
import { calculateCapacity } from "../domain/capacity";
import { executePlan as executeSyncPlan } from "../sync/executor";
import {
  cleanupRecoveryOperation,
  cleanupRecoveryOperations,
  inspectRecoveryJob,
  restoreRecoveryOperation,
} from "../sync/recovery";
import { SqliteJournal } from "../sync/journal";
import { newId } from "../shared/ids";
import {
  type AppSnapshot,
  type AutomaticSyncState,
  type AutomaticSyncStatus,
  type DeviceProfile,
  type ExecutionReport,
  type FileEvidence,
  type LibraryRecord,
  type MountedVolume,
  type PlanOperation,
  type ScanResult,
  type SelectionRule,
  type SyncProgress,
  type SyncPlan,
  type RecoveryDetail,
  type RecoveryJob,
  type RecoveryCleanupSummary,
  type PlanProgressPhase,
} from "../shared/types";

if (started) app.quit();

let database: AppDatabase;
let currentScan: ScanResult | undefined;
let currentVolumes: MountedVolume[] = [];
const plans = new Map<string, SyncPlan>();
const activeControllers = new Map<string, AbortController>();
const activeSyncProfiles = new Set<string>();
const planLibraryHashPaths = new Map<string, Set<string>>();
const fileHashCache = new Map<
  string,
  { bytes: bigint; modifiedAtMs: number; changedAtMs?: number; sha256: string }
>();
let autoSyncRunning = false;
let isShuttingDown = false;
let databaseClosed = false;
let volumePollTimer: NodeJS.Timeout | undefined;
let mainWindow: BrowserWindow | undefined;
let lastAutomaticSyncStatusKey = "";

function reportAutomaticSync(state: AutomaticSyncState, message: string, profileId?: string): void {
  const key = `${state}:${profileId ?? ""}:${message}`;
  if (key === lastAutomaticSyncStatusKey) return;
  lastAutomaticSyncStatusKey = key;
  const status: AutomaticSyncStatus = {
    state,
    profileId,
    message,
    updatedAtMs: Date.now(),
  };
  mainWindow?.webContents.send("sync:auto-status", status);
}

function reportPlanProgress(
  phase: PlanProgressPhase,
  completed: number,
  total: number,
  relativePath?: string,
): void {
  mainWindow?.webContents.send("plan:progress", { phase, completed, total, relativePath });
}

async function listVolumesSafely(): Promise<MountedVolume[] | undefined> {
  try {
    return await listMountedVolumes();
  } catch {
    return undefined;
  }
}

async function refreshMountedVolumes(triggerAutoSync = true): Promise<MountedVolume[]> {
  if (isShuttingDown) return currentVolumes;
  const discovered = await listVolumesSafely();
  if (discovered) currentVolumes = preserveConfidentVolumeIdentities(currentVolumes, discovered);
  if (triggerAutoSync && !isShuttingDown) void runAutoSync();
  return currentVolumes;
}

function rootsOverlap(first: string, second: string): boolean {
  const firstRoot = path.resolve(first);
  const secondRoot = path.resolve(second);
  const firstRelative = path.relative(firstRoot, secondRoot);
  const secondRelative = path.relative(secondRoot, firstRoot);
  return (
    firstRelative === "" ||
    secondRelative === "" ||
    (!firstRelative.startsWith("..") && !path.isAbsolute(firstRelative)) ||
    (!secondRelative.startsWith("..") && !path.isAbsolute(secondRelative))
  );
}

function assertRootsDoNotOverlap(libraryRoot: string, deviceRoot: string): void {
  if (rootsOverlap(libraryRoot, deviceRoot))
    throw new Error("The library and authorised device music directory must not overlap.");
}

function assertLibraryDoesNotOverlapRegisteredDevices(libraryRoot: string): void {
  for (const profile of database.getDeviceProfiles()) {
    for (const volume of currentVolumes.filter(
      (item) => item.volumeIdentity === profile.volumeId,
    )) {
      const deviceRoot = path.resolve(volume.mountPath, ...profile.authorisedMusicPath.split("/"));
      assertRootsDoNotOverlap(libraryRoot, deviceRoot);
    }
  }
}

async function countMatchingMarkers(profile: DeviceProfile): Promise<number> {
  let count = 0;
  for (const volume of currentVolumes) {
    const musicRoot = path.resolve(volume.mountPath, ...profile.authorisedMusicPath.split("/"));
    try {
      await assertNoLinkComponents(volume.mountPath, musicRoot, false);
      const marker = await readDeviceMarker(musicRoot);
      if (marker?.markerId === profile.markerId) count += 1;
    } catch {
      // An unreadable or invalid candidate is not evidence of a matching device.
    }
  }
  return count;
}

function getSnapshot(): AppSnapshot {
  const deviceProfiles = database.getDeviceProfiles();
  const activeProfileId = deviceProfiles[0]?.id ?? "development-device";
  return {
    library: database.getLibrary(),
    scan: currentScan,
    rules: database.getSelectionRules(activeProfileId),
    volumes: currentVolumes,
    deviceProfiles,
    activeProfileId,
    writePolicy: "review-required",
    automaticSyncPaused: database.getBooleanSetting("automatic_sync_paused"),
    cachedDeviceScans: Object.fromEntries(
      deviceProfiles
        .map((profile) => [profile.id, database.getScanCache(`device:${profile.id}`)] as const)
        .filter((entry): entry is [string, ScanResult] => entry[1] !== undefined),
    ),
    recoveryJobs: database.getRecoveryJobs().map((job) => ({
      jobId: job.jobId,
      profileId: job.profileId,
      state: job.state,
      createdAtMs: job.createdAtMs,
      operations: job.operations,
    })),
  };
}

function recoveryJobFromDatabase(
  job: ReturnType<AppDatabase["getRecoveryJobs"]>[number],
): RecoveryJob {
  return {
    jobId: job.jobId,
    profileId: job.profileId,
    state: job.state,
    createdAtMs: job.createdAtMs,
    operations: job.operations.map((operation) => ({
      jobId: operation.jobId,
      operationId: operation.operationId,
      relativePath: operation.relativePath,
      state: operation.state,
      tempPath: operation.tempPath,
      backupPath: operation.backupPath,
      expectedSha256: operation.expectedSha256,
      expectedBytes: operation.expectedBytes,
      message: operation.message,
      updatedAtMs: operation.updatedAtMs,
    })),
  };
}

async function getRecoveryDetails(): Promise<RecoveryDetail[]> {
  const jobs = database.getRecoveryJobs();
  const details: RecoveryDetail[] = [];
  for (const storedJob of jobs) {
    const job = recoveryJobFromDatabase(storedJob);
    const profile = database.getDeviceProfiles().find((item) => item.id === job.profileId);
    const volume = profile
      ? currentVolumes.find(
          (item) =>
            item.volumeIdentity === profile.volumeId &&
            item.identityConfidence === "high" &&
            !item.isReadOnly,
        )
      : undefined;
    if (!profile || !volume) {
      details.push({
        job,
        files: job.operations.map((operation) => ({
          jobId: job.jobId,
          operationId: operation.operationId,
          relativePath: operation.relativePath,
          state: operation.state,
          backupPath: operation.backupPath,
          temporaryPath: operation.tempPath,
          backupBytes: 0n,
          backupSha256: undefined,
          backupVerified: false,
          destinationState: "unavailable" as const,
          message: "Reconnect the uniquely identified device to inspect this operation.",
        })),
      });
      continue;
    }
    const musicRoot = path.resolve(volume.mountPath, ...profile.authorisedMusicPath.split("/"));
    details.push(
      await inspectRecoveryJob(
        job,
        musicRoot,
        path.join(musicRoot, ".rocksync-recovery", job.jobId),
        { verifyContent: false },
      ),
    );
  }
  return details;
}

async function createRecoveryContext(jobId: string) {
  const stored = database.getRecoveryJob(jobId);
  if (!stored) throw new Error("The recovery job no longer exists.");
  const profile = database.getDeviceProfiles().find((item) => item.id === stored.profileId);
  if (!profile) throw new Error("The recovery profile no longer exists.");
  const matching = currentVolumes.filter(
    (item) =>
      item.volumeIdentity === profile.volumeId &&
      item.identityConfidence === "high" &&
      !item.isReadOnly,
  );
  if (matching.length !== 1)
    throw new Error("Reconnect the uniquely identified device before recovery.");
  const volume = matching[0];
  const musicRoot = path.resolve(volume.mountPath, ...profile.authorisedMusicPath.split("/"));
  const marker = await readDeviceMarker(musicRoot);
  if (!marker || marker.markerId !== profile.markerId)
    throw new Error("The recovery device marker does not match the registered profile.");
  const job = recoveryJobFromDatabase(stored);
  const context = {
    job,
    deviceRoot: musicRoot,
    recoveryRoot: path.join(musicRoot, ".rocksync-recovery", jobId),
    reserveBytes: (await readCapacity(musicRoot)).reserveBytes,
    journal: new SqliteJournal(database),
    assertCurrentDevice: async () => {
      const current = currentVolumes.filter(
        (item) =>
          item.volumeIdentity === profile.volumeId &&
          item.identityConfidence === "high" &&
          !item.isReadOnly,
      );
      if (
        current.length !== 1 ||
        path.resolve(current[0].mountPath) !== path.resolve(volume.mountPath)
      )
        throw new Error("The registered device was disconnected or remounted; recovery stopped.");
    },
  };
  return { job, context };
}

async function withRecoveryContext(
  jobId: string,
  operationId: string,
  action: "restore" | "cleanup",
): Promise<RecoveryDetail> {
  const { context } = await createRecoveryContext(jobId);
  if (action === "restore") await restoreRecoveryOperation(context, operationId);
  else await cleanupRecoveryOperation(context, operationId);
  const updated = await getRecoveryDetails();
  const detail = updated.find((item) => item.job.jobId === jobId);
  if (!detail) throw new Error("Recovery state could not be reloaded.");
  if (action === "cleanup" && detail.files.every((file) => !file.backupPath && !file.temporaryPath))
    database.setRecoveryJobState(jobId, "resolved");
  return detail;
}

async function cleanupAllRecovery(): Promise<RecoveryCleanupSummary> {
  const jobs = database.getRecoveryJobs();
  let cleanedOperations = 0;
  let failedOperations = 0;
  const errors: string[] = [];

  for (const stored of jobs) {
    try {
      const { job, context } = await createRecoveryContext(stored.jobId);
      const result = await cleanupRecoveryOperations(
        context,
        job.operations.map((operation) => operation.operationId),
      );
      cleanedOperations += result.cleaned;
      failedOperations += result.errors.length;
      errors.push(
        ...result.errors.map(
          (error) => `${job.jobId.slice(0, 8)} / ${error.operationId}: ${error.message}`,
        ),
      );
      const detail = (await getRecoveryDetails()).find((item) => item.job.jobId === job.jobId);
      if (detail && detail.files.every((file) => !file.backupPath && !file.temporaryPath))
        database.setRecoveryJobState(job.jobId, "resolved");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Recovery cleanup failed.";
      failedOperations += stored.operations.length;
      errors.push(`${stored.jobId.slice(0, 8)}: ${message}`);
    }
  }

  return {
    cleanedOperations,
    failedOperations,
    remainingJobs: database.getRecoveryJobs().length,
    errors,
  };
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  const url = event.senderFrame?.url ?? event.sender.getURL();
  const trustedDevUrl = MAIN_WINDOW_VITE_DEV_SERVER_URL;
  if (url.startsWith("file://") || (trustedDevUrl && url.startsWith(trustedDevUrl))) return;
  throw new Error("Untrusted renderer origin.");
}

function assertKnownProfile(profileId: string): void {
  if (profileId === "development-device") return;
  if (!database.getDeviceProfiles().some((profile) => profile.id === profileId))
    throw new Error("The device profile is not registered.");
}

async function scanCurrentLibrary(): Promise<ScanResult | undefined> {
  const library = database.getLibrary();
  if (!library) return undefined;
  const result = await scanDirectory(library.rootPath, { rootKind: "library" });
  currentScan = result;
  database.upsertLibrary({
    ...library,
    lastScanGeneration: result.generationId,
    lastScanComplete: result.complete,
    lastScanAtMs: result.scannedAtMs,
  });
  database.saveScanCache("library:primary", result);
  return result;
}

async function hashScanFiles(
  root: string,
  scan: ScanResult,
  pathsToHash?: ReadonlySet<string>,
  onProgress?: (progress: { completed: number; total: number; relativePath: string }) => void,
): Promise<Map<string, FileEvidence>> {
  if (!scan.complete) throw new Error("A complete scan is required before a plan can be built.");
  const files = new Map<string, FileEvidence>();
  const hashableEntries = scan.entries.filter(
    (entry) => entry.kind === "file" && (!pathsToHash || pathsToHash.has(entry.relativePath)),
  );
  const total = hashableEntries.length;
  let completed = 0;
  for (const entry of scan.entries) {
    if (entry.kind !== "file") continue;
    if (pathsToHash && !pathsToHash.has(entry.relativePath)) {
      files.set(entry.relativePath, { ...entry });
      continue;
    }
    const filePath = path.resolve(root, ...entry.relativePath.split("/"));
    const cacheKey = `${path.resolve(root)}\0${entry.relativePath}`;
    const cached = fileHashCache.get(cacheKey);
    if (
      cached &&
      cached.bytes === entry.bytes &&
      cached.modifiedAtMs === entry.modifiedAtMs &&
      cached.changedAtMs === entry.changedAtMs
    ) {
      files.set(entry.relativePath, { ...entry, sha256: cached.sha256 });
      completed += 1;
      onProgress?.({ completed, total, relativePath: entry.relativePath });
      continue;
    }
    const sha256 = await sha256File(filePath);
    fileHashCache.set(cacheKey, {
      bytes: entry.bytes,
      modifiedAtMs: entry.modifiedAtMs,
      changedAtMs: entry.changedAtMs,
      sha256,
    });
    files.set(entry.relativePath, { ...entry, sha256 });
    completed += 1;
    onProgress?.({ completed, total, relativePath: entry.relativePath });
  }
  return files;
}

async function assertFreshPlanEvidence(plan: SyncPlan): Promise<void> {
  if (!plan.libraryEvidenceHash || !plan.deviceEvidenceHash)
    throw new Error("The plan has no complete evidence fingerprint; build a fresh plan.");
  const libraryScan = await scanDirectory(plan.libraryRoot, { rootKind: "library" });
  const deviceScan = await scanDirectory(plan.deviceMusicRoot, { rootKind: "device" });
  const deviceFiles = await hashScanFiles(plan.deviceMusicRoot, deviceScan, undefined, (progress) =>
    reportPlanProgress("hashing-device", progress.completed, progress.total, progress.relativePath),
  );
  const libraryFiles = await hashScanFiles(
    plan.libraryRoot,
    libraryScan,
    planLibraryHashPaths.get(plan.id),
    (progress) =>
      reportPlanProgress(
        "hashing-library",
        progress.completed,
        progress.total,
        progress.relativePath,
      ),
  );
  if (hashEvidence(libraryFiles) !== plan.libraryEvidenceHash)
    throw new Error("The library changed after review; build a fresh plan.");
  if (hashEvidence(deviceFiles) !== plan.deviceEvidenceHash)
    throw new Error("The device contents changed after review; build a fresh plan.");
}

function getMountedProfile(
  profileId: string,
  volumeId: string,
): { profile: DeviceProfile; volume: MountedVolume; musicRoot: string } {
  const profile = database.getDeviceProfiles().find((item) => item.id === profileId);
  if (!profile) throw new Error("The device profile is not registered.");
  const volume = currentVolumes.find((item) => item.id === volumeId);
  if (
    !volume ||
    volume.isReadOnly ||
    volume.identityConfidence !== "high" ||
    volume.volumeIdentity !== profile.volumeId
  )
    throw new Error(
      "The selected volume has no confident OS identity or does not match the registered profile.",
    );
  const musicRoot = path.resolve(volume.mountPath, ...profile.authorisedMusicPath.split("/"));
  return { profile, volume, musicRoot };
}

async function buildPlanForDevice(
  profileId: string,
  volumeId: string,
): Promise<SyncPlan | undefined> {
  const library = database.getLibrary();
  if (!library || !currentScan) return undefined;
  const { profile, volume, musicRoot } = getMountedProfile(profileId, volumeId);
  await assertNoLinkComponents(volume.mountPath, musicRoot, false);
  await assertRootsDoNotOverlap(library.rootPath, musicRoot);
  const marker = await readDeviceMarker(musicRoot);
  if (!marker || marker.markerId !== profile.markerId)
    throw new Error("The mounted device marker is missing or does not match this profile.");
  if ((await countMatchingMarkers(profile)) !== 1)
    throw new Error("This device marker is duplicated or ambiguous; writes are disabled.");
  reportPlanProgress("scanning-device", 0, 1);
  const deviceScan = await scanDirectory(musicRoot, { rootKind: "device" });
  reportPlanProgress("scanning-device", 1, 1);
  const deviceFiles = await hashScanFiles(musicRoot, deviceScan, undefined, (progress) =>
    reportPlanProgress("hashing-device", progress.completed, progress.total, progress.relativePath),
  );
  const libraryPaths = new Set(
    currentScan.entries.filter((entry) => entry.kind === "file").map((entry) => entry.relativePath),
  );
  const libraryHashPaths = new Set(
    [...deviceFiles.keys()].filter((relativePath) => libraryPaths.has(relativePath)),
  );
  reportPlanProgress("hashing-library", 0, libraryHashPaths.size);
  const libraryFiles = await hashScanFiles(
    library.rootPath,
    currentScan,
    libraryHashPaths,
    (progress) =>
      reportPlanProgress(
        "hashing-library",
        progress.completed,
        progress.total,
        progress.relativePath,
      ),
  );
  const managedEntries = database.getManagedEntries(profileId);
  const managed = new Set(managedEntries.map((entry) => entry.relativePath));
  const baseline = new Map<string, FileEvidence>(
    managedEntries.map((entry) => [
      entry.relativePath,
      {
        relativePath: entry.relativePath,
        kind: "file",
        bytes: entry.bytes,
        modifiedAtMs: entry.verifiedAtMs,
        sha256: entry.sourceSha256,
        status: "complete",
      },
    ]),
  );
  const domainResult = buildDomainPlan({
    library: libraryFiles,
    device: deviceFiles,
    baseline,
    managed,
    rules: database.getSelectionRules(profileId),
  });
  const operations: PlanOperation[] = domainResult.operations.map((operation) => ({
    ...operation,
    approved: false,
    sourceSha256: libraryFiles.get(operation.relativePath)?.sha256,
    expectedDestinationSha256: deviceFiles.get(operation.relativePath)?.sha256,
  }));
  const operationPaths = new Set(operations.map((operation) => operation.relativePath));
  for (const comparison of domainResult.comparisons) {
    if (operationPaths.has(comparison.relativePath)) continue;
    if (comparison.status === "device-only") {
      operations.push({
        id: `import:${comparison.relativePath}`,
        relativePath: comparison.relativePath,
        direction: "inbound",
        action: "import",
        reason: "Device-only file is available for explicit import.",
        bytes: comparison.bytes,
        requiresApproval: true,
        approved: false,
        sourceSha256: deviceFiles.get(comparison.relativePath)?.sha256,
      });
    } else if (comparison.status === "remove") {
      operations.push({
        id: `remove:${comparison.relativePath}`,
        relativePath: comparison.relativePath,
        direction: "device",
        action: "remove",
        reason: comparison.reason,
        bytes: comparison.bytes,
        requiresApproval: true,
        approved: false,
        expectedDestinationSha256: deviceFiles.get(comparison.relativePath)?.sha256,
      });
    } else if (comparison.status === "adopt") {
      operations.push({
        id: `adopt:${comparison.relativePath}`,
        relativePath: comparison.relativePath,
        direction: "device",
        action: "adopt",
        reason: comparison.reason,
        bytes: comparison.bytes,
        requiresApproval: true,
        approved: false,
        sourceSha256: libraryFiles.get(comparison.relativePath)?.sha256,
        expectedDestinationSha256: deviceFiles.get(comparison.relativePath)?.sha256,
      });
    }
  }
  const capacity = await readCapacity(musicRoot);
  const existingManagedBytes = managedEntries.reduce(
    (total, entry) => total + (deviceFiles.get(entry.relativePath)?.bytes ?? 0n),
    0n,
  );
  const unmanagedMusicBytes = deviceScan.totalBytes - existingManagedBytes;
  const occupiedBytes = capacity.capacityBytes - capacity.freeBytes;
  const otherBytes =
    occupiedBytes > deviceScan.totalBytes ? occupiedBytes - deviceScan.totalBytes : 0n;
  capacity.existingManagedBytes = existingManagedBytes;
  capacity.unmanagedMusicBytes = unmanagedMusicBytes > 0n ? unmanagedMusicBytes : 0n;
  capacity.otherBytes = otherBytes;
  capacity.temporaryPeakBytes = operations
    .filter((operation) => operation.action === "update" || operation.action === "remove")
    .reduce(
      (total, operation) =>
        total +
        (operation.action === "remove"
          ? operation.bytes
          : (deviceFiles.get(operation.relativePath)?.bytes ?? 0n)),
      0n,
    );
  const masterCapacity = await readCapacity(library.rootPath);
  capacity.masterFreeBytes = masterCapacity.freeBytes;
  capacity.masterReserveBytes = masterCapacity.reserveBytes;
  capacity.masterMeasured = masterCapacity.measured;
  const capacityResult = calculateCapacity(capacity, operations);
  const plan = createImmutablePlan({
    id: newId(),
    profileId,
    libraryRoot: library.rootPath,
    deviceMusicRoot: musicRoot,
    libraryScanGeneration: currentScan.generationId,
    deviceScanGeneration: deviceScan.generationId,
    operations,
    blocked: !capacityResult.fits,
    blockReasons: capacityResult.reason ? [capacityResult.reason] : [],
    capacity: capacityResult,
    libraryEvidenceHash: hashEvidence(libraryFiles),
    deviceEvidenceHash: hashEvidence(deviceFiles),
  });
  plans.set(plan.id, plan);
  planLibraryHashPaths.set(plan.id, libraryHashPaths);
  return plan;
}

async function executeStoredPlan(planId: string): Promise<ExecutionReport> {
  const plan = plans.get(planId);
  if (!plan) throw new Error("The reviewed plan is no longer available; build a fresh plan.");
  const profile = database.getDeviceProfiles().find((item) => item.id === plan.profileId);
  if (!profile) throw new Error("The device profile is no longer registered.");
  if (activeSyncProfiles.has(profile.id))
    throw new Error(
      "This device is already synchronising. RockSync will continue the current transfer; try again when it finishes.",
    );
  activeSyncProfiles.add(profile.id);
  try {
    const matchingVolumes = currentVolumes.filter(
      (item) =>
        item.volumeIdentity === profile.volumeId &&
        item.identityConfidence === "high" &&
        !item.isReadOnly,
    );
    if (matchingVolumes.length !== 1)
      throw new Error("The registered device is disconnected or ambiguous.");
    const musicRoot = path.resolve(
      matchingVolumes[0].mountPath,
      ...profile.authorisedMusicPath.split("/"),
    );
    await assertNoLinkComponents(matchingVolumes[0].mountPath, musicRoot, false);
    await assertRootsDoNotOverlap(plan.libraryRoot, musicRoot);
    if ((await countMatchingMarkers(profile)) !== 1)
      throw new Error("This device marker is duplicated or ambiguous; sync stopped.");
    if (musicRoot !== plan.deviceMusicRoot)
      throw new Error("The device mount path changed; review a fresh plan.");
    const library = database.getLibrary();
    if (
      !library ||
      !currentScan ||
      library.rootPath !== plan.libraryRoot ||
      currentScan.generationId !== plan.libraryScanGeneration
    )
      throw new Error("The library scan is stale; scan again and review a fresh plan.");
    await assertFreshPlanEvidence(plan);
    const capacity = await readCapacity(musicRoot);
    const journal = new SqliteJournal(database);
    const controller = new AbortController();
    activeControllers.set(plan.id, controller);
    database.startSyncJob(plan);
    try {
      const result = await executeSyncPlan({
        plan,
        profile,
        incomingDirectory: library.rootPath,
        reserveBytes: capacity.reserveBytes,
        journal,
        signal: controller.signal,
        assertCurrentDevice: async () => {
          const currentMatches = currentVolumes.filter(
            (item) =>
              item.volumeIdentity === profile.volumeId &&
              item.identityConfidence === "high" &&
              !item.isReadOnly,
          );
          if (
            currentMatches.length !== 1 ||
            path.resolve(currentMatches[0].mountPath) !== path.resolve(matchingVolumes[0].mountPath)
          )
            throw new Error("The registered device was disconnected or remounted; sync stopped.");
          await assertNoLinkComponents(currentMatches[0].mountPath, musicRoot, false);
        },
        onProgress: ({ completed, total, relativePath, bytes, sha256 }) => {
          const progress: SyncProgress = {
            planId: plan.id,
            completed,
            total,
            relativePath,
            bytes,
            sha256,
          };
          mainWindow?.webContents.send("sync:progress", progress);
          const operation = plan.operations.find((item) => item.relativePath === relativePath);
          if (!operation) return;
          const verifiedSourceSha256 = operation.sourceSha256 ?? sha256;
          if (
            (operation.direction === "outbound" || operation.action === "adopt") &&
            verifiedSourceSha256
          ) {
            database.upsertManagedEntry({
              profileId: plan.profileId,
              relativePath,
              sourceSha256: verifiedSourceSha256,
              deviceSha256: operation.expectedDestinationSha256 ?? verifiedSourceSha256,
              bytes: bytes || operation.bytes,
              verifiedAtMs: Date.now(),
            });
          } else if (operation.action === "remove") {
            database.deleteManagedEntry(plan.profileId, relativePath);
          }
        },
      });
      database.finishSyncJob(plan.id, result.state);
      return result;
    } catch (error) {
      database.finishSyncJob(plan.id, "failed");
      throw error;
    } finally {
      activeControllers.delete(plan.id);
    }
  } finally {
    activeSyncProfiles.delete(profile.id);
  }
}

async function runAutoSync(): Promise<void> {
  if (
    isShuttingDown ||
    autoSyncRunning ||
    !database ||
    databaseClosed ||
    database.getBooleanSetting("automatic_sync_paused")
  )
    return;
  autoSyncRunning = true;
  try {
    for (const profile of database.getDeviceProfiles().filter((item) => item.autoSyncEnabled)) {
      if (activeSyncProfiles.has(profile.id)) continue;
      if (database.getRecoveryJobs().some((job) => job.profileId === profile.id)) {
        reportAutomaticSync(
          "waiting",
          "Automatic sync is waiting for recovery review on this device.",
          profile.id,
        );
        continue;
      }
      const matchingVolumes = currentVolumes.filter(
        (item) =>
          item.volumeIdentity === profile.volumeId &&
          item.identityConfidence === "high" &&
          !item.isReadOnly &&
          item.isRemovable,
      );
      if (matchingVolumes.length !== 1) {
        reportAutomaticSync(
          "waiting",
          "Automatic sync is waiting for one uniquely identified writable removable device.",
          profile.id,
        );
        continue;
      }
      const markerCount = await countMatchingMarkers(profile);
      if (markerCount !== 1) {
        reportAutomaticSync(
          "blocked",
          "Automatic sync is blocked because the device marker is missing or ambiguous.",
          profile.id,
        );
        continue;
      }
      try {
        reportAutomaticSync(
          "checking",
          "Checking the library and device for safe additions…",
          profile.id,
        );
        const plan = await buildPlanForDevice(profile.id, matchingVolumes[0].id);
        if (!plan) {
          reportAutomaticSync(
            "waiting",
            "Automatic sync is waiting for a complete library scan.",
            profile.id,
          );
          continue;
        }
        if (!isSafeAutomaticAddPlan(plan)) {
          reportAutomaticSync(
            plan.blocked ? "blocked" : "waiting",
            plan.blocked
              ? `Automatic sync is blocked: ${plan.blockReasons[0] ?? "the plan needs review"}`
              : plan.operations.length === 0
                ? "No new eligible outbound additions were found; the device is already up to date."
                : "Automatic sync found changes that require explicit review.",
            profile.id,
          );
          continue;
        }
        reportAutomaticSync(
          "syncing",
          `Automatic sync started for ${plan.operations.length} eligible outbound addition${plan.operations.length === 1 ? "" : "s"}.`,
          profile.id,
        );
        const approved = createImmutablePlan({
          id: plan.id,
          profileId: plan.profileId,
          libraryRoot: plan.libraryRoot,
          deviceMusicRoot: plan.deviceMusicRoot,
          libraryScanGeneration: plan.libraryScanGeneration,
          deviceScanGeneration: plan.deviceScanGeneration,
          operations: plan.operations.map((operation) => ({ ...operation, approved: true })),
          blocked: plan.blocked,
          blockReasons: plan.blockReasons,
          capacity: plan.capacity,
          libraryEvidenceHash: plan.libraryEvidenceHash,
          deviceEvidenceHash: plan.deviceEvidenceHash,
        });
        plans.set(approved.id, approved);
        const result = await executeStoredPlan(approved.id);
        reportAutomaticSync(
          result.state === "completed" ? "completed" : "failed",
          result.state === "completed"
            ? `Automatic sync completed: ${result.completedOperations} addition${result.completedOperations === 1 ? "" : "s"} verified.`
            : (result.error ?? "Automatic sync stopped safely."),
          profile.id,
        );
      } catch (error: unknown) {
        const message = error instanceof Error ? error.message : "Automatic sync failed.";
        console.error("RockSync automatic sync stopped", error);
        reportAutomaticSync("failed", `Automatic sync stopped: ${message}`, profile.id);
      }
    }
  } finally {
    autoSyncRunning = false;
  }
}

async function chooseLibrary(): Promise<{
  library?: LibraryRecord;
  scan?: ScanResult;
  cancelled: boolean;
}> {
  const result = await dialog.showOpenDialog({
    title: "Choose music library",
    properties: ["openDirectory", "createDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
  const selected = path.resolve(result.filePaths[0]);
  const stat = await fs.lstat(selected);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("The music library must be a real directory.");
  assertLibraryDoesNotOverlapRegisteredDevices(selected);
  const library: LibraryRecord = { id: "primary-library", rootPath: selected };
  database.upsertLibrary(library);
  currentScan = await scanCurrentLibrary();
  void runAutoSync();
  return { library: database.getLibrary(), scan: currentScan, cancelled: false };
}

function createWindow(): BrowserWindow {
  const appIcon = app.isPackaged
    ? path.join(process.resourcesPath, "rocksync-256.png")
    : path.join(__dirname, "../../assets/branding/generated/rocksync-256.png");
  const mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: "RockSync",
    icon: appIcon,
    backgroundColor: "#E9E9E3",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  if (MAIN_WINDOW_VITE_DEV_SERVER_URL) {
    void mainWindow.loadURL(MAIN_WINDOW_VITE_DEV_SERVER_URL);
  } else {
    void mainWindow.loadFile(
      path.join(__dirname, `../renderer/${MAIN_WINDOW_VITE_NAME}/index.html`),
    );
  }
  return mainWindow;
}

app.whenReady().then(async () => {
  database = new AppDatabase(path.join(app.getPath("userData"), "rocksync.sqlite"));
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        ],
      },
    });
  });
  currentScan = database.getScanCache("library:primary");
  await scanCurrentLibrary().catch(() => undefined);
  database.markInterruptedJobs();
  await refreshMountedVolumes(false);
  volumePollTimer = setInterval(() => void refreshMountedVolumes(), 5000);
  mainWindow = createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => {
  isShuttingDown = true;
  if (volumePollTimer) clearInterval(volumePollTimer);
  if (!databaseClosed) {
    databaseClosed = true;
    database?.close();
  }
});

ipcMain.handle("app:get-snapshot", (event) => {
  assertTrustedSender(event);
  return getSnapshot();
});
ipcMain.handle("library:choose", (event) => {
  assertTrustedSender(event);
  return chooseLibrary();
});
ipcMain.handle("library:scan", (event) => {
  assertTrustedSender(event);
  return scanCurrentLibrary().then((scan) => {
    if (scan) void runAutoSync();
    return scan;
  });
});
ipcMain.handle("device:list-volumes", async (event) => {
  assertTrustedSender(event);
  return refreshMountedVolumes();
});
ipcMain.handle("device:scan", async (event, profileId: unknown, volumeId: unknown) => {
  assertTrustedSender(event);
  if (typeof profileId !== "string" || typeof volumeId !== "string")
    throw new Error("Invalid device scan scope.");
  const { profile, volume, musicRoot } = getMountedProfile(profileId, volumeId);
  await assertNoLinkComponents(volume.mountPath, musicRoot, false);
  const marker = await readDeviceMarker(musicRoot);
  if (!marker || marker.markerId !== profile.markerId)
    throw new Error("The mounted device marker is missing or does not match this profile.");
  if ((await countMatchingMarkers(profile)) !== 1)
    throw new Error("This device marker is duplicated or ambiguous; scan stopped.");
  const result = await scanDirectory(musicRoot, { rootKind: "device" });
  database.saveScanCache(`device:${profile.id}`, result);
  return result;
});
ipcMain.handle("device:choose-music-directory", async (event, volumeId: unknown) => {
  assertTrustedSender(event);
  if (typeof volumeId !== "string") throw new Error("Invalid volume.");
  const volume = currentVolumes.find((item) => item.id === volumeId);
  if (!volume) throw new Error("The selected volume is no longer mounted.");
  const result = await dialog.showOpenDialog({
    title: "Choose authorised device music directory",
    defaultPath: path.join(volume.mountPath, "Music"),
    properties: ["openDirectory"],
  });
  if (result.canceled || result.filePaths.length === 0) return { cancelled: true };
  const selected = path.resolve(result.filePaths[0]);
  const relative = path.relative(volume.mountPath, selected);
  if (relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Choose a directory on or below the selected volume.");
  return { cancelled: false, relativePath: relative.split(path.sep).join("/") };
});
ipcMain.handle("device:register", async (event, input: unknown) => {
  assertTrustedSender(event);
  if (!input || typeof input !== "object") throw new Error("Invalid device registration.");
  const value = input as {
    volumeId?: unknown;
    label?: unknown;
    musicRelativePath?: unknown;
  };
  if (
    typeof value.volumeId !== "string" ||
    typeof value.label !== "string" ||
    typeof value.musicRelativePath !== "string"
  )
    throw new Error("Invalid device registration.");
  if (value.label.length > 100) throw new Error("The device name is too long.");
  const volume = currentVolumes.find((item) => item.id === value.volumeId);
  if (!volume || volume.isReadOnly)
    throw new Error("The selected volume is unavailable or read-only.");
  if (!volume.volumeIdentity || volume.identityConfidence !== "high")
    throw new Error(
      "This volume has no confident OS-provided identity. Registration and writes are blocked.",
    );
  const relative = normaliseRelativePath(value.musicRelativePath);
  if (relative) {
    const relativeCheck = validateRelativePath(relative);
    if (!relativeCheck.ok) throw new Error(relativeCheck.reason);
  }
  const library = database.getLibrary();
  const selectedMusicRoot = path.resolve(volume.mountPath, ...relative.split("/"));
  if (library) assertRootsDoNotOverlap(library.rootPath, selectedMusicRoot);
  const profile = await registerDevice({
    volumeRoot: volume.mountPath,
    musicRelativePath: value.musicRelativePath,
    label: value.label,
    volumeId: volume.volumeIdentity,
  });
  database.upsertDeviceProfile(profile);
  return profile;
});
ipcMain.handle("device:set-auto-sync", (event, profileId: unknown, enabled: unknown) => {
  assertTrustedSender(event);
  if (typeof profileId !== "string" || typeof enabled !== "boolean")
    throw new Error("Invalid automatic sync setting.");
  const profile = database.getDeviceProfiles().find((item) => item.id === profileId);
  if (!profile) throw new Error("The device profile is not registered.");
  if (
    enabled &&
    currentVolumes.some(
      (volume) => volume.volumeIdentity === profile.volumeId && !volume.isRemovable,
    )
  )
    throw new Error("Automatic sync is disabled for fixed volumes; use explicit review instead.");
  database.upsertDeviceProfile({ ...profile, autoSyncEnabled: enabled });
  if (enabled) void runAutoSync();
  return database.getDeviceProfiles().find((item) => item.id === profileId);
});
ipcMain.handle("device:rename-profile", (event, profileId: unknown, label: unknown) => {
  assertTrustedSender(event);
  if (typeof profileId !== "string" || typeof label !== "string")
    throw new Error("Invalid device profile name.");
  const cleanLabel = label.trim();
  if (!cleanLabel || cleanLabel.length > 100) throw new Error("The device name is invalid.");
  assertKnownProfile(profileId);
  const profile = database.renameDeviceProfile(profileId, cleanLabel);
  if (!profile) throw new Error("The device profile is not registered.");
  return profile;
});
ipcMain.handle("settings:set-auto-sync-paused", (event, paused: unknown) => {
  assertTrustedSender(event);
  if (typeof paused !== "boolean") throw new Error("Invalid automatic sync pause setting.");
  database.setBooleanSetting("automatic_sync_paused", paused);
  if (!paused) void runAutoSync();
  return paused;
});
ipcMain.handle("selection:set-rules", (event, rules: unknown, profileId: unknown) => {
  assertTrustedSender(event);
  if (!Array.isArray(rules) || rules.some((rule) => !rule || typeof rule !== "object"))
    throw new Error("Invalid selection rules.");
  const safeRules = rules as SelectionRule[];
  if (safeRules.length > 10000) throw new Error("Too many selection rules.");
  if (
    safeRules.some(
      (rule) =>
        !["include", "exclude"].includes(rule.state) ||
        !["folder", "file"].includes(rule.scope) ||
        typeof rule.relativePath !== "string" ||
        rule.relativePath.length > 1024,
    )
  ) {
    throw new Error("Invalid selection rules.");
  }
  const safeProfileId =
    typeof profileId === "string" && profileId.length > 0 ? profileId : "development-device";
  assertKnownProfile(safeProfileId);
  safeRules.forEach((rule) => {
    if (!rule.relativePath && rule.scope !== "folder")
      throw new Error("The library root can only be used as a folder selection.");
    if (rule.relativePath) {
      const validation = validateRelativePath(rule.relativePath);
      if (!validation.ok) throw new Error(validation.reason);
    }
  });
  database.replaceSelectionRules(safeRules, safeProfileId);
  void runAutoSync();
  return database.getSelectionRules(safeProfileId);
});
ipcMain.handle("selection:get-rules", (event, profileId: unknown) => {
  assertTrustedSender(event);
  if (typeof profileId !== "string" || profileId.length === 0) throw new Error("Invalid profile.");
  assertKnownProfile(profileId);
  return database.getSelectionRules(profileId);
});
ipcMain.handle("plan:build", (event, profileId: unknown, volumeId: unknown) => {
  assertTrustedSender(event);
  if (typeof profileId !== "string" || typeof volumeId !== "string")
    throw new Error("Invalid plan scope.");
  assertKnownProfile(profileId);
  return buildPlanForDevice(profileId, volumeId);
});
ipcMain.handle("plan:review", (event, planId: unknown, operationIds: unknown) => {
  assertTrustedSender(event);
  if (
    typeof planId !== "string" ||
    !Array.isArray(operationIds) ||
    operationIds.some((id) => typeof id !== "string")
  )
    throw new Error("Invalid plan approval.");
  const plan = plans.get(planId);
  if (!plan) throw new Error("The plan has expired; build a fresh plan.");
  const approved = new Set(operationIds as string[]);
  if ([...approved].some((id) => !plan.operations.some((operation) => operation.id === id)))
    throw new Error("The review contains an operation that is not in the plan.");
  const reviewed = createImmutablePlan({
    id: plan.id,
    profileId: plan.profileId,
    libraryRoot: plan.libraryRoot,
    deviceMusicRoot: plan.deviceMusicRoot,
    libraryScanGeneration: plan.libraryScanGeneration,
    deviceScanGeneration: plan.deviceScanGeneration,
    operations: plan.operations.map((operation) => ({
      ...operation,
      approved: !operation.requiresApproval || approved.has(operation.id),
    })),
    blocked: plan.blocked,
    blockReasons: plan.blockReasons,
    capacity: plan.capacity,
    libraryEvidenceHash: plan.libraryEvidenceHash,
    deviceEvidenceHash: plan.deviceEvidenceHash,
  });
  plans.set(reviewed.id, reviewed);
  return reviewed;
});
ipcMain.handle("plan:execute", (event, planId: unknown) => {
  assertTrustedSender(event);
  if (typeof planId !== "string") throw new Error("Invalid plan.");
  return executeStoredPlan(planId);
});
ipcMain.handle("plan:cancel", (event, planId: unknown) => {
  assertTrustedSender(event);
  if (typeof planId !== "string") throw new Error("Invalid plan.");
  activeControllers.get(planId)?.abort();
});
ipcMain.handle("settings:set-theme", (event, theme: unknown) => {
  assertTrustedSender(event);
  if (!["light", "dark", "system"].includes(String(theme))) throw new Error("Invalid theme.");
});
ipcMain.handle("recovery:list", async (event) => {
  assertTrustedSender(event);
  return getRecoveryDetails();
});
ipcMain.handle("recovery:restore", async (event, jobId: unknown, operationId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string" || typeof operationId !== "string")
    throw new Error("Invalid recovery operation.");
  return withRecoveryContext(jobId, operationId, "restore");
});
ipcMain.handle("recovery:cleanup", async (event, jobId: unknown, operationId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string" || typeof operationId !== "string")
    throw new Error("Invalid recovery operation.");
  return withRecoveryContext(jobId, operationId, "cleanup");
});
ipcMain.handle("recovery:cleanup-all", async (event) => {
  assertTrustedSender(event);
  return cleanupAllRecovery();
});
ipcMain.handle("recovery:export-log", async (event, jobId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string") throw new Error("Invalid recovery job.");
  const detail = (await getRecoveryDetails()).find((item) => item.job.jobId === jobId);
  if (!detail) throw new Error("The recovery job no longer exists.");
  const contents = `${JSON.stringify(
    {
      product: "RockSync",
      jobId: detail.job.jobId,
      state: detail.job.state,
      createdAtMs: detail.job.createdAtMs,
      files: detail.files.map((file) => ({
        pathHash: createHash("sha256").update(file.relativePath).digest("hex").slice(0, 16),
        state: file.state,
        backupBytes: file.backupBytes.toString(),
        backupVerified: file.backupVerified,
        destinationState: file.destinationState,
        message: file.message,
      })),
    },
    null,
    2,
  )}\n`;
  const result = await dialog.showSaveDialog({
    title: "Export redacted recovery log",
    defaultPath: `rocksync-recovery-${jobId.slice(0, 8)}.json`,
    filters: [{ name: "JSON", extensions: ["json"] }],
  });
  if (result.canceled || !result.filePath) throw new Error("Recovery log export cancelled.");
  await fs.writeFile(result.filePath, contents, { encoding: "utf8", flag: "wx" });
  return { path: result.filePath, contents };
});
ipcMain.handle("shell:show-path", (event, value: unknown) => {
  assertTrustedSender(event);
  if (typeof value !== "string") throw new Error("Invalid path.");
  const knownRoots = [
    database.getLibrary()?.rootPath,
    ...currentVolumes.map((volume) => volume.mountPath),
  ].filter((root): root is string => Boolean(root));
  if (!knownRoots.some((root) => rootsOverlap(root, value)))
    throw new Error("Path is outside RockSync roots.");
  return shell.openPath(value);
});
