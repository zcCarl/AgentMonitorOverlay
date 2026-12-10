import { useContext, useEffect, useState } from "react";
import type { MessageImage, ModelProfile, SessionItem } from "@amo-studio/protocol";
import { call, HostApiError } from "../../host/client.js";
import { Markdown } from "../../lib/markdown.js";
import { showToast } from "../../lib/toast.js";
import { rawFileUrl } from "../../lib/openin.js";
import { AttachLink, Lightbox } from "../../attach/MessageAttachments.js";
import { IconChevronDown, IconChevronUp, IconTerminal } from "../icons.js";
import { formatDuration, formatTokens } from "../turns.js";
import { LINE, stateDot } from "../look.js";

// Rows for what the CLIs report besides replies and tool calls (stage 12, S12-E): a compaction, the output of a
// command that ran without the model, a notice (with how often it came), and images a tool showed.

type CompactionItem = Extract<SessionItem, { type: "compaction" }>;
type CommandItem = Extract<SessionItem, { type: "command" }>;
type NoticeItem = Extract<SessionItem, { type: "notice" }>;

/** "上下文已压缩（之前约 12k tok）", or the compaction still running, or why it failed. */
export function compactionLabel(item: CompactionItem): string {
  if (item.state === "running") return "正在压缩上下文…";
  if (item.state === "failed") return `上下文压缩失败${item.error ? `：${item.error}` : ""}`;
  const before = item.beforeTokens ? `（之前约 ${formatTokens(item.beforeTokens)} tok）` : "";
  return item.trigger === "auto" ? `上下文快满了，已自动压缩${before}` : `上下文已压缩${before}`;
}

export function CompactionRow({ item }: { item: CompactionItem }) {
  return (
    <div className={`msg-compaction flex items-center gap-2.5 [margin:6px_0] text-[12px] [color:var(--chat-caption)] [&.failed]:[color:var(--chat-warn)] ${item.state}`} data-testid="compaction" data-state={item.state} role={item.state === "failed" ? "alert" : undefined}>
      <span className="msg-compaction-rule flex-1 h-0.25 [background:var(--chat-hairline)]" aria-hidden="true" />
      <span className={`msg-compaction-text flex-none [max-width:80%] overflow-hidden text-ellipsis whitespace-nowrap tabular-nums${item.state === "running" ? " shimmer" : ""}`}>{compactionLabel(item)}</span>
      <span className="msg-compaction-rule flex-1 h-0.25 [background:var(--chat-hairline)]" aria-hidden="true" />
    </div>
  );
}

type ModelSwitchItem = Extract<SessionItem, { type: "model_switch" }>;
type HandoffItem = Extract<SessionItem, { type: "handoff" }>;
const runtimeLabel = (runtime?: string) => runtime === "claude" ? "Claude" : runtime === "codex" ? "Codex" : runtime === "dsh" ? "DSH" : runtime === "antigravity" ? "Antigravity" : runtime ?? "未知渠道";
const channel = (profiles: readonly ModelProfile[], id?: string, runtime?: string, model?: string) => `${profiles.find((p) => p.id === id)?.label ?? id ?? runtimeLabel(runtime)}/${model ?? "未知型号"}`;

export function ModelSwitchRow({ item, profiles = [] }: { item: ModelSwitchItem; profiles?: readonly ModelProfile[] }) {
  const from = channel(profiles, item.fromProfileId, undefined, item.fromModel);
  const to = channel(profiles, item.toProfileId, item.runtime, item.model);
  return <div className="msg-compaction flex items-center gap-2.5 [margin:6px_0] text-[12px] [color:var(--chat-caption)]" data-testid="model-switch"><span className="msg-compaction-rule flex-1 h-0.25 [background:var(--chat-hairline)]" aria-hidden="true" /><span>{from} → {to}{item.effort || item.fromEffort ? ` · ${item.fromEffort ?? "默认"} → ${item.effort ?? "默认"}` : ""}</span><span className="msg-compaction-rule flex-1 h-0.25 [background:var(--chat-hairline)]" aria-hidden="true" /></div>;
}

