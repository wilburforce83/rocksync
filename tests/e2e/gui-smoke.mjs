import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const preload = path.join(root, "tests/e2e/preload.cjs");
console.log(
  `Electron e2e bootstrap: type=${process.type ?? "unknown"} version=${process.versions.electron ?? "none"} platform=${process.platform}`,
);
const server = await createServer({
  root,
  configFile: path.join(root, "vite.renderer.config.mts"),
  server: { host: "127.0.0.1", port: 0, strictPort: false },
});
await server.listen();
const address = server.httpServer.address();
const port = typeof address === "object" && address ? address.port : 5173;
console.log(`GUI e2e Vite server listening on ${port}`);

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
if (process.platform === "linux") app.commandLine.appendSwitch("no-sandbox");

function withTimeout(promise, label, milliseconds = 15_000) {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label} timed out after ${milliseconds} ms`)),
        milliseconds,
      ),
    ),
  ]);
}

let window;
try {
  await withTimeout(app.whenReady(), "Electron ready");
  console.log("GUI e2e Electron ready");
  window = new BrowserWindow({
    show: false,
    width: 1180,
    height: 760,
    webPreferences: { contextIsolation: true, nodeIntegration: false, preload },
  });
  console.log("GUI e2e loading renderer");
  await withTimeout(window.loadURL(`http://127.0.0.1:${port}/index.html`), "Renderer load");
  console.log("GUI e2e renderer loaded");
  const initial = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(initial, /Master library/);
  assert.match(initial, /Synthetic Clip Zip/);
  assert.doesNotMatch(initial, /Read-only image/);

  await window.webContents.executeJavaScript(
    "document.querySelector('.readOnlyToggle input')?.click();",
  );
  const withReadOnly = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(withReadOnly, /Read-only image/);
  await window.webContents.executeJavaScript(
    "document.querySelector('.readOnlyToggle input')?.click();",
  );

  await window.webContents.executeJavaScript(
    "document.querySelector('button')?.click(); document.querySelectorAll('button')[1]?.click();",
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  const afterLibrary = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(afterLibrary, /1 song/);
  assert.match(afterLibrary, /Artist/);
  assert.doesNotMatch(afterLibrary, /track\.mp3/);

  await window.webContents.executeJavaScript(
    "document.querySelector('[aria-label=\"Expand Artist\"]')?.click();",
  );
  const expandedLibrary = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(expandedLibrary, /track\.mp3/);
  await window.webContents.executeJavaScript(
    "document.querySelector('[aria-label=\"Collapse Artist\"]')?.click();",
  );
  const collapsedLibrary = await window.webContents.executeJavaScript("document.body.innerText");
  assert.doesNotMatch(collapsedLibrary, /track\.mp3/);

  await window.webContents.executeJavaScript(`
    [...document.querySelectorAll('button.volumeRow')]
      .find((button) => button.textContent.includes('Unregistered Clip Zip'))?.click();
  `);
  await new Promise((resolve) => setTimeout(resolve, 100));
  await window.webContents.executeJavaScript(
    "[...document.querySelectorAll('button')].find((button) => button.textContent.includes('Set up selected device'))?.click();",
  );
  const setupDialog = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(setupDialog, /Set up Unregistered Clip Zip/);

  await window.webContents.executeJavaScript(`
    window.confirm = () => true;
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent.includes('Choose music folder'))?.click();
  `);
  await new Promise((resolve) => setTimeout(resolve, 100));
  const afterSetup = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(afterSetup, /Unregistered Clip Zip registered and scanned/);
  assert.match(afterSetup, /Not in library/);

  await window.webContents.executeJavaScript(
    "document.querySelector('[aria-label=\"Toggle light and dark theme\"]')?.click();",
  );
  const theme = await window.webContents.executeJavaScript(
    "document.documentElement.dataset.theme",
  );
  assert.equal(theme, "dark");

  await window.webContents.executeJavaScript(
    "[...document.querySelectorAll('button')].find((button) => button.textContent.includes('Review details'))?.click();",
  );
  await new Promise((resolve) => setTimeout(resolve, 100));
  const review = await window.webContents.executeJavaScript("document.body.innerText");
  assert.match(review, /Review sync details/);
  assert.match(review, /Add or update on device/);

  if (process.env.ROCKSYNC_CAPTURE_SCREENSHOTS === "1") {
    const screenshots = path.join(root, "docs", "screenshots");
    await mkdir(screenshots, { recursive: true });
    const image = await window.capturePage();
    await writeFile(path.join(screenshots, "workbench-review.png"), image.toPNG());
  }

  window.setSize(900, 600);
  const size = window.getSize();
  assert.deepEqual(size, [900, 600]);
  console.log(
    "RockSync Electron GUI smoke: first launch, synthetic scan, theme, plan review and resize passed.",
  );
} finally {
  window?.destroy();
  await server.close();
  if (app.isReady()) app.quit();
  else app.exit(1);
}
