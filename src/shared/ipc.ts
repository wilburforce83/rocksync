import type { AppSnapshot, LibraryRecord, MountedVolume, ScanResult, SelectionRule } from "./types";

export interface RockSyncApi {
  getSnapshot(): Promise<AppSnapshot>;
  chooseLibrary(): Promise<{ library?: LibraryRecord; scan?: ScanResult; cancelled: boolean }>;
  scanLibrary(): Promise<ScanResult | undefined>;
  listVolumes(): Promise<MountedVolume[]>;
  setSelectionRules(rules: SelectionRule[]): Promise<SelectionRule[]>;
  setTheme(theme: "light" | "dark" | "system"): Promise<void>;
}

declare global {
  interface Window {
    rocksync: RockSyncApi;
  }
}
