import { useEffect, useMemo, useState } from "react";
import FolderTree from "../components/FolderTree";
import DevicePane from "../components/DevicePane";
import CapacityStrip from "../components/CapacityStrip";
import { selectedBytes, toggleRule } from "../../domain/selection";
import { formatBytes } from "../../domain/capacity";
import type {
  AppSnapshot,
  MountedVolume,
  SelectionRule,
  SyncPlan,
  SyncProgress,
} from "../../shared/types";
import brandIconUrl from "../../../assets/branding/icon.svg";

const EMPTY_SNAPSHOT: AppSnapshot = {
  rules: [],
  volumes: [],
  deviceProfiles: [],
  activeProfileId: "development-device",
  writePolicy: "review-required",
  recoveryJobs: [],
};

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [search, setSearch] = useState("");
  const [selectedVolume, setSelectedVolume] = useState<MountedVolume>();
  const [deviceScan, setDeviceScan] = useState<import("../../shared/types").ScanResult>();
  const [deviceSearch, setDeviceSearch] = useState("");
  const [message, setMessage] = useState("Ready. No library has been selected.");
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [busy, setBusy] = useState(false);
  const [plan, setPlan] = useState<SyncPlan>();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewedOperationIds, setReviewedOperationIds] = useState<Set<string>>(new Set());
  const [progress, setProgress] = useState<SyncProgress>();

  useEffect(() => {
    void window.rocksync
      .getSnapshot()
      .then((next) => {
        setSnapshot(next);
        if (next.recoveryJobs.length > 0) {
          setMessage(
            `${next.recoveryJobs.length} previous sync job${next.recoveryJobs.length === 1 ? "" : "s"} need recovery review before another sync.`,
          );
        } else if (next.scan)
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
    const volumeTimer = window.setInterval(() => void refreshVolumes(), 5000);
    return () => {
      media.removeEventListener("change", apply);
      window.clearInterval(volumeTimer);
    };
  }, []);

  useEffect(() => window.rocksync.onSyncProgress(setProgress), []);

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
            : "Scan completed with inaccessible paths; affected operations remain blocked.",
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
      const rules = await window.rocksync.setSelectionRules(nextRules, snapshot.activeProfileId);
      setSnapshot((current) => ({ ...current, rules }));
      setMessage("Selection saved for this development profile.");
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to save selection.");
    }
  }

  async function registerSelectedDevice() {
    if (!selectedVolume) return;
    const label = window.prompt("Device name", selectedVolume.label)?.trim();
    if (!label) return;
    setBusy(true);
    try {
      const picked = await window.rocksync.chooseDeviceMusicDirectory(selectedVolume.id);
      if (picked.cancelled || !picked.relativePath) return;
      const profile = await window.rocksync.registerDevice({
        volumeId: selectedVolume.id,
        label,
        musicRelativePath: picked.relativePath,
      });
      setSnapshot((current) => ({
        ...current,
        deviceProfiles: [...current.deviceProfiles, profile],
        activeProfileId: profile.id,
        rules: [],
      }));
      setMessage(
        `${profile.label} registered. Its marker was written only inside the authorised music directory.`,
      );
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to register that device.");
    } finally {
      setBusy(false);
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

  function profileForSelectedVolume() {
    return selectedVolume
      ? snapshot.deviceProfiles.find(
          (profile) => profile.volumeId === selectedVolume.volumeIdentity,
        )
      : undefined;
  }

  async function selectVolume(volume: MountedVolume) {
    setSelectedVolume(volume);
    const profile = snapshot.deviceProfiles.find((item) => item.volumeId === volume.volumeIdentity);
    if (!profile) {
      setDeviceScan(undefined);
      return;
    }
    try {
      const rules = await window.rocksync.getSelectionRules(profile.id);
      setSnapshot((current) => ({ ...current, activeProfileId: profile.id, rules }));
      setDeviceScan(await window.rocksync.scanDevice(profile.id, volume.id));
    } catch {
      setDeviceScan(undefined);
      setMessage("Unable to load this device profile's selection rules.");
    }
  }

  async function setAutoSync(enabled: boolean) {
    const profile = profileForSelectedVolume();
    if (!profile) return;
    try {
      const updated = await window.rocksync.setAutoSync(profile.id, enabled);
      setSnapshot((current) => ({
        ...current,
        deviceProfiles: current.deviceProfiles.map((item) =>
          item.id === updated.id ? updated : item,
        ),
      }));
      setMessage(
        enabled
          ? "Safe automatic additions enabled for this device."
          : "Automatic additions paused for this device.",
      );
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to change automatic sync.");
    }
  }

  async function openReview() {
    if (!selectedVolume) {
      setMessage("Select a registered device volume before reviewing changes.");
      return;
    }
    const profile = profileForSelectedVolume();
    if (!profile) {
      setMessage("Set up the selected volume before reviewing changes.");
      return;
    }
    setBusy(true);
    try {
      const nextPlan = await window.rocksync.buildPlan(profile.id, selectedVolume.id);
      if (!nextPlan) {
        setMessage("Choose and scan a library before building a plan.");
        return;
      }
      setPlan(nextPlan);
      setReviewedOperationIds(
        new Set(
          nextPlan.operations
            .filter((operation) => operation.direction === "outbound")
            .map((operation) => operation.id),
        ),
      );
      setReviewOpen(true);
      setMessage(
        nextPlan.blocked
          ? "Plan blocked; review the reasons before any write."
          : `Plan ready: ${nextPlan.operations.length} proposed operation${nextPlan.operations.length === 1 ? "" : "s"}.`,
      );
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to build a plan.");
    } finally {
      setBusy(false);
    }
  }

  async function approvePlan() {
    if (!plan) return;
    setBusy(true);
    try {
      const approved = await window.rocksync.reviewPlan(plan.id, [...reviewedOperationIds]);
      setPlan(approved);
      setMessage("Plan approved. Synchronise remains a separate explicit action.");
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to approve this plan.");
    } finally {
      setBusy(false);
    }
  }

  async function executeApprovedPlan() {
    if (!plan || plan.blocked || !plan.operations.some((operation) => operation.approved)) return;
    setBusy(true);
    setProgress({
      planId: plan.id,
      completed: 0,
      total: plan.operations.length,
      relativePath: "",
      bytes: 0n,
    });
    try {
      const result = await window.rocksync.executePlan(plan.id);
      setMessage(
        result.state === "completed"
          ? `Synchronised ${result.completedOperations} operation${result.completedOperations === 1 ? "" : "s"}; ${formatBytes(result.verifiedBytes)} verified.`
          : (result.error ?? "Synchronisation stopped safely."),
      );
      if (result.state === "completed") {
        setPlan(undefined);
        setReviewOpen(false);
      }
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Synchronisation could not start.");
    } finally {
      setBusy(false);
      setProgress(undefined);
    }
  }

  async function cancelSync() {
    if (!progress) return;
    try {
      await window.rocksync.cancelPlan(progress.planId);
      setMessage("Cancellation requested; the current file will stop at the next safe boundary.");
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to cancel synchronisation.");
    }
  }

  const approved = Boolean(
    plan && !plan.blocked && plan.operations.some((operation) => operation.approved),
  );
  const planCount = plan?.operations.length ?? 0;

  return (
    <main className="appShell">
      <header className="appToolbar">
        <div className="brandLockup">
          <img className="brandMarkImage" src={brandIconUrl} alt="" aria-hidden="true" />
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
          <button
            type="button"
            onClick={() =>
              setMessage(
                "RockSync 0.1.0-alpha.0 · GPL-3.0-or-later · Independent software for Rockbox-compatible devices.",
              )
            }
          >
            About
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
              <input
                value={deviceSearch}
                onChange={(event) => setDeviceSearch(event.target.value)}
                placeholder="Search device files…"
                aria-label="Search device files"
              />
            </label>
            <button type="button" className="sortButton" onClick={() => void refreshVolumes()}>
              Refresh
            </button>
          </div>
          <DevicePane
            volumes={snapshot.volumes}
            selectedId={selectedVolume?.id}
            profiles={snapshot.deviceProfiles}
            selectedProfile={profileForSelectedVolume()}
            scan={deviceScan}
            search={deviceSearch}
            onSelect={(volume) => void selectVolume(volume)}
            onRegister={() => void registerSelectedDevice()}
            onSetAutoSync={(enabled) => void setAutoSync(enabled)}
          />
        </section>
      </section>

      <CapacityStrip selectedBytes={selected} volume={selectedVolume} />
      <footer className="statusBar">
        <span className="statusDot" aria-hidden="true" /> <span>{message}</span>
        {progress && (
          <span className="statusProgress">
            {progress.completed}/{progress.total} · {progress.relativePath || "preparing"}
          </span>
        )}
        <span className="statusPolicy">Writes require a reviewed, approved plan</span>
        {progress && (
          <button type="button" onClick={() => void cancelSync()}>
            Cancel
          </button>
        )}
        <button
          type="button"
          className="reviewButton"
          disabled={busy}
          onClick={() => void (plan ? setReviewOpen(true) : openReview())}
        >
          Review changes ({planCount})
        </button>
        <button
          type="button"
          className="syncButton"
          disabled={busy || !approved}
          onClick={() => void executeApprovedPlan()}
          title={
            approved ? "Execute the explicitly approved plan" : "Approve a reviewed plan first"
          }
        >
          Synchronise
        </button>
      </footer>
      {reviewOpen && plan && (
        <div
          className="reviewOverlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="review-title"
        >
          <section className="reviewPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="review-title">Review changes</h2>
                <span>
                  {plan.operations.length} operation{plan.operations.length === 1 ? "" : "s"} ·
                  immutable plan {plan.id.slice(0, 8)}
                </span>
              </div>
              <button type="button" onClick={() => setReviewOpen(false)} aria-label="Close review">
                Close
              </button>
            </header>
            {plan.blocked && (
              <div className="planBlock">
                <strong>Sync blocked</strong>
                {plan.blockReasons.map((reason) => (
                  <span key={reason}>{reason}</span>
                ))}
              </div>
            )}
            <div className="reviewList">
              {plan.operations.length === 0 ? (
                <div className="emptyState compact">
                  <strong>No changes proposed</strong>
                  <span>Existing unmanaged content is retained; no master files are deleted.</span>
                </div>
              ) : (
                plan.operations.map((operation) => (
                  <label className="reviewOperation" key={operation.id}>
                    <input
                      type="checkbox"
                      checked={reviewedOperationIds.has(operation.id)}
                      onChange={() =>
                        setReviewedOperationIds((current) => {
                          const next = new Set(current);
                          if (next.has(operation.id)) next.delete(operation.id);
                          else next.add(operation.id);
                          return next;
                        })
                      }
                      disabled={Boolean(operation.approved)}
                    />
                    <span className="operationType">
                      {operation.direction === "outbound"
                        ? "Add to device"
                        : operation.direction === "inbound"
                          ? "Import to library"
                          : operation.action === "remove"
                            ? "Remove from device"
                            : "Adopt"}
                    </span>
                    <span className="operationPath">
                      {operation.relativePath}
                      <small>{operation.reason}</small>
                    </span>
                    <span className="operationBytes">{formatBytes(operation.bytes)}</span>
                    {operation.approved && <span className="operationApproved">Approved</span>}
                  </label>
                ))
              )}
            </div>
            <footer className="reviewFooter">
              <span>
                {plan.blocked
                  ? "Resolve the blocked conditions and build a fresh plan."
                  : "Incoming and destructive actions always require their own approval."}
              </span>
              <button
                type="button"
                onClick={() => void approvePlan()}
                disabled={busy || plan.blocked || plan.operations.length === 0}
              >
                Approve selected
              </button>
              <button
                type="button"
                className="syncButton"
                onClick={() => void executeApprovedPlan()}
                disabled={busy || !approved}
              >
                Synchronise approved
              </button>
            </footer>
          </section>
        </div>
      )}
    </main>
  );
}
