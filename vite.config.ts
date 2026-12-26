import { defineConfig } from "vite";
import { env } from "node:process";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

const revision = env.GITHUB_SHA || env.RENDER_GIT_COMMIT;
export default defineConfig(({ mode }) => ({
  plugins: [
    tailwindcss(),
    mode !== "render" && cloudflare(),
    !!revision && /^[a-f0-9]{40}$/.test(revision) && {
      name: "catalog-revision",
      transformIndexHtml() {
        return [{ tag: "meta", attrs: { name: "revision", content: revision } }];
      },
    },
  ],
  // Never resolve the /ideas API request to the repository's ideas.json seed.
  resolve: { extensions: [".mjs", ".js", ".mts", ".ts", ".jsx", ".tsx"] },
  build: {
    rolldownOptions: {
      onwarn(warning, warn) {
        // The SPA is entirely client-rendered, so dependency RSC markers are redundant.
        if (warning.code === "MODULE_LEVEL_DIRECTIVE" && warning.message.includes("use client")) return;
        warn(warning);
      },
    },
  },
  publicDir: "web/public",
}));
