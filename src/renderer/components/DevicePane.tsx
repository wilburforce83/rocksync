import type {
  DeviceProfile,
  MountedVolume,
  ScanEntry,
  ScanResult,
  SelectionRule,
} from "../../shared/types";
import { formatBytes } from "../../domain/capacity";
import DeviceTree from "./DeviceTree";

interface DevicePaneProps {
  volumes: MountedVolume[];
  selectedId?: string;
  profiles: DeviceProfile[];
  selectedProfile?: DeviceProfile;
  scan?: ScanResult;
  libraryEntries?: ScanEntry[];
  rules: SelectionRule[];
  search: string;
  sort: "name" | "size";
  showReadOnly: boolean;
  onShowReadOnlyChange: (show: boolean) => void;
  onSelect: (volume: MountedVolume) => void;
  onRegister: () => void;
  onSetAutoSync: (enabled: boolean) => void;
  onRenameProfile: () => void;
}

export default function DevicePane({
  volumes,
  selectedId,
  profiles,
  selectedProfile,
  scan,
  libraryEntries,
  rules,
  search,
  sort,
  showReadOnly,
  onShowReadOnlyChange,
  onSelect,
  onRegister,
  onSetAutoSync,
  onRenameProfile,
}: DevicePaneProps) {
  const selectedVolume = volumes.find((volume) => volume.id === selectedId);
  return (
    <div className="devicePane">
      <div className="deviceNotice">
        <span className="noticeMark" aria-hidden="true">
          i
        </span>
        <p>
          Mounted volumes are discovered without writes. Only a uniquely identified writable volume
          can be set up for reviewed synchronisation.
        </p>
      </div>
      <label className="readOnlyToggle">
        <input
          type="checkbox"
          checked={showReadOnly}
          onChange={(event) => onShowReadOnlyChange(event.target.checked)}
        />
        <span>Show read-only volumes</span>
      </label>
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
                <b>
                  {volume.isReadOnly
                    ? "Read-only"
                    : profiles.some((profile) => profile.volumeId === volume.volumeIdentity)
                      ? "Registered"
                      : volume.rockboxIndicator === "possible"
                        ? "Possible Rockbox"
                        : "Writable storage"}
                </b>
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
        <span>
          {selectedVolume
            ? selectedProfile
              ? `${selectedVolume.label} is registered; its actual contents appear below.`
              : selectedVolume.isReadOnly
                ? `${selectedVolume.label} is read-only. Enable writes or choose a writable volume to set it up.`
                : `${selectedVolume.label} selected. Choose its authorised music folder to continue.`
            : "Select a volume to inspect its read-only summary."}
        </span>
        {selectedVolume && !selectedProfile && (
          <button
            type="button"
            onClick={onRegister}
            disabled={selectedVolume.isReadOnly}
            title={selectedVolume.isReadOnly ? "Read-only volumes cannot be set up" : undefined}
          >
            {selectedVolume.isReadOnly ? "Read-only volume" : "Set up selected device…"}
          </button>
        )}
      </div>
      {selectedProfile && (
        <div className="deviceProfileSettings">
          <label className="autoSyncSetting">
            <input
              type="checkbox"
              checked={selectedProfile.autoSyncEnabled}
              onChange={(event) => onSetAutoSync(event.target.checked)}
            />
            <span>
              <strong>Automatically sync eligible outbound additions</strong>
              <small>
                Selected library files are hash-checked before copying; unchanged files are skipped.
                Device-only files are retained, while imports, updates and removals still need
                review.
              </small>
            </span>
          </label>
          <button type="button" className="profileRenameButton" onClick={onRenameProfile}>
            Rename “{selectedProfile.label}”…
          </button>
        </div>
      )}
      {scan && (
        <DeviceTree
          entries={scan.entries}
          libraryEntries={libraryEntries}
          rules={rules}
          search={search}
          sort={sort}
        />
      )}
    </div>
  );
}
