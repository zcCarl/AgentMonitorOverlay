import { fileURLToPath } from "node:url";
import type { McpServerSpec } from "@amo-studio/protocol";

export const BRIDGE_CONFIG = "AMO_ANTIGRAVITY_MCP_BRIDGE";

/** `agy acp` versions that omit HTTP MCP still accept a stdio server. */
export function httpMcpStdio(spec: McpServerSpec): McpServerSpec {
  if (spec.type === "stdio" || !spec.url) return spec;
  return {
    type: "stdio",
    command: process.execPath,
    args: [fileURLToPath(new URL("./mcp-bridge-main.js", import.meta.url))],
    env: { [BRIDGE_CONFIG]: JSON.stringify({ type: spec.type, url: spec.url, headers: spec.headers }), ...(process.versions.electron ? { ELECTRON_RUN_AS_NODE: "1" } : {}) },
  };
}
