import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { readMacMount } from "../sync/io";

const execFileAsync = promisify(execFile);

export interface VolumeIdentity {
  value?: string;
  source: "os-volume-uuid" | "reported-device-id" | "unavailable";
  confidence: "high" | "medium" | "low";
  readOnly?: boolean;
  absent?: boolean;
}

function clean(value: string): string | undefined {
  const result = value.trim().replace(/^['"]|['"]$/g, "");
  return result && result !== "-" ? result : undefined;
}

function macUuid(value?: string): string | undefined {
  if (!value || !/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) return;
  if (value === "00000000-0000-0000-0000-000000000000") return;
  return value.toUpperCase();
}

// Some filesystems omit the UUID from Disk Arbitration. Only use diskutil
// for an exact kernel mount, and check the mount again in its response.
async function fallbackMacUuid(mountPath: string): Promise<string | undefined> {
  const result = await execFileAsync("/usr/sbin/diskutil", ["info", mountPath], {
    timeout: 2500,
    maxBuffer: 128 * 1024,
  });
  const mountedAt = result.stdout.match(/^\s*Mount Point\s*:[ \t]*(.+)$/im)?.[1];
  if (mountedAt !== mountPath) return;
  return macUuid(result.stdout.match(/^\s*Volume UUID\s*:\s*([a-f0-9-]+)\s*$/im)?.[1]);
}

async function linuxVolumeUuid(mountPath: string): Promise<string | undefined> {
  const direct = await execFileAsync("/usr/bin/findmnt", ["-no", "UUID", "-T", mountPath], {
    timeout: 2500,
    maxBuffer: 32 * 1024,
  }).catch(() => undefined);
  const uuid = clean(direct?.stdout ?? "");
  if (uuid) return uuid;
  const source = await execFileAsync("/usr/bin/findmnt", ["-no", "SOURCE", "-T", mountPath], {
    timeout: 2500,
    maxBuffer: 32 * 1024,
  }).catch(() => undefined);
  if (!source) return undefined;
  const result = await execFileAsync("/usr/bin/lsblk", ["-no", "UUID", source.stdout.trim()], {
    timeout: 2500,
    maxBuffer: 32 * 1024,
  }).catch(() => undefined);
  return clean(result?.stdout ?? "");
}

async function windowsVolumeUuid(mountPath: string): Promise<string | undefined> {
  const driveLetter = /^([A-Za-z]):[\\/]?$/.exec(mountPath)?.[1];
  if (!driveLetter) return undefined;
  const command = `$v = Get-Volume -DriveLetter '${driveLetter}'; if ($null -ne $v.UniqueId) { $v.UniqueId } else { $v.ObjectId }`;
  const result = await execFileAsync(
    "powershell.exe",
    ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", command],
    { timeout: 2500, maxBuffer: 32 * 1024 },
  ).catch(() => undefined);
  return clean(result?.stdout ?? "");
}

export async function identifyMountedVolume(
  mountPath: string,
  reportedDeviceId?: string | null,
): Promise<VolumeIdentity> {
  let readOnly: boolean | undefined;
  let absent = false;
  try {
    let uuid: string | undefined;
    if (process.platform === "darwin") {
      const mount = await readMacMount(mountPath);
      if (mount) {
        readOnly = mount.readOnly;
        uuid = macUuid(mount.uuid) ?? (await fallbackMacUuid(mountPath));
      } else absent = true;
    } else if (process.platform === "win32") uuid = await windowsVolumeUuid(mountPath);
    else if (process.platform === "linux") uuid = await linuxVolumeUuid(mountPath);
    if (uuid)
      return { value: `uuid:${uuid}`, source: "os-volume-uuid", confidence: "high", readOnly };
  } catch {
    // Fall through to the reported device identifier. A mount path is never an identity.
  }
  if (reportedDeviceId?.trim()) {
    return {
      value: `reported:${reportedDeviceId.trim()}`,
      source: "reported-device-id",
      confidence: "medium",
      readOnly,
      absent,
    };
  }
  return { source: "unavailable", confidence: "low", readOnly, absent };
}
