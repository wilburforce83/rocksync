import { describe, expect, it } from "vitest";
import { isAllowedMusicFile, validateRelativePath } from "../../src/filesystem/path-guard";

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
});
