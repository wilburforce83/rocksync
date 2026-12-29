import Playlists from "./Playlists";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { FolderPresence } from "../folder-presence";
import FileBrowser from "../components/FileBrowser";
import Icon from "../components/Icon";
import PaneHeader from "../components/PaneHeader";
import Splitter from "../components/Splitter";
import CapacityStrip from "../components/CapacityStrip";
import TransferProgress, {
  createProgressStore,
  formatTransferSize,
  TransferEstimate,
} from "../components/TransferProgress";
import ReviewList from "../components/ReviewList";
import CheckReport, { checkSummary, hashDetails } from "../components/CheckReport";
import { initialReviewSelection, setReviewSelection } from "../review-selection";
import Modal from "../components/Modal";
import AlbumOrganiser, { type AlbumTarget } from "../components/AlbumOrganiser";
import TagInspector, { tagWarnings } from "../components/TagInspector";
import type { TagReport } from "../../shared/metadata";
import HelpPanel from "../components/HelpPanel";
import RecoveryCenter from "../components/RecoveryCenter";
import { isSafeAutomaticAddPlan } from "../../domain/autosync";
import { getCollectionStats, isAudioPath } from "../../domain/library-stats";
import { selectFiles, selectSubtree, selectionStates } from "../../domain/selection";
import { formatBytes } from "../../domain/capacity";
import { getVisibleVolumes } from "../device-view";
import type {
  AppSnapshot,
  MountedVolume,
  PlanProgress,
  SelectionRule,
  ScanResult,
  SyncPlan,
  PlanPreview,
  PlanMode,
} from "../../shared/types";
import brandIconUrl from "../../../assets/branding/app-icon.png";
import { version } from "../../../package.json";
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
  return `${count.toLocaleString()} ${count === 1 ? singular : `${singular}s`}`;
}

function displayError(error: unknown, fallback: string): string {
  const raw = error instanceof Error ? error.message : fallback;
  return raw.replace(/^Error invoking remote method '[^']+':\s*Error:\s*/, "").trim() || fallback;
}

function describePlanProgress(progress: PlanProgress): string {
  if (progress.phase === "scanning-device") return "Reading file details…";
  const phase =
    progress.phase === "hashing-device" ? "Comparing files · Device" : "Comparing files · Library";
  return `${phase} · ${progress.completed}/${progress.total}${progress.relativePath ? ` · ${progress.relativePath}` : ""}`;
}

