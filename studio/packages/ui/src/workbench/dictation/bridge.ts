export interface DictationRecognizer {
  id: string;
  locale: string;
  name: string;
}

export type DictationEvent =
  | { id: string; type: "partial" | "final"; text: string }
  | { id: string; type: "cancelled" }
  | { id: string; type: "error"; error: string };

export interface DictationBridge {
  list(): Promise<DictationRecognizer[]>;
  start(request: { id: string; recognizerId: string }): Promise<void>;
  stop(id: string): Promise<void>;
  cancel(id: string): Promise<void>;
  onEvent(listener: (event: DictationEvent) => void): () => void;
}

export function workbenchDictation(): DictationBridge | undefined {
  const api = window.amo as (typeof window.amo & { workbenchDictation?: DictationBridge });
  return api?.workbenchDictation;
}
