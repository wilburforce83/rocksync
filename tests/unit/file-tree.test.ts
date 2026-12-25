import { expect, it } from "vitest";
import { selectionStates } from "../../src/domain/selection";
import {
  folderPaths,
  presenceFiles,
  indexTree,
  visibleRows,
  type Filter,
} from "../../src/renderer/file-tree";
import type { ScanEntry } from "../../src/shared/types";

const file = (relativePath: string, bytes: bigint): ScanEntry => ({
  relativePath,
  bytes,
  modifiedAtMs: 1,
  status: "complete",
  kind: "file",
});
const files = [
  file("Band/Album 10/disc/track.flac", 20n),
  file("Band/Album 2/demo.flac", 2n),
  file("Band/Album 2/cover.jpg", 3n),
  file("Single.mp3", 50n),
];
const states = selectionStates(files, [
  { relativePath: "Band/Album 2", scope: "folder", state: "include" },
]);
const name = { by: "name", descending: false } as const;

it("shows only unsynced descendants, pending selections or matching copies without losing ancestors", () => {
  const presence = {
    status: (path: string) =>
      path.endsWith("flac")
        ? ("On device" as const)
        : path.endsWith(".jpg")
          ? ("Check file" as const)
          : undefined,
  };
  function view(filter: Filter, search = "") {
    const tree = indexTree(presenceFiles(files, states, filter, presence), name);
    return visibleRows(tree, states, filter, search, folderPaths(tree), new Set()).map(
      (row) => row.node.name,
    );
  }
  expect(view("missing")).toEqual(["Band", "Album 2", "cover.jpg", "Single.mp3"]);
  expect(view("pending")).toEqual(["Band", "Album 2", "cover.jpg"]);
  expect(view("present", "track")).toEqual(["Band", "Album 10", "disc", "track.flac"]);
  expect(view("missing", "demo")).toEqual([]);
  expect(view("all")).toContain("demo.flac");
  expect(presenceFiles(files, states, "pending")).toBe(files);
  expect(indexTree(presenceFiles(files, states, "missing", presence), name)[0].bytes).toBe(3n);
});

it("sorts aggregate folder sizes and keeps numerical order within a branch", () => {
  const [band] = indexTree(files, name);
  expect(band.bytes).toBe(25n);
  expect(band.children.map((n) => n.name)).toEqual(["Album 2", "Album 10"]);
  const sorted = indexTree(files, { by: "size", descending: true });
  expect(sorted.map((node) => node.name)).toEqual(["Single.mp3", "Band"]);
  expect(sorted[1].children.map((node) => node.bytes)).toEqual([20n, 5n]);
});

it("keeps the parent of a nested search hit and separates shared files from imports", () => {
  const tree = indexTree(files, name, new Set(["Band/Album 2/demo.flac"]));
  const expanded = new Set(["Band", "Band/Album 2"]);
  const rows = (filter: Filter, query = "", folded = new Set<string>()) =>
    visibleRows(tree, states, filter, query, expanded, folded);
  expect(rows("shared").map((row) => row.node.name)).toEqual(["Band", "Album 2", "demo.flac"]);
  expect(rows("incoming", "demo")).toEqual([]);
  expect(rows("selected", "track")).toEqual([]);
  expect(rows("unselected", "TRACK").map((row) => row.parent)).toEqual([-1, 0, 1, 2]);
  expect(rows("all", "demo", new Set(["Band"])).map((row) => row.node.path)).toEqual(["Band"]);
  expect(rows("all").map((row) => row.node.name)).toContain("cover.jpg");
  expect(rows("all").map((row) => row.node.name)).not.toContain("disc");
});
