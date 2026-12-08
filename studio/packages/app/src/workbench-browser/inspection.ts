/// <reference lib="dom" />
import type { BrowserInspection } from "./model.js";

// The page supplies element data only. AMO runs this fixed picker in an isolated world without a preload.
export const INSPECTION_WORLD = 1249;

export function inspectionScript(cancelEvent: string): string {
  return "(" + inspectInteraction.toString() + ")(" + JSON.stringify(cancelEvent) + ")";
}

export function cancelInspectionScript(event: string): string {
  return "window.dispatchEvent(new Event(" + JSON.stringify(event) + "))";
}

// This function is serialized as one script. Keep all of its dependencies inside this scope.
function inspectInteraction(cancelEvent: string): Promise<BrowserInspection | null> {
  return new Promise((resolve) => {
    const overlay = document.createElement("div");
    Object.assign(overlay.style, {
      position: "fixed", zIndex: "2147483647", pointerEvents: "none", boxSizing: "border-box",
      border: "2px solid #468bff", background: "rgba(70, 139, 255, 0.12)", display: "none",
    });
    document.documentElement.append(overlay);
    let finished = false;
    const timeout = setTimeout(() => finish(null), 45_000);
    function finish(result: BrowserInspection | null) {
      if (finished) return;
      finished = true;
      clearTimeout(timeout);
      for (const [name, listener] of listeners) window.removeEventListener(name, listener, true);
      overlay.remove();
      resolve(result);
    }
    function target(event: Event): Element | null {
      return event.composedPath().find((node): node is Element => node instanceof Element) ?? null;
    }
    function move(event: Event) {
      const element = event.isTrusted ? target(event) : null;
      if (!element) return;
      const bounds = element.getBoundingClientRect();
      Object.assign(overlay.style, {
        display: "block", left: bounds.x + "px", top: bounds.y + "px",
        width: bounds.width + "px", height: bounds.height + "px",
      });
    }
    function block(event: Event) {
      if (!(event instanceof MouseEvent) || !event.isTrusted || event.button !== 0) return;
      event.preventDefault();
      event.stopImmediatePropagation();
    }
    function pick(event: Event) {
      if (!(event instanceof MouseEvent) || !event.isTrusted || event.button !== 0) return;
      block(event);
      const element = target(event);
      if (!element) return;
      try { finish(snapshot(element)); } catch { finish(null); }
    }
    function key(event: Event) {
      if (event instanceof KeyboardEvent && event.isTrusted && event.key === "Escape") {
        event.preventDefault();
        event.stopImmediatePropagation();
        finish(null);
      }
    }
    function locator(element: Element): string {
      const parts: string[] = [];
      for (let node: Element | null = element; node && parts.length < 12;) {
        const root: Node = node.getRootNode();
        const parent: Element | null = node.parentElement;
        const name = CSS.escape(node.localName);
        if (node.id && node.id.length < 121) {
          parts.unshift("#" + CSS.escape(node.id));
          if (!(root instanceof ShadowRoot)) break;
          parts.unshift(">>>");
          node = root.host;
          continue;
        }
        const siblings = parent?.children ?? (root instanceof ShadowRoot ? root.children : []);
        const same = Array.from(siblings).filter((child) => child.localName === node?.localName);
        parts.unshift(same.length > 1 ? name + ":nth-of-type(" + (same.indexOf(node) + 1) + ")" : name);
        if (parent) node = parent;
        else {
          node = root instanceof ShadowRoot ? root.host : null;
          if (node) parts.unshift(">>>");
        }
      }
      return parts.join(" > ").replace(/ > >>> > /g, " >>> ").slice(0, 1000);
    }
    const settings = [
      "display", "position", "box-sizing", "width", "height", "max-width", "min-height",
      "padding", "margin", "gap", "overflow", "flex-direction", "align-items", "justify-content",
      "grid-template-columns", "font-family", "font-size", "font-weight", "line-height",
      "letter-spacing", "text-align", "color", "background-color", "border", "border-radius",
      "box-shadow", "opacity",
    ];
    const attributes = ["id", "class", "role", "type", "alt", "aria-label"];
    const excluded = new Set(["script", "style", "template", "iframe", "object", "embed", "textarea"]);
    const privateArea = 'input,textarea,[contenteditable]:not([contenteditable="false"])';
    function escaped(value: string): string {
      return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
    }
    function markup(element: Element): string {
      let remaining = 16;
      const render = (node: Node, depth: number): string => {
        if (node.nodeType === Node.TEXT_NODE) return escaped((node.nodeValue ?? "").trim().slice(0, 140));
        if (!(node instanceof Element) || excluded.has(node.localName)) return "";
        if (--remaining < 0) return "…";
        const name = node.localName;
        const props = attributes.map((key) => {
          const value = node.getAttribute(key);
          return value ? " " + key + '="' + escaped(value.slice(0, 120)) + '"' : "";
        }).join("");
        if (node.closest(privateArea)) return "<" + name + props + ">";
        const body = depth < 3 ? Array.from(node.childNodes).slice(0, 10).map((child) => render(child, depth + 1)).join(" ") : "…";
        return "<" + name + props + ">" + body + "</" + name + ">";
      };
      return render(element, 0).slice(0, 1800);
    }
    function snapshot(element: Element): BrowserInspection {
      const url = new URL(location.href);
      const computed = getComputedStyle(element);
      const styles = Object.fromEntries(settings.map((key) => [key, computed.getPropertyValue(key).slice(0, 160)]).filter((pair) => pair[1]));
      const bounds = element.getBoundingClientRect();
      return { url: url.origin + url.pathname, selector: locator(element), html: markup(element), styles, width: Math.round(bounds.width), height: Math.round(bounds.height) };
    }
    const listeners: Array<[string, EventListener]> = [
      ["pointermove", move], ["pointerdown", block], ["pointerup", block],
      ["click", pick], ["keydown", key], ["pagehide", () => finish(null)],
      [cancelEvent, () => finish(null)],
    ];
    for (const [name, listener] of listeners) window.addEventListener(name, listener, true);
  });
}
