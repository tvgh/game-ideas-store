import { defineConfig } from "vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ mode }) => ({
  plugins: [tailwindcss(), mode !== "render" && cloudflare()],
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
