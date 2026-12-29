import path from "node:path";
import { promises as fs } from "node:fs";
import { createHash } from "node:crypto";
import { portable, exists, rootIdentity } from "../organise/folders";
import { key } from "../organise/tags";
import { resolveAuthorisedPath, assertNoLinkComponents } from "../filesystem/paths";
import { sha256File } from "../filesystem/scan";
import { audioReference, libraryKey } from "./catalogue";
import type { Playlist, PlaylistDevice } from "../shared/music";
import type { FileEvidence, PlanOperation, SelectionRule } from "../shared/types";
import { pathIdentity, ruleStateLookup } from "../domain/selection";

function lengthCheck(value: string) {
  if (Buffer.byteLength(value) > 240)
    throw new Error("Path exceeds RockSync’s 240-byte Rockbox limit.");
}
export function playlistFile(directory: string, name: string) {
  const file = name + ".m3u8";
  portable(file);
  if (file.includes("/")) throw new Error("Choose a playlist name without path separators.");
  lengthCheck("/" + directory + "/" + file);
  return file;
}
export function rockboxBytes(music: string, directory: string, tracks: string[]) {
  portable(music);
  portable(directory);
  const lines = tracks.map((file) => {
    portable(file);
    if (!audioReference(file)) throw new Error("Invalid playlist track.");
    const target = "/" + music + "/" + file;
    lengthCheck(target);
    const relative = path.posix.relative("/" + directory, target);
    const line = relative.startsWith("#") ? "./" + relative : relative;
    // Rockbox appends the directory before it collapses dot segments.
    lengthCheck("/" + directory + "/" + line);
    return line + "\n";
  });
  return Buffer.from(lines.join(""), "utf8");
}
export function digest(bytes: Buffer) {
  return createHash("sha256").update(bytes).digest("hex");
}
export function cataloguePath(mount: string, music: string, directory: string) {
  portable(directory);
  portable(music);
  const a = key(directory) + "/",
    b = key(music) + "/";
  if (a.startsWith(b) || b.startsWith(a)) throw new Error("Choose a separate playlist catalogue.");
  return resolveAuthorisedPath(mount, directory);
}
export async function checkCatalogue(
  mount: string,
  music: string,
  directory: string,
  expected?: string,
) {
  const root = cataloguePath(mount, music, directory);
  await assertNoLinkComponents(mount, mount, false);
  const musicRoot = resolveAuthorisedPath(mount, music);
  if (!(await exists(mount, directory)) || !(await exists(mount, music)))
    throw new Error("The authorised directory is missing.");
  await sameStorage(mount, directory);
  await sameStorage(mount, music);
  const identity = await rootIdentity(root);
  const volume = (await fs.lstat(mount)).dev;
  if (
    (expected && identity !== expected) ||
    (await fs.lstat(root)).dev !== volume ||
    (await fs.lstat(musicRoot)).dev !== volume
  )
    throw new Error("Playlist directory changed or crosses storage volumes.");
  return { root, identity };
}
// Validate each existing component, including nested mounts. A missing tail is
// allowed only for an audio addition that has not run yet.
export async function sameStorage(root: string, relative: string, allowMissing = false) {
  portable(relative);
  const dev = (await fs.lstat(root)).dev;
  const resolved = resolveAuthorisedPath(root, relative);
  const rootResolved = path.resolve(root);
  const actualRelative = path.relative(rootResolved, resolved);
  let current = rootResolved;
  for (const component of actualRelative ? actualRelative.split(path.sep) : []) {
    current = path.join(current, component);
    let stat;
    try {
      stat = await fs.lstat(current);
    } catch (error) {
      if (allowMissing && (error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (stat.isSymbolicLink() || stat.dev !== dev)
      throw new Error("Links and cross-volume playlist references are unavailable.");
  }
}
export async function existingHash(root: string, file: string, signal?: AbortSignal) {
  const names = (await fs.readdir(root)).filter((name) => key(name) === key(file));
  if (!names.length) return;
  if (names.length !== 1)
    throw new Error("Case or Unicode filename collision. Choose another playlist name.");
  const target = resolveAuthorisedPath(root, file);
  await assertNoLinkComponents(root, target, false);
  return sha256File(target, signal);
}
export function desiredTracks(lists: Playlist[], rules: SelectionRule[], removals?: Set<string>) {
  const tracks = new Set<string>();
  const identities = new Set<string>();
  const removalIdentities = removals && new Set([...removals].map(pathIdentity));
  const state = ruleStateLookup(rules);
  const conflicts: string[] = [];
  for (const list of lists)
    for (const { path: file, unmatched } of list.entries) {
      if (!file) {
        if (!removals) conflicts.push(list.name + " · relink " + unmatched);
        continue;
      }
      const identity = pathIdentity(file);
      if (identities.has(identity)) continue;
      if (removalIdentities?.has(identity))
        conflicts.push(list.name + " needs " + file + ". Unassign the playlist before removal.");
      if (!removals && state(file) === "exclude")
        conflicts.push(list.name + " · explicitly excluded: " + file);
      tracks.add(file);
      identities.add(identity);
    }
  return { tracks, conflicts };
}
interface Input {
  root: string;
  mount: string;
  music: string;
  status: PlaylistDevice;
  lists: Playlist[];
  library: Map<string, FileEvidence>;
  device: Map<string, FileEvidence>;
  operations: PlanOperation[];
  exclusive: boolean;
  signal: AbortSignal;
}
export async function planCatalogue(input: Input) {
  const { root, mount, music, lists, status, operations, exclusive, signal } = input;
  const directory = status.directory;
  if (!directory) throw new Error("Authorise a playlist catalogue in Playlists → Devices.");
  const target = await checkCatalogue(mount, music, directory);
  const library = libraryKey(root);
  const result: PlanOperation[] = [];
  const wanted = new Set<string>();
  const checked = new Set<string>();
  const transfers = new Map(
    operations
      .filter((op) => op.direction === "outbound")
      .map((op) => [pathIdentity(op.relativePath), op]),
  );
  const evidenceFor = (files: Map<string, FileEvidence>, relativePath: string) =>
    files.get(relativePath) ??
    [...files].find(([candidate]) => pathIdentity(candidate) === pathIdentity(relativePath))?.[1];
  const unavailable = exclusive
    ? undefined
    : "Exclusive recovery moves unavailable. Keep this copy and use another playlist name.";
  for (const list of lists) {
    const file = playlistFile(directory, list.name);
    if (wanted.has(key(file))) throw new Error("Playlist filename collision: " + file);
    wanted.add(key(file));
    const old = status.exports.find((e) => e.file === file);
    const prior = await existingHash(target.root, file, signal);
    if (prior && (!old || old.id !== list.id || old.hash !== prior))
      throw new Error(
        file + " is unmanaged or changed on the player. Rename the local playlist to keep both.",
      );
    if (old?.remove) throw new Error("Unassign " + list.name + " before removing its device copy.");
    const tracks = list.entries.map((e) => {
      const name = e.path;
      const libraryEntry = name ? evidenceFor(input.library, name) : undefined;
      if (!name || !libraryEntry?.sha256)
        throw new Error(list.name + " · missing or unresolved: " + (name ?? e.unmatched));
      const sha256 = libraryEntry.sha256;
      const transfer = transfers.get(pathIdentity(name));
      if (
        transfer?.unavailable ||
        (!transfer && evidenceFor(input.device, name)?.sha256 !== sha256)
      )
        throw new Error(list.name + " · cannot verify " + name);
      return { path: name, sha256, requires: transfer?.id };
    });
    const bytes = rockboxBytes(
      music,
      directory,
      tracks.map((t) => t.path),
    );
    for (const track of tracks) {
      if (checked.has(track.path)) continue;
      signal.throwIfAborted();
      await sameStorage(mount, music + "/" + track.path, !!track.requires);
      checked.add(track.path);
    }
    const hash = digest(bytes);
    if (hash === prior) continue;
    const required = new Set(tracks.flatMap((t) => (t.requires ? [t.requires] : []))).size;
    result.push({
      id: "catalogue:" + list.id,
      relativePath: file,
      action: prior ? "replace" : "publish",
      direction: "outbound",
      requiresApproval: true,
      approved: false,
      reason:
        list.name +
        " → /" +
        directory +
        "/" +
        file +
        " · " +
        tracks.length +
        " entries · " +
        required +
        " transfers required",
      playlist: { id: list.id, directory, identity: target.identity, library, tracks },
      bytes: BigInt(bytes.length),
      sourceSha256: hash,
      expectedDestinationSha256: prior,
      method: exclusive ? "rename" : "staged",
      unavailable: prior ? unavailable : undefined,
    });
  }
  for (const e of status.exports.filter((e) => e.remove)) {
    if (wanted.has(key(e.file)) || (await existingHash(target.root, e.file, signal)) !== e.hash)
      throw new Error("Cannot remove an assigned, missing or changed playlist: " + e.file);
    result.push({
      id: "catalogue:remove:" + e.file,
      relativePath: e.file,
      action: "retire",
      direction: "device",
      requiresApproval: true,
      approved: false,
      reason: "Move /" + directory + "/" + e.file + " to recovery. Keep all audio.",
      bytes: 0n,
      expectedDestinationSha256: e.hash,
      playlist: { id: e.id, directory, identity: target.identity, library, tracks: [] },
      method: "rename",
      unavailable,
    });
  }
  return result;
}
export function checkDependencies(selected: PlanOperation[]) {
  const ids = new Set(selected.map((op) => op.id));
  for (const op of selected)
    for (const t of op.playlist?.tracks ?? [])
      if (t.requires && !ids.has(t.requires))
        throw new Error(
          "Select the required transfer for " +
            t.path +
            " before publishing " +
            op.relativePath +
            ".",
        );
}
