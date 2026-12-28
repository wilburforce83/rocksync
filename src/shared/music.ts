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
