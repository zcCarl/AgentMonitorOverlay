import { describe, expect, it } from "vitest";
import { parseWorkerLine } from "./windows-process.js";

describe("bounded local speech helper wire format", () => {
  it("preserves Unicode without treating loader output as speech", () => {
    expect(parseWorkerLine("Load warning")).toBeNull();
    const name = Buffer.from("简体中文", "utf8").toString("base64");
    expect(parseWorkerLine(`AMO_DICTATION\tlocale\toffline\tzh-CN\t${name}`)).toEqual({ type: "locale", id: "offline", locale: "zh-CN", name: "简体中文" });
    expect(parseWorkerLine(`AMO_DICTATION\tfinal\t${name}`)).toEqual({ type: "final", text: "简体中文" });
  });

  it("rejects malformed or oversized messages from the deleted helper", () => {
    expect(parseWorkerLine("AMO_DICTATION\tfinal\t$$not-base64")).toBeNull();
    expect(parseWorkerLine("AMO_DICTATION\tfinal\t" + "a".repeat(30000))).toBeNull();
  });
});
