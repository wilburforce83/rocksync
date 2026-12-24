import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FolderPresence } from "../folder-presence";
import FolderTree from "../components/FolderTree";
import DevicePane from "../components/DevicePane";
import CapacityStrip from "../components/CapacityStrip";
import TransferProgress, {
  createProgressStore,
  formatTransferSize,
  TransferEstimate,
} from "../components/TransferProgress";
import Modal from "../components/Modal";
import RecoveryCenter from "../components/RecoveryCenter";
import { isSafeAutomaticAddPlan } from "../../domain/autosync";
import { getCollectionStats, isAudioPath } from "../../domain/library-stats";
import { selectedBytes, selectSubtree, selectionStates } from "../../domain/selection";
import { formatBytes } from "../../domain/capacity";
import { getVisibleVolumes } from "../device-view";
import type {
  AppSnapshot,
  MountedVolume,
  PlanProgress,
  SelectionRule,
  SyncPlan,
  PlanPreview,
} from "../../shared/types";
import brandIconUrl from "../../../assets/branding/app-icon.png";
import brandWordmarkUrl from "../../../assets/branding/wordmark.svg";

const EMPTY_SNAPSHOT: AppSnapshot = {
  rules: [],
  volumes: [],
  deviceProfiles: [],
  activeProfileId: "development-device",
  writePolicy: "review-required",
  recoveryJobs: [],
};

function countLabel(count: number, singular: string): string {
  return `${count} ${count === 1 ? singular : `${singular}s`}`;
}

function displayError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : fallback;
  return raw.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/, "").trim() || fallback;
}

function describePlanProgress(progress: PlanProgress): string {
  const phase =
    progress.phase === "scanning-device"
      ? "Scanning device files"
      : progress.phase === "hashing-device"
        ? "Checking device contents"
        : "Checking library files that need comparison";
  return `${phase} · ${progress.completed}/${progress.total}${progress.relativePath ? ` · ${progress.relativePath}` : ""}`;
}

