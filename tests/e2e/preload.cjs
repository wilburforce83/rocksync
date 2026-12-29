const { contextBridge, ipcRenderer } = require("electron");

const scan = {
  generationId: "e2e-library-scan",
  root: "/synthetic/library",
  rootKind: "library",
  complete: true,
  entries: [
    {
      relativePath: "Artist/Album/track.mp3",
      kind: "file",
      bytes: 4096n,
      modifiedAtMs: 1,
      status: "complete",
    },
    {
      relativePath: "Artist/Album/cover.jpg",
      kind: "file",
      bytes: 1024n,
      modifiedAtMs: 1,
      status: "complete",
    },
    {
      relativePath: "Artist/Second/Disc 1/song.flac",
      kind: "file",
      bytes: 2048n,
      modifiedAtMs: 1,
      status: "complete",
    },
  ],
  errors: [],
  fileCount: 3,
  folderCount: 4,
  totalBytes: 7168n,
  scannedAtMs: Date.now(),
};
const volume = {
  id: "uuid:e2e-volume:/synthetic/device",
  volumeIdentity: "uuid:e2e-volume",
  identitySource: "os-volume-uuid",
  identityConfidence: "high",
  label: "Synthetic Clip Zip",
  mountPath: "/synthetic/device",
  isRemovable: true,
  isSystem: false,
  isReadOnly: false,
  filesystem: "exFAT",
  totalBytes: 128n * 1024n * 1024n,
  freeBytes: 96n * 1024n * 1024n,
  rockboxIndicator: "possible",
};
const setupVolume = {
  ...volume,
  id: "uuid:e2e-setup-volume:/synthetic/setup-device",
  volumeIdentity: "uuid:e2e-setup-volume",
  label: "Unregistered Clip Zip",
  mountPath: "/synthetic/setup-device",
  rockboxIndicator: "not-found",
};
const readOnlyVolume = {
  ...volume,
  id: "uuid:e2e-read-only:/synthetic/image",
  volumeIdentity: "uuid:e2e-read-only",
  label: "Read-only image",
  mountPath: "/synthetic/image",
  isReadOnly: true,
  rockboxIndicator: "not-found",
};
const profile = {
  id: "e2e-profile",
  label: "Synthetic Clip Zip",
  markerId: "00000000-0000-4000-8000-000000000001",
  volumeId: volume.volumeIdentity,
  authorisedMusicPath: "Music",
  autoSyncEnabled: false,
};
const setupProfile = {
  ...profile,
  id: "e2e-setup-profile",
  label: "Unregistered Clip Zip",
  markerId: "00000000-0000-4000-8000-000000000002",
  volumeId: setupVolume.volumeIdentity,
};
const deviceScan = {
  ...scan,
  generationId: "e2e-device-scan",
  root: "/synthetic/device/Music",
  rootKind: "device",
  entries: [
    { ...scan.entries[0], managed: true },
    { ...scan.entries[2], managed: true },
    {
      relativePath: "Unlisted/bonus.mp3",
      kind: "file",
      bytes: 2048n,
      modifiedAtMs: 1,
      status: "complete",
    },
  ],
  fileCount: 3,
  folderCount: 5,
  totalBytes: 8192n,
};
const capacity = {
  additionsBytes: 4096n,
  releasesBytes: 0n,
  projectedFreeBytes: 96n * 1024n * 1024n - 4096n,
  peakFreeBytes: 96n * 1024n * 1024n - 4096n,
  fits: true,
  totalBytes: volume.totalBytes,
  freeBytes: volume.freeBytes,
  reserveBytes: 256n * 1024n * 1024n,
  existingManagedBytes: 0n,
  unmanagedMusicBytes: 0n,
  otherBytes: 32n * 1024n * 1024n,
  incomingBytes: 0n,
  temporaryBytes: 0n,
};
const plan = {
  id: "e2e-plan",
  profileId: profile.id,
  libraryRoot: scan.root,
  deviceMusicRoot: "/synthetic/device/Music",
  libraryScanGeneration: scan.generationId,
  deviceScanGeneration: deviceScan.generationId,
  createdAtMs: Date.now(),
  operations: [
    {
      id: "add:Artist/Album/track.mp3",
      relativePath: "Artist/Album/track.mp3",
      direction: "outbound",
      action: "add",
      reason: "Selected library file has a vacant device path.",
      bytes: 4096n,
      requiresApproval: true,
      approved: false,
    },
  ],
  blocked: false,
  blockReasons: [],
  capacity,
  immutableHash: "e2e-plan-hash",
  transferInfo: { usbMbps: 480, outboundBps: 2000000 },
};
plan.operations[0].bytes = 20000000n;
plan.operations.push({
  ...plan.operations[0],
  id: "add:Artist/Album/second.mp3",
  relativePath: "Artist/Album/second.mp3",
  bytes: 120000000n,
});
let reportProgress;
let stopping = false;

