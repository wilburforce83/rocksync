import path from "node:path";
import { newId } from "../shared/ids";
import { isAudioPath } from "../domain/library-stats";
import { isSameOrDescendant } from "../domain/selection";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { scanDirectory, sha256File } from "../filesystem/scan";
import type { AppDatabase } from "../db/database";
import type {
  AlbumPreview,
  AlbumProgress,
  AlbumResult,
  AlbumRow,
  FolderMove,
} from "../shared/organise";
import type { ManagedEntry } from "../shared/types";
import { albumFolder, chooseArtist, key, readCredits } from "./tags";
import { checkTarget, exists, inspect, moveFolder, rootIdentity, type Inventory } from "./folders";

type Mode = "move" | "relink" | "missing";
interface Candidate {
  row: AlbumRow;
  inventory?: Inventory;
  mode: Mode;
}
export interface Context {
  db: AppDatabase;
  library: string;
  root: string;
  profile?: string;
  guard: () => Promise<void>;
  progress: (value: AlbumProgress) => void;
}

function reason(error: unknown) {
  return error instanceof Error ? error.message : "Unable to check this album";
}

function overlap(first: string, second: string) {
  return isSameOrDescendant(key(first), key(second)) || isSameOrDescendant(key(second), key(first));
}

// A power loss can separate the filesystem rename from the SQLite commit.
// Reconcile the approved intent only when exactly one side is present.
export async function reconcileLibrary(db: AppDatabase, root: string, signal: AbortSignal) {
  for (const move of db.albumMoves(root)) {
    const old = await exists(root, move.from);
    const moved = await exists(root, move.to);
    if (old && !moved) {
      db.forgetAlbumMove(root, move);
      continue;
    }
    if (!old && moved && (await inspect(root, move.to, signal)).manifest === move.manifest) {
      db.finishAlbumMove(root, move);
      continue;
    }
    throw new Error(
      "Interrupted folder move. Check “" + move.from + "” and “" + move.to + "” before continuing.",
    );
  }
}

async function libraryCandidates(ctx: Context, signal: AbortSignal) {
  const { root, db } = ctx;
  await reconcileLibrary(db, root, signal);
  const scan = await scanDirectory(root, {
    rootKind: "library",
    signal,
    onProgress: (current) => ctx.progress({ phase: "Finding albums", current, total: 0, path: "" }),
  });
  if (!scan.complete)
    throw new Error(
      "Resolve unreadable or unsafe library paths before organising. " +
        scan.errors[0]?.relativePath,
    );
  const groups = new Map<string, string[]>();
  let total = 0;
  for (const entry of scan.entries) {
    if (entry.kind !== "file" || !isAudioPath(entry.relativePath)) continue;
    const folder = albumFolder(entry.relativePath);
    const files = groups.get(folder) ?? [];
    files.push(entry.relativePath);
    groups.set(folder, files);
    total++;
  }
  const pending = db.pendingAlbums(root);
  const claimed = new Set<string>();
  for (const id of ["development-device", ...db.getDeviceProfiles().map((p) => p.id)]) {
    for (const item of [...db.getSelectionRules(id), ...db.getManagedEntries(id)]) {
      const parts = key(item.relativePath).split("/");
      if (parts.length >= 2) claimed.add(parts.slice(0, 2).join("/"));
    }
  }
  const candidates: Candidate[] = [];
  let current = 0;
  for (const [from, files] of groups) {
    signal.throwIfAborted();
    const row: AlbumRow = { id: newId(), from, to: "", tracks: files.length, reason: "" };
    const candidate: Candidate = { row, mode: "move" };
    candidates.push(candidate);
    const start = current;
    try {
      if (from === ".") throw new Error("Loose tracks need an album folder");
      if (!(await exists(root, from))) throw new Error("Folder is no longer available");
      const inventory = await inspect(root, from, signal);
      if (inventory.files.filter(isAudioPath).length !== files.length)
        throw new Error("Nested albums need separate folders");
      const tags = [];
      for (const file of files) {
        signal.throwIfAborted();
        ctx.progress({ phase: "Reading tags", current: ++current, total, path: file });
        const filename = resolveAuthorisedPath(root, file);
        await assertNoLinkComponents(root, filename, false);
        tags.push(
          await readCredits(filename, signal).catch(() => {
            throw new Error("Unable to read tags in " + path.basename(file));
          }),
        );
      }
      const credit = chooseArtist(tags);
      row.reason = credit.reason;
      row.to = credit.artist + "/" + path.posix.basename(from);
      if (key(from) === key(row.to)) throw new Error("Already organised");
      if (claimed.has(key(row.to)))
        throw new Error("Destination has a saved player selection or copy");
      if (
        pending.some((p) =>
          [p.from, p.to].some((folder) => overlap(folder, from) || overlap(folder, row.to)),
        )
      )
        throw new Error("Finish the previous device move first");
      await checkTarget(root, row, inventory);
      candidate.inventory = inventory;
    } catch (error) {
      signal.throwIfAborted();
      row.blocked = reason(error);
    }
    current = start + files.length;
  }
  const targets = new Map<string, AlbumRow>();
  const parents = new Map<string, string>();
  for (const { row } of candidates) {
    if (row.blocked) continue;
    const dest = key(row.to);
    const previous = targets.get(dest);
    if (previous) previous.blocked = row.blocked = "Several albums would use the same destination";
    targets.set(dest, row);
    const parent = row.to.split("/")[0];
    const first = parents.get(key(parent));
    if (first && first !== parent) row.blocked = "Artist spelling differs only by case or Unicode";
    parents.set(key(parent), parent);
    if (groups.has(parent)) row.blocked = "Artist name conflicts with another album folder";
  }
  return candidates;
}

