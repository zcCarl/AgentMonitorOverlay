import type { CSSProperties } from "react";
import {
  ArrowLeft, ArrowRight, ArrowUp, Bot, CalendarClock, ChevronDown, ChevronRight, CircleCheck, Clock, Columns2, Ellipsis, FileText, Folder,
  FolderGit2, FolderPlus, GitBranch, Globe, Inbox, LayoutDashboard, LayoutGrid, ListTodo, MessageSquare, Monitor,
  PanelLeft, PanelRight, PenTool, Plus, Rows2, Search, Server, SlidersHorizontal, SquareCheckBig, SquareTerminal, Users, X,
  type LucideIcon,
} from "lucide-react";

// The workbench's icons are Orca's (2026-12-08): lucide, as Orca draws each of these places (its sidebar nav, tab strip,
// pane actions), at its sizes (16px, stroke 1.75). The names are the workbench's own, so the panes need not change.
const icons = {
  board: LayoutDashboard,
  overview: LayoutGrid,
  canvas: PenTool,
  folder: Folder,
  task: SquareCheckBig,
  chat: MessageSquare,
  computer: Monitor,
  settings: SlidersHorizontal,
  git: GitBranch,
  terminal: SquareTerminal,
  browser: Globe,
  plus: Plus,
  close: X,
  left: PanelLeft,
  panelRight: PanelRight,
  splitX: Columns2,
  splitY: Rows2,
  down: ChevronDown,
  right: ChevronRight,
  clock: CalendarClock,
  time: Clock,
  file: FileText,
  bots: Bot,
  squad: Users,
  sources: Inbox,
  search: Search,
  tasks: ListTodo,
  server: Server,
  folderPlus: FolderPlus,
  repo: FolderGit2,
  more: Ellipsis,
  send: ArrowUp,
  done: CircleCheck,
  back: ArrowLeft,
  forward: ArrowRight,
} satisfies Record<string, LucideIcon>;

export type WorkbenchIconName = keyof typeof icons;

export function WorkbenchIcon({ name, style, size = 16, strokeWidth = 1.75 }: { name: WorkbenchIconName; style?: CSSProperties; size?: number; strokeWidth?: number }) {
  const Icon = icons[name];
  return <Icon size={size} strokeWidth={strokeWidth} aria-hidden="true" {...(style ? { style } : {})} />;
}
