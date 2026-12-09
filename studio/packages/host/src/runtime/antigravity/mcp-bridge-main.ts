import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { bridgeMcp } from "./mcp-bridge.js";
import { BRIDGE_CONFIG } from "./mcp-bridge-spec.js";

try {
  const raw = process.env[BRIDGE_CONFIG];
  delete process.env[BRIDGE_CONFIG];
  const config = JSON.parse(raw ?? "null") as { type: "http" | "sse"; url: string; headers?: Record<string, string> } | null;
  if (!config || (config.type !== "http" && config.type !== "sse")) throw new Error();
  const url = new URL(config.url);
  if (url.protocol !== "http:" && url.protocol !== "https:") throw new Error();
  const options = { requestInit: { headers: config.headers } };
  const upstream = config.type === "sse" ? new SSEClientTransport(url, options) : new StreamableHTTPClientTransport(url, options);
  const stdio = new StdioServerTransport();
  const close = await bridgeMcp(stdio, upstream);
  if (process.stdin.readableEnded) await close();
  else process.stdin.once("end", () => void close());
} catch {
  process.stderr.write("Antigravity MCP 服务连接失败\n");
  process.exitCode = 1;
}