export default function App() {
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [search, setSearch] = useState("");
  const [selectedVolume, setSelectedVolume] = useState<MountedVolume>();
  const [showReadOnlyVolumes, setShowReadOnlyVolumes] = useState(false);
  const deviceRequest = useRef(0);
  const [loadingDevice, setLoadingDevice] = useState(false);
  const [importRules, setImportRules] = useState<SelectionRule[]>([]);
  const [deviceScan, setDeviceScan] = useState<import("../../shared/types").ScanResult>();
  const [deviceSearch, setDeviceSearch] = useState("");
  const [librarySort, setLibrarySort] = useState<"name" | "size">("name");
  const [deviceSort, setDeviceSort] = useState<"name" | "size">("name");
  const [libraryFilter, setLibraryFilter] = useState<"all" | "selected" | "unselected">("all");
  const [paneSplit, setPaneSplit] = useState(
    () => Number(localStorage.getItem("rocksync.paneSplit")) || 50,
  );
  const paneResizeCleanup = useRef<(() => void) | undefined>(undefined);
  const [message, setMessage] = useState("Ready. No library has been selected.");
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    localStorage.getItem("rocksync.theme") === "light" ? "light" : "dark",
  );
  const [busy, setBusy] = useState(false);
  const [automaticSyncing, setAutomaticSyncing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planProgress, setPlanProgress] = useState<PlanProgress>();
  const [plan, setPlan] = useState<PlanPreview>();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [syncSummaryOpen, setSyncSummaryOpen] = useState(false);
  const [reviewedOperationIds, setReviewedOperationIds] = useState<Set<string>>(new Set());
  const [transfer] = useState(createProgressStore);
  const [manualPlanId, setManualPlanId] = useState<string>();
  const transferringId = useSyncExternalStore(transfer.subscribe, () => transfer.read()?.planId);
  const [autoPlanId, setAutoPlanId] = useState<string>();
  const activePlanId = transferringId ?? manualPlanId ?? autoPlanId;
  const [stoppingId, setStoppingId] = useState<string>();
  const stopping = Boolean(activePlanId && stoppingId === activePlanId);
  const setPaused = useCallback((id: string, paused: boolean) => {
    setSnapshot((current) => ({
      ...current,
      deviceProfiles: current.deviceProfiles.map((profile) =>
        profile.id === id ? { ...profile, syncPaused: paused } : profile,
      ),
    }));
  }, []);
  const [recoveryDetails, setRecoveryDetails] = useState<
    import("../../shared/types").RecoveryDetail[]
  >([]);
  const [recoveryOpen, setRecoveryOpen] = useState(false);
  const [recoveryLoading, setRecoveryLoading] = useState(false);
  const [recoveryError, setRecoveryError] = useState("");
  const recoveryRequest = useRef(0);
  const [recoveryMessage, setRecoveryMessage] = useState("");
  const [aboutOpen, setAboutOpen] = useState(false);
  const [setupOpen, setSetupOpen] = useState(false);
  const [setupLabel, setSetupLabel] = useState("");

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
    const volumeTimer = window.setInterval(() => void refreshVolumes(false), 5000);
    return () => {
      window.clearInterval(volumeTimer);
    };
  }, []);

  useEffect(() => {
    localStorage.setItem("rocksync.paneSplit", String(paneSplit));
  }, [paneSplit]);

  function startPaneResize(event: import("react").MouseEvent<HTMLDivElement>) {
    event.preventDefault();
    paneResizeCleanup.current?.();
    const workbench = event.currentTarget.parentElement;
    const move = (moveEvent: MouseEvent) => {
      const bounds = workbench?.getBoundingClientRect();
      if (!bounds) return;
      const next = ((moveEvent.clientX - bounds.left) / bounds.width) * 100;
      setPaneSplit(Math.max(28, Math.min(72, next)));
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      paneResizeCleanup.current = undefined;
    };
    paneResizeCleanup.current = up;
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }

  const refreshRecovery = useCallback(async () => {
    const request = ++recoveryRequest.current;
    let timer: number | undefined;
    setRecoveryError("");
    try {
      const details = await Promise.race([
        window.rocksync.getRecoveryDetails(),
        new Promise<never>((_, reject) => {
          timer = window.setTimeout(
            () => reject(new Error("The local sync journal did not respond. Try again.")),
            10000,
          );
        }),
      ]);
      if (request !== recoveryRequest.current) return;
      setRecoveryDetails(details);
      setSnapshot((current) => ({
        ...current,
        recoveryJobs: details.map((detail) => detail.job),
      }));
      return details;
    } catch (error: unknown) {
      if (request === recoveryRequest.current)
        setRecoveryError(displayError(error, "Unable to inspect recovery jobs."));
    } finally {
      window.clearTimeout(timer);
      if (request === recoveryRequest.current) setRecoveryLoading(false);
    }
  }, []);

  async function openRecovery() {
    setRecoveryOpen(true);
    setRecoveryLoading(true);
    setRecoveryMessage("");
    await refreshRecovery();
  }

  async function restoreRecovery(jobId: string, operationId: string) {
    setBusy(true);
    setRecoveryMessage("Restoring the verified file…");
    try {
      await window.rocksync.restoreRecovery(jobId, operationId);
      const refreshed = await refreshRecovery();
      if (refreshed)
        setRecoveryMessage("File restored. Clean up the recovery data when you are ready.");
    } catch (error: unknown) {
      setRecoveryMessage(error instanceof Error ? error.message : "Recovery restore was blocked.");
    } finally {
      setBusy(false);
    }
  }

  async function cleanupRecovery(jobId: string, operationId: string) {
    if (
      !window.confirm(
        "Clear this record and remove verified recovery data? Any unfinished song stays in place. Move it aside before retrying if necessary.",
      )
    )
      return;
    setBusy(true);
    setRecoveryMessage("Cleaning up recovery data…");
    try {
      await window.rocksync.cleanupRecovery(jobId, operationId);
      const remaining = await refreshRecovery();
      if (remaining?.length === 0) {
        setRecoveryOpen(false);
        setRecoveryMessage("");
        setMessage("Recovery complete. You can synchronise now.");
      } else if (remaining) {
        setRecoveryMessage("Item cleared. Use Clean up all to finish the remaining records.");
      }
    } catch (error: unknown) {
      setRecoveryMessage(error instanceof Error ? error.message : "Recovery cleanup was blocked.");
    } finally {
      setBusy(false);
    }
  }

  async function cleanupAllRecovery() {
    if (
      !window.confirm(
        "Clear all interrupted sync records, temporary files and verified backups? This cannot be undone. Copied music stays in place.",
      )
    )
      return;
    setBusy(true);
    setRecoveryMessage("Cleaning up all recovery data…");
    try {
      const result = await window.rocksync.cleanupAllRecovery();
      const remaining = await refreshRecovery();
      if (remaining?.length === 0) {
        setRecoveryOpen(false);
        setRecoveryMessage("");
        setMessage(
          result.cleanedOperations === 0
            ? "Recovery is already clean. You can synchronise now."
            : `Cleaned up ${result.cleanedOperations} recovery item${result.cleanedOperations === 1 ? "" : "s"}. You can synchronise now.`,
        );
      } else {
        setRecoveryMessage(
          `Cleared ${result.cleanedOperations} items. ${result.errors[0] ?? "Some records need attention."}`,
        );
      }
    } catch (error: unknown) {
      setRecoveryMessage(displayError(error, "Recovery cleanup was blocked."));
    } finally {
      setBusy(false);
    }
  }

  async function exportRecoveryLog(jobId: string) {
    try {
      const result = await window.rocksync.exportRecoveryLog(jobId);
      setRecoveryMessage(`Redacted recovery log exported to ${result.path}.`);
    } catch (error: unknown) {
      setRecoveryMessage(displayError(error, "Recovery log export was cancelled."));
    }
  }

  const libraryStates = useMemo(
    () => selectionStates(snapshot.scan?.entries ?? [], snapshot.rules),
    [snapshot.scan, snapshot.rules],
  );
  const incomingStates = useMemo(
    () => selectionStates(deviceScan?.entries ?? [], importRules),
    [deviceScan, importRules],
  );
  useEffect(() => setImportRules([]), [deviceScan, snapshot.library?.rootPath]);
  const displayedProfile = profileForSelectedVolume()?.id;
  const presence = useMemo(
    () =>
      displayedProfile && snapshot.scan?.complete && deviceScan?.complete
        ? new FolderPresence(snapshot.scan, deviceScan)
        : undefined,
    [displayedProfile, snapshot.scan, deviceScan],
  );
  useEffect(
    () =>
      transfer.subscribe(() => {
        const progress = transfer.read();
        if (progress?.changes && progress.profileId === displayedProfile)
          presence?.apply(progress.changes);
        if (!progress && presence) setDeviceScan(presence.snapshot());
      }),
    [presence, displayedProfile, transfer],
  );

  useEffect(
    () =>
      window.rocksync.onSyncProgress((progress) => {
        if (transfer.read()?.planId !== progress.planId) setMessage("Synchronising…");
        transfer.update(progress);
      }),
    [transfer],
  );

  useEffect(
    () =>
      window.rocksync.onPlanProgress((nextProgress) => {
        setPlanProgress(nextProgress);
        setMessage(describePlanProgress(nextProgress));
      }),
    [],
  );

  useEffect(
    () =>
      window.rocksync.onAutomaticSyncStatus((status) => {
        setMessage(status.message);
        setAutoPlanId(status.state === "syncing" ? status.planId : undefined);
        setAutomaticSyncing(status.state === "checking" || status.state === "syncing");
        if (status.state === "failed") void refreshRecovery();
        if (
          status.state === "paused" ||
          status.state === "completed" ||
          status.state === "failed" ||
          status.state === "waiting" ||
          status.state === "blocked"
        ) {
          if (status.profileId && (status.state === "paused" || status.state === "completed"))
            setPaused(status.profileId, status.state === "paused");
          transfer.update();
        }
      }),
    [refreshRecovery, transfer, setPaused],
  );

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("rocksync.theme", theme);
  }, [theme]);

  const selected = useMemo(
    () =>
      presence?.missingBytes(libraryStates) ??
      (snapshot.scan ? selectedBytes(snapshot.scan.entries, snapshot.rules) : 0n),
    [presence, libraryStates, snapshot.scan, snapshot.rules],
  );
  const libraryStats = useMemo(
    () => getCollectionStats(snapshot.scan?.entries ?? []),
    [snapshot.scan?.entries],
  );
  const deviceStats = useMemo(() => getCollectionStats(deviceScan?.entries ?? []), [deviceScan]);

  const visibleVolumes = useMemo(
    () => getVisibleVolumes(snapshot.volumes, snapshot.library?.rootPath, showReadOnlyVolumes),
    [snapshot.volumes, snapshot.library?.rootPath, showReadOnlyVolumes],
  );

  useEffect(() => {
    if (!selectedVolume) {
      ++deviceRequest.current;
      setLoadingDevice(false);
      setDeviceScan(undefined);
      return;
    }
    if (selectedVolume && !visibleVolumes.some((volume) => volume.id === selectedVolume.id)) {
      setSelectedVolume(undefined);
      setDeviceScan(undefined);
      setMessage("Device disconnected or hidden.");
    }
  }, [selectedVolume, visibleVolumes]);

  async function refreshVolumes(refresh = true) {
    try {
      const volumes = await window.rocksync.listVolumes(refresh);
      setSnapshot((current) => ({ ...current, volumes }));
      setSelectedVolume((current) => {
        if (!current) return undefined;
        return volumes.find((volume) => volume.id === current.id);
      });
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
    const profileId = snapshot.activeProfileId;
    const previous = snapshot.rules;
    setSnapshot((current) => ({ ...current, rules: nextRules }));
    setPlan(undefined);
    try {
      const rules = await window.rocksync.setSelectionRules(nextRules, snapshot.activeProfileId);
      setSnapshot((current) =>
        current.activeProfileId === profileId && current.rules === nextRules
          ? { ...current, rules }
          : current,
      );
      setMessage(
        snapshot.deviceProfiles.some(
          (profile) => profile.id === snapshot.activeProfileId && profile.autoSyncEnabled,
        )
          ? "Selection saved."
          : "Selection saved. Choose Synchronise when ready.",
      );
    } catch (error: unknown) {
      setSnapshot((current) =>
        current.activeProfileId === profileId && current.rules === nextRules
          ? { ...current, rules: previous }
          : current,
      );
      setMessage(error instanceof Error ? error.message : "Unable to save selection.");
    }
  }

  function selectEntireLibrary() {
    void updateRules([{ relativePath: "", state: "include", scope: "folder" }]);
  }

  function clearLibrarySelection() {
    void updateRules([]);
  }

  function beginDeviceSetup() {
    if (!selectedVolume) {
      setMessage("Select a writable volume before setting up a device.");
      return;
    }
    if (selectedVolume.isReadOnly) {
      setMessage("Read-only volumes cannot be set up for synchronisation.");
      return;
    }
    setSetupLabel(selectedVolume.label);
    setSetupOpen(true);
  }

  async function registerSelectedDevice(chosenRelativePath?: string) {
    const volume = selectedVolume;
    const label = setupLabel.trim();
    if (!volume || !label) return;
    setBusy(true);
    try {
      const picked =
        chosenRelativePath === undefined
          ? await window.rocksync.chooseDeviceMusicDirectory(volume.id)
          : { cancelled: false, relativePath: chosenRelativePath };
      if (picked.cancelled || picked.relativePath === undefined) {
        setMessage("Device setup cancelled; no marker was written.");
        setSetupOpen(false);
        return;
      }
      const selectedPath = picked.relativePath
        ? `${volume.mountPath.replace(/[\\/]$/, "")}/${picked.relativePath}`
        : volume.mountPath;
      if (
        !window.confirm(
          `Register “${label}” and create one RockSync marker only inside this directory?\n\n${selectedPath}`,
        )
      ) {
        setMessage("Device setup cancelled; no marker was written.");
        setSetupOpen(false);
        return;
      }
      const profile = await window.rocksync.registerDevice({
        volumeId: volume.id,
        label,
        musicRelativePath: picked.relativePath,
      });
      let scan: import("../../shared/types").ScanResult | undefined;
      try {
        scan = await window.rocksync.scanDevice(profile.id, volume.id);
      } catch {
        setDeviceScan(undefined);
      }
      setSnapshot((current) => ({
        ...current,
        deviceProfiles: [...current.deviceProfiles, profile],
        activeProfileId: profile.id,
        rules: [],
      }));
      if (scan) setDeviceScan(scan);
      setSetupOpen(false);
      setMessage(
        scan
          ? `${profile.label} registered and scanned. Its marker was written only inside the authorised music directory.`
          : `${profile.label} registered. Its marker was written only inside the authorised music directory; scan it again when the device is ready.`,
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
    const next = selectSubtree(relativePath, snapshot.rules, state, scope);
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
    const request = ++deviceRequest.current;
    setPlan(undefined);
    setSelectedVolume(volume);
    const profile = snapshot.deviceProfiles.find((item) => item.volumeId === volume.volumeIdentity);
    if (!profile) {
      setDeviceScan(undefined);
      setSnapshot((current) => ({
        ...current,
        activeProfileId: "development-device",
        rules: [],
      }));
      return;
    }
    setDeviceScan(undefined);
    setLoadingDevice(true);
    setMessage("Reading the selected device…");
    let rulesLoaded = false;
    try {
      const rules = await window.rocksync.getSelectionRules(profile.id);
      if (request !== deviceRequest.current) return;
      setSnapshot((current) => ({ ...current, activeProfileId: profile.id, rules }));
      rulesLoaded = true;
      const scan = await window.rocksync.scanDevice(profile.id, volume.id);
      if (request === deviceRequest.current) {
        setDeviceScan(scan);
        setMessage(
          profile.syncPaused
            ? "Ready to resume. Completed songs will be checked and skipped."
            : "Device ready.",
        );
      }
    } catch {
      if (request !== deviceRequest.current) return;
      setDeviceScan(undefined);
      if (!rulesLoaded) setSelectedVolume(undefined);
      setMessage(
        rulesLoaded
          ? "Could not read the device. Check the connection and select it again."
          : "Could not load the saved selection. Select the device again.",
      );
    } finally {
      if (request === deviceRequest.current) setLoadingDevice(false);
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
        enabled ? "New selections will copy automatically." : "Automatic copying switched off.",
      );
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to change automatic sync.");
    }
  }

  async function renameSelectedProfile() {
    const profile = profileForSelectedVolume();
    if (!profile) return;
    const label = window.prompt("Device profile name", profile.label)?.trim();
    if (!label || label === profile.label) return;
    try {
      const updated = await window.rocksync.renameDeviceProfile(profile.id, label);
      setSnapshot((current) => ({
        ...current,
        deviceProfiles: current.deviceProfiles.map((item) =>
          item.id === updated.id ? updated : item,
        ),
      }));
      setMessage(`Renamed device profile to ${updated.label}.`);
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to rename the device profile.");
    }
  }

  function preparePlan(nextPlan: PlanPreview) {
    setPlan(nextPlan);
    setReviewedOperationIds(
      new Set(
        nextPlan.operations
          .filter((operation) => !operation.unavailable)
          .filter(
            (operation) =>
              (operation.direction === "outbound" && operation.action === "add") ||
              (operation.action === "import" &&
                incomingStates.get(operation.relativePath) === "checked"),
          )
          .map((operation) => operation.id),
      ),
    );
  }

  async function openReview() {
    if (snapshot.recoveryJobs.length > 0) return openRecovery();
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
    setPlanning(true);
    setPlanProgress(undefined);
    setMessage("Preparing review details… checking files and free space.");
    try {
      const nextPlan = await window.rocksync.buildPlan(profile.id, selectedVolume.id);
      if (!nextPlan) {
        setMessage("Choose and scan a library before building a plan.");
        return;
      }
      preparePlan(nextPlan);
      setReviewOpen(true);
      setMessage(
        nextPlan.blocked
          ? "Plan blocked; review the reasons before any write."
          : `Plan ready: ${nextPlan.operations.length} proposed operation${nextPlan.operations.length === 1 ? "" : "s"}.`,
      );
    } catch (error: unknown) {
      setMessage(displayError(error, "Unable to build a plan."));
    } finally {
      setBusy(false);
      setPlanning(false);
    }
  }

  async function approvePlan() {
    if (!plan) return;
    setBusy(true);
    try {
      const approved = await window.rocksync.reviewPlan(plan.id, [...reviewedOperationIds]);
      setPlan({ ...approved, transferInfo: plan.transferInfo });
      setMessage("Selection approved. You can synchronise whenever you are ready.");
    } catch (error: unknown) {
      setReviewOpen(false);
      setMessage(error instanceof Error ? error.message : "Unable to approve this plan.");
    } finally {
      setBusy(false);
    }
  }

  async function executeApprovedPlan(planToExecute?: SyncPlan) {
    const executablePlan = planToExecute ?? plan;
    if (
      !executablePlan ||
      executablePlan.blocked ||
      !executablePlan.operations.some((operation) => operation.approved)
    )
      return;
    setBusy(true);
    setReviewOpen(false);
    setStoppingId(undefined);
    setManualPlanId(executablePlan.id);
    setMessage("Verifying the library and device before copying…");
    try {
      const result = await window.rocksync.executePlan(executablePlan.id);
      transfer.update();
      setManualPlanId(undefined);
      if (result.state === "paused") {
        setPaused(executablePlan.profileId, true);
        setMessage(
          `Sync stopped after ${countLabel(result.completedOperations, "item")}. Eject using your computer, then choose Resume sync next time.`,
        );
        return;
      }
      if (result.state === "completed") setPaused(executablePlan.profileId, false);
      setMessage(
        result.state === "completed"
          ? `Synchronised ${countLabel(result.completedOperations, "item")} · ${formatTransferSize(result.verifiedBytes)} copied.`
          : (result.error ?? "Synchronisation stopped safely."),
      );
      if (result.state === "completed") {
        setPlan(undefined);
        setReviewOpen(false);
        setSyncSummaryOpen(false);
        if (selectedVolume) {
          try {
            setDeviceScan(
              await window.rocksync.scanDevice(executablePlan.profileId, selectedVolume.id),
            );
          } catch {
            setDeviceScan(undefined);
          }
        }
      } else {
        await refreshRecovery();
      }
    } catch (error: unknown) {
      transfer.update();
      setManualPlanId(undefined);
      setMessage(displayError(error, "Synchronisation could not start."));
      await refreshRecovery();
    } finally {
      setPlan(undefined);
      setBusy(false);
    }
  }

  async function beginSynchronise() {
    if (snapshot.recoveryJobs.length > 0) return openRecovery();
    if (!selectedVolume) {
      setMessage("Select a device before synchronising.");
      return;
    }
    const profile = profileForSelectedVolume();
    if (!profile) {
      setMessage("Set up this device before synchronising.");
      return;
    }
    setBusy(true);
    setPlanning(true);
    setPlanProgress(undefined);
    setMessage("Preparing synchronisation… checking files and free space.");
    try {
      const nextPlan = await window.rocksync.buildPlan(profile.id, selectedVolume.id);
      if (!nextPlan) {
        setMessage("Choose and scan a music library first.");
        return;
      }
      preparePlan(nextPlan);
      if (!nextPlan.blocked && nextPlan.operations.length === 0) {
        if (profile.syncPaused) {
          await window.rocksync.finishEmptyPlan(nextPlan.id);
          setPaused(profile.id, false);
        }
        setMessage("Already up to date. Nothing needs to be copied.");
        return;
      }
      if (nextPlan.blocked || !isSafeAutomaticAddPlan(nextPlan)) {
        setReviewOpen(true);
        setMessage(
          nextPlan.blocked
            ? "RockSync needs your attention before it can synchronise."
            : "Some changes need a closer look before they can be applied.",
        );
        return;
      }
      setSyncSummaryOpen(true);
      setMessage("Ready to synchronise.");
    } catch (error: unknown) {
      setMessage(displayError(error, "Synchronisation could not start."));
    } finally {
      setBusy(false);
      setPlanning(false);
    }
  }

  async function confirmSimpleSynchronise() {
    if (!plan || plan.blocked || !isSafeAutomaticAddPlan(plan)) return;
    setBusy(true);
    try {
      const approvedPlan = await window.rocksync.reviewPlan(
        plan.id,
        plan.operations.map((operation) => operation.id),
      );
      setPlan(approvedPlan);
      setSyncSummaryOpen(false);
      setMessage("Synchronising…");
      await executeApprovedPlan(approvedPlan);
    } catch (error: unknown) {
      setMessage(displayError(error, "Synchronisation could not start."));
      setBusy(false);
    }
  }

  async function stopSync() {
    if (!activePlanId || stopping) return;
    setStoppingId(activePlanId);
    setMessage(
      transferringId
        ? "Finishing the current file. Keep the device connected…"
        : "Stopping before copying…",
    );
    try {
      await window.rocksync.stopPlan(activePlanId);
    } catch (error) {
      setStoppingId(undefined);
      setMessage(displayError(error, "Could not stop sync."));
    }
  }

  async function cancelSync() {
    if (!activePlanId) return;
    try {
      await window.rocksync.cancelPlan(activePlanId);
      setMessage("Cancellation requested; the current file will stop at the next safe boundary.");
    } catch (error: unknown) {
      setMessage(error instanceof Error ? error.message : "Unable to cancel synchronisation.");
    }
  }

  async function cancelPlanning() {
    setMessage("Stopping the file checks…");
    try {
      await window.rocksync.cancelPlanning();
    } catch (error) {
      setMessage(displayError(error, "Unable to stop the file checks."));
    }
  }

  const approved = Boolean(
    plan &&
    !plan.blocked &&
    reviewedOperationIds.size > 0 &&
    plan.operations.every(
      (operation) => Boolean(operation.approved) === reviewedOperationIds.has(operation.id),
    ),
  );
  const operationGroups = useMemo(() => {
    const groups = new Map<string, SyncPlan["operations"]>();
    for (const operation of plan?.operations ?? []) {
      const label =
        operation.direction === "outbound"
          ? "Add or update on device"
          : operation.direction === "inbound"
            ? "Import to library"
            : operation.action === "remove"
              ? "Remove from device"
              : "Adopt existing device files";
      const group = groups.get(label);
      if (group) group.push(operation);
      else groups.set(label, [operation]);
    }
    return groups;
  }, [plan]);
  const syncTransferBytes = useMemo(
    () => (plan?.operations ?? []).reduce((total, operation) => total + operation.bytes, 0n),
    [plan],
  );
  const syncTransferSongs = useMemo(
    () =>
      (plan?.operations ?? []).filter((operation) => isAudioPath(operation.relativePath)).length,
    [plan],
  );
  const transferBusy = busy || Boolean(activePlanId) || automaticSyncing || loadingDevice;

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
          <button type="button" onClick={() => void chooseLibrary()} disabled={transferBusy}>
            {snapshot.library ? "Change library" : "Choose music library"}
          </button>
          <button
            type="button"
            onClick={() => void scanLibrary()}
            disabled={transferBusy || !snapshot.library}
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
          <button type="button" onClick={() => setAboutOpen(true)}>
            About
          </button>
        </div>
      </header>

      <section
        className="workbench"
        aria-label="RockSync workbench"
        style={{ gridTemplateColumns: `${paneSplit}fr 8px ${100 - paneSplit}fr` }}
      >
        <section className="pane libraryPane" aria-labelledby="library-heading">
          <div className="paneHeader">
            <div>
              <h1 id="library-heading">Master library</h1>
              <span>
                {snapshot.scan
                  ? `${countLabel(libraryStats.songs, "song")} · ${countLabel(libraryStats.albums, "album")} · ${formatBytes(snapshot.scan.totalBytes)} · last scan ${new Date(snapshot.scan.scannedAtMs).toLocaleString()}`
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
            <label className="compactSelect">
              <span className="srOnly">Sort library</span>
              <select
                value={librarySort}
                onChange={(event) => setLibrarySort(event.target.value as "name" | "size")}
              >
                <option value="name">Name</option>
                <option value="size">Size</option>
              </select>
            </label>
            <label className="compactSelect">
              <span className="srOnly">Filter library status</span>
              <select
                value={libraryFilter}
                onChange={(event) => setLibraryFilter(event.target.value as typeof libraryFilter)}
              >
                <option value="all">All</option>
                <option value="selected">Selected</option>
                <option value="unselected">Unselected</option>
              </select>
            </label>
            <button
              type="button"
              className="librarySelectionButton"
              onClick={selectEntireLibrary}
              disabled={transferBusy || !snapshot.scan}
              title="Select every supported file in the scanned library"
            >
              Select all
            </button>
            <button
              type="button"
              className="librarySelectionButton"
              onClick={clearLibrarySelection}
              disabled={transferBusy || !snapshot.scan}
              title="Clear the library selection"
            >
              Clear
            </button>
          </div>
          {snapshot.scan ? (
            <FolderTree
              states={libraryStates}
              presence={presence}
              entries={snapshot.scan.entries}
              disabled={transferBusy}
              search={search}
              onToggle={transferBusy ? () => {} : handleToggle}
              sort={librarySort}
              statusFilter={libraryFilter}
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
        <div
          className="paneSplitter"
          role="separator"
          tabIndex={0}
          aria-label="Resize library and device panes"
          aria-valuemin={28}
          aria-valuemax={72}
          aria-valuenow={Math.round(paneSplit)}
          onMouseDown={startPaneResize}
          onKeyDown={(event) => {
            if (event.key === "ArrowLeft") setPaneSplit((current) => Math.max(28, current - 2));
            if (event.key === "ArrowRight") setPaneSplit((current) => Math.min(72, current + 2));
          }}
        />
        <section className="pane devicePaneWrap" aria-labelledby="device-heading">
          <div className="paneHeader">
            <div>
              <h1 id="device-heading">Device storage</h1>
              <span>
                {selectedVolume
                  ? `${selectedVolume.label}${deviceScan ? ` · ${countLabel(deviceStats.songs, "song")} · ${countLabel(deviceStats.albums, "album")} · ${formatBytes(deviceScan.totalBytes)} · last scan ${new Date(deviceScan.scannedAtMs).toLocaleString()}` : ""}`
                  : "Mounted volumes · read-only discovery"}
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
            <label className="compactSelect">
              <span className="srOnly">Sort device files</span>
              <select
                value={deviceSort}
                onChange={(event) => setDeviceSort(event.target.value as "name" | "size")}
              >
                <option value="name">Name</option>
                <option value="size">Size</option>
              </select>
            </label>
            <button
              type="button"
              className="sortButton"
              disabled={transferBusy}
              onClick={() => void refreshVolumes()}
            >
              Refresh
            </button>
          </div>
          <DevicePane
            selection={
              !transferBusy && snapshot.scan?.complete && deviceScan?.complete
                ? {
                    library: libraryStates,
                    incoming: incomingStates,
                    toggle: (path, state, scope, incoming) => {
                      if (incoming)
                        setImportRules((current) => selectSubtree(path, current, state, scope));
                      else handleToggle(path, state, scope);
                    },
                  }
                : undefined
            }
            busy={transferBusy}
            volumes={visibleVolumes}
            selectedId={selectedVolume?.id}
            profiles={snapshot.deviceProfiles}
            selectedProfile={profileForSelectedVolume()}
            scan={deviceScan}
            libraryEntries={snapshot.scan?.entries}
            rules={snapshot.rules}
            search={deviceSearch}
            sort={deviceSort}
            showReadOnly={showReadOnlyVolumes}
            onShowReadOnlyChange={setShowReadOnlyVolumes}
            onSelect={(volume) => void selectVolume(volume)}
            onRegister={beginDeviceSetup}
            onSetAutoSync={(enabled) => void setAutoSync(enabled)}
            onRenameProfile={() => void renameSelectedProfile()}
          />
        </section>
      </section>

      {transferringId ? (
        <TransferProgress store={transfer} />
      ) : (
        <CapacityStrip selectedBytes={selected} volume={selectedVolume} capacity={plan?.capacity} />
      )}
      <footer className="statusBar" aria-live="polite">
        <span className={`statusDot ${transferBusy ? "statusDot--busy" : ""}`} aria-hidden="true" />{" "}
        <span className="statusMessage" title={message}>
          {message}
        </span>
        {!activePlanId && <span className="statusPolicy">Library changes always ask first</span>}
        {!activePlanId && snapshot.recoveryJobs.length > 0 && (
          <button type="button" onClick={() => void openRecovery()} disabled={busy}>
            Resolve sync issue ({snapshot.recoveryJobs.length})
          </button>
        )}
        {activePlanId ? (
          <>
            <button
              type="button"
              title="Stop the current copy immediately"
              onClick={() => void cancelSync()}
            >
              Cancel
            </button>
            <button
              type="button"
              className="syncButton"
              disabled={stopping}
              onClick={() => void stopSync()}
              title="Finish this file and save your place. You can eject the device after sync stops."
            >
              {stopping
                ? "Stopping…"
                : transferringId
                  ? "Stop after this file"
                  : "Stop and resume later"}
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="reviewButton"
              disabled={transferBusy}
              onClick={() => void openReview()}
              title="See exactly what will happen before synchronising"
            >
              Review details
            </button>
            <button
              type="button"
              className="syncButton"
              disabled={transferBusy}
              onClick={() => void beginSynchronise()}
              title={
                transferBusy
                  ? "A synchronisation is already in progress"
                  : "Show a short transfer summary and synchronise"
              }
            >
              {busy
                ? "Working…"
                : automaticSyncing
                  ? "Syncing…"
                  : profileForSelectedVolume()?.syncPaused
                    ? "Resume sync"
                    : "Synchronise"}
            </button>
          </>
        )}
      </footer>
      {planning && (
        <Modal titleId="planning-title" onDismiss={() => void cancelPlanning()}>
          <section className="planningPanel">
            <h2 id="planning-title">Preparing synchronisation review</h2>
            <div className="planningProgress" role="status">
              {message}
            </div>
            <div className="planningTrack" aria-hidden="true">
              <span
                style={{
                  width:
                    planProgress && planProgress.total > 0
                      ? `${Math.min(100, (planProgress.completed / planProgress.total) * 100)}%`
                      : "8%",
                }}
              />
            </div>
            <small>
              RockSync is reading the library and device. No files will change during these checks.
            </small>
            <button type="button" onClick={() => void cancelPlanning()}>
              Cancel
            </button>
          </section>
        </Modal>
      )}
      {setupOpen && selectedVolume && (
        <Modal titleId="setup-title" onDismiss={busy ? undefined : () => setSetupOpen(false)}>
          <section className="setupPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="setup-title">Set up {selectedVolume.label}</h2>
                <span>Choose the device music folder before RockSync writes its marker.</span>
              </div>
              <button type="button" onClick={() => setSetupOpen(false)} disabled={busy}>
                Cancel
              </button>
            </header>
            <div className="setupBody">
              <label>
                Device name
                <input
                  autoFocus
                  value={setupLabel}
                  onChange={(event) => setSetupLabel(event.target.value)}
                  maxLength={100}
                  placeholder="e.g. Sansa Clip Zip"
                />
              </label>
              <p>
                RockSync will ask you to choose a directory on or below {selectedVolume.mountPath}.
                You can also use the device root. It will create only one hidden marker inside the
                authorised music directory; it will not scan or change other folders during setup.
              </p>
            </div>
            <footer className="reviewFooter">
              <span>Setup is explicit and can be cancelled before the marker is written.</span>
              <div className="setupActions">
                <button
                  type="button"
                  onClick={() => void registerSelectedDevice("")}
                  disabled={busy || !setupLabel.trim()}
                >
                  Use device root
                </button>
                <button
                  type="button"
                  className="syncButton"
                  onClick={() => void registerSelectedDevice()}
                  disabled={busy || !setupLabel.trim()}
                >
                  Choose music folder…
                </button>
              </div>
            </footer>
          </section>
        </Modal>
      )}
      {syncSummaryOpen && plan && (
        <Modal
          titleId="sync-summary-title"
          onDismiss={busy ? undefined : () => setSyncSummaryOpen(false)}
        >
          <section className="syncSummaryPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="sync-summary-title">Ready to synchronise</h2>
                <span>{selectedVolume?.label ?? "Device"}</span>
              </div>
              <button type="button" onClick={() => setSyncSummaryOpen(false)} disabled={busy}>
                Cancel
              </button>
            </header>
            <div className="syncSummaryBody">
              <div className="syncSummaryHero">
                <strong>{countLabel(syncTransferSongs, "song")}</strong>
                <span>will be copied to the device</span>
              </div>
              <div className="syncSummaryStats">
                <div>
                  <span>Transfer</span>
                  <strong>{formatTransferSize(syncTransferBytes)}</strong>
                </div>
                <div>
                  <span>Free afterwards</span>
                  <strong>
                    {plan.capacity?.projectedFreeBytes === undefined
                      ? "Unknown"
                      : formatBytes(plan.capacity.projectedFreeBytes)}
                  </strong>
                </div>
                <div>
                  <span>On device now</span>
                  <strong>
                    {countLabel(deviceStats.songs, "song")} ·{" "}
                    {countLabel(deviceStats.albums, "album")}
                  </strong>
                </div>
              </div>
              <TransferEstimate plan={plan} selected={reviewedOperationIds} />
              <p>
                {plan.operations.some((op) => op.method === "direct")
                  ? "New songs appear on the player while copying. Use Stop after this file before ejecting to avoid leaving an unfinished song."
                  : "Only missing files will be copied. Your library stays unchanged."}
              </p>
            </div>
            <footer className="reviewFooter">
              <button
                type="button"
                onClick={() => {
                  setSyncSummaryOpen(false);
                  setReviewOpen(true);
                }}
                disabled={busy}
              >
                Review details
              </button>
              <button
                type="button"
                className="syncButton"
                onClick={() => void confirmSimpleSynchronise()}
                disabled={transferBusy}
              >
                Synchronise now
              </button>
            </footer>
          </section>
        </Modal>
      )}
      {reviewOpen && plan && (
        <Modal titleId="review-title" onDismiss={() => setReviewOpen(false)}>
          <section className="reviewPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="review-title">Review sync details</h2>
                <span>
                  {plan.operations.length} item{plan.operations.length === 1 ? "" : "s"} need your
                  decision
                </span>
              </div>
              <button type="button" onClick={() => setReviewOpen(false)} aria-label="Close review">
                Close
              </button>
            </header>
            <div className="reviewList">
              {plan.blocked && (
                <div className="planBlock">
                  <strong>RockSync needs attention</strong>
                  {plan.blockReasons.map((reason) => (
                    <span key={reason}>{reason}</span>
                  ))}
                </div>
              )}
              {plan.operations.length === 0 ? (
                <div className="emptyState compact">
                  <strong>No changes proposed</strong>
                  <span>Existing unmanaged content is retained; no master files are deleted.</span>
                </div>
              ) : (
                [...operationGroups.entries()].map(([group, operations]) => (
                  <div className="reviewGroup" key={group}>
                    <h3>
                      {group} <span>{operations.length}</span>
                    </h3>
                    {operations.map((operation) => (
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
                          disabled={busy || plan.blocked || approved || !!operation.unavailable}
                        />
                        <span className="operationType">
                          {
                            {
                              add: "Add to device",
                              update: "Replace on device",
                              restore: "Restore to device",
                              import: "Import to library",
                              remove: "Remove from device",
                              adopt: "Adopt",
                            }[operation.action]
                          }
                        </span>
                        <span className="operationPath">
                          {operation.relativePath}
                          <small>{operation.unavailable ?? operation.reason}</small>
                        </span>
                        <span className="operationBytes">{formatBytes(operation.bytes)}</span>
                        {approved && operation.approved && (
                          <span className="operationApproved">Approved</span>
                        )}
                      </label>
                    ))}
                  </div>
                ))
              )}
            </div>
            <footer className="reviewFooter">
              <span>
                {plan.blocked ? (
                  "Resolve the issue above before synchronising."
                ) : reviewedOperationIds.size ? (
                  <TransferEstimate plan={plan} selected={reviewedOperationIds} />
                ) : (
                  "Choose the items you want RockSync to apply."
                )}
              </span>
              <button
                type="button"
                onClick={() => void approvePlan()}
                disabled={busy || plan.blocked || !reviewedOperationIds.size || approved}
              >
                Continue with selected
              </button>
              <button
                type="button"
                className="syncButton"
                onClick={() => void executeApprovedPlan()}
                disabled={transferBusy || !approved}
              >
                Synchronise selected
              </button>
            </footer>
          </section>
        </Modal>
      )}
      {recoveryOpen && (
        <RecoveryCenter
          details={recoveryDetails}
          busy={busy}
          loading={recoveryLoading}
          loadError={recoveryError}
          onRetry={() => void openRecovery()}
          statusMessage={recoveryMessage}
          onClose={() => {
            setRecoveryMessage("");
            setRecoveryOpen(false);
          }}
          onRestore={(jobId, operationId) => void restoreRecovery(jobId, operationId)}
          onCleanup={(jobId, operationId) => void cleanupRecovery(jobId, operationId)}
          onCleanupAll={() => void cleanupAllRecovery()}
          onExport={(jobId) => void exportRecoveryLog(jobId)}
        />
      )}
      {aboutOpen && (
        <Modal titleId="about-title" onDismiss={() => setAboutOpen(false)}>
          <section className="aboutPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="about-title">About RockSync</h2>
                <span>Independent music library synchronisation for Rockbox devices</span>
              </div>
              <button type="button" onClick={() => setAboutOpen(false)} aria-label="Close About">
                Close
              </button>
            </header>
            <div className="aboutBody">
              <img className="aboutWordmark" src={brandWordmarkUrl} alt="RockSync" />
              <p>
                RockSync is independent, open-source software. It does not represent Rockbox or any
                device manufacturer.
              </p>
              <p>Version 0.1.0-alpha.0 · GPL-3.0-or-later · source-only pre-alpha</p>
              <p>
                RockSync asks for confirmation before copying. Imports, updates and removals show
                extra details before they can be applied.
              </p>
            </div>
          </section>
        </Modal>
      )}
    </main>
  );
}
