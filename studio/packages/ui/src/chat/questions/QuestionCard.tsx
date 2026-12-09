import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { fieldDefault, formContent, type FormField, type QuestionReply } from "@amo-studio/protocol";
import { call, type HostLink } from "../../host/client.js";
import { MessageCircleQuestion } from "lucide-react";
import { cn } from "../../orca/lib/class-names.js";
import { IconCheck, IconChevronDown, IconChevronRight, IconChevronUp, IconEdit, IconX } from "../icons.js";
import { advance, choose, goTo, isDraftAnswered, skipAndMaybeSubmit, startFlow, typeOther, type Flow, type QuestionItem } from "./flow.js";

// The card that takes the composer's seat while the agent waits for an answer (after DSH ui-user-questions, MIT):
// a pager over the questions, options with their descriptions, single choices that move on, multi-select ticks,
// "其他" free text, skipping, and submit. Closing only hides it (the transcript row opens it again); "不回答" tells
// the agent the person will not answer. MCP forms use the same frame with fields from the server's schema.
//
// Drawn as Orca's question card (2026-12-09, plans/orca-ui.md 阶段 3; Orca native-chat/prompts/NativeChatQuestionCard,
// -Header, -Option, -AnswerField, -ConfirmButton at 15cbff3, MIT): the primary-tinted head, option tiles with a number
// or tick badge (picked: an inset ring), the answer field as a tile, the confirm button filled once answered. `qc`,
// `qc-eyebrow`, `qc-progress`, `qc-option` and `qc-other` stay as marks (the popup, the first focus below, e2e).
const CARD =
  "qc relative flex max-h-[min(60vh,520px)] w-full max-w-(--chat-width) flex-col overflow-hidden rounded-xl border border-primary/28 bg-chat-canvas bg-[linear-gradient(var(--chat-composer-surface),var(--chat-composer-surface))] text-foreground shadow-sm pointer-events-auto in-[.q-popup]:max-h-full in-[.q-popup]:shadow-[0_18px_48px_rgba(0,0,0,0.18)] dark:in-[.q-popup]:shadow-[0_18px_48px_rgba(0,0,0,0.5)] data-[minimized]:max-h-none";
const ICON_BTN =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md border-0 bg-transparent text-muted-foreground transition-colors hover:bg-foreground/8 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/45 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-3.5";
const BODY = "scrollbar-sleek min-h-0 flex-1 overflow-y-auto overscroll-contain";
const TILE = "rounded-[10px] outline-offset-2 outline-foreground/45 transition-colors";
const TILE_ON = "bg-accent text-accent-foreground ring-[1.5px] ring-inset ring-foreground/45";
const TILE_OFF = "bg-foreground/5 text-foreground hover:bg-foreground/8";
const BADGE = "flex size-5.5 shrink-0 items-center justify-center rounded-md text-xs font-semibold [&_svg]:size-3.5";
const BADGE_ON = "bg-primary text-primary-foreground";
const BADGE_OFF = "bg-chat-composer-surface text-muted-foreground ring-1 ring-inset ring-question-option-border";
const FOOT = "relative flex shrink-0 items-center gap-2 px-3.5 pt-3 pb-3.5";
const QUIET_BTN =
  "inline-flex h-8 shrink-0 items-center rounded-lg border-0 bg-transparent px-3 text-[13px] font-semibold text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/45 disabled:cursor-default disabled:opacity-50";
const confirmClass = (answered: boolean) =>
  cn(
    "inline-flex h-8 min-w-23 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border px-3.5 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/45 disabled:cursor-default disabled:opacity-50",
    answered ? "border-primary bg-primary text-primary-foreground hover:bg-primary/90" : "border-question-option-border bg-transparent text-foreground hover:bg-foreground/5",
  );
const ERROR = "min-w-0 flex-1 text-right text-xs text-destructive";
const FIELD_INPUT =
  "h-8 rounded-lg border border-question-option-border bg-chat-composer-surface px-2.5 text-sm text-foreground outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 group-data-[invalid]:border-destructive";

interface CardProps {
  link: HostLink;
  sessionId: string;
  item: QuestionItem;
  /** Hides the card; the session keeps waiting. */
  onClose(): void;
}

export function QuestionCard(props: CardProps) {
  return props.item.source === "mcp-form" ? <FormCard key={props.item.id} {...props} /> : <PromptCard key={props.item.id} {...props} eyebrow={SOURCE_LABEL[props.item.source]} interaction={props.item.source === "codex-async" ? "message" : "blocking"} allowSkip={props.item.source !== "antigravity-input"} />;
}

