import {expect,it,vi} from "vitest";
import {selectionFixture} from "../../features/model-selection/selection.test-support.js";
import type {ClaudeCore} from "./core.js";
import type {Live} from "./live.js";
import {ClaudeTurns} from "./turns.js";
import type {SessionItem} from "@amo-studio/protocol";
it("rolls back response counters when the same transaction cannot update the turn summary",async()=>{
  const f=await selectionFixture();
  try{
    f.store.appendItem({id:"atomic-turn",sessionId:f.caller.id,type:"turn",turnId:"atomic",state:"running",createdAt:new Date().toISOString(),startedAt:new Date().toISOString()});
    const core={store:f.store,updateItem:(id:string,change:(item:SessionItem)=>SessionItem)=>f.store.replaceItem(change(f.store.getItem(id)!))} as unknown as ClaudeCore;
    const turns=new ClaudeTurns(core,()=>{});
    const live={turn:{id:"atomic",itemId:"atomic-turn",governance:true,sessionId:f.caller.id}} as Live;
    const replace=vi.spyOn(f.store,"replaceItem").mockImplementationOnce(()=>{throw new Error("crash before summary persisted");});
    expect(()=>turns.recordUsage(f.caller.id,live,"response",{input_tokens:4,output_tokens:8},"model")).toThrow(/crash/);
    replace.mockRestore();
    expect(f.store.db.prepare("SELECT COUNT(*) AS n FROM claude_call_usage").get()).toEqual({n:0});
    expect(f.store.getItem("atomic-turn")).not.toHaveProperty("usage");
    turns.recordUsage(f.caller.id,live,"response",{input_tokens:4,output_tokens:8},"model");
    expect(f.store.getItem("atomic-turn")).toMatchObject({usage:{input:4,output:8,status:"partial"}});
  }finally{vi.restoreAllMocks();await f.close();}
});
