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
  async function selectDevice(label) {
    await evaluate(`(() => {
      const picker = document.querySelector(".volumeSelector");
      picker.value = [...picker.options].find(option => option.text.startsWith(${JSON.stringify(label)})).value;
      picker.dispatchEvent(new Event("change", {bubbles:true}));
    })()`);
  }
  async function capture(name) {
    if (
      process.env.ROCKSYNC_CAPTURE_SCREENSHOTS !== "1" &&
      !(process.env.ROCKSYNC_CAPTURE_PLAYLISTS === "1" && name.startsWith("playlist"))
    )
      return;
    await delay(160);
    const dir = path.join(root, "docs", "screenshots");
    await mkdir(dir, { recursive: true });
    const image = await window.capturePage();
    await writeFile(path.join(dir, name + ".png"), image.toPNG());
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
        // DOM rectangles use fractional CSS pixels. The viewport is integer-valued.
        rect.bottom < rect.vh + 1 &&
        rect.left >= 0 &&
        rect.right < rect.vw + 1 &&
        rect.hit,
      selector + " must be visible and hit-testable",
    );
  }
  await window.loadFile(path.join(outDir, "index.html"));
  await waitFor("document.body.textContent.includes('Synthetic Clip Zip')");
  await evaluate("window.confirm = () => true; true");
  const body = () => evaluate("document.body.textContent");
  assert.match(await body(), /Library/);
  assert.doesNotMatch(await body(), /auto-adds/i);
  assert.equal(await evaluate("document.documentElement.dataset.theme"), "dark");
  assert.doesNotMatch(await body(), /Read-only image/);
  await waitFor("document.body.textContent.includes('Refreshing library file details')");
  assert.ok(
    await evaluate(
      "document.querySelector('.libraryPane .treeRow') && document.querySelector('[data-command=scan]').disabled",
    ),
  );
  // Hold discovery open to catch clicks on visible but disabled recovery actions.
  for (const button of [
    ".statusBar button",
    ".syncActions .reviewButton",
    ".syncActions .syncButton",
  ]) {
    await click(button);
    await waitFor("document.querySelector('.recoveryCleanupAll:disabled')");
    assert.ok(await evaluate("!document.querySelector('.recoveryOperation button:enabled')"));
    if (button !== ".syncActions .syncButton") {
      await click(".recoveryPanel button", "Close");
      await waitFor("!document.querySelector('dialog')");
    }
  }
  window.webContents.send("fixture:ready");
  await waitFor("document.querySelector('.recoveryCleanupAll:enabled')");
  await click(".recoveryPanel button", "Close");
  await waitFor("!document.querySelector('dialog')");
  await waitFor("document.body.textContent.includes('Review the interrupted sync')");
  window.webContents.send("fixture:auto", "checking");
  await waitFor("document.querySelector('.syncButton')?.textContent === 'Checking…'");
  assert.equal(await evaluate("document.querySelector('.volumeSelector').disabled"), false);
  assert.doesNotMatch(await body(), /Syncing…/);
  window.webContents.send("fixture:inventory");
  window.webContents.send("fixture:auto", "waiting");
  await waitFor(
    "document.querySelector('.volumeSelector')?.selectedOptions[0].text.startsWith('Synthetic Clip Zip')",
  );
  await waitFor(
    "document.querySelector('.libraryPane .treeStatus')?.textContent === 'Partially on device'",
  );
  assert.ok(!(await evaluate("document.querySelector('.appToolbar img')")));
  window.setContentSize(1024, 645);
  await click(".appToolbar button", "Help");
  await waitFor(
    "document.querySelectorAll('.helpPanel img').length === 3 && [...document.querySelectorAll('.helpPanel img')].every(i => i.complete && i.naturalWidth > 0)",
  );
  // Help is a scrolling document. Bring each screenshot into view before
  // checking its bounds, including on the smaller macOS runner display.
  for (let index = 0; index < 3; index++) {
    assert.ok(
      await evaluate(`(() => {
        const image = document.querySelectorAll('.helpPanel img')[${index}];
        image.scrollIntoView({ block: 'center', behavior: 'instant' });
        const rect = image.getBoundingClientRect();
        const panel = document.querySelector('.helpBody').getBoundingClientRect();
        return rect.top >= panel.top - 1 && rect.bottom <= panel.bottom + 1 &&
          document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2) === image;
      })()`),
      "Help screenshot " + (index + 1) + " must be reachable in the scrolling panel",
    );
  }
  await click(".helpPanel button", "Close");
  await waitFor("!document.querySelector('.helpPanel')");
  window.setSize(1180, 760);
  await visible(".capacityStrip");
  const key = (value, modifiers = {}) =>
    evaluate(
      `document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{bubbles:true,cancelable:true,key:${JSON.stringify(value)},...${JSON.stringify(modifiers)}}));true`,
    );
  const focus = (selector) =>
    evaluate(`document.querySelector(${JSON.stringify(selector)}).focus();true`);
  const type = (selector, value) =>
    evaluate(`(()=> {
    const field=document.querySelector(${JSON.stringify(selector)});
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
    field.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  const current = () =>
    evaluate("document.querySelector('.libraryPane [data-current=true] .treeName')?.textContent");
  const libraryView = (value) =>
    evaluate(`(() => {
    const view = document.querySelector(".libraryPane .paneTools select");
    view.value = "${value}";
    view.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  await libraryView("missing");
  await click('.libraryPane [aria-label="Expand all folders"]');
  await waitFor("document.querySelectorAll('.libraryPane .treeRow').length===3");
  assert.match(await evaluate("document.querySelector('.libraryPane').innerText"), /cover.jpg/);
  await click(".libraryPane .selectionTools button", "Select all");
  await libraryView("pending");
  await waitFor(
    `document.querySelector('.libraryPane [aria-label="Deselect Artist/Album/cover.jpg"]')`,
  );
  await libraryView("present");
  await waitFor(
    `document.querySelector('.libraryPane [aria-label="Select Artist/Album/track.mp3"]')`,
  );
  await libraryView("pending");
  await click(".libraryPane .selectionTools button", "Clear");
  await waitFor("document.querySelector('.libraryPane .emptyTree')");
  await libraryView("present");
  await waitFor("!document.querySelector('.libraryPane').innerText.includes('cover.jpg')");
  await click('.libraryPane [aria-label="Collapse all folders"]');
  await libraryView("all");
  await click(".deviceTree .treeName", "Artist");
  await waitFor("document.querySelectorAll('.deviceTree .treeRow').length===4");
  await click('.devicePaneWrap [aria-label="Collapse all folders"]');
  await focus(".libraryPane .folderTree");
  await key("ArrowRight");
  await key("ArrowDown");
  assert.equal(await current(), "Album");
  await key(" ");
  await waitFor(
    "document.querySelector('.libraryPane input[aria-label=\"Deselect Artist/Album\"]')",
  );
  await key(" ");
  await key("ArrowLeft");
  assert.equal(await current(), "Artist");
  await key("Enter");
  await waitFor("document.querySelectorAll('.libraryPane .treeRow').length===1");
  await key("F6");
  assert.ok(await evaluate("document.activeElement.matches('.deviceTree')"));
  await key("f", { ctrlKey: true });
  assert.ok(await evaluate("document.activeElement.matches('.devicePaneWrap input[type=search]')"));
  await type(".devicePaneWrap input[type=search]", "bonus");
  await waitFor("document.querySelectorAll('.deviceTree .treeRow').length===2");
  await click('.deviceTree [aria-label="Collapse Unlisted"]');
  await waitFor("document.querySelectorAll('.deviceTree .treeRow').length===1");
  await type(".devicePaneWrap input[type=search]", "");
  await waitFor("document.querySelectorAll('.deviceTree .treeRow').length===2");
  await focus(".paneSplitter");
  await key("ArrowLeft");
  await waitFor("localStorage.getItem('rocksync.paneSplit')==='48'");
  await key("Enter");
  await waitFor("localStorage.getItem('rocksync.paneSplit')==='50'");
  const { x, y } = await evaluate(
    "(()=>{const r=document.querySelector('.paneSplitter').getBoundingClientRect();return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+60)}})()",
  );
  for (const [event, delta] of [
    ["mouseDown", 0],
    ["mouseMove", 96],
    ["mouseUp", 96],
  ]) {
    window.webContents.sendInputEvent({
      type: event,
      x: x + delta,
      y,
      button: "left",
      clickCount: 1,
      modifiers: event === "mouseMove" ? ["leftButtonDown"] : [],
    });
    await delay(70);
  }
  await waitFor("Number(localStorage.getItem('rocksync.paneSplit'))>55");
  window.webContents.send("window:command", "centre");
  await waitFor("localStorage.getItem('rocksync.paneSplit')==='50'");
  window.webContents.send("window:command", "settings");
  await visible(".settingsPanel button");
  await type(".settingsPanel form input", "Test player");
  await click(".settingsPanel button", "Rename");
  await waitFor("document.querySelector('#device-heading').textContent==='Test player'");
  await type(".settingsPanel form input", "Synthetic Clip Zip");
  await click(".settingsPanel button", "Rename");
  await waitFor("document.querySelector('#device-heading').textContent==='Synthetic Clip Zip'");
  await click(".settingsPanel button", "About");
  await visible(".aboutPanel img");
  await click(".aboutPanel button");
  await waitFor("!document.querySelector('dialog')");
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
  await click(".syncActions .reviewButton");
  await visible(".recoveryCleanupAll");
  await evaluate("document.querySelector('dialog').requestClose()");
  await waitFor("!document.querySelector('.reviewOverlay')");
  window.webContents.send("fixture:journal-error");
  await click(".syncActions .syncButton");
  await waitFor("document.body.textContent.includes('Test journal unavailable')");
  await click("button", "Try again");
  await visible(".recoveryCleanupAll");
  await visible(".recoveryJobHeader .recoveryActions button");
  await evaluate("window.confirm = () => false; true");
  await click(".recoveryJobHeader button", "Restore all backups (3)");
  assert.ok(await evaluate("document.querySelector('.recoveryCleanupAll:enabled') !== null"));
  await evaluate("window.confirm = () => true; true");
  await click(".recoveryJobHeader button", "Restore all backups (3)");
  await waitFor("document.body.textContent.includes('Checking backup 1 of 3')");
  assert.ok(await evaluate("!document.querySelector('.recoveryActions button:enabled')"));
  await click(".recoveryHint button", "Stop after this file");
  await waitFor("document.body.textContent.includes('Restore stopped')");
  await click(".recoveryJobHeader button", "Restore all backups (2)");
  await waitFor("document.body.textContent.includes('1 skipped')");
  assert.match(await body(), /Both files were kept/);
  assert.doesNotMatch(await body(), /Restore all backups/);
  await click(".recoveryCleanupAll");
  await waitFor("!document.querySelector('.reviewOverlay')");
  await click(".libraryPane button", "Check tags");
  await visible(".tagPanel .tagRow summary");
  await waitFor("document.querySelectorAll('.tagRow').length===2");
  await click(".tagRow summary", "track.mp3");
  await visible(".tagRow[open] button");
  await capture("tag-report");
  await type(".tagTools input", "Second");
  await waitFor(
    "document.querySelectorAll('.tagRow').length===1 && document.querySelector('.tagRow').textContent.includes('Missing disc number')",
  );
  await evaluate(
    "document.querySelector('.tagTools select').value='optional'; document.querySelector('.tagTools select').dispatchEvent(new Event('change',{bubbles:true}));true",
  );
  await waitFor("document.querySelector('.tagRow').textContent.includes('Missing genre')");
  await click(".tagPanel button", "Close");
  await visible(".libraryPane .treeTagWarning");
  await click(".libraryPane .treeTagWarning");
  await waitFor("document.querySelector('.tagTools input')?.value.length>0");
  await click(".tagPanel button", "Check again");
  await waitFor("document.querySelector('.tagTools input')?.value===''");
  await click(".tagPanel button", "Close");
  window.webContents.send("window:command", "tags");
  await visible(".tagPanel .reviewHeader button");
  await click(".tagPanel button", "Close");
  await click(".toolbarActions button", "Organise");
  await visible(".albumPanel .syncButton");
  await click(".albumTools button", "Clear");
  await waitFor("document.querySelector('.albumPanel .syncButton:disabled')");
  await click(".albumTools button", "Select all");
  await click(".albumTools input");
  await waitFor("document.querySelector('.albumSkipped')");
  await capture("album-organiser");
  await click(".albumPanel .syncButton", "Move in library");
  await waitFor(
    "!document.querySelector('dialog') && document.body.innerText.includes('Review folder moves (1)')",
  );
  await click(".syncActions .reviewButton");
  await visible(".albumPanel .syncButton");
  await click(".albumPanel button", "Close");
  await click(".syncActions .syncButton");
  await click(".albumPanel .syncButton", "Apply to device");
  await waitFor(
    "!document.querySelector('dialog') && !document.body.innerText.includes('Review folder moves')",
  );
  await click(".devicePaneWrap .paneLocation button", "Verify all files");
  await visible(".reviewPanel .checkReport");
  assert.match(await body(), /Full verification in 520 ms · 8 of 8 device files hashed/);
  assert.match(await body(), /16\.00 MiB\/s/);
  assert.ok(await evaluate("document.querySelector('.reviewPanel .syncButton').disabled"));
  await click(".reviewPanel button", "Close");
  window.webContents.send("fixture:empty-review");
  await click(".syncActions .syncButton");
  await waitFor(
    "document.body.textContent.includes('Quick check in 20 ms · 0 of 8 device files hashed')",
  );
  assert.ok(await evaluate("!document.querySelector('dialog')"));
  await click(".syncActions .syncButton");
  await visible(".syncSummaryPanel .syncButton");
  assert.match(await body(), /USB link 480 Mb\/s/);
  assert.match(await body(), /Previous sync 2.00 MB\/s/);
  assert.match(await body(), /Estimated transfer · 2 min/);
  await click(".syncSummaryPanel button", "Review changes");
  await visible(".reviewPanel .reviewHeader button");
  await click(".reviewFolder button", "Artist");
  await click(".reviewFolder button", "Album");
  await click(".reviewOperation:last-child input");
  await waitFor("document.body.textContent.includes('Estimated transfer · under 1 min')");
  await click(".reviewPanel button", "Close");
  await click(".syncActions .syncButton");
  await click(".syncSummaryPanel .syncButton");
  await visible(".transferStrip progress");
  await waitFor("document.querySelector('.libraryPane .treeStatus')?.textContent === 'On device'");
  assert.equal(await badgeColour(), "rgb(131, 198, 154)");
  await click('.devicePaneWrap [aria-label="Expand all folders"]');
  await waitFor("document.querySelector('.deviceTree').innerText.includes('cover.jpg')");
  await click('.devicePaneWrap [aria-label="Collapse all folders"]');
  assert.match(await body(), /Verifying copy/);
  assert.match(await body(), /Recent 1.00 MB\/s/);
  assert.match(await body(), /Average 2.00 MB\/s/);
  assert.match(await body(), /2 min left · ETA/);
  assert.equal(await evaluate("document.querySelector('.transferStrip progress').value"), 1 / 7);
  window.setSize(900, 600);
  await waitFor("innerWidth<=900");
  await visible(".transferEta");
  await visible(".capacityStrip");
  assert.match(await evaluate("document.querySelector('.capacityStrip').innerText"), /after sync/);
  await capture("transfer");
  await visible(".syncActions button:not([disabled])");
  await click(".syncActions .syncButton", "Stop after this file");
  await waitFor("document.body.textContent.includes('Stopping…')");
  await visible(".syncActions .syncButton");
  window.webContents.send("fixture:finish");
  await waitFor("document.body.textContent.includes('Sync stopped after 1 item')");
  await click(".syncActions .syncButton", "Resume sync");
  await click(".syncSummaryPanel .syncButton");
  await visible(".transferStrip progress");
  window.webContents.send("fixture:finish");
  await waitFor("document.body.textContent.includes('Synchronised 2 items')");
  assert.ok(await evaluate("!document.querySelector('.transferStrip')"));
  window.setSize(1180, 760);
  await click(".settingsButton");
  await click(".settingsPanel .readOnlyToggle input");
  assert.match(await body(), /Read-only image/);
  await click(".settingsPanel .readOnlyToggle input");
  await click(".settingsPanel button", "Done");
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
  const deviceFilter = (value) =>
    evaluate(`(()=> {
    const filter = document.querySelector(".devicePaneWrap .paneTools select");
    filter.value = "${value}";
    filter.dispatchEvent(new Event("change",{bubbles:true}));
  })()`);
  const librarySelection = () =>
    evaluate("document.querySelector('.selectionSummary').textContent");
  const beforeImports = await librarySelection();
  await deviceFilter("incoming");
  await click(".devicePaneWrap .selectionTools button", "Select all");
  await waitFor(
    "document.querySelector('.deviceTree [aria-label=\"Deselect Unlisted for import\"]')",
  );
  await click(".devicePaneWrap .selectionTools button", "Clear");
  assert.equal(await librarySelection(), beforeImports);
  await deviceFilter("all");
  await click('.deviceTree [aria-label="Select Unlisted for import"]');
  await waitFor(
    "document.querySelector('.deviceTree [aria-label=\"Deselect Unlisted for import\"]')",
  );
  await click('.libraryPane [aria-label="Collapse Artist"]');
  assert.doesNotMatch(await body(), /track\.mp3/);
  await click(".removeTool");
  await click('.deviceTree [aria-label="Select Artist for removal"]');
  assert.ok(
    !(await evaluate(
      `document.querySelector('.deviceTree [aria-label="Select Unlisted for removal"]')`,
    )),
  );
  await click('.deviceTree [aria-label="Expand Artist"]');
  await click('.deviceTree [aria-label="Deselect Artist/Second for removal"]');
  await waitFor(
    `document.querySelector('.deviceTree [aria-label="Select Artist for removal"]').indeterminate`,
  );
  await click(".devicePaneWrap button", "Review removal");
  await visible(".destructiveButton");
  assert.match(await body(), /Remove 1 file/);
  await click(".reviewPanel button", "Close");
  await click(".devicePaneWrap button", "Cancel");
  assert.equal(await librarySelection(), beforeImports);
  await click('.devicePaneWrap [aria-label="Collapse all folders"]');
  await focus(".deviceTree");
  await key("Delete");
  await waitFor("document.querySelector('.removalBar').textContent.includes('2 selected')");
  await key("Escape");
  await waitFor("!document.querySelector('.removalBar')");
  // The whole player was cleared. Stage all missing copies, then make a folder
  // and file exception without having to render the other 125 albums.
  window.setSize(900, 600);
  window.webContents.send("fixture:review", "restore");
  await click(".syncActions .syncButton");
  await visible(".reviewGroup[data-action=restore] .reviewGroupHeader button:nth-child(2)");
  const selected = async (count, state = "selected") =>
    waitFor(
      `document.querySelector('.reviewHeader [role=status]')?.textContent.split('·')[1].trim() === (${count}).toLocaleString()+' ${state}'`,
    );
  await selected(0);
  await click(".reviewGroup button", "Restore all");
  await selected(1764);
  assert.ok(await evaluate("document.querySelector('.reviewPanel .syncButton').disabled"));
  assert.equal(await evaluate("document.querySelectorAll('.reviewOperation').length"), 1);
  await click(".reviewFolder button", "Artist");
  await click('.reviewFolder [aria-label="Deselect Artist/Album 0/"]');
  await selected(1750);
  await click(".reviewFolder button", "Album 0");
  await click(".reviewOperation:not(.reviewFolder) input");
  await selected(1751);
  await capture("restore-all");
  assert.ok(await evaluate("document.querySelector('.reviewFolder input').indeterminate"));
  await click(".reviewGroup button", "Clear");
  await selected(0);
  await click(".reviewGroup button", "Restore all");
  await click(".reviewFooter button", "Continue with selected");
  await selected(1764, "approved");
  assert.ok(
    await evaluate(
      "!document.querySelector('.reviewGroup input:enabled, .reviewGroupHeader button:enabled:not(.reviewDisclosure)')",
    ),
  );
  await click(".reviewFooter button", "Edit selection");
  await selected(1764);
  assert.ok(await evaluate("document.querySelector('.reviewPanel .syncButton').disabled"));
  await click(".reviewFooter button", "Continue with selected");
  await click(".reviewFooter .syncButton");
  await waitFor(
    "document.querySelector('.statusBar').textContent.includes((1764).toLocaleString() + ' items')",
  );
  window.webContents.send("fixture:review", "mixed");
  await click(".syncActions .reviewButton");
  await selected(1);
  await click(".reviewGroup button", "Restore all");
  await selected(3);
  await capture("review-mixed");
  await click(".reviewGroup[data-action=restore] .reviewDisclosure");
  await click(".reviewFolder button", "Artist");
  await click(".reviewFolder button", "Album 0");
  assert.ok(
    await evaluate(
      "document.querySelector('.reviewOperation:not(.reviewFolder) input:disabled:not(:checked)') !== null",
    ),
  );
  await click(".reviewGroup[data-action=restore] .reviewDisclosure");
  for (const action of ["update", "import", "remove", "adopt"]) {
    await click(".reviewGroup[data-action=" + action + "] button", "Select all");
    await selected(4);
    await click(".reviewGroup[data-action=" + action + "] button", "Clear");
    await selected(3);
  }
  await click(".reviewPanel button", "Close");
  window.setSize(1180, 760);

  // Removal in a search must not silently include siblings outside the result.
  await type(".devicePaneWrap input[type=search]", "track.mp3");
  await click(".removeTool");
  await click('.deviceTree [aria-label="Select Artist for removal"]');
  await waitFor("document.querySelector('.removalBar').textContent.includes('1 selected')");
  await click(".devicePaneWrap button", "Review removal");
  await click(".destructiveButton", "Remove 1 file");
  await waitFor("document.body.textContent.includes('Removed 1 file from the device')");
  await waitFor("document.querySelector('.deviceTree').textContent.includes('No matching files')");
  await type(".devicePaneWrap input[type=search]", "");
  await waitFor("document.querySelector('.deviceTree').textContent.includes('Artist')");
  await selectDevice("Unregistered Clip Zip");
  await waitFor(
    "document.querySelector('.volumeSelector')?.selectedOptions[0].text.startsWith('Unregistered Clip Zip')",
  );
  window.webContents.send("fixture:inventory");
  await delay(80);
  assert.equal(
    await evaluate(
      "document.querySelector('.volumeSelector').selectedOptions[0].text.startsWith('Unregistered Clip Zip')",
    ),
    true,
  );
  await waitFor("document.querySelector('.capacityStrip').innerText.includes('free')");
  assert.doesNotMatch(
    await evaluate("document.querySelector('.capacityStrip').innerText"),
    /after sync/,
  );
  await click("button", "Set up device");
  await waitFor("document.body.textContent.includes('Set up Unregistered Clip Zip')");
  await click("button", "Choose music folder");
  await waitFor(
    "document.body.textContent.includes('Unregistered Clip Zip registered and scanned')",
  );
  assert.match(await body(), /Not in library/);
  const theme = await evaluate("document.documentElement.dataset.theme");
  await click(".settingsButton");
  await evaluate(
    "document.querySelector('.settingsPanel select').value='light'; document.querySelector('.settingsPanel select').dispatchEvent(new Event('change',{bubbles:true}));true",
  );
  await click(".settingsPanel button", "Done");
  await waitFor(`document.documentElement.dataset.theme !== "${theme}"`);

  await click(".syncActions .reviewButton");
  await visible(".planBlock");
  assert.match(await body(), /Add to device/);
  assert.ok(
    await evaluate(
      "!document.querySelector('.reviewGroupHeader button:enabled:not(.reviewDisclosure)')",
    ),
  );
  await click(".reviewFolder button", "Album");
  await waitFor("document.querySelectorAll('.reviewOperation:not(.reviewFolder)').length === 1763");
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

  await click(".reviewPanel .reviewHeader button");
  await waitFor("!document.querySelector('dialog')");
  window.webContents.send("fixture:dense");
  window.setSize(1180, 760);
  await click(".toolbarActions button", "Change library");
  await waitFor(
    "document.querySelector('.libraryPane .paneStats').textContent.includes('201 albums')",
  );
  await click(".devicePicker button");
  await waitFor("document.querySelector('.deviceTree')");
  await selectDevice("Synthetic Clip Zip");
  await waitFor(
    "document.querySelector('#device-heading').textContent==='Synthetic Clip Zip' && document.querySelector('.deviceTree')",
  );
  await click('.libraryPane [aria-label="Expand Z Archives"]');
  await focus(".libraryPane .folderTree");
  await key("End");
  assert.equal(await current(), "Recording 2499.mp3");
  assert.ok(await evaluate("document.querySelectorAll('.libraryPane .treeRow').length<75"));
  await visible(".libraryPane [data-current=true]");
  await key("Home");
  await click('.libraryPane [aria-label="Collapse Z Archives"]');
  for (const side of [".libraryPane", ".deviceTree"]) {
    await click(side + ' [aria-label="Expand Amber Lines"]');
    await click(side + ' [aria-label="Expand Amber Lines/Coastal Sketches"]');
  }
  await click(".settingsButton");
  await click(".settingsPanel button", "Done");
  window.webContents.sendInputEvent({ type: "mouseMove", x: 1, y: 1 });
  await evaluate("document.activeElement.blur();true");
  await capture("workbench-light");
  await click(".settingsButton");
  await evaluate(
    "document.querySelector('.settingsPanel select').value='dark';document.querySelector('.settingsPanel select').dispatchEvent(new Event('change',{bubbles:true}));true",
  );
  await click(".settingsPanel button", "Done");
  await capture("workbench-dark");
  await libraryView("missing");
  await click(".removeTool");
  await click('.deviceTree [aria-label="Select Amber Lines/Coastal Sketches for removal"]');
  await capture("manage-device");
  await click(".devicePaneWrap button", "Cancel");
  await libraryView("all");
  // A hidden window on X11 and Windows can coalesce multiple resizes. Give
  // CI a mapped window and verify the actual renderer viewport at each zoom.
  if (process.env.CI && process.platform !== "darwin") window.showInactive();
  for (const width of [1440, 900]) {
    window.setBounds({ x: 0, y: 0, width, height: width === 900 ? 600 : 900 });
    await window.webContents.capturePage();
    const [contentWidth, contentHeight] = window.getContentSize();
    assert.ok(
      Math.abs(contentWidth - width) < 40,
      `Expected ${width}px window, got ${contentWidth}px content`,
    );
    for (const zoom of [1, 1.25, 1.5, 2]) {
      window.webContents.setZoomFactor(zoom);
      await waitFor(`Math.abs(innerWidth - ${contentWidth / zoom}) <= 1 &&
        Math.abs(innerHeight - ${contentHeight / zoom}) <= 1`);
      await window.webContents.capturePage();
      const overflow = await evaluate(
        `[...document.querySelectorAll('.appToolbar,.workbench,.paneTools,.treeRow,.statusBar,.capacityStrip,.paneHeader')].filter(el=>el.scrollWidth>el.clientWidth+1).map(el=>el.className)`,
      );
      assert.deepEqual(
        overflow,
        [],
        "Window " + width + " at " + zoom + "x has overflow in " + overflow.join(", "),
      );
      await visible(".syncActions .syncButton");
      if (zoom === 1) {
        await visible(".capacityStrip");
        assert.ok(
          await evaluate("document.querySelector('.deviceTree').clientHeight > innerHeight*0.55"),
        );
      }
    }
    window.webContents.setZoomFactor(1);
  }
  window.setSize(1360, 820);
  const { silence } = await import("./silence.cjs");
  window.webContents.send("fixture:silence", silence(15));
  await click(".workspaceSwitch", "Playlists");
  await waitFor("document.querySelector('.playlists .trackRow')");
  await type(".playlists input[type=search]", "Coastal Sketches");
  await waitFor(
    "document.querySelector('.playlists .paneStats').textContent.includes('160 tracks')",
  );
  await focus(".libraryPane .trackTable");
  await key("Home");
  await key("ArrowDown", { shiftKey: true });
  await click(".trackTools button", "New playlist");
  await type("input[name=name]", "Late trains");
  await click("dialog button", "Save");
  await waitFor("document.querySelectorAll('.devicePaneWrap .trackRow').length===2");
  await click(".trackTools button", "Add to playlist");
  await waitFor("document.querySelectorAll('.devicePaneWrap .trackRow').length===4");
  await click(".trackTools button", "Undo");
  await waitFor("document.querySelectorAll('.devicePaneWrap .trackRow').length===2");
  await click(".trackTools button", "Redo");
  await waitFor("document.querySelectorAll('.devicePaneWrap .trackRow').length===4");

  await click(".playerBar button", "Play playlist");
  await waitFor('document.querySelector(".playerBar audio")?.currentTime>0');
  await click('.playerBar button[aria-label="Pause"]');
  await evaluate(
    `(()=>{const el=document.querySelector('.playerBar input[aria-label="Volume"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"0.25");el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,
  );
  assert.equal(await evaluate("document.querySelector('.playerBar audio').volume"), 0.25);
  await evaluate(
    `(()=>{const el=document.querySelector('.playerBar input[aria-label="Seek"]');Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value").set.call(el,"5");el.dispatchEvent(new Event('input',{bubbles:true}));return true})()`,
  );
  await waitFor("document.querySelector('.playerBar audio').currentTime>=4.9");
  await capture("playlists-dark");
  await click(".settingsButton");
  await evaluate(
    "document.querySelector('.settingsPanel select').value='light';document.querySelector('.settingsPanel select').dispatchEvent(new Event('change',{bubbles:true}));true",
  );
  await click(".settingsPanel button", "Done");
  await capture("playlists-light");
  await click('.playerBar button[aria-label="Stop"]');
  await click(".workspaceSwitch", "Synchronisation");
  await waitFor("document.querySelector('.folderTree')");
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
