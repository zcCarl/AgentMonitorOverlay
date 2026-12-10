import { expect, it } from "vitest";
import type { Session } from "@amo-studio/protocol";
import { terminalBlockedReason } from "./terminalAvailability.js";

it("keeps busy, missing runtimeRef and running Claude disabled for both menus", () => {
  const idle = { runtime: "claude", runtimeRef: "fixture", status: "idle" } as Pick<Session, "runtime" | "runtimeRef" | "status">;
  expect(terminalBlockedReason(idle, true)).toContain("尚未完成");
  expect(terminalBlockedReason({ ...idle, runtimeRef: null }, false)).toContain("没有运行记录");
  expect(terminalBlockedReason({ ...idle, status: "running" }, false)).toContain("正在运行");
  expect(terminalBlockedReason(idle, false)).toBeUndefined();
  expect(terminalBlockedReason({ ...idle, runtime: "codex", status: "running" }, false)).toBeUndefined();
});
