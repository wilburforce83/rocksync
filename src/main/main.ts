import { LocalMedia, scheme } from "../music/media";
import {
  readPlaylist,
  resolveEntries,
  desktopBytes,
  localPlaylistPath,
} from "../music/interchange";
import { z } from "zod";
import {
  rockboxBytes,
  sameStorage,
  cataloguePath,
  checkCatalogue,
  desiredTracks,
  planCatalogue,
  checkDependencies,
  existingHash,
} from "../music/rockbox";
import { exists } from "../organise/folders";
import { MusicCatalogue } from "../music/catalogue";
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  nativeTheme,
  protocol,
  session,
  shell,
  type IpcMainInvokeEvent,
} from "electron";
import path from "node:path";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import started from "electron-squirrel-startup";
import type { Organiser, Context as AlbumContext } from "../organise/service";
import { installMenu } from "./menu";
import { AppDatabase } from "../db/database";
import { readUsbMbps } from "../devices/link-speed";
import { Mounts } from "../devices/mounts";
import { listMountedVolumes, confirmVolumes } from "../devices/volumes";
import { readDeviceMarker, registerDevice } from "../devices/registration";
import { scanDirectory, sha256File } from "../filesystem/scan";
import { readCapacity } from "../filesystem/space";
import { isAudioPath } from "../domain/library-stats";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { isAllowedMusicFile, validateRelativePath } from "../filesystem/path-guard";
import { normaliseRelativePath, pathIdentity } from "../domain/selection";
import { isDeferred, buildPlan as buildDomainPlan } from "../domain/planner";
import { isSafeAutomaticAddPlan } from "../domain/autosync";
import { createImmutablePlan, hashEvidence } from "../domain/plan";
import { describeVolume } from "../sync/io";
import { assignMethods } from "../sync/methods";
import { calculateCapacity } from "../domain/capacity";
import { executePlan as executeSyncPlan } from "../sync/executor";
import {
  cleanupRecoveryOperation,
  cleanupRecoveryOperations,
  describeRecoveryJob,
  restoreRecoveryOperation,
  restoreRecoveryOperations,
} from "../sync/recovery";
import { SyncSessions } from "../sync/sessions";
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
  type SyncPlan,
  type RecoveryDetail,
  type RecoveryCleanupSummary,
  type PlanProgressPhase,
  type PlanMode,
} from "../shared/types";

if (started) app.quit();
protocol.registerSchemesAsPrivileged([
  { scheme, privileges: { standard: true, secure: true, stream: true } },
]);
const media = new LocalMedia(() =>
  currentScan &&
  catalogue?.scan === currentScan &&
  currentScan.root === database.getLibrary()?.rootPath
    ? catalogue
    : undefined,
);

let database: AppDatabase;
let catalogue: MusicCatalogue | undefined;
let currentScan: ScanResult | undefined;
// Cached rows are for browsing only. Only a live scan can populate currentScan.
let startupCache: ScanResult | undefined;
let startupRefresh: Promise<void> | undefined;
let currentVolumes: MountedVolume[] = [];
const plans = new Map<string, SyncPlan>();
const sessions = new SyncSessions();
const mounts = new Mounts(() => discovery);
const planEvidence = new Map<
  string,
  {
    paths: Set<string>;
    devicePaths?: Set<string>;
    playlistOnly: boolean;
    removalOnly: boolean;
    assertMount: () => Promise<void>;
  }
>();
const fileHashCache = new Map<string, { version: string; sha256: string }>();
let autoSyncRunning = false;
let isShuttingDown = false;
let databaseClosed = false;
let volumePollTimer: NodeJS.Timeout | undefined;
let mainWindow: BrowserWindow | undefined;
let lastAutomaticSyncStatusKey = "";
const shutdown = new AbortController();
const pending = new Set<Promise<unknown>>();
let discovery: Promise<MountedVolume[]> | undefined;
let lastMounts: string | undefined;
let manualPlanning: AbortController | undefined;
let activeCommands = 0;
let libraryTask:
  | { kind: "organise" | "tags"; stop: AbortController; attached: Set<string> }
  | undefined;
let albumPlan: { organiser: Organiser; device: boolean } | undefined;
const librarySafeChannels = new Set([
  "organise:stop",
  "tags:stop",
  "music:page",
  "playlist:tracks",
  "music:search",
  "music:stop",
  "app:get-snapshot",
  "device:list-volumes",
  "window:appearance",
  "recovery:list",
  "selection:get-rules",
]);

function track<T>(task: Promise<T>): Promise<T> {
  pending.add(task);
  return task.finally(() => pending.delete(task));
}

function handle(channel: string, handler: Parameters<typeof ipcMain.handle>[1]): void {
  ipcMain.handle(channel, (event, ...args) => {
    if (isShuttingDown) throw new Error("RockSync is closing.");
    if (!librarySafeChannels.has(channel)) {
      if (libraryTask) throw new Error("Wait for the current library operation to finish.");
      if (channel !== "organise:apply") albumPlan = undefined;
    }
    const result = handler(event, ...args);
    if (!(result instanceof Promise)) return result;
    if (librarySafeChannels.has(channel)) return track(result);
    // Also exclude commands already in flight when a preview or move starts,
    // including folder pickers, device registration and manual rescans.
    activeCommands++;
    return track(
      result.finally(() => {
        activeCommands--;
      }),
    );
  });
}

interface AutoCheck {
  profileIds?: Set<string>;
  refreshLibrary?: boolean;
}

function requestAutoSync(check: AutoCheck = {}): void {
  if (!isShuttingDown)
    void track(runAutoSync(check)).catch((error) => {
      reportAutomaticSync(
        "failed",
        error instanceof Error ? error.message : "Automatic sync failed.",
      );
    });
}

function sendToWindow(channel: string, value: unknown): void {
  if (
    !isShuttingDown &&
    mainWindow &&
    !mainWindow.isDestroyed() &&
    !mainWindow.webContents.isDestroyed()
  )
    mainWindow.webContents.send(channel, value);
}

function reportAutomaticSync(
  state: AutomaticSyncState,
  message: string,
  profileId?: string,
  planId?: string,
): void {
  const key = `${state}:${profileId ?? ""}:${message}`;
  if (key === lastAutomaticSyncStatusKey) return;
  lastAutomaticSyncStatusKey = key;
  const status: AutomaticSyncStatus = {
    planId,
    state,
    profileId,
    message,
    updatedAtMs: Date.now(),
  };
  sendToWindow("sync:auto-status", status);
}

function reportPlanProgress(
  phase: PlanProgressPhase,
  completed: number,
  total: number,
  relativePath?: string,
): void {
  sendToWindow("plan:progress", { phase, completed, total, relativePath });
}

async function listVolumesSafely(): Promise<MountedVolume[] | undefined> {
  // Retry a failed enumeration once. A successful empty list is an observed
  // removal and must never be retried away, even on an immediate reconnect.
  for (let attempt = 0; attempt < 2 && !isShuttingDown; attempt++) {
    try {
      return await listMountedVolumes();
    } catch {
      // No trustworthy observation. Mount checks wait for discovery to finish.
    }
  }
  return undefined;
}

function mountSignature(volumes: MountedVolume[]) {
  return JSON.stringify(
    volumes
      .map((v) =>
        JSON.stringify([
          v.id,
          v.volumeIdentity,
          v.mountPath,
          v.identityConfidence,
          v.isReadOnly,
          v.isRemovable,
        ]),
      )
      .sort(),
  );
}

