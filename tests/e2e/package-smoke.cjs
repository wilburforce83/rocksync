// Load Forge's actual ASAR, including its preload and native drivelist module.
// Run via scripts/run-electron-e2e.mjs. Never start against an existing profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { app, Menu, nativeTheme } = require("electron");

const directory = process.argv.find((arg) => arg.startsWith("--user-data-dir="))?.split("=")[1];
assert.ok(directory && path.basename(directory).startsWith("rocksync-electron-e2e-"));
assert.equal(fs.realpathSync(path.dirname(directory)), fs.realpathSync(os.tmpdir()));
const databaseFile = path.join(directory, "rocksync.sqlite");
assert.equal(fs.existsSync(databaseFile), false);
app.setPath("userData", directory);
app.disableHardwareAcceleration();

const output = path.resolve("out", "RockSync-" + process.platform + "-" + process.arch);
const resources = process.platform === "darwin" ? "RockSync.app/Contents/Resources" : "resources";
const archive = path.join(output, resources, "app.asar");
const entry = path.join(archive, ".vite/build/main.cjs");
assert.ok(fs.existsSync(entry), "Run npm run package first");
assert.ok(fs.statSync(path.join(archive, "runtime-licences.txt")).size > 0);
const driveModule = path.join(archive, "node_modules", "drivelist");
assert.deepEqual(fs.readdirSync(driveModule).sort(), ["LICENSE", "build", "js", "package.json"]);
assert.deepEqual(fs.readdirSync(path.join(driveModule, "build", "Release")), ["drivelist.node"]);
const bundled = createRequire(entry);
for (const dependency of ["drivelist", "node-addon-api", "bindings", "file-uri-to-path"]) {
  assert.ok(
    bundled.resolve(dependency).startsWith(archive + path.sep),
    dependency + " must resolve inside app.asar",
  );
}
const timer = setTimeout(() => {
  console.error("Packaged app smoke test timed out");
  app.exit(1);
}, 60000);

