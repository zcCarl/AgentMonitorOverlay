import { describe, expect, it } from "vitest";
import type { ModelProfile, ProfileChoices, Session } from "@amo-studio/protocol";
import { canSelectHandoff, handoffOptions, turnModelLabel, handoffSendHold } from "./modelHandoff.js";
import type { TurnItem } from "./turns.js";

const profiles: ModelProfile[] = [{ id: "old", label: "旧渠道", runtime: "codex", provider: null, model: "changed-default" }];
const choices: ProfileChoices = { profileId: "new", source: "builtin", defaultPermission: "read-only", permissions: [{ id: "read-only", label: "只读", description: "" }, { id: "full", label: "全权", description: "", unavailable: "不支持" }], models: [{ id: "new-model", label: "新型号", efforts: ["low", "high"], defaultEffort: "low" }] };
const session = { runtime: "codex", kind: "main", writer: "workbench", status: "running", archivedAt: null } as Session;
const turn = { type: "turn", model: "old-model", profileId: "old", effort: "high" } as TurnItem;

describe("model handoff", () => {
  it("holds only a pending handoff during a live turn and releases it when the turn ends", () => {
    const pending = { ...session, pendingHandoff: { profileId: "new" } } as Session;
    expect(handoffSendHold(pending)).toContain("本轮结束");
    expect(handoffSendHold({ ...pending, status: "idle" })).toBe("");
    expect(handoffSendHold(session)).toBe("");
  });
  it("normalizes unsupported effort, fast and permissions to target choices", () => {
    expect(handoffOptions(choices, "new-model", { effort: "max", permission: "full", fast: true })).toEqual({ model: "new-model", effort: "low", permission: "read-only", fast: false });
    expect(handoffOptions(choices, "new-model", { effort: "high", permission: "read-only", fast: false }).effort).toBe("high");
  });
  it("allows busy main sessions but rejects copies, subagents, terminals and read-only views", () => {
    expect(canSelectHandoff(session, false)).toBe(true);
    expect(canSelectHandoff(session, true)).toBe(false);
    for (const patch of [{ runtime: "remote" }, { kind: "sub" }, { writer: "terminal-shared" }, { writer: "terminal-handoff" }, { writer: "archived" }]) expect(canSelectHandoff({ ...session, ...patch } as Session, false)).toBe(false);
  });
  it("uses frozen model and effort, even after profile defaults and current session changed", () => {
    expect(turnModelLabel(turn, "current-model", profiles, true)).toBe("旧渠道/old-model · 高");
    expect(turnModelLabel({ ...turn, profileId: "deleted" }, "current-model", profiles, true)).toBe("deleted/old-model · 高");
  });
  it("does not attribute legacy rounds to the new model after any switch or binding", () => {
    expect(turnModelLabel(null, "current", profiles, true)).toBe("未知");
    expect(turnModelLabel({ bindingId: "b" } as TurnItem, "current", profiles, false)).toBe("未知");
    expect(turnModelLabel(null, "current", profiles, false)).toBe("current");
  });
});
