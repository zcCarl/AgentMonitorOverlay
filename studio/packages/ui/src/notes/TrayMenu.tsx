import { useEffect, useState } from "react";
import { useHostState } from "../host/useHostState.js";
import { ScratchpadIcon } from "../scratchpad/ScratchpadApp.js";
import { shortcutLabel } from "../scratchpad/logic.js";
import { notesCall } from "./api.js";

// The 便签 program's tray menu (#notes-tray-menu, 2026-10-23): a small window in AMO's look instead of Windows' rounded
// menu. 显示便签 (with the shortcut as bound) / 显示待办 (2026-11-01, while 使用待办 is on; no shortcut) / 设置… / 退出便签;
// Esc or a click elsewhere closes it.

export function TrayMenu() {
  const host = useHostState();
  const [shortcut, setShortcut] = useState("");
  const [todo, setTodo] = useState(false);
  const act = (action: "show" | "todo" | "settings" | "quit" | "close") => window.amo?.notes?.trayAction?.(action);

  useEffect(() => {
    if (host.kind !== "ready") return;
    const read = () =>
      void notesCall(host.link, "GET", "")
        .then((info) => {
          setShortcut(info.shortcut.active);
          setTodo(info.settings.useTodo);
        })
        .catch(() => undefined);
    read();
    // The menu window is made once and shown again each time: read the shortcut again when it comes forward.
    window.addEventListener("focus", read);
    return () => window.removeEventListener("focus", read);
  }, [host]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") act("close");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="tm-root h-full box-border flex flex-col p-1 [border:1px_solid_var(--border-strong)] [background:var(--panel)] [color:var(--text)] select-none" role="menu" aria-label="便签菜单">
      <div className="tm-title flex items-center gap-1.5 [padding:5px_8px_4px] [font-family:var(--font-display)] font-bold [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [color:var(--text-dim)]">
        <ScratchpadIcon size={14} />
        AMO 便签
      </div>
      <button type="button" role="menuitem" className="tm-item flex items-center gap-2 h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] text-left cursor-pointer hover:[background:var(--selected)] hover:outline-none focus-visible:[background:var(--selected)] focus-visible:outline-none [&.strong]:font-semibold strong" onClick={() => act("show")}>
        显示便签
        {shortcut && <span className="tm-key ml-auto [font-family:var(--font-code)] text-[10.5px] font-normal [color:var(--text-faint)]">{shortcutLabel(shortcut).split(" + ").join("+")}</span>}
      </button>
      {todo && (
        <button type="button" role="menuitem" className="tm-item flex items-center gap-2 h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] text-left cursor-pointer hover:[background:var(--selected)] hover:outline-none focus-visible:[background:var(--selected)] focus-visible:outline-none [&.strong]:font-semibold" onClick={() => act("todo")} data-testid="tm-todo">
          显示待办
        </button>
      )}
      <button type="button" role="menuitem" className="tm-item flex items-center gap-2 h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] text-left cursor-pointer hover:[background:var(--selected)] hover:outline-none focus-visible:[background:var(--selected)] focus-visible:outline-none [&.strong]:font-semibold" onClick={() => act("settings")}>
        设置…
      </button>
      <div className="tm-rule h-0.25 [margin:3px_8px] [background:var(--border)]" aria-hidden="true" />
      <button type="button" role="menuitem" className="tm-item flex items-center gap-2 h-6.5 [padding:0_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)] text-left cursor-pointer hover:[background:var(--selected)] hover:outline-none focus-visible:[background:var(--selected)] focus-visible:outline-none [&.strong]:font-semibold" onClick={() => act("quit")}>
        退出便签
      </button>
    </div>
  );
}
