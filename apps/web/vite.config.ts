import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const proxyTarget = process.env.PROXY_URL ?? "http://127.0.0.1:8787";

export default defineConfig({
  base: "/admin/",
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: { "@": path.resolve(import.meta.dirname, "src") },
  },
  server: {
    proxy: {
      "/api/admin": { target: proxyTarget, changeOrigin: true },
      "/auth": { target: proxyTarget, changeOrigin: true },
      "/api-docs": { target: proxyTarget, changeOrigin: true },
    },
  },
  test: {
    environment: "jsdom",
    globals: false,
    // Some tests fill in long forms; the default 5 s is short on a busy machine.
    testTimeout: 20_000,
    setupFiles: ["./src/test/setup.ts"],
    include: ["src/**/*.test.{ts,tsx}"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        // Stock shadcn components, never edited here.
        "src/components/ui/**",
        "src/api/schema.d.ts",
        "src/test/**",
        "src/**/*.test.{ts,tsx}",
      ],
      reporter: ["text-summary", "html"],
      reportsDirectory: "node_modules/.tmp/coverage",
      thresholds: { lines: 90, statements: 90, functions: 90, branches: 90 },
    },
  },
});
