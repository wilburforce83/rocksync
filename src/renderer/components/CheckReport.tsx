import type { CheckStats, HashStats } from "../../shared/types";
import { formatTransferSize } from "./TransferProgress";

function elapsed(ms: number) {
  if (ms < 1000) return Math.round(ms) + " ms";
  const seconds = Math.round(ms / 100) / 10;
  return seconds < 60
    ? seconds + " s"
    : Math.floor(seconds / 60) + " min " + Math.floor(seconds % 60) + " s";
}

export function checkSummary(stats: CheckStats) {
  const label = {
    full: "Full verification",
    review: "Quick check",
    "add-only": "Inventory",
    playlist: "Playlist check",
    removal: "Removal check",
  }[stats.mode];
  return (
    label +
    " in " +
    elapsed(stats.elapsedMs) +
    " · " +
    stats.device.hashed.toLocaleString() +
    " of " +
    stats.device.files.toLocaleString() +
    " device files hashed"
  );
}

export function hashDetails(root: HashStats) {
  if (!root.hashed) return "0 files hashed";
  const rate = Number(root.bytes) / 1048576 / (root.elapsedMs / 1000);
  return (
    root.hashed.toLocaleString() +
    " hashed · " +
    formatTransferSize(root.bytes) +
    " in " +
    elapsed(root.elapsedMs) +
    (Number.isFinite(rate) && rate > 0 ? " · " + rate.toFixed(2) + " MiB/s" : "")
  );
}

export default function CheckReport({ stats }: { stats: CheckStats }) {
  return (
    <section className="checkReport" aria-label="File check results">
      <strong>{checkSummary(stats)}</strong>
      <span>
        Inventory in {elapsed(stats.inventoryMs)} · {stats.library.files.toLocaleString()} library
        files · {stats.device.files.toLocaleString()} device files
      </span>
      <span>Device · {hashDetails(stats.device)}</span>
      <span>Library · {hashDetails(stats.library)}</span>
      {stats.skippedPairs > 0 && (
        <span>
          {stats.skippedPairs.toLocaleString()} managed pairs checked by path and size only. Choose
          Verify all files to check every byte.
        </span>
      )}
      {!!stats.tagMatches?.length && (
        <details>
          <summary>Possible tag matches ({stats.tagMatches.length})</summary>
          <p>
            These files share tags and size. They may have different audio. Check both paths before
            choosing a transfer.
          </p>
          {stats.tagMatches.map((pair) => (
            <div key={pair.device}>
              Device · {pair.device}
              <br />
              Library · {pair.library}
            </div>
          ))}
        </details>
      )}
    </section>
  );
}