const files = Array.from({ length: 88 }, (_, index) => ({
  jobId: "interrupted",
  operationId: String(index),
  relativePath: "Album/Test track " + index + ".flac",
  state: index === 87 ? "failed" : "committed",
  temporaryPath: "/synthetic/device/Music/.rocksync-tmp-" + index,
  backupPath:
    index < 3 ? "/synthetic/device/Music/.rocksync-recovery/interrupted/" + index : undefined,
  backupBytes: 0n,
  backupVerified: false,
  destinationState: "unavailable",
}));
const job = {
  jobId: "interrupted",
  state: "interrupted",
  profileId: profile.id,
  createdAtMs: Date.now(),
  operations: files,
};
let pending = true;
let ready = false,
  pendingAlbums = 0;
let reportBackup;
let stopBackup;
let unavailable = false;
ipcRenderer.on("fixture:journal-error", () => {
  unavailable = true;
});
const manyOperations = Array.from({ length: 1763 }, (_, index) => ({
  ...plan.operations[0],
  id: "add:" + index,
  relativePath: "Album/Track " + index + ".mp3",
}));

const restores = Array.from({ length: 1764 }, (_, i) => {
  const relativePath = "Artist/Album " + Math.floor(i / 14) + "/Track " + i + ".flac";
  return {
    ...plan.operations[0],
    relativePath,
    id: "restore:" + relativePath,
    action: "restore",
    reason: "The managed device copy is missing.",
  };
});
const mixed = [
  ...restores.slice(0, 2),
  { ...restores[2], unavailable: "File too large for FAT32." },
  ...["add", "update", "remove", "import", "adopt"].map((action) => ({
    ...plan.operations[0],
    relativePath: action + ".flac",
    id: action + ":" + action + ".flac",
    action,
    direction:
      action === "import"
        ? "inbound"
        : ["remove", "adopt"].includes(action)
          ? "device"
          : "outbound",
  })),
];
let reviewPlan = plan;
let emptyReview = false;
let fixtureRules = [];
ipcRenderer.on("fixture:empty-review", () => {
  emptyReview = true;
});
let approvedIds = [];
ipcRenderer.on("fixture:review", (_, mode) => {
  const removal = {
    ...plan.operations[0],
    id: "remove:track",
    action: "remove",
    removeAndExclude: true,
    direction: "device",
    requiresApproval: true,
    relativePath: scan.entries[0].relativePath,
    bytes: scan.entries[0].bytes,
    reason: "This library item is deselected; remove its managed device copy.",
  };
  reviewPlan = {
    ...plan,
    id: mode,
    operations: mode === "restore" ? restores : mode === "library-removal" ? [removal] : mixed,
  };
});

