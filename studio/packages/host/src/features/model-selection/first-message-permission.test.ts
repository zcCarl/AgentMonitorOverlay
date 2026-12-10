import {expect,it} from "vitest";
import {selectionFixture} from "./selection.test-support.js";
it("preserves an explicit user permission for the first setup message without granting later autonomous sends",async()=>{
  const f=await selectionFixture();
  try{
    f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
    f.store.updateSession(f.caller.id,{options:{...f.store.getSession(f.caller.id)!.options,permission:"read-only"}});
    f.service.sessions.rememberSetups(f.caller.id,[{name:"user-authorized",profileId:"p-test",model:"fake-model",permission:"full"}]);
    const child=await f.service.sessions.startPeer(f.caller.id,{text:"user-authorized first step",setup:"user-authorized",requestId:"user-first"});
    expect(child.options.permission).toBe("full-auto");
    await expect.poll(()=>f.store.listItems(child.id).find(i=>i.type==="user")?.type).toBe("user");
    await expect(f.service.sessions.sendPeer(f.caller.id,{sessionId:child.id,text:"unapproved later step"})).rejects.toThrow(/权限/);
  }finally{await f.close();}
});
