import type { DatabaseSync } from "node:sqlite";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { isAudioPath } from "../domain/library-stats";
import { assertNoLinkComponents, resolveAuthorisedPath } from "../filesystem/paths";
import { validateRelativePath } from "../filesystem/path-guard";
import { fileVersion } from "../filesystem/version";
import { albumFolder, clean, readCredits, type TrackTags } from "../organise/tags";
import type { FileEvidence, ScanResult } from "../shared/types";
import type { Track, MusicPage } from "../shared/music";
import { TrackIndex } from "./search";

export function libraryKey(root: string) {
  return createHash("sha256").update(path.resolve(root)).digest("hex");
}
export function audioReference(name: string) {
  const check = validateRelativePath(name);
  return check.ok && check.path === name && !/\p{Cc}/u.test(name) && isAudioPath(name);
}
function describe(relativePath: string, tags?: TrackTags): Track {
  const folder = albumFolder(relativePath);
  const { name, ext } = path.posix.parse(relativePath);
  const missing = [
    "title",
    "artist",
    "album",
    "albumArtist",
    "genre",
    "year",
    "track",
    "disc",
  ].filter((field) => !tags?.[field === "genre" ? "genres" : (field as keyof TrackTags)]);
  const text = (value?: string) => clean(value).slice(0, 512);
  return {
    relativePath,
    title: text(tags?.title) || name,
    artist:
      text(tags?.artist) ||
      text(tags?.albumArtist) ||
      (folder.includes("/") ? path.posix.basename(path.posix.dirname(folder)) : ""),
    albumArtist: text(tags?.albumArtist),
    album: text(tags?.album) || (folder === "." ? "" : path.posix.basename(folder)),
    genre: text(tags?.genres?.join(", ")),
    year: tags?.year,
    track: tags?.track,
    disc: tags?.disc,
    duration: tags?.duration,
    format: ext.slice(1).toLowerCase(),
    missing,
    status: !tags ? "unreadable" : missing.length ? "incomplete" : "indexed",
  };
}

export class MusicCache {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS music_track (
      library_id TEXT NOT NULL, relative_path TEXT NOT NULL, evidence TEXT NOT NULL,
      metadata TEXT NOT NULL, PRIMARY KEY(library_id,relative_path)
    ) WITHOUT ROWID;
    UPDATE schema_version SET version=4 WHERE version<4`);
  }
  access(root: string) {
    const key = libraryKey(root);
    const find = this.db.prepare(
      "SELECT metadata FROM music_track WHERE library_id=? AND relative_path=? AND evidence=?",
    );
    const save = this.db.prepare("INSERT OR REPLACE INTO music_track VALUES(?,?,?,?)");
    return {
      get: (name: string, version: string) => {
        const row = find.get(key, name, version);
        return row ? (JSON.parse(String(row.metadata)) as Track) : undefined;
      },
      write: (batch: [string, string, Track][]) => {
        this.db.exec("BEGIN");
        try {
          for (const [name, version, row] of batch)
            save.run(key, name, version, JSON.stringify(row));
          this.db.exec("COMMIT");
        } catch (error) {
          this.db.exec("ROLLBACK");
          throw error;
        }
      },
    };
  }
}

export class MusicCatalogue {
  readonly index = new TrackIndex();
  readonly files = new Map<string, FileEvidence>();
  readonly stop = new AbortController();
  state: MusicPage["state"] = "indexing";
  constructor(readonly scan: ScanResult) {
    for (const entry of scan.entries)
      if (
        entry.kind === "file" &&
        entry.status === "complete" &&
        audioReference(entry.relativePath)
      )
        this.files.set(entry.relativePath, entry);
  }
  page(offset: number): MusicPage {
    return {
      generation: this.scan.generationId,
      state: this.state,
      total: this.files.size,
      indexed: this.index.rows.length,
      rows: this.index.rows.slice(offset, offset + 1000),
    };
  }
  async run(cache: MusicCache, reader = readCredits) {
    const { signal } = this.stop;
    const root = this.scan.root;
    const access = cache.access(root);
    const batch: [string, string, Track][] = [];
    try {
      await yieldTurn();
      for (const [name, file] of this.files) {
        if (signal.aborted) break;
        // Weak versions are sufficient for display hints only.
        const version = JSON.stringify([
          String(file.bytes),
          file.modifiedAtMs,
          file.changedAtMs,
          file.version,
        ]);
        let row = access.get(name, version);
        if (!row) {
          let tags: TrackTags | undefined;
          try {
            const filename = resolveAuthorisedPath(root, name);
            await assertNoLinkComponents(root, root, false);
            await assertNoLinkComponents(root, filename, false);
            tags = await reader(filename, signal);
            const stat = await fs.lstat(filename);
            if (
              !stat.isFile() ||
              fileVersion(stat) !== file.version ||
              stat.size !== Number(file.bytes) ||
              stat.mtimeMs !== file.modifiedAtMs ||
              stat.ctimeMs !== file.changedAtMs
            )
              tags = undefined;
          } catch {
            tags = undefined;
          }
          if (signal.aborted) break;
          row = describe(name, tags);
          if (tags) batch.push([name, version, row]);
        }
        this.index.add(row);
        if (this.index.rows.length % 128 === 0) {
          if (batch.length) access.write(batch.splice(0));
          await yieldTurn();
        }
      }
      if (batch.length) access.write(batch);
      this.state = signal.aborted ? "stopped" : "ready";
    } catch {
      this.state = "unavailable";
    }
  }
}
