import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { newId } from "../shared/ids";
import type { Playlist, PlaylistEntry } from "../shared/music";
import { audioReference, libraryKey } from "../music/catalogue";
import type { FolderMove } from "../shared/organise";

const version = { id: z.string().max(64), modified: z.number().int() };
const entry = z.union([
  z.object({ path: z.string().refine(audioReference) }).strict(),
  z.object({ unmatched: z.string().min(1).max(512) }).strict(),
]);
const request = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("delete"), ...version }),
  z.object({
    kind: z.literal("save"),
    duplicateOf: z.string().max(64).optional(),
    playlist: z.object({
      ...version,
      name: z
        .string()
        .trim()
        .min(1)
        .max(120)
        .regex(/^[^\p{Cc}]+$/u),
      entries: z.array(entry).max(100000),
    }),
  }),
]);

export class PlaylistStore {
  // Keep previously authorised missing entries available to the editor's undo stack.
  private readonly history = new Map<string, PlaylistEntry[][]>();
  constructor(private readonly db: DatabaseSync) {
    db.exec(`CREATE TABLE IF NOT EXISTS playlist(
 id TEXT PRIMARY KEY,library_id TEXT NOT NULL,name TEXT NOT NULL,created INTEGER NOT NULL,modified INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS playlist_entry(
 playlist_id TEXT NOT NULL REFERENCES playlist(id) ON DELETE CASCADE,position INTEGER NOT NULL,
 relative_path TEXT,unmatched TEXT,CHECK((relative_path IS NULL) <> (unmatched IS NULL)),PRIMARY KEY(playlist_id,position));
 UPDATE schema_version SET version=5 WHERE version<5`);
  }
  list(root: string): Playlist[] {
    const lists = this.db
      .prepare(
        "SELECT id,name,modified FROM playlist WHERE library_id=? ORDER BY name COLLATE NOCASE,id",
      )
      .all(libraryKey(root));
    const entries = this.db.prepare(
      "SELECT relative_path,unmatched FROM playlist_entry WHERE playlist_id=? ORDER BY position",
    );
    return lists.map((row) => ({
      id: String(row.id),
      name: String(row.name),
      modified: Number(row.modified),
      entries: entries
        .all(row.id)
        .map((e) =>
          e.relative_path ? { path: String(e.relative_path) } : { unmatched: String(e.unmatched) },
        ),
    }));
  }
  edit(root: string, input: unknown, files: ReadonlyMap<string, unknown>, importing = false) {
    const command = request.parse(input);
    const { id, modified } = command.kind === "delete" ? command : command.playlist;
    const original = this.list(root).find(
      (p) => p.id === (id || (command.kind === "save" && command.duplicateOf)),
    );
    if (
      (id || command.kind === "delete" || (command.kind === "save" && command.duplicateOf)) &&
      (!original || original.modified !== modified)
    )
      throw new Error("Playlist changed. Reopen Playlists.");
    const key = id || newId();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (command.kind === "delete") {
        this.db.prepare("DELETE FROM playlist WHERE id=?").run(key);
      } else {
        const { name, entries } = command.playlist;
        const allowed = [...(original?.entries ?? []), ...(this.history.get(key) ?? []).flat()];
        const previous = new Set(allowed.map((e) => e.path));
        const unresolved = new Set(allowed.map((e) => e.unmatched));
        const now = Math.max(Date.now(), (original?.modified ?? 0) + 1);
        this.db
          .prepare(
            "INSERT INTO playlist VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,modified=excluded.modified",
          )
          .run(key, libraryKey(root), name, now, now);
        this.db.prepare("DELETE FROM playlist_entry WHERE playlist_id=?").run(key);
        const insert = this.db.prepare("INSERT INTO playlist_entry VALUES(?,?,?,?)");
        entries.forEach((e: PlaylistEntry, i) => {
          if (
            e.path
              ? !files.has(e.path) && !previous.has(e.path)
              : !importing && !unresolved.has(e.unmatched)
          )
            throw new Error("Choose tracks from the current library.");
          insert.run(key, i, e.path ?? null, e.unmatched ?? null);
        });
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
    if (command.kind === "delete") this.history.delete(key);
    else if (original) {
      const missing = original.entries.filter((e) => !e.path || !files.has(e.path));
      this.history.set(key, [...(this.history.get(key) ?? []).slice(-19), missing]);
    }
    return key;
  }
  relocate(root: string, { from, to }: FolderMove) {
    this.history.clear();
    const library = libraryKey(root);
    this.db
      .prepare(`UPDATE playlist SET modified=max(modified+1,?) WHERE library_id=? AND id IN
 (SELECT playlist_id FROM playlist_entry WHERE instr(relative_path,?)=1)`)
      .run(Date.now(), library, from + "/");
    this.db
      .prepare(`UPDATE playlist_entry SET relative_path=?||substr(relative_path,length(?)+1)
 WHERE instr(relative_path,?)=1 AND playlist_id IN (SELECT id FROM playlist WHERE library_id=?)`)
      .run(to, from, from + "/", library);
  }
}
