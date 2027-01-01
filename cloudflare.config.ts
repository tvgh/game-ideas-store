import { bindings, defineConfig, triggers } from "@cloudflare/config/public";
import * as entrypoint from "./worker/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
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
    assets: { runWorkerFirst: ["/ideas", "/ideas/*", "/stats", "/save", "/api/*"] },
    triggers: [triggers.scheduled({ schedule: "23 3 * * *" })],
    env: {
      ...(mode === "development" ? {} : { ANALYTICS_SQL: bindings.analyticsSql() }),
      ANALYTICS_PLAN: bindings.text("free"),
      AUTH_ORIGIN: mode === "development" ? bindings.secret() : bindings.text("https://www.gameidea.net"),
      GOOGLE_CLIENT_ID: bindings.secret(),
      GOOGLE_CLIENT_SECRET: bindings.secret(),
      AUTH_PUBLIC_LIMITER: bindings.rateLimit({ namespace: "41001", simple: { limit: 30, period: 60 } }),
      AUTH_CALLBACK_LIMITER: bindings.rateLimit({ namespace: "41002", simple: { limit: 60, period: 60 } }),
      DB: bindings.d1({ id: "15155a61-c838-4796-b0a3-dee4bca7b798", name: "ke-wan-ji" }),
      SAVE_API_KEY: bindings.secret(),
      MEDIA_CHANGES_TOKEN: bindings.secret(),
    },
  },
}));
