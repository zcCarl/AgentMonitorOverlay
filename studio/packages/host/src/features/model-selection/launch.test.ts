import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { selectionFixture } from "./selection.test-support.js";
import { catalogFor } from "./catalog.js";
describe("automatic delegation", () => {
  let f: Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async () => { f = await selectionFixture(); f.service.config.updateSettings({ experimentalFeatures: ["agent-governance"] }); });
  afterEach(async () => { vi.restoreAllMocks(); await f.close(); });
  const pick = async (id: string) => ({ requestId: id, catalogId: (await catalogFor(f.service,f.caller.id,{})).id, tier: "B", profileId: "p-test", model: "fake-model", reason: "明确的代码清单", newSessionReason: "没有同工作项会话" });
  it("does not silently inherit a model when automatic selection is missing", async () => {
    const before = f.store.listSessions().length;
    await expect(f.service.sessions.startPeer(f.caller.id,{ text: "work" })).rejects.toThrow(/selection_required/);
    expect(f.store.listSessions()).toHaveLength(before);
  });
  it("forces high, saves the choice, and makes retries idempotent", async () => {
    const selection = await pick("one");
    const input = { text: "update values", effort: "low", selection };
    const a = await f.service.sessions.startPeer(f.caller.id,input as never);
    const b = await f.service.sessions.startPeer(f.caller.id,input as never);
    expect(a.id).toBe(b.id);
    expect(a.options).toMatchObject({ model: "fake-model", effort: "high" });
    expect(f.store.listItems(a.id).filter(x => x.type === "user")).toHaveLength(1);
    await expect(f.service.sessions.startPeer(f.caller.id,{ ...input,text: "different work" } as never)).rejects.toThrow(/requestId/);
  });
  it("respects an explicit user setup and falls back to legacy after disabling", async () => {
    f.service.sessions.rememberSetups(f.caller.id,[{ name:"chosen",profileId:"p-test",model:"fake-model",effort:"low" }]);
    const a = await f.service.sessions.startPeer(f.caller.id,{text:"work",setup:"chosen",requestId:"setup-once"});
    expect(a.options.effort).toBe("low");
    expect((await f.service.sessions.startPeer(f.caller.id,{text:"work",setup:"chosen",requestId:"setup-once"})).id).toBe(a.id);
    f.service.config.updateSettings({experimentalFeatures:[]});
    expect((await f.service.sessions.startPeer(f.caller.id,{text:"legacy"})).profileId).toBe("p-test");
  });
  it("returns an already launched request after the experiment is disabled",async()=>{
    const input={text:"once",selection:await pick("toggle-retry")};
    const a=await f.service.sessions.startPeer(f.caller.id,input as never);
    f.service.config.updateSettings({experimentalFeatures:[]});
    const b=await f.service.sessions.startPeer(f.caller.id,input as never);
    expect(b.id).toBe(a.id);
  });
  it("rejects a known exhausted account before creating a session",async()=>{
    const selection=await pick("exhausted");
    f.service.runtime.cachedUsage=()=>({profileId:"p-test",label:"test",windows:[{label:"5h",usedPercent:100,resetsAt:new Date(Date.now()+3600000).toISOString()}],updatedAt:new Date().toISOString(),note:null});
    const count=f.store.listSessions().length;
    await expect(f.service.sessions.startPeer(f.caller.id,{text:"expensive",selection} as never)).rejects.toThrow(/quota_blocked/);
    expect(f.store.listSessions()).toHaveLength(count);
  });
  it("recovers a created session without duplicating a delivered first message",async()=>{
    const selection=await pick("recover");
    const input={text:"first",selection};
    const a=await f.service.sessions.startPeer(f.caller.id,input as never);
    const row=f.store.db.prepare("SELECT body FROM delegation_requests WHERE caller_id=? AND request_id=?").get(f.caller.id,"recover") as {body:string};
    const record=JSON.parse(row.body);record.state="prepared";delete record.sessionId;
    f.store.db.prepare("UPDATE delegation_requests SET body=? WHERE caller_id=? AND request_id=?").run(JSON.stringify(record),f.caller.id,"recover");
    const b=await f.service.sessions.startPeer(f.caller.id,input as never);
    expect(b.id).toBe(a.id);
    expect(f.store.listItems(a.id).filter(i=>i.type==="user")).toHaveLength(1);
  });
  it("reuses an owned session without creating another, but never resumes a user's stopped session", async () => {
    const a = await f.service.sessions.startPeer(f.caller.id,{text:"first",selection:await pick("first")} as never);
    const count = f.store.listSessions().length;
    const selection = {...await pick("next"),reuseSessionId:a.id};
    expect((await f.service.sessions.startPeer(f.caller.id,{text:"next",selection} as never)).id).toBe(a.id);
    expect(f.store.listSessions()).toHaveLength(count);
    f.service.sessions.inbox.pause(a.id);
    await expect(f.service.sessions.startPeer(f.caller.id,{text:"again",selection:{...await pick("stopped"),reuseSessionId:a.id}} as never)).rejects.toThrow(/停止/);
  });
  it("does not reuse wider permissions than this delegation asks for",async()=>{
    const a=await f.service.sessions.startPeer(f.caller.id,{text:"first",selection:await pick("permissions-first")} as never);
    f.store.updateSession(a.id,{options:{...a.options,permission:"full-auto"}});
    await expect(f.service.sessions.startPeer(f.caller.id,{text:"read only",permission:"read-only",selection:{...await pick("permissions-next"),reuseSessionId:a.id}} as never)).rejects.toThrow(/权限/);
  });
  it("retries a first message rejected before submission using the same session and item",async()=>{
    const input={text:"retry delivery",selection:await pick("send-failure")};
    const resend=vi.spyOn(f.service.runtime,"resend");
    resend.mockRejectedValueOnce(new Error("pre-submit failure"));
    await expect(f.service.sessions.startPeer(f.caller.id,input)).rejects.toThrow(/delivery_failed/);
    const child=f.store.listSessions().find(s=>s.id!==f.caller.id)!;
    expect(f.store.listItems(child.id).filter(i=>i.type==="user")).toHaveLength(1);
    const again=await f.service.sessions.startPeer(f.caller.id,input);
    expect(again.id).toBe(child.id);
    expect(f.store.listItems(child.id).filter(i=>i.type==="user")).toHaveLength(1);
    await expect.poll(()=>resend.mock.calls.length).toBe(2);
  });
  it("does not blindly retry when the runtime may have accepted a message before losing its response",async()=>{
    const input={text:"ambiguous delivery",selection:await pick("send-unknown")};
    const resend=vi.spyOn(f.service.runtime,"resend").mockImplementationOnce(async(_id,itemId)=>{
      const item=f.store.getItem(itemId)!;
      if(item.type==="user")f.store.replaceItem({...item,delivery:"unsent",readAt:new Date().toISOString()});
      throw new Error("transport closed after submission");
    });
    await expect(f.service.sessions.startPeer(f.caller.id,input)).rejects.toThrow(/delivery_unknown/);
    await expect(f.service.sessions.startPeer(f.caller.id,input)).rejects.toThrow(/delivery_unknown/);
    expect(resend).toHaveBeenCalledTimes(1);
  });
  it("rejects different work sharing a concurrent setup requestId",async()=>{
    f.service.sessions.rememberSetups(f.caller.id,[{name:"chosen",profileId:"p-test",model:"fake-model"}]);
    let release!:()=>void;const gate=new Promise<void>(r=>release=r);
    const choices=f.service.config.choices.bind(f.service.config);
    vi.spyOn(f.service.config,"choices").mockImplementation(async id=>{await gate;return choices(id);});
    const a=f.service.sessions.startPeer(f.caller.id,{text:"one",setup:"chosen",requestId:"same"});
    const b=f.service.sessions.startPeer(f.caller.id,{text:"two",setup:"chosen",requestId:"same"});
    const result=Promise.allSettled([a,b]);release();
    const outcomes=await result;
    expect(outcomes.map(x=>x.status).sort()).toEqual(["fulfilled","rejected"]);
    expect(String((outcomes.find(x=>x.status==="rejected") as PromiseRejectedResult).reason)).toMatch(/requestId/);
  });
  it("preflights legacy session_send and refuses a target wider than current caller permissions",async()=>{
    const child=await f.service.sessions.startPeer(f.caller.id,{text:"first",selection:await pick("send-target")});
    f.service.runtime.cachedUsage=()=>({profileId:"p-test",label:"test",windows:[{label:"5h",usedPercent:100,resetsAt:new Date(Date.now()+3600000).toISOString()}],updatedAt:new Date().toISOString(),note:null});
    await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"next"})).rejects.toThrow(/quota_blocked/);
    f.service.runtime.cachedUsage=()=>null;
    f.store.updateSession(child.id,{options:{...child.options,permission:"full-auto"}});
    f.store.updateSession(f.caller.id,{options:{...f.caller.options,permission:"read-only"}});
    await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"next"})).rejects.toThrow(/权限/);
  });
});
