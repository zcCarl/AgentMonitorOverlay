import { describe, expect, it } from "vitest";
import { recoverCalls } from "./usage-recovery.js";
describe("historical Claude usage",()=>{
  const row=(id:string,out:number,extra:Record<string,unknown>={})=>JSON.stringify({type:"assistant",sessionId:"native",timestamp:"2026-12-10T06:05:00Z",message:{id,model:"claude-opus-5-5",usage:{input_tokens:100,cache_creation_input_tokens:282874,cache_read_input_tokens:10576317,output_tokens:out}},...extra});
  it("deduplicates copied blocks and reconstructs the observed interrupted turn",()=>{
    const result=recoverCalls([row("m1",100),row("m1",30720),row("m1",200)].join("\n"),"native",Date.parse("2026-12-10T06:01:54Z"),Date.parse("2026-12-10T06:08:22Z"));
    expect(result.calls).toHaveLength(1);
    expect(result.usage).toEqual({input:100,cacheWrite:282874,cacheRead:10576317,output:30720});
  });
  it("excludes other sessions, child messages, synthetic errors and out-of-range responses",()=>{
    const result=recoverCalls([row("x",5,{sessionId:"other"}),row("y",5,{parent_tool_use_id:"tool"}),row("z",5,{timestamp:"2026-12-11T06:05:00Z"})].join("\n"),"native",Date.parse("2026-12-10T06:00:00Z"),Date.parse("2026-12-10T07:00:00Z"));
    expect(result.calls).toHaveLength(0);
    expect(result.usage.output).toBe(0);
  });
});
