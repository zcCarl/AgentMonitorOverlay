import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer as httpServer, type Server } from "node:http";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";
import { chromium, expect as browserExpect, type Browser } from "@playwright/test";
import { listenInStudioRange } from "../../../testkit/src/ports.js";

const fixture = `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { SessionOptionsBar } from '/src/chat/SessionOptionsBar.tsx';
import { PendingHandoffBar } from '/src/task/PendingHandoffBar.tsx';
import { Transcript } from '/src/chat/Transcript.tsx';
import '/src/styles/base.css';
import '/src/orca/styles/orca.css';
import '/src/styles/controls.css';
import '/src/workbench/orca/theme.css';
import '/src/chat/chat.css';
import '/src/chat/options.css';
const profiles = [{id:'a',label:'原渠道',runtime:'codex',provider:null,model:'old'}, {id:'b',label:'目标渠道',runtime:'claude',provider:null,model:'new'}, {id:'off',label:'不可用渠道',runtime:'dsh',unavailable:'未安装'}];
const base = {sessionId:'s',createdAt:'2026-12-10T00:00:00Z'};
const items = [
{...base,id:'t',seq:1,type:'turn',turnId:'t',state:'completed',startedAt:base.createdAt,endedAt:base.createdAt,profileId:'a',model:'frozen-model',effort:'high',usage:{input:100,output:20,cachedInput:0}},
{...base,id:'answer',seq:2,type:'agent',markdown:'上一轮答复',streaming:false,raw:{turnId:'t'}},
{...base,id:'switch',seq:3,type:'model_switch',fromProfileId:'a',fromModel:'old',fromEffort:'high',toProfileId:'a',runtime:'codex',model:'other',effort:'low',generation:1},
...['prepared','submitted','accepted','uncertain','failed','superseded'].map((phase,index)=>({...base,id:'handoff-'+phase,seq:4+index,type:'handoff',handoffId:'h-'+phase,phase,strategy:'delta',deliveryMode:'inline',fromProfileId:'a',fromModel:'old',toProfileId:'b',toRuntime:'claude',toModel:'new',includedCount:12,omittedCount:3,error:phase==='uncertain'?'响应超时，无法确认是否送达':phase==='failed'?'连接失败':undefined})),
{...base,id:'legacy-turn',seq:10,type:'turn',turnId:'legacy',state:'completed',startedAt:base.createdAt,usage:{input:5,output:5,cachedInput:0}},
{...base,id:'legacy',seq:11,type:'agent',markdown:'没有快照的历史答复',streaming:false,raw:{turnId:'legacy'}}];
const link={url:location.origin,token:'fixture'};
function App(){
const [session,setSession]=useState({id:'s',taskId:'task',topicId:null,parentId:null,kind:'main',runtime:'codex',profileId:'a',workspaceId:'w',status:'running',writer:'workbench',runtimeRef:null,options:{model:'old',effort:'max',permission:'full',fast:true},createdAt:base.createdAt,updatedAt:base.createdAt,archivedAt:null});
window.updateFixture=(patch)=>setSession(s=>({...s,...patch}));
return React.createElement('main',{style:{padding:24,maxWidth:850,margin:'auto'}},React.createElement('h2',null,'模型交接组件验证'),React.createElement('div',{style:{display:'flex',flexDirection:'column',gap:12,marginBottom:32}},React.createElement(Transcript,{session,profiles,items,annotations:[],model:'current-new-model',busy:false,view:'compact',onApprove:()=>{},onJump:()=>{}})),React.createElement(PendingHandoffBar,{link,session,profiles,disabled:false}),React.createElement('div',{className:'composer-card',style:{position:'relative',marginTop:12,padding:12}},React.createElement('textarea',{'aria-label':'输入消息',placeholder:'继续讨论…'}),React.createElement('div',{className:'chat-bar'},React.createElement(SessionOptionsBar,{link,session,profile:profiles[0],profiles,presets:[],disabled:false}))));
}
createRoot(document.getElementById('root')).render(React.createElement(App));`;

let vite: ViteDevServer;
let server: Server;
let browser: Browser;
let url: string;
const screenshotDir = join(tmpdir(), "amo-studio-sandbox", "model-handoff-ui");

beforeAll(async () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  vite = await createServer({ root, configFile: join(root, "vite.config.ts"), server: { middlewareMode: true, hmr: false }, plugins: [{ name: "handoff-test-fixture", resolveId(id) { if (id === "/handoff-test.tsx") return "\0handoff-test.tsx"; }, load(id) { if (id === "\0handoff-test.tsx") return { code: fixture, moduleSideEffects: true }; }, configureServer(v) { v.middlewares.use((req, res, next) => { if (req.url !== "/") return next(); void v.transformIndexHtml("/", '<html><head></head><body><div id="root"></div><script type="module" src="/handoff-test.tsx"></script></body></html>').then((html) => { res.setHeader("Content-Type", "text/html"); res.end(html); }); }); } }] });
  server = httpServer(vite.middlewares);
  url = `http://127.0.0.1:${await listenInStudioRange(server)}`;
  browser = await chromium.launch({ headless: true, executablePath: chromium.executablePath() });
  await mkdir(screenshotDir, { recursive: true });
}, 60_000);

