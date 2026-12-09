import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { legacyLayer } from "../ui/legacyLayer.ts";

// The AMO 中转 client's content (plans/done/relay.md): the desktop shell downloads this build from the service and loads it
// from disk (hot update); a browser opens the same build at the service's /app/. Relative paths for both.
// Tailwind as in packages/ui (2026-12-09, plans/orca-ui.md): its pages are utilities on their elements (src/tailwind.css),
// and the stylesheets it shares with Studio (base, theme, pages) plus its own leftovers sit in the `legacy` layer.
export default defineConfig({
  plugins: [react(), tailwindcss()],
  css: { postcss: { plugins: [legacyLayer] } },
  base: "./",
  build: { outDir: "dist", emptyOutDir: true },
});
