import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { BackgroundOutput, SessionItem } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../../host/client.js";
import { formatDuration } from "../turns.js";
import { IconChevronDown, IconChevronRight, IconTerminal, IconX } from "../icons.js";
import { readStored, writeStored } from "../../lib/stored.js";

// Above the composer (stage 12, S12-E): the commands the agent left running in the background, and the next message
// Claude suggests after a reply.

type BackgroundItem = Extract<SessionItem, { type: "background" }>;

/** How long a finished command stays listed (until dismissed). */
const KEEP_FINISHED_MS = 10 * 60_000;
const STATE_LABEL: Record<BackgroundItem["state"], string> = { running: "运行中", completed: "已完成", failed: "失败", stopped: "已停止" };

/** Background commands to list: running ones, and ones that ended a little while ago. */
export function backgroundToShow(items: readonly SessionItem[], now: number, dismissed: ReadonlySet<string>): BackgroundItem[] {
  return items.filter(
    (i): i is BackgroundItem =>
      i.type === "background" && !dismissed.has(i.id) && (i.state === "running" || (!!i.endedAt && now - Date.parse(i.endedAt) < KEEP_FINISHED_MS)),
  );
}

export function BackgroundTasks({ link, sessionId, items, readOnly, onError }: { link: HostLink; sessionId: string; items: readonly SessionItem[]; readOnly: boolean; onError(text: string): void }) {
  const [now, setNow] = useState(Date.now);
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => setDismissed(new Set()), [sessionId]);
  const list = useMemo(() => backgroundToShow(items, now, dismissed), [items, now, dismissed]);
  const running = list.some((b) => b.state === "running");
  useEffect(() => {
    if (!list.length) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [list.length]);
  const [folded, setFolded] = useState(readFolded);
  if (!list.length) return null;
  const runningCount = list.filter((b) => b.state === "running").length;
  const endedCount = list.length - runningCount;
  const toggle = () =>
    setFolded((v) => {
      writeStored(FOLD_KEY, v ? "0" : "1");
      return !v;
    });
  return (
    <div className={`bg-tasks w-full [max-width:var(--chat-width)] flex flex-col gap-0.5 [padding:6px_10px] [border:1px_solid_var(--chat-hairline)] [border-radius:var(--r-l)] [background:var(--chat-panel)]${folded ? " folded" : ""}`} data-testid="background-tasks" aria-label="后台运行">
      <button type="button" className="bg-tasks-head flex items-center gap-1.5 w-full m-0 p-0 border-0 [background:none] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12px] [color:var(--chat-dim)] text-left cursor-pointer hover:[color:var(--chat-dim-hover)]" aria-expanded={!folded} title={folded ? "展开后台运行" : "折叠后台运行"} onClick={toggle} data-testid="background-tasks-toggle">
        <span className="bg-tasks-chevron inline-flex flex-none [color:var(--chat-caption)]" aria-hidden="true">{folded ? <IconChevronRight /> : <IconChevronDown />}</span>
        <IconTerminal />
        <span>后台运行</span>
        {running && !folded && <span className="bg-tasks-count [padding:0_6px] [border-radius:999px] [background:var(--chat-hover)] text-[11px] leading-[17px] tabular-nums">{runningCount}</span>}
        {folded && (
          <span className="bg-tasks-summary min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [color:var(--chat-caption)] tabular-nums">
            {[runningCount ? `${runningCount} 个在跑` : "", endedCount ? `${endedCount} 个已结束` : ""].filter(Boolean).join(" · ")}
          </span>
        )}
      </button>
      {!folded && (
        <div className="bg-tasks-list flex flex-col gap-0.5 [max-height:min(34vh,300px)] overflow-y-auto">
          {list.map((b) => (
            <BackgroundRow
              key={b.id}
              link={link}
              sessionId={sessionId}
              item={b}
              now={now}
              readOnly={readOnly}
              onError={onError}
              onDismiss={() => setDismissed((cur) => new Set(cur).add(b.id))}
            />
          ))}
        </div>
      )}
    </div>
  );
}

// 2026-11-02 问题 #12: with many background commands the list covered the conversation; it folds to one line now,
// remembered for every session (the person folds it because it is in the way, not for one session).
const FOLD_KEY = "amo.backgroundTasksFolded";
const readFolded = (): boolean => readStored(FOLD_KEY) === "1";

