import { tagged } from "../album-fixture.cjs";
import type { AlbumPreview } from "../../src/shared/organise";
import { EventEmitter } from "node:events";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { groupReview, setReviewSelection } from "../../src/renderer/review-selection";
import { fileIdentity } from "../../src/sync/copy";
import { AppDatabase } from "../../src/db/database";
import { registerDevice, DEVICE_MARKER_NAME } from "../../src/devices/registration";
import { createImmutablePlan } from "../../src/domain/plan";
import { scanDirectory, sha256File } from "../../src/filesystem/scan";
import type { AppSnapshot, MountedVolume, PlanPreview, SyncPlan } from "../../src/shared/types";

// Only Electron's window and the OS volume list are simulated. Exercise the actual
// main-process handlers with SQLite, marker checks and exclusively temporary roots.
const handlers = new Map<string, (...args: unknown[]) => unknown>();
const app = new EventEmitter();
const list = vi.fn<() => Promise<MountedVolume[]>>();
const loaded = vi.fn();
const confirmCatalogue = vi.fn();
const chooseFile = vi.fn();
const reveal = vi.fn();
const sent = vi.fn();
const quit = vi.fn(() => app.emit("before-quit", { preventDefault: vi.fn() }));
let root: string;

vi.mock("../../src/filesystem/scan", { spy: true });
vi.mock("electron-squirrel-startup", () => ({ default: false }));
vi.mock("../../src/devices/volumes", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/devices/volumes")>()),
  listMountedVolumes: list,
}));
vi.mock("electron", () => ({
  app: Object.assign(app, {
    getPath: () => root,
    whenReady: () => Promise.resolve(),
    quit,
  }),
  nativeTheme: {},
  dialog: { showMessageBox: confirmCatalogue, showOpenDialog: chooseFile },
  protocol: { registerSchemesAsPrivileged: vi.fn(), handle: vi.fn() },
  shell: { showItemInFolder: reveal },
  Menu: { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn() },
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) => handlers.set(name, handler),
  },
  session: { defaultSession: { webRequest: { onHeadersReceived: vi.fn() } } },
  BrowserWindow: class extends EventEmitter {
    webContents = Object.assign(new EventEmitter(), {
      send: sent,
      setWindowOpenHandler: vi.fn(),
      isDestroyed: () => false,
    });
    loadFile = loaded;
    isDestroyed() {
      return false;
    }
  },
}));

async function invoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  const handler = handlers.get(channel);
  if (!handler) throw new Error("Missing handler " + channel);
  return (await handler({ senderFrame: { url: "file:///synthetic/index.html" } }, ...args)) as T;
}

afterEach(async () => {
  const preventDefault = vi.fn();
  app.emit("before-quit", { preventDefault });
  // Wait for outstanding handlers to release SQLite before removing the fixture on Windows.
  if (preventDefault.mock.calls.length) await vi.waitFor(() => expect(quit).toHaveBeenCalled());
  app.removeAllListeners();
  handlers.clear();
  vi.clearAllMocks();
  vi.resetModules();
  vi.unstubAllGlobals();
  if (root) await fs.rm(root, { recursive: true, force: true });
});