afterAll(async () => {
  await browser?.close();
  await vite?.close();
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe("handoff components in browser", () => {
  it("preselects while running, cancels, blocks terminal handoff and preserves frozen usage labels", async () => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
    const writes: { method: string; path: string; body: unknown }[] = [];
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await page.route("**/api/**", async (route) => {
      const req = route.request();
      const path = new URL(req.url()).pathname;
      if (path.endsWith("/choices")) {
        const id = path.split("/")[3];
        return route.fulfill({ json: { profileId: id, models: id === "a" ? [{ id: "old", label: "当前型号", efforts: ["high"], isDefault: true }, { id: "other", label: "同渠道型号", efforts: ["low"] }] : [{ id: "new", label: "目标型号", efforts: ["low"], defaultEffort: "low", isDefault: true }], permissions: [{ id: "read-only", label: "只读", description: "" }], defaultPermission: "read-only", source: "builtin" } });
      }
      if (req.method() !== "GET") writes.push({ method: req.method(), path, body: req.postDataJSON() });
      if (req.method() === "PUT") await page.evaluate(() => (window as unknown as { updateFixture: (p: unknown) => void }).updateFixture({ pendingHandoff: { profileId: "b", runtime: "claude", options: { model: "new" }, requestedAt: "2026-12-10T00:00:00Z" } }));
      if (req.method() === "DELETE") await page.evaluate(() => (window as unknown as { updateFixture: (p: unknown) => void }).updateFixture({ pendingHandoff: null }));
      return route.fulfill({ json: { entries: [] } });
    });
    try {
      await page.goto(url);
      await page.getByTestId("switch-model").click();
      await page.getByRole("button", { name: "目标型号", exact: true }).click();
      await page.getByTestId("pending-handoff").waitFor();
      expect(writes[0]).toEqual({ method: "PUT", path: "/api/sessions/s/handoff", body: { profileId: "b", options: { model: "new", effort: "low", permission: "read-only", fast: false } } });
      expect(await page.getByTestId("pending-handoff").innerText()).toContain("原渠道/当前型号 → 目标渠道/目标型号");
      const handoffs = page.getByTestId("handoff");
      await browserExpect(handoffs).toHaveCount(6);
      await browserExpect(handoffs.nth(0)).toContainText("准备中");
      await browserExpect(handoffs.nth(1)).toContainText("提交中");
      await browserExpect(handoffs.nth(2)).toContainText("已交接");
      await browserExpect(handoffs.nth(3)).toContainText("送达状态未知");
      await browserExpect(handoffs.nth(3)).toContainText("响应超时，无法确认是否送达");
      await browserExpect(handoffs.nth(3)).toHaveAttribute("role", "alert");
      await browserExpect(handoffs.nth(4)).toContainText("交接失败");
      await browserExpect(handoffs.nth(4)).toContainText("连接失败");
      await browserExpect(handoffs.nth(4)).toHaveAttribute("role", "alert");
      await browserExpect(handoffs.nth(5)).toContainText("已替代");
      await browserExpect(handoffs.nth(2)).toContainText("带入 12 / 省略 3");
      await page.getByRole("button", { name: "用量 120", exact: true }).click();
      expect(await page.getByRole("dialog", { name: "本轮用量" }).innerText()).toContain("原渠道/frozen-model · 高");
      await page.screenshot({ path: join(screenshotDir, "pending-and-timeline.png"), fullPage: true });
      await page.getByRole("button", { name: "取消", exact: true }).click();
      await page.getByTestId("pending-handoff").waitFor({ state: "detached" });
      expect(writes[1]?.method).toBe("DELETE");
      await page.getByTestId("switch-model").click();
      expect(await page.getByText("不可用渠道", { exact: true }).count()).toBe(0);
      await page.screenshot({ path: join(screenshotDir, "channel-picker.png"), fullPage: true });
      await page.getByRole("button", { name: "同渠道型号", exact: true }).click();
      expect(writes[2]).toEqual({ method: "PATCH", path: "/api/sessions/s/options", body: { model: "other", effort: null, permission: "full" } });
      await page.evaluate(() => (window as unknown as { updateFixture: (p: unknown) => void }).updateFixture({ writer: "terminal-shared" }));
      await page.getByTestId("switch-model").click();
      expect(await page.getByRole("button", { name: "目标型号", exact: true }).isDisabled()).toBe(true);
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "用量 10", exact: true }).click();
      expect(await page.getByRole("dialog", { name: "本轮用量" }).innerText()).toContain("未知");
      expect(errors).toEqual([]);
    } finally { await page.close(); }
  }, 60_000);
});
