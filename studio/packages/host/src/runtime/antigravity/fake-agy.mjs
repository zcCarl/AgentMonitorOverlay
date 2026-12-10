import { createInterface } from "node:readline";
import { randomUUID } from "node:crypto";

const input = createInterface({ input: process.stdin });
const loadOnly = process.argv.includes("load");
let sessionId = randomUUID();
let model = "gemini";
let effort = "low";
let authenticated = false;
let waiting;
let pendingId;
let pendingEdit;
let mcp = [];

const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const respond = (id, result) => send({ id, result });
const unsupported = (id) => send({ id, error: { code: -32601, message: "Method not found" } });
const update = (sessionUpdate, other) => send({ method: "session/update", params: { sessionId, update: { sessionUpdate, ...other } } });
const chunk = (text) => update("agent_message_chunk", { content: { type: "text", text } });
const configOptions = () => [
  { id: "model", category: "model", type: "select", currentValue: model, options: [{ group: "Google", options: [{ value: "gemini", name: "Gemini" }] }, { value: "claude", name: "Claude" }] },
  { id: "thinking", category: "thought_level", type: "select", currentValue: effort, options: (model === "gemini" ? ["low", "high"] : ["max"]).map((value) => ({ value, name: value })) },
];
function finish(id, stopReason = "end_turn") {
  respond(id, { stopReason });
}

