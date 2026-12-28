import { selectedTransfers } from "../domain/transfer";
import type { PlanOperation, SyncPlan, SyncProgress } from "../shared/types";

// A byte contributes to throughput once, after file verification and the journal
// and ownership commits. Chunk events describe activity only.
export class TransferMeter {
  private readonly start: number;
  private readonly totals;
  private verified = 0n;
  private completed = 0;
  private lastSent = -Infinity;
  private recentBps?: number;
  private averageBps?: number;
  private readonly samples = [{ time: 0, bytes: 0n }];

  constructor(
    private readonly plan: SyncPlan,
    private readonly send: (progress: SyncProgress) => void,
    private readonly now = () => performance.now(),
  ) {
    this.start = now();
    this.totals = selectedTransfers(plan.operations);
  }

  private sample(time: number) {
    // Keep a bounded window with at most one checkpoint per second.
    while (this.samples.length > 1 && this.samples[1].time <= time - 120_000) this.samples.shift();
    const first = this.samples[0];
    if (time >= 1000 && this.verified > 0n) {
      this.averageBps = (Number(this.verified) * 1000) / time;
      this.recentBps = (Number(this.verified - first.bytes) * 1000) / (time - first.time);
    }
    if (time - this.samples.at(-1)!.time >= 1000) this.samples.push({ time, bytes: this.verified });
  }

  private pending: NonNullable<SyncProgress["changes"]> = [];
  private lastCommit?: SyncProgress;

  flush() {
    if (this.lastCommit && this.pending.length) this.publish(this.lastCommit);
  }

  report(operation: PlanOperation, phase: SyncProgress["phase"], bytes = 0n, sha256?: string) {
    const elapsedMs = this.now() - this.start;
    if (phase === "committed") {
      this.completed++;
      if (
        !operation.playlist &&
        (operation.direction === "outbound" || operation.action === "remove")
      )
        this.pending.push({
          relativePath: operation.relativePath,
          bytes,
          sha256,
          removed: operation.action === "remove",
        });
      if (operation.direction !== "device") {
        this.verified += bytes;
        this.sample(elapsedMs);
      }
    }
    const throttled = elapsedMs - this.lastSent < 500 && this.completed !== this.totals.count;
    if (throttled && phase !== "committed") return;
    const progress: SyncProgress = {
      ...(operation.removeAndExclude ? { removing: true } : {}),
      planId: this.plan.id,
      profileId: this.plan.profileId,
      completed: this.completed,
      total: this.totals.count,
      relativePath: operation.relativePath,
      phase,
      phaseBytes: bytes,
      fileBytes: operation.bytes,
      verifiedBytes: this.verified,
      totalBytes: this.totals.bytes,
      elapsedMs,
      averageBps: this.averageBps,
      recentBps: this.recentBps,
    };
    if (phase === "committed") this.lastCommit = progress;
    if (!throttled) this.publish(progress);
  }

  private publish(progress: SyncProgress) {
    this.lastSent = progress.elapsedMs;
    if (this.pending.length) {
      progress.changes = this.pending;
      this.pending = [];
    }
    try {
      this.send(progress);
    } catch {
      // A closed renderer cannot turn a verified write into a failed operation.
    }
  }
}
