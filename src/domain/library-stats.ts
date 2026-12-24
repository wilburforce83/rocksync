import type { ScanEntry } from "../shared/types";

const AUDIO_EXTENSIONS = new Set([
  ".flac",
  ".mp3",
  ".ogg",
  ".opus",
  ".wav",
  ".m4a",
  ".aac",
  ".aiff",
  ".aif",
  ".wv",
  ".ape",
  ".mpc",
]);

export interface CollectionStats {
  songs: number;
  albums: number;
}

export function isAudioPath(relativePath: string): boolean {
  const name = relativePath.split("/").at(-1) ?? relativePath;
  const extension = name.slice(name.lastIndexOf(".")).toLocaleLowerCase();
  return AUDIO_EXTENSIONS.has(extension);
}

export function getCollectionStats(entries: ScanEntry[]): CollectionStats {
  const albums = new Set<string>();
  let songs = 0;
  for (const entry of entries) {
    if (entry.kind !== "file" || !isAudioPath(entry.relativePath)) continue;
    songs += 1;
    const parts = entry.relativePath.split("/");
    parts.pop();
    albums.add(parts.join("/") || "(root)");
  }
  return { songs, albums: albums.size };
}
