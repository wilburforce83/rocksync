import { formatBytes } from "../../domain/capacity";
import type { RecoveryDetail } from "../../shared/types";

interface RecoveryCenterProps {
  details: RecoveryDetail[];
  busy: boolean;
  onClose: () => void;
  onRestore: (jobId: string, operationId: string) => void;
  onCleanup: (jobId: string, operationId: string) => void;
  onExport: (jobId: string) => void;
}

export default function RecoveryCenter({
  details,
  busy,
  onClose,
  onRestore,
  onCleanup,
  onExport,
}: RecoveryCenterProps) {
  const storage = details.reduce((total, detail) => total + (detail.job.storageBytes ?? 0n), 0n);
  return (
    <div className="reviewOverlay" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
      <section className="recoveryPanel">
        <header className="reviewHeader">
          <div>
            <h2 id="recovery-title">Recovery centre</h2>
            <span>
              {details.length} unresolved job{details.length === 1 ? "" : "s"} · retained backups{" "}
              {formatBytes(storage)}
            </span>
          </div>
          <button type="button" onClick={onClose}>
            Close
          </button>
        </header>
        <div className="recoveryList">
          {details.length === 0 ? (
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
                    <strong>
                      {detail.job.state} job {detail.job.jobId.slice(0, 8)}
                    </strong>
                    <span>
                      {detail.files.length} journaled operation
                      {detail.files.length === 1 ? "" : "s"}
                    </span>
                  </div>
                  <button type="button" onClick={() => onExport(detail.job.jobId)} disabled={busy}>
                    Export redacted log
                  </button>
                </div>
                {detail.files.map((file) => (
                  <div className="recoveryOperation" key={file.operationId}>
                    <div className="recoveryOperationMain">
                      <strong title={file.relativePath}>{file.relativePath}</strong>
                      <span>
                        Journal: {file.state} · destination: {file.destinationState} · backup:{" "}
                        {file.backupVerified ? "verified" : "not verified"}
                      </span>
                      {file.message && <small>{file.message}</small>}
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
                        Restore
                      </button>
                      <button
                        type="button"
                        onClick={() => onCleanup(detail.job.jobId, file.operationId)}
                        disabled={busy || Boolean(file.backupPath && !file.backupVerified)}
                      >
                        Clean up
                      </button>
                    </div>
                  </div>
                ))}
              </section>
            ))
          )}
        </div>
      </section>
    </div>
  );
}
