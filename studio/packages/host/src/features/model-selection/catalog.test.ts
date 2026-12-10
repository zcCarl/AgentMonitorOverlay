import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { selectionFixture } from "./selection.test-support.js";
import { catalogFor } from "./catalog.js";
describe("model catalog", () => {
  let f: Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async () => { f = await selectionFixture(); f.service.config.updateSettings({ experimentalFeatures: ["agent-governance"] }); });
  afterEach(async () => { await f.close(); });
  it("returns actual concrete models and supported efforts without sending user messages", async () => {
    const before = f.store.listItems(f.caller.id).length;
    const c = await catalogFor(f.service, f.caller.id, {});
    expect(c.candidates.some(x => x.model === "fake-model" && x.efforts.includes("high"))).toBe(true);
    expect(c.candidates.every(x => x.quota === null && x.availability === "unknown")).toBe(true);
    expect(c.reusable.some(x => x.sessionId === f.caller.id)).toBe(false);
    expect(f.store.listItems(f.caller.id)).toHaveLength(before);
  });
  it("refuses disabled experiments and unknown callers", async () => {
    await expect(catalogFor(f.service, "not-a-session", {})).rejects.toThrow();
    f.service.config.updateSettings({ experimentalFeatures: [] });
    await expect(catalogFor(f.service, f.caller.id, {})).rejects.toThrow();
  });
  it("paginates reusable sessions and includes their measured context and bounded last reply",async()=>{
    for(let n=0;n<31;n++){
      const s=f.store.createSession({taskId:f.task.id,topicId:null,parentId:null,kind:"main",runtime:"codex",profileId:"p-test",workspaceId:f.workspace.id,title:`owned ${n}`,status:"idle",writer:"workbench",runtimeRef:null});
      f.store.setSessionStartedBy(s.id,f.caller.id);
      f.store.appendItem({id:`turn-${n}`,sessionId:s.id,type:"turn",turnId:`turn-${n}`,state:"completed",createdAt:new Date().toISOString(),startedAt:new Date().toISOString(),usage:{input:1,cachedInput:0,output:1,reasoning:0,context:1234}});
      f.store.appendItem({id:`answer-${n}`,sessionId:s.id,type:"agent",markdown:"verified ".repeat(200),streaming:false,createdAt:new Date().toISOString()});
    }
    const first=await catalogFor(f.service,f.caller.id,{});
    expect(first.reusable).toHaveLength(30);expect(first.nextReusableCursor).toBe("30");
    expect(first.reusable.every(s=>s.context===1234&&s.summary?.length===800&&s.reportRef?.startsWith("item:"))).toBe(true);
    const next=await catalogFor(f.service,f.caller.id,{reusableCursor:first.nextReusableCursor!});
    expect(next.reusable).toHaveLength(1);expect(next.nextReusableCursor).toBeNull();
    expect(first.reusable.some(s=>s.sessionId===next.reusable[0]!.sessionId)).toBe(false);
  });
});
