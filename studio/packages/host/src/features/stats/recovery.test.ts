import {mkdirSync,writeFileSync,appendFileSync,copyFileSync} from "node:fs";
import {join} from "node:path";
import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {selectionFixture} from "../model-selection/selection.test-support.js";
import {previewUsageRecovery,applyUsageRecovery} from "./recovery.js";
describe("usage recovery transactions",()=>{
  let f:Awaited<ReturnType<typeof selectionFixture>>,file:string,sessionId:string;
  beforeEach(async()=>{
    f=await selectionFixture();f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
    f.service.options.claudeHome=join(f.root,"claude");const dir=join(f.service.options.claudeHome,"projects","project");mkdirSync(dir,{recursive:true});file=join(dir,"native.jsonl");
    sessionId=f.store.createSession({taskId:f.task.id,topicId:null,parentId:null,kind:"main",runtime:"claude",profileId:"p-test",workspaceId:f.workspace.id,title:"interrupted",status:"idle",writer:"workbench",runtimeRef:"native",options:{model:"opus"}}).id;
    f.store.appendItem({id:"usage-turn",type:"turn",sessionId,turnId:"turn",state:"interrupted",createdAt:"2026-12-10T06:00:00Z",startedAt:"2026-12-10T06:00:00Z",endedAt:"2026-12-10T06:10:00Z"});
    writeFileSync(file,[1,8].map(n=>JSON.stringify({type:"assistant",sessionId:"native",timestamp:`2026-12-10T06:0${n}:00Z`,message:{id:`m${n}`,model:"opus",usage:{input_tokens:2,cache_read_input_tokens:100,output_tokens:5}}})).join("\n"));
  });
  afterEach(async()=>f.close());
  it("recovers the entire selected turn even when the query ends mid-turn, and applies concurrent retries once",async()=>{
    const p=await previewUsageRecovery(f.service,{from:"2026-12-10T06:00:00Z",to:"2026-12-10T06:05:00Z"});
    expect(p.after).toEqual({input:4,cacheWrite:0,cacheRead:200,output:10});
    const results=await Promise.all([applyUsageRecovery(f.service,p.previewId),applyUsageRecovery(f.service,p.previewId)]);
    expect(results.reduce((sum,x)=>sum+x.changed,0)).toBe(1);
    expect(await applyUsageRecovery(f.service,p.previewId)).toEqual({changed:0,unchanged:1});
    expect(f.store.getItem("usage-turn")).toMatchObject({usage:{input:204,cachedInput:200,output:10,status:"partial",source:"log"}});
    expect((await previewUsageRecovery(f.service,{from:"2026-12-10T06:00:00Z",to:"2026-12-10T07:00:00Z"})).matched).toBe(0);
  });
  it("can recover a later log tail without recharging responses already recovered",async()=>{
    const range={from:"2026-12-10T06:00:00Z",to:"2026-12-10T07:00:00Z"};
    await applyUsageRecovery(f.service,(await previewUsageRecovery(f.service,range)).previewId);
    appendFileSync(file,"\n"+JSON.stringify({type:"assistant",sessionId:"native",timestamp:"2026-12-10T06:09:00Z",message:{id:"m9",model:"opus",usage:{input_tokens:3,output_tokens:7}}}));
    const next=await previewUsageRecovery(f.service,range);
    expect(next.matched).toBe(1);expect(next.after.output).toBe(17);
    await applyUsageRecovery(f.service,next.previewId);
    expect(f.store.getItem("usage-turn")).toMatchObject({usage:{input:207,output:17,status:"partial",source:"log"}});
    expect((await previewUsageRecovery(f.service,range)).matched).toBe(0);
  });
  it("does not apply a stale preview or apply after the experimental feature is disabled",async()=>{
    const p=await previewUsageRecovery(f.service,{from:"2026-12-10T06:00:00Z",to:"2026-12-10T07:00:00Z"});
    appendFileSync(file,"\n{}");await expect(applyUsageRecovery(f.service,p.previewId)).rejects.toThrow(/变化/);
    f.service.config.updateSettings({experimentalFeatures:[]});await expect(applyUsageRecovery(f.service,p.previewId)).rejects.toThrow(/关闭/);
    expect(f.store.getItem("usage-turn")).not.toHaveProperty("usage");
  });
  it("does not charge one native log to two AMO sessions or extend a turn into later timestamps",async()=>{
    appendFileSync(file,"\n"+JSON.stringify({type:"assistant",sessionId:"native",timestamp:"2026-12-10T06:10:01Z",message:{id:"late",model:"opus",usage:{input_tokens:99,output_tokens:99}}}));
    const range={from:"2026-12-10T06:00:00Z",to:"2026-12-10T07:00:00Z"};
    expect((await previewUsageRecovery(f.service,range)).after.output).toBe(10);
    const copy=join(f.service.options.claudeHome!,"projects","duplicate");mkdirSync(copy);copyFileSync(file,join(copy,"native.jsonl"));
    const duplicate=await previewUsageRecovery(f.service,range);
    expect(duplicate.matched).toBe(0);expect(duplicate.notes.join(" ")).toContain("多份日志");
  });
  it("leaves a shared native ref unmatched now that M2 permits the same ref in separate namespaces",async()=>{
    f.store.createSession({taskId:f.task.id,topicId:null,parentId:null,kind:"main",runtime:"claude",profileId:"other",workspaceId:f.workspace.id,title:"duplicate",status:"idle",writer:"workbench",runtimeRef:"native"});
    const p=await previewUsageRecovery(f.service,{from:"2026-12-10T06:00:00Z",to:"2026-12-10T07:00:00Z"});
    expect(p.matched).toBe(0);expect(p.notes.join(" ")).toContain("多个逻辑会话");
  });
  it("recovers the frozen Claude binding after the logical session has moved to Codex",async()=>{
    const old=f.store.createSessionBinding({sessionId,profileId:"historical-claude",runtime:"claude",runtimeRef:"native",generation:1,status:"detached",namespaceFingerprint:`claude:historical-claude:home:${f.service.options.claudeHome}:account:test`});
    const turn=f.store.getItem("usage-turn")!;
    if(turn.type==="turn")f.store.replaceItem({...turn,bindingId:old.bindingId,profileId:"historical-claude",runtime:"claude"});
    const next=f.store.createSessionBinding({sessionId,profileId:"current-codex",runtime:"codex",runtimeRef:"codex-next",generation:2,status:"detached",namespaceFingerprint:"codex:test"});
    f.store.activateSessionBinding(sessionId,next.bindingId,{options:{model:"gpt-current"},generation:2});
    const p=await previewUsageRecovery(f.service,{from:"2026-12-10T06:00:00Z",to:"2026-12-10T07:00:00Z"});
    expect(p.matched).toBe(1);
    await applyUsageRecovery(f.service,p.previewId);
    expect(f.store.getItem("usage-turn")).toMatchObject({bindingId:old.bindingId,profileId:"historical-claude",runtime:"claude",model:"opus",usage:{input:204,output:10}});
    expect(f.store.getSession(sessionId)).toMatchObject({profileId:"current-codex",runtime:"codex",generation:2});
  });
});
