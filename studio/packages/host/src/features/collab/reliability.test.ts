import { afterEach, expect, it, vi } from "vitest";
import { join } from "node:path";
import { Store } from "../../store/store.js";
import { selectionFixture } from "../model-selection/selection.test-support.js";
import { askPersonNow, writeMembers, writeSquads, type SquadRecord } from "../../core/squads.js";

afterEach(() => vi.restoreAllMocks());

it.each(["retryNoteId", "requestId"] as const)("recovers the original recipient by %s after the first mail write fails", async key => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    const other = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    vi.spyOn(f.store, "putMail").mockImplementationOnce(() => { throw new Error("first mail write failed"); });
    const submit = (noteId?: string) => f.service.collab.handoff(child.id, "saved", false, noteId, key === "requestId" ? "request-one" : undefined);
    const first = await submit();
    expect(first.notification.state).toBe("failed");
    expect(f.store.listMail()).toHaveLength(0);
    const reopened = new Store(join(f.root, "studio.db"));
    try {
      expect(reopened.listSessionNotes(child.id)).toMatchObject([{ id: first.note.id, handoffReportTo: f.caller.id }]);
    } finally { reopened.close(); }
    if (key === "retryNoteId") f.store.setSessionReportTo(child.id, other.id);
    else {
      f.store.putRemoteSession({ ...f.store.getSession(child.id)!, reportTo: undefined });
      f.store.setKv(`report-when:${child.id}`, "each");
    }
    const retryId = key === "retryNoteId" ? first.note.id : undefined;
    f.store.updateSession(f.caller.id, { writer: "archived" });
    expect((await submit(retryId)).notification).toMatchObject({ state: "failed", sessionId: f.caller.id });
    f.store.updateSession(f.caller.id, { writer: "workbench" });
    f.service.sessions.inbox.pause(f.caller.id);
    expect((await submit(retryId)).notification).toMatchObject({ state: "queued", sessionId: f.caller.id });
    expect(f.store.listSessionNotes(child.id)).toHaveLength(1);
    expect(f.store.listMail().map(m => m.to)).toEqual([{ kind: "session", sessionId: f.caller.id }]);
    expect(f.service.sessions.inbox.held(f.caller.id)).toHaveLength(1);
    expect(f.store.listItems(other.id)).toHaveLength(0);
  } finally { await f.close(); }
});

it("never invents an original recipient for a legacy note, and uses its mail when present", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    const note = f.service.collab.addTaskNote(f.task.id, { kind: "handoff", text: "legacy" }, child.id);
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    const retry = () => f.service.collab.handoff(child.id, "legacy", false, note.id);
    expect((await retry()).notification.state).toBe("unknown");
    expect(f.store.listMail()).toHaveLength(0);
    const original = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.service.sessions.inbox.pause(original.id);
    f.service.collab.sendMail(child.id, { kind: "session", sessionId: original.id }, "legacy", { id: `mail-handoff-note:${note.id}`, origin: { kind: "report", from: "child", sessionId: child.id, state: "done" } });
    f.store.setKv(`report-when:${child.id}`, "each");
    expect((await retry()).notification).toMatchObject({ state: "queued", sessionId: original.id });
  } finally { await f.close(); }
});

it("retains a first submission's decision to skip notifications when later reporting settings change", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    const first = await f.service.collab.handoff(child.id, "no notification", false);
    expect(first.notification.state).toBe("not-requested");
    f.store.setKv(`report-when:${child.id}`, "handoff");
    expect((await f.service.collab.handoff(child.id, "retry", false, first.note.id)).notification.state).toBe("not-requested");
    expect(f.store.listMail()).toHaveLength(0);
  } finally { await f.close(); }
});

it("handoff keeps its note but never reports a failed notification as woke", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    f.store.updateSession(f.caller.id, { writer: "archived" });
    const result = await f.service.collab.handoff(child.id, "结果已保存", false);
    expect(f.store.listTaskNotes(f.task.id).some(n => n.id === result.note.id)).toBe(true);
    expect(result.woke).toBe(false);
  } finally { await f.close(); }
});

