import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EMPTY_SELECTION_RULES, type SelectionRules } from "@amo-studio/protocol";
import { roleCard } from "../guide/role.js";
import { catalogFor } from "./catalog.js";
import { prepareSelection, selectionSchema } from "./launch.js";
import { checkRules } from "./rules.js";
import { selectionFixture } from "./selection.test-support.js";

const ref = (model: string) => ({ profileId: "p-test", model });
const fake = ref("fake-model");
describe("global selection rules", () => {
  let f: Awaited<ReturnType<typeof selectionFixture>>;
  beforeEach(async () => {
    f = await selectionFixture();
    f.service.config.updateSettings({ experimentalFeatures: ["agent-governance"] });
  });
  afterEach(async () => { vi.restoreAllMocks(); await f.close(); });
  const save = (patch: Partial<SelectionRules>) => f.service.config.updateSettings({ selectionRules: { ...EMPTY_SELECTION_RULES, ...patch } });
  const catalog = () => catalogFor(f.service, f.caller.id, {});
  const pick = async () => ({ requestId: "rules-test", catalogId: (await catalog()).id, tier: "A", ...fake, reason: "适合任务", newSessionReason: "无合适会话" });
  const prepare = (selection: unknown) => prepareSelection(f.service, f.caller.id, { selection })!.receipt;

  it("rejects malformed, duplicate and oversized rules before replacing saved settings", () => {
    save({ text: "人工规则" });
    for (const patch of [{ models: [{ ...fake, rule: "unknown" }] }, { text: "x".repeat(2001) },
      { tiers: { A: [fake, fake], B: [], C: [] } }, { tiers: { A: [], B: [] } },
      { models: Array.from({length: 513}, (_,i) => ({ ...ref(String(i)), rule: "allowed" })) },
      { tiers: { A: Array.from({length: 65}, (_,i) => ref(String(i))), B: [], C: [] } },
      { models: [{ profileId: " ", model: "x", rule: "allowed" }] }]) {
      expect(() => save(patch as Partial<SelectionRules>)).toThrow(/选型规则无效/);
    }
    expect(f.service.config.settings().selectionRules?.text).toBe("人工规则");
    expect(() => checkRules({ ...EMPTY_SELECTION_RULES, extra: true })).toThrow();
  });

  it("orders tier positions, recommended and remaining models by descending natural version", async () => {
    const choices = await f.service.config.choices(fake.profileId);
    const names = ["v5.9", "v5.10", "recommended", "backup", "first", "tierB", "blocked"];
    vi.spyOn(f.service.config, "choices").mockResolvedValue({ ...choices, models: names.map(id => ({ ...choices.models[0]!, id })) });
    const removed = { profileId: "removed", model: "old" };
    save({ text: "先看额度", models: [{ ...ref("recommended"), rule: "preferred" }, { ...ref("blocked"), rule: "blocked" }],
      tiers: { A: [removed, ref("first"), ref("backup")], B: [ref("tierB"), ref("first")], C: [] } });
    const result = await catalog();
    expect(result.candidates.map(m => m.model)).toEqual(["first","backup","tierB","recommended","v5.10","v5.9"]);
    expect(result.candidates[0]).toMatchObject({rule: "allowed", tiers: [{tier:"A",position:1},{tier:"B",position:2}]});
    expect(result.rules).toMatchObject({text:"先看额度", tiers:{A:[ref("first"),ref("backup")]}});
    expect(f.service.config.settings().selectionRules?.tiers.A[0]).toEqual(removed);
    const card = roleCard(f.service, f.caller.id);
    for (const value of ["A 档首选 p-test/first","B 档首选 p-test/tierB","C 档首选 未设置","禁用 1 个型号","先看额度","selection.ruleOverride"]) expect(card).toContain(value);
  });

  it("invalidates the snapshot on text edits and refuses a blocked pick with a stale or fresh ID", async () => {
    const selection = await pick();
    save({ text: "改过" });
    expect(() => prepare(selection)).toThrow(/refresh_required/);
    save({ models: [{ ...fake, rule: "blocked" }] });
    expect(() => prepare(selection)).toThrow(/禁用/);
    const fresh = await catalog();
    expect(fresh.candidates.some(c => c.model === fake.model)).toBe(false);
    expect(() => prepare({...selection, catalogId: fresh.id})).toThrow(/禁用/);
    f.service.sessions.rememberSetups(f.caller.id,[{name:"用户选择", ...fake, effort:"low"}]);
    const child = await f.service.sessions.startPeer(f.caller.id,{text:"指定型号",setup:"用户选择",requestId:"person"});
    expect(child.options.governance?.receipt).toMatchObject({source:"person",effort:"low"});
  });

  it("requires a bounded explanation outside a configured tier even when its first choice is blocked", async () => {
    save({ models: [{ ...ref("first"), rule: "blocked" }], tiers: { A: [ref("first")], B: [], C: [] } });
    const selection = await pick();
    expect(() => prepare(selection)).toThrow(/该档首选是 p-test\/first.*selection.ruleOverride/);
    expect(prepare({ ...selection, tier:"B" }).deviation).toBeUndefined();
    for (const ruleOverride of ["  ","x".repeat(501)]) expect(selectionSchema.safeParse({...selection,ruleOverride}).success).toBe(false);
    const child = await f.service.sessions.startPeer(f.caller.id,{text:"执行",selection:{...selection,ruleOverride:"首选已禁用"}});
    const deviation = "偏离规则：该档首选 p-test/first；原因：首选已禁用";
    expect(child.options.governance?.receipt.deviation).toBe(deviation);
    expect(f.store.listItems(child.id).some(i => i.type === "notice" && i.level === "warning" && i.message.includes(deviation))).toBe(true);
  });

  it("uses tier effort for primary and fallback entries and respects the person's supported note effort first", async () => {
    for (const tier of [[{...fake,effort:"low"}], [ref("other"),{...fake,effort:"low"}]]) {
      save({tiers:{A:tier,B:[],C:[]}});
      expect(prepare(await pick())).toMatchObject({effort:"low"});
    }
    f.service.config.updateSettings({subsessionNotes:[{profileId:fake.profileId,model:null,note:"",effort:"high"}]});
    expect(prepare(await pick()).effort).toBe("high");
  });

  it("rechecks a ban when retrying a previously prepared request", async () => {
    const input = {text:"执行",selection:await pick()};
    const resend = vi.spyOn(f.service.runtime,"resend").mockRejectedValueOnce(new Error("before submission"));
    await expect(f.service.sessions.startPeer(f.caller.id,input)).rejects.toThrow(/delivery_failed/);
    save({models:[{...fake,rule:"blocked"}]});
    await expect(f.service.sessions.startPeer(f.caller.id,input)).rejects.toThrow(/禁用/);
    expect(resend).toHaveBeenCalledTimes(1);
  });
});
