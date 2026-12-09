import { Mic, Square } from "lucide-react";
import { useId, useLayoutEffect, useRef, useState } from "react";
import { workbenchDictation, type DictationRecognizer } from "./bridge.js";

type Phase = "idle" | "loading" | "picker" | "starting" | "recording" | "stopping";

function speechError(error: unknown): string {
  if (!(error instanceof Error)) return "无法打开本机听写。";
  return error.message.replace(/^Error invoking remote method '[^']+': Error: /, "");
}

function preferredLocale(list: readonly DictationRecognizer[]): string {
  const language = navigator.language.toLowerCase();
  const family = language.split("-")[0];
  return (list.find(({ locale }) => locale.toLowerCase() === language)
    ?? list.find(({ locale }) => locale.toLowerCase().split("-")[0] === family)
    ?? list[0])?.id ?? "";
}

export function WorkbenchDictation({ onText, disabled = false }: { onText(text: string): void; disabled?: boolean }) {
  const bridge = workbenchDictation();
  const [phase, setPhase] = useState<Phase>("idle");
  const [recognizers, setRecognizers] = useState<DictationRecognizer[]>([]);
  const [selected, setSelected] = useState("");
  const [heard, setHeard] = useState("");
  const [notice, setNotice] = useState("");
  const owner = useRef<string | undefined>(undefined);
  const generation = useRef(0);
  const currentSink = useRef(onText);
  const available = useRef(!disabled);
  const anchor = useRef<HTMLButtonElement>(null);
  const languagePickerId = useId();

  useLayoutEffect(() => { currentSink.current = onText; }, [onText]);

  useLayoutEffect(() => {
    available.current = !disabled;
    if (disabled) {
      setPhase("idle");
      setHeard("");
      setNotice("");
    }
    if (!bridge || disabled) return;
    const unsubscribe = bridge.onEvent((event) => {
      if (!available.current || event.id !== owner.current) return;
      if (event.type === "partial") {
        setHeard(event.text);
      } else {
        owner.current = undefined;
        setPhase("idle");
        setHeard("");
        if (event.type === "error") setNotice(event.error);
        else if (event.type === "cancelled") setNotice("");
        else if (event.text.trim()) {
          setNotice("");
          currentSink.current(event.text);
        } else {
          setNotice("没有识别到文字。");
        }
      }
    });
    return () => {
      available.current = false;
      generation.current++;
      unsubscribe();
      const id = owner.current;
      owner.current = undefined;
      if (id) void bridge.cancel(id).catch(() => undefined);
    };
  }, [bridge, disabled]);

  const choose = () => {
    if (!bridge || disabled) return;
    const turn = ++generation.current;
    setNotice("");
    setPhase("loading");
    void bridge.list().then((list) => {
      if (turn !== generation.current || !available.current) return;
      if (!list.length) {
        setNotice("未安装本地语音识别语言。请在 Windows 语言设置中安装相应的语音包。");
        setPhase("idle");
        return;
      }
      setRecognizers(list);
      setSelected(preferredLocale(list));
      setPhase("picker");
    }, (error: unknown) => {
      if (turn !== generation.current || !available.current) return;
      setNotice(speechError(error));
      setPhase("idle");
    });
  };

  const start = () => {
    if (!bridge || disabled || !selected || owner.current) return;
    const id = crypto.randomUUID();
    owner.current = id;
    setPhase("starting");
    setNotice("");
    setHeard("");
    void bridge.start({ id, recognizerId: selected }).then(() => {
      if (owner.current === id && available.current) setPhase("recording");
    }, (error: unknown) => {
      if (owner.current !== id || !available.current) return;
      owner.current = undefined;
      setPhase("idle");
      setNotice(speechError(error));
    });
  };

  const stop = () => {
    const id = owner.current;
    if (!bridge || !id || phase !== "recording") return;
    setPhase("stopping");
    void bridge.stop(id).catch((error: unknown) => {
      if (owner.current !== id) return;
      owner.current = undefined;
      void bridge.cancel(id).catch(() => undefined);
      setPhase("idle");
      setNotice(speechError(error));
    });
  };

  const cancel = () => {
    generation.current++;
    const id = owner.current;
    owner.current = undefined;
    setHeard("");
    setNotice("");
    setPhase("idle");
    if (id) void bridge?.cancel(id).catch(() => undefined);
    anchor.current?.focus();
  };

  if (!bridge || disabled) return null;
  const active = phase === "starting" || phase === "recording" || phase === "stopping";
  return (
    <div className="workbench-dictation [.wb-tab-panel_.chat-bar_>_&]:[order:8] relative flex-none inline-flex" onKeyDown={(event) => {
      if (event.key === "Escape" && (phase !== "idle" || notice)) {
        event.stopPropagation();
        cancel();
      }
    }}>
      <button ref={anchor} type="button" className="workbench-dictation-trigger grid [place-items:center] w-7 h-7 p-0 [border:1px_solid_transparent] [border-radius:6px] bg-transparent [color:var(--text-dim)] cursor-pointer [&_svg]:w-4.25 [&_svg]:h-4.25 [&:not(:disabled):hover]:[color:var(--text)] [&:not(:disabled):hover]:[background:var(--chip)] data-[state=recording]:[color:var(--attention,#c48158)] data-[state=recording]:[border-color:var(--attention,#c48158)]" aria-label={active ? "停止听写" : "语音输入"} title={active ? "停止听写" : "本地语音输入"} aria-expanded={phase !== "idle"} data-state={phase}
        onClick={active ? stop : phase === "idle" ? choose : cancel}
        disabled={phase === "starting" || phase === "stopping"}>
        {active ? (
          <Square size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" />
        ) : (
          <Mic size={16} strokeWidth={1.75} aria-hidden="true" />
        )}
      </button>
      {phase !== "idle" || notice ? (
        <div className="workbench-dictation-panel absolute z-12 [bottom:calc(100%_+_9px)] right-0 [width:min(275px,calc(100vw_-_28px))] flex gap-2 flex-col p-2.75 [border:1px_solid_var(--border)] [border-radius:8px] [color:var(--text)] [background:var(--panel)] [box-shadow:0_8px_20px_#0003] text-[12px] [line-height:1.45] [&_.field]:min-w-0" aria-label="本地语音输入">
          {phase === "picker" ? (
            <>
              <label htmlFor={languagePickerId}>听写语言</label>
              <select id={languagePickerId} className="field" value={selected} onChange={(event) => setSelected(event.target.value)}>
                {recognizers.map((recognizer) => <option key={recognizer.id} value={recognizer.id}>{recognizer.name} · {recognizer.locale}</option>)}
              </select>
              <div className="workbench-dictation-actions flex justify-end gap-1.5">
                <button type="button" className="btn-ghost small" onClick={cancel}>取消</button>
                <button type="button" className="btn-primary small" disabled={!selected} onClick={start}>开始听写</button>
              </div>
            </>
          ) : phase === "loading" ? (
            <span role="status">正在查找本地识别语言…</span>
          ) : active ? (
            <>
              <span role="status">{phase === "starting" ? "正在打开麦克风…" : phase === "stopping" ? "正在结束听写…" : "正在听写"}</span>
              {heard && <div className="workbench-dictation-preview max-h-23.75 overflow-auto p-1.5 [border-radius:5px] [color:var(--text-dim)] [background:var(--chip)] whitespace-pre-wrap wrap-anywhere">{heard}</div>}
              <div className="workbench-dictation-actions flex justify-end gap-1.5">
                <button type="button" className="btn-ghost small" onClick={cancel}>取消听写</button>
                {phase === "recording" && <button type="button" className="btn-primary small" onClick={stop}>停止并写入</button>}
              </div>
            </>
          ) : (
            <>
              <span role="status">{notice}</span>
              <div className="workbench-dictation-actions flex justify-end gap-1.5"><button type="button" className="btn-ghost small" onClick={cancel}>关闭</button></div>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
