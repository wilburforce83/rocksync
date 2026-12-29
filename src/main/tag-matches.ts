import { isAudioPath } from "../domain/library-stats";
import { pathIdentity } from "../domain/selection";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { clean, key, readCredits, type TrackTags } from "../organise/tags";
import type { Track } from "../shared/music";
import type { PlanOperation } from "../shared/types";

function trackKey(bytes: bigint, tags: TrackTags) {
  const fields = [tags.artist, tags.album, tags.title].map((value) => key(clean(value)));
  if (!tags.track || fields.some((value) => !value)) return;
  return JSON.stringify([String(bytes), ...fields, tags.track, tags.disc ?? 1]);
}

// A display hint for possible moves. Never read the library again or use
// tags as evidence in the plan, its approvals or the verified inventory.
export async function possibleTagMatches(
  root: string,
  operations: readonly PlanOperation[],
  tracks: readonly Track[],
  signal: AbortSignal,
) {
  const matches: { library: string; device: string }[] = [];
  if (!operations.some((op) => op.action === "import")) return matches;
  const missing = new Map(
    operations
      .filter((op) => op.action === "add" || op.action === "restore")
      .map((op) => [pathIdentity(op.relativePath), op.bytes]),
  );
  if (!missing.size) return matches;
  const sizes = new Set<bigint>();
  const candidates = new Map<string, string | null>();
  for (const track of tracks) {
    const size = missing.get(pathIdentity(track.relativePath));
    if (
      size === undefined ||
      track.missing.some((field) => ["artist", "album", "title", "track"].includes(field))
    )
      continue;
    const id = trackKey(size, track);
    if (!id) continue;
    sizes.add(size);
    candidates.set(id, candidates.has(id) ? null : track.relativePath);
  }
  // Bound optional tag I/O even on a largely unmanaged player.
  const extras = operations.filter(
    (op) => op.action === "import" && sizes.has(op.bytes) && isAudioPath(op.relativePath),
  );
  for (const op of extras.slice(0, 16)) {
    signal.throwIfAborted();
    const filename = resolveAuthorisedPath(root, op.relativePath);
    await assertNoLinkComponents(root, filename, false);
    const tags = await readCredits(filename, signal).catch(() => undefined);
    signal.throwIfAborted();
    const id = tags && trackKey(op.bytes, tags);
    const library = id && candidates.get(id);
    if (library) matches.push({ library, device: op.relativePath });
  }
  return matches;
}
