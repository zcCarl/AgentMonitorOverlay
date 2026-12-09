import { readdirSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const fastTool = (name) => /^mcp__amo__shell_(run|batch)$/.test(name);
const nativeTool = (name) => ["shell", "Bash", "PowerShell"].includes(name);
const toolError = (tool) => !["completed", "running"].includes(tool.status);

/** Every assistant API response may be saved a few times, once for each content block. */
export function claudeRequests(home, runtimeRef, rates) {
  const projects = join(home, "projects");
  const missingTranscript = { responses: null, modelIds: [], responsesWithoutModel: null, estimatedCostUsd: null };
  if (!runtimeRef || !existsSync(projects)) return missingTranscript;
  const transcript = readdirSync(projects, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(projects, entry.name, runtimeRef + ".jsonl"))
    .find(existsSync);
  if (!transcript) return missingTranscript;
  const messages = new Map();
  const identifiedModels = new Set();
  for (const line of readFileSync(transcript, "utf8").split("\n")) {
    try {
      const record = JSON.parse(line);
      const message = record.type === "assistant" && record.message;
      if (!message?.id || message.model === "<synthetic>") continue;
      const previous = messages.get(message.id);
      const model = typeof message.model === "string" && message.model ? message.model : previous?.model;
      if (model) identifiedModels.add(model);
      messages.set(message.id, { model, usage: message.usage ?? previous?.usage });
    } catch { /* The active transcript's trailing record may still be written. */ }
  }
  const modelIds = [...identifiedModels].sort();
  const responsesWithoutModel = [...messages.values()].filter((message) => !message.model).length;
  const priced = messages.size > 0 &&
    [...messages.values()].every((message) => message.usage && message.model && Object.hasOwn(rates ?? {}, message.model));
  let subtotal = 0;
  if (priced) {
    for (const { model, usage } of messages.values()) {
      const price = rates[model];
      const fields = ["input", "output", "cacheRead", "cacheWrite5m", "cacheWrite1h"];
      if (fields.some((field) => !Number.isFinite(price[field]) || price[field] < 0)) throw new Error("invalid USD/million rates for " + model);
      const creation = usage.cache_creation ?? {};
      const hour = creation.ephemeral_1h_input_tokens ?? 0;
      const short = creation.ephemeral_5m_input_tokens ?? Math.max(0, (usage.cache_creation_input_tokens ?? 0) - hour);
      subtotal += usage.input_tokens * price.input + usage.output_tokens * price.output +
        (usage.cache_read_input_tokens ?? 0) * price.cacheRead + short * price.cacheWrite5m + hour * price.cacheWrite1h;
    }
  }
  return { responses: messages.size || null, modelIds, responsesWithoutModel, estimatedCostUsd: priced && Number.isFinite(subtotal) ? subtotal / 1_000_000 : null };
}

export function checkModel(modelIds, expected, responsesWithoutModel) {
  if (modelIds.some((model) => model !== expected)) return "mismatch";
  return modelIds.length === 1 && responsesWithoutModel === 0 ? "matched" : "missing";
}

export function summarizeItems(items, telemetry, arm) {
  const tools = items.filter((item) => item.type === "tool");
  const commands = tools.filter((item) => nativeTool(item.name) || fastTool(item.name));
  const turns = items.filter((item) => item.type === "turn");
  const usage = turns.filter((turn) => turn.usage);
  const durations = tools.map((tool) => tool.durationMs).filter(Number.isFinite);
  const commandDurations = commands.map((tool) => tool.durationMs).filter(Number.isFinite);
  const fastDurations = telemetry.map((item) => item.durationMs).filter(Number.isFinite);
  const fastExecutions = telemetry.map((item) => item.executionMs).filter(Number.isFinite);
  const sum = (values) => values.length ? values.reduce((a, b) => a + b, 0) : null;
  const timing = turns[0]?.startedAt && turns.at(-1)?.endedAt ? Date.parse(turns.at(-1).endedAt) - Date.parse(turns[0].startedAt) : null;
  return {
    turnState: turns.at(-1)?.state ?? null,
    studioTurns: turns.length,
    totalMs: timing,
    toolSumMs: sum(durations),
    shellToolSumMs: sum(commandDurations),
    fastDurationSumMs: sum(fastDurations),
    fastExecutionSumMs: sum(fastExecutions),
    inputTokens: sum(usage.map((turn) => turn.usage.input)),
    outputTokens: sum(usage.map((turn) => turn.usage.output)),
    cachedInputTokens: sum(usage.map((turn) => turn.usage.cachedInput ?? 0)),
    toolCalls: tools.length,
    toolsWithDuration: durations.length,
    fastCalls: commands.filter((tool) => fastTool(tool.name)).length,
    nativeCalls: commands.filter((tool) => nativeTool(tool.name)).length,
    nativeFallbacks: arm === "C" ? commands.filter((tool) => nativeTool(tool.name)).length : 0,
    toolErrors: tools.filter(toolError).length,
    telemetryRows: telemetry.length,
    fastDurationRows: fastDurations.length,
    fastExecutionRows: fastExecutions.length,
    fastRejections: telemetry.filter((item) => item.outcome === "rejected").length,
    fastCommandErrors: telemetry.filter((item) => item.outcome !== "rejected" && !item.timedOut && (item.outcome !== "exited" || item.exitCode !== 0)).length,
    fastTimeouts: telemetry.filter((item) => item.timedOut).length,
    fastTruncations: telemetry.filter((item) => item.truncated).length,
    telemetry,
  };
}

// Batch times are summed per child for diagnostic comparison and may exceed elapsed time. Studio tool durations
// are summed once per visible call in all arms so B's simultaneous tool calls can likewise overlap.
const fields = ["totalMs", "toolSumMs", "shellToolSumMs", "fastDurationSumMs", "fastExecutionSumMs", "responses", "studioTurns", "inputTokens", "outputTokens", "estimatedCostUsd"];
const attemptCounters = ["toolErrors", "nativeFallbacks", "telemetryRows", "fastDurationRows", "fastExecutionRows", "fastRejections", "fastCommandErrors", "fastTimeouts", "fastTruncations"];
const verified = (trial) => trial.modelCheck === "matched";
const passed = (trial) => verified(trial) && trial.correct === true;
const median = (numbers) => {
  const v = numbers.filter(Number.isFinite).sort((a, b) => a - b);
  return v.length ? (v[Math.floor((v.length - 1) / 2)] + v[Math.floor(v.length / 2)]) / 2 : null;
};

export function summarizeTrials(results) {
  const summary = [];
  for (const fixture of [...new Set(results.map((trial) => trial.fixture))]) {
    for (const arm of ["A", "B", "C"]) {
      const group = results.filter((trial) => trial.fixture === fixture && trial.arm === arm);
      const correct = group.filter(passed);
      const medians = Object.fromEntries(fields.map((field) => [field, median(correct.map((trial) => trial[field]))]));
      const coverage = Object.fromEntries(fields.map((field) => [field, correct.filter((trial) => Number.isFinite(trial[field])).length]));
      const counters = Object.fromEntries(attemptCounters.map((field) => [field, group.reduce((sum, trial) => sum + (trial[field] ?? 0), 0)]));
      const modelChecks = Object.fromEntries(["matched", "missing", "mismatch", "unchecked"].map((state) =>
        [state, group.filter((trial) => (trial.modelCheck ?? "unchecked") === state).length]));
      const driverFailures = group.filter((trial) => trial.driverError).length;
      summary.push({ fixture, arm, attempts: group.length, correct: correct.length, modelChecks, driverFailures, ...counters, medians, coverage });
    }
  }
  return summary.map((row) => {
    if (row.arm === "A") return row;
    const reference = row.arm === "C" ? "B" : "A";
    const cases = results.filter((trial) => trial.fixture === row.fixture && passed(trial) && Number.isFinite(trial.totalMs));
    const matched = cases.filter((trial) => trial.arm === row.arm).map((trial) => {
      const before = cases.find((other) => other.arm === reference && other.trial === trial.trial);
      return before ? before.totalMs - trial.totalMs : null;
    }).filter(Number.isFinite);
    return { ...row, reference, savedMs: median(matched), matched: matched.length };
  });
}

export function formatSummary(summary, manifest, trialCount) {
  const value = (n) => String(Math.round(n * 10) / 10);
  const table = [
    "| 任务 | 组 | 正确/已确认型号 | 总耗时 ms | Shell 工具 ms | C 调用至结束累计 ms | C 子命令累计执行 ms | 模型响应 | Studio 轮 | 输入 token | 输出 token | 估算 USD | 较前组节省 ms（对数） |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  const counts = [
    "| 任务 | 组 | 全部尝试 | 型号缺失/不符/未检查 | 工具失败 | 驱动失败 | C 子命令拒绝 | C 子命令失败 | C 超时 | C 截断 | C 回退 | C 用时/执行遥测/总记录 |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const row of summary) {
    const { fixture, arm, attempts, correct, medians, coverage, modelChecks, matched, savedMs } = row;
    const cell = (field, format = value) => {
      if (!Number.isFinite(medians[field])) return "—";
      return format(medians[field]) + (coverage[field] < correct ? "（" + coverage[field] + "/" + correct + "）" : "");
    };
    table.push("| " + [fixture, arm, correct + "/" + modelChecks.matched, cell("totalMs"), cell("shellToolSumMs"), cell("fastDurationSumMs"),
      cell("fastExecutionSumMs"), cell("responses"), cell("studioTurns"), cell("inputTokens"), cell("outputTokens"),
      cell("estimatedCostUsd", (n) => n.toFixed(5)), matched ? value(savedMs) + "（" + matched + "）" : "—"].join(" | ") + " |");
    counts.push("| " + [fixture, arm, attempts, [modelChecks.missing, modelChecks.mismatch, modelChecks.unchecked].join("/"), row.toolErrors,
      row.driverFailures, row.fastRejections, row.fastCommandErrors, row.fastTimeouts, row.fastTruncations, row.nativeFallbacks,
      [row.fastDurationRows, row.fastExecutionRows, row.telemetryRows].join("/")].join(" | ") + " |");
  }
  return [
    "# 快速命令试验结果",
    "",
    "模型 " + manifest.model + "，源码提交 " + manifest.commit + "，完成 " + trialCount + "/" + manifest.planned + " 次尝试。",
    "",
    ...table,
    "",
    "耗时、响应、轮次、token、费用取型号已确认且正确的试验中位数。括号标记指标覆盖数。节省时间按同一任务、同一次重复内的正确结果配对，B 相对 A，C 相对 B。C 从调用至结束的用时包含预检、排队和工作进程启动。执行时长取 Host 从发送命令到完成或中断的记录。并行时间可重叠。费用是托管 API 的标价估算。",
    "",
    ...counts,
    "",
    "第二张表涵盖全部尝试。工具卡失败、驱动失败和快速命令遥测按各自记录统计。C 的用时和执行合计只使用各自有值的记录。截断可以与成功或失败同时发生。",
    "",
  ].join("\n");
}
