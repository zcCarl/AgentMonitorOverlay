import { useEffect, useRef, useState, type FormEvent } from "react";
import { browserBridge, type BrowserInspection, type BrowserRequest, type BrowserState } from "./bridge.js";
import { formatBrowserInspection } from "./quote.js";
import { useBrowserBounds } from "./useBrowserBounds.js";

export { closeWorkbenchBrowser } from "./bridge.js";

interface BrowserProps {
  id: string;
  visible?: boolean;
  initialUrl?: string;
  onUrlChange?(url: string): void;
  onQuote?(content: string): void;
}

export function WorkbenchBrowser({ id, visible = true, initialUrl, onUrlChange, onQuote }: BrowserProps) {
  const bridge = browserBridge();
  const initial = useRef(initialUrl);
  const urlChange = useRef(onUrlChange);
  urlChange.current = onUrlChange;
  const lastUrl = useRef("");
  const editing = useRef(false);
  const viewport = useRef<HTMLDivElement>(null);
  const addressInput = useRef<HTMLInputElement>(null);
  const [state, setState] = useState<BrowserState>();
  const [address, setAddress] = useState(initialUrl ?? "");
  const [message, setMessage] = useState<{ error: boolean; text: string }>();
  const [inspection, setInspection] = useState<BrowserInspection>();

  const applyState = (next: BrowserState) => {
    setState(next);
    if (!editing.current) setAddress(next.url);
    if (lastUrl.current !== next.url) {
      lastUrl.current = next.url;
      urlChange.current?.(next.url);
    }
  };

  useEffect(() => {
    if (!bridge || !visible) return;
    let mounted = true;
    const unsubscribe = bridge.onState((next) => {
      if (next.id === id) applyState(next);
    });
    const url = initial.current;
    void bridge.request({ id, action: "open", ...(url ? { url } : {}) }).then((reply) => {
      if (!mounted) return;
      if (!reply.ok) setMessage({ error: true, text: reply.error });
      else if (reply.state) applyState(reply.state);
    }).catch(() => {
      if (mounted) setMessage({ error: true, text: "无法打开浏览器面板。" });
    });
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, [bridge, id, visible]);

  useBrowserBounds(bridge, id, viewport, visible && state !== undefined);

  const request = async (command: BrowserRequest) => {
    if (!bridge) return;
    setMessage(undefined);
    try {
      const reply = await bridge.request(command);
      if (!reply.ok) {
        setMessage({ error: true, text: reply.error });
        return;
      }
      if (reply.state) applyState(reply.state);
      if (reply.inspection) setInspection(reply.inspection);
    } catch {
      setMessage({ error: true, text: "浏览器没有响应，请重试。" });
    }
  };
  const act = (action: "back" | "forward" | "reload" | "stop" | "inspect" | "cancel-inspect") => void request({ id, action });
  const navigate = (url: string) => {
    editing.current = false;
    addressInput.current?.blur();
    setInspection(undefined);
    void request({ id, action: "navigate", url });
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (address.trim()) navigate(address);
  };
  const copy = async (value: BrowserInspection) => {
    try {
      if (window.amo?.copyText) await window.amo.copyText(formatBrowserInspection(value));
      else await navigator.clipboard.writeText(formatBrowserInspection(value));
      setMessage({ error: false, text: "已复制元素引用。" });
    } catch {
      setMessage({ error: true, text: "未能复制元素引用。" });
    }
  };

  const openExternal = () => {
    if (!state?.url || !window.amo?.openExternal) return;
    void window.amo.openExternal(state.url).catch(() => {
      setMessage({ error: true, text: "无法在外部浏览器打开。" });
    });
  };

  const notice = message?.text ?? state?.notice;
  return (
    <section className="workbench-browser flex-1 w-full min-w-0 min-h-0 flex flex-col [background:var(--wb-surface,var(--panel))] [color:var(--text)]" aria-label="网页浏览器">
      <form className="workbench-browser-controls flex flex-none items-center gap-1.25 min-h-9.5 [padding:4px_8px] [border-bottom:1px_solid_var(--border)] [background:var(--wb-chrome,var(--bg-header))] [&_button]:min-h-6.5 [&_button]:[border:1px_solid_transparent] [&_button]:[border-radius:5px] [&_button]:bg-transparent [&_button]:[color:var(--text-dim)] [&_button]:cursor-pointer [&_button:disabled]:[opacity:.4] [&_button:disabled]:cursor-default [&_button:hover:not(:disabled)]:[background:var(--chip)] [&_button:hover:not(:disabled)]:[color:var(--text)] [&_button[aria-pressed='true']]:[background:var(--chip)] [&_button[aria-pressed='true']]:[color:var(--text)] [&_button:focus-visible]:[outline:2px_solid_var(--accent)] [&_button:focus-visible]:[outline-offset:-1px]" onSubmit={submit}>
        <button type="button" className="workbench-browser-icon min-h-6.5 [border:1px_solid_transparent] [border-radius:5px] bg-transparent [color:var(--text-dim)] cursor-pointer w-6.5 flex-none text-[17px] [line-height:1] p-0.5 hover:[background:var(--chip)] hover:[color:var(--text)] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:[outline-offset:-1px]" aria-label="后退网页" title="后退" disabled={!state?.canBack} onClick={() => act("back")}>←</button>
        <button type="button" className="workbench-browser-icon min-h-6.5 [border:1px_solid_transparent] [border-radius:5px] bg-transparent [color:var(--text-dim)] cursor-pointer w-6.5 flex-none text-[17px] [line-height:1] p-0.5 hover:[background:var(--chip)] hover:[color:var(--text)] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:[outline-offset:-1px]" aria-label="前进网页" title="前进" disabled={!state?.canForward} onClick={() => act("forward")}>→</button>
        <button type="button" className="workbench-browser-icon min-h-6.5 [border:1px_solid_transparent] [border-radius:5px] bg-transparent [color:var(--text-dim)] cursor-pointer w-6.5 flex-none text-[17px] [line-height:1] p-0.5 hover:[background:var(--chip)] hover:[color:var(--text)] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:[outline-offset:-1px]" aria-label={state?.loading ? "停止加载网页" : "重新加载网页"} title={state?.loading ? "停止" : "重新加载"} disabled={!state?.url} onClick={() => act(state?.loading ? "stop" : "reload")}>{state?.loading ? "×" : "↻"}</button>
        <input ref={addressInput} className="workbench-browser-address focus-visible:[outline:2px_solid_var(--accent)] focus-visible:[outline-offset:-1px] w-0 flex-1 min-w-7.5 h-6.5 [padding:0_8px] [border:1px_solid_var(--border)] [border-radius:5px] [background:var(--wb-surface,var(--panel))] [color:inherit] [font:inherit]" autoCapitalize="off" autoComplete="off" spellCheck={false} aria-label="网页地址" placeholder="输入网址" value={address} disabled={!bridge} onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }} onChange={(event) => setAddress(event.target.value)} />
        <button type="button" className="workbench-browser-inspect flex-none [padding:2px_7px] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px]" aria-pressed={state?.inspecting === true} disabled={!state?.url || !!state.error || state.loading} onClick={() => act(state?.inspecting ? "cancel-inspect" : "inspect")}>
          {state?.inspecting ? "取消检视" : "检视元素"}
        </button>
        <button type="button" className="workbench-browser-icon min-h-6.5 [border:1px_solid_transparent] [border-radius:5px] bg-transparent [color:var(--text-dim)] cursor-pointer w-6.5 flex-none text-[17px] [line-height:1] p-0.5 hover:[background:var(--chip)] hover:[color:var(--text)] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:[outline-offset:-1px]" aria-label="在外部浏览器打开网页" title="在外部浏览器打开" disabled={!state?.url} onClick={openExternal}>↗</button>
      </form>
      {state?.inspecting && <p className="workbench-browser-notice m-0 flex-none [padding:4px_10px] [border-bottom:1px_solid_var(--border)] flex items-center gap-1.5 [color:var(--text-dim)]" role="status">点选网页上的元素。按 Esc 取消。</p>}
      {notice && <div className="workbench-browser-notice m-0 flex-none [padding:4px_10px] [border-bottom:1px_solid_var(--border)] flex items-center gap-1.5 [color:var(--text-dim)]" role={message?.error ? "alert" : "status"}>
        <span>{notice}</span>
        {!message && state?.pendingUrl && <button type="button" className="btn-ghost small" onClick={() => navigate(state.pendingUrl!)}>在这里打开</button>}
      </div>}
      {inspection && (
        <section className="workbench-browser-inspection [max-height:42%] overflow-auto flex-none [border-bottom:1px_solid_var(--border)] [padding:4px_10px_6px] [color:var(--text-dim)] [&_summary]:cursor-pointer [&_pre]:[margin:5px_0_0] [&_pre]:whitespace-pre-wrap [&_pre]:wrap-anywhere" aria-label="已选网页元素">
          <div className="workbench-browser-selection flex items-center flex-wrap [gap:4px_8px] [&_code]:[flex:1_1_80px] [&_code]:min-w-0 [&_code]:overflow-hidden [&_code]:[color:var(--text)] [&_code]:text-ellipsis [&_code]:whitespace-nowrap">
            <code title={inspection.selector}>{inspection.selector}</code>
            <span>{inspection.width} × {inspection.height}</span>
            <button type="button" className="btn-ghost small" onClick={() => void copy(inspection)}>复制引用</button>
            {onQuote && <button type="button" className="btn-primary small" onClick={() => onQuote(formatBrowserInspection(inspection))}>引用到会话</button>}
            <button type="button" className="workbench-browser-icon min-h-6.5 [border:1px_solid_transparent] [border-radius:5px] bg-transparent [color:var(--text-dim)] cursor-pointer w-6.5 flex-none text-[17px] [line-height:1] p-0.5 hover:[background:var(--chip)] hover:[color:var(--text)] focus-visible:[outline:2px_solid_var(--accent)] focus-visible:[outline-offset:-1px]" aria-label="关闭元素引用" onClick={() => setInspection(undefined)}>×</button>
          </div>
          <details>
            <summary>预览 HTML 和样式</summary>
            <pre>{formatBrowserInspection(inspection)}</pre>
          </details>
        </section>
      )}
      <div ref={viewport} className="workbench-browser-viewport flex-1 min-h-0 overflow-hidden grid [place-items:center] text-center [color:var(--text-dim)] [margin:0_4px_4px] [&_p]:m-2 [&_p]:pointer-events-none">
        {!bridge ? <p>在 AMO 桌面版中打开浏览器面板。</p> : state?.error ? <p role="alert">{state.error}</p> : !state?.url ? <p>输入网址后按 Enter 打开。</p> : state.loading ? <p role="status">正在加载网页…</p> : null}
      </div>
    </section>
  );
}
