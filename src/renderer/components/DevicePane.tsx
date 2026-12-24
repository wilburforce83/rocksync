import type {
  DeviceProfile,
  MountedVolume,
  ScanEntry,
  ScanResult,
  SelectionRule,
} from "../../shared/types";
import { formatBytes } from "../../domain/capacity";
import DeviceTree, { type DeviceSelection } from "./DeviceTree";

interface DevicePaneProps {
  selection?: DeviceSelection;
  busy: boolean;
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
  selection,
  busy,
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
      <label className="readOnlyToggle">
        <input
          type="checkbox"
          disabled={busy}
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
              disabled={busy}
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
      {!selectedProfile && (
        <div className="deviceEmptyDetail">
          <span>
            {selectedVolume
              ? selectedVolume.isReadOnly
                ? "This volume is read-only."
                : "Choose the music folder for this device."
              : "Select a device to view its music."}
          </span>
          {selectedVolume && !selectedVolume.isReadOnly && (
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
      )}
      {selectedProfile && (
        <div className="deviceProfileSettings">
          <label className="autoSyncSetting">
            <input
              type="checkbox"
              disabled={busy}
              checked={selectedProfile.autoSyncEnabled}
              onChange={(event) => onSetAutoSync(event.target.checked)}
            />
            <span>
              <strong>Copy new selections automatically</strong>
              <small>
                {selectedProfile.syncPaused
                  ? "Paused until you choose Resume sync."
                  : "Only new files. Changes and removals always ask first."}
              </small>
            </span>
          </label>
          <button
            type="button"
            disabled={busy}
            className="profileRenameButton"
            onClick={onRenameProfile}
          >
            Rename…
          </button>
        </div>
      )}
      {scan && (
        <DeviceTree
          selection={selection}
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
