import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface VolumeIdentity {
  value?: string;
  source: "os-volume-uuid" | "reported-device-id" | "unavailable";
  confidence: "high" | "medium" | "low";
}

function clean(value: string): string | undefined {
  const result = value.trim().replace(/^['"]|['"]$/g, "");
  return result && result !== "-" ? result : undefined;
}

function parseFirstUuid(output: string): string | undefined {
  const match = output.match(/(?:volume uuid|uuid|uniqueid)\s*[:=]\s*([^\s]+)/i);
  return clean(match?.[1] ?? output.split(/\r?\n/).find((line) => line.trim()) ?? "");
}

async function macVolumeUuid(mountPath: string): Promise<string | undefined> {
  const result = await execFileAsync("/usr/sbin/diskutil", ["info", mountPath], {
    timeout: 2500,
    maxBuffer: 128 * 1024,
  });
  return parseFirstUuid(result.stdout);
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
  try {
    const uuid =
      process.platform === "darwin"
        ? await macVolumeUuid(mountPath)
        : process.platform === "win32"
          ? await windowsVolumeUuid(mountPath)
          : process.platform === "linux"
            ? await linuxVolumeUuid(mountPath)
            : undefined;
    if (uuid) return { value: `uuid:${uuid}`, source: "os-volume-uuid", confidence: "high" };
  } catch {
    // Fall through to the reported device identifier. A mount path is never an identity.
  }
  if (reportedDeviceId?.trim()) {
    return {
      value: `reported:${reportedDeviceId.trim()}`,
      source: "reported-device-id",
      confidence: "medium",
    };
  }
  return { source: "unavailable", confidence: "low" };
}
