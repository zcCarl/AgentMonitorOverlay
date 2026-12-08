import { describe, expect, it } from "vitest";
import { CodexRuntime } from "../../runtime/codex/codex-runtime.js";
import { FakeServers } from "../../runtime/codex/fake-servers.test-support.js";
import { HostService } from "../../service.js";
import { Store } from "../../store/store.js";

async function fixture(run: (service: HostService, store: Store) => Promise<void>) {
  const store = new Store(":memory:");
  const servers = new FakeServers([]);
  const service = new HostService(store, new CodexRuntime({ store, servers, profiles: [] }), []);
  try { await run(service, store); } finally { await servers.close(); store.close(); }
}

describe("importing an issue into tasks", () => {
  it("stores its original description atomically and returns the same task after the description changes", async () => {
    await fixture(async (service, store) => {
      const input = {
        title: "Add retry", description: "  https://github.com/example/amo/issues/17\n\nOriginal issue body  ",
        firstMessage: "Review the original issue", issueSource: { provider: "github" as const, id: "15312" },
      };
      const [first, second] = await Promise.all([service.tasks.createTask(input), service.tasks.createTask(input)]);
      expect(first).toMatchObject({ created: true, task: { description: input.description.trim(), firstMessage: input.firstMessage } });
      expect(second).toMatchObject({ created: false, task: { id: first.task.id } });
      expect(store.getTask(first.task.id)?.description).toBe(input.description.trim());
      service.tasks.updateTask(first.task.id, { description: "Updated locally." });
      await expect(service.tasks.createTask(input)).resolves.toMatchObject({ created: false, task: { id: first.task.id, description: "Updated locally." } });
      expect(store.listTasks()).toHaveLength(1);
    });
  });

  it("rejects invalid imported identity and oversize descriptions before creating a task", async () => {
    await fixture(async (service, store) => {
      await expect(service.tasks.createTask({ title: "bad", issueSource: { provider: "linear", id: "example" } })).rejects.toThrow(/事项/);
      await expect(service.tasks.createTask({ title: "big", description: "a".repeat(2001) })).rejects.toThrow(/limited/);
      expect(store.listTasks()).toHaveLength(0);
    });
  });
});