function refreshMountedVolumes(triggerAutoSync = true): Promise<MountedVolume[]> {
  if (isShuttingDown) return Promise.resolve(currentVolumes);
  if (discovery) return discovery;
  discovery = track(
    listVolumesSafely().then(async (discovered) => {
      if (isShuttingDown) return currentVolumes;
      const next = discovered && (await confirmVolumes(currentVolumes, discovered));
      if (isShuttingDown) return currentVolumes;
      const previous = currentVolumes;
      mounts.observe(next);
      currentVolumes = next ?? [];
      // Free space changes during every copy. Only a mount/identity change should
      // start another automatic comparison. Scan and selection changes trigger their own.
      const signature = mountSignature(currentVolumes);
      if (signature !== lastMounts) fileHashCache.clear();
      if (triggerAutoSync && !startupRefresh && signature !== lastMounts) {
        const initial = lastMounts === undefined;
        lastMounts = signature;
        const profileIds = new Set<string>();
        let refreshLibrary = false;
        for (const profile of database.getDeviceProfiles()) {
          if (!profile.autoSyncEnabled || !profile.volumeId || profile.syncPaused) continue;
          const matches = (v: MountedVolume) => v.volumeIdentity === profile.volumeId;
          const attached = currentVolumes.filter(matches);
          if (!attached.length) continue;
          const changed = mountSignature(attached) !== mountSignature(previous.filter(matches));
          if (initial || changed) profileIds.add(profile.id);
          if (changed) refreshLibrary = true;
        }
        // A slow tag check must not consume the only attachment event.
        if (libraryTask?.kind === "tags") {
          for (const id of profileIds) libraryTask.attached.add(id);
        } else if (profileIds.size) requestAutoSync({ profileIds, refreshLibrary });
      }
      return currentVolumes;
    }),
  ).finally(() => {
    discovery = undefined;
  });
  return discovery;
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
      const catalogue = database.exports.directory(profile.id);
      if (catalogue)
        assertRootsDoNotOverlap(libraryRoot, resolveAuthorisedPath(volume.mountPath, catalogue));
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
  const library = database.getLibrary();
  const pendingAlbums: Record<string, number> = {};
  if (library)
    for (const { profile } of database.pendingAlbums(library.rootPath)) {
      if (profile) pendingAlbums[profile] = (pendingAlbums[profile] ?? 0) + 1;
    }
  return {
    library,
    pendingAlbums,
    scan: currentScan ?? startupCache,
    refreshing: Boolean(startupRefresh),
    rules: database.getSelectionRules(activeProfileId),
    volumes: currentVolumes,
    deviceProfiles,
    activeProfileId,
    writePolicy: "review-required",
    recoveryJobs: database.getRecoveryJobs().map((job) => ({
      jobId: job.jobId,
      profileId: job.profileId,
      state: job.state,
      createdAtMs: job.createdAtMs,
      operations: job.operations,
    })),
  };
}

function getRecoveryDetails(): RecoveryDetail[] {
  const profiles = database.getDeviceProfiles();
  return database.getRecoveryJobs().map((job) => {
    const profile = profiles.find((item) => item.id === job.profileId);
    const deviceAvailable = Boolean(
      profile &&
      currentVolumes.filter(
        (volume) =>
          volume.volumeIdentity === profile.volumeId &&
          volume.identityConfidence === "high" &&
          !volume.isReadOnly,
      ).length === 1,
    );
    return describeRecoveryJob({ ...job, deviceAvailable });
  });
}

let recovering = false;
let restoring: { jobId: string; stop: AbortController } | undefined;