it("opens from cache and limits automatic checks to inventory, including preflight after reattachment", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-automatic-"));
  const library = path.join(root, "library");
  const device = path.join(root, "device");
  await fs.mkdir(library);
  await fs.mkdir(device);
  const volume: MountedVolume = {
    id: "player",
    label: "Player",
    mountPath: device,
    volumeIdentity: "uuid:fixture",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "",
    label: "Player",
    volumeId: volume.volumeIdentity,
  });
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.saveScanCache("library:primary", await scanDirectory(library, { rootKind: "library" }));
  db.upsertDeviceProfile({ ...profile, autoSyncEnabled: true });
  db.replaceSelectionRules([{ relativePath: "", scope: "folder", state: "include" }], profile.id);
  const count = process.env.ROCKSYNC_BENCH === "1" ? 1764 : 24;
  const fixture = Buffer.alloc(2048, 7);
  await fs.writeFile(path.join(library, "0.flac"), fixture);
  const hash = await sha256File(path.join(library, "0.flac"));
  for (let index = 0; index < count; index++) {
    const relativePath = index + ".flac";
    await fs.writeFile(path.join(library, relativePath), fixture);
    await fs.writeFile(path.join(device, relativePath), fixture);
    db.upsertManagedEntry({
      profileId: profile.id,
      relativePath,
      sourceSha256: hash,
      deviceSha256: hash,
      bytes: BigInt(fixture.length),
      verifiedAtMs: Date.now(),
    });
  }
  db.close();
  vi.mocked(sha256File).mockClear();
  const original = await vi.importActual<typeof import("../../src/filesystem/scan")>(
    "../../src/filesystem/scan",
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  vi.mocked(scanDirectory).mockImplementationOnce(async (...args) => {
    await gate;
    return original.scanDirectory(...args);
  });
  await import("../../src/main/main");
  try {
    await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
    expect(await invoke("app:get-snapshot")).toMatchObject({
      refreshing: true,
      scan: { fileCount: 0 },
    });
    await expect(invoke("plan:build", profile.id, volume.id)).rejects.toThrow(/refresh/);
    expect(await invoke("recovery:list")).toEqual([]);
    await expect(invoke("recovery:cleanup-all")).rejects.toThrow(/discovery/);
  } finally {
    release();
  }
  const initial = await invoke<AppSnapshot>("app:get-snapshot", true);
  expect(initial.refreshing).toBe(false);
  expect(initial.scan?.fileCount).toBe(count);
  const waitForStatus = (state: string) =>
    vi.waitFor(
      () =>
        expect(
          sent.mock.calls
            .filter(([channel]) => channel === "sync:auto-status")
            .map(([, status]) => status.state),
        ).toContain(state),
      { timeout: 10000 },
    );
  const discover = () => invoke("device:list-volumes", true);
  const started = performance.now();
  await discover();
  await waitForStatus("waiting");
  expect(sent).toHaveBeenCalledWith(
    "sync:inventory",
    expect.objectContaining({
      profileId: profile.id,
      scan: expect.objectContaining({ fileCount: count }),
    }),
  );
  expect(sha256File).not.toHaveBeenCalled();
  if (process.env.ROCKSYNC_BENCH === "1")
    console.log(
      "Automatic check",
      count,
      "files",
      Math.round(performance.now() - started),
      "ms, no content reads",
    );
  vi.mocked(scanDirectory).mockClear();
  list.mockResolvedValueOnce([
    { ...volume, freeBytes: 512n },
    { ...volume, id: "other", volumeIdentity: "uuid:other", mountPath: path.join(root, "other") },
  ]);
  await discover();
  await discover();
  expect(scanDirectory).not.toHaveBeenCalled();
  list.mockResolvedValueOnce([]);
  await discover();
  await fs.writeFile(path.join(library, "new.flac"), "new file");
  // Hold a manual tag check open across the only reattachment event.
  // The player's normal automatic check must still see the new selection.
  const tags = await import("../../src/organise/inspect-tags");
  let finishTags!: () => void;
  const paused = new Promise<void>((resolve) => {
    finishTags = resolve;
  });
  const inspect = vi.spyOn(tags, "inspectTags").mockImplementationOnce(async (scan) => {
    await paused;
    return { generationId: scan.generationId, findings: [], checked: 0, skipped: 0 };
  });
  const checking = invoke("tags:check");
  try {
    await vi.waitFor(() => expect(inspect).toHaveBeenCalled());
    await discover();
    expect(scanDirectory).not.toHaveBeenCalled();
  } finally {
    finishTags();
    await checking;
    inspect.mockRestore();
  }
  await waitForStatus("completed");
  expect(await fs.readFile(path.join(device, "new.flac"), "utf8")).toBe("new file");
  expect(sha256File).not.toHaveBeenCalled();
  expect(sent.mock.calls.filter(([name]) => name === "sync:inventory")).toHaveLength(2);
  const quick = await invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "review");
  expect(quick).toMatchObject({
    blocked: false,
    operations: [],
    checks: {
      skippedPairs: count + 1,
      device: { files: count + 1, hashed: 0 },
      library: { hashed: 0 },
    },
  });
  expect(sha256File).not.toHaveBeenCalled();
  if (process.env.ROCKSYNC_BENCH === "1") console.log("Manual check", quick.checks);
  // Same-size edits are deliberately outside the routine path-and-size check.
  // Verify all files remains the explicit way to find them.
  const target = path.join(device, "0.flac");
  const stat = await fs.stat(target);
  await fs.writeFile(target, Buffer.alloc(fixture.length, 8));
  await fs.utimes(target, stat.atime, stat.mtime);
  sent.mockClear();
  await invoke("library:scan");
  await waitForStatus("waiting");
  expect(sha256File).not.toHaveBeenCalled();
  const manual = await invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "full");
  expect(manual.blocked).toBe(true);
  expect(manual.checks).toMatchObject({
    device: { hashed: count + 1 },
    library: { hashed: count + 1 },
  });
  const total = (count + 1) * 2;
  expect(sent).toHaveBeenCalledWith(
    "plan:progress",
    expect.objectContaining({
      completed: total,
      total,
      reads: expect.objectContaining({
        device: expect.objectContaining({ hashed: count + 1 }),
        library: expect.objectContaining({ hashed: count + 1 }),
      }),
    }),
  );
  expect(manual.blockReasons.join(" ")).toMatch(/0.flac.*changed/);
  expect(vi.mocked(sha256File).mock.calls.some(([file]) => file === target)).toBe(true);
  expect(await fs.readFile(target)).toEqual(Buffer.alloc(fixture.length, 8));
  vi.mocked(sha256File).mockClear();
  const flagged = await invoke<PlanPreview>(
    "plan:build",
    profile.id,
    volume.id,
    undefined,
    "review",
  );
  expect(flagged).toMatchObject({
    blocked: true,
    checks: {
      skippedPairs: count,
      device: { hashed: 1, bytes: BigInt(fixture.length) },
      library: { hashed: 1 },
    },
  });
  expect(sha256File).toHaveBeenCalledTimes(2);
}, 30000);

