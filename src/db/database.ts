import Database from "better-sqlite3";
import type { LibraryRecord, SelectionRule } from "../shared/types";

export class AppDatabase {
  private readonly db: Database.Database;

  public constructor(filePath: string) {
    this.db = new Database(filePath);
    this.db.pragma("journal_mode = WAL");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_version (
        version INTEGER NOT NULL
      );
      INSERT INTO schema_version (version)
      SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM schema_version);
      CREATE TABLE IF NOT EXISTS library (
        id TEXT PRIMARY KEY,
        root_path TEXT NOT NULL,
        last_scan_generation TEXT,
        last_scan_complete INTEGER,
        last_scan_at_ms INTEGER
      );
      CREATE TABLE IF NOT EXISTS selection_rule (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        profile_id TEXT NOT NULL DEFAULT 'development-device',
        relative_path TEXT NOT NULL,
        state TEXT NOT NULL CHECK(state IN ('include', 'exclude')),
        scope TEXT NOT NULL CHECK(scope IN ('folder', 'file')),
        UNIQUE(profile_id, relative_path, scope)
      );
    `);
  }

  public getLibrary(): LibraryRecord | undefined {
    const row = this.db.prepare("SELECT * FROM library ORDER BY id LIMIT 1").get() as
      | {
          id: string;
          root_path: string;
          last_scan_generation?: string;
          last_scan_complete?: number;
          last_scan_at_ms?: number;
        }
      | undefined;
    if (!row) return undefined;
    return {
      id: row.id,
      rootPath: row.root_path,
      lastScanGeneration: row.last_scan_generation,
      lastScanComplete:
        row.last_scan_complete === undefined ? undefined : row.last_scan_complete === 1,
      lastScanAtMs: row.last_scan_at_ms,
    };
  }

  public upsertLibrary(library: LibraryRecord): void {
    this.db
      .prepare(`
      INSERT INTO library (id, root_path, last_scan_generation, last_scan_complete, last_scan_at_ms)
      VALUES (@id, @rootPath, @lastScanGeneration, @lastScanComplete, @lastScanAtMs)
      ON CONFLICT(id) DO UPDATE SET
        root_path = excluded.root_path,
        last_scan_generation = excluded.last_scan_generation,
        last_scan_complete = excluded.last_scan_complete,
        last_scan_at_ms = excluded.last_scan_at_ms
    `)
      .run({
        id: library.id,
        rootPath: library.rootPath,
        lastScanGeneration: library.lastScanGeneration ?? null,
        lastScanComplete:
          library.lastScanComplete === undefined ? null : Number(library.lastScanComplete),
        lastScanAtMs: library.lastScanAtMs ?? null,
      });
  }

  public getSelectionRules(profileId = "development-device"): SelectionRule[] {
    const rows = this.db
      .prepare(
        "SELECT relative_path, state, scope FROM selection_rule WHERE profile_id = ? ORDER BY relative_path",
      )
      .all(profileId) as Array<{
      relative_path: string;
      state: SelectionRule["state"];
      scope: SelectionRule["scope"];
    }>;
    return rows.map((row) => ({
      relativePath: row.relative_path,
      state: row.state,
      scope: row.scope,
    }));
  }

  public replaceSelectionRules(rules: SelectionRule[], profileId = "development-device"): void {
    const transaction = this.db.transaction(() => {
      this.db.prepare("DELETE FROM selection_rule WHERE profile_id = ?").run(profileId);
      const insert = this.db.prepare(
        "INSERT INTO selection_rule (profile_id, relative_path, state, scope) VALUES (?, ?, ?, ?)",
      );
      for (const rule of rules) insert.run(profileId, rule.relativePath, rule.state, rule.scope);
    });
    transaction();
  }

  public close(): void {
    this.db.close();
  }
}
