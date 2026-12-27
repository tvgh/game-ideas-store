import { defineConfig } from "vite";
import { env } from "node:process";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

const revision = env.GITHUB_SHA || env.RENDER_GIT_COMMIT;
export default defineConfig(({ mode }) => ({
  plugins: [
    tailwindcss(),
    mode !== "render" && mode !== "mobile" && cloudflare(),
    mode === "mobile" && {
      name: "mobile-shell",
      transformIndexHtml(html) {
        const build = env.MOBILE_BUILD || String(Math.floor(Date.now() / 1000));
        if (!/^[1-9]\d{0,12}$/.test(build)) throw new Error("Invalid mobile build number");
        return {
          html: html.replace("<html ", '<html class="mobile" ').replace("initial-scale=1.0", "initial-scale=1.0, viewport-fit=cover"),
          tags: [{ tag: "meta", attrs: { name: "mobile-build", content: build } }],
        };
      },
    },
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
    outDir: mode === "mobile" ? "dist-app" : "dist",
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
