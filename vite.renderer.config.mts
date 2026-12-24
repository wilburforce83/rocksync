import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  root: "src/renderer",
  plugins: [react()],
  build: {
    outDir: "../../.vite/renderer/main_window",
    rollupOptions: {
      input: "index.html",
    },
  },
});
