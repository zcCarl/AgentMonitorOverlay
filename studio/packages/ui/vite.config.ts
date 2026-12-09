import { sep } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

/** The cascade layers, lowest first; every stylesheet states them so the first one loaded cannot reorder them. */
const LAYERS = "theme, base, legacy, components, utilities";
const SRC = `${sep}src${sep}`;
const ORCA = `${sep}src${sep}orca${sep}`;

/**
 * AMO's own stylesheets go into the `legacy` layer while pages move over to Orca's (2026-12-08, plans/orca-ui.md).
 * Unlayered, AMO's element rules (button, input…) beat every Tailwind utility on the ported components, as layered
 * styles always lose to unlayered ones. In `legacy`, above Orca's `base` and below `components` / `utilities`, AMO's
 * classes still override Orca's element defaults and Orca's utilities win where both style the same element.
 */
const legacyLayer = {
  postcssPlugin: "amo-legacy-layer",
  Once(root: any, { AtRule }: any) {
    const file = String(root.source?.input?.file ?? "").replaceAll("/", sep);
    if (!file.includes(SRC) || file.includes(ORCA) || !file.endsWith(".css")) return;
    const hoisted = root.nodes.filter((node: any) => node.type === "atrule" && (node.name === "import" || node.name === "charset"));
    // A page's leftover class rules (classes set outside className) sit in `@layer utilities` of their own
    // (2026-12-09, plans/orca-ui.md), so they meet the page's utilities by specificity; they stay out of `legacy`.
    const own = root.nodes.filter((node: any) => node.type === "atrule" && node.name === "layer" && node.params === "utilities" && node.nodes);
    const layer = new AtRule({ name: "layer", params: "legacy" });
    for (const node of [...root.nodes]) if (!hoisted.includes(node) && !own.includes(node)) layer.append(node.remove());
    root.append(layer);
    for (const node of own) root.append(node.remove());
    // @import has to come first; only @layer statements may go before it.
    for (const node of hoisted.reverse()) root.prepend(node.remove());
    root.prepend(new AtRule({ name: "layer", params: LAYERS }));
  },
};

export default defineConfig({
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
});
