import {tmpdir} from "node:os";
import {afterEach,beforeEach,expect,it,vi} from "vitest";
import type {SessionStatus} from "@amo-studio/protocol";
import {Store} from "../../store/store.js";
import type {ClaudeCore} from "./core.js";
import type {Live} from "./live.js";
import {ClaudeSubagents} from "./subagents.js";
import {ClaudeTurns} from "./turns.js";

let store:Store;
beforeEach(()=>{vi.useFakeTimers();store=new Store(":memory:");});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.restoreAllMocks();if(store.db.isOpen)store.close();});
function fixture(){
  const workspace=store.addWorkspace({name:"test",path:tmpdir()});
  const parent=store.createSession({taskId:null,topicId:null,parentId:null,kind:"main",runtime:"claude",profileId:"claude",workspaceId:workspace.id,title:"parent",status:"running",writer:"workbench",runtimeRef:"parent-ref"});
  const child=store.createSession({...parent,id:undefined,parentId:parent.id,kind:"sub",runtimeRef:"parent-ref/agent/tool-1"});
  const live={subUsage:new Map()} as Live;
  const log=vi.fn(),isCurrent=vi.fn((id:string)=>!!store.getSession(id));
  const core={store,live:new Map([[parent.id,live]]),isCurrent,log,setStatus:(id:string,status:SessionStatus)=>store.updateSession(id,{status})} as unknown as ClaudeCore;
  const agents=new ClaudeSubagents(core,new ClaudeTurns(core,()=>{}));
  const fill=vi.spyOn(agents,"fillFromLog").mockReturnValue(false);
  agents.end(live,child.id,"completed");
  expect(fill).toHaveBeenCalledOnce();fill.mockClear();
  return {parent,child,live,core,log,isCurrent,fill};
}
it("skips the delayed subagent log fill after the store closes without an unhandled error",async()=>{
  const f=fixture();store.close();
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.isCurrent).not.toHaveBeenCalled();expect(f.fill).not.toHaveBeenCalled();
});
it("skips a child deleted while the delayed log fill was waiting",async()=>{
  const f=fixture();store.purge({sessionIds:[f.child.id],taskIds:[],topicIds:[],workspaceIds:[]});
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.fill).not.toHaveBeenCalled();
});
it("still fills a surviving child's late transcript while its parent is current",async()=>{
  const f=fixture();
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.fill).toHaveBeenCalledOnce();expect(f.fill.mock.calls[0]![0].id).toBe(f.child.id);
});
it("logs a delayed fill failure without throwing from the timer",async()=>{
  const f=fixture();f.fill.mockImplementation(()=>{throw new Error("late ledger write failed");});
  await vi.advanceTimersByTimeAsync(2000);
  expect(f.log).toHaveBeenCalledWith(expect.stringContaining("late ledger write failed"));
});