// Metadata only. Exercise scrolling past thousands of files without touching a library.
let dense = false;
ipcRenderer.once("fixture:dense", () => {
  dense = true;
  volume.totalBytes = 64n * 1024n ** 3n;
  volume.freeBytes = 32n * 1024n ** 3n;
  const artists = [
    "Alder Vale",
    "Amber Lines",
    "Atlas Parade",
    "Canal House",
    "Cloud Studies",
    "East Quay",
    "Fallow Field",
    "Grey Hours",
    "Harbour Radio",
    "Inland Sea",
    "Juniper Hill",
    "Lantern Rooms",
    "Low Tide",
    "Northbound",
    "Orchard Lane",
    "Quiet Maps",
    "Silver Birch",
    "The Estuary",
    "West Pier",
    "Winter Light",
  ];
  const tracks = [
    "First light",
    "Ferry crossing",
    "Signal box",
    "Over the bridge",
    "Shoreline",
    "Distant stations",
    "Last tram",
    "Returning",
  ];
  const local = [],
    player = [];
  for (const [i, artist] of artists.entries()) {
    for (let album = 0; album < 10; album++) {
      for (const [index, song] of tracks.entries()) {
        const title =
          album === 0 ? "Coastal Sketches" : album === 1 ? "Passing Trains" : "Session " + album;
        const relativePath = artist + "/" + title + "/0" + (index + 1) + " " + song + ".flac";
        const file = {
          ...scan.entries[0],
          relativePath,
          bytes: BigInt(24 + ((i * 3 + album + index * 7) % 20)) * 1048576n,
        };
        local.push(file);
        if (i % 4 === 0 || (i % 4 === 1 && (album > 0 || index < 5)))
          player.push({ ...file, managed: true });
      }
    }
  }
  for (let i = 0; i < 2500; i++)
    local.push({
      ...scan.entries[0],
      relativePath: "Z Archives/Recording " + i + ".mp3",
      bytes: 3145728n,
    });
  player.push({ ...scan.entries[0], relativePath: "Field Recordings/Walk.flac", bytes: 23914242n });
  for (const [data, entries] of [
    [scan, local],
    [deviceScan, player],
  ]) {
    data.entries = entries;
    data.fileCount = entries.length;
    data.totalBytes = entries.reduce((sum, entry) => sum + entry.bytes, 0n);
  }
  deviceScan.root = "/Volumes/Player/Music";
  scan.root = "/Volumes/Media library/Music";
});
const lists = [];
const syntheticTracks = () =>
  scan.entries
    .filter((e) => e.relativePath.endsWith(".flac"))
    .map(({ relativePath }, i) => {
      const [artist, album, title] = relativePath.split("/");
      return {
        relativePath,
        artist,
        album,
        title: title?.slice(3, -5) || "Recording",
        duration: 170 + ((i * 47) % 160),
        format: "flac",
        missing: [],
        status: "indexed",
      };
    });
