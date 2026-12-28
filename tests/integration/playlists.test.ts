import { checkPublication } from "../playlist-volume";
import { it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { AppDatabase } from "../../src/db/database";
import { moveRows } from "../../src/renderer/playlist-order";
it("persists ordered duplicates across restarts and rebases approved album moves only", () => {
  const root = mkdtempSync(path.join(tmpdir(), "playlist-"));
  const filename = path.join(root, "test.sqlite");
  let db = new AppDatabase(filename);
  try {
    const files = new Map([
      ["Album/a.flac", true],
      ["Album/b.flac", true],
    ]);
    const playlist = {
      id: "",
      modified: 0,
      name: "Morning",
      entries: ["a", "b", "a"].map((s) => ({ path: "Album/" + s + ".flac" })),
    };
    const id = db.playlists.edit(root, { kind: "save", playlist }, files);
    db.close();
    db = new AppDatabase(filename);
    expect(db.playlists.list(root)[0]).toMatchObject({
      ...playlist,
      id,
      modified: expect.any(Number),
    });
    expect(db.playlists.list(root + "-other")).toEqual([]);
    const saved = db.playlists.list(root)[0];
    expect(() =>
      db.playlists.edit(
        root,
        { kind: "save", playlist: { ...saved, entries: [{ path: "../unsafe.mp3" }] } },
        files,
      ),
    ).toThrow();
    const move = { from: "Album", to: "Artist/Album" };
    db.beginAlbumMove(root, move, "[]");
    db.finishAlbumMove(root, move);
    expect(db.playlists.list(root)[0].entries.map((e) => e.path)).toEqual([
      "Artist/Album/a.flac",
      "Artist/Album/b.flac",
      "Artist/Album/a.flac",
    ]);
    expect(() =>
      db.playlists.edit(root, { kind: "delete", id, modified: saved.modified }, files),
    ).toThrow();
    expect(moveRows([1, 2, 3, 4, 5], new Set([1, 3]), 5)).toEqual([1, 3, 5, 2, 4]);
  } finally {
    db.close();
    rmSync(root, { recursive: true, force: true });
  }
});

it("recovers a disconnected staged playlist without touching audio", async () => {
  const root = mkdtempSync(path.join(tmpdir(), "playlist-"));
  try {
    await checkPublication(root, path.join(root, "library"), async () => {});
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