input.on("line", (line) => {
  const { method, id, params, result } = JSON.parse(line);
  if (!method && id === "choice") {
    chunk(result.outcome.optionId ?? result.outcome.outcome);
    if (pendingEdit) {
      pendingEdit = false;
      send({ id: "choice", method: "session/request_permission", params: { sessionId,
        toolCall: { toolCallId: "edit_2", title: "Edit file?", kind: "edit" },
        options: [{ optionId: "allow", name: "Allow", kind: "allow_once" }, { optionId: "deny", name: "Deny", kind: "reject_once" }] } });
    } else finish(pendingId);
    return;
  }
  switch (method) {
    case "initialize":
      respond(id, { protocolVersion: 2, agentInfo: { version: process.argv.includes("video-capable") ? "1.5.27" : "1.5.12" }, agentCapabilities: { loadSession: true, sessionCapabilities: loadOnly ? {} : { resume: {} }, promptCapabilities: { image: true, audio: true, embeddedContext: !process.argv.includes("no-embedded-context") }, ...(process.argv.includes("no-http") ? {} : { mcpCapabilities: { http: true } }) } });
      break;
    case "authenticate":
      authenticated = params.methodId === "oauth-personal";
      respond(id, {});
      break;
    case "session/load":
      sessionId = params.sessionId;
      if (process.argv.includes("resume-alternate-model")) { model = "claude"; effort = "max"; }
      chunk("old history should not appear");
      // Backward-compatible load replays the old conversation before the result.
      respond(id, { configOptions: configOptions() });
      break;
    case "session/resume":
    case "session/new":
      sessionId = params.sessionId ?? sessionId;
      mcp = params.mcpServers;
      if (!authenticated) {
        send({ id, error: { code: -32000, message: "auth required" } });
        break;
      }
      if (!process.argv.includes("delayed-commands")) update("available_commands_update", { availableCommands: [{ name: "compact", description: "Compact" }, { name: "plan", description: "Plan" }] });
      respond(id, { sessionId, configOptions: configOptions(), modes: { currentModeId: "default", availableModes: [{ id: "default", name: "Default" }, { id: "plan", name: "Plan" }] } });
      if (process.argv.includes("delayed-commands")) setTimeout(() => update("available_commands_update", { availableCommands: [{ name: "compact", description: "Compact" }] }), 100);
      break;
    case "session/set_config_option":
      if (params.configId === "model") {
        model = params.value;
        effort = model === "gemini" ? "low" : "max";
      } else if (params.configId === "thinking") effort = params.value;
      respond(id, { configOptions: configOptions() });
      break;
    case "session/set_mode":
      respond(id, {});
      break;
    case "session/cancel":
      if (process.argv.includes("ignore-cancel")) break;
      if (waiting !== undefined) {
        finish(waiting, "cancelled");
        waiting = undefined;
      }
      break;
    case "session/prompt": {
      const body = params.prompt.filter((block) => block.type === "text").map((block) => block.text).join("\n");
      if (waiting !== undefined) {
        chunk(`steered ${body}`);
        finish(waiting);
        finish(id);
        waiting = undefined;
      } else if (body === "wait") waiting = id;
      else if (body === "verify mcp") {
        chunk(mcp.map((server) => `${server.name}:${server.type || "stdio"}`).join(","));
        finish(id);
      } else if (body.startsWith("verify video budget")) {
        const pictures = params.prompt.filter((block) => block.type === "image").length;
        const videos = params.prompt.filter((block) => block.type === "resource" && block.resource.mimeType.startsWith("video/")).length;
        chunk(`image=${pictures}, video=${videos}\n${body}`);
        finish(id);
      } else if (body.includes("verify inherited")) {
        const kinds = params.prompt.filter((block) => block.type !== "text").map((block) => block.type === "resource_link" ? `link:${block.name}`
          : block.type === "resource" ? `resource:${block.resource.mimeType}:${block.resource.text ?? Buffer.from(block.resource.blob, "base64").length}`
          : `${block.type}:${block.mimeType}:${Buffer.from(block.data, "base64").length}`);
        const refs = body.lastIndexOf("引用文件：");
        chunk(`${kinds.join(",")}\nlater=${body.includes("later")}${refs < 0 ? "" : `\n${body.slice(refs)}`}`);
        finish(id);
      } else if (body === "verify video") {
        const video = params.prompt.find((block) => block.type === "resource" && block.resource.mimeType.startsWith("video/"));
        chunk(video ? `${video.resource.mimeType}:${video.resource.blob}` : body);
        finish(id);
      } else if (body === "unsafe-mode-change") {
        waiting = id;
        update("current_mode_update", { currentModeId: "default" });
      }
      else if (body === "approval" || body === "approval then edit" || body === "rule command" || body === "question") {
        const question = body === "question";
        pendingEdit = body === "approval then edit";
        pendingId = id;
        send({ id: "choice", method: "session/request_permission", params: { sessionId,
          toolCall: { toolCallId: question ? "interaction_1" : "cmd_1", title: question ? "Choose" : "Run command?", kind: question ? "other" : "execute", ...(body === "rule command" ? { name: "run_command", rawInput: { CommandLine: "git status --short" } } : {}) },
          options: question ? [{ optionId: "first", name: "Same", kind: "allow_once" }, { optionId: "second", name: "Same", kind: "allow_once" }]
            : [{ optionId: "grant-once", name: "Allow once", kind: "allow_once" }, { optionId: "grant-always", name: "Allow always", kind: "allow_always" }, { optionId: "reject", name: "Reject", kind: "reject_once" }] } });
      } else if (body === "leave command running") {
        update("tool_call", { toolCallId: "command-running", title: "Run command", kind: "execute", status: "in_progress" });
        finish(id);
      } else if (body === "parallel native work") {
        const read = randomUUID();
        const inspect = randomUUID();
        const toolCallId = `${sessionId}:call_launch`;
        update("tool_call", { toolCallId, title: "Run invoke_subagent", kind: "other", status: "in_progress", rawInput: { Subagents: [
          { Role: "读模块", Prompt: "读取环境模块" }, { Role: "查记录", Prompt: "确认记录来源" },
        ] }, content: [{ type: "session", sessionId: read }, { type: "session", sessionId: inspect }] });
        chunk("父会话 ");
        update("tool_call", { toolCallId: `${read}:call_file`, title: "读取 README", kind: "read", status: "in_progress" });
        send({ method: "session/update", params: { sessionId: inspect, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "已确认来源。" } } } });
        update("tool_call_update", { toolCallId: `${read}:call_file`, status: "completed" });
        chunk("回复连续");
        update("tool_call_update", { toolCallId, status: "completed" });
        finish(id);
      } else if (body === "files") {
        update("agent_thought_chunk", { content: { type: "text", text: "思" } });
        update("agent_thought_chunk", { content: { type: "text", text: "考" } });
        update("tool_call", { toolCallId: "edit-1", title: "Edit", kind: "edit", status: "in_progress", locations: [{ path: "note.txt" }] });
        update("tool_call_update", { toolCallId: "edit-1", status: "completed", content: [{ type: "diff", path: "note.txt", oldText: "before", newText: "after" }] });
        chunk(`模型 ${model}`);
        chunk(`/${effort}`);
        update("usage_update", { used: 82, size: 1000, _meta: { inputTokens: 42, outputTokens: 9 } });
        finish(id);
      } else {
        const doc = params.prompt.find((block) => block.type === "resource");
        if (body.includes("verify replay")) chunk(`replay=${body.includes("first") && !body.includes("later")}, doc=${doc?.resource.text}, inherited-image=${params.prompt.some((block) => block.type === "image" && block.mimeType === "image/png")}`);
        else chunk(body);
        finish(id);
      }
      break;
    }
    default:
      if (id !== undefined) unsupported(id);
  }
});
