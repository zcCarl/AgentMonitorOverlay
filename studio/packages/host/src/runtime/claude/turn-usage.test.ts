import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { Store } from "../../store/store.js";
import { recordCallUsage, mergeCallUsage, settleTurnUsage } from "./turn-usage.js";
describe("Claude durable usage",()=>{
  let store:Store,sessionId:string;
  beforeEach(()=>{
    store=new Store(":memory:");
    const ws=store.addWorkspace({path:"D:/test-governance",name:"test"});
    const task=store.createTask({title:"usage",workspaceId:ws.id});
    sessionId=store.createSession({taskId:task.id,topicId:null,parentId:null,kind:"main",runtime:"claude",profileId:"claude",workspaceId:ws.id,title:"usage",status:"running",writer:"workbench",runtimeRef:"native",options:{model:"opus"}}).id;
  });
  afterEach(()=>store.close());
  it("merges provisional and formal counters before deleting the temporary row",()=>{
    recordCallUsage(store,sessionId,"turn","temporary",{input:7,cacheWrite:10,cacheRead:20,output:100},"opus");
    recordCallUsage(store,sessionId,"turn","formal",{input:3,cacheWrite:20,cacheRead:10,output:1},"opus");
    mergeCallUsage(store,sessionId,"turn","temporary","formal",{input:3,cacheWrite:0,cacheRead:10,output:1},"opus");
    expect(settleTurnUsage(store,sessionId,"turn",null).usage).toEqual({input:7,cacheWrite:20,cacheRead:20,output:100});
    expect(store.db.prepare("SELECT message_id FROM claude_call_usage").all()).toEqual([{message_id:"formal"}]);
  });
  it("deduplicates blocks, updates cumulative output, and retains usage without a final result",()=>{
    recordCallUsage(store,sessionId,"turn","message",{input:2,cacheWrite:10,cacheRead:100,output:5},"opus");
    recordCallUsage(store,sessionId,"turn","message",{input:2,cacheWrite:10,cacheRead:100,output:9},"opus");
    recordCallUsage(store,sessionId,"turn","message",{input:2,cacheWrite:10,cacheRead:100,output:7},"opus");
    expect(settleTurnUsage(store,sessionId,"turn",null)).toMatchObject({usage:{input:2,cacheWrite:10,cacheRead:100,output:9},status:"partial",source:"responses"});
  });
  it("reconciles final result rather than charging the same calls twice",()=>{
    recordCallUsage(store,sessionId,"turn","m1",{input:2,cacheWrite:10,cacheRead:100,output:9},"opus");
    recordCallUsage(store,sessionId,"turn","m2",{input:3,cacheWrite:20,cacheRead:200,output:11},"opus");
    const final={input:5,cacheWrite:30,cacheRead:300,output:20};
    expect(settleTurnUsage(store,sessionId,"turn",final)).toMatchObject({usage:final,status:"confirmed",source:"result"});
    expect(settleTurnUsage(store,sessionId,"result-only",final)).toMatchObject({usage:final,status:"confirmed"});
  });
  it("does not replace actual consumption with a synthetic zero or mix parent and child turns",()=>{
    recordCallUsage(store,sessionId,"parent","m",{input:1,cacheWrite:0,cacheRead:10,output:3},"opus");
    recordCallUsage(store,sessionId,"child","m",{input:1,cacheWrite:0,cacheRead:30,output:9},"opus");
    expect(settleTurnUsage(store,sessionId,"parent",{input:0,cacheWrite:0,cacheRead:0,output:0})).toMatchObject({usage:{cacheRead:10,output:3},status:"partial"});
  });
  it("does not charge a parent's inclusive result again when children have their own turns",()=>{
    recordCallUsage(store,sessionId,"parent","p",{input:10,cacheWrite:0,cacheRead:0,output:0},"opus");
    recordCallUsage(store,sessionId,"child","c",{input:5,cacheWrite:0,cacheRead:0,output:0},"opus");
    const parent=settleTurnUsage(store,sessionId,"parent",{input:15,cacheWrite:0,cacheRead:0,output:0},true);
    const child=settleTurnUsage(store,sessionId,"child",null);
    expect(parent.usage.input+child.usage.input).toBe(15);
    expect(parent.status).toBe("partial");
  });
});
