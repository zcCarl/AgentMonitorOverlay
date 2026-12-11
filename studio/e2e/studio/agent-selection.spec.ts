import { expect,test } from "@playwright/test";
import type {StudioSettings,Workspace,Task,Session,SessionItem,SelectionCatalog,PromptFootprintResponse} from "@amo-studio/protocol";
import {launchStudio,screenshot} from "../support/studio.js";
test("agent governance is opt-in, settings survive disabling, and high remains the default",async()=>{
  const studio=await launchStudio();
  try{
    const {page,app}=studio;
    await page.getByRole("button",{name:"设置",exact:true}).click();
    const dialog=page.getByRole("dialog",{name:"设置",exact:true});
    await dialog.getByRole("tab",{name:"测试功能",exact:true}).click();
    const toggle=dialog.getByTestId("experimental-agent-governance");
    await expect(toggle).not.toBeChecked();await toggle.check();
    await dialog.getByTestId("agent-governance-details").click();
    await expect(dialog.getByLabel("选型方式",{exact:true})).toHaveValue("agent");
    await dialog.getByLabel("额度提醒阈值",{exact:true}).fill("75");
    await dialog.getByRole("button",{name:"保存选型设置",exact:true}).click();
    await expect.poll(async()=>(await studio.api<StudioSettings>("GET","/api/settings")).agentSelection?.warningPercent).toBe(75);
    await screenshot(app,"studio","agent-governance-settings",page);
    await toggle.uncheck();
    await expect.poll(async()=>(await studio.api<StudioSettings>("GET","/api/settings")).experimentalFeatures).not.toContain("agent-governance");
    await toggle.check();
    await expect(dialog.getByLabel("额度提醒阈值",{exact:true})).toHaveValue("75");
  }finally{await studio.close();}
});
test("edits global selection rules in sub-session settings",async()=>{
  const studio=await launchStudio();
  try {
    const {page,app}=studio;
    await page.getByRole("button",{name:"设置",exact:true}).click();
    const dialog=page.getByRole("dialog",{name:"设置",exact:true});
    await dialog.getByRole("tab",{name:"子会话",exact:true}).click();
    const editor=dialog.getByTestId("selection-rules");
    await expect(editor).toHaveCount(0);
    await studio.api("PUT","/api/settings",{experimentalFeatures:["agent-governance"]});
    const profileId="claude-mock", model="mock-claude";
    const channel=editor.getByRole("button",{ name:"Mock Claude · 型号分级" });
    await channel.click();
    const group=editor.getByRole("radiogroup",{ name:"Mock Claude / mock-claude 的分级",exact:true });
    const allowed=group.getByRole("radio",{name:"可用"});
    await expect(editor.getByRole("button",{name:"保存选型规则"})).toBeDisabled();
    await allowed.click();
    await expect(allowed).toBeChecked();
    const add=editor.getByRole("combobox",{name:"A 档添加型号"});
    await add.click();
    await page.getByRole("option",{name:"Mock Claude / mock-claude",exact:true}).click();
    await editor.getByLabel("整体规则").fill("先确认剩余额度");
    await editor.getByRole("button",{name:"保存选型规则"}).click();
    await expect.poll(async()=>(await studio.api<StudioSettings>("GET","/api/settings")).selectionRules).toMatchObject({
      models:[{profileId,model,rule:"allowed"}],tiers:{A:[{profileId,model}]},text:"先确认剩余额度"
    });
    await expect(allowed).toBeChecked();
    await expect(editor.getByRole("status")).toHaveText("选型规则已保存。");
    await editor.evaluate(el => el.scrollIntoView({ block: "start" }));
    await screenshot(app,"studio","selection-rules",page);
    await page.evaluate(() => { const root=document.documentElement; root.dataset.theme="dark"; root.classList.remove("light"); root.classList.add("dark"); });
    await screenshot(app,"studio","selection-rules-dark",page);
    await dialog.evaluate(el => { el.style.width="530px"; el.style.minWidth="0"; });
    const narrow=await editor.boundingBox();
    expect(narrow!.width).toBeLessThan(400);
    expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await add.click();
    await expect(page.getByRole("option",{name:"Mock Claude / mock-claude-b"})).toBeVisible();
  } finally { await studio.close(); }
});
test("AI delegates with a concrete model and high, retries once and reuses its owned session",async()=>{
  const studio=await launchStudio();
  try{
    await studio.api("PUT","/api/settings",{experimentalFeatures:["agent-governance"]});
    const ws=await studio.api<Workspace>("POST","/api/workspaces",{path:studio.workspace("alpha")});
    const {task,session:caller}=await studio.api<{task:Task;session:Session}>("POST","/api/tasks",{title:"自主选型验收",workspaceId:ws.id,firstSession:{profileId:"codex-mock"}});
    const catalog=await studio.api<SelectionCatalog>("GET",`/api/sessions/${caller.id}/model-catalog`);
    const candidate=catalog.candidates.find(c=>c.profileId==="codex-mock"&&c.efforts.includes("high"))!;
    expect(candidate).toBeTruthy();
    const selection={requestId:"e2e-one",catalogId:catalog.id,tier:"B",profileId:candidate.profileId,model:candidate.model,reason:"已有明确的实现清单",newSessionReason:"当前没有执行会话"};
    const command=(s:typeof selection&{reuseSessionId?:string},text:string)=>`[[mcp: session_start ${JSON.stringify({text,selection:s})}]]`;
    await studio.api("POST",`/api/sessions/${caller.id}/messages`,{text:command(selection,"执行清单")});
    const sessions=async()=>(await studio.api<{sessions:Session[]}>("GET","/api/state")).sessions.filter(s=>s.taskId===task.id);
    await expect.poll(async()=>(await sessions()).length).toBe(2);
    const child=(await sessions()).find(s=>s.id!==caller.id)!;
    expect(child.options).toMatchObject({model:candidate.model,effort:"high"});
    await expect.poll(async()=>(await sessions()).find(s=>s.id===caller.id)?.status).toBe("idle");
    await studio.api("POST",`/api/sessions/${caller.id}/messages`,{text:command(selection,"执行清单")});
    await expect.poll(async()=>(await sessions()).find(s=>s.id===caller.id)?.status).toBe("idle");
    expect(await sessions()).toHaveLength(2);
    const fresh=await studio.api<SelectionCatalog>("GET",`/api/sessions/${caller.id}/model-catalog`);
    await studio.api("POST",`/api/sessions/${caller.id}/messages`,{text:command({...selection,requestId:"e2e-two",catalogId:fresh.id,reuseSessionId:child.id},"继续处理同一任务")});
    await expect.poll(async()=>(await sessions()).find(s=>s.id===caller.id)?.status).toBe("idle");
    expect(await sessions()).toHaveLength(2);
    const footprint=await studio.api<PromptFootprintResponse>("GET",`/api/sessions/${caller.id}/context-footprint`);
    expect(footprint.reductionPercent).toBeGreaterThanOrEqual(40);
    await studio.api("POST",`/api/sessions/${caller.id}/messages`,{text:`[[mcp: amo_tool_call ${JSON.stringify({name:"project_context",args:{}})}]]`});
    await expect.poll(async()=>(await studio.api<SessionItem[]>("GET",`/api/sessions/${caller.id}/items`)).some(i=>i.type==="tool"&&i.name.includes("amo_tool_call")&&i.status==="completed")).toBe(true);
  }finally{await studio.close();}
});
