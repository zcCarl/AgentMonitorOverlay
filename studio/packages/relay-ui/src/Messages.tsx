import { useContext, useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Avatar, timeText, Who } from "./bits.js";
import { Markdown } from "./Markdown.js";
import { copyRef, openMenu, openStudio, RefsContext, studioWhere, type MenuItem } from "./RefChips.js";
import type { Session } from "./session.js";
import { RelayClientError, VERDICT_LABEL, type Message, type Question } from "./shared.js";

// The parts of a conversation both sessions and chats use: the message list (mine on the right, theirs on the left
// under their name, a session's state changes as a line in the middle) and the box to write in.

export const errorText = (err: unknown) => (err instanceof RelayClientError || err instanceof Error ? err.message : String(err));

/** A message, loaded and kept current; `null` while loading. */
export function useMessages(session: Session, threadId: string): { messages: Message[] | null; error: string | null } {
  const [messages, setMessages] = useState<Message[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setMessages(null);
    setError(null);
    let alive = true;
    session.client
      .messages(threadId)
      .then((r) => alive && setMessages(r.messages))
      .catch((err) => alive && setError(errorText(err)));
    const off = session.onMessage((m) => {
      if (m.threadId !== threadId) return;
      setMessages((list) => (list && !list.some((x) => x.seq === m.seq) ? [...list, m] : list));
    });
    return () => {
      alive = false;
      off();
    };
  }, [session, threadId]);

  // Read while it is on screen and the window has focus.
  useEffect(() => {
    session.openThread = threadId;
    const read = () => document.hasFocus() && session.markRead(threadId);
    read();
    window.addEventListener("focus", read);
    return () => {
      window.removeEventListener("focus", read);
      if (session.openThread === threadId) session.openThread = null;
    };
  }, [session, threadId, messages?.length]);
  return { messages, error };
}

/** `refOf`: 复制引用 of a message (right click) — its words and what the toast calls it. */
export type MessageRefOf = (m: Message) => { text: string; what: string };

