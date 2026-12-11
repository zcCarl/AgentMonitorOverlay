import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { legacyLayer } from "./legacyLayer.ts";
import { buildIdentity } from "../../scripts/build-identity.mjs";

export default defineConfig(({ command }) => ({
  // HMR keeps changing modules after configuration was read; only a production build has a fixed identity.
  define: { __AMO_UI_BUILD__: command === "build" ? JSON.stringify(buildIdentity()) : "null" },
  // Tailwind v4 for the Orca-styled interface (2026-12-08, plans/orca-ui.md); its stylesheet is src/orca/styles/orca.css.
  plugins: [react(), tailwindcss()],
  css: { postcss: { plugins: [legacyLayer] } },
  base: "./",
  server: { host: "127.0.0.1", port: 47901, strictPort: true },
  // Four pages: Studio (index.html), the AMO 便签's (notes.html) and the AMO Reviewer's (reviewer.html) (2026-10-23), and
  // AMO 平台's (platform.html, 2026-10-28), each with only what it needs. tower.html (2026-11-15) is not a program's page:
  // 脉络的楼, which Studio shows in an iframe inside a session (three.js stays out of the workbench's bundle).
  build: { outDir: "dist", emptyOutDir: true, rolldownOptions: { input: { main: "index.html", notes: "notes.html", reviewer: "reviewer.html", platform: "platform.html", tower: "tower.html" } } },
  // The highlight worker loads grammars on demand: ES module workers keep those imports split.
  worker: { format: "es" },
}));
