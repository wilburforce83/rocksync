import type { DeviceProfile, MountedVolume, ScanResult } from "../../shared/types";
import { formatBytes } from "../../domain/capacity";
import DeviceTree from "./DeviceTree";

interface DevicePaneProps {
  volumes: MountedVolume[];
  selectedId?: string;
  profiles: DeviceProfile[];
  selectedProfile?: DeviceProfile;
  scan?: ScanResult;
  search: string;
  sort: "name" | "size";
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
  search,
  sort,
  onSelect,
  onRegister,
  onSetAutoSync,
  onRenameProfile,
}: DevicePaneProps) {
  return (
    <div className="devicePane">
      <div className="deviceNotice">
        <span className="noticeMark" aria-hidden="true">
          i
        </span>
        <p>
          Mounted volumes are discovered read-only. Register a specific music directory before
          RockSync can propose a reviewed sync plan.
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
                <b>
                  {profiles.some((profile) => profile.volumeId === volume.volumeIdentity)
                    ? "Registered"
                    : volume.rockboxIndicator === "possible"
                      ? "Possible Rockbox"
                      : "Mounted"}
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
        <span>Select a volume to inspect its read-only summary.</span>
        {selectedId &&
          !profiles.some(
            (profile) =>
              profile.volumeId ===
              volumes.find((volume) => volume.id === selectedId)?.volumeIdentity,
          ) && (
            <button type="button" onClick={onRegister}>
              Set up device…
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
              <strong>Automatically add new selections</strong>
              <small>
                Only fresh, vacant outbound additions are allowed; imports and removals still need
                review.
              </small>
            </span>
          </label>
          <button type="button" className="profileRenameButton" onClick={onRenameProfile}>
            Rename “{selectedProfile.label}”…
          </button>
        </div>
      )}
      {scan && <DeviceTree entries={scan.entries} search={search} sort={sort} />}
    </div>
  );
}
