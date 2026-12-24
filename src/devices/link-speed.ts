import { execFile } from "node:child_process";
import { readFile, realpath } from "node:fs/promises";
import { promisify } from "node:util";
import type { MountedVolume } from "../shared/types";

const run = promisify(execFile);

// IOUSBHostFamilyDefinitions.h, tIOUSBHostConnectionSpeed (not USBDeviceSpeed).
const hostSpeedMbps: Record<number, number> = {
  1: 12,
  2: 1.5,
  3: 480,
  4: 5000,
  5: 10000,
  6: 20000,
};

export function macUsbMbps(registry: string, disk: string): number | undefined {
  // Follow the nearest USB device ancestor of the exact block device. Hubs and
  // neighbouring drives can have very different speeds.
  const stack: { indent: number; kind: string; speed?: number }[] = [];
  for (const line of registry.split("\n")) {
    const node = /^([ |]*)\+-o .*<class (\w+),/.exec(line);
    if (node) {
      const indent = node[1].length;
      while (stack.length && stack.at(-1)!.indent >= indent) stack.pop();
      stack.push({ indent, kind: node[2] });
      continue;
    }
    const current = stack.at(-1);
    if (current?.kind === "IOUSBHostDevice") {
      const property = /^[ |]*"USBSpeed" = (\d+)\s*$/.exec(line);
      if (property) current.speed = hostSpeedMbps[Number(property[1])];
    }
    if (current?.kind === "IOMedia" && /^[ |]*"BSD Name" = "([^"]+)"\s*$/.exec(line)?.[1] === disk)
      return stack
        .slice()
        .reverse()
        .find((node) => node.kind === "IOUSBHostDevice")?.speed;
  }
  return undefined;
}

export function linuxUsbDevice(blockPath: string): string | undefined {
  // Stop at the device above the interface (e.g. 2-1.3:1.0), never at a parent hub.
  return /^(\/sys\/devices\/.*\/usb\d+\/(?:\d+-[\d.]+\/)*(\d+-[\d.]+))\/\2:\d+\.\d+\//.exec(
    blockPath,
  )?.[1];
}

/** Optional display data, queried once per review, never during volume polling or copying. */
export async function readUsbMbps(volume?: MountedVolume): Promise<number | undefined> {
  const disk = volume?.usbDiskName;
  if (!volume?.isUSB || !disk) return undefined;
  try {
    if (process.platform === "darwin" && /^disk\d+(?:s\d+)*$/.test(disk)) {
      const { stdout } = await run(
        "/usr/sbin/ioreg",
        ["-p", "IOService", "-r", "-c", "IOUSBHostDevice", "-l", "-w", "0"],
        { timeout: 1500, maxBuffer: 4 * 1024 * 1024 },
      );
      return macUsbMbps(stdout, disk);
    }
    if (process.platform === "linux" && /^[a-zA-Z0-9_-]+$/.test(disk)) {
      const device = linuxUsbDevice(await realpath("/sys/class/block/" + disk));
      if (device) {
        const speed = Number(await readFile(device + "/speed", "utf8"));
        if (Number.isFinite(speed) && speed > 0) return speed;
      }
    }
  } catch {
    // Missing or inaccessible link metadata must never block a sync.
  }
  return undefined;
}
