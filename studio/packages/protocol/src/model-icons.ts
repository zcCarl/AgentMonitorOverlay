/** Stable ids saved in channel settings and sent with remote profiles. */
export const MODEL_ICON_CATALOG = {
  openai: { label: "OpenAI", aliases: ["GPT", "ChatGPT", "Codex", "o1", "o3", "o4", "ChatGPT Image", "DALL-E"] },
  claude: { label: "Claude", aliases: ["Anthropic", "Opus", "Sonnet", "Haiku"] },
  deepseek: { label: "DeepSeek", aliases: ["DSH", "深度求索"] },
  glm: { label: "GLM · 智谱", aliases: ["ChatGLM", "CodeGeeX", "Zhipu", "Z.ai", "Z-AI", "ZAI", "智谱"] },
  gemini: { label: "Gemini", aliases: ["Google Gemini", "Bard"] },
  antigravity: { label: "Google Antigravity", aliases: ["Antigravity", "agy", "反重力"] },
  gemma: { label: "Gemma", aliases: ["Google Gemma"] },
  qwen: { label: "Qwen · 通义千问", aliases: ["QwQ", "QVQ", "Tongyi", "通义", "千问"] },
  kimi: { label: "Kimi · 月之暗面", aliases: ["Moonshot", "月之暗面"] },
  doubao: { label: "豆包 · Seed", aliases: ["豆包", "ByteDance Seed", "Seed", "字节跳动"] },
  minimax: { label: "MiniMax", aliases: ["海螺", "稀宇科技"] },
  mimo: { label: "MiMo · 小米", aliases: ["Xiaomi", "小米"] },
  step: { label: "Step · 阶跃星辰", aliases: ["StepFun", "阶跃星辰"] },
  hunyuan: { label: "混元 · Hunyuan", aliases: ["混元"] },
  ernie: { label: "文心 · ERNIE", aliases: ["Wenxin", "文心", "百度"] },
  grok: { label: "Grok", aliases: ["xAI", "x-ai"] },
  llama: { label: "Llama · Meta", aliases: ["Meta Llama"] },
  mistral: { label: "Mistral", aliases: ["Codestral", "Pixtral", "Devstral", "Mixtral", "Magistral", "Ministral", "Voxtral"] },
  cohere: { label: "Cohere · Command", aliases: ["Command", "Aya"] },
  perplexity: { label: "Perplexity · Sonar", aliases: ["Sonar"] },
  nova: { label: "Amazon Nova", aliases: ["Amazon Nova"] },
  nemotron: { label: "Nemotron · NVIDIA", aliases: ["NVIDIA"] },
  phi: { label: "Phi · Microsoft", aliases: ["Microsoft Phi"] },
  granite: { label: "Granite · IBM", aliases: ["IBM Granite"] },
  spark: { label: "讯飞星火 · Spark", aliases: ["讯飞", "星火", "iFlytek", "SparkDesk"] },
  yi: { label: "Yi · 零一万物", aliases: ["01.AI", "01-ai", "零一万物"] },
  baichuan: { label: "Baichuan · 百川", aliases: ["百川"] },
  internlm: { label: "InternLM · 书生浦语", aliases: ["书生浦语"] },
  sensenova: { label: "商汤日日新 · SenseNova", aliases: ["商汤", "日日新", "SenseTime", "SenseChat"] },
  solar: { label: "Solar · Upstage", aliases: ["Upstage"] },
  jamba: { label: "Jamba · AI21", aliases: ["AI21", "Jurassic"] },
  falcon: { label: "Falcon · TII", aliases: ["TII", "tiiuae"] },
  reka: { label: "Reka", aliases: [] },
  lfm: { label: "LFM · Liquid AI", aliases: ["Liquid AI", "LiquidAI"] },
  olmo: { label: "Olmo · Allen AI", aliases: ["Allen AI", "AllenAI", "AI2"] },
  longcat: { label: "LongCat · 美团", aliases: ["美团", "Meituan"] },
  letter: { label: "字母标记", aliases: ["letter"] },
} as const;

export type ModelIcon = keyof typeof MODEL_ICON_CATALOG;
export type ModelBrand = Exclude<ModelIcon, "letter">;
export const MODEL_ICON_IDS = Object.keys(MODEL_ICON_CATALOG) as readonly ModelIcon[];

export function isModelIcon(value: unknown): value is ModelIcon {
  return typeof value === "string" && Object.hasOwn(MODEL_ICON_CATALOG, value);
}

const escape = (term: string) => term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const brandPatterns = MODEL_ICON_IDS.filter((id): id is ModelBrand => id !== "letter").map((id) => {
  const terms = [id, ...MODEL_ICON_CATALOG[id].aliases].map((term) =>
    /^[\x00-\x7f]+$/.test(term) ? `(?:^|[^a-z0-9])${escape(term)}(?=$|[^a-z])` : escape(term),
  );
  return { id, pattern: new RegExp(terms.join("|"), "i") };
});

function iconIn(text: string): ModelBrand | undefined {
  let first: ModelBrand | undefined;
  let position = Infinity;
  for (const { id, pattern } of brandPatterns) {
    const match = pattern.exec(text);
    if (match && match.index < position) {
      first = id;
      position = match.index;
    }
  }
  return first;
}

/** A routed model's own name comes before its provider or gateway namespace. */
export function findModelIcon(name: string | null | undefined): ModelBrand | undefined {
  if (!name) return;
  const slash = name.lastIndexOf("/");
  return iconIn(name.slice(slash + 1)) ?? (slash >= 0 ? iconIn(name.slice(0, slash)) : undefined);
}
