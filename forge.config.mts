import type { ForgeConfig } from "@electron-forge/shared-types";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { MakerDeb } from "@electron-forge/maker-deb";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import { access, copyFile, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const brandingRoot = path.resolve("assets/branding");
const packagedModules = [
  "/node_modules/drivelist",
  // drivelist/binding.gyp resolves these headers from Forge's staging directory.
  "/node_modules/node-addon-api",
  "/node_modules/bindings",
  "/node_modules/file-uri-to-path",
];

const config: ForgeConfig = {
  hooks: {
    packageAfterExtract: async (_config, dir, _version, platform) => {
      // The macOS ZIP only includes the app, not Electron's sibling notices.
      if (platform !== "darwin") return;
      const resources = path.join(dir, "Electron.app", "Contents", "Resources");
      await copyFile(path.join(dir, "LICENSE"), path.join(resources, "LICENSE.electron.txt"));
      const chromium = "LICENSES.chromium.html";
      await copyFile(path.join(dir, chromium), path.join(resources, chromium));
    },
    packageAfterPrune: async (_config, dir) => {
      // Keep only the rebuilt binding in Forge's staging tree. The intermediate
      // object files, makefiles and build paths do not belong in a release.
      const drive = path.join(dir, "node_modules", "drivelist");
      const binding = path.join(drive, "build", "Release", "drivelist.node");
      await access(binding);
      async function keepOnly(folder: string, allowed: string[]) {
        for (const file of await readdir(folder)) {
          if (!allowed.includes(file)) await rm(path.join(folder, file), { recursive: true });
        }
      }
      await keepOnly(drive, ["build", "js", "package.json", "LICENSE"]);
      await keepOnly(path.join(drive, "build"), ["Release"]);
      await keepOnly(path.dirname(binding), ["drivelist.node"]);
      await keepOnly(path.join(dir, "node_modules", "bindings"), [
        "bindings.js",
        "package.json",
        "LICENSE.md",
      ]);
      const notices = [];
      for (const file of [
        "react/LICENSE",
        "react-dom/LICENSE",
        "react-dom/node_modules/scheduler/LICENSE",
        "zod/LICENSE",
        "electron-squirrel-startup/LICENSE",
        "electron-squirrel-startup/node_modules/debug/LICENSE",
        "electron-squirrel-startup/node_modules/ms/license.md",
      ]) {
        notices.push(file + "\n" + (await readFile(path.resolve("node_modules", file), "utf8")));
      }
      await writeFile(path.join(dir, "runtime-licences.txt"), notices.join("\n\n"));
    },
  },
  packagerConfig: {
    asar: true,
    name: "RockSync",
    executableName: process.platform === "darwin" ? "RockSync" : "rocksync",
    // Sign the finished bundle, after Forge sets the fuses, plist and ASAR digest.
    // These development builds have no Developer ID or team for library validation.
    osxSign: {
      identity: "-",
      identityValidation: false,
      preAutoEntitlements: false,
      preEmbedProvisioningProfile: false,
      strictVerify: true,
      optionsForFile: () => ({ timestamp: "none", hardenedRuntime: false, entitlements: [] }),
    },
    icon: path.join(brandingRoot, "generated", "rocksync"),
    extraResource: [
      path.resolve("LICENSE"),
      path.resolve("THIRD_PARTY_NOTICES.md"),
      path.join(brandingRoot, "generated", "rocksync-256.png"),
      path.resolve("native/io-worker.cjs"),
      path.resolve("docs/tag-reader-licences.txt"),
      path.resolve("native/build/Release/rocksync_commit.node"),
    ],
    // The Vite plugin intentionally ignores node_modules. Keep drivelist and
    // its build and runtime dependencies because drivelist loads a platform
    // native .node binding at runtime. AutoUnpackNativesPlugin moves the .node
    // file outside app.asar while preserving this module layout.
    ignore: (file: string) => {
      const normalizedFile = file.replaceAll("\\", "/");
      if (
        normalizedFile === "" ||
        normalizedFile === "/" ||
        normalizedFile === "/node_modules" ||
        normalizedFile === "/package.json" ||
        normalizedFile === "/.vite" ||
        normalizedFile.startsWith("/.vite/")
      )
        return false;
      return !packagedModules.some(
        (modulePath) =>
          normalizedFile === modulePath || normalizedFile.startsWith(`${modulePath}/`),
      );
    },
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({ setupIcon: path.join(brandingRoot, "generated", "rocksync.ico") }),
    new MakerZIP({}, ["darwin"]),
    new MakerDeb({
      options: {
        icon: path.join(brandingRoot, "app-icon.png"),
        categories: ["AudioVideo", "Audio"],
        homepage: "https://github.com/wilburforce83/rocksync",
      },
    }),
  ],
  plugins: [
    new AutoUnpackNativesPlugin({}),
    new VitePlugin({
      build: [
        {
          entry: "src/main/main.ts",
          config: "vite.main.config.mts",
          target: "main",
        },
        {
          entry: "src/preload/preload.ts",
          config: "vite.preload.config.mts",
          target: "preload",
        },
      ],
      renderer: [
        {
          name: "main_window",
          config: "vite.renderer.config.mts",
        },
      ],
    }),
    new FusesPlugin({
      version: FuseVersion.V1,
      [FuseV1Options.RunAsNode]: false,
      [FuseV1Options.EnableCookieEncryption]: true,
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
      [FuseV1Options.EnableNodeCliInspectArguments]: false,
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
      [FuseV1Options.OnlyLoadAppFromAsar]: true,
    }),
  ],
};

export default config;
