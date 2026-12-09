import { CANVAS_COLORS, type CanvasColor } from "@amo-studio/protocol";
import { ContextMenu } from "../lib/ContextMenu.js";

// The canvas's right-click menu (stage 16, after Obsidian Canvas): one for the empty canvas, a card, a note, a group
// or a dependency line. Items, separators and a row of colour marks; it closes on a pick or as every menu does
// (lib/ContextMenu.tsx: Escape, a click elsewhere, the wheel, the window losing focus) and stays inside the window.

export type MenuEntry =
  | { kind: "item"; label: string; onPick(): void; danger?: boolean; disabled?: boolean; hint?: string; testId?: string }
  | { kind: "colors"; value: CanvasColor | undefined; onPick(color: CanvasColor | null): void }
  | { kind: "sep" };

export const item = (label: string, onPick: () => void, more: { danger?: boolean; disabled?: boolean; hint?: string; testId?: string } = {}): MenuEntry => ({ kind: "item", label, onPick, ...more });
export const SEP: MenuEntry = { kind: "sep" };

export function CanvasMenu({ x, y, label, entries, onClose }: { x: number; y: number; label: string; entries: readonly MenuEntry[]; onClose(): void }) {
  return (
    <ContextMenu at={{ x, y }} label={label} onClose={onClose} className="canvas-menu min-w-47.5 [&_.menu-sep]:h-0.25 [&_.menu-sep]:[margin:4px_6px] [&_.menu-sep]:[background:var(--border)]" testId="canvas-menu">
      {entries.map((e, i) => {
        if (e.kind === "sep") return <div key={`sep${i}`} className="menu-sep" role="separator" />;
        if (e.kind === "colors") {
          return (
            <div key="colors" className="canvas-menu-colors flex items-center gap-2 [padding:6px_10px_8px]" role="group" aria-label="标记颜色">
              {CANVAS_COLORS.map((c) => (
                <button
                  key={c.id}
                  type="button"
                  role="menuitemradio"
                  aria-checked={e.value === c.id}
                  aria-label={`标${c.label}色`}
                  title={`标${c.label}色`}
                  className="color-swatch [.ctx-menu_&]:w-4.5 [.ctx-menu_&]:h-4.5 [.ctx-menu_&]:p-0 [.ctx-menu_&]:[border-radius:50%] [.ctx-menu_&]:[border:2px_solid_transparent] [.ctx-menu_&]:flex-none [.ctx-menu_&[data-color='red']]:[background:var(--mark-red)] [.ctx-menu_&[data-color='yellow']]:[background:var(--mark-yellow)] [.ctx-menu_&[data-color='green']]:[background:var(--mark-green)] [.ctx-menu_&[data-color='blue']]:[background:var(--mark-blue)] [.ctx-menu_&[aria-checked='true']]:[outline:2px_solid_var(--text)] [.ctx-menu_&[aria-checked='true']]:[outline-offset:2px] [.ctx-menu_&:hover]:[transform:scale(1.12)]"
                  data-color={c.id}
                  onClick={() => {
                    onClose();
                    e.onPick(e.value === c.id ? null : c.id);
                  }}
                />
              ))}
              <button
                type="button"
                role="menuitemradio"
                aria-checked={!e.value}
                aria-label="不标颜色"
                title="不标颜色"
                className="color-swatch [.ctx-menu_&]:w-4.5 [.ctx-menu_&]:h-4.5 [.ctx-menu_&]:p-0 [.ctx-menu_&]:[border-radius:50%] [.ctx-menu_&]:[border:2px_solid_transparent] [.ctx-menu_&]:flex-none [.ctx-menu_&[data-color='red']]:[background:var(--mark-red)] [.ctx-menu_&[data-color='yellow']]:[background:var(--mark-yellow)] [.ctx-menu_&[data-color='green']]:[background:var(--mark-green)] [.ctx-menu_&[data-color='blue']]:[background:var(--mark-blue)] [.ctx-menu_&[aria-checked='true']]:[outline:2px_solid_var(--text)] [.ctx-menu_&[aria-checked='true']]:[outline-offset:2px] [.ctx-menu_&:hover]:[transform:scale(1.12)] none"
                onClick={() => {
                  onClose();
                  e.onPick(null);
                }}
              />
            </div>
          );
        }
        return (
          <button
            key={e.label}
            type="button"
            role="menuitem"
            className={e.danger ? "menu-danger" : undefined}
            disabled={e.disabled}
            title={e.hint}
            data-testid={e.testId}
            onClick={() => {
              onClose();
              e.onPick();
            }}
          >
            {e.label}
          </button>
        );
      })}
    </ContextMenu>
  );
}
