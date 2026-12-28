import { it, expect } from "vitest";
import { cataloguePath, desiredTracks, playlistFile, rockboxBytes } from "../../src/music/rockbox";
it("uses actual volume-relative spelling without host paths or line injection", () => {
  const file = "Artist/Été #1.flac";
  expect(rockboxBytes("Audio files", "My lists/Rock", [file, file]).toString()).toBe(
    ("../../Audio files/" + file + "\n").repeat(2),
  );
  for (const bad of [
    "../Music",
    "/Music",
    "C:/Music",
    ".rockbox",
    "a\\b",
    "x\ny",
    "System Volume Information",
  ])
    expect(() => rockboxBytes(bad, "Lists", [file])).toThrow();
  expect(() => rockboxBytes("Music", "Lists", ["x\ny.flac"])).toThrow();
  expect(() => rockboxBytes("Music", "Lists", ["字".repeat(90) + ".flac"])).toThrow();
  expect(() => playlistFile("Lists", "a/b")).toThrow();
  expect(() => cataloguePath("/player", "Music", "MUSIC/lists")).toThrow();
  const lists = [{ id: "a", name: "One", modified: 0, entries: [{ path: file }, { path: file }] }];
  expect(
    desiredTracks(lists, [{ relativePath: "Artist", scope: "folder", state: "exclude" }]).conflicts
      .length,
  ).toBeGreaterThan(0);
  expect(desiredTracks(lists, []).tracks.size).toBe(1);
});
