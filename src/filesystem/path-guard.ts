import path from "node:path";
import { normaliseRelativePath } from "../domain/selection";

export const AUDIO_EXTENSIONS = new Set([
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

export const SIDECAR_NAMES = new Set([
  "cover.jpg",
  "cover.jpeg",
  "cover.png",
  "folder.jpg",
  "folder.png",
]);

const MAX_PORTABLE_COMPONENT_LENGTH = 240;
const MAX_PORTABLE_RELATIVE_PATH_LENGTH = 240;

const PROTECTED_COMPONENTS = new Set([
  ".rockbox",
  ".trashes",
  ".spotlight-v100",
  ".fseventsd",
  "$recycle.bin",
  "system volume information",
  ".git",
]);

export function isProtectedComponent(component: string): boolean {
  const lower = component.toLowerCase();
  return PROTECTED_COMPONENTS.has(lower) || component === ".DS_Store" || component.startsWith("._");
}

export function isAllowedMusicFile(relativePath: string): boolean {
  const basename = path.posix.basename(relativePath);
  if (isProtectedComponent(basename) || basename === ".rocksync-device.json") return false;
  return (
    AUDIO_EXTENSIONS.has(path.posix.extname(basename).toLocaleLowerCase()) ||
    SIDECAR_NAMES.has(basename.toLocaleLowerCase()) ||
    basename.toLocaleLowerCase().endsWith(".cue")
  );
}

export function validateRelativePath(
  relativePath: string,
): { ok: true; path: string } | { ok: false; reason: string } {
  try {
    const normalised = normaliseRelativePath(relativePath);
    if (!normalised) return { ok: false, reason: "The path is empty." };
    const components = normalised.split("/");
    if (
      normalised.length > MAX_PORTABLE_RELATIVE_PATH_LENGTH ||
      components.some((component) => component.length > MAX_PORTABLE_COMPONENT_LENGTH)
    ) {
      return { ok: false, reason: "The path is too long for the portable filesystem policy." };
    }
    if (components.some((component) => isProtectedComponent(component))) {
      return { ok: false, reason: "Protected system or Rockbox path." };
    }
    if (components.some((component) => component.startsWith("."))) {
      return { ok: false, reason: "Hidden and app-owned paths are not portable music paths." };
    }
    if (components.some((component) => component.endsWith(" ") || component.endsWith("."))) {
      return { ok: false, reason: "Trailing dots and spaces are not portable." };
    }
    if (
      components.some((component) =>
        /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\..*)?$/i.test(component),
      )
    ) {
      return { ok: false, reason: "Reserved Windows filename." };
    }
    if (components.some((component) => component.includes(":") || component.includes("\0"))) {
      return { ok: false, reason: "Alternate streams and invalid path syntax are not allowed." };
    }
    return { ok: true, path: normalised };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "Invalid relative path." };
  }
}

export function assertContained(root: string, candidate: string): void {
  const rootResolved = path.resolve(root);
  const candidateResolved = path.resolve(candidate);
  const relative = path.relative(rootResolved, candidateResolved);
  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error("Path escapes the authorised root.");
  }
}
