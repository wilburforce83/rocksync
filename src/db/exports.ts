import type { DatabaseSync } from "node:sqlite";
import type { PlanOperation } from "../shared/types";
import type { PlaylistDevice } from "../shared/music";
import { libraryKey } from "../music/catalogue";

export class DevicePlaylists {
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS catalogue(profile TEXT PRIMARY KEY REFERENCES device_profile(id),directory TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS playlist_assignment(profile TEXT REFERENCES device_profile(id),playlist TEXT REFERENCES playlist(id) ON DELETE CASCADE,PRIMARY KEY(profile,playlist));
 CREATE TABLE IF NOT EXISTS playlist_export(profile TEXT NOT NULL,library TEXT NOT NULL,directory TEXT NOT NULL,file TEXT NOT NULL,
 playlist TEXT NOT NULL,hash TEXT NOT NULL,verified INTEGER NOT NULL,remove INTEGER NOT NULL DEFAULT 0,
 PRIMARY KEY(profile,directory,file));
 UPDATE schema_version SET version=6 WHERE version<6`);
  }
  directory(profile: string) {
    return this.db.prepare("SELECT directory FROM catalogue WHERE profile=?").get(profile)
      ?.directory as string | undefined;
  }
  authorise(profile: string, directory: string) {
    this.db.prepare("INSERT OR REPLACE INTO catalogue VALUES(?,?)").run(profile, directory);
  }
  assignedPaths(profile: string, root: string) {
    return this.db
      .prepare(`SELECT DISTINCT e.relative_path FROM playlist_assignment a
      JOIN playlist p ON p.id=a.playlist JOIN playlist_entry e ON e.playlist_id=p.id
      WHERE a.profile=? AND p.library_id=? AND e.relative_path IS NOT NULL`)
      .all(profile, libraryKey(root))
      .map((row) => String(row.relative_path));
  }
  status(profile: string, root: string): PlaylistDevice {
    const directory = this.directory(profile);
    const library = libraryKey(root);
    return {
      directory,
      ids: this.db
        .prepare(
          "SELECT playlist FROM playlist_assignment JOIN playlist ON playlist.id=playlist_assignment.playlist WHERE profile=? AND library_id=?",
        )
        .all(profile, library)
        .map((row) => String(row.playlist)),
      exports: this.db
        .prepare("SELECT * FROM playlist_export WHERE profile=? AND library=? AND directory=?")
        .all(profile, library, directory ?? "")
        .map((row) => ({
          id: String(row.playlist),
          file: String(row.file),
          hash: String(row.hash),
          remove: !!row.remove,
        })),
    };
  }
  assign(profile: string, id: string, enabled: boolean) {
    this.db
      .prepare(
        enabled
          ? "INSERT OR IGNORE INTO playlist_assignment VALUES(?,?)"
          : "DELETE FROM playlist_assignment WHERE profile=? AND playlist=?",
      )
      .run(profile, id);
  }
  requestRemoval(profile: string, root: string, file: string, enabled: boolean) {
    const status = this.status(profile, root);
    if (!status.exports.some((e) => e.file === file)) throw new Error("Unknown playlist copy.");
    this.db
      .prepare("UPDATE playlist_export SET remove=? WHERE profile=? AND directory=? AND file=?")
      .run(Number(enabled), profile, status.directory!, file);
  }
  commit(profile: string, op: PlanOperation, hash?: string) {
    const info = op.playlist!;
    if (this.directory(profile) !== info.directory)
      throw new Error("Catalogue authorisation changed.");
    if (op.action === "retire") {
      this.db
        .prepare(
          "DELETE FROM playlist_export WHERE profile=? AND directory=? AND file=? AND hash=?",
        )
        .run(profile, info.directory, op.relativePath, op.expectedDestinationSha256!);
    } else {
      if (!hash || hash !== op.sourceSha256) throw new Error("Playlist verification failed.");
      this.db
        .prepare("INSERT OR REPLACE INTO playlist_export VALUES(?,?,?,?,?,?,?,0)")
        .run(profile, info.library, info.directory, op.relativePath, info.id, hash, Date.now());
    }
  }
}
