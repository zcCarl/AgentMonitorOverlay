import { useEffect, useMemo, useRef, useState } from "react";
import type { StateSnapshot } from "@amo-studio/protocol";
import { relativeTime } from "../lib/status.js";
import { markParts, searchAll, searchTokens, type SearchHit } from "./search.js";

/**
 * 搜索 (stage 14), left of "+ 新任务": finds a task or a session by name, project or topic and opens it. Ctrl K from
 * anywhere puts the cursor here; ↑ ↓ choose, Enter opens, Esc clears and leaves.
 */
export function SearchBox({ state, onOpen, disabled = false }: { state: StateSnapshot | null; onOpen(hit: SearchHit): void; disabled?: boolean }) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const hits = useMemo(() => (state && open ? searchAll(state, query) : []), [state, open, query]);
  const tokens = searchTokens(query);

  useEffect(() => setActive(0), [query]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey || e.key.toLowerCase() !== "k") return;
      e.preventDefault();
      input.current?.focus();
      input.current?.select();
      setOpen(true);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // A click elsewhere closes the list.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [open]);
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (hit: SearchHit | undefined) => {
    if (!hit) return;
    onOpen(hit);
    setOpen(false);
    setQuery("");
    input.current?.blur();
  };

  return (
    <div className="search-box relative flex items-center w-65 [height:var(--ctl)] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-btn)] [background:var(--panel)] focus-within:[border-color:var(--primary)]" ref={box}>
      <svg className="search-icon flex-none [margin:0_6px_0_9px] [fill:none] [stroke:var(--text-faint)] [stroke-width:1.5] [stroke-linecap:round]" width="14" height="14" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="7" cy="7" r="4.5" />
        <path d="M10.5 10.5 14 14" />
      </svg>
      <input
        ref={input}
        className="search-input flex-1 min-w-0 h-full border-0 outline-none bg-transparent [color:var(--text)] [font-size:var(--fs-sm)] [&::-webkit-search-cancel-button]:hidden"
        type="search"
        value={query}
        disabled={disabled}
        placeholder="搜索任务或会话"
        aria-label="搜索任务或会话"
        title="搜索任务或会话（Ctrl K）"
        role="combobox"
        aria-expanded={open && hits.length > 0}
        aria-controls="search-results"
        onFocus={() => setOpen(true)}
        onChange={(e) => {
          setQuery(e.target.value);
          setOpen(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
            setActive((i) => Math.min(i + 1, Math.max(hits.length - 1, 0)));
          } else if (e.key === "ArrowUp") {
            e.preventDefault();
            setActive((i) => Math.max(i - 1, 0));
          } else if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            pick(hits[active]);
          } else if (e.key === "Escape") {
            e.preventDefault();
            if (query) setQuery("");
            else {
              setOpen(false);
              input.current?.blur();
            }
          }
        }}
        data-testid="search-input"
      />
      <kbd className="search-kbd flex-none mr-1.5 [padding:0_5px] [border:1px_solid_var(--border)] [border-radius:4px] [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[16px] [.search-box:focus-within_&]:hidden" aria-hidden="true">
        Ctrl K
      </kbd>
      {open && state && (
        <div className="search-pop absolute [top:calc(100%_+_6px)] right-0 z-40 w-105 [max-height:min(460px,70vh)] overflow-auto p-1 [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [box-shadow:0_12px_30px_var(--shadow)]" id="search-results" role="listbox" aria-label="搜索结果" data-testid="search-results">
          {!tokens.length && hits.length > 0 && <div className="search-heading [padding:6px_10px_2px] [font-size:var(--fs-cap)] [color:var(--text-faint)] font-semibold [letter-spacing:var(--ls-label)]">最近</div>}
          {hits.map((hit, i) => (
            <button
              key={`${hit.kind}:${hit.id}`}
              type="button"
              role="option"
              aria-selected={i === active}
              className={hit.archived ? "search-row w-full flex items-center gap-2.5 [padding:7px_10px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] text-left [font:inherit] cursor-pointer aria-selected:[background:var(--selected)] [&.is-archived]:[opacity:0.6] [&.is-archived[aria-selected='true']]:opacity-100 is-archived" : "search-row w-full flex items-center gap-2.5 [padding:7px_10px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] text-left [font:inherit] cursor-pointer aria-selected:[background:var(--selected)] [&.is-archived]:[opacity:0.6] [&.is-archived[aria-selected='true']]:opacity-100"}
              data-index={i}
              data-kind={hit.kind}
              onMouseEnter={() => setActive(i)}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => pick(hit)}
              data-testid="search-row"
            >
              <span className="search-kind flex-none w-8.5 [padding:1px_0] [border-radius:4px] [background:var(--chip)] [color:var(--text-dim)] text-[11px] text-center [.search-row[data-kind='task']_&]:[color:var(--primary)]">{hit.kind === "task" ? "任务" : "会话"}</span>
              <span className="search-main flex-1 min-w-0 flex flex-col gap-0.25">
                <span className="search-title [font-size:var(--fs-sm)] font-medium whitespace-nowrap overflow-hidden text-ellipsis [&_mark]:[background:var(--attention-bg)] [&_mark]:[color:inherit] [&_mark]:[border-radius:2px]">
                  {markParts(hit.title, tokens).map((p, k) => (p.hit ? <mark key={k}>{p.text}</mark> : <span key={k}>{p.text}</span>))}
                </span>
                <span className="search-where [font-size:var(--fs-cap)] [color:var(--text-faint)] whitespace-nowrap overflow-hidden text-ellipsis">
                  {[hit.kind === "session" ? hit.owner : "", hit.where].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="search-side flex-none text-[11px] [color:var(--text-faint)]">{hit.archived ? "已归档" : relativeTime(hit.updatedAt)}</span>
            </button>
          ))}
          {tokens.length > 0 && hits.length === 0 && <div className="search-empty [padding:12px_10px] [font-size:var(--fs-sm)] [color:var(--text-dim)]">没有找到「{query.trim()}」</div>}
          {!tokens.length && hits.length === 0 && <div className="search-empty [padding:12px_10px] [font-size:var(--fs-sm)] [color:var(--text-dim)]">还没有任务</div>}
        </div>
      )}
    </div>
  );
}
