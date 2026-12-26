import { bindings, defineConfig } from "@cloudflare/config/public";
import * as entrypoint from "./index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "ke-wan-ji-media",
    compatibilityDate: "2026-12-01",
    entrypoint,
    workersDev: false,
    previewUrls: false,
    domains: ["media.gameidea.net"],
    cache: { enabled: true },
    env: {
      MEDIA: bindings.r2({ name: "ke-wan-ji-media" }),
      BUDGET: bindings.d1({ id: "695e97ac-7bde-4bd1-aab5-8a900550454f" }),
      MEDIA_SYNC_TOKEN: bindings.secret(),
    },
  },
});
