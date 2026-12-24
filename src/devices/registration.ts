import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { z } from "zod";
import { normaliseRelativePath } from "../domain/selection";
import {
  assertContained,
  isProtectedComponent,
  validateRelativePath,
} from "../filesystem/path-guard";
import { assertNoLinkComponents } from "../filesystem/paths";
import type { DeviceMarker, DeviceProfile } from "../shared/types";

export const DEVICE_MARKER_NAME = ".rocksync-device.json";
const markerSchema = z
  .object({ schemaVersion: z.literal(1), markerId: z.string().uuid() })
  .strict();

async function assertRealDirectory(directory: string): Promise<void> {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink())
    throw new Error("The authorised path must be a real directory.");
}

export async function readDeviceMarker(musicRoot: string): Promise<DeviceMarker | undefined> {
  const markerPath = path.join(musicRoot, DEVICE_MARKER_NAME);
  try {
    const stat = await fs.lstat(markerPath);
    if (!stat.isFile() || stat.isSymbolicLink())
      throw new Error("The RockSync device marker is not a regular file.");
    const contents = await fs.readFile(markerPath, "utf8");
    return markerSchema.parse(JSON.parse(contents));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    if (error instanceof z.ZodError || error instanceof SyntaxError)
      throw new Error("The RockSync device marker is invalid.");
    throw error;
  }
}

export interface RegisterDeviceInput {
  volumeRoot: string;
  musicRelativePath: string;
  label: string;
  volumeId?: string;
}

export async function registerDevice(input: RegisterDeviceInput): Promise<DeviceProfile> {
  const volumeRoot = path.resolve(input.volumeRoot);
  await assertRealDirectory(volumeRoot);
  const relative = normaliseRelativePath(input.musicRelativePath);
  if (relative && relative.split("/").some(isProtectedComponent))
    throw new Error("Choose a non-protected music directory on or below the volume root.");
  if (relative) {
    const check = validateRelativePath(relative);
    if (!check.ok) throw new Error(check.reason);
  }
  const musicRoot = path.resolve(volumeRoot, ...relative.split("/"));
  assertContained(volumeRoot, musicRoot);
  await assertNoLinkComponents(volumeRoot, musicRoot, false);
  await assertRealDirectory(musicRoot);
  const markerPath = path.join(musicRoot, DEVICE_MARKER_NAME);
  const marker: DeviceMarker = { schemaVersion: 1, markerId: randomUUID() };
  const handle = await fs.open(markerPath, "wx");
  try {
    await handle.writeFile(`${JSON.stringify(marker, null, 2)}\n`, "utf8");
    await handle.sync();
  } finally {
    await handle.close();
  }
  return {
    id: randomUUID(),
    label: input.label.trim() || "RockSync device",
    markerId: marker.markerId,
    volumeId: input.volumeId,
    authorisedMusicPath: relative,
    autoSyncEnabled: false,
  };
}
