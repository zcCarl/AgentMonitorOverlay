import { boundedSpeech, dictationId, dictationStart, type DictationEvent, type DictationRecognizer } from "./protocol.js";

export type WorkerEvent =
  | { type: "partial" | "final"; text: string }
  | { type: "error"; error: string };

export interface DictationRecording {
  ready: Promise<void>;
  stop(): void;
  cancel(): void;
}

export interface DictationBackend {
  list(): Promise<DictationRecognizer[]>;
  record(recognizerId: string, emit: (event: WorkerEvent) => void): DictationRecording;
}

interface Active {
  id: string;
  send: (event: DictationEvent) => void;
  worker?: DictationRecording;
  stopping: boolean;
}

export class DictationSessions {
  private readonly active = new Map<number, Active>();

  constructor(private readonly backend: DictationBackend) {}

  list(): Promise<DictationRecognizer[]> {
    return this.backend.list();
  }

  async start(owner: number, input: unknown, send: (event: DictationEvent) => void): Promise<void> {
    const { id, recognizerId } = dictationStart(input);
    if (this.active.has(owner)) throw new Error("这个窗口已有正在进行的听写。");
    const current: Active = { id, send, stopping: false };
    this.active.set(owner, current);
    try {
      current.worker = this.backend.record(recognizerId, (event) => {
        if (this.active.get(owner) !== current) return;
        if (event.type === "error") {
          this.active.delete(owner);
          send({ id, type: "error", error: event.error.slice(0, 300) });
        } else if (event.type === "final") {
          this.active.delete(owner);
          send({ id, type: "final", text: boundedSpeech(event.text) });
        } else if (!current.stopping) {
          send({ id, type: "partial", text: boundedSpeech(event.text) });
        }
      });
      await current.worker.ready;
    } catch (error) {
      if (this.active.get(owner) === current) this.active.delete(owner);
      current.worker?.cancel();
      throw error;
    }
  }

  stop(owner: number, value: unknown): void {
    const id = dictationId(value);
    const current = this.active.get(owner);
    if (current?.id !== id || current.stopping) return;
    current.stopping = true;
    current.worker?.stop();
  }

  cancel(owner: number, value: unknown): void {
    if (this.active.get(owner)?.id === dictationId(value)) this.cancelOwner(owner);
  }

  cancelOwner(owner: number, notify = false): void {
    const current = this.active.get(owner);
    if (!current) return;
    this.active.delete(owner);
    current.worker?.cancel();
    if (notify) current.send({ id: current.id, type: "cancelled" });
  }
}
