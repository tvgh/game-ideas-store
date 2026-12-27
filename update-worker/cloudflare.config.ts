import { bindings, defineConfig } from "@cloudflare/config/public";
import * as entrypoint from "./index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "ke-wan-ji-updates",
    compatibilityDate: "2026-12-01",
    entrypoint,
    workersDev: true,
    previewUrls: false,
    env: { UPDATES: bindings.r2({ name: "ke-wan-ji-updates" }) },
  },
});
