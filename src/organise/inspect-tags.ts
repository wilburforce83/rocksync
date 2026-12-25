import path from "node:path";
import { isAudioPath } from "../domain/library-stats";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import type { ScanResult } from "../shared/types";
import type { TagFinding, TagIssue, TagProgress, TagReport } from "../shared/metadata";
import { rootIdentity } from "./folders";
import { albumFolder, clean, hasGuest, key, readCredits, type TrackTags } from "./tags";

interface Track {
  relativePath: string;
  tags: TrackTags;
}

function validNumber(value?: number) {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function text(value?: string) {
  const name = clean(value);
  return /^(?:\[untagged\]|<unknown>|unknown (?:artist|album|title|genre))$/i.test(name)
    ? ""
    : name;
}

function summary(tags: TrackTags) {
  const fields = [
    ["Title", tags.title],
    ["Artist", tags.artist],
    ["Album", tags.album],
    ["Album Artist", tags.albumArtist],
    ["Disc", tags.disc],
    ["Track", tags.track],
  ] as const;
  return fields
    .filter(([, value]) => value !== undefined && value !== "")
    .map(([label, value]) => label + " · " + clean(String(value)).slice(0, 180))
    .join("   /   ");
}

// Folder boundaries match Organise. Loose tracks have no shared album context.
export function checkFolder(folder: string, tracks: Track[]): TagFinding[] {
  const values = (field: "artist" | "album" | "albumArtist") =>
    new Set(tracks.map((t) => key(text(t.tags[field]))).filter(Boolean));
  const credits = values("albumArtist");
  const mixedTitles = values("album").size > 1;
  const needCredit =
    credits.size > 0 ||
    values("artist").size > 1 ||
    tracks.some(
      ({ tags }) =>
        tags.compilation ||
        hasGuest(clean(tags.artist)) ||
        /^(?:various artists|v\.?a\.?)$/i.test(clean(tags.artist)),
    );
  const multiDisc = tracks.some(
    ({ tags, relativePath }) =>
      (tags.discs ?? 0) > 1 || (tags.disc ?? 0) > 1 || path.posix.dirname(relativePath) !== folder,
  );
  // Avoid treating the same track number on two separate discs as a duplicate,
  // including when the only evidence of the disc is its folder.
  const position = ({ tags, relativePath }: Track) =>
    JSON.stringify([
      key(text(tags.album)),
      validNumber(tags.disc) ? tags.disc : multiDisc ? path.posix.dirname(relativePath) : 1,
      tags.track,
    ]);
  const positions = new Map<string, number>();
  for (const track of tracks) {
    const id = position(track);
    positions.set(id, (positions.get(id) ?? 0) + 1);
  }
  const findings: TagFinding[] = [];
  for (const track of tracks) {
    const { tags, relativePath } = track;
    const issues: TagIssue[] = [];
    if (!text(tags.title)) issues.push("title");
    if (!text(tags.artist)) issues.push("artist");
    if (!text(tags.album)) issues.push("album");
    else if (mixedTitles) issues.push("albums");
    if (!text(tags.albumArtist)) issues.push(needCredit ? "albumArtist" : "soloCredit");
    else if (credits.size > 1) issues.push("credits");
    if (!validNumber(tags.track)) issues.push("track");
    else if ((positions.get(position(track)) ?? 0) > 1) issues.push("duplicate");
    if (multiDisc && !validNumber(tags.disc)) issues.push("disc");
    if (!validNumber(tags.year)) issues.push("year");
    if (!tags.genres?.some(text)) issues.push("genre");
    if (issues.length) findings.push({ relativePath, folder, issues, summary: summary(tags) });
  }
  return findings;
}

export async function inspectTags(
  scan: ScanResult,
  signal: AbortSignal,
  progress: (event: TagProgress) => void,
): Promise<TagReport> {
  const root = scan.root;
  const identity = await rootIdentity(root);
  const groups = new Map<string, string[]>();
  let total = 0;
  for (const entry of scan.entries) {
    if (entry.kind !== "file" || !isAudioPath(entry.relativePath)) continue;
    const folder = albumFolder(entry.relativePath);
    const group = folder === "." ? entry.relativePath : folder;
    const files = groups.get(group) ?? [];
    files.push(entry.relativePath);
    groups.set(group, files);
    total++;
  }
  const findings: TagFinding[] = [];
  let checked = 0;
  for (const files of groups.values()) {
    const folder = albumFolder(files[0]);
    const tracks: Track[] = [];
    for (const relativePath of files) {
      signal.throwIfAborted();
      progress({ current: checked + 1, total, path: relativePath });
      try {
        const file = resolveAuthorisedPath(root, relativePath);
        await assertNoLinkComponents(root, file, false);
        tracks.push({ relativePath, tags: await readCredits(file, signal) });
      } catch {
        signal.throwIfAborted();
        findings.push({ relativePath, folder, issues: ["unreadable"], summary: "" });
      }
      checked++;
    }
    findings.push(...checkFolder(folder, tracks));
  }
  signal.throwIfAborted();
  if ((await rootIdentity(root)) !== identity)
    throw new Error("The library changed. Scan it again.");
  return { generationId: scan.generationId, checked, skipped: scan.errors.length, findings };
}
