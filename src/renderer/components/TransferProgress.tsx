import { useEffect, useState, useSyncExternalStore } from "react";
import { previewSeconds, remainingSeconds, selectedTransfers } from "../../domain/transfer";
import type { PlanPreview, SyncProgress } from "../../shared/types";

// Subscribe only this strip to frequent updates. The library and device trees
// only need to know when a transfer starts or stops.
export function createProgressStore<T = SyncProgress>() {
  let latest: T | undefined;
  const listeners = new Set<() => void>();
  return {
    read: () => latest,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    update: (next?: T) => {
      latest = next;
      for (const listener of listeners) listener();
    },
  };
}

export function formatTransferSize(bytes: bigint) {
  if (bytes < 1024n) return bytes + " B";
  if (bytes < 1048576n) return (Number(bytes) / 1024).toFixed(1) + " KiB";
  if (bytes < 1073741824n) return (Number(bytes) / 1048576).toFixed(1) + " MiB";
  return (Number(bytes) / 1073741824).toFixed(2) + " GiB";
}

function speed(bps?: number) {
  if (!bps) return "Measuring…";
  return bps >= 100000
    ? (bps / 1e6).toFixed(2) + " MB/s"
    : Math.max(1, Math.round(bps / 1000)) + " kB/s";
}

function duration(seconds: number) {
  if (seconds < 60) return "under 1 min";
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60
    ? minutes + " min"
    : Math.floor(minutes / 60) + " h " + (minutes % 60) + " min";
}

export function TransferEstimate({
  plan,
  selected,
}: {
  plan: PlanPreview;
  selected: ReadonlySet<string>;
}) {
  const totals = selectedTransfers(plan.operations, selected);
  if (!totals.bytes) return <span>{totals.count} selected · No files to transfer</span>;
  const info = plan.transferInfo;
  const estimate = previewSeconds(totals, info);
  return (
    <span className="transferEstimate">
      <span>{info?.usbMbps ? "USB link " + info.usbMbps + " Mb/s" : "Link speed unavailable"}</span>
      {totals.outbound > 0n && info?.outboundBps && (
        <span>Previous sync {speed(info.outboundBps)}</span>
      )}
      {totals.inbound > 0n && info?.inboundBps && (
        <span>Previous import {speed(info.inboundBps)}</span>
      )}
      <strong>
        {estimate
          ? "Estimated transfer · " + duration(estimate)
          : "Estimate available during transfer"}
      </strong>
    </span>
  );
}

const phases: Record<SyncProgress["phase"], string> = {
  preparing: "Preparing",
  staging: "Copying",
  "checking-stage": "Verifying copy",
  writing: "Writing final file",
  "checking-file": "Verifying final file",
  backup: "Saving backup",
  committed: "Saved",
};

export default function TransferProgress({
  store,
}: {
  store: ReturnType<typeof createProgressStore<SyncProgress>>;
}) {
  const progress = useSyncExternalStore(store.subscribe, store.read);
  const [waiting, setWaiting] = useState(false);
  useEffect(() => {
    setWaiting(false);
    const timer = window.setTimeout(() => setWaiting(true), 30000);
    return () => window.clearTimeout(timer);
  }, [progress]);
  if (!progress) return null;
  const {
    verifiedBytes,
    totalBytes,
    completed,
    total,
    phase,
    relativePath,
    phaseBytes,
    fileBytes,
  } = progress;
  const fraction = totalBytes ? Number(verifiedBytes) / Number(totalBytes) : completed / total;
  const seconds = remainingSeconds(progress);
  const finish = seconds ? new Date(Date.now() + seconds * 1000) : undefined;
  const finished = completed === total;
  return (
    <section className="transferStrip" aria-label="Sync progress">
      <div className="transferLine">
        <strong>
          {progress.removing
            ? phase === "committed"
              ? "Removed"
              : "Verifying before removal"
            : finished
              ? "Finishing sync"
              : phases[phase]}
        </strong>
        <span className="transferPath" title={relativePath}>
          {relativePath}
        </span>
        {phaseBytes > 0n && phase !== "committed" && (
          <span>
            {formatTransferSize(phaseBytes)} / {formatTransferSize(fileBytes)}
          </span>
        )}
        <strong>
          {completed} / {total} {total === 1 ? "item" : "items"}
        </strong>
      </div>
      <progress aria-label="Verified progress" max={1} value={Math.min(1, fraction)} />
      <div className="transferLine transferRates">
        {totalBytes > 0n && (
          <>
            <strong>
              {formatTransferSize(verifiedBytes)} of {formatTransferSize(totalBytes)} verified
            </strong>
            <span title="Verified files over roughly the last two minutes">
              Recent {waiting ? "—" : speed(progress.recentBps)}
            </span>
            <span title="Verified files since copying began, including time spent checking them">
              Average {speed(progress.averageBps)}
            </span>
          </>
        )}
        <strong className="transferEta">
          {waiting
            ? "Waiting for an update · no progress for 30 s"
            : finished
              ? "Finishing checks…"
              : seconds && finish
                ? duration(seconds) +
                  " left · ETA " +
                  finish.toLocaleString(undefined, {
                    weekday: "short",
                    hour: "2-digit",
                    minute: "2-digit",
                  })
                : verifiedBytes < totalBytes
                  ? "Estimating time left…"
                  : "Finishing remaining items…"}
        </strong>
      </div>
    </section>
  );
}
