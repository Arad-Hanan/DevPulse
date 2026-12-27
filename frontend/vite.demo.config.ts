import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The dashboard with a made-up server inside the page, for GitHub Pages. See demo/. */
export default defineConfig({
  root: fileURLToPath(new URL("demo", import.meta.url)),
  // Works in any folder of any website.
  base: "./",
  plugins: [react()],
  build: { outDir: "../dist-demo", emptyOutDir: true },
  server: { port: 5175, strictPort: true },
});
