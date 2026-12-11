import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, unlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { captureRunningBuild } from "./build-info.js";

it("pins the loaded Host across bare compilation, unverifiable disk and a later complete build", async () => {
  const root = await mkdtemp(join(tmpdir(), "amo-host-build-"));
  try {
    await mkdir(join(root, "nested"));
    const js = join(root, "nested", "one.js");
    const metadata = join(root, "build-info.json");
    const identity = (commit: string, code: string) => ({
      commit, dirty: false, sourceHash: commit, builtAt: "2026-12-11",
      artifactHash: createHash("sha256").update("nested/one.js\0").update(code).update("\0").digest("hex"),
    });
    const original = identity("original", "one");
    const next = identity("next", "two");
    await writeFile(js, "one");
    await writeFile(metadata, JSON.stringify(original));
    const running = captureRunningBuild(root);
    const initial = await running();
    expect(initial).toMatchObject({ host: original, disk: original, diskVerified: true });
    await writeFile(js, "two");
    for (const result of await Promise.all([running(), running(), running(true)])) {
      expect(result).toMatchObject({ startedAt: initial.startedAt, host: original, disk: null, diskVerified: false });
    }
    const restarted = await captureRunningBuild(root)();
    expect(restarted.host).toBeNull();
    expect(restarted.reason).toContain("编译文件已变化");
    await writeFile(metadata, JSON.stringify(next));
    expect(await running()).toMatchObject({ host: original, disk: next, diskVerified: true });
    const extra = join(root, "added.js");
    await writeFile(extra, "");
    expect((await running()).disk).toBeNull();
    await unlink(extra);
    expect((await running()).disk).toEqual(next);
    await unlink(metadata);
    expect(await running()).toMatchObject({ host: original, disk: null, diskVerified: false });
  } finally { await rm(root, { recursive: true, force: true }); }
});
