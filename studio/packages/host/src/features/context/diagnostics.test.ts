import {expect,it} from "vitest";
import {Store} from "../../store/store.js";
import {recordPromptFootprint,recordPromptPart,readPromptFootprint,toolFootprint} from "./diagnostics.js";
import {recordCallUsage} from "../../runtime/claude/turn-usage.js";
it("keeps first-start measurements together instead of mixing reconnection tools with an earlier message",()=>{
  const store=new Store(":memory:");
  try{
    recordPromptPart(store,"s","实际角色卡","first role");
    const first={...toolFootprint([],[],"first instructions"),mode:"catalog" as const};
    recordPromptFootprint(store,"s",first);
    recordPromptPart(store,"s","首条消息（含委派前缀）","first message");
    recordPromptFootprint(store,"s",{...toolFootprint([],[],"different later instructions"),mode:"full"});
    const stored=readPromptFootprint(store,"s");
    expect(stored.generatedAt).toBe(first.generatedAt);expect(stored.mode).toBe("catalog");
    expect(stored.sections.find(s=>s.name==="AMO 共享说明")?.chars).toBe("first instructions".length);
    expect(stored.sections.find(s=>s.name==="实际角色卡")?.chars).toBe("first role".length);
  }finally{store.close();}
});
it("does not use a later Claude binding response as the first measured binding's input",()=>{
  const store=new Store(":memory:");
  try{
    const ws=store.addWorkspace({name:"w",path:"D:/test-footprint"});
    const session=store.createSession({kind:"main",parentId:null,taskId:null,topicId:null,runtime:"claude",profileId:"old",workspaceId:ws.id,title:"test",status:"idle",writer:"workbench",runtimeRef:"old-ref",activeBindingId:"old-binding"});
    recordPromptFootprint(store,session.id,{...toolFootprint([],[],"startup"),mode:"native-deferred"});
    store.updateSession(session.id,{activeBindingId:"new-binding",generation:2});
    store.appendItem({id:"later-turn",sessionId:session.id,type:"turn",turnId:"later",bindingId:"new-binding",profileId:"new",runtime:"claude",state:"completed",startedAt:new Date().toISOString(),createdAt:new Date().toISOString()});
    recordCallUsage(store,session.id,"later","message",{input:123,cacheRead:456,cacheWrite:0,output:1},"new-model");
    expect(readPromptFootprint(store,session.id)).toMatchObject({bindingId:"old-binding",generation:1,firstResponseInput:null});
  }finally{store.close();}
});
