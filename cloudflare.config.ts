import { bindings, defineConfig } from "@cloudflare/config/public";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "ke-wan-ji",
    compatibilityDate: "2026-12-01",
    entrypoint,
    workersDev: true,
    previewUrls: false,
    observability: {
      logs: { enabled: true, headSamplingRate: 1, invocationLogs: false },
      redactQueryString: true,
    },
    assets: { runWorkerFirst: ["/ideas", "/ideas/*", "/stats", "/save"] },
    env: {
      DB: bindings.d1({ id: "15155a61-c838-4796-b0a3-dee4bca7b798", name: "ke-wan-ji" }),
      SAVE_API_KEY: bindings.secret(),
    },
  },
});