it("a failed inbox delivery is not delivered", async () => {
  const f = await selectionFixture();
  try {
    vi.spyOn(f.service.sessions, "resendLocked").mockRejectedValue(new Error("synthetic send failure"));
    const result = await f.service.sessions.inbox.put(f.caller.id, "合成通知");
    expect(result.delivered).toBe(false);
    expect(f.store.listItems(f.caller.id).some(i => i.type === "user" && i.delivery === "unsent")).toBe(true);
  } finally { await f.close(); }
});

it("task mail remains a shared queue, while session mail belongs only to its recipient", async () => {
  const f = await selectionFixture();
  try {
    const other = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.service.collab.sendMail(null, { kind: "task", taskId: f.task.id }, "共享");
    f.service.collab.sendMail(null, { kind: "session", sessionId: other.id }, "定向");
    expect(f.service.collab.readMailFromSession(f.caller.id).map(m => m.text)).toEqual(["共享"]);
    expect(f.service.collab.readMailFromSession(other.id).map(m => m.text)).toEqual(["定向"]);
  } finally { await f.close(); }
});

it.each(["semi", "manual"] as const)("ordinary mail survives auto to %s during a turn, while decision routing follows the current mode", async mode => {
  const f = await selectionFixture();
  try {
    f.service.config.updateSettings({ experimentalFeatures: ["desk"] });
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null, status: "running" });
    writeSquads(f.store, [{ id: "squad", name: "合成小队", leadSessionId: f.caller.id, endedAt: null, memberText: {}, grants: [], groups: [] } as unknown as SquadRecord]);
    const member = { squad: "squad", item: null, since: "2026-01-01", modeAt: "2026-01-02" };
    f.store.appendItem({ id: "turn", sessionId: child.id, type: "turn", turnId: "turn", state: "running", startedAt: "2026-01-01", createdAt: "2026-01-01" });
    writeMembers(f.store, { [child.id]: { ...member, mode: "auto" } });
    expect(() => f.service.collab.requestDecisionFromSession(child.id, "选择", [])).toThrow(/自动档/);
    writeMembers(f.store, { [child.id]: { ...member, mode } });
    // The old leaveMail applied this decision-only advice to EVERY ordinary message and threw before storing it.
    expect(askPersonNow(f.store, child.id, f.caller.id)).toContain("人刚把你的档位");
    f.service.sessions.inbox.pause(f.caller.id);
    const mail = await f.service.collab.leaveMail(child.id, { kind: "session", sessionId: f.caller.id }, "普通进度与证据");
    expect(mail).toMatchObject({ state: "forwarded", delivery: { state: "queued", reason: expect.stringContaining("暂停") } });
    expect(f.service.collab.requestDecisionFromSession(child.id, "请决定", []).state).toBe("open");
  } finally { f.service.desk.close(); await f.close(); }
});

it("retries one failed handoff notification by note id, retains its original recipient, and respects a pause", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    f.store.updateSession(f.caller.id, { writer: "archived" });
    const first = await f.service.collab.handoff(child.id, "交付证据", false);
    expect(first.notification.state).toBe("failed");
    expect(f.store.listMail({ sessionId: f.caller.id })).toHaveLength(1);
    f.store.updateSession(f.caller.id, { writer: "workbench" });
    f.service.sessions.inbox.pause(f.caller.id);
    const resend = vi.spyOn(f.service.sessions, "resendLocked");
    const retried = await f.service.collab.handoff(child.id, "不应覆盖原文", false, first.note.id);
    expect(retried.notification).toMatchObject({ state: "queued", itemId: expect.any(String) });
    const duplicate = await f.service.collab.handoff(child.id, "另一次重试", false, first.note.id);
    expect(duplicate.notification.itemId).toBe(retried.notification.itemId);
    expect(f.store.listSessionNotes(child.id)).toHaveLength(1);
    expect(f.service.sessions.inbox.held(f.caller.id)).toHaveLength(1);
    expect(resend).not.toHaveBeenCalled();
    // Identical text on a NEW submission is a new logical handoff, not swallowed as a duplicate.
    await f.service.collab.handoff(child.id, "交付证据", false);
    expect(f.store.listSessionNotes(child.id)).toHaveLength(2);
  } finally { await f.close(); }
});

