import { promises as fs } from "node:fs";
import path from "node:path";
import { openRegularFile } from "../filesystem/open";
import { isProtectedComponent } from "../filesystem/path-guard";
import { assertNoLinkComponents } from "../filesystem/paths";
import { audioReference } from "./catalogue";
import type { PlaylistEntry } from "../shared/music";

const limit = 8 * 1024 * 1024;
export async function readPlaylist(filename: string) {
  if (!/\.m3u8?$/i.test(filename)) throw new Error("Choose an M3U or M3U8 playlist.");
  const file = await openRegularFile(filename);
  try {
    const { size } = await file.stat();
    if (size > limit) throw new Error("Playlist exceeds 8 MiB.");
    const buffer = Buffer.alloc(size);
    let offset = 0;
    while (offset < size) {
      const { bytesRead } = await file.read(buffer, offset, size - offset, offset);
      if (!bytesRead) throw new Error("The playlist changed.");
      offset += bytesRead;
    }
    return new TextDecoder("utf-8", { fatal: true }).decode(buffer);
  } finally {
    await file.close();
  }
}
const slashes = (name: string) => name.replaceAll("\\", "/");
// This resolver is intentionally pure. Even an absolute entry must match an
// exact inventory key. No line is ever passed to a filesystem or URL loader.
export function resolveEntries(
  text: string,
  directory: string,
  music: string,
  inventory: ReadonlySet<string>,
): PlaylistEntry[] {
  const root = slashes(music).replace(/\/$/, "");
  const base = slashes(directory);
  const rows: PlaylistEntry[] = [];
  for (const raw of text.replace(/^\uFEFF/, "").split(/\r\n?|\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    if (rows.length >= 100000) throw new Error("Playlist exceeds 100,000 entries.");
    const value = slashes(raw);
    const absolute = /^(?:[a-z]:)?\//i.test(value);
    const invalid = /\p{Cc}|^\/\/|^(?![a-z]:\/)[a-z][a-z0-9+.-]*:/iu.test(value);
    const source = absolute ? value : base + "/" + value;
    let depth = 0;
    const escapes = source
      .replace(/^[a-z]:/i, "")
      .split("/")
      .some((part) => {
        if (!part || part === ".") return false;
        depth += part === ".." ? -1 : 1;
        return depth < 0;
      });
    const target = path.posix.normalize(source);
    const relative = target.startsWith(root + "/") ? target.slice(root.length + 1) : "";
    if (!escapes && !invalid && audioReference(relative) && inventory.has(relative))
      rows.push({ path: relative });
    else
      rows.push({
        unmatched: invalid
          ? "Unsupported entry " + (rows.length + 1)
          : path.posix.basename(value).slice(0, 512) || "Unmatched entry",
      });
  }
  return rows;
}
export function desktopBytes(root: string, files: string[]) {
  const base = slashes(root);
  if (/\p{Cc}/u.test(base)) throw new Error("Library path cannot be represented safely.");
  return Buffer.from(
    files
      .map((file) => {
        if (!audioReference(file)) throw new Error("Invalid track.");
        return path.posix.join(base, file) + "\n";
      })
      .join(""),
    "utf8",
  );
}
export async function localPlaylistPath(file: string, home: string, write: boolean) {
  if (!path.isAbsolute(file) || /^[/\\]{2}/.test(file) || /\p{Cc}/u.test(file))
    throw new Error("Choose a local playlist file.");
  const root = path.parse(file).root;
  const parts = path.relative(root, file).split(path.sep);
  if (
    parts.some((name) => isProtectedComponent(name) || name.startsWith(".") || name.includes(":"))
  )
    throw new Error("Choose a file outside protected folders.");
  const parent = path.dirname(file);
  await assertNoLinkComponents(root, parent, false);
  if (write && !/\.m3u8$/i.test(file)) throw new Error("Choose a new .m3u8 file.");
  if ((await fs.lstat(parent)).dev !== (await fs.stat(home)).dev)
    throw new Error("Choose a playlist on the home volume. Use Devices for a player.");
}