it("hashes only assigned playlist tracks in a playlist-scoped review", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-playlist-plan-"));
  const library = path.join(root, "library");
  const device = path.join(root, "player");
  const music = "Wanted/track.flac";
  const required = "Required/track.flac";
  const unrelated = "Unrelated/track.flac";
  await fs.mkdir(path.join(library, "Wanted"), { recursive: true });
  await fs.mkdir(path.join(library, "Required"), { recursive: true });
  await fs.mkdir(path.join(library, "Unrelated"), { recursive: true });
  await fs.mkdir(path.join(device, "Music", "Wanted"), { recursive: true });
  await fs.mkdir(path.join(device, "Music", "Unrelated"), { recursive: true });
  await fs.mkdir(path.join(device, "Playlists"));
  const bytes = Buffer.from("synthetic playlist audio");
  await fs.writeFile(path.join(library, music), bytes);
  await fs.writeFile(path.join(library, required), Buffer.from("required audio"));
  await fs.writeFile(path.join(library, unrelated), Buffer.from("unrelated audio"));
  await fs.writeFile(path.join(device, "Music", music), bytes);
  await fs.writeFile(path.join(device, "Music", unrelated), Buffer.from("unrelated audio"));
  const volume: MountedVolume = {
    id: "playlist-player",
    label: "Playlist player",
    mountPath: device,
    volumeIdentity: "uuid:playlist-player",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "Music",
    label: "Playlist player",
    volumeId: volume.volumeIdentity,
  });
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.saveScanCache("library:primary", await scanDirectory(library, { rootKind: "library" }));
  db.upsertDeviceProfile({ ...profile, autoSyncEnabled: false });
  db.replaceSelectionRules([{ relativePath: "", scope: "folder", state: "include" }], profile.id);
  const musicHash = await sha256File(path.join(library, music));
  db.upsertManagedEntry({
    profileId: profile.id,
    relativePath: music,
    sourceSha256: musicHash,
    deviceSha256: musicHash,
    bytes: BigInt(bytes.length),
    verifiedAtMs: Date.now(),
  });
  const playlist = db.playlists.edit(
    library,
    {
      kind: "save",
      playlist: {
        id: "",
        name: "Hot",
        modified: 0,
        entries: [{ path: music }, { path: required }],
      },
    },
    new Map([
      [music, true],
      [required, true],
    ]),
  );
  db.exports.authorise(profile.id, "Playlists");
  db.exports.assign(profile.id, playlist, true);
  db.close();
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  await invoke("app:get-snapshot", true);
  vi.mocked(sha256File).mockClear();

  const plan = await invoke<SyncPlan>("plan:build", profile.id, volume.id, undefined, "playlist");
  expect(plan.blocked).toBe(false);
  expect(plan.operations.map((operation) => operation.action)).toEqual(["add", "publish"]);
  expect(plan.operations.map((operation) => operation.relativePath)).toEqual([
    required,
    "Hot.m3u8",
  ]);
  expect(
    vi
      .mocked(sha256File)
      .mock.calls.map(([file]) => file)
      .sort(),
  ).toEqual(
    [
      path.join(device, "Music", music),
      path.join(library, music),
      path.join(library, required),
    ].sort(),
  );
  expect(
    vi
      .mocked(sha256File)
      .mock.calls.some(([file]) => file === path.join(device, "Music", unrelated)),
  ).toBe(false);
  expect(
    vi.mocked(sha256File).mock.calls.some(([file]) => file === path.join(library, unrelated)),
  ).toBe(false);
}, 30000);

it("builds a manual add-only plan without hashing existing device files", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-add-only-"));
  const library = path.join(root, "library");
  const device = path.join(root, "player");
  await fs.mkdir(library);
  await fs.mkdir(device);
  const existing = Buffer.from("existing managed audio");
  await fs.writeFile(path.join(library, "existing.flac"), existing);
  await fs.writeFile(path.join(device, "existing.flac"), existing);
  await fs.writeFile(path.join(library, "new.flac"), Buffer.from("new audio"));
  const volume: MountedVolume = {
    id: "add-only-player",
    label: "Add-only player",
    mountPath: device,
    volumeIdentity: "uuid:add-only-player",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "",
    label: "Add-only player",
    volumeId: volume.volumeIdentity,
  });
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.saveScanCache("library:primary", await scanDirectory(library, { rootKind: "library" }));
  db.upsertDeviceProfile({ ...profile, autoSyncEnabled: false });
  db.replaceSelectionRules([{ relativePath: "", scope: "folder", state: "include" }], profile.id);
  const hash = await sha256File(path.join(library, "existing.flac"));
  db.upsertManagedEntry({
    profileId: profile.id,
    relativePath: "existing.flac",
    sourceSha256: hash,
    deviceSha256: hash,
    bytes: BigInt(existing.length),
    verifiedAtMs: Date.now(),
  });
  const playlist = db.playlists.edit(
    library,
    {
      kind: "save",
      playlist: {
        id: "",
        name: "New songs",
        modified: 0,
        entries: [{ path: "new.flac" }],
      },
    },
    new Map([["new.flac", true]]),
  );
  db.exports.assign(profile.id, playlist, true);
  db.close();
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  await invoke("app:get-snapshot", true);
  vi.mocked(sha256File).mockClear();

  const addOnly = await invoke<SyncPlan>(
    "plan:build",
    profile.id,
    volume.id,
    undefined,
    "add-only",
  );
  const plan = await invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "review");
  expect(plan.operations).toEqual(addOnly.operations);
  expect(plan.checks).toMatchObject({
    skippedPairs: 1,
    library: { hashed: 0 },
    device: { hashed: 0 },
  });
  expect(plan.blocked).toBe(false);
  expect(plan.operations.map((operation) => operation.action)).toEqual(["add"]);
  expect(plan.operations[0].relativePath).toBe("new.flac");
  expect(sha256File).not.toHaveBeenCalled();

  await invoke("plan:review", plan.id, [plan.operations[0].id]);
  vi.mocked(scanDirectory).mockClear();
  vi.mocked(sha256File).mockClear();
  expect(await invoke("plan:execute", plan.id)).toMatchObject({
    state: "completed",
    completedOperations: 1,
  });
  // Execution verifies each approved copy while it transfers. It must not walk
  // and hash the complete library/device again after the review was approved.
  expect(scanDirectory).not.toHaveBeenCalled();
  expect(sha256File).not.toHaveBeenCalled();
  // A local edit since the last Scan should be discovered and affect only this pair.
  await fs.writeFile(path.join(library, "existing.flac"), "edited library bytes");
  const update = await invoke<PlanPreview>(
    "plan:build",
    profile.id,
    volume.id,
    undefined,
    "review",
  );
  expect(update.operations.map((op) => op.action)).toEqual(["update"]);
  expect(update.checks).toMatchObject({
    skippedPairs: 1,
    library: { hashed: 1 },
    device: { hashed: 1 },
  });

  // Clearing a library selection proposes a direct, reviewed removal while
  // leaving the master-library file untouched.
  await fs.writeFile(path.join(library, "existing.flac"), existing);
  await invoke(
    "selection:set-rules",
    [
      { relativePath: "", scope: "folder", state: "include" },
      { relativePath: "existing.flac", scope: "file", state: "exclude" },
    ],
    profile.id,
  );
  const removal = await invoke<PlanPreview>(
    "plan:build",
    profile.id,
    volume.id,
    undefined,
    "review",
  );
  expect(removal.operations).toHaveLength(1);
  expect(removal.operations[0]).toMatchObject({
    action: "remove",
    direction: "device",
    relativePath: "existing.flac",
    removeAndExclude: true,
  });
  await invoke("plan:review", removal.id, [removal.operations[0].id]);
  expect(await invoke("plan:execute", removal.id)).toMatchObject({
    state: "completed",
    completedOperations: 1,
  });
  await expect(fs.stat(path.join(device, "existing.flac"))).rejects.toMatchObject({
    code: "ENOENT",
  });
  expect(await fs.readFile(path.join(library, "existing.flac"))).toEqual(existing);
}, 30000);

