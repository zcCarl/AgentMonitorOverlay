import {afterEach,beforeEach,describe,expect,it} from "vitest";
import {selectionFixture} from "../model-selection/selection.test-support.js";
import type {TaskPlan} from "@amo-studio/protocol";
describe("approved plan execution recovery",()=>{
  let f:Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async()=>{f=await selectionFixture();f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});});
  afterEach(async()=>f.close());
  it("resumes after a later item fails without recreating the first task or resending its prompt",async()=>{
    const plan:TaskPlan={id:"plan-recovery",topicId:null,fromSessionId:f.caller.id,fromTaskId:f.task.id,summary:"two tasks",tasks:[{key:"a",title:"A",workspaceId:f.workspace.id,profileId:"p-test",options:{model:"expensive"},firstMessage:"first",dependsOn:[]},{key:"b",title:"B",workspaceId:f.workspace.id,profileId:"p-test",options:{model:"cheap"},firstMessage:"second",dependsOn:[]}],state:"open",createdAt:new Date().toISOString(),decidedAt:null};
    f.store.putTaskPlan(plan);
    const start=f.service.tasks.startSession.bind(f.service.tasks);let calls=0;
    f.service.tasks.startSession=async(...args)=>{if(++calls===2)throw new Error("injected second startup failure");return start(...args);};
    await expect(f.service.taskPlans.accept(plan.id,{run:true})).rejects.toThrow(/injected/);
    const checkpoint=f.store.getTaskPlan(plan.id)!;
    expect(Object.keys(checkpoint.execution!.items)).toEqual(["a","b"]);
    const firstId=checkpoint.execution!.items.a!.taskId;
    f.service.runtime.cachedUsage=()=>({profileId:"p-test",label:"test",windows:[{label:"model",model:"expensive",usedPercent:100,resetsAt:new Date(Date.now()+3600000).toISOString()}],updatedAt:new Date().toISOString(),note:null});
    const accepted=await f.service.taskPlans.accept(plan.id,{run:true});
    expect(accepted.state).toBe("accepted");
    expect(accepted.created?.find(x=>x.key==="a")?.taskId).toBe(firstId);
    expect(f.store.listTasks().filter(t=>t.title==="A")).toHaveLength(1);
    const firstSession=f.store.listSessions({taskId:firstId})[0]!;
    expect(f.store.listItems(firstSession.id).filter(x=>x.type==="user")).toHaveLength(1);
    expect((await f.service.taskPlans.accept(plan.id,{run:true})).created).toEqual(accepted.created);
    expect(calls).toBe(3);
  });
});
