import { expect, it } from "vitest";
import { promises as fs } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { readPlaylist, desktopBytes, resolveEntries } from "../../src/music/interchange";
import { rockboxBytes } from "../../src/music/rockbox";
import { AppDatabase } from "../../src/db/database";
it("round trips duplicate names, relative paths, host absolute formats and extended UTF-8 playlists", async () => {
  const file = "Artist/東京 #1.flac";
  const files = [file, file];
  const names = new Set(files);
  for (const root of ["/Volumes/Fixture/Library", "D:\\Music", "/media/fixture/Music"]) {
    const text = desktopBytes(root, files).toString();
    expect(resolveEntries(text, "/ignored", root, names)).toEqual(files.map((path) => ({ path })));
  }
  const bytes = rockboxBytes("Audio", "Lists", files);
  const text =
    "\uFEFF#EXTM3U\r\n#EXTINF:100,Sample\r\n" + bytes.toString().replaceAll("\n", "\r\n");
  expect(resolveEntries(text, "/Lists", "/Audio", names)).toEqual(files.map((path) => ({ path })));
  const root = await fs.mkdtemp(path.join(tmpdir(), "rocksync-exchange-"));
  const db = new AppDatabase(":memory:");
  try {
    const source = path.join(root, "list.m3u");
    await fs.writeFile(
      source,
      text + "https://invalid.example/x.flac\n../../outside.mp3\n../Audio/gone.flac",
    );
    const entries = resolveEntries(await readPlaylist(source), "/Lists", "/Audio", names);
    expect(entries.slice(2).every((e) => e.unmatched && !e.path)).toBe(true);
    const inventory = new Map([[file, true]]);
    db.playlists.edit(
      root,
      { kind: "save", playlist: { name: "Imported", id: "", modified: 0, entries } },
      inventory,
      true,
    );
    const playlist = db.playlists.list(root)[0];
    expect(playlist.entries).toEqual(entries);
    db.playlists.edit(
      root,
      {
        kind: "save",
        playlist: {
          ...playlist,
          entries: playlist.entries.map((e) => (e.unmatched ? { path: file } : e)),
        },
      },
      inventory,
    );
    expect(db.playlists.list(root)[0].entries).toHaveLength(5);
    await fs.writeFile(source, Buffer.from([255]));
    await expect(readPlaylist(source)).rejects.toThrow();
  } finally {
    db.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
