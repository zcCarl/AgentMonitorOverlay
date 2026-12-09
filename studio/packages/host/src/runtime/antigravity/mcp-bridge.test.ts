import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { JSONRPCMessage } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it } from "vitest";
import { bridgeMcp } from "./mcp-bridge.js";

function endpoint() {
  const received: JSONRPCMessage[] = [];
  const versions: string[] = [];
  const transport: Transport = {
    async start() {},
    async close() {},
    async send(message) { received.push(message); },
    setProtocolVersion(version) { versions.push(version); },
  };
  return { received, versions, transport };
}

describe("MCP stdio bridge for providers without native HTTP support", () => {
  it("forwards bidirectional requests and keeps the upstream protocol negotiation", async () => {
    const stdio = endpoint();
    const http = endpoint();
    await bridgeMcp(stdio.transport, http.transport);
    const initialize = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "test", version: "1.0.0" } } } as const;
    stdio.transport.onmessage!(initialize);
    expect(http.received).toEqual([initialize]);
    const response = { jsonrpc: "2.0", id: 1, result: { protocolVersion: "2025-11-25", capabilities: {}, serverInfo: { name: "test", version: "1.0.0" } } } as const;
    http.transport.onmessage!(response);
    expect(stdio.received).toEqual([response]);
    expect(http.versions).toEqual(["2025-11-25"]);
    const list = { jsonrpc: "2.0", id: "roots", method: "roots/list" } as const;
    http.transport.onmessage!(list);
    expect(stdio.received.at(-1)).toEqual(list);
  });

  it("answers a failed send without disclosing the upstream error or credentials", async () => {
    const stdio = endpoint();
    const http = endpoint();
    http.transport.send = async () => { throw new Error("https://example.invalid/token"); };
    await bridgeMcp(stdio.transport, http.transport);
    stdio.transport.onmessage!({ jsonrpc: "2.0", id: 5, method: "tools/list" });
    await expect.poll(() => stdio.received.at(-1)).toEqual({ jsonrpc: "2.0", id: 5, error: { code: -32603, message: "MCP 服务连接失败" } });
  });
});
