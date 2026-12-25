import { useState, useSyncExternalStore } from "react";
import { createProgressStore } from "./TransferProgress";
import Modal from "./Modal";
import type {
  DeviceProfile,
  RecoveryDetail,
  RecoveryProgress,
  RecoveryRestoreSummary,
} from "../../shared/types";

interface RecoveryCenterProps {
  details: RecoveryDetail[];
  profiles: DeviceProfile[];
  onRestoreAll: (
    jobId: string,
    operationIds: string[],
  ) => Promise<RecoveryRestoreSummary | undefined>;
  busy: boolean;
  loading: boolean;
  refreshing?: boolean;
  statusMessage?: string;
  loadError?: string;
  onRetry: () => void;
  onClose: () => void;
  onRestore: (jobId: string, operationId: string) => void;
  onCleanup: (jobId: string, operationId: string) => void;
  onCleanupAll: () => void;
  onExport: (jobId: string) => void;
}

export default function RecoveryCenter({
  details,
  profiles,
  onRestoreAll,
  busy,
  loading,
  refreshing,
  statusMessage,
  loadError,
  onRetry,
  onClose,
  onRestore,
  onCleanup,
  onCleanupAll,
  onExport,
}: RecoveryCenterProps) {
  const [showTechnical, setShowTechnical] = useState(false);
  const [restoring, setRestoring] = useState<{
    jobId: string;
    store: ReturnType<typeof createProgressStore<RecoveryProgress>>;
  }>();
  const [skipped, setSkipped] = useState(new Map<string, Map<string, string>>());
  async function restoreJob(jobId: string, device: string, operationIds: string[]) {
    if (
      !window.confirm(
        `Verify and restore ${operationIds.length.toLocaleString()} backups on “${device}”? This can bring back removed files. Existing files and backups stay in place.`,
      )
    )
      return;
    const store = createProgressStore<RecoveryProgress>();
    const unsubscribe = window.rocksync.onRecoveryProgress((next) => {
      if (next.jobId === jobId) store.update(next);
    });
    setRestoring({ jobId, store });
    try {
      const result = await onRestoreAll(jobId, operationIds);
      if (result)
        setSkipped((previous) =>
          new Map(previous).set(
            jobId,
            new Map(result.skipped.map((error) => [error.operationId, error.message])),
          ),
        );
    } finally {
      unsubscribe();
      setRestoring(undefined);
    }
  }
  const ready = !loading && !loadError && details.length > 0;
  return (
    <Modal titleId="recovery-title" onDismiss={busy ? undefined : onClose}>
      <section className="recoveryPanel">
        <header className="reviewHeader">
          <div>
            <h2 id="recovery-title">Interrupted sync</h2>
            <span>Check the interrupted sync before starting another transfer.</span>
          </div>
          <button type="button" onClick={onClose} disabled={busy}>
            Close
          </button>
        </header>
        <div className="recoveryList" aria-busy={loading || busy}>
          {loading ? (
            <div className="emptyState compact" role="status">
              Reading the local sync journal…
            </div>
          ) : loadError ? (
            <div className="emptyState compact" role="alert">
              <strong>Couldn’t load the interrupted sync</strong>
              <span>{loadError}</span>
              <button type="button" onClick={onRetry}>
                Try again
              </button>
            </div>
          ) : !ready ? (
            <div className="emptyState compact">
              <strong>No interrupted syncs</strong>
              <span>Close this window to continue.</span>
            </div>
          ) : (
            details.map(({ job, files }) => {
              const pending = files.filter((file) => file.state !== "cleaned");
              const device =
                profiles.find((profile) => profile.id === job.profileId)?.label ??
                "Registered device";
              const backups = pending.filter(
                (file) => file.backupPath && file.state !== "restored",
              );
              const completed = pending.filter((file) => file.state === "committed").length;
              const visible = showTechnical
                ? pending
                : pending.filter(
                    (file) =>
                      file.backupPath || (file.state !== "committed" && file.state !== "skipped"),
                  );
              return (
                <section className="recoveryJob" key={job.jobId}>
                  <div className="recoveryJobHeader">
                    <div>
                      <strong>
                        {device} · {new Date(job.createdAtMs).toLocaleString()}
                      </strong>
                      <span>
                        {completed} completed · {pending.length} records left to clear
                      </span>
                      {!refreshing && job.deviceAvailable === false && pending.length > 0 && (
                        <span>
                          Reconnect the device and reopen this window to restore or clean up.
                        </span>
                      )}
                    </div>
                    <div className="recoveryActions">
                      {backups.length > 1 && (
                        <button
                          type="button"
                          disabled={busy || refreshing || job.deviceAvailable === false}
                          onClick={() =>
                            void restoreJob(
                              job.jobId,
                              device,
                              backups.map((file) => file.operationId),
                            )
                          }
                        >
                          Restore all backups ({backups.length.toLocaleString()})…
                        </button>
                      )}
                      <button type="button" onClick={() => onExport(job.jobId)} disabled={busy}>
                        Export technical log
                      </button>
                    </div>
                  </div>
                  {visible.length === 0 && (
                    <p className="recoverySummary">
                      Use Clean up all to clear the remaining sync record.
                    </p>
                  )}
                  {visible.map((file) => (
                    <div className="recoveryOperation" key={file.operationId}>
                      <div className="recoveryOperationMain">
                        <strong title={file.relativePath}>{file.relativePath}</strong>
                        <span>
                          {file.state === "committed"
                            ? "Completed in the previous sync"
                            : file.state === "restored"
                              ? "Restored"
                              : file.state === "skipped"
                                ? "Skipped"
                                : file.message || "Transfer interrupted"}
                        </span>
                        {file.state !== "restored" &&
                          skipped.get(job.jobId)?.has(file.operationId) && (
                            <small className="blocked">
                              {skipped.get(job.jobId)?.get(file.operationId)}
                            </small>
                          )}
                        {showTechnical && (
                          <small>
                            Journal state {file.state} ·{" "}
                            {file.backupPath ? "Backup recorded" : "No backup recorded"}
                          </small>
                        )}
                      </div>
                      <div className="recoveryActions">
                        {file.backupPath && file.state !== "restored" && (
                          <button
                            type="button"
                            onClick={() => onRestore(job.jobId, file.operationId)}
                            disabled={busy || refreshing || job.deviceAvailable === false}
                          >
                            Verify and restore
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onCleanup(job.jobId, file.operationId)}
                          disabled={busy || refreshing || job.deviceAvailable === false}
                        >
                          {file.needsReview ? "Keep file and clear" : "Clean up"}
                        </button>
                      </div>
                    </div>
                  ))}
                </section>
              );
            })
          )}
        </div>
        {ready && restoring ? (
          <RestoreProgress {...restoring} status={statusMessage} />
        ) : (
          ready && (
            <footer className="recoveryHint">
              <span className="recoveryStatus" role="status">
                {refreshing
                  ? "Checking connected devices before restore or cleanup…"
                  : statusMessage ||
                    "Clean up clears sync records and temporary files. Music stays in place. Restore any backups you need first."}
              </span>
              <button type="button" onClick={() => setShowTechnical((current) => !current)}>
                {showTechnical ? "Hide technical details" : "Show technical details"}
              </button>
              <button
                type="button"
                className="recoveryCleanupAll"
                onClick={onCleanupAll}
                disabled={busy || refreshing}
              >
                {busy ? "Working…" : "Clean up all"}
              </button>
            </footer>
          )
        )}
      </section>
    </Modal>
  );
}

// Progress should not rerender the entire journal on every file.
function RestoreProgress({
  jobId,
  store,
  status,
}: {
  jobId: string;
  store: ReturnType<typeof createProgressStore<RecoveryProgress>>;
  status?: string;
}) {
  const progress = useSyncExternalStore(store.subscribe, store.read);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  async function stop() {
    setStopping(true);
    setError("");
    try {
      await window.rocksync.stopRestoring(jobId);
    } catch {
      setError("Could not stop the restore. Try again.");
      setStopping(false);
    }
  }

  if (status)
    return (
      <footer className="recoveryHint" role="status">
        {status}
      </footer>
    );
  return (
    <footer className="recoveryHint">
      <span className="recoveryStatus" role="status">
        {error ||
          (stopping
            ? "Finishing the current file…"
            : progress
              ? `Checking backup ${progress.current} of ${progress.total} · ${progress.relativePath}`
              : "Checking the device and recovery backups…")}
      </span>
      <button type="button" disabled={stopping} onClick={() => void stop()}>
        Stop after this file
      </button>
    </footer>
  );
}
