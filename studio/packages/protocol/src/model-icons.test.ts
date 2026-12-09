import { describe, expect, it } from "vitest";
import { findModelIcon, isModelIcon } from "./model-icons.js";

describe("model icon catalog", () => {
  it("accepts icons for common model families and keeps old selections valid", () => {
    for (const icon of ["glm", "gemini", "qwen", "kimi", "doubao", "grok", "minimax", "mistral", "llama", "openai", "claude", "deepseek", "letter"]) {
      expect(isModelIcon(icon), icon).toBe(true);
    }
    expect(isModelIcon("https://example.com/icon.svg")).toBe(false);
  });

  it.each([
    ["glm-5.3[1m]", "glm"],
    ["Claude Relay/GLM-5.1", "glm"],
    ["z-ai/chatglm-6b", "glm"],
    ["智谱旗舰", "glm"],
    ["OpenAI relay/deepseek-ai/DeepSeek-V4", "deepseek"],
    ["OpenAI relay/Qwen3-Coder-Next", "qwen"],
    ["google/gemma-4-31b-it", "gemma"],
    ["google/gemini-3-flash", "gemini"],
    ["moonshot-v1-32k", "kimi"],
    ["豆包旗舰", "doubao"],
    ["amazon.nova-pro-v1:0", "nova"],
    ["mistralai/Pixtral-12B", "mistral"],
    ["x-ai/grok-4", "grok"],
    ["MiniMax-M2.7", "minimax"],
    ["xiaomi/mimo-v2-pro", "mimo"],
    ["meta-llama/Llama-4-Scout", "llama"],
    ["cohere/command-r-plus", "cohere"],
    ["allenai/OLMo-3.1-32B", "olmo"],
    ["adobe/novatel", undefined],
    ["gateway/something-else", undefined],
  ])("matches %s as %s", (name, brand) => {
    expect(findModelIcon(name)).toBe(brand);
  });
});
