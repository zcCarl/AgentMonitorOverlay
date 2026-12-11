import {afterEach,beforeEach,expect,it} from "vitest";
import {selectionFixture} from "./selection.test-support.js";
import {catalogFor} from "./catalog.js";
import {writeSquads,writeMembers} from "../../core/squads.js";
let f:Awaited<ReturnType<typeof selectionFixture>>;
beforeEach(async()=>{f=await selectionFixture();f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});});
afterEach(async()=>f.close());
const pick=async(id:string,caller=f.caller.id)=>({requestId:id,catalogId:(await catalogFor(f.service,caller,{})).id,tier:"B",profileId:"p-test",model:"fake-model",reason:"work",newSessionReason:"new"});
it("squad destination cannot reuse a peer from the caller's original task",async()=>{
  const child=await f.service.sessions.startPeer(f.caller.id,{text:"old task",selection:await pick("old")});
  await expect(f.service.sessions.startPeer(f.caller.id,{text:"squad job",selection:{...await pick("squad"),reuseSessionId:child.id}},{squadId:"new-squad"})).rejects.toThrow(/不能复用/);
  expect(f.store.listItems(child.id).filter(i=>i.type==="user")).toHaveLength(1);
});
it("task destination cannot reuse a peer from the caller's original squad",async()=>{
  const caller=f.store.createSession({...f.caller,id:undefined,taskId:null,squadId:"old-squad",runtimeRef:null,options:{governanceReady:true}});
  const child=f.store.createSession({...caller,id:undefined,title:"owned",options:{model:"fake-model",effort:"high"},startedBy:caller.id});
  f.store.setSessionStartedBy(child.id,caller.id);
  await expect(f.service.sessions.startPeer(caller.id,{text:"task job",selection:{...await pick("task",caller.id),reuseSessionId:child.id}},f.task.id)).rejects.toThrow(/不能复用/);
  expect(f.store.listItems(child.id)).toHaveLength(0);
});
it.each(["manual","semi"] as const)("membership alone does not put a person's %s session in the writable reuse pool",async mode=>{
  f.service.config.updateSettings({experimentalFeatures:["desk","agent-governance"]});
  const child=f.store.createSession({...f.caller,id:undefined,title:"person-owned",runtimeRef:null,options:{model:"fake-model",effort:"high"}});
  writeSquads(f.store,[{id:"sq",name:"team",template:"x",mode:"auto",grants:[],groups:[],leadSessionId:f.caller.id,leadText:"",memberText:{},area:null,reports:"",createdAt:new Date().toISOString(),endedAt:null}]);
  writeMembers(f.store,{[child.id]:{squad:"sq",mode,item:null,since:new Date().toISOString()}});
  expect((await catalogFor(f.service,f.caller.id,{})).reusable.some(s=>s.sessionId===child.id)).toBe(false);
  await expect(f.service.sessions.startPeer(f.caller.id,{text:"inject",selection:{...await pick("person"),reuseSessionId:child.id}})).rejects.toThrow(/不能复用/);
});
