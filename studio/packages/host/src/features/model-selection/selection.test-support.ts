import { mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { removeTempDir } from "@amo-studio/testkit";
import type { ModelProfile } from "@amo-studio/protocol";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";

export async function selectionFixture() {
  const root = mkdtempSync(join(tmpdir(), "amo-studio-test-selection-"));
  const profiles: ModelProfile[] = [{ id: "p-test", label: "Test", runtime: "codex", provider: "test", model: null }];
  const store = new Store(join(root, "studio.db"));
  const servers = new FakeServers(profiles);
  const service = new HostService(store, new CodexRuntime({ store, servers, profiles }), profiles, { commonDir: join(root, "common") });
  mkdirSync(join(root, "project"));
  const workspace = store.addWorkspace({ path: join(root, "project"), name: "project" });
  const task = store.createTask({ title: "work", workspaceId: workspace.id });
  const caller = await service.tasks.addSession(task.id, { profileId: "p-test" });
  // Fixture models a caller whose MCP connection has advertised the selection tools.
  store.updateSession(caller.id,{options:{...caller.options,governanceReady:true}});
  return { root, profiles, store, servers, service, workspace, task, caller, close: async () => { await servers.close(); store.close(); removeTempDir(root); } };
}
