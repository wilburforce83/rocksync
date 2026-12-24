import { useState } from "react";
import { formatBytes } from "../../domain/capacity";
import type { RecoveryDetail } from "../../shared/types";

interface RecoveryCenterProps {
  details: RecoveryDetail[];
  busy: boolean;
  loading: boolean;
  statusMessage?: string;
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
  onClose,
  onRestore,
  onCleanup,
  onCleanupAll,
  onExport,
}: RecoveryCenterProps) {
  const [showTechnical, setShowTechnical] = useState(false);
  return (
    <div className="reviewOverlay" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
      <section className="recoveryPanel">
        <header className="reviewHeader">
          <div>
            <h2 id="recovery-title">Sync paused</h2>
            <span>RockSync paused a previous sync. Your library was not changed.</span>
          </div>
          <button type="button" onClick={onClose} disabled={busy}>
            Close
          </button>
        </header>
        <div className="recoveryList">
          {loading ? (
            <div className="emptyState compact">
              <strong>Loading recovery details…</strong>
              <span>RockSync is checking the interrupted journal and device state.</span>
            </div>
          ) : details.length === 0 ? (
            <div className="emptyState compact">
              <strong>No recovery jobs</strong>
              <span>
                Interrupted and failed jobs will appear here without being resumed automatically.
              </span>
            </div>
          ) : (
            details.map((detail) => (
              <section className="recoveryJob" key={detail.job.jobId}>
                <div className="recoveryJobHeader">
                  <div>
                    <strong>Finish the interrupted sync</strong>
                    <span>
                      {detail.files.length} file{detail.files.length === 1 ? "" : "s"} checked ·
                      recovery data {formatBytes(detail.job.storageBytes ?? 0n)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => onExport(detail.job.jobId)}
                    disabled={busy}
                    title="Export technical information for troubleshooting"
                  >
                    Export technical log
                  </button>
                </div>
                {detail.files.map((file) => (
                  <div className="recoveryOperation" key={file.operationId}>
                    <div className="recoveryOperationMain">
                      <strong title={file.relativePath}>{file.relativePath}</strong>
                      <span>
                        {file.destinationState === "missing"
                          ? "Not copied"
                          : file.destinationState === "matches-backup" || file.state === "committed"
                            ? "Copied safely"
                            : "Needs checking"}
                      </span>
                      {showTechnical && (
                        <small>
                          State: {file.state} · destination: {file.destinationState} · backup:{" "}
                          {file.backupVerified ? "verified" : "not verified"}
                          {file.message ? ` · ${file.message}` : ""}
                        </small>
                      )}
                    </div>
                    <span className="operationBytes">{formatBytes(file.backupBytes)}</span>
                    <div className="recoveryActions">
                      <button
                        type="button"
                        onClick={() => onRestore(detail.job.jobId, file.operationId)}
                        disabled={
                          busy || !file.backupVerified || file.destinationState === "different"
                        }
                        title={
                          file.destinationState === "different"
                            ? "The destination differs; it will not be overwritten."
                            : undefined
                        }
                      >
                        {busy ? "Working…" : "Restore file"}
                      </button>
                      <button
                        type="button"
                        onClick={() => onCleanup(detail.job.jobId, file.operationId)}
                        disabled={busy || Boolean(file.backupPath && !file.backupVerified)}
                      >
                        {busy ? "Working…" : "Clean up"}
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            ))
          )}
        </div>
        {details.length > 0 && (
          <footer className="recoveryHint">
            {statusMessage && (
              <span className="recoveryStatus" role="status">
                {statusMessage}
              </span>
            )}
            <span>
              Clean up removes only RockSync recovery data. Restore is available only when a
              verified backup exists.
            </span>
            <button
              type="button"
              className="recoveryCleanupAll"
              onClick={onCleanupAll}
              disabled={busy}
              title="Remove all verified RockSync temporary and recovery files"
            >
              Clean up all
            </button>
            <button type="button" onClick={() => setShowTechnical((current) => !current)}>
              {showTechnical ? "Hide technical details" : "Show technical details"}
            </button>
          </footer>
        )}
      </section>
    </div>
  );
}
