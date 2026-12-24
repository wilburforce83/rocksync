import { spawn } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";

const electronPath = createRequire(import.meta.url)("electron");
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;

const flags =
  process.platform === "linux"
    ? ["--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--ozone-platform=headless"]
    : [];
const userDataDirectory = await mkdtemp(path.join(os.tmpdir(), "rocksync-electron-e2e-"));
const child = spawn(
  electronPath,
  [...flags, `--user-data-dir=${userDataDirectory}`, ...process.argv.slice(2)],
  {
    env: environment,
    stdio: "inherit",
    windowsHide: false,
  },
);

child.on("close", (code, signal) => {
  void rm(userDataDirectory, { recursive: true, force: true });
  if (code === null) {
    console.error(`${electronPath} exited with signal ${signal}`);
    process.exitCode = 1;
  } else {
    process.exitCode = code;
  }
});

for (const signal of ["SIGINT", "SIGTERM", "SIGUSR2"]) {
  process.on(signal, () => {
    if (!child.killed) child.kill(signal);
  });
}