it("resolves removed library sources by deleting or retaining unmanaged device copies", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-missing-source-"));
  const library = path.join(root, "library");
  const device = path.join(root, "player");
  await fs.mkdir(library);
  await fs.mkdir(device);
  const volume: MountedVolume = {
    id: "missing-source-player",
    label: "Missing source player",
    mountPath: device,
    volumeIdentity: "uuid:missing-source-player",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "",
    label: "Missing source player",
    volumeId: volume.volumeIdentity,
  });
  const files = [
    ["remove.flac", Buffer.from("remove this managed copy")],
    ["keep.flac", Buffer.from("keep this unmanaged copy")],
  ] as const;
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.upsertDeviceProfile({ ...profile, autoSyncEnabled: false });
  db.replaceSelectionRules([{ relativePath: "", scope: "folder", state: "include" }], profile.id);
  for (const [relativePath, content] of files) {
    await fs.writeFile(path.join(library, relativePath), content);
    await fs.writeFile(path.join(device, relativePath), content);
    const hash = await sha256File(path.join(library, relativePath));
    db.upsertManagedEntry({
      profileId: profile.id,
      relativePath,
      sourceSha256: hash,
      deviceSha256: hash,
      bytes: BigInt(content.length),
      verifiedAtMs: Date.now(),
    });
  }
  db.saveScanCache("library:primary", await scanDirectory(library, { rootKind: "library" }));
  db.close();
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  await invoke("app:get-snapshot", true);
  await fs.rm(path.join(library, "remove.flac"));
  await fs.rm(path.join(library, "keep.flac"));
  await invoke("library:scan");
  const plan = await invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "review");
  expect(plan.blocked).toBe(false);
  expect(plan.operations).toHaveLength(4);
  const remove = plan.operations.find(
    (operation) => operation.relativePath === "remove.flac" && operation.action === "remove",
  );
  const keep = plan.operations.find(
    (operation) => operation.relativePath === "keep.flac" && operation.action === "unmanage",
  );
  expect(remove).toMatchObject({ sourceMissing: true, removeAndExclude: true });
  expect(keep).toMatchObject({ sourceMissing: true, action: "unmanage" });
  await invoke("plan:review", plan.id, [remove!.id, keep!.id]);
  expect(await invoke("plan:execute", plan.id)).toMatchObject({
    state: "completed",
    completedOperations: 2,
  });
  await expect(fs.stat(path.join(device, "remove.flac"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(path.join(device, "keep.flac"), "utf8")).toBe(
    "keep this unmanaged copy",
  );
  const next = await invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "review");
  expect(next).toMatchObject({ blocked: false, operations: [] });
  const automatic = await invoke<PlanPreview>(
    "plan:build",
    profile.id,
    volume.id,
    undefined,
    "add-only",
  );
  expect(automatic).toMatchObject({ blocked: false, operations: [] });
}, 30000);

it("discards the cached library when its root is offline", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-offline-"));
  const library = path.join(root, "library");
  await fs.mkdir(library);
  await fs.writeFile(path.join(library, "cached.mp3"), "synthetic");
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.saveScanCache("library:primary", await scanDirectory(library, { rootKind: "library" }));
  db.close();
  await fs.rename(library, path.join(root, "offline"));
  list.mockResolvedValue([]);
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  const snapshot = await invoke<AppSnapshot>("app:get-snapshot", true);
  expect(snapshot.refreshing).toBe(false);
  expect(snapshot.scan).toBeUndefined();
  expect(sent.mock.calls.some(([name]) => name === "sync:inventory")).toBe(false);
  expect(await invoke("plan:build", "development-device", "player")).toBeUndefined();
});

