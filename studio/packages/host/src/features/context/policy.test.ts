import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { selectionFixture } from "../model-selection/selection.test-support.js";
import { requestStageCompact, maybeCompact } from "./policy.js";
describe("phase compaction",()=>{
  let f:Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async()=>{f=await selectionFixture();f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});});
  afterEach(async()=>f.close());
  it("does not compact under the threshold, while busy, or after disabling",async()=>{
    requestStageCompact(f.store,f.caller.id,"stage-one");
    expect(await maybeCompact(f.service,f.caller.id,()=>false)).toBe("skipped");
    f.store.updateSession(f.caller.id,{status:"running"});
    expect(await maybeCompact(f.service,f.caller.id,()=>false)).toBe("skipped");
    f.service.config.updateSettings({experimentalFeatures:[]});
    expect(await maybeCompact(f.service,f.caller.id,()=>false)).toBe("skipped");
  });
  it("invalidates pending phases immediately on disable, even if it is re-enabled before a session event",()=>{
    requestStageCompact(f.store,f.caller.id,"pending-old");
    f.service.config.updateSettings({experimentalFeatures:[]});
    f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
    expect(JSON.parse(f.store.getKv(`governance:compact-stage:${f.caller.id}`)!.value)).toMatchObject({stageId:"pending-old",state:"cancelled"});
  });
  it("shows unsupported native compaction once without deleting history",async()=>{
    f.store.appendItem({id:"context-turn",sessionId:f.caller.id,type:"turn",turnId:"context",state:"completed",createdAt:new Date().toISOString(),startedAt:new Date().toISOString(),usage:{input:130000,cachedInput:0,output:1,reasoning:0,context:130001}});
    f.service.runtime.listCommands=async()=>({commands:[]});
    requestStageCompact(f.store,f.caller.id,"unsupported");
    expect(await maybeCompact(f.service,f.caller.id,()=>false)).toBe("unsupported");
    expect(await maybeCompact(f.service,f.caller.id,()=>false)).toBe("skipped");
    expect(f.store.listItems(f.caller.id).filter(i=>i.type==="notice"&&i.message.includes("原生压缩"))).toHaveLength(1);
    expect(f.store.getItem("context-turn")).toBeDefined();
  });
  it.each(["terminal","remote","sub"])("skips %s sessions without requesting native commands",async kind=>{
    const s=f.store.createSession({...f.caller,id:undefined,runtimeRef:null,...(kind==="terminal"?{writer:"terminal-shared" as const}:kind==="remote"?{runtime:"remote" as const}:{kind:"sub" as const})});
    f.store.appendItem({id:"skip-context",sessionId:s.id,type:"turn",turnId:"skip",state:"completed",createdAt:new Date().toISOString(),startedAt:new Date().toISOString(),usage:{input:130000,cachedInput:0,output:1,reasoning:0,context:130001}});
    f.service.runtime.listCommands=async()=>{throw new Error("must not query commands");};
    requestStageCompact(f.store,s.id,"phase");
    expect(await maybeCompact(f.service,s.id,()=>false)).toBe("skipped");
    expect(f.store.listItems(s.id).filter(i=>i.type==="notice")).toHaveLength(0);
  });
});
