import { useLayoutEffect, type RefObject } from "react";
import type { WorkbenchBrowserBridge } from "./bridge.js";

const NATIVE_OCCLUDERS = "[aria-modal='true'], .modal-backdrop, .context-menu, [data-hide-workbench-browser]";

function viewRect(viewport: HTMLElement) {
  if (document.visibilityState === "hidden" || document.querySelector(NATIVE_OCCLUDERS)) return null;
  const rect = viewport.getBoundingClientRect();
  const x = Math.max(0, Math.ceil(rect.x));
  const y = Math.max(0, Math.ceil(rect.y));
  const right = Math.min(window.innerWidth, Math.floor(rect.right));
  const bottom = Math.min(window.innerHeight, Math.floor(rect.bottom));
  if (right <= x || bottom <= y) return null;
  // Native children paint above the web UI. Even a popover without a modal role must remain reachable.
  const corners = [[x, y], [right - 1, y], [x, bottom - 1], [right - 1, bottom - 1], [(x + right) / 2, (y + bottom) / 2]];
  if (corners.some(([a, b]) => !viewport.contains(document.elementFromPoint(a!, b!)))) return null;
  return { x, y, width: right - x, height: bottom - y };
}

export function useBrowserBounds(bridge: WorkbenchBrowserBridge | undefined, id: string, viewport: RefObject<HTMLElement | null>, visible: boolean) {
  useLayoutEffect(() => {
    const node = viewport.current;
    if (!bridge || !node || !visible) return;
    let frame = 0;
    let last = "";
    const measure = () => {
      frame = 0;
      const rect = viewRect(node);
      const key = JSON.stringify(rect);
      if (key === last) return;
      last = key;
      void bridge.request({ id, action: "bounds", rect }).catch(() => undefined);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    const resize = new ResizeObserver(schedule);
    resize.observe(node);
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, {
      childList: true, subtree: true, attributes: true,
      attributeFilter: ["class", "style", "hidden", "aria-modal", "data-hide-workbench-browser"],
    });
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    document.addEventListener("visibilitychange", schedule);
    measure();
    return () => {
      if (frame) cancelAnimationFrame(frame);
      resize.disconnect();
      mutations.disconnect();
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      document.removeEventListener("visibilitychange", schedule);
      void bridge.request({ id, action: "bounds", rect: null }).catch(() => undefined);
      void bridge.request({ id, action: "cancel-inspect" }).catch(() => undefined);
    };
  }, [bridge, id, viewport, visible]);
}