// This exercises 88 journal entries, multiple full scans, a remount, transfer and
// restore on disk. Give hosted Windows runners more than the unit-test default.
it("recovers on restart, blocks the wrong device, clears the journal, transfers and verifies a repeat sync", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-main-"));
  const library = path.join(root, "library");
  const device = path.join(root, "player");
  await fs.mkdir(library);
  await fs.mkdir(device);
  const volume: MountedVolume = {
    id: "test",
    label: "Test",
    mountPath: device,
    volumeIdentity: "uuid:test",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "",
    label: "Test",
    volumeId: volume.volumeIdentity,
  });
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.upsertDeviceProfile(profile);
  db.replaceSelectionRules([{ relativePath: "", scope: "folder", state: "include" }], profile.id);
  const old = createImmutablePlan({
    id: "interrupted",
    profileId: profile.id,
    libraryRoot: library,
    deviceMusicRoot: device,
    libraryScanGeneration: "old",
    deviceScanGeneration: "old",
    operations: [],
    blocked: false,
    blockReasons: [],
  });
  db.startSyncJob({ ...old, id: "empty" });
  db.startSyncJob({ ...old, id: "backups" });
  const recoveryRoot = path.join(device, ".rocksync-recovery", "backups");
  await fs.mkdir(recoveryRoot, { recursive: true });
  const backupIds = ["update:0.flac", "update:1.flac"];
  db.startSyncJob(old);
  for (let i = 0; i < 88; i++) {
    const relativePath = i + ".flac";
    await fs.writeFile(path.join(library, relativePath), "fixture-" + i);
    if (i < 87) {
      await fs.copyFile(path.join(library, relativePath), path.join(device, relativePath));
      const hash = await sha256File(path.join(library, relativePath));
      if (i < backupIds.length) {
        const backupPath = path.join(recoveryRoot, relativePath);
        await fs.rename(path.join(device, relativePath), backupPath);
        db.appendJournal({
          jobId: "backups",
          operationId: backupIds[i],
          relativePath,
          backupPath,
          expectedSha256: hash,
          state: "failed",
          updatedAtMs: i,
        });
      }
      db.upsertManagedEntry({
        profileId: profile.id,
        relativePath,
        sourceSha256: hash,
        deviceSha256: hash,
        bytes: BigInt(("fixture-" + i).length),
        verifiedAtMs: 1,
      });
    }
    db.appendJournal({
      jobId: old.id,
      operationId: "add:" + relativePath,
      relativePath,
      tempPath: path.join(device, ".rocksync-tmp-" + i),
      state: i < 87 ? "committed" : "copying",
      updatedAtMs: i,
    });
  }
  const temp = path.join(device, ".rocksync-tmp-87");
  await fs.writeFile(temp, "unfinished");
  db.updateJournal(old.id, "add:87.flac", {
    copy: {
      method: "rename",
      step: "flushed",
      identity: fileIdentity(await fs.lstat(temp)),
      sha256: await sha256File(temp),
    },
  });
  db.close();
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  await invoke("app:get-snapshot", true);
  await expect(invoke("window:appearance", "invalid")).rejects.toThrow(/appearance/);
  await invoke("window:appearance", "light");
  const build = () => invoke<SyncPlan>("plan:build", profile.id, volume.id);
  const inspect = () => invoke<Array<{ files: unknown[] }>>("recovery:list");
  const cleanup = () =>
    invoke<{ remainingJobs: number; cleanedOperations: number }>("recovery:cleanup-all");
  const markerPath = path.join(device, DEVICE_MARKER_NAME);
  const marker = await fs.readFile(markerPath);
  await fs.writeFile(markerPath, "{}");
  expect((await inspect()).map((job) => job.files.length)).toContain(88);
  await expect(build()).rejects.toThrow(/interrupted/);
  const restoreBackups = () => invoke("recovery:restore-all", "backups", backupIds);
  await expect(restoreBackups()).rejects.toThrow(/marker/);
  expect(await cleanup()).toMatchObject({ remainingJobs: 2, cleanedOperations: 0 });
  expect(await fs.readFile(path.join(device, ".rocksync-tmp-87"), "utf8")).toBe("unfinished");
  await fs.writeFile(markerPath, marker);
  await expect(invoke("recovery:restore-all", "backups", [0])).rejects.toThrow(/Invalid/);
  await expect(invoke("recovery:restore-all", "backups", ["unknown"])).rejects.toThrow(/changed/);
  const restoring = restoreBackups();
  await expect(cleanup()).rejects.toThrow(/Wait/);
  expect(await restoring).toEqual({ restored: 2, skipped: [] });
  expect(await fs.readFile(path.join(device, "1.flac"), "utf8")).toBe("fixture-1");
  expect(await fs.readdir(recoveryRoot)).toHaveLength(2);
  await expect(restoreBackups()).rejects.toThrow(/changed/);
  expect(await cleanup()).toMatchObject({ remainingJobs: 0, cleanedOperations: 90 });
  expect(await inspect()).toEqual([]);
  const cancelled = build();
  await invoke("plan:cancel-build");
  await expect(cancelled).rejects.toThrow(/cancelled/i);
  expect(await inspect()).toEqual([]);
  const stale = await build();
  await invoke("plan:review", stale.id, [stale.operations[0].id]);
  list.mockResolvedValueOnce([]);
  await invoke("device:list-volumes", true);
  await invoke("device:list-volumes", true);
  await expect(invoke("plan:execute", stale.id)).rejects.toThrow(/mount changed/);
  await expect(fs.lstat(path.join(device, "87.flac"))).rejects.toMatchObject({ code: "ENOENT" });
  const plan = await build();
  expect(plan.operations[0].method).toBe("rename");
  expect(plan.operations.map((op) => op.relativePath)).toEqual(["87.flac"]);
  await invoke("plan:review", plan.id, [plan.operations[0].id]);
  expect(await invoke("plan:execute", plan.id)).toMatchObject({
    state: "completed",
    completedOperations: 1,
  });
  expect(await fs.readFile(path.join(device, "87.flac"), "utf8")).toBe("fixture-87");
  expect(await build()).toMatchObject({ blocked: false, operations: [] });
  const quick = () => invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "review");
  vi.mocked(sha256File).mockClear();
  expect(await quick()).toMatchObject({ operations: [], checks: { skippedPairs: 88 } });
  expect(sha256File).not.toHaveBeenCalled();
  const changedTime = new Date(1000000000000);
  await fs.utimes(path.join(device, "2.flac"), changedTime, changedTime);
  expect(await quick()).toMatchObject({
    operations: [],
    checks: { skippedPairs: 88, device: { hashed: 0 }, library: { hashed: 0 } },
  });
  expect((await quick()).checks?.skippedPairs).toBe(88);
  expect(await fs.readdir(library)).toHaveLength(88);
  expect((await fs.readdir(device)).filter((name) => name.endsWith(".flac"))).toHaveLength(88);
  // Simulate clearing multiple managed copies while device-only music remains.
  const missing = ["0.flac", "24.flac", "87.flac"];
  for (const name of missing) await fs.unlink(path.join(device, name));
  await fs.writeFile(path.join(device, "unlisted.flac"), "device only");
  const restore = await quick();
  expect(restore.checks).toMatchObject({
    skippedPairs: 85,
    device: { hashed: 0 },
    library: { hashed: 0 },
  });
  const groups = groupReview(restore.operations);
  expect(groups.get("restore")?.map((op) => op.relativePath)).toEqual(missing);
  expect(groups.get("import")).toHaveLength(1);
  const ids = [...setReviewSelection(new Set(), groups.get("restore")!, true)];
  await expect(invoke("plan:execute", restore.id)).rejects.toThrow(/approved/);
  const reviewed = await invoke<SyncPlan>("plan:review", restore.id, ids);
  expect(reviewed.operations.filter((op) => op.approved).map((op) => op.id)).toEqual(ids);
  // A failed poll is inconclusive. Only a fresh successful observation
  // may preserve this approved restore, unlike the empty list above.
  list.mockRejectedValueOnce(new Error("Temporary discovery failure"));
  expect(await invoke("device:list-volumes", true)).toEqual([volume]);
  for (const name of missing)
    await expect(fs.stat(path.join(device, name))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await invoke("plan:execute", restore.id)).toMatchObject({
    state: "completed",
    completedOperations: missing.length,
  });
  for (const name of missing)
    expect(await fs.readFile(path.join(device, name))).toEqual(
      await fs.readFile(path.join(library, name)),
    );
  expect(await fs.readFile(path.join(device, "unlisted.flac"), "utf8")).toBe("device only");
  expect(await fs.readdir(library)).toHaveLength(88);
  expect((await build()).operations.map((op) => op.action)).toEqual(["import"]);
  // Browser removals are isolated from ordinary sync, explicit and persisted.
  const remove = (paths: string[]) => invoke<SyncPlan>("plan:build", profile.id, volume.id, paths);
  const scan = await invoke<{ entries: { relativePath: string; managed?: boolean }[] }>(
    "device:scan",
    profile.id,
    volume.id,
  );
  expect(scan.entries.find((e) => e.relativePath === "24.flac")?.managed).toBe(true);
  expect(scan.entries.find((e) => e.relativePath === "unlisted.flac")?.managed).toBe(false);
  await expect(remove([])).rejects.toThrow(/Invalid/);
  await expect(remove(["../24.flac"])).rejects.toThrow(/Invalid/);
  await expect(remove(["unlisted.flac"])).rejects.toThrow(/Cannot remove/);
  const scoped = await remove(["24.flac", "0.flac"]);
  expect(scoped.operations.map((op) => op.action)).toEqual(["remove", "remove"]);
  await expect(invoke("plan:execute", scoped.id)).rejects.toThrow(/approved/);
  await expect(invoke("plan:review", scoped.id, ["import:unlisted.flac"])).rejects.toThrow(
    /not in the plan/,
  );
  await invoke("plan:review", scoped.id, ["remove:24.flac"]);
  expect(await fs.readFile(path.join(device, "24.flac"), "utf8")).toBe("fixture-24");
  expect(await invoke("plan:execute", scoped.id)).toMatchObject({
    state: "completed",
    completedOperations: 1,
  });
  await expect(fs.stat(path.join(device, "24.flac"))).rejects.toMatchObject({ code: "ENOENT" });
  expect(await fs.readFile(path.join(device, "0.flac"), "utf8")).toBe("fixture-0");
  expect(await fs.readFile(path.join(library, "24.flac"), "utf8")).toBe("fixture-24");
  expect(await invoke("selection:get-rules", profile.id)).toContainEqual({
    relativePath: "24.flac",
    state: "exclude",
    scope: "file",
  });
  expect((await build()).operations.map((op) => op.action)).toEqual(["import"]);
  const changed = await remove(["87.flac"]);
  await invoke("plan:review", changed.id, ["remove:87.flac"]);
  await fs.writeFile(path.join(device, "87.flac"), "device changed independently");
  expect(await invoke<{ state: string; error?: string }>("plan:execute", changed.id)).toMatchObject(
    {
      state: "failed",
      error: expect.stringMatching(/changed|verification/i),
    },
  );
  expect(await cleanup()).toMatchObject({
    cleanedOperations: 1,
    remainingJobs: 0,
  });
  expect(await fs.readFile(path.join(device, "87.flac"), "utf8")).toBe(
    "device changed independently",
  );
  expect(await fs.readFile(path.join(library, "87.flac"), "utf8")).toBe("fixture-87");
  await expect(remove(["87.flac"])).rejects.toThrow(/Cannot remove/);
  const blocked = await build();
  expect(blocked.blocked).toBe(true);
  expect(blocked.blockReasons[0]).toMatch(/changed/);
  await expect(invoke("plan:execute", blocked.id)).rejects.toThrow(/approved/);
  expect(await inspect()).toEqual([]);

  // A native drive worker must never call back into a torn-down Node environment.
  list.mockClear();
  let finishDiscovery!: (volumes: MountedVolume[]) => void;
  list.mockReturnValueOnce(
    new Promise((resolve) => {
      finishDiscovery = resolve;
    }),
  );
  const discovery = invoke("device:list-volumes", true);
  const other = invoke("device:list-volumes", true);
  await invoke("device:list-volumes", false);
  expect(list).toHaveBeenCalledOnce();
  const preventDefault = vi.fn();
  app.emit("before-quit", { preventDefault });
  expect(preventDefault).toHaveBeenCalledOnce();
  expect(quit).not.toHaveBeenCalled();
  finishDiscovery([]);
  await Promise.all([discovery, other]);
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
  await expect(invoke("device:list-volumes", true)).rejects.toThrow(/closing/);
}, 30_000);

