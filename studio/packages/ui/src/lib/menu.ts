import { MENU_SURFACE_CLASS } from "../orca/components/ui/menu-surface.js";
import { cn } from "../orca/lib/class-names.js";

// AMO's menus as Orca's (2026-12-09, plans/orca-ui.md 阶段 3): the surface of Orca's menu-surface.ts and the rows of its
// menu-item.ts (26px rows, 13px text, black/8 under the pointer, white/14 in dark, destructive in red), drawn by the
// box through the menu-* variants of orca.css, so the many components that put buttons with a menuitem role into a
// menu need no classes of their own. `ctx-menu` stays as the mark the dismiss rules look for (lib/ContextMenu.tsx).
export const MENU_CLASS = cn(
  "ctx-menu fixed z-[70] flex max-h-[calc(100vh-8px)] min-w-[160px] flex-col overflow-y-auto",
  MENU_SURFACE_CLASS,
  "transition-none animate-in fade-in-0 zoom-in-95 duration-100 motion-reduce:animate-none",
  "menu-row:flex menu-row:w-full menu-row:shrink-0 menu-row:cursor-default menu-row:items-center menu-row:gap-2 menu-row:rounded-md menu-row:border-0 menu-row:bg-transparent menu-row:px-2.5 menu-row:py-[5px] menu-row:text-left menu-row:text-[13px] menu-row:leading-4 menu-row:font-normal menu-row:text-popover-foreground menu-row:outline-hidden menu-row:select-none",
  "menu-row-active:bg-black/8 dark:menu-row-active:bg-white/14 menu-row-disabled:pointer-events-none menu-row-disabled:opacity-40 menu-row-checked:font-medium",
  "menu-row-danger:text-[color-mix(in_srgb,var(--destructive)_78%,black)] dark:menu-row-danger:text-destructive menu-row-danger-active:bg-destructive/10 dark:menu-row-danger-active:bg-destructive/20",
  "menu-row-new:text-primary",
  "menu-sep:mx-1 menu-sep:my-1 menu-sep:h-px menu-sep:shrink-0 menu-sep:border-0 menu-sep:bg-border",
  "menu-sub:flex menu-sub:flex-col menu-sub:pl-2",
  "menu-trail:ml-auto menu-trail:pl-3 menu-trail:font-sans menu-trail:text-[11px] menu-trail:text-muted-foreground",
  "menu-check:inline-block menu-check:w-3.5 menu-check:text-foreground",
  "menu-note:px-2.5 menu-note:py-[5px] menu-note:text-xs menu-note:text-muted-foreground",
);
