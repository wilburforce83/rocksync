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
import { promises as fs } from "node:fs";
import started from "electron-squirrel-startup";
import { AppDatabase } from "../db/database";
import { listMountedVolumes } from "../devices/volumes";
import { readDeviceMarker, registerDevice } from "../devices/registration";
import { scanDirectory, sha256File } from "../filesystem/scan";
import { readCapacity } from "../filesystem/space";
import { assertNoLinkComponents } from "../filesystem/paths";
import { validateRelativePath } from "../filesystem/path-guard";
import { normaliseRelativePath } from "../domain/selection";
import { buildPlan as buildDomainPlan } from "../domain/planner";
import { isSafeAutomaticAddPlan } from "../domain/autosync";
import { createImmutablePlan, hashEvidence } from "../domain/plan";
import { executePlan as executeSyncPlan } from "../sync/executor";
import { SqliteJournal } from "../sync/journal";
import { newId } from "../shared/ids";
import {
  type AppSnapshot,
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
} from "../shared/types";

if (started) app.quit();

let database: AppDatabase;
let currentScan: ScanResult | undefined;
let currentVolumes: MountedVolume[] = [];
const plans = new Map<string, SyncPlan>();
const activeControllers = new Map<string, AbortController>();
let autoSyncRunning = false;
let volumePollTimer: NodeJS.Timeout | undefined;
let mainWindow: BrowserWindow | undefined;

async function listVolumesSafely() {
  try {
    return await listMountedVolumes();
  } catch {
    return [];
  }
}

async function refreshMountedVolumes(triggerAutoSync = true): Promise<MountedVolume[]> {
  currentVolumes = await listVolumesSafely();
  if (triggerAutoSync) void runAutoSync();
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
    recoveryJobs: database.getRecoveryJobs().map((job) => ({
      jobId: job.jobId,
      profileId: job.profileId,
      state: job.state,
      createdAtMs: job.createdAtMs,
      operations: job.operations,
    })),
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
  return result;
}

async function hashScanFiles(root: string, scan: ScanResult): Promise<Map<string, FileEvidence>> {
  if (!scan.complete) throw new Error("A complete scan is required before a plan can be built.");
  const files = new Map<string, FileEvidence>();
  for (const entry of scan.entries) {
    if (entry.kind !== "file") continue;
    const filePath = path.resolve(root, ...entry.relativePath.split("/"));
    const sha256 = await sha256File(filePath);
    files.set(entry.relativePath, { ...entry, sha256 });
  }
  return files;
}

async function assertFreshPlanEvidence(plan: SyncPlan): Promise<void> {
  if (!plan.libraryEvidenceHash || !plan.deviceEvidenceHash)
    throw new Error("The plan has no complete evidence fingerprint; build a fresh plan.");
  const libraryScan = await scanDirectory(plan.libraryRoot, { rootKind: "library" });
  const deviceScan = await scanDirectory(plan.deviceMusicRoot, { rootKind: "device" });
  const libraryFiles = await hashScanFiles(plan.libraryRoot, libraryScan);
  const deviceFiles = await hashScanFiles(plan.deviceMusicRoot, deviceScan);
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
  if (!volume || volume.isReadOnly || volume.volumeIdentity !== profile.volumeId)
    throw new Error("The selected mounted volume does not match the registered profile.");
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
  const deviceScan = await scanDirectory(musicRoot, { rootKind: "device" });
  const libraryFiles = await hashScanFiles(library.rootPath, currentScan);
  const deviceFiles = await hashScanFiles(musicRoot, deviceScan);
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
  const capacityResult = buildDomainPlan({
    library: libraryFiles,
    device: deviceFiles,
    baseline,
    managed,
    rules: database.getSelectionRules(profileId),
    capacity,
  });
  const plan = createImmutablePlan({
    id: newId(),
    profileId,
    libraryRoot: library.rootPath,
    deviceMusicRoot: musicRoot,
    libraryScanGeneration: currentScan.generationId,
    deviceScanGeneration: deviceScan.generationId,
    operations,
    blocked: capacityResult.blocked,
    blockReasons: capacityResult.blockReasons,
    capacity: capacityResult.capacity,
    libraryEvidenceHash: hashEvidence(libraryFiles),
    deviceEvidenceHash: hashEvidence(deviceFiles),
  });
  plans.set(plan.id, plan);
  return plan;
}