export default function App() {
  const [music, showMusic] = useState(false);
  const [located, locate] = useState("");
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [tagScope, setTagScope] = useState<string>();
  const [tagReport, saveTagReport] = useState<TagReport>();
  const tagResults =
    tagReport?.generationId === snapshot.scan?.generationId ? tagReport : undefined;
  const warnings = useMemo(() => tagWarnings(tagResults), [tagResults]);
  const [organising, setOrganising] = useState<AlbumTarget>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const [selectedVolume, setSelectedVolume] = useState<MountedVolume>();
  const [showReadOnlyVolumes, setShowReadOnlyVolumes] = useState(false);
  const deviceRequest = useRef(0);
  const [loadingDevice, setLoadingDevice] = useState(false);
  const [removals, setRemovals] = useState<Set<string>>();
  const [importRules, setImportRules] = useState<SelectionRule[]>([]);
  const [deviceScan, setDeviceScan] = useState<ScanResult>();
  const [preview, setPreview] = useState<{ source: FolderPresence; scan: ScanResult }>();
  const [{ message, tone }, setStatus] = useState<{
    message: string;
    tone: "normal" | "failed" | "success" | "warning";
  }>({ message: "Ready", tone: "normal" });
  const setMessage = useCallback(
    (message: string, tone: "normal" | "failed" | "success" | "warning" = "normal") =>
      setStatus({ message, tone }),
    [],
  );
  const [theme, setTheme] = useState<"light" | "dark">(() =>
    localStorage.getItem("rocksync.theme") === "light" ? "light" : "dark",
  );
  const [busy, setBusy] = useState(false);
  const [autoChecking, setAutoChecking] = useState(false);
  const [automaticSyncing, setAutomaticSyncing] = useState(false);
  const [planning, setPlanning] = useState(false);
  const [planProgress, setPlanProgress] = useState<PlanProgress>();
  const [plan, setPlan] = useState<PlanPreview>();
  const [reviewOpen, setReviewOpen] = useState(false);
  const [syncSummaryOpen, setSyncSummaryOpen] = useState(false);
  const [reviewError, setReviewError] = useState("");
  const [reviewApproval, setReviewApproval] = useState<string>();
  const [reviewedOperationIds, setReviewedOperationIds] = useState<Set<string>>(new Set());
  const [transfer] = useState(() => createProgressStore());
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
  const [setupError, setSetupError] = useState("");
  const [setupLabel, setSetupLabel] = useState("");

  useEffect(() => {
    void window.rocksync
      .getSnapshot()
      .then(async (initial) => {
        if (initial.refreshing) {
          setSnapshot(initial);
          setMessage(initial.library ? "Refreshing library file details…" : "Finding devices…");
        }
        const next = initial.refreshing ? await window.rocksync.getSnapshot(true) : initial;
        // A player may have been chosen while the cached tree was visible.
        setSnapshot((current) =>
          initial.refreshing && current.activeProfileId !== initial.activeProfileId
            ? { ...next, activeProfileId: current.activeProfileId, rules: current.rules }
            : next,
        );
        if (next.recoveryJobs.length > 0) {
          setMessage("Review the interrupted sync before continuing.", "warning");
        } else if (next.library && !next.scan?.complete) {
          setMessage(
            "Library unavailable or incomplete. Check the drive and choose Scan.",
            "warning",
          );
        } else if (!next.scan) setMessage("Choose a library to get started.");
        else
          setMessage(
            `Last scan: ${next.scan.fileCount} tracks, ${formatBytes(next.scan.totalBytes)}.`,
          );
      })
      .catch((error: unknown) => {
        setSnapshot(EMPTY_SNAPSHOT);
        setMessage(displayError(error, "Unable to load local state."), "failed");
      });
    const volumeTimer = window.setInterval(() => void refreshVolumes(false), 5000);
    return () => {
      window.clearInterval(volumeTimer);
    };
  }, []);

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

  // Recovery listings are local. Recheck device availability if discovery
  // finished while the journal was open.
  const refreshingAtOpen = useRef(false);
  useEffect(() => {
    if (!snapshot.refreshing && recoveryOpen && refreshingAtOpen.current) {
      refreshingAtOpen.current = false;
      void refreshRecovery();
    }
  }, [recoveryOpen, snapshot.refreshing, refreshRecovery]);

  async function openRecovery() {
    refreshingAtOpen.current = Boolean(snapshot.refreshing);
    setRecoveryOpen(true);
    setRecoveryLoading(true);
    setRecoveryMessage("");
    await refreshRecovery();
  }

  async function refreshRestoredDevice(jobId: string) {
    const job = recoveryDetails.find((detail) => detail.job.jobId === jobId)?.job;
    if (!job || !selectedVolume || profileForSelectedVolume()?.id !== job.profileId) return;
    const request = deviceRequest.current;
    setRecoveryMessage("Refreshing restored files…");
    try {
      const scan = await window.rocksync.scanDevice(job.profileId, selectedVolume.id);
      if (deviceRequest.current === request) setDeviceScan(scan);
    } catch {
      if (deviceRequest.current === request) setDeviceScan(undefined);
    }
  }

  async function restoreRecovery(jobId: string, operationId: string) {
    setBusy(true);
    setRecoveryMessage("Restoring the verified file…");
    try {
      await window.rocksync.restoreRecovery(jobId, operationId);
      await refreshRestoredDevice(jobId);
      const refreshed = await refreshRecovery();
      if (refreshed)
        setRecoveryMessage("File restored. Clean up the recovery data when you are ready.");
    } catch (error: unknown) {
      setRecoveryMessage(error instanceof Error ? error.message : "Recovery restore was blocked.");
    } finally {
      setBusy(false);
    }
  }

  async function restoreAllBackups(jobId: string, operationIds: string[]) {
    setBusy(true);
    setRecoveryMessage("");
    try {
      const result = await window.rocksync.restoreAllBackups(jobId, operationIds);
      if (result.restored) await refreshRestoredDevice(jobId);
      await refreshRecovery();
      const summary = `${countLabel(result.restored, "backup")} restored or already in place. `;
      setRecoveryMessage(
        summary +
          (result.stopped ??
            (result.skipped.length
              ? `${result.skipped.length} skipped. Check the files listed before cleaning up.`
              : "Backups kept. Use Clean up all when ready.")),
      );
      return result;
    } catch (error: unknown) {
      await refreshRecovery();
      setRecoveryMessage(displayError(error, "Could not restore the backups."));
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
        setMessage("Recovery complete.", "success");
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
  const libraryFiles = useMemo(
    () =>
      snapshot.scan?.complete
        ? new Set(snapshot.scan.entries.filter((e) => e.kind === "file").map((e) => e.relativePath))
        : undefined,
    [snapshot.scan],
  );
  const incomingStates = useMemo(
    () =>
      selectionStates(
        deviceScan?.entries.filter(
          (entry) => entry.kind === "file" && libraryFiles && !libraryFiles.has(entry.relativePath),
        ) ?? [],
        importRules,
      ),
    [deviceScan, libraryFiles, importRules],
  );
  useEffect(() => {
    setImportRules([]);
    setRemovals(undefined);
  }, [deviceScan, snapshot.scan]);
  const displayedProfile = profileForSelectedVolume()?.id;
  const presence = useMemo(
    () =>
      displayedProfile && snapshot.scan?.complete && deviceScan?.complete
        ? new FolderPresence(snapshot.scan, deviceScan)
        : undefined,
    [displayedProfile, snapshot.scan, deviceScan],
  );
  const displayedScan = preview && preview.source === presence ? preview.scan : deviceScan;
  useEffect(() => {
    if (!presence) return;
    // Batch committed changes so browsing stays live without rescanning the player
    // or rebuilding the tree for every file or stream progress notification.
    let timer: number | undefined;
    const publish = () => {
      timer = undefined;
      setPreview({ source: presence, scan: presence.snapshot() });
    };
    const unsubscribe = transfer.subscribe(() => {
      const progress = transfer.read();
      if (!progress) {
        window.clearTimeout(timer);
        timer = undefined;
        setPreview(undefined);
        const next = presence.snapshot();
        setDeviceScan((current) => (current === deviceScan ? next : current));
      } else if (progress.profileId === displayedProfile && progress.changes?.length) {
        presence.apply(progress.changes);
        timer ??= window.setTimeout(publish, 2000);
      }
    });
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, [presence, deviceScan, displayedProfile, transfer]);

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
      window.rocksync.onAutomaticInventory(
        ({ profileId, volumeId, volumes, scan, library, rules, manual }) => {
          if (
            snapshot.library?.rootPath !== library.root ||
            (!manual && (removals || importRules.length))
          )
            return;
          const visible = getVisibleVolumes(volumes, library.root, showReadOnlyVolumes);
          const volume = visible.find((item) => item.id === volumeId);
          const registered = snapshot.deviceProfiles.filter((profile) =>
            visible.some((item) => item.volumeIdentity && profile.volumeId === item.volumeIdentity),
          );
          const showPlayer =
            volume &&
            (selectedVolume
              ? selectedVolume.id === volumeId &&
                selectedVolume.volumeIdentity === volume.volumeIdentity
              : registered.length === 1 && registered[0].id === profileId);
          setSnapshot((current) => ({
            ...current,
            volumes,
            scan: current.scan?.generationId === library.generationId ? current.scan : library,
            ...(showPlayer ? { activeProfileId: profileId, rules } : {}),
          }));
          if (showPlayer) {
            ++deviceRequest.current;
            setLoadingDevice(false);
            setSelectedVolume(volume);
            setDeviceScan(scan);
          }
        },
      ),
    [
      snapshot.library,
      snapshot.deviceProfiles,
      selectedVolume,
      showReadOnlyVolumes,
      removals,
      importRules,
    ],
  );

  useEffect(
    () =>
      window.rocksync.onAutomaticSyncStatus((status) => {
        setMessage(
          status.message,
          status.state === "failed" || status.state === "blocked"
            ? "failed"
            : status.state === "completed"
              ? "success"
              : status.state === "paused"
                ? "warning"
                : "normal",
        );
        setAutoPlanId(status.state === "syncing" ? status.planId : undefined);
        setAutoChecking(status.state === "checking");
        setAutomaticSyncing(status.state === "syncing");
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
    void window.rocksync
      .setAppearance(theme)
      .catch(() => setMessage("Could not update the window appearance.", "warning"));
    localStorage.setItem("rocksync.theme", theme);
  }, [theme]);

  const libraryStats = useMemo(
    () => getCollectionStats(snapshot.scan?.entries ?? []),
    [snapshot.scan?.entries],
  );
  const deviceStats = useMemo(
    () => getCollectionStats(displayedScan?.entries ?? []),
    [displayedScan],
  );

  const visibleVolumes = useMemo(
    () => getVisibleVolumes(snapshot.volumes, snapshot.library?.rootPath, showReadOnlyVolumes),
    [snapshot.volumes, snapshot.library?.rootPath, showReadOnlyVolumes],
  );

  useEffect(() => {
    if (!selectedVolume) {
      setPlan(undefined);
      setSetupOpen(false);
      ++deviceRequest.current;
      setLoadingDevice(false);
      setDeviceScan(undefined);
      return;
    }
    if (
      !visibleVolumes.some(
        (volume) =>
          volume.id === selectedVolume.id &&
          volume.volumeIdentity === selectedVolume.volumeIdentity,
      )
    ) {
      setSelectedVolume(undefined);
      setDeviceScan(undefined);
      setReviewOpen(false);
      setSyncSummaryOpen(false);
      const samePath = snapshot.volumes.find((item) => item.mountPath === selectedVolume.mountPath);
      setMessage(
        samePath?.isReadOnly
          ? "The selected device is read-only."
          : samePath && samePath.identityConfidence !== "high"
            ? "Could not verify the device ID. Refresh devices to try again."
            : "The selected device is unavailable or hidden. Check the device list.",
        "warning",
      );
    }
  }, [selectedVolume, visibleVolumes, snapshot.volumes]);

  async function refreshVolumes(refresh = true) {
    try {
      const volumes = await window.rocksync.listVolumes(refresh);
      setSnapshot((current) => ({ ...current, volumes }));
      setSelectedVolume((current) => {
        if (!current) return undefined;
        return (
          volumes.find(
            (volume) =>
              volume.id === current.id && volume.volumeIdentity === current.volumeIdentity,
          ) ?? current
        );
      });
    } catch {
      setMessage("Mounted-volume discovery is unavailable on this host.", "failed");
    }
  }

  async function refreshDevices() {
    setMessage("Refreshing devices…");
    setBusy(true);
    try {
      const volumes = await window.rocksync.listVolumes(true);
      setSnapshot((current) => ({ ...current, volumes }));
      const match = volumes.find(
        (item) =>
          item.id === selectedVolume?.id && item.volumeIdentity === selectedVolume?.volumeIdentity,
      );
      if (selectedVolume && match && profileForSelectedVolume()) await selectVolume(match);
      else setMessage("Device list refreshed.");
    } catch (error) {
      setMessage(displayError(error, "Unable to refresh devices."), "failed");
    } finally {
      setBusy(false);
    }
  }

  async function chooseLibrary() {
    setBusy(true);
    try {
      const result = await window.rocksync.chooseLibrary();
      if (!result.cancelled && result.library) {
        setPlan(undefined);
        const { pendingAlbums } = await window.rocksync.getSnapshot();
        setSnapshot((current) => ({
          ...current,
          library: result.library,
          scan: result.scan,
          pendingAlbums,
        }));
        setMessage(
          result.scan?.complete
            ? `Scanned ${result.scan.fileCount} tracks in ${result.scan.folderCount} folders.`
            : "Scan completed with inaccessible paths; affected operations remain blocked.",
        );
      }
    } catch (error: unknown) {
      setMessage(displayError(error, "Unable to choose that library."), "failed");
    } finally {
      setBusy(false);
    }
  }

  async function scanLibrary() {
    setMessage("Scanning library…");
    setPlan(undefined);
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
      const fresh = await window.rocksync.getSnapshot().catch(() => undefined);
      if (fresh && !fresh.scan) setSnapshot((current) => ({ ...current, scan: undefined }));
      setMessage(displayError(error, "The library scan failed."), "failed");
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
      setMessage("Selection saved.");
    } catch (error: unknown) {
      setSnapshot((current) =>
        current.activeProfileId === profileId && current.rules === nextRules
          ? { ...current, rules: previous }
          : current,
      );
      setMessage(displayError(error, "Unable to save selection."), "failed");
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
    setSetupError("");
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
          ? `${profile.label} registered and scanned.`
          : `${profile.label} registered. Refresh the device to try scanning again.`,
      );
    } catch (error: unknown) {
      setSetupError(displayError(error, "Unable to register that device."));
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
    return selectedVolume?.volumeIdentity
      ? snapshot.deviceProfiles.find(
          (profile) => profile.volumeId === selectedVolume.volumeIdentity,
        )
      : undefined;
  }

  async function selectVolume(volume: MountedVolume) {
    const request = ++deviceRequest.current;
    setPlan(undefined);
    setSelectedVolume(volume);
    const profile =
      volume.volumeIdentity &&
      snapshot.deviceProfiles.find((item) => item.volumeId === volume.volumeIdentity);
    if (!profile) {
      setDeviceScan(undefined);
      setMessage(volume.isReadOnly ? "Read-only volume." : "Set up this device to synchronise.");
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
        "failed",
      );
    } finally {
      if (request === deviceRequest.current) setLoadingDevice(false);
    }
  }

  async function setAutoSync(enabled: boolean) {
    const profile = profileForSelectedVolume();
    if (!profile) return;
    try {
      setSettingsError("");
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
      setSettingsError(displayError(error, "Unable to change automatic sync."));
    }
  }

  async function renameSelectedProfile() {
    const profile = profileForSelectedVolume();
    if (!profile) return;
    const label = profileName.trim();
    if (!label || label === profile.label) return;
    try {
      setSettingsError("");
      const updated = await window.rocksync.renameDeviceProfile(profile.id, label);
      setSnapshot((current) => ({
        ...current,
        deviceProfiles: current.deviceProfiles.map((item) =>
          item.id === updated.id ? updated : item,
        ),
      }));
      setMessage(`Renamed device profile to ${updated.label}.`);
    } catch (error: unknown) {
      setSettingsError(displayError(error, "Unable to rename the device profile."));
    }
  }

  function preparePlan(nextPlan: PlanPreview) {
    setPlan(nextPlan);
    setReviewError("");
    setReviewApproval(undefined);
    setReviewedOperationIds(initialReviewSelection(nextPlan, incomingStates));
  }

  async function openReview(
    removalPaths?: string[],
    mode: PlanMode = removalPaths ? "full" : "review",
  ) {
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
    setMessage(
      mode === "full" && !removalPaths
        ? "Verifying all library and device files…"
        : "Checking file details and free space…",
    );
    try {
      const nextPlan = await window.rocksync.buildPlan(
        profile.id,
        selectedVolume.id,
        removalPaths,
        mode,
      );
      if (!nextPlan) {
        setMessage("Choose and scan a library before building a plan.");
        return;
      }
      preparePlan(nextPlan);
      setReviewOpen(true);
      setMessage(
        nextPlan.blocked
          ? "Sync blocked. Review the changes."
          : `Plan ready: ${nextPlan.operations.length} proposed operation${nextPlan.operations.length === 1 ? "" : "s"}.`,
        nextPlan.blocked ? "failed" : "normal",
      );
    } catch (error: unknown) {
      setMessage(displayError(error, "Unable to build a plan."), "failed");
    } finally {
      setBusy(false);
      setPlanning(false);
    }
  }

  async function approvePlan() {
    if (!plan || plan.blocked || !reviewedOperationIds.size) return;
    setReviewError("");
    setBusy(true);
    try {
      const approved = await window.rocksync.reviewPlan(plan.id, [...reviewedOperationIds]);
      setPlan({ ...approved, transferInfo: plan.transferInfo, checks: plan.checks });
      setReviewApproval(approved.immutableHash);
      setMessage("Selection approved.");
    } catch (error: unknown) {
      setReviewError(displayError(error, "Unable to approve this plan."));
    } finally {
      setBusy(false);
    }
  }

  const removalReview =
    !!plan?.operations.length &&
    plan.operations.every((op) => op.action === "remove" && op.removeAndExclude);
  async function confirmRemoval() {
    if (!plan || !removalReview || plan.blocked || !reviewedOperationIds.size) return;
    setBusy(true);
    try {
      const approved = await window.rocksync.reviewPlan(plan.id, [...reviewedOperationIds]);
      await executeApprovedPlan(approved);
    } catch (error) {
      setReviewError(displayError(error, "Removal could not start."));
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
    const reclaiming = executablePlan.operations.some((op) => op.removeAndExclude && op.approved);
    if (reclaiming) setRemovals(undefined);
    setMessage(
      reclaiming
        ? "Checking selected originals before removal…"
        : "Starting the approved transfer…",
    );
    try {
      const result = await window.rocksync.executePlan(executablePlan.id);
      transfer.update();
      setManualPlanId(undefined);
      if (result.state === "paused") {
        setPaused(executablePlan.profileId, true);
        setMessage(
          reclaiming
            ? `Stopped after removing ${countLabel(result.completedOperations, "file")}. Select remaining copies again to continue.`
            : `Sync stopped after ${countLabel(result.completedOperations, "item")}. Eject using your computer, then choose Resume sync next time.`,
        );
        return;
      }
      if (result.state === "completed" && !reclaiming) setPaused(executablePlan.profileId, false);
      setMessage(
        result.state === "completed"
          ? reclaiming
            ? `Removed ${countLabel(result.completedOperations, "file")} from the device. Library originals kept.`
            : `Synchronised ${countLabel(result.completedOperations, "item")} · ${formatTransferSize(result.verifiedBytes)} copied.`
          : (result.error ?? "Synchronisation stopped safely."),
        result.state === "completed" ? "success" : "failed",
      );
      if (result.state === "completed") {
        setPlan(undefined);
        setReviewOpen(false);
        setSyncSummaryOpen(false);
        if (selectedVolume && !reclaiming) {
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
      setMessage(displayError(error, "Synchronisation could not start."), "failed");
      await refreshRecovery();
    } finally {
      if (reclaiming && selectedVolume) {
        // A stopped batch may have committed only some of its exclusions.
        const profileId = executablePlan.profileId;
        const request = deviceRequest.current;
        try {
          const rules = await window.rocksync.getSelectionRules(profileId);
          setSnapshot((current) =>
            current.activeProfileId === profileId ? { ...current, rules } : current,
          );
          const scan = await window.rocksync.scanDevice(profileId, selectedVolume.id);
          if (deviceRequest.current === request) setDeviceScan(scan);
        } catch {
          if (deviceRequest.current === request) {
            setDeviceScan(undefined);
            setMessage("Refresh the device to check the removal results.", "warning");
          }
        }
        await refreshVolumes(true);
      }
      setPlan(undefined);
      setBusy(false);
    }
  }

  async function beginSynchronise(mode: PlanMode = "review") {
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
    setMessage(
      `Preparing ${mode === "playlist" ? "playlist " : ""}synchronisation… checking files and free space.`,
    );
    try {
      const nextPlan = await window.rocksync.buildPlan(
        profile.id,
        selectedVolume.id,
        undefined,
        mode,
      );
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
        const detail = nextPlan.checks ? " " + checkSummary(nextPlan.checks) : "";
        setMessage(
          (mode === "playlist" ? "No playlist changes." : "No changes proposed.") + detail,
          "success",
        );
        return;
      }
      if (nextPlan.blocked || !isSafeAutomaticAddPlan(nextPlan)) {
        setReviewOpen(true);
        setMessage(
          nextPlan.blocked
            ? "Sync blocked. Review the changes."
            : "Review changes before synchronising.",
          nextPlan.blocked ? "failed" : "warning",
        );
        return;
      }
      setSyncSummaryOpen(true);
      setMessage("Ready to synchronise.");
    } catch (error: unknown) {
      setMessage(displayError(error, "Synchronisation could not start."), "failed");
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
      setSyncSummaryOpen(false);
      setMessage(displayError(error, "Synchronisation could not start."), "failed");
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
      setMessage(displayError(error, "Could not stop sync."), "failed");
    }
  }

  async function cancelSync() {
    if (!activePlanId) return;
    try {
      await window.rocksync.cancelPlan(activePlanId);
      setMessage("Cancellation requested; the current file will stop at the next safe boundary.");
    } catch (error: unknown) {
      setMessage(displayError(error, "Unable to cancel synchronisation."), "failed");
    }
  }

  async function cancelPlanning() {
    setMessage("Stopping the file checks…");
    try {
      await window.rocksync.cancelPlanning();
    } catch (error) {
      setMessage(displayError(error, "Unable to stop the file checks."), "failed");
    }
  }

  const approved = Boolean(
    plan &&
    reviewApproval === plan.immutableHash &&
    !plan.blocked &&
    reviewedOperationIds.size > 0 &&
    plan.operations.every(
      (operation) => Boolean(operation.approved) === reviewedOperationIds.has(operation.id),
    ),
  );
  const syncTransferBytes = useMemo(
    () => (plan?.operations ?? []).reduce((total, operation) => total + operation.bytes, 0n),
    [plan],
  );
  const syncTransferSongs = useMemo(
    () =>
      (plan?.operations ?? []).filter((operation) => isAudioPath(operation.relativePath)).length,
    [plan],
  );
  const deviceBusy = busy || Boolean(activePlanId) || automaticSyncing || loadingDevice;
  const recoveryBusy = deviceBusy || autoChecking;
  const transferBusy = recoveryBusy || Boolean(snapshot.refreshing);

  const profile = profileForSelectedVolume();
  const selection = useMemo(() => {
    let count = 0,
      bytes = 0n;
    for (const entry of snapshot.scan?.entries ?? []) {
      if (entry.kind === "file" && libraryStates.get(entry.relativePath) === "checked") {
        count++;
        bytes += entry.bytes;
      }
    }
    return { count, bytes };
  }, [snapshot.scan, libraryStates]);
  const [playlistRevision, revise] = useState(0);
  const [assigned, setAssigned] = useState<Set<string>>();
  useEffect(() => {
    let live = true;
    setAssigned(undefined);
    if (profile && snapshot.scan)
      void window.rocksync.assignedTracks(profile.id).then(
        (paths) => {
          if (live) setAssigned(new Set(paths));
        },
        () => {
          if (live) setMessage("Review changes to check playlist storage.", "warning");
        },
      );
    return () => {
      live = false;
    };
  }, [profile?.id, snapshot.scan, playlistRevision, setMessage]);
  const selected = useMemo(
    () => presence?.missingBytes(libraryStates, assigned) ?? selection.bytes,
    [presence, libraryStates, selection, assigned],
  );
  const needsRecovery = snapshot.recoveryJobs.length > 0;
  const pendingAlbums = profile ? (snapshot.pendingAlbums?.[profile.id] ?? 0) : 0;
  function reviewAlbums() {
    if (profile && selectedVolume)
      setOrganising({
        label: profile.label,
        scope: { profileId: profile.id, volumeId: selectedVolume.id },
      });
  }
  async function refreshAlbums(result: import("../../shared/organise").AlbumResult) {
    setPlan(undefined);
    setReviewApproval(undefined);
    setReviewedOperationIds(new Set());
    const fresh = await window.rocksync.getSnapshot(true);
    const activeProfileId = snapshot.activeProfileId;
    const rules = await window.rocksync.getSelectionRules(activeProfileId);
    setSnapshot({ ...fresh, activeProfileId, rules });
    if (
      organising?.scope &&
      selectedVolume &&
      fresh.volumes.some(
        (v) => v.id === selectedVolume.id && v.volumeIdentity === selectedVolume.volumeIdentity,
      )
    )
      await selectVolume(selectedVolume);
    const pending = profile && fresh.pendingAlbums?.[profile.id];
    setMessage(
      result.stopped ||
        countLabel(result.completed, "album") +
          " processed." +
          (pending ? " Review folder moves on " + profile.label + "." : ""),
      result.stopped ? "warning" : "success",
    );
  }
  const unavailable = !snapshot.library
    ? "Choose a library first"
    : !snapshot.scan?.complete
      ? "Scan the library first"
      : !selectedVolume
        ? "Choose a device first"
        : selectedVolume.isReadOnly
          ? "This device is read-only"
          : !profile
            ? "Set up the device first"
            : "";
  const actionDisabled = needsRecovery ? recoveryBusy : transferBusy || !!removals || !!unavailable;
  const editingDisabled =
    transferBusy || (!!selectedVolume && (!profile || selectedVolume.isReadOnly));
  const savedProfile = snapshot.deviceProfiles.find((item) => item.id === snapshot.activeProfileId);
  const lastPane = useRef<"library" | "device">("library");

  useEffect(() => {
    function command(action: import("../../shared/ipc").WindowCommand) {
      if (document.querySelector("dialog[open]")) return;
      if (action === "workbench" || action === "playlists") {
        showMusic(action === "playlists");
        locate("");
        return;
      }
      if (action === "find" && document.querySelector(".playlists")) {
        document.querySelector<HTMLInputElement>(".playlists input[type=search]")?.select();
        return;
      }
      const pane = (side: string) =>
        document.querySelector<HTMLElement>(
          side === "library" ? ".libraryPane" : ".devicePaneWrap",
        );
      if (action === "find") {
        const field = pane(lastPane.current)?.querySelector(
          "input[type=search]",
        ) as HTMLInputElement | null;
        if (field) {
          field.focus();
          field.select();
        } else
          document
            .querySelector<HTMLElement>(
              lastPane.current === "device" ? ".volumeSelector" : "[data-command=library]",
            )
            ?.focus();
      } else if (action === "switch") {
        if (document.querySelector(".playlists"))
          lastPane.current = document.activeElement?.closest(".libraryPane") ? "library" : "device";
        lastPane.current = lastPane.current === "device" ? "library" : "device";
        const target = pane(lastPane.current);
        const list =
          target?.querySelector<HTMLElement>(".folderTree,.trackTable") ??
          target?.querySelector<HTMLElement>("button:enabled");
        if (list) list.focus();
        else command("find");
      } else if (action === "centre") {
        document
          .querySelector(".paneSplitter")
          ?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      } else if (action === "about") setAboutOpen(true);
      else if (action === "help") setHelpOpen(true);
      else if (action === "shortcuts") setShortcutsOpen(true);
      else document.querySelector<HTMLButtonElement>('[data-command="' + action + '"]')?.click();
    }
    const unsubscribe = window.rocksync.onCommand(command);
    function keydown(event: KeyboardEvent) {
      if (event.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (event.key === "F6") command("switch");
      else if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "f") command("find");
      else return;
      event.preventDefault();
    }
    window.addEventListener("keydown", keydown);
    return () => {
      unsubscribe();
      window.removeEventListener("keydown", keydown);
    };
  }, []);

  return (
    <main className="appShell">
      <header className="appToolbar" aria-label="Application controls">
        <button
          className="workspaceSwitch"
          data-command={music ? "workbench" : "playlists"}
          onClick={() => {
            showMusic(!music);
            locate("");
          }}
        >
          {music ? "Synchronisation" : "Playlists"}
        </button>
        <div className="toolbarActions">
          <button
            type="button"
            data-command="library"
            onClick={() => void chooseLibrary()}
            disabled={transferBusy}
            title={snapshot.library ? "Change library…" : "Choose music library…"}
          >
            <Icon name="open" />
            <span>{snapshot.library ? "Change library…" : "Open library…"}</span>
          </button>
          <button
            type="button"
            data-command="scan"
            onClick={() => void scanLibrary()}
            disabled={transferBusy || !snapshot.library}
            title={snapshot.library ? "Scan library" : "Choose a library first"}
          >
            <Icon name="scan" />
            Scan
          </button>
          <button
            type="button"
            data-command="organise"
            title={
              needsRecovery
                ? "Resolve the interrupted sync first"
                : importRules.length || removals
                  ? "Finish the import or removal selection first"
                  : "Organise library folders using local artist tags"
            }
            disabled={
              transferBusy ||
              !snapshot.library ||
              needsRecovery ||
              !!removals ||
              !!importRules.length
            }
            onClick={() => setOrganising({ label: snapshot.library!.rootPath })}
          >
            Organise…
          </button>
        </div>
        <div className="devicePicker">
          <Icon name="device" />
          <select
            className="volumeSelector"
            value={selectedVolume?.id ?? ""}
            aria-label="Choose device"
            title={selectedVolume?.mountPath ?? "Choose a mounted device"}
            disabled={deviceBusy || !visibleVolumes.length}
            onFocus={() => (lastPane.current = "device")}
            onChange={(event) => {
              const volume = visibleVolumes.find((item) => item.id === event.target.value);
              if (volume) void selectVolume(volume);
            }}
          >
            <option disabled value="">
              {visibleVolumes.length ? "Choose device…" : "No devices"}
            </option>
            {visibleVolumes.map((volume) => {
              const registered =
                volume.volumeIdentity &&
                snapshot.deviceProfiles.find((item) => item.volumeId === volume.volumeIdentity);
              return (
                <option key={volume.id} value={volume.id}>
                  {registered ? registered.label : volume.label}
                  {(!registered ||
                    visibleVolumes.some(
                      (item) => item.id !== volume.id && item.label === volume.label,
                    )) &&
                    " — " + volume.mountPath}
                  {volume.isReadOnly ? " (read-only)" : !registered ? " (set up)" : ""}
                </option>
              );
            })}
          </select>
          <button
            type="button"
            className="iconButton"
            data-command="refresh"
            disabled={transferBusy}
            aria-label="Refresh devices"
            title="Refresh mounted devices and rescan the selected player"
            onClick={() => void refreshDevices()}
          >
            <Icon name="scan" />
          </button>
        </div>
        <button
          type="button"
          data-command="settings"
          className="settingsButton"
          title="Settings"
          aria-label="Settings"
          onClick={() => {
            setSettingsError("");
            setProfileName(profile?.label ?? "");
            setSettingsOpen(true);
          }}
        >
          <Icon name="settings" />
          <span>Settings…</span>
        </button>
        <button
          type="button"
          data-command="help"
          className="helpButton"
          title="RockSync Help"
          aria-label="RockSync Help"
          onClick={() => setHelpOpen(true)}
        >
          <Icon name="help" />
          <span>Help</span>
        </button>
        <div className="syncActions">
          {activePlanId ? (
            <>
              <button
                type="button"
                onClick={() => void cancelSync()}
                title="Interrupt the current copy"
              >
                Cancel
              </button>
              <button
                type="button"
                className="syncButton"
                disabled={stopping}
                onClick={() => void stopSync()}
                title="Finish the current file and pause before ejecting"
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
                data-command="review"
                className="reviewButton"
                disabled={actionDisabled}
                onClick={() =>
                  pendingAlbums && !needsRecovery
                    ? reviewAlbums()
                    : void openReview(undefined, music ? "playlist" : "review")
                }
                title={
                  needsRecovery
                    ? "Review interrupted sync"
                    : unavailable ||
                      (music
                        ? "Compare assigned playlist tracks and catalogue files"
                        : "Check file details and compare changes with the last verified copies")
                }
              >
                {music ? "Review playlist changes" : "Review changes"}
              </button>
              <button
                type="button"
                className="syncButton"
                disabled={actionDisabled}
                onClick={() =>
                  pendingAlbums && !needsRecovery
                    ? reviewAlbums()
                    : void beginSynchronise(music ? "playlist" : "review")
                }
                title={
                  needsRecovery
                    ? "Review interrupted sync"
                    : unavailable ||
                      (music
                        ? "Show the assigned playlist transfer summary"
                        : "Copy newly selected files; use Review changes for removals or updates")
                }
              >
                {autoChecking
                  ? "Checking…"
                  : automaticSyncing
                    ? "Syncing…"
                    : profile?.syncPaused
                      ? "Resume sync"
                      : music
                        ? "Synchronise playlists"
                        : "Synchronise"}
              </button>
            </>
          )}
        </div>
      </header>
      {music ? (
        <Playlists
          onEdit={() => {
            setPlan(undefined);
            revise((v) => v + 1);
          }}
          key={snapshot.scan?.generationId}
          snapshot={snapshot}
          device={displayedScan}
          locate={(name) => {
            locate(name);
            showMusic(false);
          }}
        />
      ) : (
        <section className="workbench" aria-label="File browsers">
          <section
            className="pane libraryPane"
            aria-labelledby="library-heading"
            onFocusCapture={() => (lastPane.current = "library")}
          >
            <PaneHeader
              id="library-heading"
              title="Library"
              path={snapshot.library?.rootPath ?? "No folder selected"}
              scan={snapshot.scan}
              stats={libraryStats}
              action={
                <button
                  type="button"
                  data-command="tags"
                  disabled={transferBusy || !snapshot.scan}
                  title={
                    tagResults
                      ? "Open the last tag check or check again"
                      : "Check library tags for Rockbox display and track order issues"
                  }
                  onClick={() => setTagScope("")}
                >
                  {tagResults ? "Tag report…" : "Check tags…"}
                </button>
              }
            />
            {snapshot.scan ? (
              <FileBrowser
                locate={located}
                key={snapshot.library?.rootPath}
                entries={snapshot.scan.entries}
                disabled={editingDisabled || !!removals}
                tagWarnings={warnings}
                onTagWarning={transferBusy ? undefined : setTagScope}
                states={libraryStates}
                presence={presence}
                onToggle={handleToggle}
                onSelectMatches={(paths, state) =>
                  void updateRules(selectFiles(paths, snapshot.rules, state))
                }
                onSelectAll={selectEntireLibrary}
                onClear={clearLibrarySelection}
              />
            ) : (
              <div className="emptyState">
                <strong>
                  {snapshot.refreshing
                    ? "Reading library…"
                    : snapshot.library
                      ? "Library scan unavailable"
                      : "No music library"}
                </strong>
                <button
                  type="button"
                  disabled={transferBusy}
                  onClick={() => void (snapshot.library ? scanLibrary() : chooseLibrary())}
                >
                  {snapshot.library ? "Scan library" : "Choose folder…"}
                </button>
              </div>
            )}
          </section>
          <Splitter />
          <section
            className="pane devicePaneWrap"
            aria-labelledby="device-heading"
            onFocusCapture={() => (lastPane.current = "device")}
          >
            <PaneHeader
              id="device-heading"
              title={profile?.label || selectedVolume?.label || "Device"}
              path={deviceScan?.root ?? selectedVolume?.mountPath ?? "No device selected"}
              stats={deviceStats}
              scan={displayedScan}
              action={
                <button
                  type="button"
                  disabled={actionDisabled || needsRecovery || !!pendingAlbums}
                  title="Read every library and device file with SHA-256. This can take a long time. No music changes during verification."
                  onClick={() => void openReview(undefined, "full")}
                >
                  Verify all files
                </button>
              }
            />
            {profile && displayedScan ? (
              <FileBrowser
                device
                key={profile.id}
                libraryFiles={libraryFiles}
                entries={displayedScan.entries}
                disabled={editingDisabled || !snapshot.scan?.complete || !displayedScan.complete}
                states={libraryStates}
                imports={incomingStates}
                removal={{
                  selected: removals,
                  change: setRemovals,
                  review: (paths) => void openReview(paths),
                }}
                onSelectAll={() =>
                  setImportRules([{ relativePath: "", state: "include", scope: "folder" }])
                }
                onClear={() => setImportRules([])}
                onToggle={(path, state, scope, incoming) => {
                  if (incoming)
                    setImportRules((current) => selectSubtree(path, current, state, scope));
                  else handleToggle(path, state, scope);
                }}
              />
            ) : (
              <div className="emptyState">
                {loadingDevice ? (
                  <strong role="status">Reading device…</strong>
                ) : !selectedVolume ? (
                  <>
                    <strong>
                      {visibleVolumes.length
                        ? "Choose a device in the toolbar"
                        : "Connect a player or storage device"}
                    </strong>
                    <label className="readOnlyToggle">
                      <input
                        type="checkbox"
                        disabled={transferBusy}
                        checked={showReadOnlyVolumes}
                        onChange={(event) => setShowReadOnlyVolumes(event.target.checked)}
                      />
                      Show read-only volumes
                    </label>
                  </>
                ) : selectedVolume.isReadOnly ? (
                  <strong>Read-only volume</strong>
                ) : profile ? (
                  <>
                    <strong>Unable to read this device</strong>
                    <button
                      type="button"
                      disabled={transferBusy}
                      onClick={() => void selectVolume(selectedVolume)}
                    >
                      Try again
                    </button>
                  </>
                ) : (
                  <>
                    <strong>Choose where to store music</strong>
                    <button type="button" disabled={transferBusy} onClick={beginDeviceSetup}>
                      Set up device…
                    </button>
                  </>
                )}
              </div>
            )}
          </section>
        </section>
      )}
      {transferringId && <TransferProgress store={transfer} />}
      <CapacityStrip
        selectedBytes={
          presence && !selectedVolume?.isReadOnly && !activePlanId ? selected : undefined
        }
        volume={selectedVolume}
        capacity={
          profile && plan?.profileId === profile.id && (!activePlanId || plan.id === activePlanId)
            ? plan.capacity
            : undefined
        }
        transferring={!!activePlanId}
      />
      <footer className="statusBar">
        <span role="status" className="statusMessage" data-tone={tone} title={message}>
          {message}
        </span>
        {pendingAlbums > 0 && !needsRecovery && !activePlanId && (
          <button type="button" disabled={actionDisabled} onClick={reviewAlbums}>
            Review folder moves ({pendingAlbums})
          </button>
        )}
        {needsRecovery && !activePlanId && (
          <button type="button" onClick={() => void openRecovery()} disabled={recoveryBusy}>
            Resolve sync issue ({snapshot.recoveryJobs.length})
          </button>
        )}
        {snapshot.scan && (
          <span
            className="selectionSummary"
            title="Selected library files, including companion files"
          >
            {!selectedVolume && savedProfile ? savedProfile.label + " · " : ""}
            {selection.count.toLocaleString()} selected · {formatTransferSize(selection.bytes)}
          </span>
        )}
        {profile?.autoSyncEnabled && (
          <span>{profile.syncPaused ? "Auto-copy paused" : "Auto-copy on"}</span>
        )}
      </footer>
      {tagScope !== undefined && (
        <TagInspector
          report={tagResults}
          save={saveTagReport}
          scope={tagScope}
          close={() => setTagScope(undefined)}
        />
      )}
      {organising && (
        <AlbumOrganiser
          target={organising}
          close={() => setOrganising(undefined)}
          refresh={refreshAlbums}
          reviewOther={() => {
            setOrganising(undefined);
            void openReview();
          }}
        />
      )}
      {settingsOpen && (
        <Modal titleId="settings-title" onDismiss={() => setSettingsOpen(false)}>
          <section className="settingsPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="settings-title">Settings</h2>
              </div>
              <button type="button" onClick={() => setSettingsOpen(false)}>
                Done
              </button>
            </header>
            <div className="settingsBody">
              <label>
                Appearance
                <select
                  aria-label="Appearance"
                  value={theme}
                  onChange={(event) => setTheme(event.target.value as typeof theme)}
                >
                  <option value="dark">Dark</option>
                  <option value="light">Light</option>
                </select>
              </label>
              <label className="readOnlyToggle">
                <input
                  type="checkbox"
                  disabled={transferBusy}
                  checked={showReadOnlyVolumes}
                  onChange={(event) => setShowReadOnlyVolumes(event.target.checked)}
                />
                Show read-only volumes
              </label>
              {profile && (
                <>
                  <h3>{profile.label}</h3>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void renameSelectedProfile();
                    }}
                  >
                    <label>
                      Device name
                      <input
                        maxLength={100}
                        disabled={transferBusy}
                        value={profileName}
                        onChange={(event) => setProfileName(event.target.value)}
                      />
                    </label>
                    <button
                      type="submit"
                      disabled={
                        transferBusy || !profileName.trim() || profileName.trim() === profile.label
                      }
                    >
                      Rename
                    </button>
                  </form>
                  <label>
                    <input
                      type="checkbox"
                      disabled={editingDisabled}
                      checked={profile.autoSyncEnabled}
                      onChange={(event) => void setAutoSync(event.target.checked)}
                    />
                    Copy new selections automatically
                  </label>
                  <small>
                    {profile.syncPaused
                      ? "Paused until you resume sync."
                      : "Only new files. Imports, replacements and removals always need approval."}
                  </small>
                </>
              )}
              {settingsError && (
                <div role="alert" className="blocked">
                  {settingsError}
                </div>
              )}
            </div>
            <footer className="reviewFooter">
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(false);
                  setShortcutsOpen(true);
                }}
              >
                Keyboard shortcuts
              </button>
              <button
                type="button"
                onClick={() => {
                  setSettingsOpen(false);
                  setAboutOpen(true);
                }}
              >
                About
              </button>
            </footer>
          </section>
        </Modal>
      )}
      {shortcutsOpen && (
        <Modal titleId="shortcuts-title" onDismiss={() => setShortcutsOpen(false)}>
          <section className="settingsPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="shortcuts-title">Keyboard shortcuts</h2>
              </div>
              <button type="button" onClick={() => setShortcutsOpen(false)}>
                Close
              </button>
            </header>
            <dl className="shortcuts">
              <dt>Synchronisation / Playlists</dt>
              <dd>Cmd / Ctrl + 1 / 2</dd>
              <dt>Play or pause in Playlists</dt>
              <dd>Space</dd>
              <dt>Previous / next track</dt>
              <dd>Alt + ← / →</dd>
              <dt>Stop playback</dt>
              <dd>Esc</dd>
              <dt>Choose library</dt>
              <dd>Cmd / Ctrl + O</dd>
              <dt>Scan library</dt>
              <dd>Cmd / Ctrl + R</dd>
              <dt>Check library tags</dt>
              <dd>Cmd / Ctrl + Shift + M</dd>
              <dt>Organise albums</dt>
              <dd>Cmd / Ctrl + Shift + O</dd>
              <dt>Refresh devices</dt>
              <dd>Cmd / Ctrl + Shift + R</dd>
              <dt>Search current pane</dt>
              <dd>Cmd / Ctrl + F</dd>
              <dt>Switch panes</dt>
              <dd>F6</dd>
              <dt>Move through files</dt>
              <dd>↑ ↓ · Home · End</dd>
              <dt>Collapse or expand</dt>
              <dd>← → · Enter</dd>
              <dt>Toggle selection</dt>
              <dd>Space</dd>
              <dt>Mark device item for removal</dt>
              <dd>Delete / Backspace</dd>
              <dt>Centre focused divider</dt>
              <dd>Enter</dd>
              <dt>Review changes</dt>
              <dd>Cmd / Ctrl + Shift + Enter</dd>
            </dl>
          </section>
        </Modal>
      )}
      {helpOpen && (
        <HelpPanel
          close={() => setHelpOpen(false)}
          openShortcuts={() => {
            setHelpOpen(false);
            setShortcutsOpen(true);
          }}
        />
      )}
      {planning && (
        <Modal titleId="planning-title" onDismiss={() => void cancelPlanning()}>
          <section className="planningPanel">
            <h2 id="planning-title">Checking files and free space</h2>
            <div className="planningProgress" role="status">
              {message}
            </div>
            <progress
              aria-label="Checking files"
              max={planProgress?.total || 1}
              value={planProgress?.total ? planProgress.completed : undefined}
            />
            {planProgress?.reads && (
              <div className="checkReport">
                <span>Device · {hashDetails(planProgress.reads.device)}</span>
                <span>Library · {hashDetails(planProgress.reads.library)}</span>
              </div>
            )}
            <small>No files will change during these checks.</small>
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
              </div>
              <button type="button" onClick={() => setSetupOpen(false)} disabled={busy}>
                Cancel
              </button>
            </header>
            <div className="setupBody">
              {setupError && (
                <span role="alert" className="blocked">
                  {setupError}
                </span>
              )}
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
                Use {selectedVolume.mountPath} or choose a folder on this device. Setup creates one
                hidden marker in the chosen location after confirmation.
              </p>
            </div>
            <footer className="reviewFooter">
              <span />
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
              {plan.checks && <CheckReport stats={plan.checks} />}
              <dl className="syncSummaryStats">
                <dt>Copy to device</dt>
                <dd>
                  {countLabel(syncTransferSongs, "song")} ·{" "}
                  {countLabel(plan.operations.length, "file")}
                </dd>
                <dt>Transfer size</dt>
                <dd>{formatTransferSize(syncTransferBytes)}</dd>
                <dt>Free afterwards</dt>
                <dd>
                  {plan.capacity?.projectedFreeBytes === undefined
                    ? "Unknown"
                    : formatTransferSize(plan.capacity.projectedFreeBytes)}
                </dd>
                <dt>On device now</dt>
                <dd>
                  {countLabel(deviceStats.songs, "song")} ·{" "}
                  {countLabel(deviceStats.albums, "album")}
                </dd>
              </dl>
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
                Review changes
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
        <Modal titleId="review-title" onDismiss={busy ? undefined : () => setReviewOpen(false)}>
          <section className="reviewPanel">
            <header className="reviewHeader">
              <div>
                <h2 id="review-title">
                  {removalReview
                    ? `Remove from ${profile?.label ?? "device"}?`
                    : plan.checks?.mode === "full"
                      ? "Full verification results"
                      : "Review changes"}
                </h2>
                <span role="status">
                  {countLabel(plan.operations.length, "change")} ·{" "}
                  {reviewedOperationIds.size.toLocaleString()} {approved ? "approved" : "selected"}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setReviewOpen(false)}
                aria-label="Close review"
                disabled={busy}
              >
                Close
              </button>
            </header>
            <ReviewList
              key={plan.immutableHash}
              plan={plan}
              selected={reviewedOperationIds}
              disabled={transferBusy || plan.blocked || approved}
              onSelect={(operations, include) => {
                setReviewError("");
                setReviewedOperationIds((current) =>
                  setReviewSelection(current, operations, include),
                );
              }}
            />
            <footer className="reviewFooter">
              <span>
                {reviewError ? (
                  <span className="blocked" role="alert">
                    {reviewError}
                  </span>
                ) : plan.blocked ? (
                  "Resolve the issue above before synchronising."
                ) : removalReview ? (
                  "Permanently remove these device copies and stop syncing them. Library originals stay."
                ) : reviewedOperationIds.size ? (
                  <TransferEstimate plan={plan} selected={reviewedOperationIds} />
                ) : (
                  "Select changes to apply."
                )}
              </span>
              {removalReview ? (
                <button
                  type="button"
                  className="destructiveButton"
                  onClick={() => void confirmRemoval()}
                  disabled={transferBusy || plan.blocked || !reviewedOperationIds.size}
                >
                  Remove {countLabel(reviewedOperationIds.size, "file")}
                </button>
              ) : approved ? (
                <button
                  type="button"
                  onClick={() => setReviewApproval(undefined)}
                  disabled={transferBusy}
                >
                  Edit selection
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void approvePlan()}
                  disabled={transferBusy || plan.blocked || !reviewedOperationIds.size}
                >
                  Continue with selected
                </button>
              )}
              {!removalReview && (
                <button
                  type="button"
                  className="syncButton"
                  onClick={() => void executeApprovedPlan()}
                  disabled={transferBusy || !approved}
                >
                  Synchronise selected
                </button>
              )}
            </footer>
          </section>
        </Modal>
      )}
      {recoveryOpen && (
        <RecoveryCenter
          details={recoveryDetails}
          profiles={snapshot.deviceProfiles}
          onRestoreAll={restoreAllBackups}
          busy={busy}
          refreshing={snapshot.refreshing}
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
              <div className="aboutLogo">
                <img width="56" height="56" src={brandIconUrl} alt="" />
                <img className="aboutWordmark" src={brandWordmarkUrl} alt="RockSync" />
              </div>
              <p>
                RockSync is independent, open-source software. It does not represent Rockbox or any
                device manufacturer.
              </p>
              <p>Version {version} · GPL-3.0-or-later · Pre-release</p>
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
