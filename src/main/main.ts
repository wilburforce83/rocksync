import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import path from "node:path";
import { promises as fs } from "node:fs";
import started from "electron-squirrel-startup";
import { AppDatabase } from "../db/database";
import { listMountedVolumes } from "../devices/volumes";
import { readDeviceMarker, registerDevice } from "../devices/registration";
import { scanDirectory, sha256File } from "../filesystem/scan";
import { readCapacity } from "../filesystem/space";
import { assertNoLinkComponents } from "../filesystem/paths";
import { buildPlan as buildDomainPlan } from "../domain/planner";
import { createImmutablePlan } from "../domain/plan";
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
  type SyncPlan,
} from "../shared/types";

if (started) app.quit();

let database: AppDatabase;
let currentScan: ScanResult | undefined;
let currentVolumes: MountedVolume[] = [];
const plans = new Map<string, SyncPlan>();

async function listVolumesSafely() {
  try {
    return await listMountedVolumes();
  } catch {
    return [];
  }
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
  };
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
  const marker = await readDeviceMarker(musicRoot);
  if (!marker || marker.markerId !== profile.markerId)
    throw new Error("The mounted device marker is missing or does not match this profile.");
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
        expectedDestinationSha256: deviceFiles.get(comparison.relativePath)?.sha256,
      });
    }
  }
  const capacity = await readCapacity(musicRoot);
  capacity.temporaryPeakBytes = operations
    .filter((operation) => operation.action === "update")
    .reduce(
      (total, operation) => total + (deviceFiles.get(operation.relativePath)?.bytes ?? 0n),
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
  const capacity = await readCapacity(musicRoot);
  const journal = new SqliteJournal(database);
  const result = await executeSyncPlan({
    plan,
    profile,
    incomingDirectory: library.rootPath,
    reserveBytes: capacity.reserveBytes,
    journal,
    onProgress: ({ relativePath, bytes }) => {
      const operation = plan.operations.find((item) => item.relativePath === relativePath);
      if (!operation) return;
      if (operation.direction === "outbound" && operation.sourceSha256) {
        database.upsertManagedEntry({
          profileId: plan.profileId,
          relativePath,
          sourceSha256: operation.sourceSha256,
          deviceSha256: operation.sourceSha256,
          bytes,
          verifiedAtMs: Date.now(),
        });
      } else if (operation.action === "remove") {
        database.deleteManagedEntry(plan.profileId, relativePath);
      }
    },
  });
  return result;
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
  const library: LibraryRecord = { id: "primary-library", rootPath: selected };
  database.upsertLibrary(library);
  currentScan = await scanCurrentLibrary();
  return { library: database.getLibrary(), scan: currentScan, cancelled: false };
}

function createWindow(): BrowserWindow {
  const mainWindow = new BrowserWindow({
    width: 1180,
    height: 760,
    minWidth: 900,
    minHeight: 600,
    title: "RockSync",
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
  createWindow();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

app.on("before-quit", () => database?.close());

ipcMain.handle("app:get-snapshot", () => getSnapshot());
ipcMain.handle("library:choose", () => chooseLibrary());
ipcMain.handle("library:scan", () => scanCurrentLibrary());
ipcMain.handle("device:list-volumes", async () => {
  currentVolumes = await listVolumesSafely();
  return currentVolumes;
});
ipcMain.handle("device:choose-music-directory", async (_event, volumeId: unknown) => {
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
ipcMain.handle("device:register", async (_event, input: unknown) => {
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
  const volume = currentVolumes.find((item) => item.id === value.volumeId);
  if (!volume || volume.isReadOnly)
    throw new Error("The selected volume is unavailable or read-only.");
  const profile = await registerDevice({
    volumeRoot: volume.mountPath,
    musicRelativePath: value.musicRelativePath,
    label: value.label,
    volumeId: volume.volumeIdentity ?? volume.id,
  });
  database.upsertDeviceProfile(profile);
  return profile;
});
ipcMain.handle("selection:set-rules", (_event, rules: unknown, profileId: unknown) => {
  if (!Array.isArray(rules) || rules.some((rule) => !rule || typeof rule !== "object"))
    throw new Error("Invalid selection rules.");
  const safeRules = rules as SelectionRule[];
  if (
    safeRules.some(
      (rule) =>
        !["include", "exclude"].includes(rule.state) ||
        !["folder", "file"].includes(rule.scope) ||
        typeof rule.relativePath !== "string",
    )
  ) {
    throw new Error("Invalid selection rules.");
  }
  const safeProfileId =
    typeof profileId === "string" && profileId.length > 0 ? profileId : "development-device";
  database.replaceSelectionRules(safeRules, safeProfileId);
  return database.getSelectionRules(safeProfileId);
});
ipcMain.handle("selection:get-rules", (_event, profileId: unknown) => {
  if (typeof profileId !== "string" || profileId.length === 0) throw new Error("Invalid profile.");
  return database.getSelectionRules(profileId);
});
ipcMain.handle("plan:build", (_event, profileId: unknown, volumeId: unknown) => {
  if (typeof profileId !== "string" || typeof volumeId !== "string")
    throw new Error("Invalid plan scope.");
  return buildPlanForDevice(profileId, volumeId);
});
ipcMain.handle("plan:review", (_event, planId: unknown, operationIds: unknown) => {
  if (
    typeof planId !== "string" ||
    !Array.isArray(operationIds) ||
    operationIds.some((id) => typeof id !== "string")
  )
    throw new Error("Invalid plan approval.");
  const plan = plans.get(planId);
  if (!plan) throw new Error("The plan has expired; build a fresh plan.");
  const approved = new Set(operationIds as string[]);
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
  });
  plans.set(reviewed.id, reviewed);
  return reviewed;
});
ipcMain.handle("plan:execute", (_event, planId: unknown) => {
  if (typeof planId !== "string") throw new Error("Invalid plan.");
  return executeStoredPlan(planId);
});
ipcMain.handle("settings:set-theme", (_event, theme: unknown) => {
  if (!["light", "dark", "system"].includes(String(theme))) throw new Error("Invalid theme.");
});
ipcMain.handle("shell:show-path", (_event, value: unknown) => {
  if (typeof value !== "string") throw new Error("Invalid path.");
  return shell.openPath(value);
});