it("carries a synced album through independent library and player approvals without another transfer", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-organise-"));
  const library = path.join(root, "source");
  const device = path.join(root, "player");
  const relativePath = "Record/track.flac";
  const bytes = tagged("Band");
  for (const dir of [library, device]) {
    await fs.mkdir(path.join(dir, "Record"), { recursive: true });
    await fs.writeFile(path.join(dir, relativePath), bytes);
  }
  const volume: MountedVolume = {
    id: "player",
    label: "Player",
    mountPath: device,
    volumeIdentity: "uuid:fixture",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "",
    label: "Player",
    volumeId: volume.volumeIdentity,
  });
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.upsertDeviceProfile({ ...profile, autoSyncEnabled: false });
  db.replaceSelectionRules(
    [{ relativePath: "Record", scope: "folder", state: "include" }],
    profile.id,
  );
  const hash = await sha256File(path.join(library, relativePath));
  db.upsertManagedEntry({
    profileId: profile.id,
    relativePath,
    sourceSha256: hash,
    deviceSha256: hash,
    bytes: BigInt(bytes.length),
    verifiedAtMs: 1,
  });
  db.close();
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  const snapshot = () => invoke<AppSnapshot>("app:get-snapshot", true);
  const plan = () => invoke<SyncPlan>("plan:build", profile.id, volume.id);
  await snapshot();
  const preview = () => invoke<AlbumPreview>("organise:preview");
  const apply = (p: AlbumPreview) => invoke("organise:apply", p.id, [p.rows[0].id]);
  const rejected = await preview();
  await expect(invoke("organise:apply", rejected.id, ["forged"])).rejects.toThrow();
  expect(await fs.readFile(path.join(library, relativePath))).toEqual(bytes);
  expect(await apply(await preview())).toEqual({ completed: 1 });
  const pending = await snapshot();
  expect(pending.pendingAlbums).toEqual({ [profile.id]: 1 });
  expect(pending.rules[0].relativePath).toBe("Band/Record");
  expect((await plan()).operations).toHaveLength(0);
  expect(await fs.readFile(path.join(device, relativePath))).toEqual(bytes);
  const playerPreview = () =>
    invoke<AlbumPreview>("organise:preview", { profileId: profile.id, volumeId: volume.id });
  const stale = await playerPreview();
  const marker = path.join(device, DEVICE_MARKER_NAME);
  const original = await fs.readFile(marker);
  await fs.writeFile(marker, "{}");
  expect(await apply(stale)).toMatchObject({ completed: 0 });
  expect(await fs.readFile(path.join(device, relativePath))).toEqual(bytes);
  await fs.writeFile(marker, original);
  expect(await apply(await playerPreview())).toEqual({ completed: 1 });
  expect((await snapshot()).pendingAlbums).toEqual({});
  expect((await plan()).operations).toHaveLength(0);
  for (const dir of [library, device]) {
    expect(await fs.readFile(path.join(dir, "Band", relativePath))).toEqual(bytes);
    await expect(fs.stat(path.join(dir, relativePath))).rejects.toMatchObject({ code: "ENOENT" });
  }
});

