import { describe, expect, it } from "vitest";
import { linuxUsbDevice, macUsbMbps } from "../../src/devices/link-speed";
import { createImmutablePlan } from "../../src/domain/plan";
import { previewSeconds, remainingSeconds, selectedTransfers } from "../../src/domain/transfer";
import type { PlanOperation, SyncProgress } from "../../src/shared/types";
import { TransferMeter } from "../../src/sync/transfer-meter";

const add: PlanOperation = {
  id: "add:1",
  action: "add",
  direction: "outbound",
  relativePath: "track.mp3",
  requiresApproval: true,
  approved: true,
  reason: "selected",
  bytes: 20000000n,
};
const second = { ...add, id: "add:2", relativePath: "another.mp3" };
const incoming: PlanOperation = {
  ...add,
  id: "import:3",
  action: "import",
  direction: "inbound",
  approved: false,
};
const remove: PlanOperation = { ...add, id: "remove:4", action: "remove", direction: "device" };
const plan = createImmutablePlan({
  id: "job",
  profileId: "player",
  libraryRoot: "/library",
  deviceMusicRoot: "/player",
  libraryScanGeneration: "library",
  deviceScanGeneration: "player",
  operations: [add, second, incoming, remove],
  blocked: false,
  blockReasons: [],
});

describe("transfer estimates", () => {
  it("prices only selected copies, never infers throughput from a link or a different direction", () => {
    const totals = selectedTransfers(plan.operations);
    expect(totals).toEqual({ count: 3, inbound: 0n, outbound: 40000000n, bytes: 40000000n });
    expect(previewSeconds(totals, { usbMbps: 480 })).toBeUndefined();
    const history = { outboundBps: 2000000, inboundBps: 1000000 };
    expect(previewSeconds(totals, history)).toBe(20);
    const mixed = selectedTransfers(plan.operations, new Set([add.id, incoming.id]));
    expect(previewSeconds(mixed, { outboundBps: 2000000 })).toBeUndefined();
    expect(previewSeconds(mixed, history)).toBe(30);
    expect(previewSeconds(selectedTransfers([remove]), history)).toBeUndefined();
  });

  it("counts only committed bytes, throttles activity and always sends the final item", () => {
    let now = 0;
    const events: SyncProgress[] = [];
    const meter = new TransferMeter(
      plan,
      (event) => events.push(event),
      () => now,
    );
    meter.report(add, "preparing");
    now = 150;
    meter.report(add, "staging", 1n);
    expect(events).toHaveLength(1);
    for (const phase of ["staging", "checking-stage", "writing", "checking-file"] as const) {
      now += 1000;
      meter.report(add, phase, add.bytes);
      expect(events.at(-1)?.verifiedBytes).toBe(0n);
      expect(remainingSeconds(events.at(-1)!)).toBeUndefined();
    }
    now = 10000;
    meter.report(add, "committed", add.bytes);
    expect(events.at(-1)).toMatchObject({
      completed: 1,
      total: 3,
      verifiedBytes: add.bytes,
      totalBytes: 40000000n,
      recentBps: 2000000,
      averageBps: 2000000,
    });
    expect(remainingSeconds(events.at(-1)!)).toBe(10);
    now += 20000;
    meter.report(second, "committed", second.bytes);
    meter.report(remove, "committed", remove.bytes);
    expect(events.at(-1)).toMatchObject({ completed: 3, verifiedBytes: 40000000n });
    expect(remainingSeconds(events.at(-1)!)).toBeUndefined();
  });

  it("tracks changes in sustained speed and isolates renderer failures", () => {
    let now = 0;
    const events: SyncProgress[] = [];
    const meter = new TransferMeter(
      { ...plan, operations: Array(14).fill(add) },
      (event) => {
        events.push(event);
        throw new Error("renderer closed");
      },
      () => now,
    );
    now += 2000;
    meter.report(add, "committed", add.bytes);
    for (let i = 0; i < 12; i++) {
      now += 10000;
      meter.report(add, "committed", add.bytes);
    }
    expect(events.at(-1)?.recentBps).toBe(2000000);
    expect(events.at(-1)?.averageBps).toBeGreaterThan(2000000);
    expect(remainingSeconds(events.at(-1)!)).toBeLessThan(10);
  });
});

describe("USB link identification", () => {
  it("uses the exact disk's nearest macOS host device, ignoring a hub or neighbouring device", () => {
    const registry = [
      "+-o Hub  <class IOUSBHostDevice, id 1>",
      '  | "USBSpeed" = 5',
      "  +-o Player  <class IOUSBHostDevice, id 2>",
      '    | "USBSpeed" = 3',
      "    +-o Media  <class IOMedia, id 3>",
      '        "BSD Name" = "disk10"',
      "  +-o Other  <class IOUSBHostDevice, id 4>",
      '    | "USBSpeed" = 7',
      "    +-o Media  <class IOMedia, id 5>",
      '        "BSD Name" = "disk1"',
    ].join("\n");
    expect(macUsbMbps(registry, "disk10")).toBe(480);
    expect(macUsbMbps(registry, "disk1")).toBeUndefined();
    expect(macUsbMbps(registry, "disk2")).toBeUndefined();
  });

  it("looks up the Linux device above the storage interface only", () => {
    const device = "/sys/devices/pci0000:00/usb2/2-1/2-1.3";
    expect(linuxUsbDevice(device + "/2-1.3:1.0/host4/target4:0:0/block/sdb")).toBe(device);
    expect(linuxUsbDevice("/sys/devices/virtual/block/loop0")).toBeUndefined();
  });
});
