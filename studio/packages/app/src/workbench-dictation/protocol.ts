export interface DictationRecognizer {
  id: string;
  locale: string;
  name: string;
}

export type DictationEvent =
  | { id: string; type: "partial" | "final"; text: string }
  | { id: string; type: "cancelled" }
  | { id: string; type: "error"; error: string };

export const MAX_DICTATION_TEXT = 4096;

export function dictationId(value: unknown): string {
  if (typeof value !== "string" || !/^[\w-]{1,80}$/.test(value)) throw new Error("听写标识无效。");
  return value;
}

export function dictationStart(value: unknown): { id: string; recognizerId: string } {
  if (!value || typeof value !== "object") throw new Error("听写参数无效。");
  const { id, recognizerId } = value as Record<string, unknown>;
  if (typeof recognizerId !== "string" || !/^[\w.:\-]{1,100}$/.test(recognizerId)) throw new Error("请选择已安装的语音识别语言。");
  return { id: dictationId(id), recognizerId };
}

export function boundedSpeech(text: string): string {
  const clipped = text.slice(0, MAX_DICTATION_TEXT).replace(/[\r\n\0]+/g, " ").trim();
  return /[\ud800-\udbff]$/.test(clipped) ? clipped.slice(0, -1) : clipped;
}