export function HandoffRow({ item, profiles = [] }: { item: HandoffItem; profiles?: readonly ModelProfile[] }) {
  const warning = item.phase === "failed" || item.phase === "uncertain";
  const phaseLabel: Record<HandoffItem["phase"], string> = { prepared: "准备中", submitted: "提交中", accepted: "已交接", uncertain: "送达状态未知", failed: "交接失败", superseded: "已替代" };
  return <div className={`msg-compaction flex items-center gap-2.5 [margin:6px_0] text-[12px] ${warning ? "[color:var(--chat-warn)]" : "[color:var(--chat-caption)]"} ${item.phase}`} data-testid="handoff" data-phase={item.phase} role={warning ? "alert" : undefined}>
    <span className="msg-compaction-rule flex-1 h-0.25 [background:var(--chat-hairline)]" aria-hidden="true" /><span className="min-w-0 text-center [overflow-wrap:anywhere]">上下文交接 · <span className={warning ? "font-semibold" : undefined}>{phaseLabel[item.phase]}</span> · {channel(profiles, item.fromProfileId, item.fromRuntime, item.fromModel)} → {channel(profiles, item.toProfileId, item.toRuntime, item.toModel)} · <span className="rounded px-1 [background:var(--chat-hover)]">{item.strategy === "full" ? "全量" : "增量"}</span> · 带入 {item.includedCount ?? 0} / 省略 {item.omittedCount ?? 0}{warning && item.error ? ` · ${item.error}` : ""}</span><span className="msg-compaction-rule flex-1 h-0.25 [background:var(--chat-hairline)]" aria-hidden="true" />
  </div>;
}

/** Output with Markdown structure (headings, tables) renders; columns of plain text stay aligned. */
const looksMarkdown = (text: string) => /^#{1,4} |\n\|.*\|/m.test(text);

export function CommandRecord({ item }: { item: CommandItem }) {
  const lines = item.output.split("\n").length;
  const [open, setOpen] = useState(lines <= 16);
  return (
    <div className="msg-command flex flex-col [border:1px_solid_var(--chat-hairline)] [border-radius:var(--r-l)] [background:var(--chat-code-bg)] overflow-hidden" data-testid="command-output">
      <button type="button" className="msg-command-head flex items-center gap-2 h-8 [padding:0_12px] border-0 [background:var(--chat-code-banner)] [color:var(--chat-dim-hover)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12.5px] text-left cursor-pointer" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
        <IconTerminal />
        <span className="msg-command-name [font-family:var(--font-code)]">{item.name ? `/${item.name}` : "命令"} 的输出</span>
        <span className="msg-command-chev ml-auto inline-flex [color:var(--chat-dim)]" aria-hidden="true">
          {open ? <IconChevronUp /> : <IconChevronDown />}
        </span>
      </button>
      {open &&
        (item.output.trim() ? (
          looksMarkdown(item.output) ? (
            <div className="msg-command-body m-0 [padding:10px_14px] max-h-90 overflow-auto [font-family:var(--font-code)] text-[12px] leading-[19px] [color:var(--chat-label)] whitespace-pre [&.md-body]:[font-family:inherit] [&.md-body]:text-[13px] [&.md-body]:leading-[21px] [&.md-body]:whitespace-normal [&.empty]:[font-family:inherit] [&.empty]:[color:var(--chat-dim)] md-body">
              <Markdown source={item.output} />
            </div>
          ) : (
            <pre className="msg-command-body m-0 [padding:10px_14px] max-h-90 overflow-auto [font-family:var(--font-code)] text-[12px] leading-[19px] [color:var(--chat-label)] whitespace-pre [&.md-body]:[font-family:inherit] [&.md-body]:text-[13px] [&.md-body]:leading-[21px] [&.md-body]:whitespace-normal [&.empty]:[font-family:inherit] [&.empty]:[color:var(--chat-dim)]">{item.output}</pre>
          )
        ) : (
          <div className="msg-command-body m-0 [padding:10px_14px] max-h-90 overflow-auto [font-family:var(--font-code)] text-[12px] leading-[19px] [color:var(--chat-label)] whitespace-pre [&.md-body]:[font-family:inherit] [&.md-body]:text-[13px] [&.md-body]:leading-[21px] [&.md-body]:whitespace-normal [&.empty]:[font-family:inherit] [&.empty]:[color:var(--chat-dim)] empty">（没有输出）</div>
        ))}
    </div>
  );
}

