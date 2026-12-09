// Shared by packages/ui and packages/relay-ui (the relay client imports Studio's base, theme and pages stylesheets).
import { sep } from "node:path";

/** The cascade layers, lowest first; every stylesheet states them so the first one loaded cannot reorder them. */
export const LAYERS = "theme, base, legacy, components, utilities";
const SRC = `${sep}src${sep}`;
const ORCA = `${sep}src${sep}orca${sep}`;

/**
 * AMO's own stylesheets go into the `legacy` layer while pages move over to Orca's (2026-12-08, plans/orca-ui.md).
 * Unlayered, AMO's element rules (button, input…) beat every Tailwind utility on the ported components, as layered
 * styles always lose to unlayered ones. In `legacy`, above Orca's `base` and below `components` / `utilities`, AMO's
 * classes still override Orca's element defaults and Orca's utilities win where both style the same element.
 */
export const legacyLayer = {
  postcssPlugin: "amo-legacy-layer",
  Once(root: any, { AtRule }: any) {
    const file = String(root.source?.input?.file ?? "").replaceAll("/", sep);
    // The relay client's Tailwind entry (relay-ui/src/tailwind.css) is like orca.css: Tailwind's own layers.
    if (!file.includes(SRC) || file.includes(ORCA) || file.endsWith(`${sep}tailwind.css`) || !file.endsWith(".css")) return;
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
