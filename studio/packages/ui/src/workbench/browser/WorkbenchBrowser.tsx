import { useEffect, useRef, useState, type FormEvent } from "react";
import { browserBridge, type BrowserInspection, type BrowserRequest, type BrowserState } from "./bridge.js";
import { formatBrowserInspection } from "./quote.js";
import { useBrowserBounds } from "./useBrowserBounds.js";
import "./browser.css";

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
    <section className="workbench-browser" aria-label="网页浏览器">
      <form className="workbench-browser-controls" onSubmit={submit}>
        <button type="button" className="workbench-browser-icon" aria-label="后退网页" title="后退" disabled={!state?.canBack} onClick={() => act("back")}>←</button>
        <button type="button" className="workbench-browser-icon" aria-label="前进网页" title="前进" disabled={!state?.canForward} onClick={() => act("forward")}>→</button>
        <button type="button" className="workbench-browser-icon" aria-label={state?.loading ? "停止加载网页" : "重新加载网页"} title={state?.loading ? "停止" : "重新加载"} disabled={!state?.url} onClick={() => act(state?.loading ? "stop" : "reload")}>{state?.loading ? "×" : "↻"}</button>
        <input ref={addressInput} className="workbench-browser-address" autoCapitalize="off" autoComplete="off" spellCheck={false} aria-label="网页地址" placeholder="输入网址" value={address} disabled={!bridge} onFocus={() => { editing.current = true; }} onBlur={() => { editing.current = false; }} onChange={(event) => setAddress(event.target.value)} />
        <button type="button" className="workbench-browser-inspect" aria-pressed={state?.inspecting === true} disabled={!state?.url || !!state.error || state.loading} onClick={() => act(state?.inspecting ? "cancel-inspect" : "inspect")}>
          {state?.inspecting ? "取消检视" : "检视元素"}
        </button>
        <button type="button" className="workbench-browser-icon" aria-label="在外部浏览器打开网页" title="在外部浏览器打开" disabled={!state?.url} onClick={openExternal}>↗</button>
      </form>
      {state?.inspecting && <p className="workbench-browser-notice" role="status">点选网页上的元素。按 Esc 取消。</p>}
      {notice && <div className="workbench-browser-notice" role={message?.error ? "alert" : "status"}>
        <span>{notice}</span>
        {!message && state?.pendingUrl && <button type="button" className="btn-ghost small" onClick={() => navigate(state.pendingUrl!)}>在这里打开</button>}
      </div>}
      {inspection && (
        <section className="workbench-browser-inspection" aria-label="已选网页元素">
          <div className="workbench-browser-selection">
            <code title={inspection.selector}>{inspection.selector}</code>
            <span>{inspection.width} × {inspection.height}</span>
            <button type="button" className="btn-ghost small" onClick={() => void copy(inspection)}>复制引用</button>
            {onQuote && <button type="button" className="btn-primary small" onClick={() => onQuote(formatBrowserInspection(inspection))}>引用到会话</button>}
            <button type="button" className="workbench-browser-icon" aria-label="关闭元素引用" onClick={() => setInspection(undefined)}>×</button>
          </div>
          <details>
            <summary>预览 HTML 和样式</summary>
            <pre>{formatBrowserInspection(inspection)}</pre>
          </details>
        </section>
      )}
      <div ref={viewport} className="workbench-browser-viewport">
        {!bridge ? <p>在 AMO 桌面版中打开浏览器面板。</p> : state?.error ? <p role="alert">{state.error}</p> : !state?.url ? <p>输入网址后按 Enter 打开。</p> : state.loading ? <p role="status">正在加载网页…</p> : null}
      </div>
    </section>
  );
}
