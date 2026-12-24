// Load Forge's actual ASAR, including its preload and native drivelist module.
// Run via scripts/run-electron-e2e.mjs. Never start against an existing profile.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { setTimeout: delay } = require("node:timers/promises");
const { app } = require("electron");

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
  await waitFor("document.querySelector('.statusBar').textContent.includes('Resolve sync issue')");
  for (const button of ["Resolve sync issue", "Synchronise", "Review details"]) {
    await evaluate(
      `[...document.querySelectorAll('.statusBar button')].find(b=>b.textContent.includes("${button}")).click()`,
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
