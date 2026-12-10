import { describe, expect, it } from "vitest";
import { CodexEvents } from "./events.js";
import type { CodexAsks } from "./asks.js";
import type { CodexCore } from "./state.js";
import type { CodexServerHandle } from "./server-manager.js";

describe("CodexEvents.handlerFailed", () => {
  // 2026-11-04: a message arriving while the Host shut down threw again from here (store closed), an uncaught exception
  // in the RPC client's handler that made the full unit run exit 1 and stopped 自动打包.
  it("does not throw when the session cannot be looked up (the store already closed)", () => {
    const logged: string[] = [];
    const core = {
      log: (line: string) => logged.push(line),
      findByThread: () => {
        throw Object.assign(new Error("database is not open"), { code: "ERR_INVALID_STATE" });
      },
    } as unknown as CodexCore;
    const events = new CodexEvents(core, {} as CodexAsks, () => undefined);
    expect(() => events.handlerFailed("item/completed", "thr-1", new Error("boom"))).not.toThrow();
    expect(logged[0]).toMatch(/failed to handle item\/completed/);
    expect(logged[1]).toMatch(/could not note the failure of item\/completed.*database is not open/);
  });
});


describe("CodexEvents profile-scoped runtime references", () => {
  it("routes a shared runtime reference using the notifying server's profile", () => {
    const lookups: Array<[string, string | undefined]> = [];
    let updated: unknown;
    const first = { id: "session-a", profileId: "profile-a", runtime: "codex", status: "idle" };
    const second = { id: "session-b", profileId: "profile-b", runtime: "codex", status: "idle" };
    const core = {
      findByThread: (ref: string, profileId?: string) => { lookups.push([ref, profileId]); return profileId === "profile-b" ? second : first; },
      isCurrent: () => true, log: () => undefined, knownState: () => ({ activeTurnId: null }), sessionState: () => ({ activeTurnId: null }),
      store: { findSessionByRuntimeRef: (_runtime: string, _ref: string, profileId?: string) => profileId === "profile-b" ? second : first },
      updateSession: (id: string, patch: unknown) => { updated = [id, patch]; },
    } as unknown as CodexCore;
    const events = new CodexEvents(core, {} as CodexAsks, () => undefined);
    events.onNotification({ profileId: "profile-b", client: {} } as CodexServerHandle, { method: "thread/name/updated", params: { threadId: "shared-ref", threadName: "from-profile-b" } } as never);
    expect(lookups).toContainEqual(["shared-ref", "profile-b"]);
    expect(updated).toEqual(["session-b", { title: "from-profile-b" }]);
  });
});
