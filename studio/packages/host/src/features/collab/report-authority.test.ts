import { expect, it } from "vitest";
import { multiRuntimeFixture } from "../model-selection/multi-runtime.test-support.js";
import { PERMISSIONS } from "../sessions/peer-permissions.js";

it.each([false, true])("reporting preserves user-owned target permissions and respects a paused preselection (governance=%s)", async enabled => {
  const f = await multiRuntimeFixture("codex", "read-only");
  try {
    f.service.config.updateSettings({ experimentalFeatures: enabled ? ["desk", "agent-governance"] : ["desk"] });
    const target = await f.service.tasks.addSession(f.task.id, { profileId: "claude", options: { permission: PERMISSIONS.claude.full } });
    f.store.setSessionReportTo(f.caller.id, target.id);
    f.store.setKv(`report-when:${f.caller.id}`, "handoff");
    const before = f.store.getSession(target.id)!.options;
    const sent = await f.service.collab.handoff(f.caller.id, "只读检查报告", false);
    expect(sent.notification.state).toBe("delivered");
    expect(f.store.getSession(target.id)!.options).toEqual(before);
    expect(f.store.getSession(f.caller.id)!.options.permission).toBe(PERMISSIONS.codex["read-only"]);
    expect(f.store.getItem(sent.notification.itemId!)?.type).toBe("user");
    expect(f.store.getItem(sent.notification.itemId!)).toMatchObject({ origin: { kind: "report", sessionId: f.caller.id } });

    // This setter models the person's authenticated UI preselection; report/mail have no tool to choose this target.
    await f.service.sessions.setPendingHandoff(target.id, { profileId: "antigravity", options: { permission: PERMISSIONS.antigravity.full } });
    const chosen = f.store.getSession(target.id)!.pendingHandoff;
    f.service.sessions.inbox.pause(target.id);
    f.runtime.sendMessage.mockClear();
    const held = await f.service.collab.handoff(f.caller.id, "后续报告", false);
    expect(held).toMatchObject({ woke: false, notification: { state: "queued" } });
    expect(f.runtime.sendMessage).not.toHaveBeenCalled();
    expect(f.store.getSession(target.id)!.pendingHandoff).toEqual(chosen);
    f.service.sessions.inbox.resume(target.id);
    await f.service.sessions.inbox.flush(target.id);
    expect(f.runtime.sendMessage).toHaveBeenCalledTimes(1);
    expect(f.store.getSession(target.id)).toMatchObject({ profileId: "antigravity", pendingHandoff: null, options: { permission: PERMISSIONS.antigravity.full } });
    expect(f.store.getSession(f.caller.id)!.options.permission).toBe(PERMISSIONS.codex["read-only"]);
  } finally { await f.close(); }
});
