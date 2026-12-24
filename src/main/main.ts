import { app, BrowserWindow, dialog, ipcMain, session, shell } from "electron";
import path from "node:path";
import { promises as fs } from "node:fs";
import started from "electron-squirrel-startup";
import { AppDatabase } from "../db/database";
import { listMountedVolumes } from "../devices/volumes";
import { scanDirectory } from "../filesystem/scan";
import {
  type AppSnapshot,
  type LibraryRecord,
  type MountedVolume,
  type ScanResult,
  type SelectionRule,
} from "../shared/types";

if (started) app.quit();

let database: AppDatabase;
let currentScan: ScanResult | undefined;
let currentVolumes: MountedVolume[] = [];

async function listVolumesSafely() {
  try {
    return await listMountedVolumes();
  } catch {
    return [];
  }
}

function getSnapshot(): AppSnapshot {
  return {
    library: database.getLibrary(),
    scan: currentScan,
    rules: database.getSelectionRules(),
    volumes: currentVolumes,
    writePolicy: "read-only-development",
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
ipcMain.handle("selection:set-rules", (_event, rules: unknown) => {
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
  database.replaceSelectionRules(safeRules);
  return database.getSelectionRules();
});
ipcMain.handle("settings:set-theme", (_event, theme: unknown) => {
  if (!["light", "dark", "system"].includes(String(theme))) throw new Error("Invalid theme.");
});
ipcMain.handle("shell:show-path", (_event, value: unknown) => {
  if (typeof value !== "string") throw new Error("Invalid path.");
  return shell.openPath(value);
});
