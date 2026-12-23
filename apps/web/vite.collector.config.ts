import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/**
 * The UI inside the llm-hub-collector binary (`llm-hub-collector ui`):
 * collector.html, app.js and app.css, which crates/collector/build.rs embeds.
 */
export default defineConfig({
  plugins: [react(), tailwindcss()],
  publicDir: false,
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  build: {
    outDir: "dist-collector",
    // Fonts go into app.css, so there are no other files to embed.
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    modulePreload: false,
    // One local file by design.
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      input: "collector.html",
      output: {
        entryFileNames: "app.js",
        assetFileNames: "app[extname]",
        codeSplitting: false,
      },
    },
  },
});
