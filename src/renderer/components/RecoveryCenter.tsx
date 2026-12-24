import { useState } from "react";
import Modal from "./Modal";
import type { RecoveryDetail } from "../../shared/types";

interface RecoveryCenterProps {
  details: RecoveryDetail[];
  busy: boolean;
  loading: boolean;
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
  busy,
  loading,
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
                      <strong>{new Date(job.createdAtMs).toLocaleString()}</strong>
                      <span>
                        {completed} completed · {pending.length} records left to clear
                      </span>
                      {job.deviceAvailable === false && pending.length > 0 && (
                        <span>Reconnect the registered device to clean up these files.</span>
                      )}
                    </div>
                    <button type="button" onClick={() => onExport(job.jobId)} disabled={busy}>
                      Export technical log
                    </button>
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
                            disabled={busy || job.deviceAvailable === false}
                          >
                            Verify and restore
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => onCleanup(job.jobId, file.operationId)}
                          disabled={busy || job.deviceAvailable === false}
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
        {ready && (
          <footer className="recoveryHint">
            <span className="recoveryStatus" role="status">
              {statusMessage ||
                "Clean up clears sync records and temporary files. Music stays in place. Restore any backups you need first."}
            </span>
            <button type="button" onClick={() => setShowTechnical((current) => !current)}>
              {showTechnical ? "Hide technical details" : "Show technical details"}
            </button>
            <button
              type="button"
              className="recoveryCleanupAll syncButton"
              onClick={onCleanupAll}
              disabled={busy}
            >
              {busy ? "Working…" : "Clean up all"}
            </button>
          </footer>
        )}
      </section>
    </Modal>
  );
}
