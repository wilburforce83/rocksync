/// <reference types="@electron-forge/plugin-vite/forge-vite-env" />

declare module "*.css";
declare module "*.svg" {
  const source: string;
  export default source;
}
declare module "*.png" {
  const source: string;
  export default source;
}