async function deviceCandidate(
  ctx: Context,
  move: FolderMove,
  entries: Map<string, ManagedEntry>,
  signal: AbortSignal,
): Promise<Candidate> {
  const { root } = ctx;
  const { from, to } = move;
  const row: AlbumRow = { id: newId(), from, to, reason: "Managed copies", tracks: 0 };
  try {
    const source = await exists(root, from);
    const destination = await exists(root, to);
    if (!(await exists(ctx.library, to)) || (await exists(ctx.library, from)))
      throw new Error("The library layout changed. Check both folders.");
    if (source && destination) throw new Error("Both folders exist on the player");
    if (!source && !destination) {
      row.reason = "Missing on player · update paths for restore review";
      return { row, mode: "missing" };
    }
    const inventory = await inspect(root, source ? from : to, signal);
    const knownFolders = new Set<string>();
    for (const file of inventory.files) {
      const entry = entries.get(from + "/" + file);
      if (!entry || !entry.sourceSha256 || entry.sourceSha256 !== entry.deviceSha256)
        throw new Error("Unmanaged or conflicting file · " + file);
      for (let end = file.lastIndexOf("/"); end > 0; end = file.lastIndexOf("/", end - 1))
        knownFolders.add(file.slice(0, end));
      if (isAudioPath(file)) row.tracks++;
    }
    if (inventory.directories.some((dir) => !knownFolders.has(dir)))
      throw new Error("Contains an unrecognised subfolder");
    if (source) await checkTarget(root, move, inventory);
    else row.reason = "Already moved · verify and relink";
    return { row, mode: source ? "move" : "relink", inventory };
  } catch (error) {
    signal.throwIfAborted();
    row.blocked = reason(error);
    return { row, mode: "move" };
  }
}

export class Organiser {
  private constructor(
    private ctx: Context,
    private items: Candidate[],
    private identity: string,
    private libraryIdentity: string,
  ) {}
  private id = newId();
  private used = false;

  static async create(ctx: Context, signal: AbortSignal) {
    await ctx.guard();
    const identity = await rootIdentity(ctx.root);
    const libraryIdentity = await rootIdentity(ctx.library);
    const items: Candidate[] = [];
    if (ctx.profile) {
      const entries = new Map(
        ctx.db.getManagedEntries(ctx.profile).map((e) => [e.relativePath, e]),
      );
      const moves = ctx.db.albumMoves(ctx.library, ctx.profile);
      for (const move of moves) {
        signal.throwIfAborted();
        ctx.progress({
          phase: "Checking player folders",
          path: move.from,
          current: items.length + 1,
          total: moves.length,
        });
        items.push(await deviceCandidate(ctx, move, entries, signal));
      }
    } else items.push(...(await libraryCandidates(ctx, signal)));
    await ctx.guard();
    return new Organiser(ctx, items, identity, libraryIdentity);
  }

  preview(): AlbumPreview {
    return { id: this.id, rows: this.items.map(({ row }) => ({ ...row })) };
  }

  async apply(id: string, ids: string[], signal: AbortSignal): Promise<AlbumResult> {
    const selected = new Set(ids);
    const items = this.items.filter((c) => selected.has(c.row.id) && !c.row.blocked);
    if (this.used || this.id !== id || !items.length || items.length !== ids.length)
      throw new Error("Review a fresh set of folder moves");
    this.used = true;
    const { root, library, profile, db, progress } = this.ctx;
    const guard = async () => {
      await this.ctx.guard();
      if (
        (await rootIdentity(root)) !== this.identity ||
        (await rootIdentity(library)) !== this.libraryIdentity
      )
        throw new Error("The library or player mount changed");
    };
    const entries = new Map(
      profile ? db.getManagedEntries(profile).map((e) => [e.relativePath, e]) : [],
    );
    let completed = 0;
    try {
      for (const { row, mode, inventory } of items) {
        signal.throwIfAborted();
        await guard();
        const step = { current: completed + 1, total: items.length };
        progress({ ...step, phase: "Checking album", path: row.from });
        if (profile) {
          const live = await deviceCandidate(this.ctx, row, entries, signal);
          if (live.row.blocked || live.mode !== mode || live.inventory?.stamp !== inventory?.stamp)
            throw new Error(live.row.blocked || "The player changed after review");
          for (const file of inventory?.files ?? []) {
            const entry = entries.get(row.from + "/" + file)!;
            const relative = (mode === "move" ? row.from : row.to) + "/" + file;
            const filename = resolveAuthorisedPath(root, relative);
            await assertNoLinkComponents(root, filename, false);
            progress({ ...step, phase: "Verifying player copy", path: relative });
            if ((await sha256File(filename, signal)) !== entry.deviceSha256)
              throw new Error("Changed player file kept in place · " + relative);
          }
          await guard();
          if (mode !== "move") {
            const final = await deviceCandidate(this.ctx, row, entries, signal);
            if (
              final.row.blocked ||
              final.mode !== mode ||
              final.inventory?.stamp !== inventory?.stamp
            )
              throw new Error(final.row.blocked || "The player changed during verification");
          }
        }
        signal.throwIfAborted();
        if (mode === "move" && inventory) {
          progress({ ...step, phase: "Moving album", path: row.from });
          await moveFolder(
            root,
            row,
            inventory,
            guard,
            signal,
            profile ? undefined : () => db.beginAlbumMove(library, row, inventory.manifest),
          );
        }
        db.finishAlbumMove(library, row, profile);
        completed++;
      }
      return { completed };
    } catch (error) {
      return {
        completed,
        stopped: signal.aborted ? "Stopped. Completed moves have been saved." : reason(error),
      };
    }
  }
}