function BackgroundRow({
  link,
  sessionId,
  item,
  now,
  readOnly,
  onError,
  onDismiss,
}: {
  link: HostLink;
  sessionId: string;
  item: BackgroundItem;
  now: number;
  readOnly: boolean;
  onError(text: string): void;
  onDismiss(): void;
}) {
  const [open, setOpen] = useState(false);
  const [stopping, setStopping] = useState(false);
  const running = item.state === "running";
  const ended = item.endedAt ? Date.parse(item.endedAt) : now;
  const elapsed = formatDuration(Math.max(1000, ended - Date.parse(item.startedAt)));
  async function stop() {
    setStopping(true);
    try {
      await call(link, "POST /api/sessions/:id/background/:taskId/stop", { id: sessionId, taskId: item.taskId });
    } catch (err) {
      onError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setStopping(false);
    }
  }
  return (
    <div className="bg-task flex flex-col min-w-0" data-testid="background-task" data-state={item.state}>
      <div className="bg-task-row flex items-center gap-2 min-w-0 h-6.5 [&_.link-btn]:flex-none [&_.link-btn]:whitespace-nowrap [&_.link-btn.danger]:[color:var(--chat-error)] [&_.icon-btn.small]:w-5.5 [&_.icon-btn.small]:h-5.5">
        <span className={`bg-dot flex-none w-1.5 h-1.5 [border-radius:50%] [background:var(--chat-caption)] [&.running]:[background:var(--chat-success)] [&.running]:[animation:bg-pulse_1.6s_ease-in-out_infinite] [&:not(amo-x)]:[&.failed]:[background:var(--chat-error)] [&:not(amo-x)]:[&.stopped]:[background:var(--chat-warn)] ${item.state}`} aria-hidden="true" />
        <code className="bg-task-cmd min-w-0 flex-auto overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-code)] text-[12px] [color:var(--chat-label)]" title={item.command}>
          {item.command}
        </code>
        <span className="bg-task-meta flex-none text-[12px] [color:var(--chat-caption)] tabular-nums">
          {running ? elapsed : `${STATE_LABEL[item.state]} · ${elapsed}`}
        </span>
        <button type="button" className="link-btn small" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          {open ? "收起输出" : "输出"}
        </button>
        {running && !readOnly && (
          <button type="button" className="link-btn small danger" disabled={stopping} onClick={() => void stop()}>
            {stopping ? "停止中…" : "停止"}
          </button>
        )}
        {!running && (
          <button type="button" className="icon-btn small" aria-label="不再显示" title="不再显示" onClick={onDismiss}>
            <IconX />
          </button>
        )}
      </div>
      {item.summary && !running && <div className="bg-task-summary ml-3.5 text-[12px] [color:var(--chat-dim)]">{item.summary}</div>}
      {open && <BackgroundOutputView link={link} sessionId={sessionId} taskId={item.taskId} running={running} />}
    </div>
  );
}

/** The tail of the command's output, read again every two seconds while it runs. */
function BackgroundOutputView({ link, sessionId, taskId, running }: { link: HostLink; sessionId: string; taskId: string; running: boolean }) {
  const [out, setOut] = useState<BackgroundOutput | null>(null);
  const pre = useRef<HTMLPreElement>(null);
  useEffect(() => {
    let live = true;
    const read = () =>
      call(link, "GET /api/sessions/:id/background/:taskId/output", { id: sessionId, taskId })
        .then((r) => live && setOut(r))
        .catch(() => live && setOut({ text: "", truncated: false, missing: true }));
    void read();
    const t = running ? setInterval(() => void read(), 2000) : null;
    return () => {
      live = false;
      if (t) clearInterval(t);
    };
  }, [link, sessionId, taskId, running]);
  useLayoutEffect(() => {
    if (pre.current) pre.current.scrollTop = pre.current.scrollHeight;
  }, [out?.text]);
  if (!out) return <div className="bg-task-out [margin:2px_0_4px_14px] [padding:8px_10px] max-h-33 overflow-auto [border-radius:var(--r-s)] [background:var(--chat-code-bg)] [font-family:var(--font-code)] text-[11.5px] leading-[18px] [color:var(--chat-dim-hover)] whitespace-pre-wrap break-all [&.empty]:[font-family:inherit] [&.empty]:[color:var(--chat-caption)] empty">读取中…</div>;
  if (out.missing || !out.text.trim()) return <div className="bg-task-out [margin:2px_0_4px_14px] [padding:8px_10px] max-h-33 overflow-auto [border-radius:var(--r-s)] [background:var(--chat-code-bg)] [font-family:var(--font-code)] text-[11.5px] leading-[18px] [color:var(--chat-dim-hover)] whitespace-pre-wrap break-all [&.empty]:[font-family:inherit] [&.empty]:[color:var(--chat-caption)] empty">（还没有输出）</div>;
  return (
    <pre className="bg-task-out [margin:2px_0_4px_14px] [padding:8px_10px] max-h-33 overflow-auto [border-radius:var(--r-s)] [background:var(--chat-code-bg)] [font-family:var(--font-code)] text-[11.5px] leading-[18px] [color:var(--chat-dim-hover)] whitespace-pre-wrap break-all [&.empty]:[font-family:inherit] [&.empty]:[color:var(--chat-caption)]" ref={pre} data-testid="background-output">
      {out.truncated ? "…\n" : ""}
      {out.text.replace(/\r\n/g, "\n").replace(/\n$/, "")}
    </pre>
  );
}

/** The suggestion after the latest reply, while nothing has come after it. */
export function latestSuggestion(items: readonly SessionItem[]): string | null {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.type === "turn" || it.type === "background") continue;
    return it.type === "suggestion" ? it.text : null;
  }
  return null;
}

export function SuggestionChips({ text, onPick }: { text: string; onPick(text: string): void }) {
  return (
    <div className="suggestions w-full [max-width:var(--chat-width)] flex items-center gap-2 min-w-0" data-testid="suggestions" aria-label="建议的下一句">
      <span className="suggestions-label flex-none text-[11.5px] [color:var(--chat-caption)]">建议</span>
      <button type="button" className="suggestion-chip min-w-0 max-w-full h-7 [padding:0_12px] overflow-hidden text-ellipsis whitespace-nowrap [border:1px_solid_var(--chat-input-border)] [border-radius:999px] [background:var(--chat-input-bg)] [color:var(--chat-dim-hover)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12.5px] cursor-pointer hover:[color:var(--chat-label)] hover:[border-color:color-mix(in_srgb,var(--chat-brand)_45%,var(--chat-input-border))]" title="填进输入框（可以先改再发）" onClick={() => onPick(text)}>
        {text}
      </button>
    </div>
  );
}
