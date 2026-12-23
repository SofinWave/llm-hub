import { defineConfig } from "@playwright/test";

const url = "http://127.0.0.1:4319/admin/";
const outDir = "node_modules/.tmp/e2e-dist";

// Started by `mise run test:e2e`, which brings up the hub and sets PROXY_URL.
export default defineConfig({
  testDir: "e2e",
  outputDir: "node_modules/.tmp/e2e-results",
  forbidOnly: Boolean(process.env.CI),
  // The tests share one hub.
  workers: 1,
  use: { baseURL: url, trace: "retain-on-failure" },
  webServer: {
    command: `bun x vite build --logLevel warn --outDir ${outDir} && bun x vite preview --host 127.0.0.1 --port 4319 --strictPort --outDir ${outDir}`,
    url,
  },
});
