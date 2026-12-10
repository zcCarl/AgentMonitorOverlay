import { describe, expect, it } from "vitest";
import { splitSquadContext } from "./SquadContextNote.js";

describe("squad conversation context", () => {
  const role = "## 小队「发布维护」：你是领队\n\n先收需求。\n- 模板：通用小队\n\n领队自己的说明。";
  const note = "（这个会话是调度（s-123）替人通过 AMO Studio 开的，之后听人的。要告诉那个会话什么，用 mailbox_send 给会话 s-123。）";

  it("folds the generated card and note while preserving the person's full instructions", () => {
    const text = "检查这次发版。\n\n---\n\n别漏了配置。";
    expect(splitSquadContext(role + "\n\n---\n\n" + text + "\n\n" + note)).toEqual({
      text,
      sections: [{ label: "领队角色卡", text: role }, { label: "会话附注", text: note }],
    });
  });

  it("leaves an ordinary message and a role-like heading intact", () => {
    const text = "## 小队「发布维护」：你是领队\n\n---\n\n（这个会话是你自己开的。）";
    expect(splitSquadContext(text)).toEqual({ text, sections: [] });
  });
});
