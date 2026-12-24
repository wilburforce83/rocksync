import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { scanDirectory } from "../../src/filesystem/scan";

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })),
  );
});

describe("synthetic read-only scans", () => {
  it("indexes supported files while retaining folder hierarchy and ignoring protected content", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-scan-"));
    temporaryRoots.push(root);
    await fs.mkdir(path.join(root, "Artist", "Album"), { recursive: true });
    await fs.mkdir(path.join(root, ".rockbox"));
    await fs.writeFile(
      path.join(root, "Artist", "Album", "track.flac"),
      Buffer.from("synthetic-flac-bytes"),
    );
    await fs.writeFile(path.join(root, "Artist", "Album", "notes.txt"), "not music");
    await fs.writeFile(path.join(root, ".rockbox", "config.cfg"), "must remain untouched");

    const result = await scanDirectory(root, { rootKind: "library" });
    expect(result.complete).toBe(true);
    expect(result.fileCount).toBe(1);
    expect(result.entries.map((entry) => entry.relativePath)).toEqual([
      "Artist",
      "Artist/Album",
      "Artist/Album/track.flac",
    ]);
    expect(result.totalBytes).toBe(BigInt(Buffer.byteLength("synthetic-flac-bytes")));
  });

  it("reports symlinks rather than following them", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-symlink-"));
    temporaryRoots.push(root);
    await fs.writeFile(path.join(root, "song.mp3"), "synthetic");
    await fs.symlink(path.join(root, "song.mp3"), path.join(root, "alias.mp3"));
    const result = await scanDirectory(root, { rootKind: "library" });
    expect(result.complete).toBe(false);
    expect(result.errors[0].message).toContain("not followed");
    expect(result.fileCount).toBe(1);
  });
});