let fixtureAudio;
ipcRenderer.once("fixture:silence", (_, bytes) => {
  fixtureAudio = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
});
contextBridge.exposeInMainWorld("rocksync", {
  audition: async (_, name) => (name ? fixtureAudio : undefined),
  musicPage: async (generation, offset) => {
    const tracks = syntheticTracks();
    return {
      generation,
      state: "ready",
      total: tracks.length,
      indexed: tracks.length,
      rows: tracks.slice(offset, offset + 1000),
    };
  },
  searchMusic: async (_, query) =>
    syntheticTracks().flatMap((t, i) =>
      t.relativePath.toLowerCase().includes(query.toLowerCase()) ? [i] : [],
    ),
  assignedTracks: async () => [],
  playlists: async () => lists,
  editPlaylist: async (_, command) => {
    const item = command.playlist;
    if (!item.id) {
      item.id = String(lists.length + 1);
      lists.push(item);
    } else lists[Number(item.id) - 1] = item;
    return item.id;
  },
  setAppearance: async () => {},
  onCommand: (callback) => {
    const listener = (_, command) => callback(command);
    ipcRenderer.on("window:command", listener);
    return () => ipcRenderer.removeListener("window:command", listener);
  },
  checkTags: async () => ({
    checked: 2,
    skipped: 0,
    generationId: scan.generationId,
    findings: [
      {
        relativePath: "Artist/Album/track.mp3",
        folder: "Artist/Album",
        issues: ["title", "track", "year"],
        summary: "Artist · Artist   /   Album · Album",
      },
      {
        relativePath: "Artist/Second/Disc 1/song.flac",
        folder: "Artist/Second",
        issues: ["disc", "genre"],
        summary: "Title · Track   /   Artist · Artist   /   Album · Second",
      },
    ],
  }),
  onTagProgress: () => () => {},
  stopTagCheck: async () => {},
  revealTrack: async () => {},
  previewAlbums: async (scope) => ({
    id: scope ? "device" : "library",
    rows: [
      { id: "first", from: "Record", to: "Band/Record", reason: "Album Artist", tracks: 12 },
      {
        id: "skip",
        from: "Other",
        to: "",
        reason: "",
        tracks: 2,
        blocked: "No shared Album Artist",
      },
    ],
  }),
  onAlbumProgress: () => () => {},
  stopAlbums: async () => {},
  applyAlbums: async (id, items) => {
    if (items.length !== 1 || items[0] !== "first") throw new Error("Wrong album selection");
    pendingAlbums = id === "library" ? 1 : 0;
    return { completed: 1 };
  },
  getSnapshot: async (waitForRefresh) => {
    if (waitForRefresh && !ready) {
      await new Promise((resolve) => ipcRenderer.once("fixture:ready", resolve));
      ready = true;
    }
    return {
      pendingAlbums: { [profile.id]: pendingAlbums },
      refreshing: !ready,
      library: {
        id: "primary-library",
        rootPath: scan.root,
        lastScanGeneration: scan.generationId,
        lastScanComplete: true,
        lastScanAtMs: scan.scannedAtMs,
      },
      scan,
      rules: fixtureRules,
      volumes: [volume, setupVolume, readOnlyVolume],
      deviceProfiles: [profile],
      activeProfileId: profile.id,
      writePolicy: "review-required",
      recoveryJobs: pending ? [job] : [],
    };
  },
  chooseLibrary: async () => ({
    library: { id: "primary-library", rootPath: scan.root },
    scan,
    cancelled: false,
  }),
  scanLibrary: async () => scan,
  listVolumes: async () => [volume, setupVolume, readOnlyVolume],
  scanDevice: async () => deviceScan,
  chooseDeviceMusicDirectory: async () => ({ relativePath: "Music", cancelled: false }),
  registerDevice: async () => setupProfile,
  setAutoSync: async (_id, enabled) => ({ ...profile, autoSyncEnabled: enabled }),
  renameDeviceProfile: async (_id, label) => ({ ...profile, label }),
  setSelectionRules: async (rules) => {
    fixtureRules = rules;
    return rules;
  },
  getSelectionRules: async () =>
    dense
      ? [
          "Alder Vale",
          "Amber Lines",
          "Atlas Parade",
          "Canal House",
          "Cloud Studies",
          "East Quay",
          "Harbour Radio",
          "Low Tide",
          "Quiet Maps",
          "Winter Light",
        ].map((relativePath) => ({ relativePath, state: "include", scope: "folder" }))
      : fixtureRules,
  buildPlan: async (profileId, _volumeId, removals, mode) => {
    if (!removals && (mode === "full" || emptyReview)) {
      if (emptyReview && mode !== "review") throw new Error("Expected a targeted check");
      emptyReview = false;
      const full = mode === "full";
      const side = {
        files: 8,
        hashed: full ? 8 : 0,
        bytes: full ? 8388608n : 0n,
        elapsedMs: full ? 500 : 0,
      };
      return {
        ...plan,
        operations: [],
        checks: {
          mode,
          elapsedMs: full ? 520 : 20,
          inventoryMs: 18,
          skippedPairs: full ? 0 : 8,
          device: side,
          library: side,
        },
      };
    }
    if (removals) {
      if (removals.length !== 1 || removals[0] !== scan.entries[0].relativePath)
        throw new Error("Unexpected removal scope");
      reviewPlan = {
        ...plan,
        id: "remove",
        operations: [
          {
            id: "remove:track",
            action: "remove",
            removeAndExclude: true,
            direction: "device",
            requiresApproval: true,
            relativePath: removals[0],
            bytes: 4096n,
            reason: "Remove from device and stop syncing.",
          },
        ],
      };
    }
    if (pending) throw new Error("Unexpected plan during recovery");
    return profileId === profile.id
      ? reviewPlan
      : {
          ...plan,
          profileId,
          operations: manyOperations,
          blocked: true,
          blockReasons: ["Not enough space"],
        };
  },
  reviewPlan: async (id, operationIds) => {
    if (id !== reviewPlan.id) throw new Error("Unexpected plan ID");
    approvedIds = new Set(operationIds);
    return {
      ...reviewPlan,
      operations: reviewPlan.operations.map((operation) => ({
        ...operation,
        approved: approvedIds.has(operation.id),
      })),
    };
  },
  executePlan: async (id) => {
    if (id === "remove" || id === "library-removal") {
      if (approvedIds.size !== 1 || !approvedIds.has("remove:track"))
        throw new Error("Wrong removal approval");
      deviceScan.entries = deviceScan.entries.filter(
        (file) => file.relativePath !== scan.entries[0].relativePath,
      );
      deviceScan.totalBytes -= scan.entries[0].bytes;
      deviceScan.fileCount--;
      return { state: "completed", completedOperations: 1, verifiedBytes: 0n };
    }
    if (id === "restore") {
      if (approvedIds.size !== restores.length || !restores.every((op) => approvedIds.has(op.id)))
        throw new Error("Expected all missing files");
      return {
        state: "completed",
        completedOperations: approvedIds.size,
        verifiedBytes: 35280000000n,
      };
    }
    if (id === "mixed") throw new Error("No mixed sync expected");
    const finished = new Promise((resolve) => ipcRenderer.once("fixture:finish", () => resolve()));
    reportProgress({
      planId: plan.id,
      profileId: profile.id,
      changes: [{ relativePath: scan.entries[1].relativePath, bytes: 1024n, removed: false }],
      completed: 1,
      total: 2,
      relativePath: "Album/".repeat(90) + "second.mp3",
      phase: "checking-stage",
      phaseBytes: 30000000n,
      fileBytes: 120000000n,
      verifiedBytes: 20000000n,
      totalBytes: 140000000n,
      elapsedMs: 10000,
      recentBps: 1000000,
      averageBps: 2000000,
    });
    await finished;
    if (stopping) {
      stopping = false;
      return { state: "paused", completedOperations: 1, verifiedBytes: 20000000n };
    }
    return { state: "completed", completedOperations: 2, verifiedBytes: 140000000n };
  },
  stopPlan: async () => {
    stopping = true;
  },
  cancelPlan: async () => undefined,
  onSyncProgress: (callback) => {
    reportProgress = callback;
    return () => {
      reportProgress = undefined;
    };
  },
  onPlanProgress: () => () => undefined,
  onAutomaticInventory: (callback) => {
    const listener = () =>
      callback({
        profileId: profile.id,
        volumeId: volume.id,
        volumes: [volume, setupVolume, readOnlyVolume],
        scan: deviceScan,
        library: scan,
        rules: fixtureRules,
      });
    ipcRenderer.on("fixture:inventory", listener);
    return () => ipcRenderer.removeListener("fixture:inventory", listener);
  },
  onAutomaticSyncStatus: (callback) => {
    const listener = (_, state) =>
      callback({ state, profileId: profile.id, message: "Checking player files" });
    ipcRenderer.on("fixture:auto", listener);
    return () => ipcRenderer.removeListener("fixture:auto", listener);
  },
  getRecoveryDetails: async () => {
    if (unavailable) {
      unavailable = false;
      throw new Error("Test journal unavailable");
    }
    return pending ? [{ job, files }] : [];
  },
  onRecoveryProgress: (callback) => {
    reportBackup = callback;
    return () => {
      reportBackup = undefined;
    };
  },
  restoreAllBackups: async (jobId, ids) => {
    if (jobId !== job.jobId) throw new Error("Wrong recovery job");
    if (ids.join(",") === "0,1,2") {
      await new Promise((resolve) => {
        stopBackup = resolve;
        reportBackup({ jobId, current: 1, total: 3, relativePath: files[0].relativePath });
      });
      files[0].state = "restored";
      return { restored: 1, skipped: [], stopped: "Restore stopped. You can continue later." };
    }
    if (ids.join(",") !== "1,2") throw new Error("Incorrect remaining backups");
    files[1].state = "restored";
    return {
      restored: 1,
      skipped: [{ operationId: "2", message: "Existing file differs. Both files were kept." }],
    };
  },
  stopRestoring: async (jobId) => {
    if (jobId !== job.jobId) throw new Error("Wrong recovery job");
    stopBackup();
  },
  cleanupAllRecovery: async () => {
    pending = false;
    return { cleanedOperations: files.length, failedOperations: 0, remainingJobs: 0, errors: [] };
  },
  restoreRecovery: async () => {
    throw new Error("No recovery fixture");
  },
  cleanupRecovery: async () => {
    throw new Error("No recovery fixture");
  },
  exportRecoveryLog: async () => ({ path: "/tmp/redacted.json", contents: "{}" }),
});