/** Sends a reply; resolves to an error message, or null when it went through. */
async function reply(link: HostLink, sessionId: string, itemId: string, body: QuestionReply): Promise<string | null> {
  try {
    await call(link, "POST /api/sessions/:id/questions/:itemId/answer", { id: sessionId, itemId }, body);
    return null;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

const SOURCE_LABEL: Record<QuestionItem["source"], string> = { "claude-ask": "Claude 在问你", "codex-input": "Codex 在问你", "codex-async": "Codex 在问你 · 回答会作为你的下一条消息", "antigravity-input": "Antigravity 在问你", "mcp-form": "需要填写", "plan-review": "计划待审" };

/** Drafts survive closing the card (it opens again from the conversation) and are dropped once sent. */
const savedFlows = new Map<string, Flow>();
const savedValues = new Map<string, Record<string, unknown>>();

function useSender(link: HostLink, sessionId: string, itemId: string, onReply?: (body: QuestionReply) => Promise<string | null>) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const send = async (body: QuestionReply) => {
    setBusy(true);
    setError(null);
    const failed = onReply ? await onReply(body) : await reply(link, sessionId, itemId, body);
    // On success the item stops being pending and the card goes away; keep it disabled until then.
    if (failed) {
      setBusy(false);
      setError(failed);
    } else {
      savedFlows.delete(itemId);
      savedValues.delete(itemId);
    }
  };
  return { busy, error, setError, send };
}

/** Source and waiting semantics are independent: an MCP form can block while an AMO decision does not. */
type Interaction = "blocking" | "mail" | "message";
const INTERACTION = {
  blocking: { label: "阻断式 · 等待回答", hint: "本次提问等待你回答后才会继续；关闭弹窗只隐藏问题。" },
  mail: { label: "非阻断 · 留言返回", hint: "提问不会阻断当前回合；答案作为 AMO 留言返回给发起会话。这一轮已经结束、或结束时它还没读，答案会作为一条新消息发进会话。" },
  message: { label: "非阻断 · 下一条消息返回", hint: "提问不会阻断当前回合；答案作为你的下一条消息发回会话。" },
} as const;

function CardHead({ eyebrow, title, minimized, onMinimize, onClose, busy, interaction = "blocking", origin }: { eyebrow: string; title: string; minimized: boolean; onMinimize(): void; onClose(): void; busy: boolean; interaction?: Interaction; origin?: string }) {
  return (
    <header className="flex min-h-9 shrink-0 items-start gap-1.5 bg-primary/9 py-2 pr-1.5 pl-3.5 text-xs text-foreground">
      <MessageCircleQuestion aria-hidden className="mt-0.75 size-3.5 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="qc-eyebrow leading-4 text-muted-foreground">{eyebrow}</div>
        <div className="mt-1 flex flex-wrap gap-1" aria-label="提问类型">
          {origin && <span className="inline-flex items-center rounded-full bg-foreground/6 px-1.5 text-2xs leading-4 font-medium text-muted-foreground" data-testid="question-origin">{origin}</span>}
          <span className="inline-flex items-center rounded-full bg-foreground/6 px-1.5 text-2xs leading-4 font-medium text-muted-foreground data-[kind=blocking]:bg-status-warning/16 data-[kind=blocking]:text-status-warning-text" data-testid="question-kind" data-kind={interaction} title={INTERACTION[interaction].hint}>{INTERACTION[interaction].label}</span>
        </div>
        <h2 className="m-0 mt-1.5 text-sm leading-5 font-medium text-foreground [overflow-wrap:anywhere]">{title}</h2>
      </div>
      <div className="ml-auto flex shrink-0 items-center gap-0.5">
        <button type="button" className={ICON_BTN} aria-label={minimized ? "展开问题卡片" : "收起问题卡片"} title={minimized ? "展开" : "收起"} aria-expanded={!minimized} onClick={onMinimize}>
          {minimized ? <IconChevronUp /> : <IconChevronDown />}
        </button>
        <button type="button" className={ICON_BTN} aria-label="关闭问题卡片" title="关闭（之后可以在对话里重新打开）" disabled={busy} onClick={onClose}>
          <IconX />
        </button>
      </div>
    </header>
  );
}

// ---- questions --------------------------------------------------------------------------------------------------

/** Shared question UI: runtime questions and AMO decisions keep their own answer transport. */
export function PromptCard({ link, sessionId, item, onClose, eyebrow, onReply, allowSkip = true, interaction = "blocking", origin }: Omit<CardProps, "item"> & {
  item: Pick<QuestionItem, "id" | "questions">;
  eyebrow: string;
  onReply?: (body: QuestionReply) => Promise<string | null>;
  allowSkip?: boolean;
  interaction?: Interaction;
  origin?: string;
}) {
  const questions = item.questions ?? [];
  const [flow, setFlow] = useState<Flow>(() => savedFlows.get(item.id) ?? startFlow(questions));
  useEffect(() => {
    savedFlows.set(item.id, flow);
  }, [item.id, flow]);
  const [minimized, setMinimized] = useState(false);
  const { busy, error, setError, send } = useSender(link, sessionId, item.id, onReply);
  const card = useRef<HTMLElement>(null);
  const q = questions[flow.index];
  const draft = flow.drafts[flow.index];

  // The card holds the keys while it is open: focus it so Enter / Escape / 1-9 work at once.
  useEffect(() => {
    if (!card.current?.contains(document.activeElement)) card.current?.querySelector<HTMLElement>(".qc-other textarea, .qc-other input, .qc-option")?.focus();
  }, [flow.index]);

  if (!q || !draft) return null;
  const last = flow.index === questions.length - 1;

  const update = (next: Flow) => {
    setFlow(next);
    setError(null);
  };
  const run = (result: { flow: Flow; error?: string; submit?: ReturnType<typeof advance>["submit"] }) => {
    setFlow(result.flow);
    setError(result.error ?? null);
    if (result.submit) void send({ action: "answer", answers: result.submit });
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    const inText = (e.target as HTMLElement).matches("textarea, input");
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    } else if (e.key === "Enter" && !e.shiftKey && !busy) {
      e.preventDefault();
      run(advance(flow, questions));
    } else if (!inText && /^[1-9]$/.test(e.key) && !busy) {
      const option = q.options[Number(e.key) - 1];
      if (option) {
        e.preventDefault();
        update(choose(flow, questions, option.label));
      }
    }
  };

  return (
    <section data-orca className={CARD} ref={card} data-testid="question-card" data-minimized={minimized || undefined} aria-label="回答问题" onKeyDown={onKey}>
      <CardHead
        interaction={interaction}
        origin={origin}
        eyebrow={[eyebrow, q.header].filter(Boolean).join(" · ")}
        title={q.question}
        minimized={minimized}
        onMinimize={() => setMinimized((v) => !v)}
        onClose={onClose}
        busy={busy}
      />
      {!minimized && (
        <>
          <div className={BODY}>
            <div className="flex flex-col gap-1.5 px-3.5 pt-2.5 pb-1" role={q.multiSelect ? "group" : "radiogroup"} aria-label={q.question}>
              {q.options.map((o, i) => {
                const on = draft.selected.includes(o.label);
                return (
                  <button
                    type="button"
                    key={`${o.label}-${i}`}
                    className={cn("qc-option", TILE, on ? TILE_ON : TILE_OFF, "flex w-full shrink-0 items-start gap-2.5 border-0 px-3 py-2.5 text-left focus-visible:outline-2 focus-visible:outline-solid disabled:pointer-events-none")}
                    role={q.multiSelect ? "checkbox" : "radio"}
                    aria-checked={on}
                    disabled={busy}
                    onClick={() => update(choose(flow, questions, o.label))}
                  >
                    <span className={cn(BADGE, on ? BADGE_ON : BADGE_OFF)} aria-hidden="true">
                      {on ? <IconCheck /> : q.multiSelect ? null : i + 1}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm leading-5.5 font-medium break-words">{o.label}</span>
                      {o.description && <span className="mt-px block text-[13px] leading-snug whitespace-pre-wrap break-words text-muted-foreground">{o.description}</span>}
                      {o.preview && on && <pre className="scrollbar-sleek mt-2 mb-0 max-h-56 overflow-auto rounded-md bg-chat-code-surface px-2.5 py-2 font-mono text-xs leading-snug whitespace-pre">{o.preview}</pre>}
                    </span>
                  </button>
                );
              })}
              {(q.other || !q.options.length) && (
                <label className={cn("qc-other", TILE, draft.other.trim() ? TILE_ON : TILE_OFF, "flex shrink-0 cursor-text gap-2.5 px-3 py-2 has-[:focus-visible]:outline-[1.5px] has-[:focus-visible]:outline-solid", !q.options.length && "min-h-16")}>
                  {q.options.length > 0 && (
                    <span className={cn(BADGE, draft.other.trim() ? BADGE_ON : BADGE_OFF)} aria-hidden="true">
                      {draft.other.trim() ? <IconCheck /> : <IconEdit />}
                    </span>
                  )}
                  <span className="sr-only">{q.options.length ? "其他答案" : "你的答案"}</span>
                  {q.secret ? (
                    <input
                      className="min-w-0 flex-1 border-0 bg-transparent p-0 text-sm leading-5.5 text-foreground outline-none placeholder:text-muted-foreground disabled:opacity-50"
                      type="password"
                      autoComplete="off"
                      value={draft.other}
                      disabled={busy}
                      placeholder="输入后回车（不会保存在对话里）"
                      onChange={(e) => update(typeOther(flow, questions, e.target.value))}
                    />
                  ) : (
                    <textarea
                      className={cn("scrollbar-sleek min-w-0 flex-1 resize-none overflow-y-auto border-0 bg-transparent p-0 text-sm leading-5.5 text-foreground outline-none [field-sizing:content] placeholder:text-muted-foreground disabled:opacity-50", q.options.length ? "max-h-[6lh] min-h-[1lh]" : "max-h-[12lh] min-h-12")}
                      rows={1}
                      value={draft.other}
                      disabled={busy}
                      placeholder={q.options.length ? "其他：写下你的答案" : "写下你的答案，回车继续，Shift+回车换行"}
                      onChange={(e) => update(typeOther(flow, questions, e.target.value))}
                    />
                  )}
                </label>
              )}
            </div>
          </div>
          <footer className={FOOT}>
            {questions.length > 1 && (
              <div className="flex items-center gap-0.5">
                <button type="button" className={cn(ICON_BTN, "[&_svg]:-scale-x-100")} aria-label="上一题" disabled={flow.index === 0 || busy} onClick={() => update(goTo(flow, flow.index - 1))}>
                  <IconChevronRight />
                </button>
                <span className="qc-progress px-0.5 text-[13px] whitespace-nowrap text-muted-foreground tabular-nums">
                  {flow.index + 1} / {questions.length}
                </span>
                <button type="button" className={ICON_BTN} aria-label="下一题" disabled={last || busy} onClick={() => update(goTo(flow, flow.index + 1))}>
                  <IconChevronRight />
                </button>
              </div>
            )}
            <span className={ERROR} role="status">
              {error}
            </span>
            {allowSkip && <button type="button" className={QUIET_BTN} disabled={busy} title="告诉 agent 你不回答，它会接着做" onClick={() => void send({ action: "dismiss" })}>
              不回答
            </button>}
            {allowSkip && <button type="button" className={QUIET_BTN} disabled={busy} onClick={() => run(skipAndMaybeSubmit(flow, questions))}>
              跳过
            </button>}
            <button type="button" className={confirmClass(isDraftAnswered(draft))} disabled={busy || !isDraftAnswered(draft)} onClick={() => run(advance(flow, questions))}>
              {busy ? "提交中…" : last ? "提交" : "下一题"}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}

// ---- MCP forms --------------------------------------------------------------------------------------------------

function FormCard({ link, sessionId, item, onClose }: CardProps) {
  const fields = item.form ?? [];
  const [values, setValues] = useState<Record<string, unknown>>(() => savedValues.get(item.id) ?? Object.fromEntries(fields.map((f) => [f.name, fieldDefault(f)])));
  useEffect(() => {
    savedValues.set(item.id, values);
  }, [item.id, values]);
  const [bad, setBad] = useState<string | null>(null);
  const [minimized, setMinimized] = useState(false);
  const { busy, error, setError, send } = useSender(link, sessionId, item.id);
  const set = (name: string, v: unknown) => {
    setValues((cur) => ({ ...cur, [name]: v }));
    setBad(null);
    setError(null);
  };
  const submit = () => {
    const checked = formContent(fields, values);
    if ("error" in checked) {
      setBad(checked.field);
      setError(checked.error);
      return;
    }
    void send({ action: "submit", values });
  };
  return (
    <section
      data-orca
      className={CARD}
      data-testid="question-card"
      data-minimized={minimized || undefined}
      aria-label="填写表单"
      onKeyDown={(e) => {
        if (e.key === "Escape") onClose();
        else if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && !(e.target as HTMLElement).matches("textarea, button")) {
          e.preventDefault();
          submit();
        }
      }}
    >
      <CardHead eyebrow={[SOURCE_LABEL[item.source], item.serverName ? `MCP：${item.serverName}` : ""].filter(Boolean).join(" · ")} title={item.message || "请填写"} interaction="blocking" origin="跨工具请求 · MCP" minimized={minimized} onMinimize={() => setMinimized((v) => !v)} onClose={onClose} busy={busy} />
      {!minimized && (
        <>
          <div className={cn(BODY, "flex flex-col gap-3.5 px-3.5 pt-3 pb-1")}>
            {fields.map((f) => (
              <FieldRow key={f.name} field={f} value={values[f.name]} invalid={bad === f.name} disabled={busy} onChange={(v) => set(f.name, v)} />
            ))}
          </div>
          <footer className={FOOT}>
            <span className={ERROR} role="status">
              {error}
            </span>
            <button type="button" className={QUIET_BTN} disabled={busy} onClick={() => void send({ action: "dismiss" })}>
              拒绝
            </button>
            <button type="button" className={confirmClass(true)} disabled={busy} onClick={submit}>
              {busy ? "提交中…" : "提交"}
            </button>
          </footer>
        </>
      )}
    </section>
  );
}

const INPUT_TYPE: Record<string, string> = { email: "email", uri: "url", date: "date", "date-time": "datetime-local" };

function FieldRow({ field: f, value, invalid, disabled, onChange }: { field: FormField; value: unknown; invalid: boolean; disabled: boolean; onChange(v: unknown): void }) {
  const label = (
    <span className="text-[13px] font-semibold text-foreground group-data-[invalid]:text-destructive">
      {f.title}
      {f.required && <span className="text-status-warning-text"> *</span>}
    </span>
  );
  const desc = f.description ? <span className="text-xs text-muted-foreground">{f.description}</span> : null;
  const field = "group m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0";
  const copy = "flex flex-col gap-0.5 p-0";
  if (f.kind === "boolean") {
    return (
      <label className={cn(field, "cursor-pointer flex-row items-start gap-2.5")} data-invalid={invalid || undefined}>
        <input className="mt-0.75 accent-primary" type="checkbox" checked={value === true} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        <span className={copy}>
          {label}
          {desc}
        </span>
      </label>
    );
  }
  if (f.kind === "select" || f.kind === "multi") {
    const list = Array.isArray(value) ? value.map(String) : [];
    return (
      <fieldset className={field} data-invalid={invalid || undefined}>
        <legend className={cn(copy, "mb-1.5")}>
          {label}
          {desc}
        </legend>
        <div className="flex flex-wrap gap-1.5" role={f.kind === "multi" ? "group" : "radiogroup"}>
          {(f.options ?? []).map((o) => {
            const on = f.kind === "multi" ? list.includes(o.value) : value === o.value;
            return (
              <button
                type="button"
                key={o.value}
                className={cn(TILE, on ? TILE_ON : TILE_OFF, "inline-flex h-7 items-center gap-1 border-0 px-2.5 text-[13px] group-data-[invalid]:ring-1 group-data-[invalid]:ring-destructive [&_svg]:size-3")}
                role={f.kind === "multi" ? "checkbox" : "radio"}
                aria-checked={on}
                disabled={disabled}
                onClick={() => onChange(f.kind === "multi" ? (on ? list.filter((v) => v !== o.value) : [...list, o.value]) : on && !f.required ? "" : o.value)}
              >
                {on && <IconCheck />}
                {o.label}
              </button>
            );
          })}
        </div>
      </fieldset>
    );
  }
  return (
    <label className={field} data-invalid={invalid || undefined}>
      <span className={copy}>
        {label}
        {desc}
      </span>
      <input
        className={FIELD_INPUT}
        type={f.kind === "number" || f.kind === "integer" ? "number" : (INPUT_TYPE[f.format ?? ""] ?? "text")}
        {...(f.kind === "integer" ? { step: 1 } : f.kind === "number" ? { step: "any" } : {})}
        {...(f.kind !== "text" && f.min !== undefined ? { min: f.min } : {})}
        {...(f.kind !== "text" && f.max !== undefined ? { max: f.max } : {})}
        value={typeof value === "string" || typeof value === "number" ? value : ""}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}
