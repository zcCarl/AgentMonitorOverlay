import {afterEach,beforeEach,describe,expect,it} from "vitest";
import type {ChannelBalance} from "@amo-studio/protocol";
import {selectionFixture} from "./selection.test-support.js";
import {launchQuota} from "./preflight.js";
describe("shared quota refresh",()=>{
  let f:Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async()=>{f=await selectionFixture();f.service.config.updateSettings({experimentalFeatures:["agent-governance"]});});
  afterEach(async()=>f.close());
  it("awaits the same balance refresh and prevents both concurrent launches against an exhausted credential",async()=>{
    f.profiles[0]!.credentialId="shared";f.profiles.push({...f.profiles[0]!,id:"alias"});
    let resolve!:(b:ChannelBalance)=>void;
    const pending=new Promise<ChannelBalance>(r=>{resolve=r;});
    const channels={cachedBalance:()=>null,balance:async()=>pending};
    const result=Promise.allSettled([launchQuota(f.service,"p-test","fake-model",false,channels),launchQuota(f.service,"alias","fake-model",false,channels)]);
    resolve({profileId:"p-test",ok:true,remaining:0,used:10,total:10,unit:"USD",planName:null,message:null,checkedAt:new Date().toISOString()});
    const settled=await result;
    expect(settled.every(r=>r.status==="rejected"&&String(r.reason).includes("quota_blocked"))).toBe(true);
  });
});