it("limits tag checks and reveal requests to the current library generation without changing selections", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-tags-"));
  const library = path.join(root, "library");
  await fs.mkdir(library);
  const file = path.join(library, "track.flac");
  await fs.writeFile(file, tagged("Solo"));
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.replaceSelectionRules([{ relativePath: "", scope: "folder", state: "include" }]);
  db.close();
  list.mockResolvedValue([]);
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  const before = await invoke<AppSnapshot>("app:get-snapshot", true);
  const generation = before.scan!.generationId;
  const request = invoke("tags:check");
  await expect(invoke("organise:preview")).rejects.toThrow(/Wait/);
  await invoke("tags:stop");
  await expect(request).rejects.toThrow(/stopped/);
  expect(await invoke("tags:check")).toMatchObject({
    checked: 1,
    generationId: generation,
    findings: [{ relativePath: "track.flac", issues: expect.arrayContaining(["title", "track"]) }],
  });
  expect(await invoke("app:get-snapshot")).toEqual(before);
  for (const name of ["../track.flac", "other.flac", file, "cover.jpg"]) {
    await expect(invoke("tags:reveal", generation, name)).rejects.toThrow();
  }
  await expect(invoke("tags:reveal", "stale", "track.flac")).rejects.toThrow();
  expect(reveal).not.toHaveBeenCalled();
  await invoke("tags:reveal", generation, "track.flac");
  expect(reveal).toHaveBeenCalledWith(file);
  await invoke("library:scan");
  await expect(invoke("tags:reveal", generation, "track.flac")).rejects.toThrow();
});

