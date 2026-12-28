// Launch the executable extracted from the actual distributable, not development Electron.
// Chromium's inherited pipes keep the test local without opening a debugging port.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { access, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { checkMedia } from "./media-smoke.cjs";

const executable = path.resolve(process.argv[2]);
await access(executable);
const profile = await mkdtemp(path.join(tmpdir(), "rocksync-release-test-"));
const child = spawn(executable, ["--user-data-dir=" + profile, "--remote-debugging-pipe"], {
  stdio: ["ignore", "inherit", "inherit", "pipe", "pipe"],
});
const exited = once(child, "exit");
const input = child.stdio[3];
const output = child.stdio[4].setEncoding("utf8");
let id = 0;
let buffer = "";
const replies = output[Symbol.asyncIterator]();

// Requests are sequential. Ignore unrelated notifications from Chromium.
async function request(method, params = {}, sessionId) {
  input.write(JSON.stringify({ id: ++id, method, params, sessionId }) + "\0");
  for (;;) {
    const end = buffer.indexOf("\0");
    if (end === -1) {
      const next = await replies.next();
      if (next.done) throw new Error("The packaged app closed its debugging pipe");
      buffer += next.value;
      continue;
    }
    const message = JSON.parse(buffer.slice(0, end));
    buffer = buffer.slice(end + 1);
    if (message.id !== id) continue;
    assert.ifError(message.error);
    return message.result;
  }
}

async function exercise() {
  let page;
  while (!page) {
    await delay(100);
    const { targetInfos } = await request("Target.getTargets");
    page = targetInfos.find(
      (t) => t.type === "page" && t.url.includes("/app.asar/.vite/renderer/"),
    );
  }
  const { sessionId } = await request("Target.attachToTarget", {
    targetId: page.targetId,
    flatten: true,
  });
  async function evaluate(expression) {
    const response = await request(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    assert.equal(response.exceptionDetails, undefined, response.result.description);
    return response.result.value;
  }
  await access(path.join(profile, "rocksync.sqlite"));
  while (!(await evaluate("Boolean(document.querySelector('.appToolbar') && window.rocksync)")))
    await delay(100);
  assert.equal(
    await evaluate("window.rocksync.getSnapshot(true).then(s=>s.deviceProfiles.length)"),
    0,
  );
  await evaluate(
    "[...document.querySelectorAll('.appToolbar button')].find(b=>b.textContent.includes('Help')).click()",
  );
  while (!(await evaluate("Boolean(document.querySelector('.helpPanel'))"))) await delay(50);
  const images = await evaluate(
    "Promise.all([...document.querySelectorAll('.helpPanel img')].map(async i=>{await i.decode();return i.naturalWidth>0}))",
  );
  assert.deepEqual(images, [true, true, true]);
  console.log("Release executable, fresh database, preload, workbench and Help images passed.");

  const library = await mkdtemp(path.join(profile, "synthetic-library-"));
  const database = new DatabaseSync(path.join(profile, "rocksync.sqlite"));
  try {
    database.prepare("INSERT INTO library(id,root_path) VALUES ('primary-library',?)").run(library);
  } finally {
    database.close();
  }
  await evaluate("window.rocksync.getSnapshot(true).then(() => true)");
  await checkMedia(library, evaluate);
}

const timeout = setTimeout(() => child.kill("SIGKILL"), 60000);
try {
  await Promise.race([
    exercise(),
    exited.then(([code, signal]) => {
      throw new Error("Release executable exited early " + (signal ?? code));
    }),
  ]);
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill();
  await exited;
  input.destroy();
  output.destroy();
  clearTimeout(timeout);
  await rm(profile, { recursive: true, force: true, maxRetries: 5 });
}
