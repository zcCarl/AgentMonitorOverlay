import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AmoTool } from "./tool-kit.js";
import { compactTools, dispatchTool } from "./tool-dispatch.js";
const list:AmoTool[]=[{name:"read_sum",title:"sum",description:"Add values",inputSchema:{a:z.number(),b:z.number()},readOnly:true,autoApprove:true,run:a=>({content:[{type:"text",text:String(Number(a.a)+Number(a.b))}]})},{name:"restricted",title:"restricted",description:"Needs approval",inputSchema:{},readOnly:false,autoApprove:false,run:()=>{throw new Error("must not run through proxy");}}];
describe("stable tool discovery",()=>{
  it("validates the original schema and keeps approval-only tools on their original channel",async()=>{
    expect(await dispatchTool(()=>list,"read_sum",{a:3,b:7})).toMatchObject({content:[{text:"10"}]});
    expect(await dispatchTool(()=>list,"read_sum",{a:"3",b:7})).toMatchObject({isError:true});
    expect(await dispatchTool(()=>list,"restricted",{})).toMatchObject({isError:true});
    expect(await dispatchTool(()=>[],"read_sum",{a:3,b:7})).toMatchObject({isError:true});
  });
  it("retains approval tools and discovers omitted tools without expanding privileges",async()=>{
    const compact=compactTools(list,()=>list);
    expect(compact.some(t=>t.name==="restricted")).toBe(true);
    expect(compact.some(t=>t.name==="read_sum")).toBe(false);
    const result=await compact.find(t=>t.name==="amo_tools")!.run({query:"sum"});
    expect(result.content[0]).toMatchObject({type:"text",text:expect.stringContaining("read_sum")});
    const c=new AbortController();c.abort();
    await expect(dispatchTool(()=>list,"read_sum",{a:1,b:2},c.signal)).rejects.toThrow();
  });
});