async function exercise(window) {
  assert.equal(app.getPath("userData"), directory);
  const db = new DatabaseSync(databaseFile, { open: true });
  try {
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM device_profile").get().n, 0);
    db.exec("INSERT INTO sync_job VALUES ('fixture','offline','interrupted',1,1)");
    const insert = db.prepare(
      "INSERT INTO sync_job_operation(job_id, operation_id, relative_path, state, updated_at_ms) VALUES ('fixture',?,?,?,1)",
    );
    for (let i = 0; i < 88; i++)
      insert.run(String(i), "Synthetic/" + i + ".flac", i === 87 ? "failed" : "committed");
  } finally {
    db.close();
  }
  const evaluate = (source) => window.webContents.executeJavaScript(source);
  async function waitFor(expression) {
    for (let i = 0; i < 200; i++) {
      if (await evaluate("Boolean(" + expression + ")")) return;
      await delay(25);
    }
    throw new Error("Packaged renderer did not show " + expression);
  }
  await new Promise((resolve, reject) => {
    window.webContents.once("did-finish-load", resolve);
    window.webContents.once("did-fail-load", (_event, code) =>
      reject(new Error("Renderer load failed " + code)),
    );
  });
  const { Worker } = require("node:worker_threads");
  const worker = new Worker(path.join(output, resources, "io-worker.cjs"), {
    workerData: { binding: path.join(output, resources, "rocksync_commit.node") },
  });
  try {
    async function task(params) {
      const response = new Promise((resolve, reject) => {
        worker.once("message", resolve);
        worker.once("error", reject);
      });
      worker.postMessage({ id: 1, ...params });
      const result = await response;
      assert.equal(result.error, undefined);
      return result.value;
    }
    const caps = await task({ kind: "describe", root: directory });
    assert.equal(typeof caps.exclusive, "boolean");
    if (process.platform === "darwin") {
      const boot = await task({ kind: "macMount", root: "/" });
      assert.match(boot.uuid, /^[A-F0-9-]{36}$/);
      assert.equal(typeof boot.readOnly, "boolean");
      assert.equal(await task({ kind: "macMount", root: directory }), undefined);
    }
    const source = path.join(directory, "stage"),
      target = path.join(directory, "target");
    fs.writeFileSync(source, "synthetic");
    fs.writeFileSync(target, "keep");
    const from = fs.openSync(source, "r");
    const to = fs.openSync(target + "-copy", "wx+");
    try {
      const cancel = new Int32Array(new SharedArrayBuffer(4));
      const copied = await task({ kind: "stream", source: from, target: to, cancel });
      fs.fsyncSync(to);
      assert.deepEqual(await task({ kind: "stream", source: to, cancel }), copied);
      assert.equal(copied.bytes, 9n);
      assert.equal(fs.readFileSync(target + "-copy", "utf8"), "synthetic");
    } finally {
      fs.closeSync(to);
      fs.closeSync(from);
    }
    assert.equal(await task({ kind: "move", source, target }), "exists");
    assert.equal(fs.readFileSync(target, "utf8"), "keep");
    assert.equal(await task({ kind: "move", source, target: target + "2" }), "ok");
    console.log("Packaged worker and exclusive move verified", caps);
  } finally {
    await worker.terminate();
  }
  await waitFor("document.querySelector('.statusBar').textContent.includes('Resolve sync issue')");
  assert.equal(nativeTheme.themeSource, "dark");
  await evaluate("window.rocksync.setAppearance('light')");
  assert.equal(nativeTheme.themeSource, "light");
  await evaluate("window.rocksync.setAppearance('dark')");
  const menu = Menu.getApplicationMenu();
  for (const command of [
    "library",
    "scan",
    "organise",
    "playlists",
    "workbench",
    "tags",
    "refresh",
    "review",
    "find",
    "switch",
    "settings",
    "about",
  ]) {
    assert.ok(menu.getMenuItemById(command), "Missing menu item " + command);
  }
  menu.getMenuItemById("settings").click();
  await waitFor("document.querySelector('.settingsPanel')");
  await evaluate("document.querySelector('dialog').requestClose()");
  await waitFor("!document.querySelector('dialog')");
  for (const button of ["Resolve sync issue", "Synchronise", "Review changes"]) {
    await evaluate(
      `[...document.querySelectorAll('.statusBar button, .appToolbar button')].find(b=>b.textContent.includes("${button}")).click()`,
    );
    await waitFor("document.querySelector('.recoveryCleanupAll')");
    await evaluate(
      "[...document.querySelectorAll('.recoveryHint button')].find(b=>b.textContent.includes('Show technical')).click()",
    );
    await waitFor("document.querySelectorAll('.recoveryOperation').length === 88");
    for (const selector of [".recoveryPanel .reviewHeader button", ".recoveryCleanupAll"]) {
      assert.ok(
        await evaluate(`(() => {
        const el=document.querySelector("${selector}");
        const rect=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.x+rect.width/2,rect.y+rect.height/2));
      })()`),
        "Inaccessible control " + selector,
      );
    }
    await evaluate("document.querySelector('.recoveryPanel .reviewHeader button').click()");
    await waitFor("!document.querySelector('dialog')");
  }
  // Check the lazy parser, native directory rename and SQLite checkpoint in the actual ASAR.
  const { tagged } = require("../album-fixture.cjs");
  const library = path.join(directory, "organiser-fixture");
  const bytes = tagged("Test");
  fs.mkdirSync(path.join(library, "Album"), { recursive: true });
  fs.writeFileSync(path.join(library, "Album", "track.flac"), bytes);
  const state = new DatabaseSync(databaseFile);
  try {
    state.exec("UPDATE sync_job SET state='completed' WHERE job_id='fixture'");
    state.prepare("INSERT INTO library(id,root_path) VALUES ('primary-library',?)").run(library);
  } finally {
    state.close();
  }
  await evaluate("window.rocksync.getSnapshot(true)");
  const albums = await evaluate("window.rocksync.previewAlbums()");
  assert.equal(albums.rows[0]?.to, "Test/Album", JSON.stringify(albums.rows));
  const moved = await evaluate(
    "window.rocksync.applyAlbums(" +
      JSON.stringify(albums.id) +
      "," +
      JSON.stringify([albums.rows[0].id]) +
      ")",
  );
  assert.deepEqual(moved, { completed: 1 });
  assert.deepEqual(fs.readFileSync(path.join(library, "Test/Album/track.flac")), bytes);
  const report = await evaluate("window.rocksync.checkTags()");
  assert.equal(report.checked, 1);
  assert.equal(report.findings[0].relativePath, "Test/Album/track.flac");
  assert.ok(
    report.findings[0].issues.includes("title") && report.findings[0].issues.includes("track"),
  );
  assert.deepEqual(fs.readFileSync(path.join(library, "Test/Album/track.flac")), bytes);
  await require("./media-smoke.cjs").checkMedia(library, evaluate);
  console.log("Packaged offline tag report and album move verified.");
  assert.ok(Array.isArray(await bundled("drivelist").list()));
  console.log(
    "Packaged main, native discovery, SQLite, preload and all three recovery entry points passed.",
  );
  // Request another native lookup concurrently with quit, as on a polling boundary.
  await evaluate("void window.rocksync.listVolumes()");
}

app.once("browser-window-created", (_event, window) => {
  window.hide();
  void exercise(window)
    .then(() => {
      app.once("will-quit", () => clearTimeout(timer));
      app.quit();
    })
    .catch((error) => {
      console.error(error);
      app.exit(1);
    });
});
require(entry);
