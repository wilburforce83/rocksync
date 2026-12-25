export interface FolderMove {
  from: string;
  to: string;
}
export interface AlbumRow extends FolderMove {
  id: string;
  tracks: number;
  reason: string;
  blocked?: string;
}
export interface AlbumPreview {
  id: string;
  rows: AlbumRow[];
}
export interface AlbumResult {
  completed: number;
  stopped?: string;
}
export interface AlbumProgress {
  phase: string;
  current: number;
  total: number;
  path: string;
}
export type AlbumScope = { profileId: string; volumeId: string };
