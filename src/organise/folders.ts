import path from "node:path";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { validateRelativePath } from "../filesystem/path-guard";
import type { FolderMove } from "../shared/organise";
import { describeVolume, moveExclusive } from "../sync/io";
import { key } from "./tags";

export function portable(relative: string) {
  const check = validateRelativePath(relative);
  if (
    !check.ok ||
    check.path !== relative ||
    /[<>"|?*\\\p{Cc}]/u.test(relative) ||
    relative.split("/").some((c) => Buffer.byteLength(c) > 255)
  )
    throw new Error("Unsafe or overlong folder or file name");
}

export async function rootIdentity(root: string) {
  const info = await fs.lstat(root, { bigint: true });
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error("The music folder is unavailable");
  return info.dev + "/" + info.ino;
}

// On a case-sensitive host also refuse aliases that would merge on another player.
export async function exists(root: string, relative: string) {
  portable(relative);
  let parent = root;
  for (const component of relative.split("/")) {
    const found = (await fs.readdir(parent)).filter((item) => key(item) === key(component));
    if (!found.length) return false;
    if (found.length !== 1 || found[0] !== component)
      throw new Error("Conflicting case or Unicode spelling of “" + component + "”");
    parent = path.join(parent, component);
    const stat = await fs.lstat(parent);
    if (stat.isSymbolicLink() || !stat.isDirectory())
      throw new Error("Path contains a link or file");
  }
  return true;
}

export interface Inventory {
  files: string[];
  directories: string[];
  stamp: string;
  manifest: string;
}

export async function inspect(
  root: string,
  relative: string,
  signal: AbortSignal,
): Promise<Inventory> {
  portable(relative);
  const directory = resolveAuthorisedPath(root, relative);
  await assertNoLinkComponents(root, directory, false);
  const device = (await fs.lstat(root)).dev;
  const files: string[] = [];
  const directories: string[] = [];
  const stamp = createHash("sha256");
  const manifest = createHash("sha256");
  async function visit(file: string, suffix: string) {
    signal.throwIfAborted();
    const stat = await fs.lstat(file);
    if (stat.dev !== device || stat.isSymbolicLink() || (!stat.isDirectory() && !stat.isFile()))
      throw new Error("Contains a link, mount or special file");
    stamp.update(JSON.stringify([suffix, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]));
    if (stat.isFile()) {
      if (!suffix) throw new Error("Expected an album folder");
      files.push(suffix);
      manifest.update(JSON.stringify([suffix, stat.size, stat.mtimeMs]));
      return;
    }
    if (suffix) directories.push(suffix);
    const names = (await fs.readdir(file)).sort();
    const seen = new Set<string>();
    for (const name of names) {
      const rel = suffix ? suffix + "/" + name : name;
      if (name === ".DS_Store" || (name.startsWith("._") && names.includes(name.slice(2)))) {
        const meta = await fs.lstat(path.join(file, name));
        if (!meta.isFile() || meta.isSymbolicLink()) throw new Error("Unsafe hidden item");
        continue;
      }
      portable(relative + "/" + rel);
      if (seen.has(key(name))) throw new Error("Case or Unicode filename collision");
      seen.add(key(name));
      await visit(path.join(file, name), rel);
    }
  }
  await visit(directory, "");
  return { files, directories, stamp: stamp.digest("hex"), manifest: manifest.digest("hex") };
}

export async function checkTarget(root: string, { from, to }: FolderMove, inventory: Inventory) {
  portable(from);
  portable(to);
  if (
    key(to).startsWith(key(from) + "/") ||
    key(from).startsWith(key(to) + "/") ||
    key(from) === key(to)
  )
    throw new Error("Overlapping album folders");
  for (const file of [...inventory.files, ...inventory.directories]) portable(to + "/" + file);
  if (await exists(root, to)) throw new Error("Destination already exists");
}

export async function moveFolder(
  root: string,
  move: FolderMove,
  inventory: Inventory,
  guard: () => Promise<void>,
  signal: AbortSignal,
  beforeRename?: () => void,
) {
  const source = resolveAuthorisedPath(root, move.from);
  const target = resolveAuthorisedPath(root, move.to);
  const artist = path.dirname(target);
  await guard();
  await checkTarget(root, move, inventory);
  if (path.dirname(artist) !== root) throw new Error("Invalid artist folder");
  const current = await inspect(root, move.from, signal);
  if (current.stamp !== inventory.stamp) throw new Error("The album changed after review");
  signal.throwIfAborted();
  await guard();
  if (!(await exists(root, path.basename(artist)))) await fs.mkdir(artist);
  await assertNoLinkComponents(root, artist, false);
  if ((await fs.lstat(artist)).dev !== (await fs.lstat(root)).dev)
    throw new Error("Cross-volume moves are unavailable");
  await guard();
  await assertNoLinkComponents(root, source, false);
  await checkTarget(root, move, current);
  signal.throwIfAborted();
  beforeRename?.();
  if ((await moveExclusive(source, target)) === "unsupported") {
    // macOS exFAT lacks RENAME_EXCL. Reserve a new empty directory with
    // mkdir (exclusive), then rename the directory over our reservation.
    // POSIX directory rename cannot replace files or a non-empty directory.
    if (process.platform !== "darwin" || !(await describeVolume(root)).exfat)
      throw new Error("This filesystem cannot safely move album folders");
    await guard();
    await assertNoLinkComponents(root, artist, false);
    await fs.mkdir(target);
    const reservation = await rootIdentity(target);
    try {
      await assertNoLinkComponents(root, source, false);
      if ((await inspect(root, move.from, signal)).stamp !== current.stamp)
        throw new Error("Album changed during the move");
      await guard();
      await assertNoLinkComponents(root, target, false);
      if ((await rootIdentity(target)) !== reservation) throw new Error("Destination changed");
      signal.throwIfAborted();
      await fs.rename(source, target);
    } catch (error) {
      try {
        await guard();
        await assertNoLinkComponents(root, target, false);
        if ((await rootIdentity(target)) === reservation) await fs.rmdir(target);
      } catch {
        /* Never remove an occupied or uncertain reservation. */
      }
      throw error;
    }
  }
  // Once renamed, finish the checkpoint even if Stop arrived meanwhile.
  await guard();
  const after = await inspect(root, move.to, new AbortController().signal);
  if (current.manifest !== after.manifest)
    throw new Error("Check the moved folder before continuing");
}
