import type { DeviceChange, FileEvidence, ScanResult } from "../shared/types";
import type { TriState } from "../domain/selection";

const key = (path: string) => path.normalize("NFC").toLowerCase();
function parents(path: string, visit: (parent: string) => void) {
  for (let end = path.lastIndexOf("/"); end > 0; end = path.lastIndexOf("/", end - 1))
    visit(path.slice(0, end));
}

// Display only. Never use a scan match to authorise or skip a transfer.
export class FolderPresence {
  private readonly wanted = new Map<string, FileEvidence | null>();
  private readonly present = new Map<string, FileEvidence | null>();
  private readonly folders = new Map<string, { total: number; matches: number; exists: boolean }>();
  private readonly listeners = new Map<string, Set<() => void>>();
  private pendingCache = new WeakMap<ReadonlyMap<string, TriState>, Set<string>>();
  // Invalidates filtered views on the next batched inventory render.
  revision = 0;
  private readonly changes = new Map<string, DeviceChange>();

  constructor(
    library: ScanResult,
    private readonly device: ScanResult,
  ) {
    for (const entry of library.entries) {
      if (entry.kind !== "file") continue;
      const path = key(entry.relativePath);
      this.wanted.set(path, this.wanted.has(path) ? null : entry);
      parents(path, (parent) => {
        const counts = this.folders.get(parent) ?? { total: 0, matches: 0, exists: false };
        counts.total++;
        this.folders.set(parent, counts);
      });
    }
    for (const entry of device.entries) {
      const path = key(entry.relativePath);
      // An empty directory left behind after removal contains no music.
      if (entry.kind === "directory") continue;
      if (this.wanted.has(path)) {
        this.present.set(path, this.present.has(path) ? null : entry);
      }
      parents(path, (parent) => {
        const folder = this.folders.get(parent);
        if (folder) folder.exists = true;
      });
    }
    for (const [path, entry] of this.present)
      if (this.matches(path, entry)) parents(path, (parent) => this.folders.get(parent)!.matches++);
  }

  private matches(path: string, actual?: FileEvidence | null) {
    const expected = this.wanted.get(path);
    return Boolean(
      expected &&
      actual &&
      expected.status === "complete" &&
      actual.status === "complete" &&
      expected.bytes === actual.bytes &&
      (!expected.sha256 || !actual.sha256 || expected.sha256 === actual.sha256),
    );
  }

  missingBytes(states: ReadonlyMap<string, string>, assigned?: ReadonlySet<string>) {
    let bytes = 0n;
    for (const [path, entry] of this.wanted)
      if (
        entry &&
        (states.get(entry.relativePath) === "checked" || assigned?.has(entry.relativePath)) &&
        !this.matches(path, this.present.get(path))
      )
        bytes += entry.bytes;
    return bytes;
  }

  status(relativePath: string) {
    const path = key(relativePath);
    if (this.wanted.has(path) && this.present.has(path))
      return this.matches(path, this.present.get(path)) ? "On device" : "Check file";
    const folder = this.folders.get(path);
    if (!folder?.exists) return undefined;
    return folder.matches === folder.total ? "On device" : "Partially on device";
  }

  pendingRemoval(relativePath: string, states: ReadonlyMap<string, TriState>) {
    return this.pendingFor(states).has(key(relativePath));
  }

  private pendingFor(states: ReadonlyMap<string, TriState>) {
    const cached = this.pendingCache.get(states);
    if (cached) return cached;
    const pending = new Set<string>();
    for (const [path, entry] of this.wanted) {
      if (
        !entry ||
        !this.present.has(path) ||
        this.present.get(path)?.managed !== true ||
        states.get(entry.relativePath) !== "unchecked" ||
        !this.matches(path, this.present.get(path))
      )
        continue;
      pending.add(path);
      parents(path, (parent) => pending.add(parent));
    }
    this.pendingCache.set(states, pending);
    return pending;
  }

  subscribe(relativePath: string, listener: () => void) {
    const path = key(relativePath);
    const set = this.listeners.get(path) ?? new Set();
    set.add(listener);
    this.listeners.set(path, set);
    return () => {
      set.delete(listener);
      if (!set.size) this.listeners.delete(path);
    };
  }

  apply(batch: DeviceChange[]) {
    this.pendingCache = new WeakMap();
    this.revision++;
    const changed = new Set<string>();
    for (const item of batch) {
      const path = key(item.relativePath);
      this.changes.set(path, item);
      if (!this.wanted.has(path)) continue;
      changed.add(path);
      const before = this.matches(path, this.present.get(path));
      const entry: FileEvidence | undefined = item.removed
        ? undefined
        : {
            kind: "file",
            status: "complete",
            modifiedAtMs: 0,
            bytes: item.bytes,
            relativePath: item.relativePath,
            sha256: item.sha256,
          };
      if (entry) this.present.set(path, entry);
      else this.present.delete(path);
      const delta = Number(this.matches(path, entry)) - Number(before);
      parents(path, (parent) => {
        const folder = this.folders.get(parent)!;
        folder.matches += delta;
        if (entry) folder.exists = true;
        changed.add(parent);
      });
    }
    for (const parent of changed) this.listeners.get(parent)?.forEach((listener) => listener());
  }

  // Publish committed changes to the right pane without touching the player.
  snapshot(): ScanResult {
    if (!this.changes.size) return this.device;
    const entries = this.device.entries.filter(
      (entry) => entry.kind !== "file" || !this.changes.has(key(entry.relativePath)),
    );
    for (const item of this.changes.values()) {
      if (!item.removed)
        entries.push({
          kind: "file",
          status: "complete",
          relativePath: item.relativePath,
          managed: true,
          bytes: item.bytes,
          sha256: item.sha256,
          modifiedAtMs: 0,
        });
    }
    const files = entries.filter((entry) => entry.kind === "file");
    return {
      ...this.device,
      entries,
      fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.bytes, 0n),
    };
  }
}
