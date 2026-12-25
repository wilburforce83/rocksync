import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it, afterEach, beforeEach } from "vitest";
import { AppDatabase } from "../../src/db/database";
import { Organiser, reconcileLibrary, type Context } from "../../src/organise/service";
import { readCredits, chooseArtist } from "../../src/organise/tags";
import { inspect, moveFolder } from "../../src/organise/folders";
import { tagged } from "../album-fixture.cjs";
import { sha256File } from "../../src/filesystem/scan";
import { selectionLookup } from "../../src/domain/selection";
import { buildPlan } from "../../src/domain/planner";

let base: string, library: string, player: string, db: AppDatabase, ctx: Context;
const signal = new AbortController().signal;
beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), "rs-album-"));
  library = path.join(base, "library");
  player = path.join(base, "player");
  await fs.mkdir(library);
  await fs.mkdir(player);
  db = new AppDatabase(path.join(base, "store.sqlite"));
  db.upsertDeviceProfile({
    id: "portable",
    volumeId: "volume",
    label: "Player",
    markerId: "marker",
    autoSyncEnabled: true,
    authorisedMusicPath: "",
  });
  db.upsertLibrary({ id: "primary-library", rootPath: library });
  ctx = { db, library, root: library, guard: async () => {}, progress: () => {} };
});
afterEach(async () => {
  db.close();
  await fs.rm(base, { recursive: true, force: true });
});
async function track(name: string, data: Buffer, copy = false) {
  const file = path.join(library, name);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
  if (copy) {
    const dest = path.join(player, name);
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.copyFile(file, dest);
    const hash = await sha256File(file);
    db.upsertManagedEntry({
      profileId: "portable",
      relativePath: name,
      bytes: BigInt(data.length),
      sourceSha256: hash,
      deviceSha256: hash,
      verifiedAtMs: 1,
    });
  }
  return file;
}
const onDevice = () => Organiser.create({ ...ctx, root: player, profile: "portable" }, signal);
const prepare = () => Organiser.create(ctx, signal);
async function apply(plan: Organiser) {
  const { rows, id } = plan.preview();
  return plan.apply(
    id,
    rows.filter((r) => !r.blocked).map((r) => r.id),
    signal,
  );
}
it("reads offline FLAC tags, groups multi-disc albums and preserves nested selections and partial copies across restart", async () => {
  const first = await track("Loose/Record/CD 1/one.flac", tagged("Café", "Café"), true);
  expect(await readCredits(first, signal)).toMatchObject({ artist: "Café", albumArtist: "Café" });
  await track("Loose/Record/CD 2/two.flac", tagged("Café feat. Two", "Café"));
  const artwork = Buffer.from("test art");
  await track("Loose/Record/cover.jpg", artwork, true);
  await track("Loose/Record/notes.log", Buffer.from("test log"));
  db.replaceSelectionRules(
    [
      { relativePath: "Loose", state: "include", scope: "folder" },
      { relativePath: "Loose/Record/CD 2", scope: "folder", state: "exclude" },
    ],
    "portable",
  );
  const plan = await prepare();
  expect(plan.preview().rows).toMatchObject([
    { from: "Loose/Record", to: "Café/Record", tracks: 2, reason: "Album Artist" },
  ]);
  expect(await fs.readFile(first)).toEqual(tagged("Café", "Café"));
  expect(await apply(plan)).toEqual({ completed: 1 });
  expect(await fs.readFile(path.join(library, "Café/Record/notes.log"), "utf8")).toBe("test log");
  expect(await fs.readFile(path.join(library, "Café/Record/CD 1/one.flac"))).toEqual(
    tagged("Café", "Café"),
  );
  expect(await fs.readFile(path.join(player, "Loose/Record/cover.jpg"))).toEqual(artwork);
  db.close();
  db = new AppDatabase(path.join(base, "store.sqlite"));
  ctx.db = db;
  const chosen = selectionLookup(db.getSelectionRules("portable"));
  expect(chosen("Café/Record/CD 1/one.flac")).toBe(true);
  expect(chosen("Café/Record/CD 2/two.flac")).toBe(false);
  expect(db.albumMoves(library, "portable")).toHaveLength(1);
  expect(await apply(await onDevice())).toEqual({ completed: 1 });
  expect(db.albumMoves(library, "portable")).toEqual([]);
  expect(db.getManagedEntries("portable").map((e) => e.relativePath)).toEqual([
    "Café/Record/CD 1/one.flac",
    "Café/Record/cover.jpg",
  ]);
  expect(await fs.readFile(path.join(player, "Café/Record/cover.jpg"))).toEqual(artwork);
  expect((await prepare()).preview().rows[0].blocked).toMatch(/already/i);
});
it("uses Artist for uniform credits and Album Artist for compilations and guest credits", () => {
  expect(chooseArtist([{ artist: "Duet", albumArtist: "Band" }]).artist).toBe("Duet");
  expect(chooseArtist([{ artist: "Duet", albumArtist: "Various Artists" }]).artist).toBe(
    "Various Artists",
  );
  expect(chooseArtist([{ artist: "Duet ft. Three", albumArtist: "Band" }]).artist).toBe("Band");
  expect(chooseArtist([{ artist: "Duet", albumArtist: "Set", compilation: true }]).artist).toBe(
    "Set",
  );
  expect(chooseArtist([{ artist: "A/B" }]).artist).toBe("A-B");
  expect(() => chooseArtist([{ artist: "CON" }])).toThrow();
  expect(() => chooseArtist([{ artist: "../../bad" }])).toThrow();
  expect(() => chooseArtist([{ artist: "A" }, { artist: "B" }])).toThrow(/shared/);
  expect(() =>
    chooseArtist([
      { artist: "A", albumArtist: "Band" },
      { artist: "B", albumArtist: "Other" },
    ]),
  ).toThrow(/Conflicting/);
});
it("isolates untagged, mixed, loose and colliding albums and rejects forged approvals", async () => {
  await track("one.flac", tagged("Loose"));
  await track("broken/one.flac", Buffer.from("no tags"));
  await track("mixed/one.flac", tagged("A", "", "One"));
  await track("mixed/two.flac", tagged("A", "", "Two"));
  await track("Box/LP/A.flac", tagged("Artist"));
  await track("Extra/lp/B.flac", tagged("Artist"));
  const plan = await prepare();
  expect(plan.preview().rows).toHaveLength(5);
  expect(plan.preview().rows.every((row) => !!row.blocked)).toBe(true);
  await expect(plan.apply(plan.preview().id, ["../bad"], signal)).rejects.toThrow();
  expect(db.pendingAlbums(library)).toHaveLength(0);
});
it("rejects changed, occupied and linked destinations without overwriting", async () => {
  const file = await track("Album/one.flac", tagged("One"));
  let plan = await prepare();
  await fs.writeFile(file, tagged("Two"));
  expect((await apply(plan)).completed).toBe(0);
  plan = await prepare();
  await fs.mkdir(path.join(library, "Two/Album"), { recursive: true });
  expect((await apply(plan)).completed).toBe(0);
  expect(await fs.readFile(file)).toEqual(tagged("Two"));
  await fs.rmdir(path.join(library, "Two/Album"));
  await fs.rmdir(path.join(library, "Two"));
  plan = await prepare();
  await fs.symlink(
    player,
    path.join(library, "Two"),
    process.platform === "win32" ? "junction" : "dir",
  );
  expect((await apply(plan)).completed).toBe(0);
  expect(await fs.readdir(player)).toEqual([]);
});
it("keeps unknown or changed player files and never duplicates deferred albums", async () => {
  const data = tagged("One");
  await track("Album/a.flac", data, true);
  await apply(await prepare());
  const file = path.join(player, "Album/a.flac");
  await fs.writeFile(file, Buffer.alloc(data.length));
  expect((await apply(await onDevice())).stopped).toMatch(/Changed/);
  await fs.writeFile(path.join(player, "Album/other.flac"), "unexpected");
  expect((await onDevice()).preview().rows[0].blocked).toMatch(/Unmanaged/);
  expect(await fs.readFile(file)).toEqual(Buffer.alloc(data.length));
  const files = ["One/Album/a.flac", "Album2/b.flac"].map((relativePath) => ({
    relativePath,
    kind: "file" as const,
    bytes: 1n,
    status: "complete" as const,
    modifiedAtMs: 1,
  }));
  const plan = buildPlan({
    library: new Map(files.map((f) => [f.relativePath, f])),
    device: new Map([["Album/a.flac", files[0]]]),
    baseline: new Map(),
    managed: new Set(),
    rules: [{ relativePath: "", scope: "folder", state: "include" }],
    deferredFolders: new Set(["album", "one/album"]),
  });
  expect(plan.comparisons.map((c) => c.relativePath)).toEqual(["Album2/b.flac"]);
});
it("finishes an interrupted library checkpoint and recognises a previously moved device folder", async () => {
  await track("Album/one.flac", tagged("One"), true);
  const inventory = await inspect(library, "Album", signal);
  const move = { from: "Album", to: "One/Album" };
  db.beginAlbumMove(library, move, inventory.manifest);
  await moveFolder(library, move, inventory, ctx.guard, signal);
  await reconcileLibrary(db, library, signal);
  await fs.mkdir(path.join(player, "One"));
  await fs.rename(path.join(player, "Album"), path.join(player, "One/Album"));
  expect(await apply(await onDevice())).toEqual({ completed: 1 });
  expect(db.getManagedEntries("portable")[0].relativePath).toBe("One/Album/one.flac");
});

