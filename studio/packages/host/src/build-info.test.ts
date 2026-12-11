import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

afterEach(() => { vi.doUnmock("node:fs"); vi.resetModules(); });

it("pins loaded identity when disk metadata changes, and refuses mismatched compiled files on a new load", async () => {
  let code = "original code";
  const artifactHash = createHash("sha256").update("one.js\0").update(code).update("\0").digest("hex");
  let disk = { commit: "original", dirty: false, sourceHash: "source-one", builtAt: "2026-12-11", artifactHash };
  vi.doMock("node:fs", () => ({
    readFileSync: (path: string) => path.endsWith("build-info.json") ? JSON.stringify(disk) : code,
    readdirSync: () => [{ name: "one.js", isDirectory: () => false }],
  }));
  const module = await import("./build-info.js");
  expect(module.runningBuild().host?.commit).toBe("original");
  disk = { ...disk, commit: "new-disk", sourceHash: "source-two" };
  expect(module.runningBuild()).toMatchObject({ host: { commit: "original" }, disk: { commit: "new-disk" } });
  code = "changed by a bare tsc without identity generation";
  vi.resetModules();
  const restarted = await import("./build-info.js");
  expect(restarted.runningBuild().host).toBeNull();
  expect(restarted.runningBuild().reason).toContain("编译文件已变化");
});