async function executeStoredPlan(planId: string): Promise<ExecutionReport> {
  const plan = plans.get(planId);
  if (!plan) throw new Error("The reviewed plan is no longer available; build a fresh plan.");
  const profile = database.getDeviceProfiles().find((item) => item.id === plan.profileId);
  if (!profile) throw new Error("The device profile is no longer registered.");
  const matchingVolumes = currentVolumes.filter(
    (item) => item.volumeIdentity === profile.volumeId && !item.isReadOnly,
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
          (item) => item.volumeIdentity === profile.volumeId && !item.isReadOnly,
        );
        if (
          currentMatches.length !== 1 ||
          path.resolve(currentMatches[0].mountPath) !== path.resolve(matchingVolumes[0].mountPath)
        )
          throw new Error("The registered device was disconnected or remounted; sync stopped.");
        await assertNoLinkComponents(currentMatches[0].mountPath, musicRoot, false);
      },
      onProgress: ({ completed, total, relativePath, bytes }) => {
        const progress: SyncProgress = {
          planId: plan.id,
          completed,
          total,
          relativePath,
          bytes,
        };
        mainWindow?.webContents.send("sync:progress", progress);
        const operation = plan.operations.find((item) => item.relativePath === relativePath);
        if (!operation) return;
        if (
          (operation.direction === "outbound" || operation.action === "adopt") &&
          operation.sourceSha256
        ) {
          database.upsertManagedEntry({
            profileId: plan.profileId,
            relativePath,
            sourceSha256: operation.sourceSha256,
            deviceSha256: operation.expectedDestinationSha256 ?? operation.sourceSha256,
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
}

async function runAutoSync(): Promise<void> {
  if (autoSyncRunning || !database) return;
  autoSyncRunning = true;
  try {
    for (const profile of database.getDeviceProfiles().filter((item) => item.autoSyncEnabled)) {
      if (database.getRecoveryJobs().some((job) => job.profileId === profile.id)) continue;
      const matchingVolumes = currentVolumes.filter(
        (item) => item.volumeIdentity === profile.volumeId && !item.isReadOnly && item.isRemovable,
      );
      if (matchingVolumes.length !== 1 || (await countMatchingMarkers(profile)) !== 1) continue;
      try {
        const plan = await buildPlanForDevice(profile.id, matchingVolumes[0].id);
        if (!plan || !isSafeAutomaticAddPlan(plan)) continue;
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
        await executeStoredPlan(approved.id);
      } catch {
        // Automatic sync is best-effort and must never retry a failed or ambiguous operation inline.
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
  return { library: database.getLibrary(), scan: currentScan, cancelled: false };
}

function createWindow(): BrowserWindow {
  const appIcon = path.join(__dirname, "../../assets/branding/generated/rocksync-256.png");
  const mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: "RockSync",
    icon: appIcon,
    backgroundColor: "#E9E9E3",
    webPreferences: {
      preload: path.join(__dirname, "../preload/preload.cjs"),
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

app.on("before-quit", () => database?.close());
app.on("before-quit", () => {
  if (volumePollTimer) clearInterval(volumePollTimer);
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
  return scanCurrentLibrary();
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
  return scanDirectory(musicRoot, { rootKind: "device" });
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
  if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
    throw new Error("Choose a directory below the selected volume, not the volume root.");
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
  const relative = normaliseRelativePath(value.musicRelativePath);
  const relativeCheck = validateRelativePath(relative);
  if (!relativeCheck.ok) throw new Error(relativeCheck.reason);
  const library = database.getLibrary();
  const selectedMusicRoot = path.resolve(volume.mountPath, ...relative.split("/"));
  if (library) assertRootsDoNotOverlap(library.rootPath, selectedMusicRoot);
  const profile = await registerDevice({
    volumeRoot: volume.mountPath,
    musicRelativePath: value.musicRelativePath,
    label: value.label,
    volumeId: volume.volumeIdentity ?? volume.id,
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
    const validation = validateRelativePath(rule.relativePath);
    if (!validation.ok) throw new Error(validation.reason);
  });
  database.replaceSelectionRules(safeRules, safeProfileId);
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
