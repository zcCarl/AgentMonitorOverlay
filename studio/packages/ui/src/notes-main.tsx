import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ScratchpadApp } from "./scratchpad/ScratchpadApp.js";
import { NotesSettingsApp } from "./notes/NotesSettingsApp.js";
import { TrayMenu } from "./notes/TrayMenu.js";
import { TodoApp } from "./todo/TodoApp.js";
// Orca's styles (2026-12-08, plans/orca-ui.md). AMO's own sheets are in the `legacy` cascade layer (vite.config.ts), so
// where both name a token (--border, --primary…) Orca's wins whatever the import order.
import "./orca/styles/orca.css";
import "@fontsource-variable/noto-sans-sc";
import "@fontsource-variable/noto-serif-sc";
import "@fontsource-variable/jetbrains-mono";
// The controls the 便签 windows use (buttons, fields), then their own styles.
import "./styles/base.css";
import "./styles/controls.css";
import "./workbench/orca/theme.css";
import "./shell/shell.css";
import "./task/task.css";
import "./settings/settings.css";
import "./scratchpad/scratchpad.css";
import "./notes/notes.css";
import "./todo/todo.css";
import "./workbench/orca/pages.css";
import { applyTheme } from "./lib/theme.js";
import { WindowBoundary } from "./lib/ErrorBoundary.js";

// The AMO 便签 program's own entry (notes.html, 2026-10-23): its windows only — the 便签 (#scratchpad), its settings
// (#notes-settings), its tray menu (#notes-tray-menu) and 待办 (#todo, 2026-11-01) — not Studio's whole bundle, so it
// starts quicker.

// 主题 is 便签's own setting (2026-10-29): its main process sets the system colours for its windows, which base.css
// follows when no theme is forced here.
applyTheme("system");
const hash = location.hash;
const view = hash === "#notes-settings" ? "settings" : hash === "#notes-tray-menu" ? "tray" : hash === "#todo" ? "todo" : "pad";
document.documentElement.classList.add(view === "settings" ? "notes-settings-mode" : view === "tray" ? "notes-tray-mode" : "scratchpad-mode");

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
createRoot(root).render(
  <StrictMode>
    <WindowBoundary>{view === "settings" ? <NotesSettingsApp /> : view === "tray" ? <TrayMenu /> : view === "todo" ? <TodoApp /> : <ScratchpadApp />}</WindowBoundary>
  </StrictMode>,
);
