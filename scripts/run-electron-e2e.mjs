import { spawn } from "node:child_process";
import { createRequire } from "node:module";

const electronPath = createRequire(import.meta.url)("electron");
const environment = { ...process.env };
delete environment.ELECTRON_RUN_AS_NODE;

const flags = process.platform === "linux" ? ["--no-sandbox", "--disable-gpu"] : [];
const child = spawn(electronPath, [...flags, ...process.argv.slice(2)], {
  env: environment,
  stdio: "inherit",
  windowsHide: false,
});

child.on("close", (code, signal) => {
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
