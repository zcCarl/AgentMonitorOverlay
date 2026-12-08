import { describe, expect, it } from "vitest";
import { DictationSessions, type DictationBackend, type WorkerEvent } from "./sessions.js";
import type { DictationEvent } from "./protocol.js";

function mockedRecorder() {
  let callback: ((event: WorkerEvent) => void) | undefined;
  const commands: string[] = [];
  const backend: DictationBackend = {
    list: async () => [{ id: "offline-chinese", name: "中文", locale: "zh-CN" }],
    record: (_recognizerId, emit) => {
      callback = emit;
      return { ready: Promise.resolve(), stop: () => commands.push("stop"), cancel: () => commands.push("cancel") };
    },
  };
  return { backend, emit: (event: WorkerEvent) => callback?.(event), commands };
}

describe("local workbench dictation ownership", () => {
  it("keeps results within the composing window and bounds queued text", async () => {
    const mock = mockedRecorder();
    const controller = new DictationSessions(mock.backend);
    const events: DictationEvent[] = [];
    expect(await controller.list()).toEqual([{ id: "offline-chinese", name: "中文", locale: "zh-CN" }]);
    expect(mock.commands).toEqual([]);
    await controller.start(1, { id: "current", recognizerId: "offline-chinese" }, (event) => events.push(event));
    controller.stop(2, "current");
    expect(mock.commands).toEqual([]);
    mock.emit({ type: "partial", text: "中".repeat(6000) });
    expect(events[0]).toMatchObject({ id: "current", type: "partial", text: "中".repeat(4096) });
    controller.stop(1, "current");
    mock.emit({ type: "final", text: "本地识别结果" });
    expect(mock.commands).toEqual(["stop"]);
    expect(events[1]).toEqual({ id: "current", type: "final", text: "本地识别结果" });
  });

  it("drops late finals after a cancelled or closed composer", async () => {
    const mock = mockedRecorder();
    const controller = new DictationSessions(mock.backend);
    const events: DictationEvent[] = [];
    await controller.start(1, { id: "cancelled", recognizerId: "offline-chinese" }, (event) => events.push(event));
    controller.cancelOwner(1);
    mock.emit({ type: "final", text: "不能写进别的会话" });
    expect(events).toEqual([]);
    expect(mock.commands).toEqual(["cancel"]);
  });

  it("requires an explicit recognizer, and does not start a second recording in the same window", async () => {
    const mock = mockedRecorder();
    const controller = new DictationSessions(mock.backend);
    await expect(controller.start(1, { id: "missing" }, () => undefined)).rejects.toThrow();
    await controller.start(1, { id: "existing", recognizerId: "offline-chinese" }, () => undefined);
    await expect(controller.start(1, { id: "second", recognizerId: "offline-chinese" }, () => undefined)).rejects.toThrow("听写");
    controller.cancelOwner(1);
  });
});
