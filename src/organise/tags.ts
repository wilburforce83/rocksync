import path from "node:path";
import { parseFromTokenizer } from "music-metadata";
import { FileTokenizer } from "strtok3";
import { openRegularFile } from "../filesystem/open";
import { validateRelativePath } from "../filesystem/path-guard";

// Reuse the no-follow handle, including for random access to tags at EOF.
class ReadOnlyTags extends FileTokenizer {
  static async open(filename: string, signal: AbortSignal) {
    const handle = await openRegularFile(filename);
    try {
      const { size } = await handle.stat();
      return new ReadOnlyTags(handle, {
        fileInfo: { path: filename, size },
        abortSignal: signal,
        maxBufferSize: 8 * 1024 * 1024,
      });
    } catch (error) {
      await handle.close();
      throw error;
    }
  }
}

export interface Credits {
  artist?: string;
  albumArtist?: string;
  compilation?: boolean;
  album?: string;
}

export interface TrackTags extends Credits {
  title?: string;
  track?: number;
  disc?: number;
  discs?: number;
  year?: number;
  genres?: string[];
  duration?: number;
}

export async function readCredits(filename: string, signal: AbortSignal): Promise<TrackTags> {
  const tokenizer = await ReadOnlyTags.open(filename, signal);
  try {
    const { common, format } = await parseFromTokenizer(tokenizer, {
      duration: false,
      skipCovers: true,
      maxMemoryAllocation: 8 * 1024 * 1024,
      signal,
    });
    // Some parsers return an empty result for an unrecognisable stream.
    // A valid untagged file still has a recognised container or audio.
    if (
      !format.hasAudio &&
      !format.container &&
      !format.tagTypes.length &&
      !Object.keys(common).length
    )
      throw new Error("No audio format or tags recognised.");
    return {
      artist: common.getArtist(),
      albumArtist: common.albumArtists?.join(", ") || common.albumArtist,
      compilation: common.compilation,
      album: common.album,
      title: common.title,
      track: common.trackNumber,
      disc: common.discNumber,
      discs: common.discTotal,
      year: common.year,
      genres: common.genres,
      duration: format.duration,
    };
  } finally {
    await tokenizer.close();
  }
}

export const key = (value: string) => value.normalize("NFC").toLowerCase();
export const clean = (value?: string) => value?.normalize("NFC").trim().replace(/\s+/gu, " ") || "";
function distinct(values: string[]) {
  return new Map(values.filter(Boolean).map((value) => [key(value), value]));
}
export function albumFolder(file: string) {
  let folder = path.posix.dirname(file);
  if (
    /^(?:cd|disc|disk)[ ._-]*\d+(?:\b|_)/i.test(path.posix.basename(folder)) &&
    folder.includes("/")
  )
    folder = path.posix.dirname(folder);
  return folder;
}

export const hasGuest = (artist: string) => /\b(?:feat(?:uring)?|ft)\.?\s/i.test(artist);

export function chooseArtist(tags: Credits[]) {
  const artists = tags.map((t) => clean(t.artist));
  const albums = distinct(
    tags.map((t) => clean(t.album).replace(/\s*[([]?(?:cd|disc|disk)\s*\d+[)\]]?$/i, "")),
  );
  if (albums.size > 1) throw new Error("Different album titles in this folder");
  const albumArtists = distinct(tags.map((t) => clean(t.albumArtist)));
  const useAlbum =
    artists.some((a) => !a || hasGuest(a)) ||
    distinct(artists).size !== 1 ||
    tags.some((t) => t.compilation) ||
    [...albumArtists.keys()].some((a) => /^(?:various(?: artists)?|v\.?a\.?)$/i.test(a));
  if (useAlbum && albumArtists.size !== 1)
    throw new Error(
      albumArtists.size
        ? "Conflicting Album Artist tags"
        : "No shared Album Artist for these tracks",
    );
  const credit = useAlbum ? [...albumArtists.values()][0] : artists[0];
  if (
    !credit ||
    /^(?:unknown(?: artist)?|<unknown>)$/i.test(credit) ||
    /[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(credit)
  )
    throw new Error("Missing or invalid artist");
  const artist = credit.replace(/[<>:"/\\|?*]+/g, "-").replace(/[. ]+$/, "");
  if (
    !artist ||
    artist.startsWith(".") ||
    !validateRelativePath(artist).ok ||
    Buffer.byteLength(artist) > 240
  )
    throw new Error("Artist is not a portable folder name");
  return { artist, reason: useAlbum ? "Album Artist" : "Artist" };
}