it("keeps independent pending moves for offline profiles and preserves file exceptions", async () => {
  await track("Set_100%/a.flac", tagged("Various Artists"), true);
  await track("Set_100%/b.flac", tagged("Various Artists"), true);
  await track("SetX100/keep.flac", tagged("Solo"), true);
  db.upsertDeviceProfile({
    ...db.getDeviceProfiles()[0],
    id: "second",
    volumeId: "second",
    markerId: "second",
  });
  db.replaceSelectionRules(
    [
      { relativePath: "Various Artists", state: "include", scope: "folder" },
      { relativePath: "Set_100%/a.flac", state: "include", scope: "file" },
    ],
    "second",
  );
  const first = db.getManagedEntries("portable").find((e) => e.relativePath.endsWith("/a.flac"))!;
  db.upsertManagedEntry({ ...first, profileId: "second" });
  const plan = await prepare();
  const { id, rows } = plan.preview();
  const target = rows.find((r) => r.from === "Set_100%")!;
  expect(await plan.apply(id, [target.id], signal)).toEqual({ completed: 1 });
  await expect(plan.apply(id, [target.id], signal)).rejects.toThrow();
  const chosen = selectionLookup(db.getSelectionRules("second"));
  expect(chosen("Various Artists/Set_100%/a.flac")).toBe(true);
  expect(chosen("Various Artists/Set_100%/b.flac")).toBe(false);
  expect(chosen("Various Artists/Next/track.flac")).toBe(true);
  expect(await apply(await onDevice())).toEqual({ completed: 1 });
  expect(db.albumMoves(library, "second")).toHaveLength(1);
  expect(db.getManagedEntries("second")[0].relativePath).toBe("Set_100%/a.flac");
  expect(db.getManagedEntries("portable").some((e) => e.relativePath === "SetX100/keep.flac")).toBe(
    true,
  );
});

