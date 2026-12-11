import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { SelectionReceipt as Receipt } from "@amo-studio/protocol";
import { describe, expect, it } from "vitest";
import { SelectionReceipt } from "./SelectionReceipt.js";

describe("chat selection receipt", () => {
  const receipt: Receipt = { requestId: "chosen", source: "agent", tier: "B", profileId: "channel", model: "backup", reason: "适合当前任务", action: "started", notes: [] };
  it("marks a deviation in the collapsed summary and shows the reason in the details", () => {
    const deviation = "偏离规则：该档首选 channel/first；原因：首选额度不足";
    const html = renderToStaticMarkup(createElement(SelectionReceipt, {receipt:{...receipt,deviation}}));
    expect(html).toMatch(/<summary[^>]*>[^<]*偏离规则<\/summary>/);
    expect(html).toContain(deviation);
    expect(renderToStaticMarkup(createElement(SelectionReceipt, {receipt}))).not.toContain("偏离规则");
  });
});
