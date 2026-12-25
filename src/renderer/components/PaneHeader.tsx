import type { ScanResult } from "../../shared/types";
import type { CollectionStats } from "../../domain/library-stats";
import { formatTransferSize } from "./TransferProgress";

export default function PaneHeader({
  id,
  title,
  path,
  scan,
  stats,
  action,
}: {
  id: string;
  title: string;
  path?: string;
  scan?: ScanResult;
  stats: CollectionStats;
  action?: React.ReactNode;
}) {
  return (
    <header className="paneHeader">
      <h1 id={id} title={title}>
        {title}
      </h1>
      {scan && (
        <span
          className="paneStats"
          title={"Last scan " + new Date(scan.scannedAtMs).toLocaleString()}
        >
          {!scan.complete && <span className="blocked">Incomplete · </span>}
          {stats.songs.toLocaleString()} {stats.songs === 1 ? "song" : "songs"} ·{" "}
          {stats.albums.toLocaleString()} {stats.albums === 1 ? "album" : "albums"} ·{" "}
          {formatTransferSize(scan.totalBytes)}
        </span>
      )}
      <div className="paneLocation">
        <span className="panePath" title={path}>
          {path}
        </span>
        {action}
      </div>
    </header>
  );
}