it("stops between albums, leaves the remaining folder in place and can resume", async () => {
  await track("One/first.flac", tagged("Group"), true);
  await track("Two/second.flac", tagged("Group"), true);
  const stop = new AbortController();
  const plan = await prepare();
  const { id, rows } = plan.preview();
  ctx.progress = (step) => {
    if (step.current === 2) stop.abort();
  };
  expect(
    await plan.apply(
      id,
      rows.map((r) => r.id),
      stop.signal,
    ),
  ).toMatchObject({ completed: 1, stopped: expect.stringMatching(/Stopped/) });
  expect(await fs.readdir(path.join(library, "Two"))).toContain("second.flac");
  expect(db.albumMoves(library)).toEqual([]);
  expect(await apply(await prepare())).toEqual({ completed: 1 });
  expect(db.albumMoves(library, "portable")).toHaveLength(2);
  expect(await apply(await onDevice())).toEqual({ completed: 2 });
});

it("handles missing copies through restore review and refuses changed player destinations", async () => {
  await track("Release/1.flac", tagged("Artist"), true);
  await apply(await prepare());
  await fs.rm(path.join(player, "Release"), { recursive: true });
  const missing = await onDevice();
  expect(missing.preview().rows[0].reason).toMatch(/restore review/);
  await fs.mkdir(path.join(player, "Artist/Release"), { recursive: true });
  const foreign = path.join(player, "Artist/Release/foreign.log");
  await fs.writeFile(foreign, "untouched");
  expect((await apply(missing)).completed).toBe(0);
  expect(db.albumMoves(library, "portable")).toHaveLength(1);
  expect(await fs.readFile(foreign, "utf8")).toBe("untouched");
  await fs.rename(path.join(player, "Artist/Release"), path.join(player, "Other"));
  expect(await apply(await onDevice())).toEqual({ completed: 1 });
  expect(db.getManagedEntries("portable")[0].relativePath).toBe("Artist/Release/1.flac");
  await expect(fs.stat(path.join(player, "Artist/Release"))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("reads ID3v2.3 guest credits from metadata-only MP3 fixtures", async () => {
  const frame = (name: string, text: string) => {
    const value = Buffer.from("\0" + text, "latin1");
    const header = Buffer.alloc(10);
    header.write(name);
    header.writeUInt32BE(value.length, 4);
    return Buffer.concat([header, value]);
  };
  const body = Buffer.concat([
    frame("TPE1", "Lead feat. Guest"),
    frame("TPE2", "Lead"),
    frame("TALB", "Collection"),
  ]);
  const data = Buffer.concat([Buffer.from([73, 68, 51, 3, 0, 0, 0, 0, 0, body.length]), body]);
  await track("Collection/guest.mp3", data);
  const plan = await prepare();
  expect(plan.preview().rows[0]).toMatchObject({ to: "Lead/Collection", reason: "Album Artist" });
});
