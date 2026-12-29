import { expect, it } from "vitest";
import type { FileEvidence, ScanEntry, ScanResult } from "../../src/shared/types";
import { FolderPresence } from "../../src/renderer/folder-presence";

const file = (relativePath: string, bytes = 10n, sha256?: string): FileEvidence => ({
  relativePath,
  bytes,
  sha256,
  kind: "file",
  status: "complete",
  modifiedAtMs: 0,
});
const scan = (...entries: ScanEntry[]) => ({ entries }) as ScanResult;

it("tracks actual files at every level independent of selection and updates only affected folders", () => {
  const library = scan(
    file("Artist/Café/a.mp3"),
    file("Artist/Café/art.jpg"),
    file("Artist/B/b.mp3", 10n, "x"),
    file("Other/b.mp3"),
  );
  const device = scan(
    file("artist/cafe\u0301/A.MP3"),
    file("Artist/Café/art.jpg", 3n),
    file("Artist/B/b.mp3", 10n, "y"),
    file("Artist/B/extra.mp3"),
  );
  const folders = new FolderPresence(library, device);
  expect(folders.status("Other")).toBeUndefined();
  expect(folders.status("Artist/Café/a.mp3")).toBe("On device");
  expect(folders.status("Artist/B/b.mp3")).toBe("Check file");
  expect(
    folders.missingBytes(
      new Map([["Other/b.mp3", "checked"]]),
      new Set(["Other/b.mp3", "Artist/B/b.mp3", "Artist/Café/a.mp3"]),
    ),
  ).toBe(20n);
  let fileUpdates = 0;
  folders.subscribe("Artist/B/b.mp3", () => fileUpdates++);
  expect(
    folders.missingBytes(new Map(library.entries.map((e) => [e.relativePath, "checked"]))),
  ).toBe(30n);
  expect(folders.status("Artist/Café")).toBe("Partially on device");
  expect(folders.status("Artist/B")).toBe("Partially on device");
  let changed = 0;
  folders.subscribe("Artist/B", () => changed++);
  folders.apply([{ relativePath: "Artist/Café/art.jpg", bytes: 10n, removed: false }]);
  expect(folders.status("Artist/Café")).toBe("On device");
  expect(folders.status("Artist")).toBe("Partially on device");
  expect(changed).toBe(0);
  folders.apply([{ relativePath: "Artist/B/b.mp3", bytes: 10n, sha256: "x", removed: false }]);
  expect(folders.status("Artist")).toBe("On device");
  expect(changed).toBe(1);
  expect(fileUpdates).toBe(1);
  expect(folders.status("Artist/B/b.mp3")).toBe("On device");
  folders.apply([{ relativePath: "Artist/B/b.mp3", bytes: 10n, removed: true }]);
  expect(folders.status("Artist")).toBe("Partially on device");
  expect(folders.snapshot().fileCount).toBe(3);
  expect(
    new FolderPresence(library, scan(file("Other/b.mp3"), file("other/B.MP3"))).status("Other"),
  ).toBe("Partially on device");
});
it("marks matching managed files as pending removal when their library selection is cleared", () => {
  const library = scan(file("Artist/Album/keep.flac"), file("Artist/Album/remove.flac"));
  const device = scan(
    { ...file("Artist/Album/keep.flac"), managed: true },
    { ...file("Artist/Album/remove.flac"), managed: true },
  );
  const folders = new FolderPresence(library, device);
  const states = new Map([
    ["Artist/Album/keep.flac", "checked" as const],
    ["Artist/Album/remove.flac", "unchecked" as const],
    ["Artist/Album", "mixed" as const],
    ["Artist", "mixed" as const],
  ]);
  expect(folders.pendingRemoval("Artist/Album/remove.flac", states)).toBe(true);
  expect(folders.pendingRemoval("Artist/Album", states)).toBe(true);
  expect(folders.pendingRemoval("Artist/Album/keep.flac", states)).toBe(false);
  expect(folders.pendingRemoval("Other", states)).toBe(false);
  expect(
    new FolderPresence(library, scan(file("Artist/Album/remove.flac"))).pendingRemoval(
      "Artist/Album/remove.flac",
      states,
    ),
  ).toBe(false);
});
it("indexes 50,000 files without a device read or a rescan per commit", () => {
  const entries = Array.from({ length: 50000 }, (_, i) =>
    file("Group/" + Math.floor(i / 10) + "/" + i + ".mp3"),
  );
  const start = performance.now();
  const folders = new FolderPresence(
    { entries } as ScanResult,
    { entries: entries.slice(1) } as ScanResult,
  );
  const indexed = performance.now();
  expect(folders.status("Group")).toBe("Partially on device");
  const updating = performance.now();
  for (let i = 0; i < 1000; i++)
    folders.apply([{ relativePath: entries[i].relativePath, bytes: 10n, removed: false }]);
  console.log(
    "Folder index ms",
    indexed - start,
    "1,000 committed updates ms",
    performance.now() - updating,
  );
  expect(folders.status("Group")).toBe("On device");
});