async function runRecovery<T>(work: () => Promise<T>): Promise<T> {
  if (startupRefresh)
    throw new Error("Wait for device discovery to finish before changing recovery files.");
  if (recovering || sessions.busy || autoSyncRunning || manualPlanning)
    throw new Error("Wait for the current transfer or cleanup to finish.");
  recovering = true;
  try {
    return await work();
  } finally {
    recovering = false;
  }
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
  await assertNoLinkComponents(volume.mountPath, musicRoot, false);
  if ((await countMatchingMarkers(profile)) !== 1)
    throw new Error("Reconnect the device with its original, unique RockSync marker.");
  const libraryRoot = database.getLibrary()?.rootPath;
  if (libraryRoot) assertRootsDoNotOverlap(libraryRoot, musicRoot);
  const assertMount = await mounts.bind(volume, musicRoot);
  const job = stored;
  const context = {
    job,
    deviceRoot: musicRoot,
    catalogue: catalogueGrant(volume, profile, libraryRoot),
    libraryRoot,
    recoveryRoot: path.join(musicRoot, ".rocksync-recovery", jobId),
    reserveBytes: (await readCapacity(musicRoot)).reserveBytes,
    journal: new SqliteJournal(database),
    assertCurrentDevice: async () => {
      await assertMount();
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
        throw new Error(
          "Recovery stopped because RockSync could not verify a unique writable device.",
        );
      await assertNoLinkComponents(volume.mountPath, musicRoot, false);
      if ((await readDeviceMarker(musicRoot))?.markerId !== profile.markerId)
        throw new Error("The recovery device marker does not match the registered profile.");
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
  const updated = getRecoveryDetails();
  const detail = updated.find((item) => item.job.jobId === jobId);
  if (!detail) throw new Error("Recovery state could not be reloaded.");
  if (action === "cleanup" && detail.files.every((file) => file.state === "cleaned"))
    database.setRecoveryJobState(jobId, "resolved");
  return detail;
}

async function cleanupAllRecovery(): Promise<RecoveryCleanupSummary> {
  const jobs = database.getRecoveryJobs();
  let cleanedOperations = 0;
  let failedOperations = 0;
  const errors: string[] = [];

  for (const stored of jobs) {
    const remaining = stored.operations.filter((entry) => entry.state !== "cleaned");
    if (!remaining.length) {
      database.setRecoveryJobState(stored.jobId, "resolved");
      continue;
    }
    try {
      const { job, context } = await createRecoveryContext(stored.jobId);
      const result = await cleanupRecoveryOperations(
        context,
        remaining.map((operation) => operation.operationId),
      );
      cleanedOperations += result.cleaned;
      failedOperations += result.errors.length;
      errors.push(
        ...result.errors.map(
          (error) => `${job.jobId.slice(0, 8)} / ${error.operationId}: ${error.message}`,
        ),
      );
      if (!result.errors.length && result.cleaned === remaining.length)
        database.setRecoveryJobState(job.jobId, "resolved");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Recovery cleanup failed.";
      failedOperations += remaining.length;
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
  if (database.albumMoves(library.rootPath).length) {
    media.revoke();
    catalogue?.stop.abort();
    currentScan = undefined;
    const { reconcileLibrary } = await import("../organise/service");
    await reconcileLibrary(database, library.rootPath, shutdown.signal);
  }
  const result = await scanDirectory(library.rootPath, {
    rootKind: "library",
    signal: shutdown.signal,
  }).catch((error) => {
    media.revoke();
    catalogue?.stop.abort();
    currentScan = undefined;
    throw error;
  });
  if (database.getLibrary()?.rootPath !== result.root || isShuttingDown)
    throw new Error("Library changed.");
  currentScan = result;
  startIndex(result);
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
  profileId: string,
  pathsToHash?: ReadonlySet<string>,
  onProgress?: (progress: { completed: number; total: number; relativePath: string }) => void,
  signal = shutdown.signal,
): Promise<Map<string, FileEvidence>> {
  if (!scan.complete) throw new Error("A complete scan is required before a plan can be built.");
  const files = new Map<string, FileEvidence>();
  if (pathsToHash?.size === 0) {
    signal.throwIfAborted();
    for (const entry of scan.entries)
      if (entry.kind === "file") files.set(entry.relativePath, entry);
    return files;
  }
  const caps = await describeVolume(root);
  const canReuse = caps.exclusive && !caps.fat && !caps.exfat;
  const prior = new Map(
    canReuse
      ? database.getManagedEntries(profileId).map((entry) => [entry.relativePath, entry])
      : [],
  );
  const hashPaths = pathsToHash && new Set([...pathsToHash].map(pathIdentity));
  const hashableEntries = scan.entries.filter(
    (entry) =>
      entry.kind === "file" && (!hashPaths || hashPaths.has(pathIdentity(entry.relativePath))),
  );
  const total = hashableEntries.length;
  let completed = 0;
  let lastReport = 0;
  const report = (relativePath: string) => {
    completed++;
    const now = Date.now();
    if (completed === total || now - lastReport >= 100) {
      lastReport = now;
      onProgress?.({ completed, total, relativePath });
    }
  };
  for (const entry of scan.entries) {
    signal.throwIfAborted();
    if (entry.kind !== "file") continue;
    if (hashPaths && !hashPaths.has(pathIdentity(entry.relativePath))) {
      files.set(entry.relativePath, { ...entry });
      continue;
    }
    const filePath = path.resolve(root, ...entry.relativePath.split("/"));
    const key = JSON.stringify([profileId, scan.rootKind, filePath]);
    const version = canReuse && entry.version;
    const cached = fileHashCache.get(key);
    const baseline = prior.get(entry.relativePath);
    let sha256 = version && cached?.version === version ? cached.sha256 : undefined;
    if (!sha256 && version && baseline && baseline.bytes === entry.bytes) {
      if (scan.rootKind === "library" && baseline.sourceVersion === version)
        sha256 = baseline.sourceSha256;
      if (scan.rootKind === "device" && baseline.deviceVersion === version)
        sha256 = baseline.deviceSha256;
    }
    if (!sha256) {
      await assertNoLinkComponents(root, filePath, false);
      sha256 = await sha256File(filePath, signal, entry);
      if (version) {
        if (fileHashCache.size >= 50000) fileHashCache.delete(fileHashCache.keys().next().value!);
        fileHashCache.set(key, { version, sha256 });
      }
    }
    files.set(entry.relativePath, { ...entry, sha256 });
    report(entry.relativePath);
  }
  return files;
}

function restrictEvidence(
  files: Map<string, FileEvidence>,
  paths: ReadonlySet<string>,
): Map<string, FileEvidence> {
  const identities = new Set([...paths].map(pathIdentity));
  return new Map([...files].filter(([relativePath]) => identities.has(pathIdentity(relativePath))));
}

function indexEvidence(files: Map<string, FileEvidence>) {
  return new Map(
    [...files].map(([relativePath, evidence]) => [pathIdentity(relativePath), evidence]),
  );
}

async function assertFreshPlanEvidence(plan: SyncPlan, signal: AbortSignal): Promise<void> {
  if (!plan.libraryEvidenceHash || !plan.deviceEvidenceHash)
    throw new Error("The plan has no complete evidence fingerprint; build a fresh plan.");
  const libraryScan = await scanDirectory(plan.libraryRoot, { rootKind: "library", signal });
  const deviceScan = await scanDirectory(plan.deviceMusicRoot, { rootKind: "device", signal });
  const evidence = planEvidence.get(plan.id);
  const scannedDeviceFiles = await hashScanFiles(
    plan.deviceMusicRoot,
    deviceScan,
    plan.profileId,
    evidence?.devicePaths,
    (progress) =>
      reportPlanProgress(
        "hashing-device",
        progress.completed,
        progress.total,
        progress.relativePath,
      ),
    signal,
  );
  const deviceFiles = evidence?.playlistOnly
    ? restrictEvidence(scannedDeviceFiles, evidence.devicePaths ?? new Set())
    : scannedDeviceFiles;
  const scannedLibraryFiles = await hashScanFiles(
    plan.libraryRoot,
    libraryScan,
    plan.profileId,
    evidence?.paths,
    (progress) =>
      reportPlanProgress(
        "hashing-library",
        progress.completed,
        progress.total,
        progress.relativePath,
      ),
    signal,
  );
  const libraryFiles = evidence?.playlistOnly
    ? restrictEvidence(scannedLibraryFiles, evidence.paths)
    : scannedLibraryFiles;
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
  signal = shutdown.signal,
  {
    removalScope,
    automatic = false,
    mode = "full",
  }: { removalScope?: Set<string>; automatic?: boolean; mode?: PlanMode } = {},
): Promise<SyncPlan | undefined> {
  const addOnly = mode === "add-only";
  const playlistOnly = mode === "playlist";
  const fastAddOnly = automatic || addOnly;
  if (startupRefresh) throw new Error("Wait for the library refresh to finish.");
  if (recovering || database.hasRecoveryJobs(profileId))
    throw new Error("Resolve the interrupted sync before preparing another transfer.");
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
  const assertMount = await mounts.bind(volume, musicRoot, library.rootPath);
  const startedScan = currentScan;
  if (!startedScan.complete)
    throw new Error("A complete library scan is required before planning.");
  if (!automatic) reportPlanProgress("scanning-device", 0, 1);
  const deviceScan = await scanDirectory(musicRoot, {
    rootKind: "device",
    signal,
    onProgress: automatic
      ? (count) =>
          reportAutomaticSync(
            "checking",
            `Reading file details on ${profile.label} · ${count.toLocaleString()} found`,
            profile.id,
          )
      : undefined,
  });
  if (!automatic) reportPlanProgress("scanning-device", 1, 1);
  // An empty set retains every path in the evidence and collision checks
  // but reads no song bodies. Preflight must use exactly the same scope.
  if (database.albumMoves(library.rootPath).length)
    throw new Error("Open Organise to resolve the interrupted album move first.");
  const deferredFolders = new Set(
    database
      .albumMoves(library.rootPath, profileId)
      .flatMap(({ from, to }) => [from, to])
      .map((p) => pathIdentity(p).toLowerCase()),
  );
  const managedEntries = database.getManagedEntries(profileId);
  const managed = new Set(managedEntries.map((entry) => pathIdentity(entry.relativePath)));
  const rules = database.getSelectionRules(profileId);
  const status = database.exports.status(profileId, library.rootPath);
  const lists =
    !automatic && status.ids.length
      ? database.playlists.list(library.rootPath).filter((p) => status.ids.includes(p.id))
      : [];
  const desired = desiredTracks(lists, rules, removalScope);
  const desiredIdentities = new Set([...desired.tracks].map(pathIdentity));
  if (playlistOnly && !lists.length && !status.exports.some((entry) => entry.remove))
    desired.conflicts.push("No playlists are assigned to this device.");
  let devicePaths = playlistOnly
    ? new Set(desired.tracks)
    : fastAddOnly
      ? new Set<string>()
      : removalScope;
  if (!devicePaths && deferredFolders.size) {
    // Keep pending paths in collision and inventory evidence without reading
    // their audio again when the user chooses Review other files.
    devicePaths = new Set(
      deviceScan.entries
        .filter((e) => e.kind === "file" && !isDeferred(e.relativePath, deferredFolders))
        .map((e) => e.relativePath),
    );
  }
  const scannedDeviceFiles = await hashScanFiles(
    musicRoot,
    deviceScan,
    profileId,
    devicePaths,
    (progress) =>
      reportPlanProgress(
        "hashing-device",
        progress.completed,
        progress.total,
        progress.relativePath,
      ),
    signal,
  );
  const deviceFiles = playlistOnly
    ? restrictEvidence(scannedDeviceFiles, devicePaths ?? new Set())
    : scannedDeviceFiles;
  const deviceEvidence = indexEvidence(deviceFiles);
  const libraryHashPaths = playlistOnly
    ? new Set(desired.tracks)
    : fastAddOnly
      ? new Set<string>()
      : (removalScope ?? new Set<string>());
  if (!automatic && !addOnly && !playlistOnly && !removalScope) {
    for (const entry of startedScan.entries) {
      if (
        entry.kind === "file" &&
        !isDeferred(entry.relativePath, deferredFolders) &&
        (desiredIdentities.has(pathIdentity(entry.relativePath)) ||
          deviceEvidence.has(pathIdentity(entry.relativePath)) ||
          managed.has(pathIdentity(entry.relativePath)))
      )
        libraryHashPaths.add(entry.relativePath);
    }
  }
  if (!automatic) reportPlanProgress("hashing-library", 0, libraryHashPaths.size);
  const scannedLibraryFiles = await hashScanFiles(
    library.rootPath,
    startedScan,
    profileId,
    libraryHashPaths,
    (progress) =>
      reportPlanProgress(
        "hashing-library",
        progress.completed,
        progress.total,
        progress.relativePath,
      ),
    signal,
  );
  const libraryFiles = playlistOnly
    ? restrictEvidence(scannedLibraryFiles, libraryHashPaths)
    : scannedLibraryFiles;
  const libraryEvidence = indexEvidence(libraryFiles);
  const baseline = new Map<string, FileEvidence>(
    managedEntries
      .filter((entry) => !playlistOnly || desiredIdentities.has(pathIdentity(entry.relativePath)))
      .map((entry) => [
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
    playlistTracks: desired.tracks,
    deferredFolders,
    library: libraryFiles,
    device: deviceFiles,
    baseline,
    managed,
    automatic: fastAddOnly
      ? new Map(managedEntries.map((entry) => [pathIdentity(entry.relativePath), entry]))
      : undefined,
    removalScope,
    rules,
  });
  const operations: PlanOperation[] = domainResult.operations.map((operation) => ({
    ...operation,
    approved: false,
    ...(!addOnly && desiredIdentities.has(pathIdentity(operation.relativePath))
      ? {
          playlistDependency: true,
          reason: operation.reason + " Required by an assigned playlist.",
        }
      : {}),
    sourceSha256: libraryEvidence.get(pathIdentity(operation.relativePath))?.sha256,
    expectedDestinationSha256: deviceEvidence.get(pathIdentity(operation.relativePath))?.sha256,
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
        sourceSha256: deviceEvidence.get(pathIdentity(comparison.relativePath))?.sha256,
      });
    } else if (comparison.status === "remove") {
      operations.push({
        id: `remove:${comparison.relativePath}`,
        relativePath: comparison.relativePath,
        direction: "device",
        action: "remove",
        reason: removalScope
          ? "Remove this device copy and exclude it from future syncs."
          : comparison.reason,
        removeAndExclude: Boolean(removalScope),
        sourceSha256: libraryEvidence.get(pathIdentity(comparison.relativePath))?.sha256,
        bytes: comparison.bytes,
        requiresApproval: true,
        approved: false,
        expectedDestinationSha256: deviceEvidence.get(pathIdentity(comparison.relativePath))
          ?.sha256,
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
        sourceSha256: libraryEvidence.get(pathIdentity(comparison.relativePath))?.sha256,
        expectedDestinationSha256: deviceEvidence.get(pathIdentity(comparison.relativePath))
          ?.sha256,
      });
    }
  }
  if (removalScope) {
    const confirmed = new Set(
      operations
        .filter(
          (op) =>
            op.action === "remove" &&
            op.removeAndExclude &&
            op.sourceSha256 &&
            op.expectedDestinationSha256 === op.sourceSha256 &&
            database.ownsVerifiedCopy(profileId, op.relativePath, op.sourceSha256),
        )
        .map((op) => pathIdentity(op.relativePath)),
    );
    for (const file of removalScope) {
      if (!confirmed.has(pathIdentity(file)))
        throw new Error(
          `Cannot remove “${file}”. Refresh the device and choose unchanged managed copies with matching library originals.`,
        );
    }
    if (confirmed.size !== operations.length)
      throw new Error("Unexpected operation in removal review.");
  }
  const deviceCaps = await describeVolume(musicRoot);
  const libraryCaps = await describeVolume(library.rootPath);
  assignMethods(operations, deviceCaps, libraryCaps, automatic);
  for (const op of operations) {
    const source = (op.direction === "inbound" ? deviceEvidence : libraryEvidence).get(
      pathIdentity(op.relativePath),
    );
    op.sourceModifiedAtMs = source?.modifiedAtMs;
    op.sourceChangedAtMs = source?.changedAtMs;
  }
  domainResult.blockReasons.push(...desired.conflicts);
  if (
    !automatic &&
    !addOnly &&
    !removalScope &&
    (lists.length || status.exports.some((e) => e.remove))
  ) {
    try {
      if (status.directory) {
        await assertNoLinkComponents(
          volume.mountPath,
          cataloguePath(volume.mountPath, profile.authorisedMusicPath, status.directory),
          false,
        );
        await assertSeparateCatalogue(
          library.rootPath,
          cataloguePath(volume.mountPath, profile.authorisedMusicPath, status.directory),
        );
      }
      await assertMount();
      operations.push(
        ...(await planCatalogue({
          root: library.rootPath,
          mount: volume.mountPath,
          music: profile.authorisedMusicPath,
          status,
          lists,
          library: libraryFiles,
          device: deviceFiles,
          operations,
          exclusive: deviceCaps.exclusive,
          signal,
        })),
      );
    } catch (error) {
      signal.throwIfAborted();
      domainResult.blockReasons.push(
        error instanceof Error ? error.message : "Check the playlist directory.",
      );
    }
  }
  const capacity = await readCapacity(musicRoot);
  const deviceInventory = new Map(
    deviceScan.entries
      .filter((entry): entry is FileEvidence => entry.kind === "file")
      .map((entry) => [pathIdentity(entry.relativePath), entry]),
  );
  const existingManagedBytes = managedEntries.reduce(
    (total, entry) => total + (deviceInventory.get(pathIdentity(entry.relativePath))?.bytes ?? 0n),
    0n,
  );
  const unmanagedMusicBytes = deviceScan.totalBytes - existingManagedBytes;
  const occupiedBytes = capacity.capacityBytes - capacity.freeBytes;
  const otherBytes =
    occupiedBytes > deviceScan.totalBytes ? occupiedBytes - deviceScan.totalBytes : 0n;
  capacity.existingManagedBytes = existingManagedBytes;
  capacity.unmanagedMusicBytes = unmanagedMusicBytes > 0n ? unmanagedMusicBytes : 0n;
  capacity.otherBytes = otherBytes;
  const masterCapacity = await readCapacity(library.rootPath);
  capacity.masterAllocationUnitBytes = masterCapacity.allocationUnitBytes;
  capacity.masterFreeBytes = masterCapacity.freeBytes;
  capacity.masterReserveBytes = masterCapacity.reserveBytes;
  capacity.masterMeasured = masterCapacity.measured;
  const capacityResult = calculateCapacity(
    capacity,
    removalScope
      ? operations
      : operations.filter((op) => !op.unavailable && op.direction === "outbound"),
  );
  signal.throwIfAborted();
  const plan = createImmutablePlan({
    id: newId(),
    profileId,
    libraryRoot: library.rootPath,
    deviceMusicRoot: musicRoot,
    libraryScanGeneration: startedScan.generationId,
    deviceScanGeneration: deviceScan.generationId,
    operations,
    blocked: domainResult.blockReasons.length > 0 || !capacityResult.fits,
    blockReasons: [
      ...domainResult.blockReasons,
      ...(capacityResult.reason ? [capacityResult.reason] : []),
    ],
    capacity: capacityResult,
    libraryEvidenceHash: hashEvidence(libraryFiles),
    deviceEvidenceHash: hashEvidence(deviceFiles),
  });
  await assertMount();
  if (currentScan !== startedScan) throw new Error("The library scan changed during planning.");
  if (automatic) {
    // Share the verified mount's listing with the browser. No second device walk.
    for (const entry of deviceScan.entries)
      if (entry.kind === "file") entry.managed = managed.has(pathIdentity(entry.relativePath));
    sendToWindow("sync:inventory", {
      profileId,
      volumeId,
      volumes: currentVolumes,
      scan: deviceScan,
      library: startedScan,
      rules,
    });
    if (!isSafeAutomaticAddPlan(plan)) return plan;
  }
  for (const stored of plans.values()) {
    if (stored.profileId === profileId && !sessions.has(stored.id)) {
      plans.delete(stored.id);
      planEvidence.delete(stored.id);
    }
  }
  plans.set(plan.id, plan);
  planEvidence.set(plan.id, {
    paths: libraryHashPaths,
    devicePaths,
    playlistOnly,
    removalOnly: !!removalScope,
    assertMount,
  });
  return plan;
}

async function executeStoredPlan(planId: string): Promise<ExecutionReport> {
  const plan = plans.get(planId);
  if (!plan) throw new Error("The reviewed plan is no longer available; build a fresh plan.");
  const profile = database.getDeviceProfiles().find((item) => item.id === plan.profileId);
  if (!profile) throw new Error("The device profile is no longer registered.");
  if (recovering || database.hasRecoveryJobs(profile.id))
    throw new Error("Resolve the interrupted sync before starting another transfer.");
  if (sessions.busy)
    throw new Error(
      "This device is already synchronising. RockSync will continue the current transfer; try again when it finishes.",
    );
  if (isShuttingDown || plan.blocked || !plan.operations.some((op) => op.approved))
    throw new Error("A valid plan with approved changes is required.");
  if (!profile.volumeId) throw new Error("Missing registered volume identity.");
  const evidence = planEvidence.get(plan.id);
  if (!evidence) throw new Error("Review a fresh plan before copying.");
  const session = sessions.begin(plan.id, profile.id, profile.volumeId);
  let startedJob = false;

  try {
    await evidence.assertMount();
    const matchingVolumes = currentVolumes.filter(
      (item) =>
        item.volumeIdentity === profile.volumeId &&
        item.identityConfidence === "high" &&
        !item.isReadOnly,
    );
    if (matchingVolumes.length !== 1)
      throw new Error(
        "RockSync could not verify a unique writable device. Refresh devices and try again.",
      );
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
    await evidence.assertMount();
    const grant = catalogueGrant(matchingVolumes[0], profile, library.rootPath);
    for (const op of plan.operations) {
      if (!op.approved || !op.playlist) continue;
      if (!grant || op.playlist.directory !== grant.directory)
        throw new Error("Review the authorised playlist directory again.");
      const target = await grant.check(op.playlist.identity);
      if (
        (await existingHash(target, op.relativePath, session.signal)) !==
        op.expectedDestinationSha256
      )
        throw new Error("The player playlist changed after review.");
    }
    await assertFreshPlanEvidence(plan, session.signal);
    await evidence.assertMount();
    const capacity = await readCapacity(musicRoot);
    const journal = new SqliteJournal(database);
    session.signal.throwIfAborted();
    session.startCopy();
    database.startSyncJob(plan);
    startedJob = true;
    try {
      const result = await executeSyncPlan({
        plan,
        profile,
        catalogue: grant,
        incomingDirectory: library.rootPath,
        reserveBytes: capacity.reserveBytes,
        journal,
        ownsCopy: (file, hash) => database.ownsVerifiedCopy(profile.id, file, hash),
        signal: session.signal,
        stopRequested: session.stopRequested,
        assertCurrentDevice: async () => {
          await evidence.assertMount();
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
            throw new Error(
              "Sync stopped because RockSync could not verify a unique writable device.",
            );
          await assertNoLinkComponents(currentMatches[0].mountPath, musicRoot, false);
        },
        onTransfer: (progress) => sendToWindow("sync:progress", progress),
      });
      database.finishSyncJob(plan.id, result.state, evidence.removalOnly);
      return result;
    } catch (error) {
      database.finishSyncJob(plan.id, "failed");
      throw error;
    }
  } catch (error) {
    if (!startedJob && session.stopRequested() && session.signal.aborted) {
      database.setBooleanSetting("paused:" + profile.id, true);
      return { state: "paused", completedOperations: 0, verifiedBytes: 0n };
    }
    throw error;
  } finally {
    session.finish();
    plans.delete(plan.id);
    planEvidence.delete(plan.id);
  }
}

async function runAutoSync({ profileIds, refreshLibrary }: AutoCheck): Promise<void> {
  if (
    isShuttingDown ||
    autoSyncRunning ||
    libraryTask ||
    startupRefresh ||
    manualPlanning ||
    recovering ||
    !database ||
    databaseClosed ||
    sessions.busy
  )
    return;
  autoSyncRunning = true;
  try {
    for (const profile of database.getDeviceProfiles().filter((item) => item.autoSyncEnabled)) {
      if (isShuttingDown) return;
      if (profile.syncPaused || sessions.busy || (profileIds && !profileIds.has(profile.id)))
        continue;
      const root = database.getLibrary()?.rootPath;
      if (root && database.albumMoves(root, profile.id).length) {
        reportAutomaticSync(
          "waiting",
          "Review the pending album folders on " + profile.label + " before automatic copying.",
          profile.id,
        );
        continue;
      }
      if (recovering || database.hasRecoveryJobs(profile.id)) {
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
      // buildPlanForDevice verifies the marker and rejects duplicates before
      // reading the inventory. Execution independently checks the marker again.
      try {
        if (refreshLibrary) {
          reportAutomaticSync("checking", "Refreshing library file details…", profile.id);
          await scanCurrentLibrary();
          refreshLibrary = false;
        }
        reportAutomaticSync("checking", `Looking for new files for ${profile.label}…`, profile.id);
        albumPlan = undefined;
        const plan = await buildPlanForDevice(profile.id, matchingVolumes[0].id, shutdown.signal, {
          automatic: true,
        });
        if (!plan) {
          reportAutomaticSync(
            "waiting",
            "Automatic sync is waiting for a complete library scan.",
            profile.id,
          );
          continue;
        }
        if (isShuttingDown) return;
        if (
          sessions.busy ||
          !database
            .getDeviceProfiles()
            .some((item) => item.id === profile.id && item.autoSyncEnabled && !item.syncPaused)
        ) {
          plans.delete(plan.id);
          planEvidence.delete(plan.id);
          reportAutomaticSync("waiting", "Automatic sync is paused.", profile.id);
          continue;
        }
        if (!isSafeAutomaticAddPlan(plan)) {
          reportAutomaticSync(
            plan.blocked ? "blocked" : "waiting",
            plan.blocked
              ? `Automatic sync is blocked: ${plan.blockReasons[0] ?? "the plan needs review"}`
              : plan.operations.length === 0
                ? "No new files to copy. Use Review changes to verify existing tracks."
                : "Automatic sync found changes that require explicit review.",
            profile.id,
          );
          continue;
        }
        reportAutomaticSync(
          "syncing",
          `Automatic sync started for ${plan.operations.length} eligible outbound addition${plan.operations.length === 1 ? "" : "s"}.`,
          profile.id,
          plan.id,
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
        if (result.state === "paused") {
          reportAutomaticSync(
            "paused",
            "Sync stopped. Eject the device using your computer. Choose Resume sync when ready.",
            profile.id,
          );
          return;
        }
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
  media.revoke();
  catalogue?.stop.abort();
  currentScan = undefined;
  database.upsertLibrary(library);
  currentScan = await scanCurrentLibrary();
  requestAutoSync();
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
    backgroundColor: "#1c1e21",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  });

  mainWindow.on("closed", () => media.revoke());
  installMenu(mainWindow);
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

app
  .whenReady()
  .then(() => track(asyncStartup()))
  .catch((error) => {
    if (!isShuttingDown) {
      console.error("RockSync startup failed", error);
      app.quit();
    }
  });

async function asyncStartup() {
  nativeTheme.themeSource = "dark";
  database = new AppDatabase(path.join(app.getPath("userData"), "rocksync.sqlite"));
  protocol.handle(scheme, (request) => media.respond(request));
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        "Content-Security-Policy": [
          "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; media-src rocksync-audio:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
        ],
      },
    });
  });
  database.markInterruptedJobs();
  const cached = database.getScanCache("library:primary");
  if (cached?.rootKind === "library" && cached.root === database.getLibrary()?.rootPath)
    startupCache = cached;
  startupRefresh = Promise.all([
    scanCurrentLibrary().catch(() => undefined),
    refreshMountedVolumes(false),
  ]).then(() => {
    startupCache = undefined;
    startupRefresh = undefined;
  });
  mainWindow = createWindow();
  await startupRefresh;
  if (isShuttingDown) return;
  volumePollTimer = setInterval(() => void refreshMountedVolumes(), 5000);
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) mainWindow = createWindow();
  });
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", (event) => {
  if (databaseClosed) return;
  const firstAttempt = !isShuttingDown;
  isShuttingDown = true;
  if (volumePollTimer) clearInterval(volumePollTimer);
  media.revoke();
  catalogue?.stop.abort();
  shutdown.abort();
  manualPlanning?.abort();
  libraryTask?.stop.abort();
  sessions.cancelAll();
  // Keep Node and SQLite alive until the native drive worker has returned and
  // cancelled transfers have recorded their final journal state.
  if (pending.size) {
    event.preventDefault();
    if (firstAttempt) void Promise.allSettled(pending).then(() => app.quit());
    return;
  }
  databaseClosed = true;
  database?.close();
});

