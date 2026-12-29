import workbenchDarkUrl from "../../../docs/screenshots/workbench-dark.png";
import workbenchLightUrl from "../../../docs/screenshots/workbench-light.png";
import manageDeviceUrl from "../../../docs/screenshots/manage-device.png";
import Modal from "./Modal";

interface HelpPanelProps {
  close: () => void;
  openShortcuts: () => void;
}

export default function HelpPanel({ close, openShortcuts }: HelpPanelProps) {
  return (
    <Modal titleId="help-title" onDismiss={close}>
      <section className="helpPanel">
        <header className="reviewHeader">
          <div>
            <h2 id="help-title">RockSync Help</h2>
            <span>A quick guide to keeping a Rockbox player in step with your library</span>
          </div>
          <button type="button" onClick={close}>
            Close
          </button>
        </header>
        <div className="helpBody">
          <section className="helpIntro">
            <h3>Start here</h3>
            <ol>
              <li>Choose the folder that contains your music library.</li>
              <li>Choose a mounted, writable player and set it up when asked.</li>
              <li>Use the library checkboxes to choose artists, albums or individual tracks.</li>
              <li>Select Synchronise, review the summary, then confirm the transfer.</li>
            </ol>
            <p>
              Synchronise and Review changes check the current path and size inventory on both
              sides. RockSync skips unchanged managed pairs, compares files that need attention and
              verifies every new copy. Device sync never removes library originals.
            </p>
            <p>
              Choose Verify all files in the Device pane to read every supported file. This can find
              changes that preserve file size and timestamps. Compare the elapsed time and device
              read rate with Review changes. Close either report without approving anything to leave
              your music untouched.
            </p>
          </section>

          <section>
            <h3>Reading the workbench</h3>
            <p>
              The Library pane shows the music you want on the player. The Device pane shows what is
              actually on the selected player. Use the divider to give either pane more room.
            </p>
            <figure className="helpFigure">
              <img
                src={workbenchDarkUrl}
                alt="RockSync dark workbench with library and device panes"
              />
              <figcaption>
                Dark mode is the default. Yellow marks selections and actions.
              </figcaption>
            </figure>
          </section>

          <section className="helpColumns">
            <div>
              <h3>Keeping a player current</h3>
              <ul>
                <li>Choose Select all when the library fits the player.</li>
                <li>Use the library view menu to show only missing or pending music.</li>
                <li>Folders can contain artists, albums, discs and tracks at any depth.</li>
                <li>Enable automatic copying for new selected songs after the first review.</li>
              </ul>
            </div>
            <div>
              <h3>Managing a smaller player</h3>
              <ul>
                <li>Expand the Device pane to inspect albums and tracks.</li>
                <li>Deselect library items to mark matching managed copies for removal.</li>
                <li>
                  Review changes before applying any removal; library originals stay untouched.
                </li>
                <li>
                  If a managed device file is no longer in the library, choose whether to remove it
                  or keep it as an unmanaged copy in Review changes.
                </li>
                <li>
                  Device-only files are retained until you explicitly approve an import or leave
                  them alone.
                </li>
              </ul>
            </div>
          </section>

          <section>
            <h3>Device setup and safety</h3>
            <p>
              RockSync lists writable mounted volumes first. Read-only volumes stay hidden unless
              you enable the read-only option. Setup writes one RockSync marker inside the music
              folder you choose. Transfers stop when the registered volume identity changes, the
              device disappears or the available space is insufficient.
            </p>
            <figure className="helpFigure">
              <img
                src={manageDeviceUrl}
                alt="RockSync device pane showing managed music and import controls"
              />
              <figcaption>
                Device contents are grouped for inspection; removal intent comes from the library
                tree.
              </figcaption>
            </figure>
          </section>

          <section>
            <h3>Playlists and playback</h3>
            <p>
              Open Playlists to search the library. Select several rows with Shift or Cmd / Ctrl,
              then drag them into a playlist. Double-click a track to listen. Play playlist uses a
              separate queue. The lower Shuffle control changes playback, while Shuffle beneath the
              playlist changes the saved order.
            </p>
            <p>
              Use Devices… to assign a playlist and approve the catalogue on each player. Choose
              Review playlist changes to check the required audio transfers and tick the playlists
              to publish. The Playlist… menu also imports and exports local files.
            </p>
          </section>
          <section>
            <h3>Checking tags</h3>
            <p>
              Choose Check tags… in the Library pane to find missing titles, artists, albums, track
              numbers and multi-disc information. The report also identifies inconsistent album
              credits and unreadable files. It is read-only and runs only when requested.
            </p>
            <figure className="helpFigure">
              <img
                src={workbenchLightUrl}
                alt="RockSync light workbench showing library and device statistics"
              />
              <figcaption>
                Light mode is available from Settings when it suits your workspace.
              </figcaption>
            </figure>
          </section>

          <section className="helpColumns">
            <div>
              <h3>When something needs attention</h3>
              <ul>
                <li>Review changes explains additions, updates, removals and imports.</li>
                <li>Recovery shows interrupted work and offers Restore all or Clean up.</li>
                <li>Cancel stops safely. Pause finishes the current file and waits.</li>
                <li>Reconnect the same registered player before continuing a paused job.</li>
              </ul>
            </div>
            <div>
              <h3>Useful shortcuts</h3>
              <p>Open the complete keyboard reference for pane navigation and file selection.</p>
              <button type="button" onClick={openShortcuts}>
                Keyboard shortcuts
              </button>
            </div>
          </section>
        </div>
        <footer className="reviewFooter">
          <span>RockSync is offline-first, open source and licensed under GPL-3.0-or-later.</span>
          <button type="button" onClick={close}>
            Done
          </button>
        </footer>
      </section>
    </Modal>
  );
}
