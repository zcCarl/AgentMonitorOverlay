import {expect,it,vi} from "vitest";
import {selectionFixture} from "./selection.test-support.js";
it.each(["pause","archive","withdraw"])("rechecks %s after asynchronous preflight and before runtime delivery",async action=>{
  const f=await selectionFixture();
  try{
    f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});
    const child=await f.service.tasks.addSession(f.task.id,{profileId:"p-test"});
    f.store.setSessionStartedBy(child.id,f.caller.id);
    let release!:()=>void;const gate=new Promise<void>(r=>release=r);let entered=false;
    vi.spyOn(f.service.sessions,"preflightContinuation").mockImplementation(async()=>{entered=true;await gate;});
    const resend=vi.spyOn(f.service.runtime,"resend");
    const sending=f.service.sessions.inbox.put(child.id,"held work",{kind:"send",from:"parent",sessionId:f.caller.id},"i-delegation-pause-test");
    await expect.poll(()=>entered).toBe(true);
    let stop:Promise<void>|undefined;
    if(action==="pause")stop=f.service.sessions.interrupt(child.id);
    else if(action==="archive")f.store.db.prepare("UPDATE sessions SET archived_at=? WHERE id=?").run(new Date().toISOString(),child.id);
    else {const item=f.store.getItem("i-delegation-pause-test")!;if(item.type==="user")f.store.replaceItem({...item,delivery:"withdrawn"});}
    release();
    await sending.catch(()=>{});
    await stop;
    expect(resend).not.toHaveBeenCalled();
    if(action==="pause")expect(f.store.getItem("i-delegation-pause-test")).toMatchObject({delivery:"held"});
  }finally{vi.restoreAllMocks();await f.close();}
});
