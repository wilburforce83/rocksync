import type { ForgeConfig } from "@electron-forge/shared-types";
import { MakerSquirrel } from "@electron-forge/maker-squirrel";
import { MakerZIP } from "@electron-forge/maker-zip";
import { MakerDeb } from "@electron-forge/maker-deb";
import { MakerRpm } from "@electron-forge/maker-rpm";
import { AutoUnpackNativesPlugin } from "@electron-forge/plugin-auto-unpack-natives";
import { VitePlugin } from "@electron-forge/plugin-vite";
import { FusesPlugin } from "@electron-forge/plugin-fuses";
import { FuseV1Options, FuseVersion } from "@electron/fuses";
import path from "node:path";

const brandingRoot = path.resolve("assets/branding");
const packagedRuntimeModules = [
  "/node_modules/drivelist",
  "/node_modules/bindings",
  "/node_modules/file-uri-to-path",
];

const config: ForgeConfig = {
  packagerConfig: {
    asar: true,
    name: "RockSync",
    icon: path.join(brandingRoot, "generated", "rocksync"),
    extraResource: path.join(brandingRoot, "generated", "rocksync-256.png"),
    // The Vite plugin intentionally ignores node_modules. Keep drivelist and
    // its small runtime dependency chain because drivelist loads a platform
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
      return !packagedRuntimeModules.some(
        (modulePath) =>
          normalizedFile === modulePath || normalizedFile.startsWith(`${modulePath}/`),
      );
    },
  },
  rebuildConfig: {},
  makers: [
    new MakerSquirrel({ setupIcon: path.join(brandingRoot, "generated", "rocksync.ico") }),
    new MakerZIP({}, ["darwin"]),
    new MakerRpm({}),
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