handle("window:appearance", (event, theme: unknown) => {
  assertTrustedSender(event);
  if (theme !== "light" && theme !== "dark") throw new Error("Invalid window appearance.");
  nativeTheme.themeSource = theme;
});

handle("app:get-snapshot", async (event, waitForRefresh: unknown) => {
  assertTrustedSender(event);
  if (waitForRefresh === true && startupRefresh) await startupRefresh;
  return getSnapshot();
});
handle("library:choose", (event) => {
  assertTrustedSender(event);
  if (startupRefresh || autoSyncRunning || sessions.busy)
    throw new Error("Wait for the current check or transfer to finish.");
  return chooseLibrary();
});
handle("library:scan", (event) => {
  assertTrustedSender(event);
  if (startupRefresh) return startupRefresh.then(() => currentScan);
  if (autoSyncRunning || sessions.busy)
    throw new Error("Wait for the current check or transfer to finish.");
  return scanCurrentLibrary().then((scan) => {
    if (scan) requestAutoSync();
    return scan;
  });
});
handle("device:list-volumes", async (event, refresh: unknown) => {
  assertTrustedSender(event);
  return refresh === false ? currentVolumes : refreshMountedVolumes();
});
handle("device:scan", async (event, profileId: unknown, volumeId: unknown) => {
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
  const managed = new Set(
    database.getManagedEntries(profileId).map((entry) => pathIdentity(entry.relativePath)),
  );
  for (const entry of result.entries)
    if (entry.kind === "file") entry.managed = managed.has(pathIdentity(entry.relativePath));
  return result;
});
handle("device:choose-music-directory", async (event, volumeId: unknown) => {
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
handle("device:register", async (event, input: unknown) => {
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
  await mounts.bind(volume, selectedMusicRoot);
  const profile = await registerDevice({
    volumeRoot: volume.mountPath,
    musicRelativePath: value.musicRelativePath,
    label: value.label,
    volumeId: volume.volumeIdentity,
  });
  database.upsertDeviceProfile(profile);
  return profile;
});
handle("device:set-auto-sync", (event, profileId: unknown, enabled: unknown) => {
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
  if (enabled) database.setBooleanSetting("paused:" + profile.id, false);
  if (enabled) requestAutoSync({ profileIds: new Set([profileId]) });
  return database.getDeviceProfiles().find((item) => item.id === profileId);
});
handle("device:rename-profile", (event, profileId: unknown, label: unknown) => {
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
handle("selection:set-rules", (event, rules: unknown, profileId: unknown) => {
  assertTrustedSender(event);
  if (!Array.isArray(rules) || rules.some((rule) => !rule || typeof rule !== "object"))
    throw new Error("Invalid selection rules.");
  const safeRules = rules as SelectionRule[];
  // A removal can leave one file exception per track under a selected artist.
  if (safeRules.length > 10000 + (currentScan?.fileCount ?? 0))
    throw new Error("Too many selection rules.");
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
  if (sessions.busy || manualPlanning || autoSyncRunning)
    throw new Error("Wait for the current sync to finish.");
  database.replaceSelectionRules(safeRules, safeProfileId);
  for (const [id, plan] of plans)
    if (plan.profileId === safeProfileId) {
      plans.delete(id);
      planEvidence.delete(id);
    }
  requestAutoSync({ profileIds: new Set([safeProfileId]) });
  return database.getSelectionRules(safeProfileId);
});
handle("selection:get-rules", (event, profileId: unknown) => {
  assertTrustedSender(event);
  if (typeof profileId !== "string" || profileId.length === 0) throw new Error("Invalid profile.");
  assertKnownProfile(profileId);
  return database.getSelectionRules(profileId);
});
handle(
  "plan:build",
  (event, profileId: unknown, volumeId: unknown, paths?: unknown, mode?: unknown) => {
    assertTrustedSender(event);
    if (typeof profileId !== "string" || typeof volumeId !== "string")
      throw new Error("Invalid plan scope.");
    assertKnownProfile(profileId);
    if (manualPlanning || autoSyncRunning || sessions.busy)
      throw new Error("Wait for the current sync check to finish.");
    const planMode = mode === undefined ? "full" : mode;
    if (!(["full", "add-only", "playlist"] as const).includes(planMode as PlanMode))
      throw new Error("Invalid plan mode.");
    if (planMode !== "full" && paths !== undefined)
      throw new Error("Scoped add plans cannot remove files.");
    if (
      paths !== undefined &&
      (!Array.isArray(paths) ||
        !paths.length ||
        paths.some((file) => {
          if (typeof file !== "string" || !isAllowedMusicFile(file)) return true;
          const safe = validateRelativePath(file);
          return !safe.ok || safe.path !== file;
        }))
    )
      throw new Error("Invalid removal selection.");
    const removalScope = paths ? new Set<string>(paths) : undefined;
    manualPlanning = new AbortController();
    const signal = manualPlanning.signal;
    const speed = removalScope
      ? undefined
      : readUsbMbps(currentVolumes.find((volume) => volume.id === volumeId));
    return buildPlanForDevice(profileId, volumeId, signal, {
      removalScope,
      mode: planMode as PlanMode,
    })
      .then(async (plan) => {
        if (removalScope || !plan || plan.blocked || !plan.operations.length) return plan;
        const usbMbps = await speed;
        signal.throwIfAborted();
        // Display only. Estimates never enter the stored plan or its approval hash.
        return {
          ...plan,
          transferInfo: {
            usbMbps,
            ...database.transferHistory(
              profileId,
              plan.operations.find((op) => op.direction === "outbound")?.method,
              plan.operations.find((op) => op.direction === "inbound")?.method,
            ),
          },
        };
      })
      .finally(() => {
        manualPlanning = undefined;
      });
  },
);
handle("plan:cancel-build", (event) => {
  assertTrustedSender(event);
  manualPlanning?.abort(new Error("Review cancelled. No files were changed."));
});
handle("plan:review", async (event, planId: unknown, operationIds: unknown) => {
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
  const knownIds = new Set(plan.operations.map((op) => op.id));
  if ([...approved].some((id) => !knownIds.has(id)))
    throw new Error("The review contains an operation that is not in the plan.");
  const selected = plan.operations.filter((op) => approved.has(op.id));
  checkDependencies(selected);
  if (selected.some((op) => op.unavailable))
    throw new Error("A selected file cannot be transferred safely.");
  const capacity = await readCapacity(plan.deviceMusicRoot);
  const master = await readCapacity(plan.libraryRoot);
  const budget = calculateCapacity(
    {
      ...capacity,
      masterFreeBytes: master.freeBytes,
      masterReserveBytes: master.reserveBytes,
      masterMeasured: master.measured,
      masterAllocationUnitBytes: master.allocationUnitBytes,
    },
    selected,
  );
  if (!budget.fits) throw new Error(budget.reason);
  if (plans.get(planId) !== plan) throw new Error("The plan changed. Review changes again.");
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
    capacity: budget,
    libraryEvidenceHash: plan.libraryEvidenceHash,
    deviceEvidenceHash: plan.deviceEvidenceHash,
  });
  plans.set(reviewed.id, reviewed);
  return reviewed;
});
handle("plan:execute", (event, planId: unknown) => {
  assertTrustedSender(event);
  if (typeof planId !== "string") throw new Error("Invalid plan.");
  if (autoSyncRunning || manualPlanning)
    throw new Error("Please wait for the current check to finish.");
  return executeStoredPlan(planId);
});
handle("plan:cancel", (event, planId: unknown) => {
  assertTrustedSender(event);
  if (typeof planId !== "string") throw new Error("Invalid plan.");
  sessions.cancel(planId);
});
handle("plan:finish-empty", (event, id: unknown) => {
  assertTrustedSender(event);
  const plan = typeof id === "string" ? plans.get(id) : undefined;
  if (!plan || plan.operations.length || plan.blocked || sessions.busy)
    throw new Error("Review the current selection again.");
  database.setBooleanSetting("paused:" + plan.profileId, false);
  plans.delete(plan.id);
  planEvidence.delete(plan.id);
});
handle("plan:stop", (event, planId: unknown) => {
  assertTrustedSender(event);
  if (typeof planId !== "string") throw new Error("Invalid plan.");
  sessions.stop(planId);
});
handle("recovery:list", async (event) => {
  assertTrustedSender(event);
  return getRecoveryDetails();
});
handle("recovery:restore", async (event, jobId: unknown, operationId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string" || typeof operationId !== "string")
    throw new Error("Invalid recovery operation.");
  return runRecovery(() => withRecoveryContext(jobId, operationId, "restore"));
});
handle("recovery:restore-all", async (event, jobId: unknown, operationIds: unknown) => {
  assertTrustedSender(event);
  if (
    typeof jobId !== "string" ||
    !Array.isArray(operationIds) ||
    operationIds.some((id) => typeof id !== "string")
  )
    throw new Error("Invalid backup selection.");
  return runRecovery(async () => {
    const stop = new AbortController();
    restoring = { jobId, stop };
    try {
      const { context } = await createRecoveryContext(jobId);
      let lastReport = 0;
      return await restoreRecoveryOperations(
        context,
        operationIds,
        (progress) => {
          const now = Date.now();
          if (now - lastReport >= 150 || progress.current === progress.total) {
            sendToWindow("recovery:progress", progress);
            lastReport = now;
          }
        },
        AbortSignal.any([stop.signal, shutdown.signal]),
      );
    } finally {
      restoring = undefined;
    }
  });
});
handle("recovery:stop", (event, jobId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string") throw new Error("Invalid recovery job.");
  if (restoring?.jobId === jobId) restoring.stop.abort();
});
handle("recovery:cleanup", async (event, jobId: unknown, operationId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string" || typeof operationId !== "string")
    throw new Error("Invalid recovery operation.");
  return runRecovery(() => withRecoveryContext(jobId, operationId, "cleanup"));
});
handle("recovery:cleanup-all", async (event) => {
  assertTrustedSender(event);
  return runRecovery(cleanupAllRecovery);
});
handle("recovery:export-log", async (event, jobId: unknown) => {
  assertTrustedSender(event);
  if (typeof jobId !== "string") throw new Error("Invalid recovery job.");
  const detail = getRecoveryDetails().find((item) => item.job.jobId === jobId);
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
        backupRecorded: Boolean(file.backupPath),
        temporaryFileRecorded: Boolean(file.temporaryPath),
        hasError: Boolean(file.message),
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
handle("shell:show-path", (event, value: unknown) => {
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

// Both tasks read the active library and must stay separate from transfers.
async function withLibraryTask<T>(
  kind: "organise" | "tags",
  work: (signal: AbortSignal) => Promise<T>,
) {
  if (
    startupRefresh ||
    activeCommands ||
    sessions.busy ||
    manualPlanning ||
    recovering ||
    autoSyncRunning ||
    (kind === "organise" && database.getRecoveryJobs().length)
  )
    throw new Error("Finish the current scan, transfer or recovery first.");
  const attached = new Set<string>();
  libraryTask = { kind, stop: new AbortController(), attached };
  try {
    return await work(libraryTask.stop.signal);
  } finally {
    libraryTask = undefined;
    if (attached.size) requestAutoSync({ profileIds: attached, refreshLibrary: true });
  }
}

handle("tags:stop", (event) => {
  assertTrustedSender(event);
  if (libraryTask?.kind === "tags") libraryTask.stop.abort();
});

handle("tags:check", (event) => {
  assertTrustedSender(event);
  return withLibraryTask("tags", async (signal) => {
    const scan = currentScan;
    if (!scan || scan.root !== database.getLibrary()?.rootPath)
      throw new Error("Scan the library first.");
    const { inspectTags } = await import("../organise/inspect-tags");
    let last = 0;
    try {
      const result = await inspectTags(scan, signal, (value) => {
        const now = Date.now();
        if (now - last >= 100 || value.current === value.total) {
          last = now;
          sendToWindow("tags:progress", value);
        }
      });
      if (currentScan !== scan) throw new Error("The library changed. Check tags again.");
      return result;
    } catch (error) {
      if (signal.aborted) throw new Error("Tag check stopped.");
      throw error;
    }
  });
});

// Reveal only a regular audio file in the current inventory. Never launch it.
handle("tags:reveal", async (event, generation: unknown, relative: unknown) => {
  assertTrustedSender(event);
  const scan = currentScan;
  if (
    !scan ||
    scan.generationId !== generation ||
    scan.root !== database.getLibrary()?.rootPath ||
    typeof relative !== "string" ||
    !isAudioPath(relative) ||
    !scan.entries.some((entry) => entry.kind === "file" && entry.relativePath === relative)
  )
    throw new Error("Scan the library again before locating this track.");
  const file = resolveAuthorisedPath(scan.root, relative);
  await assertNoLinkComponents(scan.root, file, false);
  if (!(await fs.lstat(file)).isFile() || currentScan !== scan)
    throw new Error("This track is unavailable.");
  shell.showItemInFolder(file);
});

// Album changes have their own approval. Renderer input can only select opaque
// IDs from the last preview, never paths, tags or a filesystem operation.
handle("organise:stop", (event) => {
  assertTrustedSender(event);
  albumPlan = undefined;
  if (libraryTask?.kind === "organise") libraryTask.stop.abort();
});

handle("organise:preview", (event, scope: unknown) => {
  assertTrustedSender(event);
  return withLibraryTask("organise", async (signal) => {
    const library = database.getLibrary()?.rootPath;
    if (!library) throw new Error("Choose a library first.");
    assertLibraryDoesNotOverlapRegisteredDevices(library);
    let last = 0;
    const ctx: AlbumContext = {
      db: database,
      library,
      root: library,
      guard: async () => {
        if (database.getLibrary()?.rootPath !== library)
          throw new Error("Library changed. Review again.");
        assertLibraryDoesNotOverlapRegisteredDevices(library);
      },
      progress: (value) => {
        const now = Date.now();
        if (now - last >= 100 || value.current === value.total) {
          last = now;
          sendToWindow("organise:progress", value);
        }
      },
    };
    if (scope !== undefined) {
      if (
        !scope ||
        typeof scope !== "object" ||
        !("profileId" in scope) ||
        typeof scope.profileId !== "string" ||
        !("volumeId" in scope) ||
        typeof scope.volumeId !== "string"
      )
        throw new Error("Invalid device.");
      const { profile, volume, musicRoot } = getMountedProfile(scope.profileId, scope.volumeId);
      assertRootsDoNotOverlap(library, musicRoot);
      await assertNoLinkComponents(volume.mountPath, musicRoot, false);
      const check = await mounts.bind(volume, musicRoot, library);
      ctx.root = musicRoot;
      ctx.profile = profile.id;
      let checkedVolumes: MountedVolume[] | undefined;
      ctx.guard = async () => {
        await check();
        getMountedProfile(profile.id, volume.id);
        if (checkedVolumes !== currentVolumes) {
          const seen = currentVolumes;
          if ((await countMatchingMarkers(profile)) !== 1)
            throw new Error("The player marker is no longer unique.");
          checkedVolumes = seen;
        }
        await assertNoLinkComponents(volume.mountPath, musicRoot, false);
        if (
          database.getLibrary()?.rootPath !== library ||
          (await readDeviceMarker(musicRoot))?.markerId !== profile.markerId
        )
          throw new Error("The library or player changed. Review again.");
      };
    }
    const { Organiser } = await import("../organise/service");
    const organiser = await Organiser.create(ctx, signal);
    signal.throwIfAborted();
    albumPlan = { organiser, device: !!ctx.profile };
    return organiser.preview();
  });
});

handle("organise:apply", (event, id: unknown, items: unknown) => {
  assertTrustedSender(event);
  return withLibraryTask("organise", async (signal) => {
    const prepared = albumPlan;
    albumPlan = undefined;
    if (
      !prepared ||
      typeof id !== "string" ||
      !Array.isArray(items) ||
      items.some((item) => typeof item !== "string")
    )
      throw new Error("Preview the album folders again.");
    plans.clear();
    planEvidence.clear();
    fileHashCache.clear();
    if (!prepared.device) {
      media.revoke();
      catalogue?.stop.abort();
    }
    const result = await prepared.organiser.apply(id, items, signal);
    if (!prepared.device && !isShuttingDown) {
      currentScan = startupCache = undefined;
      sendToWindow("organise:progress", {
        phase: "Refreshing the library",
        current: 0,
        total: 0,
        path: "",
      });
      try {
        await scanCurrentLibrary();
      } catch (error) {
        return {
          ...result,
          stopped:
            "Scan the library before syncing. " +
            (error instanceof Error ? error.message : "Refresh failed."),
        };
      }
    }
    return result;
  });
});

function startIndex(scan: ScanResult) {
  media.revoke();
  catalogue?.stop.abort();
  catalogue = new MusicCatalogue(scan);
  void track(catalogue.run(database.music));
}
function liveMusic(generation: unknown) {
  if (
    !catalogue ||
    catalogue.scan !== currentScan ||
    currentScan.generationId !== generation ||
    currentScan.root !== database.getLibrary()?.rootPath
  )
    throw new Error("Scan the library again.");
  return catalogue;
}
handle("music:page", (event, generation: unknown, offset: unknown) => {
  assertTrustedSender(event);
  if (typeof offset !== "number" || !Number.isSafeInteger(offset) || offset < 0)
    throw new Error("Invalid offset.");
  return liveMusic(generation).page(offset);
});
handle("music:search", (event, generation: unknown, query: unknown) => {
  assertTrustedSender(event);
  if (typeof query !== "string" || query.length > 256) throw new Error("Invalid search.");
  return liveMusic(generation).index.search(query);
});
handle("music:stop", (event, generation: unknown) => {
  assertTrustedSender(event);
  liveMusic(generation).stop.abort();
});

function playlistLibrary() {
  const library = database.getLibrary();
  if (!library) throw new Error("Choose a library first.");
  return library.rootPath;
}
function invalidatePlaylistPlans() {
  if (manualPlanning || sessions.busy || recovering || autoSyncRunning || startupRefresh)
    throw new Error("Finish the current scan, transfer or recovery first.");
  plans.clear();
  planEvidence.clear();
}
handle("playlist:tracks", (event, profile: unknown) => {
  assertTrustedSender(event);
  if (typeof profile !== "string") throw new Error("Invalid profile.");
  assertKnownProfile(profile);
  return database.exports.assignedPaths(profile, playlistLibrary());
});
handle("playlist:list", (event) => {
  assertTrustedSender(event);
  return database.playlists.list(playlistLibrary());
});
handle("playlist:edit", (event, generation: unknown, command: unknown) => {
  assertTrustedSender(event);
  invalidatePlaylistPlans();
  const music = liveMusic(generation);
  return database.playlists.edit(music.scan.root, command, music.files);
});

async function assertSeparateCatalogue(library: string, root: string) {
  const canonicalLibrary = await fs.realpath(library);
  const canonicalParent = await fs.realpath(path.dirname(root));
  assertRootsDoNotOverlap(canonicalLibrary, path.join(canonicalParent, path.basename(root)));
}
function catalogueGrant(volume: MountedVolume, profile: DeviceProfile, library?: string) {
  const directory = database.exports.directory(profile.id);
  if (!directory) return;
  return {
    mount: volume.mountPath,
    directory,
    check: async (identity?: string) => {
      if (database.exports.directory(profile.id) !== directory)
        throw new Error("The catalogue authorisation changed.");
      const result = await checkCatalogue(
        volume.mountPath,
        profile.authorisedMusicPath,
        directory,
        identity,
      );
      if (library) {
        assertRootsDoNotOverlap(library, result.root);
        await assertSeparateCatalogue(library, result.root);
      }
      return result.root;
    },
  };
}
async function connectedPlayer(profileId: string, volumeId: string) {
  const { profile, volume, musicRoot } = getMountedProfile(profileId, volumeId);
  if (!profile.authorisedMusicPath || volume.isSystem)
    throw new Error("Use a registered music subdirectory on a separate player volume.");
  const assertMount = await mounts.bind(volume, musicRoot);
  const guard = async () => {
    await assertMount();
    await assertNoLinkComponents(volume.mountPath, musicRoot, false);
    if (
      (await countMatchingMarkers(profile)) !== 1 ||
      (await readDeviceMarker(musicRoot))?.markerId !== profile.markerId
    )
      throw new Error("Check the player identity and marker.");
  };
  await guard();
  return { profile, volume, guard, musicRoot };
}
handle("playlist:configure", async (event, id: unknown, volumeId: unknown, custom: unknown) => {
  assertTrustedSender(event);
  if (typeof id !== "string" || typeof volumeId !== "string" || typeof custom !== "boolean")
    throw new Error("Invalid device.");
  const { profile, volume, guard } = await connectedPlayer(id, volumeId);
  const mount = volume.mountPath;
  let directory = "Playlists";
  if (custom) {
    const picked = await dialog.showOpenDialog({
      title: "Choose a separate playlist catalogue",
      defaultPath: mount,
      properties: ["openDirectory"],
    });
    if (picked.canceled) return;
    directory = path.relative(mount, picked.filePaths[0]).split(path.sep).join("/");
  }
  const root = cataloguePath(mount, profile.authorisedMusicPath, directory);
  await guard();
  const present = await exists(mount, directory);
  if (!present && custom) throw new Error("Choose an existing directory.");
  const answer = await dialog.showMessageBox({
    type: "question",
    buttons: ["Cancel", present ? "Authorise" : "Create and authorise"],
    defaultId: 0,
    cancelId: 0,
    message:
      (present ? "Authorise " : "Create and authorise ") +
      root +
      " for playlists on " +
      profile.label +
      "?",
    detail: "Writing or removing playlists will still require review.",
  });
  if (answer.response !== 1) return;
  function ready() {
    invalidatePlaylistPlans();
    if (database.hasRecoveryJobs(profile.id))
      throw new Error("Finish recovery before changing the catalogue.");
    assertRootsDoNotOverlap(playlistLibrary(), root);
  }
  await assertSeparateCatalogue(playlistLibrary(), root);
  await guard();
  ready();
  if (!present) await fs.mkdir(root);
  await checkCatalogue(mount, profile.authorisedMusicPath, directory);
  await guard();
  ready();
  database.exports.authorise(profile.id, directory);
});
handle("playlist:device", (event, id: unknown, change: unknown) => {
  assertTrustedSender(event);
  if (typeof id !== "string" || !database.getDeviceProfiles().some((profile) => profile.id === id))
    throw new Error("Choose a registered device.");
  const root = playlistLibrary();
  if (change !== undefined) {
    invalidatePlaylistPlans();
    if (
      !change ||
      typeof change !== "object" ||
      !("enabled" in change) ||
      typeof change.enabled !== "boolean"
    )
      throw new Error("Invalid assignment.");
    if (
      "id" in change &&
      typeof change.id === "string" &&
      database.playlists.list(root).some((p) => p.id === change.id)
    )
      database.exports.assign(id, change.id, change.enabled);
    else if ("file" in change && typeof change.file === "string")
      database.exports.requestRemoval(id, root, change.file, change.enabled);
    else throw new Error("Unknown playlist.");
  }
  return database.exports.status(id, root);
});

const exchange = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("import"),
    profile: z.string().optional(),
    volume: z.string().optional(),
  }),
  z.object({
    kind: z.literal("export"),
    id: z.string(),
    modified: z.number().int(),
    profile: z.string().optional(),
  }),
]);
handle("playlist:exchange", async (event, generation: unknown, value: unknown) => {
  assertTrustedSender(event);
  const request = exchange.parse(value);
  const catalogue = liveMusic(generation);
  const root = catalogue.scan.root;
  const filters = [{ name: "Playlist", extensions: ["m3u8", "m3u"] }];
  if (request.kind === "import") {
    const player = request.profile
      ? await connectedPlayer(request.profile, request.volume ?? "")
      : undefined;
    const grant = player && catalogueGrant(player.volume, player.profile, root);
    if (player && !grant) throw new Error("Authorise a playlist catalogue first.");
    const directory = await grant?.check();
    const pick = await dialog.showOpenDialog({
      title: player ? "Import from the authorised catalogue" : "Import desktop playlist",
      defaultPath: directory,
      filters,
      properties: ["openFile"],
    });
    if (pick.canceled) return;
    const filename = pick.filePaths[0];
    let entries: import("../shared/music").PlaylistEntry[];
    if (player && grant && directory) {
      await player.guard();
      if (path.dirname(filename) !== directory || (await grant.check()) !== directory)
        throw new Error("Choose a file inside the authorised playlist catalogue.");
      if (!validateRelativePath(path.basename(filename)).ok)
        throw new Error("Choose a portable playlist filename.");
      await sameStorage(directory, path.basename(filename));
      const data = await readPlaylist(filename);
      const deviceScan = await scanDirectory(player.musicRoot, {
        rootKind: "device",
        signal: shutdown.signal,
      });
      const names = new Set(
        deviceScan.entries.filter((e) => e.kind === "file").map((e) => e.relativePath),
      );
      entries = resolveEntries(
        data,
        "/" + grant.directory,
        "/" + player.profile.authorisedMusicPath,
        names,
      );
      const verified = new Map<string, boolean>();
      for (const entry of entries) {
        const name = entry.path;
        if (!name) continue;
        if (!verified.has(name)) {
          const master = resolveAuthorisedPath(root, name);
          const copy = resolveAuthorisedPath(player.musicRoot, name);
          let matches = false;
          if (catalogue.files.has(name)) {
            await player.guard();
            await assertNoLinkComponents(root, root, false);
            await assertNoLinkComponents(root, master, false);
            await sameStorage(player.musicRoot, name);
            matches =
              (await sha256File(master, shutdown.signal)) ===
              (await sha256File(copy, shutdown.signal));
          }
          verified.set(name, matches);
        }
        if (!verified.get(name)) {
          delete entry.path;
          entry.unmatched = name;
        }
      }
      await player.guard();
    } else {
      await localPlaylistPath(filename, app.getPath("home"), false);
      entries = resolveEntries(
        await readPlaylist(filename),
        path.dirname(filename),
        root,
        new Set(catalogue.files.keys()),
      );
    }
    invalidatePlaylistPlans();
    liveMusic(generation);
    return database.playlists.edit(
      root,
      {
        kind: "save",
        playlist: { id: "", modified: 0, name: path.parse(filename).name.slice(0, 120), entries },
      },
      catalogue.files,
      true,
    );
  }
  const playlist = database.playlists
    .list(root)
    .find((p) => p.id === request.id && p.modified === request.modified);
  if (!playlist) throw new Error("Reopen the playlist before exporting.");
  const files = playlist.entries.map((e) => {
    if (!e.path || !catalogue.files.has(e.path))
      throw new Error("Relink missing tracks before exporting.");
    return e.path;
  });
  const profile = database.getDeviceProfiles().find((p) => p.id === request.profile);
  const folder = profile && database.exports.directory(profile.id);
  if (request.profile && (!profile || !folder))
    throw new Error("Authorise a catalogue for this device first.");
  const data =
    folder && profile
      ? rockboxBytes(profile.authorisedMusicPath, folder, files)
      : desktopBytes(root, files);
  const pick = await dialog.showSaveDialog({
    title: folder ? "Save a Rockbox copy for /" + folder : "Export desktop playlist",
    defaultPath: playlist.name.replace(/[<>:"/\\|?*]/g, "-") + ".m3u8",
    filters: [{ name: "UTF-8 playlist", extensions: ["m3u8"] }],
  });
  if (pick.canceled || !pick.filePath) return;
  await localPlaylistPath(pick.filePath, app.getPath("home"), true);
  liveMusic(generation);
  if (
    !database.playlists
      .list(root)
      .some((p) => p.id === request.id && p.modified === request.modified) ||
    (profile && database.exports.directory(profile.id) !== folder)
  )
    throw new Error("Playlist changed. Export again.");
  await fs.writeFile(pick.filePath, data, { flag: "wx", mode: 0o600 });
});

handle("music:audition", (event, generation: unknown, name: unknown) => {
  assertTrustedSender(event);
  if (name === undefined) {
    media.revoke();
    return;
  }
  return media.issue(liveMusic(generation), name);
});
