import type { MountedVolume } from "../../shared/types";
import { formatBytes } from "../../domain/capacity";

interface DevicePaneProps {
  volumes: MountedVolume[];
  selectedId?: string;
  onSelect: (volume: MountedVolume) => void;
}

export default function DevicePane({ volumes, selectedId, onSelect }: DevicePaneProps) {
  return (
    <div className="devicePane">
      <div className="deviceNotice">
        <span className="noticeMark" aria-hidden="true">
          i
        </span>
        <p>
          Mounted volumes are shown read-only during development. Register a specific music
          directory before any future sync write.
        </p>
      </div>
      {volumes.length === 0 ? (
        <div className="emptyState compact">
          <strong>No eligible mounted volumes</strong>
          <span>Connect writable storage and refresh the volume list.</span>
        </div>
      ) : (
        <div className="volumeList" role="list" aria-label="Mounted volumes">
          {volumes.map((volume) => (
            <button
              key={volume.id}
              type="button"
              className={`volumeRow ${volume.id === selectedId ? "volumeRow--selected" : ""}`}
              onClick={() => onSelect(volume)}
            >
              <span className="volumeIcon" aria-hidden="true">
                ▣
              </span>
              <span className="volumeMain">
                <strong>{volume.label}</strong>
                <small>{volume.mountPath}</small>
              </span>
              <span className="volumeMeta">
                <b>{volume.rockboxIndicator === "possible" ? "Possible Rockbox" : "Mounted"}</b>
                <small>
                  {volume.freeBytes !== undefined && volume.totalBytes !== undefined
                    ? `${formatBytes(volume.freeBytes)} free of ${formatBytes(volume.totalBytes)}`
                    : "Capacity unavailable"}
                </small>
              </span>
            </button>
          ))}
        </div>
      )}
      <div className="deviceEmptyDetail">
        <span className="deviceTreeMark" aria-hidden="true">
          ▸
        </span>
        <span>Select a volume to inspect its read-only summary.</span>
      </div>
    </div>
  );
}
