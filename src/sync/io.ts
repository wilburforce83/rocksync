import path from "node:path";
import type { FileHandle } from "node:fs/promises";
import { Worker } from "node:worker_threads";

export interface Capabilities {
  exclusive: boolean;
  fat: boolean;
  exfat: boolean;
}
type Digest = { bytes: bigint; sha256: string };
type Task =
  | { kind: "macMount"; root: string }
  | { kind: "describe"; root: string }
  | { kind: "move"; source: string; target: string }
  | { kind: "stream"; source: number; target?: number; cancel: Int32Array; track: boolean };
type Reply = { id: number; progress?: bigint; error?: string; code?: string; value: unknown };
type Pending = {
  done: (reply: Reply) => void;
  fail: (error: Error) => void;
  progress?: (bytes: bigint) => void;
};

// A long, synchronous stream on the copy worker must not starve volume checks.
type Queue = { worker?: Worker; pending: Map<number, Pending> };
const transfers: Queue = { pending: new Map() };
// Independent read queues allow one comparison stream on each root. All writes
// still share the single transfer queue, separate from mount discovery.
const libraryReads: Queue = { pending: new Map() };
const discovery: Queue = { pending: new Map() };
let nextId = 0;
function startWorker(queue: Queue) {
  const { pending } = queue;
  const root = path.resolve(__dirname, "../..");
  const packaged = path.basename(root) === "app.asar";
  const dir = packaged ? path.dirname(root) : path.join(root, "native");
  const binding = path.join(dir, packaged ? "" : "build/Release", "rocksync_commit.node");
  const instance = new Worker(path.join(dir, "io-worker.cjs"), { workerData: { binding } });
  let failure: Error | undefined;
  instance.on("message", (message: Reply) => {
    const item = pending.get(message.id);
    if (!item) return;
    if (message.progress !== undefined) {
      item.progress?.(message.progress);
      return;
    }
    pending.delete(message.id);
    if (!pending.size) instance.unref();
    item.done(message);
  });
  instance.on("error", (error) => {
    failure = error instanceof Error ? error : new Error("Transfer worker failed.");
  });
  instance.on("exit", () => {
    if (queue.worker !== instance) return;
    queue.worker = undefined;
    for (const item of pending.values())
      item.fail(failure ?? new Error("Transfer worker stopped."));
    pending.clear();
  });
  return instance;
}

function request<T>(
  task: Task,
  progress?: (bytes: bigint) => void,
  queue = task.kind === "macMount" ? discovery : transfers,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const { pending } = queue;
    const instance = (queue.worker ??= startWorker(queue));
    const id = ++nextId;
    instance.ref();
    pending.set(id, {
      progress,
      fail: reject,
      done: (reply) => {
        if (reply.error) reject(Object.assign(new Error(reply.error), { code: reply.code }));
        else resolve(reply.value as T);
      },
    });
    try {
      instance.postMessage({ ...task, id });
    } catch (error) {
      pending.delete(id);
      if (!pending.size) instance.unref();
      reject(error);
    }
  });
}

export function readMacMount(root: string) {
  return request<{ uuid?: string; readOnly: boolean } | undefined>({ kind: "macMount", root });
}
export function describeVolume(root: string) {
  return request<Capabilities>({ kind: "describe", root });
}
export async function moveExclusive(source: string, target: string) {
  const result = await request<string>({ kind: "move", source, target });
  if (result === "exists") throw new Error("Destination exists. Exclusive move refused.");
  if (result !== "ok" && result !== "unsupported")
    throw new Error("Exclusive move failed. " + result);
  return result;
}

export async function streamFile(
  source: FileHandle,
  target?: FileHandle,
  signal?: AbortSignal,
  progress?: (bytes: bigint) => void,
  comparisonRoot?: "library" | "device",
) {
  const cancel = new Int32Array(new SharedArrayBuffer(4));
  const stop = () => Atomics.store(cancel, 0, 1);
  if (signal?.aborted) stop();
  signal?.addEventListener("abort", stop, { once: true });
  let observerError: unknown;
  try {
    const result = await request<Digest>(
      { kind: "stream", source: source.fd, target: target?.fd, cancel, track: !!progress },
      (bytes) => {
        try {
          progress?.(bytes);
        } catch (error) {
          observerError = error;
          stop();
        }
      },
      comparisonRoot === "library" && !target ? libraryReads : transfers,
    );
    if (observerError) throw observerError;
    if (signal?.aborted) throw new Error("Sync cancelled.");
    return result;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}
