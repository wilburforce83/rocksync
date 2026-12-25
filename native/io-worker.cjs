// GPL-3.0-or-later. File descriptors are owned and closed by the coordinator.
// Synchronous calls here cannot block Electron's event loop.
const { parentPort, workerData } = require("node:worker_threads");
const { createHash } = require("node:crypto");
const fs = require("node:fs");
const adapter = require(workerData.binding);
const buffer = Buffer.allocUnsafe(1024 * 1024);

function stream({ id, source, target, cancel, track }) {
  const hash = createHash("sha256");
  let bytes = 0;
  const check = () => {
    if (Atomics.load(cancel, 0)) throw new Error("Sync cancelled.");
  };
  while (true) {
    check();
    const count = fs.readSync(source, buffer, 0, buffer.length, bytes);
    if (!count) break;
    const chunk = buffer.subarray(0, count);
    hash.update(chunk);
    if (target !== undefined) {
      let written = 0;
      while (written < count) {
        check();
        const n = fs.writeSync(target, chunk, written, count - written, bytes + written);
        if (!n) throw new Error("Storage stopped accepting data.");
        written += n;
      }
    }
    bytes += count;
    if (track) parentPort.postMessage({ id, progress: BigInt(bytes) });
  }
  return { bytes: BigInt(bytes), sha256: hash.digest("hex") };
}
parentPort.on("message", (task) => {
  const { id } = task;
  try {
    let value;
    switch (task.kind) {
      case "macMount":
        value = adapter.macMount(task.root);
        break;
      case "stream":
        value = stream(task);
        break;
      case "describe":
        value = adapter.describe(task.root);
        break;
      case "move":
        value = adapter.move(task.source, task.target);
        break;
      default:
        throw new Error("Invalid transfer task.");
    }
    parentPort.postMessage({ id, value });
  } catch (error) {
    parentPort.postMessage({ id, error: error.message, code: error.code });
  }
});
