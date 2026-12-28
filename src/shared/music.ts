export interface Track {
  relativePath: string;
  title: string;
  artist: string;
  albumArtist: string;
  album: string;
  genre: string;
  track?: number;
  disc?: number;
  year?: number;
  duration?: number;
  format: string;
  status: "indexed" | "incomplete" | "unreadable";
  missing: string[];
}
export interface MusicPage {
  generation: string;
  state: "indexing" | "ready" | "stopped" | "unavailable";
  total: number;
  indexed: number;
  rows: Track[];
}

export interface PlaylistEntry {
  path?: string;
  unmatched?: string;
}
export interface Playlist {
  id: string;
  name: string;
  modified: number;
  entries: PlaylistEntry[];
}
export type PlaylistEdit =
  | { kind: "delete"; id: string; modified: number }
  | { kind: "save"; playlist: Playlist; duplicateOf?: string };
export interface PublishedPlaylist {
  id: string;
  file: string;
  hash: string;
  remove: boolean;
}
export interface PlaylistDevice {
  directory?: string;
  ids: string[];
  exports: PublishedPlaylist[];
}

export type PlaylistExchange =
  | { kind: "import"; profile?: string; volume?: string }
  | { kind: "export"; id: string; modified: number; profile?: string };