export function NoticeRow({ item }: { item: NoticeItem }) {
  return (
    <div className={LINE.row(item.level === "warning" ? "warn" : "info")} data-testid="msg-notice">
      <span className={stateDot(item.level === "warning" ? "warn" : "info")} aria-hidden="true" />
      <span>{item.message}</span>
      {item.count && item.count > 1 ? (
        <span className="msg-notice-count flex-none [padding:0_6px] [border-radius:999px] [background:var(--chat-hover)] text-[11px] leading-[18px] mt-0.5 tabular-nums" title={`出现了 ${item.count} 次`}>
          ×{item.count}
        </span>
      ) : null}
      {item.action?.kind === "folder-access" && <FolderAccessButton item={item} />}
    </div>
  );
}

/** 「修复文件夹权限」 (2026-10-23): DSH's write sandbox needs the person's full control of the session's folder. */
function FolderAccessButton({ item }: { item: NoticeItem }) {
  const link = useContext(AttachLink);
  const [sent, setSent] = useState(false);
  const state = item.action?.state;
  useEffect(() => setSent(false), [state]);
  if (!link || (state !== "offered" && state !== "failed" && state !== "running")) return null;
  const running = state === "running" || sent;
  return (
    <button
      type="button"
      className="btn-ghost small msg-notice-action flex-none -mt-0.25"
      disabled={running}
      title="给你自己加上这个文件夹（含子文件夹）的 Windows 完全控制权限，原来的权限先备份；DSH 沙箱的防护不变"
      onClick={() => {
        setSent(true);
        call(link, "POST /api/sessions/:id/folder-access", { id: item.sessionId }).catch((err: unknown) => {
          setSent(false);
          showToast({ text: err instanceof HostApiError ? err.message : String(err), error: true });
        });
      }}
      data-testid="notice-folder-access"
    >
      {running ? "正在修复…" : state === "failed" ? "再试一次" : "修复文件夹权限"}
    </button>
  );
}

/** Thumbnails of the images a tool read, viewed or made (files on disk, through the Host); a click enlarges. */
export function ToolImages({ images }: { images: readonly MessageImage[] }) {
  const link = useContext(AttachLink);
  const [open, setOpen] = useState<string | null>(null);
  if (!images.length || !link) return null;
  return (
    <div className="pr-images flex flex-wrap gap-1.5 [margin:4px_0_4px_22px]" data-testid="tool-images">
      {images.map((img) => {
        const url = rawFileUrl(link, { path: img.path });
        return (
          <button key={img.path} type="button" className="msg-image p-0 border-0 [background:none] [cursor:zoom-in] [border-radius:var(--r-m)] [&_img]:block [&_img]:max-w-60 [&_img]:max-h-40 [&_img]:min-w-10 [&_img]:min-h-10 [&_img]:[object-fit:contain] [&_img]:[border-radius:var(--r-m)] [&_img]:[border:1px_solid_var(--chat-hairline)] [&_img]:[background:var(--panel)] [.pr-images_&_img]:max-w-40 [.pr-images_&_img]:max-h-27.5" title={`${img.path}\n查看大图`} onClick={() => setOpen(url)}>
            <img src={url} alt={img.path.split(/[\\/]/).at(-1) ?? ""} loading="lazy" />
          </button>
        );
      })}
      {open && <Lightbox src={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

/** How long a running call has run, once it has run a while ("12秒"). */
export function Elapsed({ since, after = 3000 }: { since: string; after?: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  const ms = now - Date.parse(since);
  if (!(ms >= after)) return null;
  return <span className="pr-elapsed flex-none ml-1.5 text-[12px] [color:var(--chat-caption)] tabular-nums">{formatDuration(ms)}</span>;
}