it("binds playlist publication to reviewed dependencies and detects external changes", async () => {
  vi.stubGlobal("MAIN_WINDOW_VITE_DEV_SERVER_URL", undefined);
  vi.stubGlobal("MAIN_WINDOW_VITE_NAME", "main_window");
  root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-playlists-"));
  const library = path.join(root, "library");
  const device = path.join(root, "device");
  const music = path.join(device, "Audio");
  const directory = path.join(device, "Lists");
  await fs.mkdir(library);
  await fs.mkdir(music, { recursive: true });
  await fs.mkdir(directory);
  const volume: MountedVolume = {
    id: "player",
    label: "Player",
    mountPath: device,
    volumeIdentity: "uuid:fixture",
    identityConfidence: "high",
    isRemovable: true,
    isSystem: false,
    isReadOnly: false,
    rockboxIndicator: "not-found",
  };
  list.mockResolvedValue([volume]);
  const profile = await registerDevice({
    volumeRoot: device,
    musicRelativePath: "Audio",
    label: "Player",
    volumeId: volume.volumeIdentity,
  });
  const db = new AppDatabase(path.join(root, "rocksync.sqlite"));
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  db.upsertDeviceProfile(profile);
  const other = { ...profile, id: "other", markerId: "separate", volumeId: "uuid:second" };
  db.upsertDeviceProfile(other);
  const name = "First night.flac";
  await fs.writeFile(path.join(library, name), tagged("Amber"));
  for (const title of ["Late", "Morning"]) {
    const id = db.playlists.edit(
      library,
      {
        kind: "save",
        playlist: { name: title, id: "", modified: 0, entries: [{ path: name }, { path: name }] },
      },
      new Map([[name, true]]),
    );
    db.exports.assign(profile.id, id, true);
    if (title === "Late") db.exports.assign(other.id, id, true);
  }
  db.close();
  await import("../../src/main/main");
  await vi.waitFor(() => expect(loaded).toHaveBeenCalled());
  await invoke("app:get-snapshot", true);
  const build = () => invoke<SyncPlan>("plan:build", profile.id, volume.id, undefined, "playlist");
  expect((await build()).blocked).toBe(true);
  // Verifying ordinary files never requires or publishes a playlist catalogue.
  const verify = await invoke<PlanPreview>("plan:build", profile.id, volume.id, undefined, "full");
  expect(verify.blocked).toBe(false);
  expect(verify.operations.map((op) => op.action)).toEqual(["add"]);
  expect(await invoke("playlist:tracks", profile.id)).toEqual([name]);
  expect(
    (await invoke<import("../../src/shared/music").PlaylistDevice>("playlist:device", other.id))
      .ids,
  ).toHaveLength(1);
  confirmCatalogue.mockResolvedValueOnce({ response: 0 });
  await invoke("playlist:configure", profile.id, volume.id, false);
  await expect(fs.stat(path.join(device, "Playlists"))).rejects.toMatchObject({ code: "ENOENT" });
  chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [library] });
  await expect(invoke("playlist:configure", profile.id, volume.id, true)).rejects.toThrow();
  chooseFile.mockResolvedValueOnce({ canceled: false, filePaths: [directory] });
  confirmCatalogue.mockResolvedValueOnce({ response: 1 });
  await invoke("playlist:configure", profile.id, volume.id, true);
  const filename = path.join(directory, "Late.m3u8");
  await fs.writeFile(filename, "foreign");
  expect((await build()).blockReasons.join()).toMatch(/unmanaged/);
  await fs.unlink(filename);
  const stale = await build();
  await invoke(
    "plan:review",
    stale.id,
    stale.operations.map((op) => op.id),
  );
  await fs.writeFile(filename, "late arrival");
  await expect(invoke("plan:execute", stale.id)).rejects.toThrow(/playlist changed/);
  await expect(fs.stat(path.join(music, name))).rejects.toMatchObject({ code: "ENOENT" });
  await fs.unlink(filename);
  const plan = await build();
  expect(plan.blockReasons).toEqual([]);
  expect(plan.operations.map((op) => op.action)).toEqual(["add", "publish", "publish"]);
  expect(plan.capacity?.additionsBytes).toBeGreaterThanOrEqual(
    plan.operations.reduce((sum, op) => sum + op.bytes, 0n),
  );
  await expect(invoke("plan:review", plan.id, [plan.operations[1].id])).rejects.toThrow(
    /required transfer/,
  );
  await invoke(
    "plan:review",
    plan.id,
    plan.operations.map((op) => op.id),
  );
  expect(await invoke("plan:execute", plan.id)).toMatchObject({
    state: "completed",
    completedOperations: 3,
  });
  expect(await fs.readFile(filename, "utf8")).toBe(("../Audio/" + name + "\n").repeat(2));
  expect((await build()).operations).toEqual([]);
  expect(await invoke("selection:get-rules", profile.id)).toEqual([]);
  expect((await invoke<SyncPlan>("plan:build", profile.id, volume.id, [name])).blocked).toBe(true);
  const generation = (await invoke<AppSnapshot>("app:get-snapshot")).scan!.generationId;
  const [late] = await invoke<import("../../src/shared/music").Playlist[]>("playlist:list");
  await invoke("playlist:edit", generation, {
    kind: "save",
    playlist: { ...late, entries: late.entries.slice(1) },
  });
  const replacement = await build();
  expect(replacement.operations.map((op) => op.action)).toEqual(["replace"]);
  if (!replacement.operations[0].unavailable) {
    await invoke("plan:review", replacement.id, [replacement.operations[0].id]);
    expect(await invoke("plan:execute", replacement.id)).toMatchObject({ state: "completed" });
    expect(await fs.readFile(filename, "utf8")).toBe("../Audio/" + name + "\n");
    await invoke("playlist:device", profile.id, { id: late.id, enabled: false });
    await invoke("playlist:device", profile.id, { file: "Late.m3u8", enabled: true });
    const retire = await build();
    expect(retire.operations.map((op) => op.action)).toEqual(["retire"]);
    await invoke("plan:review", retire.id, [retire.operations[0].id]);
    expect(await invoke("plan:execute", retire.id)).toMatchObject({ state: "completed" });
    await expect(fs.stat(filename)).rejects.toMatchObject({ code: "ENOENT" });
    expect(await fs.readFile(path.join(music, name))).toEqual(tagged("Amber"));
  }
  const managed = path.join(directory, "Morning.m3u8");
  await fs.writeFile(managed, "edited");
  expect((await build()).blocked).toBe(true);
  expect(await fs.readFile(managed, "utf8")).toBe("edited");
});
