import { expect, it } from "vitest";
import { buildState } from "./buildState.js";
const build = { commit: "abc", dirty: false, sourceHash: "source", artifactHash: "artifact", builtAt: "2026-12-11" };
it("does not infer a live version from dev, and distinguishes loaded, rebuilt and mismatched code", () => {
  expect(buildState(build).tone).toBe("unknown");
  const running = { startedAt: "now", host: build, disk: build, diskVerified: true };
  expect(buildState(null, running).text).toContain("实时开发服务");
  expect(buildState(build, running).tone).toBe("current");
  expect(buildState(build, { ...running, disk: null }).tone).toBe("unknown");
  expect(buildState(build, { startedAt: "now", host: build, disk: build }).tone).toBe("unknown");
  expect(buildState(build, { ...running, disk: { ...build, artifactHash: "rebuilt" } }).text).toContain("刷新界面不会更新 Host");
  expect(buildState({ ...build, sourceHash: "new-ui" }, running).tone).toBe("waiting");
});