it("unknown handoff delivery is visible and never automatically retried", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    const send = vi.spyOn(f.service.sessions, "resendLocked").mockImplementation(async (_session, id) => {
      const item = f.store.getItem(id)!;
      f.store.replaceItem({ ...item, delivery: "unsent" } as never);
      throw new Error("response lost");
    });
    const first = await f.service.collab.handoff(child.id, "结果", false);
    expect(first.notification.state).toBe("unknown");
    const retry = await f.service.collab.handoff(child.id, "结果", false, first.note.id);
    expect(retry.notification.state).toBe("unknown");
    expect(send).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});

it("a stable request id recovers a lost response and concurrent retries without duplicating a handoff", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    f.service.sessions.inbox.pause(f.caller.id);
    const [a, b] = await Promise.all([
      f.service.collab.handoff(child.id, "same result", true, undefined, "request-one"),
      f.service.collab.handoff(child.id, "same result", true, undefined, "request-one"),
    ]);
    expect(a.note.id).toBe(b.note.id);
    expect(a.woke).toBe(false);
    expect(f.store.listSessionNotes(child.id)).toHaveLength(1);
    expect(f.service.sessions.inbox.held(f.caller.id)).toHaveLength(1);
    await expect(f.service.collab.handoff(child.id, "different result", true, undefined, "request-one")).rejects.toThrow(/requestId/);
    const next = await f.service.collab.handoff(child.id, "same result", true, undefined, "request-two");
    expect(next.note.id).not.toBe(a.note.id);
  } finally { await f.close(); }
});

it("a queued mail receipt follows actual delivery and concurrent reads cannot consume a message being forwarded", async () => {
  const f = await selectionFixture();
  try {
    f.service.sessions.inbox.pause(f.caller.id);
    const mail = f.service.collab.sendMail(null, { kind: "session", sessionId: f.caller.id }, "queued");
    const put = f.service.sessions.inbox.put.bind(f.service.sessions.inbox);
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(f.service.sessions.inbox, "put").mockImplementation(async (...args) => { await gate; return put(...args); });
    const forwarding = f.service.collab.forwardMail(mail.id);
    expect(f.service.collab.readMailFromSession(f.caller.id)).toEqual([]);
    release();
    const queued = await forwarding;
    expect(queued.delivery?.state).toBe("queued");
    const resend = vi.spyOn(f.service.sessions, "resendLocked").mockImplementation(async (_s, id) => {
      const item = f.store.getItem(id)!;
      f.service.publish({ type: "item.updated", item: f.store.replaceItem({ ...item, delivery: undefined } as never) });
      return { mode: "start" };
    });
    f.service.sessions.inbox.resume(f.caller.id);
    await f.service.sessions.inbox.flush(f.caller.id);
    expect(f.store.getMail(mail.id)?.delivery?.state).toBe("delivered");
    expect(resend).toHaveBeenCalledTimes(1);
    expect(f.service.collab.readMailFromSession(f.caller.id)).toEqual([]);
  } finally { await f.close(); }
});

it("a failed append leaves one saved note and mail which can be retried after repair", async () => {
  const f = await selectionFixture();
  try {
    const child = f.store.createSession({ ...f.caller, id: undefined, runtimeRef: null });
    f.store.setSessionReportTo(child.id, f.caller.id);
    f.store.setKv(`report-when:${child.id}`, "handoff");
    f.service.sessions.inbox.pause(f.caller.id);
    const append = vi.spyOn(f.store, "appendItem").mockImplementationOnce(() => { throw new Error("synthetic storage failure"); });
    const first = await f.service.collab.handoff(child.id, "saved", false);
    expect(first.notification).toMatchObject({ state: "failed", reason: expect.stringContaining("storage failure") });
    append.mockRestore();
    const retried = await f.service.collab.handoff(child.id, "saved", false, first.note.id);
    expect(retried.notification.state).toBe("queued");
    expect(f.store.listSessionNotes(child.id)).toHaveLength(1);
    expect(f.store.listMail({ sessionId: f.caller.id })).toHaveLength(1);
  } finally { await f.close(); }
});
