import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { app, BrowserWindow } from "electron";
import { setTimeout as delay } from "node:timers/promises";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const preload = path.join(root, "tests/e2e/preload.cjs");
app.disableHardwareAcceleration();
const timeout = setTimeout(() => {
  console.error("GUI test timed out");
  app.exit(1);
}, 60000);

async function run() {
  await app.whenReady();
  const { build } = await import("vite");
  const outDir = path.join(app.getPath("userData"), "renderer");
  await build({
    configFile: path.join(root, "vite.renderer.config.mts"),
    base: "./",
    build: { outDir, emptyOutDir: true },
    logLevel: "warn",
  });
  const window = new BrowserWindow({
    show: false,
    width: 1180,
    height: 760,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false,
      preload,
    },
  });
  const errors = [];
  window.webContents.on("render-process-gone", (_event, details) => errors.push(details.reason));
  window.webContents.on("preload-error", (_event, _file, error) => errors.push(error.message));
  window.webContents.on("console-message", (details) => {
    if (details.level === "error") errors.push(details.message);
  });
  const evaluate = (source) => window.webContents.executeJavaScript(source);
  async function waitFor(expression) {
    for (let attempt = 0; attempt < 100; attempt++) {
      if (await evaluate("Boolean(" + expression + ")")) return;
      await delay(50);
    }
    throw new Error(
      "Missing " +
        expression +
        " " +
        errors.join(" ") +
        " " +
        (await evaluate("document.body.innerText.slice(-500)")),
    );
  }
  async function click(selector, text = "") {
    const el = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(b=>!b.disabled && b.textContent.includes(${JSON.stringify(text)}))`;
    await waitFor(el);
    await evaluate(el + ".click()");
  }
  async function visible(selector) {
    await waitFor(`document.querySelector('${selector}')`);
    const rect = await evaluate(`(() => {
      const el = document.querySelector('${selector}');
      const {top, bottom, left, right, width, height} = el.getBoundingClientRect();
      return {top, bottom, left, right, vw: innerWidth, vh: innerHeight,
        hit: el.contains(document.elementFromPoint(left+width/2,top+height/2))};
    })()`);
    console.log(selector, rect);
    assert.ok(
      rect.top >= 0 &&
        rect.bottom <= rect.vh &&
        rect.left >= 0 &&
        rect.right <= rect.vw &&
        rect.hit,
      selector + " must be visible and hit-testable",
    );
  }
  await window.loadFile(path.join(outDir, "index.html"));
  await waitFor("document.body.textContent.includes('Synthetic Clip Zip')");
  await evaluate("window.confirm = () => true; true");
  const body = () => evaluate("document.body.textContent");
  assert.match(await body(), /Master library/);
  assert.doesNotMatch(await body(), /auto-adds/i);
  assert.equal(await evaluate("document.documentElement.dataset.theme"), "dark");
  assert.doesNotMatch(await body(), /Read-only image/);
  await click("button.volumeRow", "Synthetic Clip Zip");
  await waitFor(
    "document.querySelector('.libraryPane .treeStatus')?.textContent === 'Partially on device'",
  );
  const badgeColour = () =>
    evaluate("getComputedStyle(document.querySelector('.libraryPane .treeStatus')).color");
  assert.equal(await badgeColour(), "rgb(240, 151, 146)");
  await click(".statusBar button", "Resolve sync issue");
  await waitFor("document.querySelector('.recoveryOperation')");
  await click(".recoveryHint button", "Show technical details");
  await waitFor("document.querySelectorAll('.recoveryOperation').length === 88");
  await waitFor(
    "document.querySelector('.recoveryList').scrollHeight > document.querySelector('.recoveryList').clientHeight",
  );
  await visible(".recoveryPanel .reviewHeader button");
  await visible(".recoveryCleanupAll");
  await click(".recoveryPanel button", "Close");
  await click(".statusBar .reviewButton");
  await visible(".recoveryCleanupAll");
  await evaluate("document.querySelector('dialog').requestClose()");
  await waitFor("!document.querySelector('.reviewOverlay')");
  await click(".statusBar .syncButton");
  await waitFor("document.body.textContent.includes('Test journal unavailable')");
  await click("button", "Try again");
  await visible(".recoveryCleanupAll");
  await click(".recoveryCleanupAll");
  await waitFor("!document.querySelector('.reviewOverlay')");
  await click(".statusBar .syncButton");
  await visible(".syncSummaryPanel .syncButton");
  assert.match(await body(), /USB link 480 Mb\/s/);
  assert.match(await body(), /Previous sync 2.00 MB\/s/);
  assert.match(await body(), /Estimated transfer · 2 min/);
  await click(".syncSummaryPanel button", "Review details");
  await visible(".reviewPanel .reviewHeader button");
  await click(".reviewOperation:last-child input");
  await waitFor("document.body.textContent.includes('Estimated transfer · under 1 min')");
  await click(".reviewPanel button", "Close");
  await click(".statusBar .syncButton");
  await click(".syncSummaryPanel .syncButton");
  await visible(".transferStrip progress");
  await waitFor("document.querySelector('.libraryPane .treeStatus')?.textContent === 'On device'");
  assert.equal(await badgeColour(), "rgb(131, 198, 154)");
  assert.match(await body(), /Verifying copy/);
  assert.match(await body(), /Recent 1.00 MB\/s/);
  assert.match(await body(), /Average 2.00 MB\/s/);
  assert.match(await body(), /2 min left · ETA/);
  assert.equal(await evaluate("document.querySelector('.transferStrip progress').value"), 1 / 7);
  window.setSize(900, 600);
  await waitFor("innerWidth<=900");
  await visible(".transferEta");
  await visible(".statusBar button:not([disabled])");
  await click(".statusBar .syncButton", "Stop after this file");
  await waitFor("document.body.textContent.includes('Stopping…')");
  await visible(".statusBar .syncButton");
  window.webContents.send("fixture:finish");
  await waitFor("document.body.textContent.includes('Sync stopped after 1 item')");
  await click(".statusBar .syncButton", "Resume sync");
  await click(".syncSummaryPanel .syncButton");
  await visible(".transferStrip progress");
  window.webContents.send("fixture:finish");
  await waitFor("document.body.textContent.includes('Synchronised 2 items')");
  assert.ok(await evaluate("!document.querySelector('.transferStrip')"));
  window.setSize(1180, 760);
  await click(".readOnlyToggle input");
  assert.match(await body(), /Read-only image/);
  await click(".readOnlyToggle input");
  await click(".toolbarActions button", "Change library");
  await click(".toolbarActions button", "Scan");
  await waitFor("document.body.textContent.includes('2 songs')");
  assert.doesNotMatch(await body(), /track\.mp3/);
  await click('.libraryPane [aria-label="Expand Artist"]');
  await click('.libraryPane [aria-label="Expand Artist/Album"]');
  assert.match(await body(), /track\.mp3/);
  await click('.libraryPane [aria-label="Select Artist"]');
  await click('.libraryPane [aria-label="Deselect Artist/Album"]');
  await click('.libraryPane [aria-label="Expand Artist/Second"]');
  await click('.libraryPane [aria-label="Expand Artist/Second/Disc 1"]');
  await waitFor(
    "document.querySelector('.libraryPane [aria-label=\"Deselect Artist/Second/Disc 1/song.flac\"]').checked",
  );
  await click('.libraryPane [aria-label="Select Artist/Album/track.mp3"]');
  await waitFor(
    "document.querySelector('.libraryPane [aria-label=\"Select Artist\"]').indeterminate",
  );
  await click('.deviceTree [aria-label="Expand Artist"]');
  await click('.deviceTree [aria-label="Expand Artist/Album"]');
  await click('.deviceTree [aria-label="Expand Artist/Second"]');
  await click('.deviceTree [aria-label="Expand Artist/Second/Disc 1"]');
  await waitFor(
    "document.querySelector('.deviceTree [aria-label=\"Deselect Artist/Second/Disc 1/song.flac for sync\"]').checked",
  );
  await click('.deviceTree [aria-label="Deselect Artist/Album/track.mp3 for sync"]');
  await waitFor(
    "document.querySelector('.libraryPane [aria-label=\"Select Artist/Album/track.mp3\"]')",
  );
  await click('.deviceTree [aria-label="Select Artist for sync"]');
  await waitFor(
    "document.querySelector('.libraryPane [aria-label=\"Deselect Artist/Album/cover.jpg\"]')",
  );
  await click('.deviceTree [aria-label="Collapse Artist"]');
  await click('.deviceTree [aria-label="Select Unlisted for import"]');
  await waitFor(
    "document.querySelector('.deviceTree [aria-label=\"Deselect Unlisted for import\"]')",
  );
  await click('.libraryPane [aria-label="Collapse Artist"]');
  assert.doesNotMatch(await body(), /track\.mp3/);
  await click(".volumeRow", "Unregistered Clip Zip");
  await click("button", "Set up selected device");
  await waitFor("document.body.textContent.includes('Set up Unregistered Clip Zip')");
  await click("button", "Choose music folder");
  await waitFor(
    "document.body.textContent.includes('Unregistered Clip Zip registered and scanned')",
  );
  assert.match(await body(), /Not in library/);
  const theme = await evaluate("document.documentElement.dataset.theme");
  await click('[aria-label="Toggle light and dark theme"]');
  await waitFor(`document.documentElement.dataset.theme !== "${theme}"`);
  await click(".statusBar .reviewButton");
  await waitFor("document.querySelectorAll('.reviewOperation').length === 1763");
  await visible(".planBlock");
  assert.match(await body(), /Add or update on device/);
  window.setSize(900, 600);
  await waitFor("innerWidth<=900");
  await visible(".reviewPanel .reviewHeader button");
  await visible(".reviewPanel .reviewFooter .syncButton");
  assert.ok(await evaluate("document.querySelector('.reviewPanel .syncButton').disabled"));
  await evaluate(
    "document.querySelector('.reviewOperation:last-child').scrollIntoView({block:'end'})",
  );
  await visible(".reviewOperation:last-child");
  await visible(".reviewPanel .reviewHeader button");
  if (process.env.ROCKSYNC_CAPTURE_SCREENSHOTS === "1") {
    const screenshots = path.join(root, "docs", "screenshots");
    await mkdir(screenshots, { recursive: true });
    const image = await window.capturePage();
    await writeFile(path.join(screenshots, "workbench-review.png"), image.toPNG());
  }

  assert.deepEqual(errors, []);
  console.log("RockSync GUI tests passed");
  window.destroy();
}

// Electron emits ready after the entry module has finished evaluating.
void run()
  .then(() => {
    clearTimeout(timeout);
    app.quit();
  })
  .catch((error) => {
    console.error(error);
    app.exit(1);
  });
