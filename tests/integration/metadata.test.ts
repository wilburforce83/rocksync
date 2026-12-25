import { promises as fs } from "node:fs";
import path from "node:path";
import os from "node:os";
import { expect, it } from "vitest";
import { tagged } from "../album-fixture.cjs";
import { checkFolder, inspectTags } from "../../src/organise/inspect-tags";
import type { TrackTags } from "../../src/organise/tags";
import { scanDirectory } from "../../src/filesystem/scan";
import { optionalTag } from "../../src/shared/metadata";

const complete: TrackTags = {
  artist: "Group",
  albumArtist: "Group",
  album: "Debut",
  track: 1,
  title: "First",
  genres: ["Rock"],
  year: 2003,
};
const song = (relativePath: string, fields: TrackTags = {}) => ({
  relativePath,
  tags: { ...complete, ...fields },
});

it("keeps optional browse fields out of the main warnings for consistent solo credits", () => {
  expect(checkFolder("Debut", [song("Debut/one.flac")])).toEqual([]);
  const rows = checkFolder("Debut", [
    song("Debut/one.flac", { albumArtist: "", year: 0, genres: [] }),
  ]);
  expect(rows[0].issues).toEqual(["soloCredit", "year", "genre"]);
  expect(rows[0].issues.every(optionalTag)).toBe(true);
});

it("distinguishes blank and placeholder tags from valid credits and flags guest releases", () => {
  const rows = checkFolder("Debut", [
    song("Debut/one.flac", { artist: "  ", album: "[Untagged]", title: "  ", track: 0 }),
    song("Debut/two.flac", {
      artist: "Group feat. Guest",
      albumArtist: "Unknown Artist",
      track: 2,
    }),
  ]);
  expect(rows[0].issues).toEqual(["title", "artist", "album", "track"]);
  expect(rows[1].issues).toEqual(["albumArtist"]);
  expect(
    checkFolder("Mix", [song("Mix/one.flac", { compilation: true, albumArtist: "" })])[0].issues,
  ).toEqual(["albumArtist"]);
  expect(
    checkFolder("Mix", [song("Mix/one.flac"), song("Mix/two.flac", { artist: "Other", track: 2 })]),
  ).toEqual([]);
});

it("reports conflicting album tags and repeated positions without marking distinct discs as duplicates", () => {
  const mixed = checkFolder("Debut", [
    song("Debut/one.flac"),
    song("Debut/two.flac", { albumArtist: "Another", album: "Alternate" }),
  ]);
  expect(mixed.map((row) => row.issues)).toEqual([
    ["albums", "credits"],
    ["albums", "credits"],
  ]);
  const a = song("Debut/CD 1/one.flac", { disc: 1 });
  const b = song("Debut/CD 2/one.flac", { disc: 2 });
  expect(checkFolder("Debut", [a, b])).toEqual([]);
  expect(
    checkFolder("Debut", [a, b, song("Debut/CD 2/copy.flac", { disc: 2 })]).map(
      (row) => row.issues,
    ),
  ).toEqual([["duplicate"], ["duplicate"]]);
  expect(
    checkFolder("Debut", [song("Debut/CD 1/one.flac"), song("Debut/CD 2/one.flac")]).map(
      (row) => row.issues,
    ),
  ).toEqual([["disc"], ["disc"]]);
});

it("reads only audio, keeps loose files independent, isolates parser errors and never rewrites the source", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "rs-tag-data-"));
  try {
    const data = tagged("Band", "Band", "Record", false, [
      "TITLE=Song",
      "TRACKNUMBER=1/10",
      "DISCNUMBER=1/2",
      "DATE=2020",
      "GENRE=Rock",
    ]);
    await fs.writeFile(path.join(root, "one.flac"), data);
    await fs.writeFile(
      path.join(root, "two.flac"),
      tagged("Solo", "Solo", "Other", false, ["TRACKNUMBER=1"]),
    );
    await fs.writeFile(path.join(root, "untagged.flac"), tagged("", "", ""));
    await fs.writeFile(path.join(root, "cover.jpg"), "Cover");
    await fs.writeFile(path.join(root, "bad.mp3"), "broken");
    const scan = await scanDirectory(root, { rootKind: "library" });
    const progress: number[] = [];
    const report = await inspectTags(scan, new AbortController().signal, (p) =>
      progress.push(p.current),
    );
    expect(report.checked).toBe(4);
    expect(progress).toEqual([1, 2, 3, 4]);
    expect(report.findings.map((r) => r.issues)).toEqual([
      ["unreadable"],
      ["title", "year", "genre"],
      ["title", "artist", "album", "soloCredit", "track", "year", "genre"],
    ]);
    expect(await fs.readFile(path.join(root, "one.flac"))).toEqual(data);
    const stop = new AbortController();
    await expect(inspectTags(scan, stop.signal, () => stop.abort())).rejects.toThrow();
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
});
