import { useEffect, useMemo, useState } from "react";
import FolderTree from "../components/FolderTree";
import DevicePane from "../components/DevicePane";
import CapacityStrip from "../components/CapacityStrip";
import { selectedBytes, toggleRule } from "../../domain/selection";
import { formatBytes } from "../../domain/capacity";
import type { AppSnapshot, MountedVolume, SelectionRule } from "../../shared/types";

const EMPTY_SNAPSHOT: AppSnapshot = {
  rules: [],
  volumes: [],
  writePolicy: "read-only-development",
};

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [search, setSearch] = useState("");
  const [selectedVolume, setSelectedVolume] = useState<MountedVolume>();
  const [message, setMessage] = useState("Ready. No library has been selected.");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void window.rocksync
      .getSnapshot()
      .then((next) => {
        setSnapshot(next);
        if (next.scan)
          setMessage(
            `Last scan: ${next.scan.fileCount} tracks, ${formatBytes(next.scan.totalBytes)}.`,
          );
      })
      .catch((error: unknown) =>
        setMessage(error instanceof Error ? error.message : "Unable to load local state."),
      );
    void refreshVolumes();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const apply = () => setTheme(media.matches ? "dark" : "light");
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
  }, [theme]);

  const selected = useMemo(
    () => (snapshot.scan ? selectedBytes(snapshot.scan.entries, snapshot.rules) : 0n),
    [snapshot.scan, snapshot.rules],
  );

  async function refreshVolumes() {
    try {
      const volumes = await window.rocksync.listVolumes();
      setSnapshot((current) => ({ ...current, volumes }));
      setSelectedVolume((current) => current && volumes.find((volume) => volume.id === current.id));
    } catch {
      setMessage("Mounted-volume discovery is unavailable on this host.");
    }
  }

  async function chooseLibrary() {
    setBusy(true);
    try {
      const result = await window.rocksync.chooseLibrary();
      if (!result.cancelled && result.library) {
        setSnapshot((current) => ({ ...current, library: result.library, scan: result.scan }));
        setMessage(
          result.scan?.complete
            ? `Scanned ${result.scan.fileCount} tracks in ${result.scan.folderCount} folders.`
            : "Scan completed with inaccessible paths; writes remain blocked.",
        );
      }
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to choose that library.");
    } finally {
      setBusy(false);
    }
  }

  async function scanLibrary() {
    setBusy(true);
    try {
      const scan = await window.rocksync.scanLibrary();
      if (scan) {
        setSnapshot((current) => ({ ...current, scan }));
        setMessage(
          scan.complete
            ? `Fresh scan: ${scan.fileCount} tracks, ${formatBytes(scan.totalBytes)}.`
            : `Scan incomplete: ${scan.errors.length} path${scan.errors.length === 1 ? "" : "s"} could not be read.`,
        );
      } else {
        setMessage("Choose a library before scanning.");
      }
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "The library scan failed.");
    } finally {
      setBusy(false);
    }
  }

  async function updateRules(nextRules: SelectionRule[]) {
    try {
      const rules = await window.rocksync.setSelectionRules(nextRules);
      setSnapshot((current) => ({ ...current, rules }));
      setMessage("Selection saved for this development profile.");
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to save selection.");
    }
  }

  function handleToggle(
    relativePath: string,
    state: "include" | "exclude",
    scope: "folder" | "file",
  ) {
    const next = toggleRule(relativePath, snapshot.rules, state, scope);
    void updateRules(next);
  }

  return (
    <main className="appShell">
      <header className="appToolbar">
        <div className="brandLockup">
          <span className="brandMark" aria-hidden="true">
            <i />
            <i />
          </span>
          <span>
            <strong>RockSync</strong>
            <small>Library sync for Rockbox devices</small>
          </span>
        </div>
        <div className="toolbarContext">
          <span className="toolbarLabel">Library:</span>
          <span className="toolbarValue">{snapshot.library?.rootPath ?? "not selected"}</span>
        </div>
        <div className="toolbarActions">
          <button type="button" onClick={() => void chooseLibrary()} disabled={busy}>
            {snapshot.library ? "Change library" : "Choose music library"}
          </button>
          <button
            type="button"
            onClick={() => void scanLibrary()}
            disabled={busy || !snapshot.library}
            title={!snapshot.library ? "Choose a library first" : "Scan the library read-only"}
          >
            Scan
          </button>
          <button
            type="button"
            onClick={() => {
              setTheme((current) => (current === "light" ? "dark" : "light"));
            }}
            aria-label="Toggle light and dark theme"
          >
            {theme === "light" ? "Dark" : "Light"}
          </button>
        </div>
      </header>

      <section className="workbench" aria-label="RockSync workbench">
        <section className="pane libraryPane" aria-labelledby="library-heading">
          <div className="paneHeader">
            <div>
              <h1 id="library-heading">Master library</h1>
              <span>
                {snapshot.scan
                  ? `${snapshot.scan.fileCount} tracks · ${formatBytes(snapshot.scan.totalBytes)}`
                  : "Choose a folder to begin"}
              </span>
            </div>
            <span className="paneBadge">Desired on device</span>
          </div>
          <div className="paneTools">
            <label className="searchField">
              <span aria-hidden="true">⌕</span>
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search folders…"
                aria-label="Search library folders"
              />
            </label>
            <button type="button" className="sortButton" title="Current sort: name">
              Name ↕
            </button>
          </div>
          {snapshot.scan ? (
            <FolderTree
              entries={snapshot.scan.entries}
              rules={snapshot.rules}
              search={search}
              onToggle={handleToggle}
            />
          ) : (
            <div className="emptyState">
              <strong>Choose music library</strong>
              <span>
                RockSync scans without changing source files. Your folder hierarchy remains the
                source of truth.
              </span>
              <button type="button" onClick={() => void chooseLibrary()} disabled={busy}>
                Choose folder…
              </button>
            </div>
          )}
        </section>
        <section className="pane devicePaneWrap" aria-labelledby="device-heading">
          <div className="paneHeader">
            <div>
              <h1 id="device-heading">Device storage</h1>
              <span>
                {selectedVolume ? selectedVolume.label : "Mounted volumes · read-only discovery"}
              </span>
            </div>
            <span className="paneBadge paneBadge--cool">Actual contents</span>
          </div>
          <div className="paneTools">
            <label className="searchField">
              <span aria-hidden="true">⌕</span>
              <input placeholder="Search devices…" aria-label="Search devices" disabled />
            </label>
            <button type="button" className="sortButton" onClick={() => void refreshVolumes()}>
              Refresh
            </button>
          </div>
          <DevicePane
            volumes={snapshot.volumes}
            selectedId={selectedVolume?.id}
            onSelect={setSelectedVolume}
          />
        </section>
      </section>

      <CapacityStrip selectedBytes={selected} volume={selectedVolume} />
      <footer className="statusBar">
        <span className="statusDot" aria-hidden="true" /> <span>{message}</span>
        <span className="statusPolicy">Development policy: no device writes</span>
        <button
          type="button"
          className="reviewButton"
          disabled
          title="Sync writes are disabled until the M2 safety engine is complete"
        >
          Review changes (0)
        </button>
        <button
          type="button"
          className="syncButton"
          disabled
          title="Sync writes are disabled until the M2 safety engine is complete"
        >
          Synchronise
        </button>
      </footer>
    </main>
  );
}
