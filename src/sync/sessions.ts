// A graceful stop never aborts the stream of a file that has already started.
// Before the first write there is no stream to drain.
export class SyncSessions {
  private readonly active = new Map<
    string,
    {
      controller: AbortController;
      profileId: string;
      volumeId: string;
      stopping: boolean;
      copying: boolean;
    }
  >();

  get busy() {
    return this.active.size > 0;
  }

  has(planId: string) {
    return this.active.has(planId);
  }

  begin(planId: string, profileId: string, volumeId: string) {
    if (
      this.has(planId) ||
      [...this.active.values()].some(
        (job) => job.profileId === profileId || job.volumeId === volumeId,
      )
    )
      throw new Error("This device is already synchronising.");
    const job = {
      controller: new AbortController(),
      profileId,
      volumeId,
      stopping: false,
      copying: false,
    };
    this.active.set(planId, job);
    return {
      signal: job.controller.signal,
      stopRequested: () => job.stopping,
      startCopy: () => {
        job.copying = true;
      },
      finish: () => this.active.delete(planId),
    };
  }

  stop(planId: string) {
    const job = this.active.get(planId);
    if (!job || job.controller.signal.aborted) return;
    job.stopping = true;
    if (!job.copying) job.controller.abort();
  }

  cancel(planId: string) {
    this.active.get(planId)?.controller.abort();
  }
  cancelAll() {
    for (const job of this.active.values()) job.controller.abort();
  }
}
