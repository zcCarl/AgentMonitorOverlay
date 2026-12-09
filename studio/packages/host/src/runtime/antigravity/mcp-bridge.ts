import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { isJSONRPCRequest, isJSONRPCResultResponse, type JSONRPCMessage, type RequestId } from "@modelcontextprotocol/sdk/types.js";

/** Keep ACP's stdio subprocess transparent to server-initiated requests and MCP negotiation. */
export async function bridgeMcp(downstream: Transport, upstream: Transport): Promise<() => Promise<void>> {
  let closing: Promise<void> | undefined;
  const close = () => closing ??= Promise.resolve().then(async () => { await Promise.allSettled([downstream.close(), upstream.close()]); });
  let init: RequestId | undefined;
  const forward = (from: Transport, to: Transport, message: JSONRPCMessage) => {
    void to.send(message).catch(async () => {
      if (isJSONRPCRequest(message)) await from.send({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "MCP 服务连接失败" } }).catch(() => undefined);
    });
  };
  downstream.onclose = upstream.onclose = () => { void close(); };
  downstream.onmessage = (message) => {
    if (isJSONRPCRequest(message) && message.method === "initialize") init = message.id;
    forward(downstream, upstream, message);
  };
  upstream.onmessage = (message) => {
    if (init !== undefined && isJSONRPCResultResponse(message) && message.id === init) {
      init = undefined;
      if (typeof message.result.protocolVersion === "string") upstream.setProtocolVersion?.(message.result.protocolVersion);
    }
    forward(upstream, downstream, message);
  };
  try {
    await upstream.start();
    await downstream.start();
    return close;
  } catch (error) {
    await close();
    throw error;
  }
}
