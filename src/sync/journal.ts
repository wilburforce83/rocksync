import type { CopyCheckpoint, PlanOperation } from "../shared/types";
import type { AppDatabase } from "../db/database";

export type JournalState =
  | "pending"
  | "copying"
  | "verified"
  | "committed"
  | "skipped"
  | "failed"
  | "cancelled"
  | "restored"
  | "cleaned";

export interface JournalEntry {
  copy?: CopyCheckpoint;
  jobId: string;
  operationId: string;
  relativePath: string;
  state: JournalState;
  tempPath?: string;
  backupPath?: string;
  expectedSha256?: string;
  expectedBytes?: bigint;
  message?: string;
  updatedAtMs: number;
}

export interface JournalStore {
  commit?(
    jobId: string,
    profileId: string,
    operation: PlanOperation,
    result: { bytes: bigint; sha256?: string; sourceVersion?: string; deviceVersion?: string },
  ): Promise<void>;
  append(entry: JournalEntry): Promise<void>;
  update(jobId: string, operationId: string, update: Partial<JournalEntry>): Promise<void>;
  list(jobId: string): Promise<JournalEntry[]>;
}

export class MemoryJournal implements JournalStore {
  private readonly entries: JournalEntry[] = [];

  public async append(entry: JournalEntry): Promise<void> {
    this.entries.push({ ...entry });
  }

  public async update(
    jobId: string,
    operationId: string,
    update: Partial<JournalEntry>,
  ): Promise<void> {
    const entry = this.entries.find(
      (item) => item.jobId === jobId && item.operationId === operationId,
    );
    if (!entry) throw new Error("Journal entry does not exist.");
    Object.assign(entry, update, { updatedAtMs: Date.now() });
  }

  public async list(jobId: string): Promise<JournalEntry[]> {
    return this.entries.filter((entry) => entry.jobId === jobId).map((entry) => ({ ...entry }));
  }
}

export class SqliteJournal implements JournalStore {
  public constructor(private readonly database: AppDatabase) {}

  public async commit(
    jobId: string,
    profileId: string,
    operation: PlanOperation,
    result: { bytes: bigint; sha256?: string; sourceVersion?: string; deviceVersion?: string },
  ) {
    this.database.commitOperation(jobId, profileId, operation, result);
  }

  public async append(entry: JournalEntry): Promise<void> {
    this.database.appendJournal(entry);
  }

  public async update(
    jobId: string,
    operationId: string,
    update: Partial<JournalEntry>,
  ): Promise<void> {
    this.database.updateJournal(jobId, operationId, update);
  }

  public async list(jobId: string): Promise<JournalEntry[]> {
    return this.database.listJournal(jobId);
  }
}

export function isRecoverableJournalState(state: JournalState): boolean {
  return state === "pending" || state === "copying" || state === "failed" || state === "cancelled";
}

export function pendingJournalEntry(jobId: string, operation: PlanOperation): JournalEntry {
  return {
    jobId,
    operationId: operation.id,
    relativePath: operation.relativePath,
    state: "pending",
    copy: operation.method ? { method: operation.method, step: "intent" } : undefined,
    expectedSha256: operation.expectedDestinationSha256 ?? operation.sourceSha256,
    expectedBytes: operation.bytes,
    updatedAtMs: Date.now(),
  };
}
