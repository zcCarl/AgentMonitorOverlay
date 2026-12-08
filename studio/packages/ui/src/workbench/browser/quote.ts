import type { BrowserInspection } from "./bridge.js";

function codeBlock(lang: string, body: string): string {
  const longest = (body.match(/~+/g) ?? []).reduce((max, group) => Math.max(max, group.length), 0);
  const fence = "~".repeat(Math.max(3, longest + 1));
  return [fence + lang, body, fence].join("\n");
}

export function formatBrowserInspection(inspection: BrowserInspection): string {
  const styles = Object.entries(inspection.styles).map(([name, value]) => name + ": " + value + ";").join("\n");
  return [
    "页面：" + inspection.url,
    "元素：" + inspection.selector,
    "尺寸：" + inspection.width + " × " + inspection.height + " px",
    "",
    codeBlock("html", inspection.html),
    "",
    codeBlock("css", styles),
  ].join("\n");
}