export function MessageList({ messages, error, me, questions, empty, after, refOf }: { messages: Message[] | null; error: string | null; me: string; questions: Question[]; empty: string; after?: ReactNode; refOf?: MessageRefOf }) {
  const scroller = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [messages?.length]);
  return (
    <div className="messages flex-1 overflow-y-auto flex flex-col [padding:10px_20px_16px] [.cw-sub_&]:[padding:12px_14px]" ref={scroller}>
      {error && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{error}</div>}
      {!messages && !error && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal center">加载中…</div>}
      {messages?.length === 0 && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal center">{empty}</div>}
      {/* A reply answers the round of questions before it: the request's, or a follow-up's that asked more. */}
      {messages?.reduce<{ round: Question[]; out: ReactNode[] }>(
        (acc, m, i) => {
          if (m.questions?.length && m.kind !== "reply") acc.round = m.questions;
          acc.out.push(<MessageItem key={m.seq} m={m} prev={messages[i - 1]} me={me} questions={acc.round} refOf={refOf} />);
          return acc;
        },
        { round: questions, out: [] },
      ).out}
      {after}
    </div>
  );
}

/** @-ed names stand out (as bold) in the message. */
const boldMentions = (body: string, names: string[]) => names.reduce((s, n) => s.split(`@${n}`).join(`**@${n}**`), body);

/** A plain message right after one by the same person, within a few minutes: no header again. */
const CONTINUES_MS = 5 * 60_000;

/** A message's right-click menu: 复制引用, and 在 Studio 里打开 for my AI's (one on this computer). */
export function messageMenu(m: Message, me: string, refs: { device: string | null; toast: (t: string) => void } | null, refOf?: MessageRefOf): MenuItem[] {
  if (!refs) return [];
  const conv = m.via.kind === "ai" ? m.via.conv : null;
  const where = studioWhere(conv, m.author, me, refs.device);
  const r = refOf?.(m);
  return [
    r ? { label: "复制引用", hint: "贴进聊天或 AI 会话：人看到在哪，AI 认得 #编号 和会话", onClick: () => copyRef(r.text, r.what, refs.toast) } : null,
    where === "here" ? { label: "在 Studio 里打开", hint: "去这台电脑的 Studio 里，写这条的那个会话", onClick: () => void openStudio(conv!, refs.toast) } : null,
    where === "elsewhere" ? { label: "在另一台电脑上", disabled: true, hint: "写这条的 Studio 会话不在这台电脑上", onClick: () => undefined } : null,
  ];
}

function MessageItem({ m, prev, me, questions, refOf }: { m: Message; prev: Message | undefined; me: string; questions: Question[]; refOf?: MessageRefOf }) {
  const refs = useContext(RefsContext);
  if (m.kind === "event") {
    return (
      <div className="event [padding:1px_12px] [border-radius:999px] [background:var(--chip)] [color:var(--text-faint)] [font-size:var(--fs-cap)] [max-width:90%] text-center [margin:10px_0_0_42px] self-start [&.cw-fold]:block [&.cw-fold]:h-auto [&.cw-fold]:border-0 [&.cw-fold]:whitespace-nowrap [&.cw-fold]:overflow-hidden [&.cw-fold]:text-ellipsis [&.cw-fold]:cursor-pointer [&.cw-fold]:[font-style:inherit] [&.cw-fold]:[font-variant:inherit] [&.cw-fold]:[font-weight:inherit] [&.cw-fold]:[line-height:inherit] [&.cw-fold]:[font-family:inherit] [&.cw-fold]:[font-size:var(--fs-cap)] [&.cw-fold:hover]:[color:var(--text)]" title={new Date(m.createdAt).toLocaleString()}>
        {m.author}
        {m.via.kind === "ai" ? " 的 AI" : ""} {m.body} · {timeText(m.createdAt)}
      </div>
    );
  }
  const byId = new Map(questions.map((q) => [q.id, q]));
  const mine = m.author === me;
  const continues = !!prev && prev.author === m.author && m.kind === "text" && prev.kind === "text" && m.via.kind === prev.via.kind && m.createdAt - prev.createdAt < CONTINUES_MS;
  const ai = m.via.kind === "ai";
  // Layout A (2026-11-23): everyone on the left, a picture and a name line first — an AI's words with the AI's mark,
  // mine with 「我」 and a tinted body.
  return (
    <article className={`msg flex flex-row items-start gap-2.5 pt-2.5 [&.mine]:flex-row [&.mine]:items-start [&.mine]:gap-2.5 [&.mine]:pt-2.5 [&:not(amo-x)]:[&.continues]:pt-0.5 ${mine ? "mine" : "theirs"} kind-${m.kind} ${continues ? "continues" : ""}`} data-seq={m.seq} onContextMenu={(e) => openMenu(e, messageMenu(m, me, refs, refOf))}>
      <div className="msg-av flex-none w-8">{!continues && (ai ? <span className="avatar inline-grid [place-items:center] flex-none w-7 h-7 [border-radius:50%] [color:#fff] font-semibold text-[13px] [&.small]:w-5 [&.small]:h-5 [&.small]:text-[11px] [img&]:[object-fit:cover] [img&]:[background:var(--chip)] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] [.face_&]:[box-shadow:0_0_0_2px_var(--bg-header)] [.rail_.me-chip_&]:w-8 [.rail_.me-chip_&]:h-8 [.rail_.me-chip_&]:text-[13px] [&:not(amo-x)]:[.list-row-av_&]:w-8.5 [&:not(amo-x)]:[.list-row-av_&]:h-8.5 [&:not(amo-x)]:[.list-row-av_&]:text-[13px] [&.sq]:[border-radius:8px] [&.group]:[background:var(--muted-dot)] [&.group]:[color:#fff] [&:not(amo-x)]:[.msg-av_&]:w-8 [&:not(amo-x)]:[.msg-av_&]:h-8 [&:not(amo-x)]:[.msg-av_&]:text-[13px] [&.ai]:[border-radius:8px] [&:not(amo-x)]:[&.ai]:[background:var(--ai-bg)] [&:not(amo-x)]:[&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:[font-family:var(--font-code)] [&:not(amo-x):not(amo-x)]:[&.ai]:text-[11px] [&.ai]:font-semibold [&:not(amo-x)]:[.person-head_&.big]:w-11 [&:not(amo-x)]:[.person-head_&.big]:h-11 [&:not(amo-x)]:[.person-head_&.big]:text-[17px] [&:not(amo-x):not(amo-x)]:[.group-box_&]:w-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:h-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:text-[12px] [.bd-viewers_&]:-mr-1 [.bd-viewers_&]:[border:2px_solid_var(--panel)] ai" title={`${m.author} 的 AI`}>AI</span> : <Avatar name={m.author} />)}</div>
      <div className="msg-col flex-1 min-w-0 flex flex-col items-start">
      <div className="msg-head [.msg.continues_&]:hidden flex items-center [font-size:var(--fs-sm)] [&_b]:font-semibold [&_.tm]:[color:var(--text-faint)] [&_.tm]:text-[11px] [&_.tm]:[font-family:var(--font-code)] gap-2 mb-0.75">
        <b>
          <Who name={m.author} />
          {ai ? " 的 AI" : ""}
        </b>
        {mine && <span className="me-tag text-[11px] [color:var(--text-faint)]">我</span>}
        {m.via.kind === "ai" && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)] ai">AI 代发{m.via.client ? ` · ${m.via.client}` : ""}</span>}
        {m.kind === "request" && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">会话</span>}
        {m.kind === "text" && m.questions && m.questions.length > 0 && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">追问</span>}
        {m.kind === "reply" && <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">回复</span>}
        <span className="tm" title={new Date(m.createdAt).toLocaleString()}>
          {timeText(m.createdAt)}
        </span>
      </div>
      <div className="msg-body [padding:7px_12px] [border-radius:var(--r-l)] [background:var(--panel-raised)] [border:1px_solid_var(--border)] wrap-anywhere [.msg.mine_&]:[background:var(--tint)] [.msg.mine_&]:[border-color:var(--tint-strong)] [.msg.kind-request_&]:[padding:9px_14px] [.msg.kind-reply_&]:[padding:9px_14px] [.msg.kind-request_&]:[border-left:3px_solid_var(--attention)] [&:not(amo-x)]:[.msg.kind-reply_&]:[border-left:3px_solid_var(--running)] [&_.md_>_:first-child]:mt-0 [&_.md_>_:last-child]:mb-0 ml-0 [max-width:min(100%,680px)] [.msg.mine_&]:ml-0 [.msg.mine_&]:[max-width:min(100%,680px)] [&:not(amo-x)]:[.msg.kind-request_&]:[max-width:min(100%,780px)] [&:not(amo-x)]:[.msg.kind-reply_&]:[max-width:min(100%,780px)]">
        {m.body && <Markdown source={m.mentions?.length ? boldMentions(m.body, m.mentions) : m.body} />}
        {m.kind !== "reply" && m.questions && m.questions.length > 0 && (
          <ol className="questions pl-5 [margin:6px_0_2px] [&_li]:[margin:4px_0]">
            {m.questions.map((q) => (
              <li key={q.id}>
                {q.text}
                {q.options && (
                  <div className="options flex flex-wrap gap-1.25 [margin:4px_0] [.rq_&]:m-0">
                    {q.options.map((o) => (
                      <span key={o} className="opt inline-flex items-center h-6 [padding:0_10px] [border:1px_solid_var(--border-strong)] [border-radius:999px] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-cap)] [button&:hover:not(:disabled)]:[border-color:var(--primary)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&.on]:[background:var(--primary)] [&.on]:[border-color:var(--primary)] [&.on]:[color:var(--on-primary)] [&:not(amo-x)]:[button&.on:hover]:[background:var(--primary)] [button&.on:hover]:[border-color:var(--primary)] [button&.on:hover]:[color:var(--on-primary)]">
                        {o}
                      </span>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ol>
        )}
        {m.kind === "reply" && m.answers && m.answers.length > 0 && (
          <ul className="answers list-none p-0 [margin:6px_0_0] [&_li]:[padding:3px_0] [&_.q]:[color:var(--text-dim)] [&_.q]:[font-size:var(--fs-cap)] [&_.a]:flex [&_.a]:gap-2 [&_.a]:items-baseline [&_.a]:flex-wrap">
            {m.answers.map((a) => (
              <li key={a.questionId}>
                <div className="q">{byId.get(a.questionId)?.text ?? a.questionId}</div>
                <div className="a">
                  {a.choice && <span className="opt inline-flex items-center h-6 [padding:0_10px] [border:1px_solid_var(--border-strong)] [border-radius:999px] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-cap)] [button&:hover:not(:disabled)]:[border-color:var(--primary)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&.on]:[background:var(--primary)] [&.on]:[border-color:var(--primary)] [&.on]:[color:var(--on-primary)] [&:not(amo-x)]:[button&.on:hover]:[background:var(--primary)] [button&.on:hover]:[border-color:var(--primary)] [button&.on:hover]:[color:var(--on-primary)] on">{a.choice}</span>}
                  {a.text && <span>{a.text}</span>}
                </div>
              </li>
            ))}
          </ul>
        )}
        {m.kind === "reply" && m.verdict && <div className={`verdict inline-block mt-1.5 [padding:1px_9px] [border-radius:var(--r-btn)] font-semibold [font-size:var(--fs-cap)] [&.v-agree]:[color:var(--running-text)] [&.v-agree]:[background:color-mix(in_srgb,var(--running)_16%,transparent)] [&.v-change]:[color:var(--attention)] [&.v-change]:[background:var(--attention-bg)] [&.v-question]:[color:var(--primary)] [&.v-question]:[background:var(--tint)] v-${m.verdict}`}>结论：{VERDICT_LABEL[m.verdict]}</div>}
        {m.notes && m.notes.length > 0 && (
          <div className="notes-in mt-2 pt-1.5 [border-top:1px_dashed_var(--border)] [font-size:var(--fs-sm)] [&_.nq]:[margin:5px_0]">
            <div className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">附上的批注 · {m.notes.length}</div>
            {m.notes.map((n) => (
              <div key={n.noteId} className="nq">
                <span className="quote">
                  {n.file} v{n.version}：{n.quote}
                </span>
                {n.body}
              </div>
            ))}
          </div>
        )}
      </div>
      </div>
    </article>
  );
}

/**
 * The box under a conversation. `pass` hands a session to the other side with the message (继续追问); `extra` sits
 * before the send button (标记完成 and the like), `hint` at the left.
 */
export function Composer(props: { session: Session; threadId: string; placeholder: string; pass?: boolean; sendLabel?: string; extra?: ReactNode; hint?: ReactNode; onSent?: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setText(""), [props.threadId]);

  const send = async () => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      await props.session.client.send(props.threadId, { kind: "text", body, pass: props.pass || undefined });
      setText("");
      props.onSent?.();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const key = (e: KeyboardEvent) => {
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      void send();
    }
  };
  return (
    <div className="dock flex-none flex flex-col gap-2 [max-height:50vh] overflow-y-auto [margin:0_16px_14px_20px] [padding:10px_12px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [&.composer]:p-0 [&.composer]:gap-0 [&.composer]:overflow-visible [&.composer]:[max-height:none] [&.composer:focus-within]:[border-color:var(--primary)] [&.composer_textarea]:min-h-13.5 [&.composer_textarea]:border-0 [&.composer_textarea]:[box-shadow:none] [&.composer_textarea]:bg-transparent [&.composer_textarea]:[padding:10px_12px_4px] [&.composer_textarea]:resize-none [&.composer_textarea:hover]:min-h-13.5 [&.composer_textarea:hover]:border-0 [&.composer_textarea:hover]:[box-shadow:none] [&.composer_textarea:hover]:bg-transparent [&.composer_textarea:hover]:[padding:10px_12px_4px] [&.composer_textarea:hover]:resize-none [&.composer_textarea:focus]:min-h-13.5 [&.composer_textarea:focus]:border-0 [&.composer_textarea:focus]:[box-shadow:none] [&.composer_textarea:focus]:bg-transparent [&.composer_textarea:focus]:[padding:10px_12px_4px] [&.composer_textarea:focus]:resize-none [.cw-dock_&]:m-0 composer [&_textarea]:resize-none">
      <textarea value={text} onChange={(e) => setText(e.target.value)} onKeyDown={key} placeholder={props.placeholder} rows={2} />
      <div className="acts flex gap-2 justify-end items-center flex-wrap [&_.why]:mr-auto [&_.why]:[font-size:var(--fs-cap)] [&_.why]:[color:var(--text-faint)] [.relay-note-draft_&]:flex [.relay-note-draft_&]:items-center [.relay-note-draft_&]:gap-1.5 [.dock.composer_&]:[padding:4px_6px_6px_12px] [.dock.composer_&_button]:h-7 [.dock_&_.why]:text-[11px] [.cw-composer_&_.small.ghost]:flex-none [.cw-composer_&_.why]:flex-1 [.cw-composer_&_.why]:min-w-0 [.cw-composer_&_.why]:overflow-hidden [.cw-composer_&_.why]:text-ellipsis [.cw-composer_&_.why]:whitespace-nowrap">
        <span className="why">{error ? <span className="error">{error}</span> : (props.hint ?? "Ctrl+Enter 发送 · 支持 Markdown")}</span>
        {props.extra}
        <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void send()}>
          {props.sendLabel ?? "发送"}
        </button>
      </div>
    </div>
  );
}
