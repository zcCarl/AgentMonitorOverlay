import { writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { listenInStudioRange } from "@amo-studio/testkit";
import { expect, it } from "vitest";
import { AntigravityMcpState } from "./mcp-state.js";
import { workDir } from "./setup-profile.js";

it("waits for native MCP registration and exposes only the requested servers and status", async () => {
  const folder = workDir(tmpdir());
  const log = join(folder.path, "agy.log");
  let reads = 0;
  const server = createServer((req, res) => {
    if (req.method !== "POST" || !req.url?.endsWith("/GetMcpServerStates")) { res.writeHead(404).end(); return; }
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ states: [
      { spec: { serverName: "search", headers: { Authorization: "fixture-only" } }, status: ++reads === 1 ? "MCP_SERVER_STATUS_STARTING" : "MCP_SERVER_STATUS_READY" },
      { spec: { serverName: "index" }, status: "MCP_SERVER_STATUS_ERROR", error: "secret query" },
      { spec: { serverName: "unrelated" }, status: "MCP_SERVER_STATUS_READY" },
    ] }));
  });
  try {
    const port = await listenInStudioRange(server);
    writeFileSync(log, `I129 10:10:10.000000 12345 server.go:112] Language server listening on random port at ${port} for HTTP\n`);
    const status = new AntigravityMcpState(log, ["search", "index"]);
    await status.waitUntilSettled();
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(await status.read()).toEqual([{ name: "search", status: "connected" }, { name: "index", status: "failed" }]);
    expect(await new AntigravityMcpState(join(folder.path, "missing.log"), ["search"]).read()).toBeNull();
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await folder.cleanup();
  }
});
