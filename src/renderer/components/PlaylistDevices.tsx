import { useEffect, useState } from "react";
import type { Playlist, PlaylistDevice } from "../../shared/music";
import type { AppSnapshot, DeviceProfile } from "../../shared/types";
import Modal from "./Modal";

function Device({
  profile,
  snapshot,
  playlist,
}: {
  profile: DeviceProfile;
  snapshot: AppSnapshot;
  playlist?: Playlist;
}) {
  const [state, show] = useState<PlaylistDevice>();
  const [message, notify] = useState("");
  const [busy, wait] = useState(false);
  const volume = snapshot.volumes.find((v) => v.volumeIdentity === profile.volumeId);
  async function run(
    change?: Parameters<typeof window.rocksync.playlistDevice>[1],
    custom?: boolean,
  ) {
    wait(true);
    try {
      if (custom !== undefined && volume)
        await window.rocksync.configureCatalogue(profile.id, volume.id, custom);
      show(await window.rocksync.playlistDevice(profile.id, change));
      notify("");
    } catch (error) {
      notify(error instanceof Error ? error.message : "Device unavailable.");
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void run();
  }, [profile.id]);
  return (
    <div className="trackTools">
      <label>
        <input
          type="checkbox"
          checked={!!playlist && !!state?.ids.includes(playlist.id)}
          disabled={!playlist || busy || !state}
          onChange={(e) => void run({ id: playlist!.id, enabled: e.target.checked })}
        />{" "}
        {profile.label}
      </label>
      <span>
        {state?.directory ? "/" + state.directory : "No catalogue authorised"}
        {!volume && " · offline"}
      </span>
      <button disabled={!volume || busy} onClick={() => void run(undefined, false)}>
        Use /Playlists…
      </button>
      <button disabled={!volume || busy} onClick={() => void run(undefined, true)}>
        Choose…
      </button>
      {state?.exports.map((record) => (
        <div className="trackTools" key={record.file}>
          Last verified · {record.file}
          <button
            disabled={busy}
            onClick={() => void run({ file: record.file, enabled: !record.remove })}
          >
            {record.remove ? "Cancel removal" : "Propose removal"}
          </button>
        </div>
      ))}
      {message && <p className="blocked">{message}</p>}
    </div>
  );
}
export default function PlaylistDevices({
  snapshot,
  playlist,
  close,
}: {
  snapshot: AppSnapshot;
  playlist?: Playlist;
  close: () => void;
}) {
  return (
    <Modal titleId="playlistDevices" onDismiss={close}>
      <section>
        <header className="reviewHeader">
          <h2 id="playlistDevices">Devices {playlist && "· " + playlist.name}</h2>
        </header>
        <p className="reviewFooter">
          {snapshot.deviceProfiles.length
            ? "Tick each player to include this playlist in playlist review. Unticking leaves all files in place."
            : "Set up a player in Synchronisation first."}
        </p>
        {snapshot.deviceProfiles.map((profile) => (
          <Device key={profile.id} profile={profile} snapshot={snapshot} playlist={playlist} />
        ))}
        <footer className="reviewFooter">
          <button onClick={close}>Done</button>
        </footer>
      </section>
    </Modal>
  );
}
