import type { CSSProperties } from "react";

const paths = {
  board: "M3 3h5v7H3zM11 3h5v11h-5z",
  overview: "M3 3h5v5H3zM11 3h5v5h-5zM3 11h5v5H3zM11 11h5v5h-5z",
  canvas: "M3 4h13v10H3zM7 8h5m-2-2v4",
  folder: "M2.5 5h5l2 2h7v8h-14z",
  task: "M4 4h11v11H4zM7 9l2 2 4-4",
  chat: "M3 4h13v9H8l-4 3v-3H3z",
  computer: "M3 3h13v10H3zM6 16h7m-3.5-3v3",
  settings: "M3 5h13M3 9.5h13M3 14h13M6 3v4m7 0v5m-5 0v4",
  git: "M6 5v9m8-9v2a4 4 0 0 1-4 4H6M4 3h4v3H4zM4 13h4v3H4zM12 3h4v3h-4z",
  terminal: "M3 4h13v11H3zM6 7l2 2-2 2m4 0h3",
  browser: "M3 4h13v11H3zM3 7h13m-10 2.5h7",
  plus: "M9.5 4v11M4 9.5h11",
  close: "m5 5 9 9m0-9-9 9",
  left: "M3 4h13v11H3zM7 4v11",
  splitX: "M3 4h13v11H3zM9.5 4v11",
  splitY: "M3 4h13v11H3zM3 9.5h13",
  down: "m5 7 4.5 4.5L14 7",
  right: "m7 5 4.5 4.5L7 14",
  clock: "M16 9.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0ZM9.5 5.5v4l2.5 2",
  file: "M5 2h6l3 3v12H5zM10.5 2v4H14",
  bots: "M4 7h11v7H4zM9.5 7V4M8.5 4h2M7 10.5h.1m4.8 0h.1M2 10v2m15-2v2",
  sources: "M4 4h11l2 8v3H2v-3zM2 12h5l1.5 1.5h2L12 12h5",
} as const;

export type WorkbenchIconName = keyof typeof paths;

export function WorkbenchIcon({ name, style }: { name: WorkbenchIconName; style?: CSSProperties }) {
  return <svg width="17" height="17" viewBox="0 0 19 19" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" style={style}><path d={paths[name]} /></svg>;
}
