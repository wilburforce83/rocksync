import { describe, expect, it } from "vitest";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { isAllowedMusicFile, validateRelativePath } from "../../src/filesystem/path-guard";
import { resolveAuthorisedPath } from "../../src/filesystem/paths";

describe("path safety policy", () => {
  it("rejects Rockbox and operating-system paths", () => {
    expect(validateRelativePath(".rockbox/config.cfg").ok).toBe(false);
    expect(validateRelativePath("../outside.mp3").ok).toBe(false);
    expect(validateRelativePath("System Volume Information/file.mp3").ok).toBe(false);
  });

  it("rejects Windows reserved and alternate-stream names", () => {
    expect(validateRelativePath("CON.mp3").ok).toBe(false);
    expect(validateRelativePath("CON").ok).toBe(false);
    expect(validateRelativePath("album/song.mp3:secret").ok).toBe(false);
    expect(validateRelativePath("album/song.").ok).toBe(false);
    expect(validateRelativePath("album/.hidden.mp3").ok).toBe(false);
    expect(validateRelativePath(`album/${"a".repeat(241)}.mp3`).ok).toBe(false);
  });

  it("allows the configured audio and sidecar policy only", () => {
    expect(isAllowedMusicFile("Artist/Album/song.flac")).toBe(true);
    expect(isAllowedMusicFile("Artist/Album/cover.jpg")).toBe(true);
    expect(isAllowedMusicFile("Artist/Album/notes.txt")).toBe(false);
    expect(isAllowedMusicFile(".rockbox/theme.cfg")).toBe(false);
  });

  it("resolves an NFC request to an existing NFD component without renaming it", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rocksync-unicode-path-"));
    try {
      const actual = "Sigur RA\u0303\u00b3s";
      await fs.mkdir(path.join(root, actual));
      await fs.writeFile(path.join(root, actual, "track.mp3"), "synthetic");
      const resolved = resolveAuthorisedPath(root, "Sigur R\u00c3\u00b3s/track.mp3");
      expect(path.relative(root, resolved).normalize("NFC")).toBe(
        path.join(actual, "track.mp3").normalize("NFC"),
      );
      await expect(fs.lstat(resolved)).resolves.toBeDefined();
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });
});
