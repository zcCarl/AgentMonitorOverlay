import {expect,it,vi} from "vitest";
import {SessionInbox} from "./inbox.js";
import {selectionFixture} from "../model-selection/selection.test-support.js";
it("a restarted inbox exposes an interrupted sending attempt as unknown and never automatically replays it",async()=>{
  const f=await selectionFixture();
  try{
    const child=f.store.createSession({...f.caller,id:undefined,runtimeRef:null,title:"interrupted send"});
    f.store.appendItem({id:"i-delegation-crashed",sessionId:child.id,type:"user",text:"work",delivery:"held",delegationDelivery:"sending",createdAt:new Date().toISOString()});
    f.store.setKv("sessions.inbox",JSON.stringify([child.id]));
    const resend=vi.spyOn(f.service.runtime,"resend");
    const inbox=new SessionInbox(f.service,f.service.sessions);inbox.watch();
    expect(f.store.getItem("i-delegation-crashed")).toMatchObject({delivery:"unsent",delegationDelivery:"unknown"});
    expect(inbox.held(child.id)).toHaveLength(0);expect(inbox.waiting()).not.toContain(child.id);
    expect(f.store.listItems(child.id).filter(i=>i.type==="notice"&&i.message.includes("无法确认"))).toHaveLength(1);
    await expect(inbox.put(child.id,"work",undefined,"i-delegation-crashed")).rejects.toThrow(/delivery_unknown/);
    expect(resend).not.toHaveBeenCalled();
  }finally{vi.restoreAllMocks();await f.close();}
});
