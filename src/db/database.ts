import { DevicePlaylists } from "./exports";
import { PlaylistStore } from "./playlists";
import { libraryKey, MusicCache } from "../music/catalogue";
import { DatabaseSync } from "node:sqlite";
import { deserialiseScan, serialiseScan } from "../shared/types";
import { pathIdentity } from "../domain/selection";
import type {
  DeviceProfile,
  LibraryRecord,
  ManagedEntry,
  PairDetails,
  PlanOperation,
  TransferMethod,
  SelectionRule,
  SyncJobState,
  SyncPlan,
  TransferInfo,
  ScanResult,
  SerializedScanResult,
} from "../shared/types";
import type { FolderMove } from "../shared/organise";
import type { JournalEntry } from "../sync/journal";

export class AppDatabase {
  readonly exports: DevicePlaylists;
  readonly playlists: PlaylistStore;
  readonly music: MusicCache;
  private readonly db: DatabaseSync;

  public constructor(filePath: string) {
    this.db = new DatabaseSync(filePath);
    this.db.exec("PRAGMA journal_mode = WAL");
    this.migrate();
    this.music = new MusicCache(this.db);
    this.playlists = new PlaylistStore(this.db);
    this.exports = new DevicePlaylists(this.db);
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
      CREATE TABLE IF NOT EXISTS device_profile (
        id TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        marker_id TEXT NOT NULL UNIQUE,
        volume_id TEXT,
        authorised_music_path TEXT NOT NULL,
        auto_sync_enabled INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS managed_entry (
        profile_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        source_sha256 TEXT NOT NULL,
        device_sha256 TEXT NOT NULL,
        bytes TEXT NOT NULL,
        verified_at_ms INTEGER NOT NULL,
        PRIMARY KEY(profile_id, relative_path)
      );
      CREATE TABLE IF NOT EXISTS unmanaged_entry (
        profile_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        marked_at_ms INTEGER NOT NULL,
        PRIMARY KEY(profile_id, relative_path)
      );
      CREATE TABLE IF NOT EXISTS sync_job_operation (
        job_id TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        relative_path TEXT NOT NULL,
        state TEXT NOT NULL,
        temp_path TEXT,
        backup_path TEXT,
        expected_sha256 TEXT,
        expected_bytes TEXT,
        message TEXT,
        updated_at_ms INTEGER NOT NULL,
        PRIMARY KEY(job_id, operation_id)
      );
      CREATE TABLE IF NOT EXISTS sync_job (
        job_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        state TEXT NOT NULL,
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS album_move (
        root TEXT NOT NULL, profile TEXT NOT NULL, source TEXT NOT NULL,
        destination TEXT NOT NULL, manifest TEXT NOT NULL,
        PRIMARY KEY(root, profile, source)
      );
      CREATE TABLE IF NOT EXISTS app_setting (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scan_cache (
        cache_key TEXT PRIMARY KEY,
        scan_json TEXT NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
    `);
    // Convert a legacy global pause without silently enabling any player.
    this.db.exec(`
      INSERT OR IGNORE INTO app_setting(key, value)
        SELECT 'paused:' || id, '1' FROM device_profile WHERE auto_sync_enabled = 1
        AND EXISTS (SELECT 1 FROM app_setting WHERE key='automatic_sync_paused' AND value='1');
      DELETE FROM app_setting WHERE key='automatic_sync_paused';
    `);
    const columns = new Set(
      this.db
        .prepare("PRAGMA table_info(sync_job_operation)")
        .all()
        .map((row) => row.name),
    );
    for (const name of ["expected_sha256", "expected_bytes", "copy_info"])
      if (!columns.has(name))
        this.db.exec("ALTER TABLE sync_job_operation ADD COLUMN " + name + " TEXT");
    const managed = new Set(
      this.db
        .prepare("PRAGMA table_info(managed_entry)")
        .all()
        .map((row) => row.name),
    );
    for (const column of ["source_version", "device_version"])
      if (!managed.has(column))
        this.db.exec("ALTER TABLE managed_entry ADD COLUMN " + column + " TEXT");
    for (const column of ["source_mtime", "device_mtime"])
      if (!managed.has(column))
        this.db.exec("ALTER TABLE managed_entry ADD COLUMN " + column + " REAL");
    if (!managed.has("library_key"))
      this.db.exec("ALTER TABLE managed_entry ADD COLUMN library_key TEXT");
    if (!managed.has("needs_check"))
      this.db.exec("ALTER TABLE managed_entry ADD COLUMN needs_check INTEGER NOT NULL DEFAULT 0");
    this.db.exec("UPDATE schema_version SET version=8 WHERE version < 8");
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
    this.db.exec("BEGIN");
    try {
      this.db.prepare("DELETE FROM selection_rule WHERE profile_id = ?").run(profileId);
      const insert = this.db.prepare(
        "INSERT INTO selection_rule (profile_id, relative_path, state, scope) VALUES (?, ?, ?, ?)",
      );
      for (const rule of rules) insert.run(profileId, rule.relativePath, rule.state, rule.scope);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public upsertDeviceProfile(profile: DeviceProfile): void {
    this.db
      .prepare(`
      INSERT INTO device_profile (id, label, marker_id, volume_id, authorised_music_path, auto_sync_enabled)
      VALUES (@id, @label, @markerId, @volumeId, @authorisedMusicPath, @autoSyncEnabled)
      ON CONFLICT(id) DO UPDATE SET
        label = excluded.label,
        marker_id = excluded.marker_id,
        volume_id = excluded.volume_id,
        authorised_music_path = excluded.authorised_music_path,
        auto_sync_enabled = excluded.auto_sync_enabled
    `)
      .run({
        id: profile.id,
        label: profile.label,
        markerId: profile.markerId,
        volumeId: profile.volumeId ?? null,
        authorisedMusicPath: profile.authorisedMusicPath,
        autoSyncEnabled: Number(profile.autoSyncEnabled),
      });
  }

  public getDeviceProfiles(): DeviceProfile[] {
    const rows = this.db.prepare("SELECT * FROM device_profile ORDER BY label").all() as Array<{
      id: string;
      label: string;
      marker_id: string;
      volume_id?: string;
      authorised_music_path: string;
      auto_sync_enabled: number;
    }>;
    return rows.map((row) => ({
      id: row.id,
      label: row.label,
      markerId: row.marker_id,
      volumeId: row.volume_id ?? undefined,
      authorisedMusicPath: row.authorised_music_path,
      autoSyncEnabled: row.auto_sync_enabled === 1,
      ...(this.getBooleanSetting("paused:" + row.id) ? { syncPaused: true } : {}),
    }));
  }

  public renameDeviceProfile(profileId: string, label: string): DeviceProfile | undefined {
    this.db.prepare("UPDATE device_profile SET label = ? WHERE id = ?").run(label, profileId);
    return this.getDeviceProfiles().find((profile) => profile.id === profileId);
  }

  public getBooleanSetting(key: string, fallback = false): boolean {
    const row = this.db.prepare("SELECT value FROM app_setting WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row ? row.value === "1" : fallback;
  }

  public setBooleanSetting(key: string, value: boolean): void {
    this.db
      .prepare(`
      INSERT INTO app_setting (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `)
      .run(key, value ? "1" : "0");
  }

  public saveScanCache(key: string, scan: ScanResult): void {
    this.db
      .prepare(`
      INSERT INTO scan_cache (cache_key, scan_json, updated_at_ms) VALUES (?, ?, ?)
      ON CONFLICT(cache_key) DO UPDATE SET scan_json = excluded.scan_json, updated_at_ms = excluded.updated_at_ms
    `)
      .run(key, JSON.stringify(serialiseScan(scan)), Date.now());
  }

  public getScanCache(key: string): ScanResult | undefined {
    const row = this.db.prepare("SELECT scan_json FROM scan_cache WHERE cache_key = ?").get(key) as
      | { scan_json: string }
      | undefined;
    if (!row) return undefined;
    try {
      return deserialiseScan(JSON.parse(row.scan_json) as SerializedScanResult);
    } catch {
      return undefined;
    }
  }

  public ownsVerifiedCopy(profileId: string, relativePath: string, sha256: string) {
    const exact = this.db
      .prepare(
        "SELECT 1 FROM managed_entry WHERE profile_id=? AND relative_path=? AND source_sha256=? AND device_sha256=?",
      )
      .get(profileId, relativePath, sha256, sha256);
    if (exact) return true;
    const identity = pathIdentity(relativePath);
    return this.getManagedEntries(profileId).some(
      (entry) =>
        pathIdentity(entry.relativePath) === identity &&
        entry.sourceSha256 === sha256 &&
        entry.deviceSha256 === sha256,
    );
  }

  public getManagedEntries(profileId: string): ManagedEntry[] {
    const rows = this.db
      .prepare("SELECT * FROM managed_entry WHERE profile_id = ? ORDER BY relative_path")
      .all(profileId) as Array<{
      profile_id: string;
      relative_path: string;
      source_sha256: string;
      device_sha256: string;
      source_version?: string;
      device_version?: string;
      source_mtime?: number;
      device_mtime?: number;
      library_key?: string;
      needs_check: number;
      bytes: string;
      verified_at_ms: number;
    }>;
    return rows.map((row) => ({
      profileId: row.profile_id,
      relativePath: row.relative_path,
      sourceSha256: row.source_sha256,
      deviceSha256: row.device_sha256,
      sourceVersion: row.source_version ?? undefined,
      deviceVersion: row.device_version ?? undefined,
      sourceModifiedAtMs: row.source_mtime ?? undefined,
      deviceModifiedAtMs: row.device_mtime ?? undefined,
      libraryKey: row.library_key ?? undefined,
      needsCheck: !!row.needs_check,
      bytes: BigInt(row.bytes),
      verifiedAtMs: row.verified_at_ms,
    }));
  }

  public upsertManagedEntry(entry: ManagedEntry): void {
    this.db
      .prepare(`
      INSERT INTO managed_entry (profile_id, relative_path, source_sha256, device_sha256, bytes, verified_at_ms, source_version, device_version, source_mtime, device_mtime, library_key, needs_check)
      VALUES (@profileId, @relativePath, @sourceSha256, @deviceSha256, @bytes, @verifiedAtMs, @sourceVersion, @deviceVersion, @sourceModifiedAtMs, @deviceModifiedAtMs, @libraryKey, @needsCheck)
      ON CONFLICT(profile_id, relative_path) DO UPDATE SET
        source_sha256 = excluded.source_sha256,
        device_sha256 = excluded.device_sha256,
        source_version=excluded.source_version,device_version=excluded.device_version,
        source_mtime=excluded.source_mtime,device_mtime=excluded.device_mtime,
        library_key=excluded.library_key,needs_check=excluded.needs_check,
        bytes = excluded.bytes,
        verified_at_ms = excluded.verified_at_ms
    `)
      .run({
        profileId: entry.profileId,
        relativePath: entry.relativePath,
        sourceSha256: entry.sourceSha256,
        deviceSha256: entry.deviceSha256,
        sourceVersion: entry.sourceVersion ?? null,
        deviceVersion: entry.deviceVersion ?? null,
        sourceModifiedAtMs: entry.sourceModifiedAtMs ?? null,
        deviceModifiedAtMs: entry.deviceModifiedAtMs ?? null,
        libraryKey: entry.libraryKey ?? null,
        needsCheck: entry.needsCheck ? 1 : 0,
        bytes: entry.bytes.toString(),
        verifiedAtMs: entry.verifiedAtMs,
      });
  }

  // Refresh hints for an existing pair only. Comparisons never create ownership
  // or replace either verified hash, even if both sides changed together.
  public recordChecks(profileId: string, root: string, checks: Map<string, PairDetails | null>) {
    if (!checks.size) return;
    const matched = this.db.prepare(`UPDATE managed_entry SET source_version=?,device_version=?,
      source_mtime=?,device_mtime=?,library_key=?,verified_at_ms=?,needs_check=0
      WHERE profile_id=? AND relative_path=?`);
    const changed = this.db.prepare(
      "UPDATE managed_entry SET needs_check=1 WHERE profile_id=? AND relative_path=?",
    );
    const key = libraryKey(root);
    const now = Date.now();
    this.db.exec("BEGIN IMMEDIATE");
    try {
      for (const [file, pair] of checks) {
        if (!pair) changed.run(profileId, file);
        else
          matched.run(
            pair.sourceVersion ?? null,
            pair.deviceVersion ?? null,
            pair.sourceModifiedAtMs ?? null,
            pair.deviceModifiedAtMs ?? null,
            key,
            now,
            profileId,
            file,
          );
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public deleteManagedEntry(profileId: string, relativePath: string): void {
    this.db
      .prepare("DELETE FROM managed_entry WHERE profile_id = ? AND relative_path = ?")
      .run(profileId, relativePath);
    const identity = pathIdentity(relativePath);
    for (const entry of this.getManagedEntries(profileId))
      if (pathIdentity(entry.relativePath) === identity)
        this.db
          .prepare("DELETE FROM managed_entry WHERE profile_id = ? AND relative_path = ?")
          .run(profileId, entry.relativePath);
  }

  public getUnmanagedEntries(profileId: string): string[] {
    return (
      this.db
        .prepare(
          "SELECT relative_path FROM unmanaged_entry WHERE profile_id = ? ORDER BY relative_path",
        )
        .all(profileId) as Array<{ relative_path: string }>
    ).map((row) => row.relative_path);
  }

  public markUnmanagedEntry(profileId: string, relativePath: string): void {
    this.db
      .prepare(
        `INSERT INTO unmanaged_entry (profile_id, relative_path, marked_at_ms)
         VALUES (?, ?, ?)
         ON CONFLICT(profile_id, relative_path) DO UPDATE SET marked_at_ms=excluded.marked_at_ms`,
      )
      .run(profileId, relativePath, Date.now());
  }

  public forgetUnmanagedEntry(profileId: string, relativePath: string): void {
    this.db
      .prepare("DELETE FROM unmanaged_entry WHERE profile_id = ? AND relative_path = ?")
      .run(profileId, relativePath);
    const identity = pathIdentity(relativePath);
    for (const entry of this.getUnmanagedEntries(profileId))
      if (pathIdentity(entry) === identity)
        this.db
          .prepare("DELETE FROM unmanaged_entry WHERE profile_id = ? AND relative_path = ?")
          .run(profileId, entry);
  }

  public albumMoves(root: string, profile = "") {
    return this.db
      .prepare(
        "SELECT source AS [from], destination AS [to], manifest FROM album_move WHERE root=? AND profile=? ORDER BY source",
      )
      .all(root, profile) as unknown as Array<FolderMove & { manifest: string }>;
  }

  public pendingAlbums(root: string) {
    return this.db
      .prepare("SELECT profile, source AS [from], destination AS [to] FROM album_move WHERE root=?")
      .all(root) as unknown as Array<FolderMove & { profile: string }>;
  }

  public beginAlbumMove(root: string, move: FolderMove, manifest: string) {
    this.db
      .prepare("INSERT INTO album_move VALUES (?,?,?,?,?)")
      .run(root, "", move.from, move.to, manifest);
  }

  public forgetAlbumMove(root: string, move: FolderMove, profile = "") {
    this.db
      .prepare("DELETE FROM album_move WHERE root=? AND profile=? AND source=? AND destination=?")
      .run(root, profile, move.from, move.to);
  }

  // The empty profile is an approved library rename in progress. Commit the
  // new rules and all deferred player work in the same SQLite transaction.
  public finishAlbumMove(root: string, move: FolderMove, profile = "") {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const { from, to } = move;
      const taken = this.db
        .prepare("DELETE FROM album_move WHERE root=? AND profile=? AND source=? AND destination=?")
        .run(root, profile, from, to);
      if (!taken.changes) throw new Error("The folder move has already been resolved.");
      if (!profile) {
        this.playlists.relocate(root, move);
        const profiles = new Set([
          "development-device",
          ...this.getDeviceProfiles().map((p) => p.id),
        ]);
        const lookup = this.db.prepare(
          "SELECT state FROM selection_rule WHERE profile_id=? AND relative_path=? AND scope='folder'",
        );
        const included = (id: string, folder: string) => {
          for (;;) {
            const rule = lookup.get(id, folder);
            if (rule) return rule.state === "include";
            if (!folder) return false;
            folder = folder.substring(0, folder.lastIndexOf("/"));
          }
        };
        const relocate = this.db.prepare(
          "UPDATE selection_rule SET relative_path=? || substr(relative_path,length(?)+1) WHERE profile_id=? AND (relative_path=? OR instr(relative_path,?)=1)",
        );
        for (const id of profiles) {
          const selected = included(id, from);
          relocate.run(to, from, id, from, from + "/");
          // Retain the old parent's choice when the artist has a different default.
          if (selected !== included(id, to))
            this.db
              .prepare(
                "INSERT INTO selection_rule(profile_id,relative_path,state,scope) VALUES(?,?,?,'folder')",
              )
              .run(id, to, selected ? "include" : "exclude");
          if (
            this.db
              .prepare(
                "SELECT 1 FROM managed_entry WHERE profile_id=? AND instr(relative_path,?)=1 LIMIT 1",
              )
              .get(id, from + "/")
          ) {
            this.db
              .prepare("INSERT INTO album_move VALUES (?,?,?,?,?)")
              .run(root, id, from, to, "");
          }
        }
        this.db.prepare("DELETE FROM scan_cache WHERE cache_key='library:primary'").run();
      } else {
        this.db
          .prepare(
            "UPDATE managed_entry SET relative_path=? || substr(relative_path,length(?)+1), device_version=NULL, source_version=NULL WHERE profile_id=? AND instr(relative_path,?)=1",
          )
          .run(to, from, profile, from + "/");
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public appendJournal(entry: JournalEntry): void {
    this.db
      .prepare(`
      INSERT INTO sync_job_operation (job_id, operation_id, relative_path, state, temp_path, backup_path, expected_sha256, expected_bytes, copy_info, message, updated_at_ms)
      VALUES (@jobId, @operationId, @relativePath, @state, @tempPath, @backupPath, @expectedSha256, @expectedBytes, @copyInfo, @message, @updatedAtMs)
    `)
      .run({
        jobId: entry.jobId,
        copyInfo: entry.copy ? JSON.stringify(entry.copy) : null,
        operationId: entry.operationId,
        relativePath: entry.relativePath,
        state: entry.state,
        tempPath: entry.tempPath ?? null,
        backupPath: entry.backupPath ?? null,
        expectedSha256: entry.expectedSha256 ?? null,
        expectedBytes: entry.expectedBytes?.toString() ?? null,
        message: entry.message ?? null,
        updatedAtMs: entry.updatedAtMs,
      });
  }

  public updateJournal(jobId: string, operationId: string, update: Partial<JournalEntry>): void {
    const current = this.db
      .prepare("SELECT * FROM sync_job_operation WHERE job_id = ? AND operation_id = ?")
      .get(jobId, operationId) as
      | {
          relative_path: string;
          state: JournalEntry["state"];
          temp_path?: string;
          backup_path?: string;
          expected_sha256?: string;
          expected_bytes?: string;
          copy_info?: string;
          message?: string;
        }
      | undefined;
    if (!current) throw new Error("Journal entry does not exist.");
    const has = (key: keyof JournalEntry): boolean =>
      Object.prototype.hasOwnProperty.call(update, key);
    this.db
      .prepare(`
      UPDATE sync_job_operation SET state = ?, temp_path = ?, backup_path = ?, expected_sha256 = ?, expected_bytes = ?, copy_info = ?, message = ?, updated_at_ms = ?
      WHERE job_id = ? AND operation_id = ?
    `)
      .run(
        update.state ?? current.state,
        has("tempPath") ? (update.tempPath ?? null) : (current.temp_path ?? null),
        has("backupPath") ? (update.backupPath ?? null) : (current.backup_path ?? null),
        has("expectedSha256") ? (update.expectedSha256 ?? null) : (current.expected_sha256 ?? null),
        has("expectedBytes")
          ? (update.expectedBytes?.toString() ?? null)
          : (current.expected_bytes ?? null),
        update.copy ? JSON.stringify(update.copy) : (current.copy_info ?? null),
        has("message") ? (update.message ?? null) : (current.message ?? null),
        Date.now(),
        jobId,
        operationId,
      );
  }

  public commitOperation(
    jobId: string,
    profileId: string,
    operation: PlanOperation,
    result: PairDetails & { bytes: bigint; sha256?: string },
  ) {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.updateJournal(jobId, operation.id, { state: "committed", tempPath: undefined });
      if (operation.playlist) this.exports.commit(profileId, operation, result.sha256);
      else if (operation.direction === "outbound" || operation.action === "adopt") {
        if (!result.sha256) throw new Error("Missing verified content hash.");
        const root = this.getLibrary()?.rootPath;
        this.upsertManagedEntry({
          profileId,
          relativePath: operation.relativePath,
          bytes: result.bytes,
          sourceSha256: result.sha256,
          deviceSha256: result.sha256,
          sourceVersion: result.sourceVersion,
          deviceVersion: result.deviceVersion,
          sourceModifiedAtMs: result.sourceModifiedAtMs,
          deviceModifiedAtMs: result.deviceModifiedAtMs,
          libraryKey: root && libraryKey(root),
          verifiedAtMs: Date.now(),
        });
        this.forgetUnmanagedEntry(profileId, operation.relativePath);
      } else if (operation.action === "remove") {
        this.deleteManagedEntry(profileId, operation.relativePath);
        this.forgetUnmanagedEntry(profileId, operation.relativePath);
        if (operation.removeAndExclude)
          this.db
            .prepare(`INSERT INTO selection_rule (profile_id, relative_path, state, scope)
            VALUES (?, ?, 'exclude', 'file')
            ON CONFLICT(profile_id, relative_path, scope) DO UPDATE SET state='exclude'`)
            .run(profileId, operation.relativePath);
      } else if (operation.action === "unmanage") {
        this.deleteManagedEntry(profileId, operation.relativePath);
        this.markUnmanagedEntry(profileId, operation.relativePath);
      }
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public listJournal(jobId: string): JournalEntry[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM sync_job_operation WHERE job_id = ? ORDER BY updated_at_ms, operation_id",
      )
      .all(jobId) as Array<{
      job_id: string;
      operation_id: string;
      relative_path: string;
      state: JournalEntry["state"];
      temp_path?: string;
      backup_path?: string;
      expected_sha256?: string;
      expected_bytes?: string;
      copy_info?: string;
      message?: string;
      updated_at_ms: number;
    }>;
    return rows.map((row) => ({
      jobId: row.job_id,
      operationId: row.operation_id,
      relativePath: row.relative_path,
      state: row.state,
      tempPath: row.temp_path ?? undefined,
      backupPath: row.backup_path ?? undefined,
      expectedSha256: row.expected_sha256 ?? undefined,
      copy: row.copy_info ? JSON.parse(row.copy_info) : undefined,
      expectedBytes: row.expected_bytes ? BigInt(row.expected_bytes) : undefined,
      message: row.message ?? undefined,
      updatedAtMs: row.updated_at_ms,
    }));
  }

  /** Use only comparable, completed transfers. Job time includes verification and flushes. */
  public transferHistory(
    profileId: string,
    outbound: TransferMethod = "staged",
    inbound: TransferMethod = "staged",
  ): TransferInfo {
    const jobs = this.db
      .prepare(`
      WITH recent AS (
        SELECT job_id, updated_at_ms - created_at_ms AS elapsed
        FROM sync_job WHERE profile_id = ? AND state IN ('completed','paused')
        ORDER BY created_at_ms DESC LIMIT 8
      ), copies AS (
        SELECT j.job_id, j.elapsed, CAST(o.expected_bytes AS REAL) AS bytes,
          CASE WHEN COALESCE(json_extract(o.copy_info,'$.method'),'staged') <> (CASE WHEN o.operation_id GLOB 'import:*' THEN ? ELSE ? END) THEN 'other'
            WHEN o.state <> 'committed' OR o.expected_bytes IS NULL THEN 'other'
            WHEN o.operation_id GLOB 'add:*' OR o.operation_id GLOB 'restore:*'
              OR o.operation_id GLOB 'update:*' THEN 'outbound'
            WHEN o.operation_id GLOB 'import:*' THEN 'inbound' ELSE 'other' END AS direction
        FROM recent j JOIN sync_job_operation o ON o.job_id = j.job_id
        WHERE o.state <> 'skipped'
      )
      SELECT MIN(direction) AS direction, SUM(bytes) AS bytes, elapsed
      FROM copies GROUP BY job_id, elapsed
      HAVING MIN(direction) = MAX(direction) AND MIN(direction) <> 'other' AND elapsed >= 1000
    `)
      .all(profileId, inbound, outbound) as Array<{
      direction: string;
      bytes: number;
      elapsed: number;
    }>;
    const rate = (direction: string) => {
      const samples = jobs.filter((job) => job.direction === direction && job.bytes > 0);
      const duration = samples.reduce((sum, job) => sum + job.elapsed, 0);
      if (!duration) return undefined;
      const bps = (samples.reduce((sum, job) => sum + job.bytes, 0) * 1000) / duration;
      return Number.isFinite(bps) && bps > 0 ? bps : undefined;
    };
    return { outboundBps: rate("outbound"), inboundBps: rate("inbound") };
  }

  public startSyncJob(plan: SyncPlan): void {
    const now = Date.now();
    this.db
      .prepare(`
      INSERT INTO sync_job (job_id, profile_id, state, created_at_ms, updated_at_ms)
      VALUES (?, ?, 'running', ?, ?)
      ON CONFLICT(job_id) DO UPDATE SET state = 'running', updated_at_ms = excluded.updated_at_ms
    `)
      .run(plan.id, plan.profileId, now, now);
  }

  public finishSyncJob(
    jobId: string,
    state: Exclude<SyncJobState, "running" | "interrupted">,
    preservePause = false,
  ): void {
    this.db.exec("BEGIN");
    try {
      if ((!preservePause && state === "completed") || state === "paused") {
        this.db
          .prepare(`INSERT OR REPLACE INTO app_setting(key,value)
          SELECT 'paused:' || profile_id, ? FROM sync_job WHERE job_id=?`)
          .run(state === "paused" ? "1" : "0", jobId);
      }
      this.db
        .prepare("UPDATE sync_job SET state = ?, updated_at_ms = ? WHERE job_id = ?")
        .run(state, Date.now(), jobId);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public markInterruptedJobs(): void {
    const now = Date.now();
    this.db.exec("BEGIN");
    try {
      const running = this.db
        .prepare("SELECT job_id FROM sync_job WHERE state = 'running'")
        .all() as Array<{ job_id: string }>;
      this.db
        .prepare(
          "UPDATE sync_job SET state = 'interrupted', updated_at_ms = ? WHERE state = 'running'",
        )
        .run(now);
      const mark = this.db.prepare(`
        UPDATE sync_job_operation
        SET state = 'failed', message = 'Application stopped before this operation was resolved.', updated_at_ms = ?
        WHERE job_id = ? AND state IN ('pending', 'copying')
      `);
      for (const job of running) mark.run(now, job.job_id);
      this.db.exec("COMMIT");
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }

  public hasRecoveryJobs(profileId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          "SELECT 1 FROM sync_job WHERE profile_id = ? AND state IN ('interrupted','failed','cancelled') LIMIT 1",
        )
        .get(profileId),
    );
  }

  public getRecoveryJobs(): Array<{
    jobId: string;
    profileId: string;
    state: SyncJobState;
    createdAtMs: number;
    operations: JournalEntry[];
  }> {
    const jobs = this.db
      .prepare(
        "SELECT * FROM sync_job WHERE state IN ('interrupted', 'failed', 'cancelled') ORDER BY created_at_ms DESC",
      )
      .all() as Array<{
      job_id: string;
      profile_id: string;
      state: SyncJobState;
      created_at_ms: number;
    }>;
    return jobs.map((job) => ({
      jobId: job.job_id,
      profileId: job.profile_id,
      state: job.state,
      createdAtMs: job.created_at_ms,
      operations: this.listJournal(job.job_id),
    }));
  }

  public getRecoveryJob(jobId: string):
    | {
        jobId: string;
        profileId: string;
        state: SyncJobState;
        createdAtMs: number;
        operations: JournalEntry[];
      }
    | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM sync_job WHERE job_id = ? AND state IN ('interrupted','failed','cancelled')",
      )
      .get(jobId) as
      | { job_id: string; profile_id: string; state: SyncJobState; created_at_ms: number }
      | undefined;
    if (!row) return undefined;
    return {
      jobId: row.job_id,
      profileId: row.profile_id,
      state: row.state,
      createdAtMs: row.created_at_ms,
      operations: this.listJournal(row.job_id),
    };
  }

  public setRecoveryJobState(jobId: string, state: SyncJobState): void {
    this.db
      .prepare("UPDATE sync_job SET state = ?, updated_at_ms = ? WHERE job_id = ?")
      .run(state, Date.now(), jobId);
  }

  public close(): void {
    this.db.close();
  }
}
