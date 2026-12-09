import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Avatar, preview, timeText, useChatTitle, useDisplayName, Who } from "./bits.js";
import { Dialog, Field } from "./Dialog.js";
import { copyText } from "./env.js";
import { ListRow, ListSection } from "./Layout.js";
import { MessageList, errorText, useMessages } from "./Messages.js";
import { useSession, type Session } from "./session.js";
import { listedOthers, threadAsText, unlistedNames, type Member, type ThreadView as Thread } from "./shared.js";
import { messageRef } from "./refs.js";

// Chats (2026-10-27; layout A's list, 2026-11-23, plans/cowork.md 第 8 条): on the left the groups, then one row per
// person — their plain chat — with the topics with them under it; a topic starts from the chat's head (＋ 新话题). A chat
// @-ing someone who is not in it brings them in, and a direct chat or topic becomes a group with its history (asked
// first). A person's page in 成员 lists the groups you share. 测试 and turned-off accounts (2026-11-23, protocol.ts isListed)
// are left out of the 私聊 list, of who a group shows, of @ and of 拉人; what they wrote stays in the chats they were in.

const isChat = (t: Thread) => t.kind === "direct" || t.kind === "topic" || t.kind === "group";

/** The list column's rows for 聊天: 群聊, then 私聊 (a person, their topics under them), then what I archived. */
export function ChatList(props: { session: Session; openId: string | null; query: string; onOpen: (id: string) => void; onChatWith: (name: string) => void; onArchive: (t: Thread, archived: boolean) => void }) {
  const { threads, members } = useSession(props.session);
  const show = useDisplayName();
  const me = props.session.me.name;
  const titleOf = useChatTitle(me);
  const q = props.query.trim().toLowerCase();
  const hit = (...words: string[]) => !q || words.some((w) => w.toLowerCase().includes(q));
  const chats = threads.filter((t) => isChat(t));
  const live = chats.filter((t) => !t.archived);
  const archived = chats.filter((t) => t.archived && hit(titleOf(t)));
  const others = listedOthers(members, me);
  const hidden = unlistedNames(members, me);
  const shownIn = (t: Thread) => t.members.filter((n) => !hidden.has(n));
  const groups = live.filter((t) => t.kind === "group" && hit(titleOf(t), ...shownIn(t).map(show))).sort((a, b) => b.updatedAt - a.updatedAt);
  // People with recent chats first.
  const withPerson = (name: string) => live.filter((t) => t.kind !== "group" && t.members.includes(name));
  const lastAt = (name: string) => Math.max(0, ...withPerson(name).map((t) => t.updatedAt));
  const people = others.filter((p) => hit(p.name, p.nick, ...withPerson(p.name).map((t) => t.title))).sort((a, b) => lastAt(b.name) - lastAt(a.name));
  const [archOpen, setArchOpen] = useState(false);

  const archive = (t: Thread, back = false) => (
    <button type="button" className="small" title={back ? "放回列表" : "归档：从列表收起，只影响你自己；有新消息会回来"} onClick={() => props.onArchive(t, back)}>
      {back ? "放回" : "归档"}
    </button>
  );
  const groupMark = <span className="avatar inline-grid [place-items:center] flex-none w-7 h-7 [border-radius:50%] [color:#fff] font-semibold text-[13px] [&.small]:w-5 [&.small]:h-5 [&.small]:text-[11px] [img&]:[object-fit:cover] [img&]:[background:var(--chip)] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] [.face_&]:[box-shadow:0_0_0_2px_var(--bg-header)] [.rail_.me-chip_&]:w-8 [.rail_.me-chip_&]:h-8 [.rail_.me-chip_&]:text-[13px] [&:not(amo-x)]:[.list-row-av_&]:w-8.5 [&:not(amo-x)]:[.list-row-av_&]:h-8.5 [&:not(amo-x)]:[.list-row-av_&]:text-[13px] [&.sq]:[border-radius:8px] [&.group]:[background:var(--muted-dot)] [&.group]:[color:#fff] [&:not(amo-x)]:[.msg-av_&]:w-8 [&:not(amo-x)]:[.msg-av_&]:h-8 [&:not(amo-x)]:[.msg-av_&]:text-[13px] [&.ai]:[border-radius:8px] [&:not(amo-x)]:[&.ai]:[background:var(--ai-bg)] [&:not(amo-x)]:[&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:[font-family:var(--font-code)] [&:not(amo-x):not(amo-x)]:[&.ai]:text-[11px] [&.ai]:font-semibold [&:not(amo-x)]:[.person-head_&.big]:w-11 [&:not(amo-x)]:[.person-head_&.big]:h-11 [&:not(amo-x)]:[.person-head_&.big]:text-[17px] [&:not(amo-x):not(amo-x)]:[.group-box_&]:w-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:h-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:text-[12px] [.bd-viewers_&]:-mr-1 [.bd-viewers_&]:[border:2px_solid_var(--panel)] sq group">群</span>;
  return (
    <>
      {groups.length > 0 && <ListSection title="群聊" count={groups.length} />}
      {groups.map((t) => (
        <ListRow
          key={t.id}
          className="chat-row group"
          avatar={groupMark}
          title={titleOf(t)}
          time={timeText(t.updatedAt)}
          sub={t.last ? `${show(t.last.author)}：${preview(t.last)}` : `${shownIn(t).length} 人`}
          badge={t.unread}
          unread={t.unread > 0}
          current={t.id === props.openId}
          onClick={() => props.onOpen(t.id)}
          extra={archive(t)}
        />
      ))}
      <ListSection title="私聊" count={people.length} />
      {people.map((p) => {
        const mine = withPerson(p.name);
        const direct = mine.find((t) => t.kind === "direct");
        const topics = mine.filter((t) => t.kind === "topic").sort((a, b) => a.createdAt - b.createdAt);
        return (
          <div key={p.name} className="person-node flex flex-col" data-person={p.name}>
            <ListRow
              className="chat-row"
              avatar={
                <span className="av-dot relative inline-flex">
                  <Avatar name={p.name} />
                  <span className={`dot w-1.75 h-1.75 [border-radius:50%] flex-none [background:var(--muted-dot)] [&.on]:[background:var(--running)] [&.run]:[background:var(--running)] [&:not(amo-x)]:[&.attn]:[background:var(--attention)] [&:not(amo-x)]:[&.done]:bg-transparent [&.done]:[box-shadow:inset_0_0_0_1.5px_var(--muted-dot)] [&:not(amo-x)]:[&.st-待处理]:[background:var(--attention)] [&:not(amo-x):not(amo-x)]:[&.st-开发中]:[background:var(--primary)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已完成]:[background:var(--running)] [&:not(amo-x):not(amo-x):not(amo-x)]:[&.st-已搁置]:[background:var(--muted-dot)] [.av-dot_&]:absolute [.av-dot_&]:-right-0.25 [.av-dot_&]:-bottom-0.25 [.av-dot_&]:w-2.75 [.av-dot_&]:h-2.75 [.av-dot_&]:[border:2px_solid_var(--bg-nav)] [.list-row_&]:flex-none ${p.online ? "on" : ""}`} title={p.online ? "在线" : "不在线"} />
                </span>
              }
              title={<Who name={p.name} />}
              time={direct ? timeText(direct.updatedAt) : undefined}
              sub={direct?.last ? preview(direct.last) : <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">{p.role || "还没聊过"}</span>}
              badge={direct?.unread}
              unread={!!direct?.unread}
              current={!!direct && direct.id === props.openId}
              onClick={() => (direct ? props.onOpen(direct.id) : props.onChatWith(p.name))}
            />
            {topics.map((t) => (
              <ListRow
                key={t.id}
                className="chat-row kid"
                title={
                  <>
                    <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">话题</span> {t.title}
                  </>
                }
                time={timeText(t.updatedAt)}
                sub={t.last ? preview(t.last) : undefined}
                badge={t.unread}
                unread={t.unread > 0}
                current={t.id === props.openId}
                onClick={() => props.onOpen(t.id)}
                extra={archive(t)}
              />
            ))}
          </div>
        );
      })}
      {!others.length && <div className="list-empty [padding:4px_8px_8px] [font-size:var(--fs-cap)] [color:var(--text-faint)] [line-height:1.6]">还没有其他人。把服务器的地址发给同事，让他们注册。</div>}
      {!!others.length && !people.length && !groups.length && <div className="list-empty [padding:4px_8px_8px] [font-size:var(--fs-cap)] [color:var(--text-faint)] [line-height:1.6]">没有找到「{props.query}」。</div>}
      {archived.length > 0 && (
        <>
          <button type="button" className="nav-fold h-auto border-0 [background:none] text-left [padding:14px_8px_6px] text-[11px] [color:var(--text-faint)] [letter-spacing:0.18em] enabled:hover:[background:none] enabled:hover:[color:var(--text)] [.list-body_&]:flex-none [.list-body_&]:[padding:12px_8px_4px]" onClick={() => setArchOpen(!archOpen)}>
            {archOpen ? "▾" : "▸"} 已归档 {archived.length}
          </button>
          {archOpen &&
            archived.map((t) => (
              <ListRow
                key={t.id}
                className="chat-row kid archived"
                title={
                  <>
                    <span className="tag text-[11px] [padding:0_6px] [border-radius:var(--r-s)] [background:var(--chip)] [color:var(--text-dim)] leading-[18px] whitespace-nowrap [.chat-row.kid_&]:text-[10px] [.chat-row.kid_&]:leading-[17px] [.chat-row.kid_&]:[vertical-align:1px] [&.ai]:[background:var(--ai-bg)] [&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:leading-[16px] [&.agent-label]:[background:var(--ai-bg)] [&.agent-label]:[color:var(--ai)] [&.agent-label]:[border:1px_solid_var(--ai-border)] [.cw-draft-head_&]:[background:var(--ai-bg)] [.cw-draft-head_&]:[color:var(--ai)]">{t.kind === "group" ? "群聊" : "话题"}</span> {titleOf(t) || "普通聊天"}
                  </>
                }
                time={timeText(t.updatedAt)}
                sub={t.last ? preview(t.last) : undefined}
                current={t.id === props.openId}
                onClick={() => props.onOpen(t.id)}
                extra={archive(t, true)}
              />
            ))}
        </>
      )}
    </>
  );
}

/** The groups someone and I are both in (a person's page in 成员). */
export function SharedGroups({ session, name, onOpen }: { session: Session; name: string; onOpen: (id: string) => void }) {
  const { threads, members } = useSession(session);
  const show = useDisplayName();
  const hidden = unlistedNames(members, session.me.name);
  const titleOf = useChatTitle(session.me.name);
  const groups = threads.filter((t) => t.kind === "group" && t.members.includes(name)).sort((a, b) => b.updatedAt - a.updatedAt);
  return (
    <>
      <h3>一起在的群聊 · {groups.length}</h3>
      {groups.map((t) => (
        <button key={t.id} type="button" className="box-row flex items-center gap-2.5 w-full h-auto [padding:9px_12px] [border:1px_solid_var(--border)] [border-radius:var(--r-l)] [background:var(--panel)] mb-1.5 [font-size:var(--fs-sm)] text-left whitespace-normal [button&:hover:not(:disabled)]:[border-color:var(--border-strong)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&_b]:font-semibold [&.dec]:[border-left:3px_solid_var(--running)] group-box" onClick={() => onOpen(t.id)}>
          <span className="avatar inline-grid [place-items:center] flex-none w-7 h-7 [border-radius:50%] [color:#fff] font-semibold text-[13px] [&.small]:w-5 [&.small]:h-5 [&.small]:text-[11px] [img&]:[object-fit:cover] [img&]:[background:var(--chip)] [&:not(amo-x)]:[&.big]:w-18 [&:not(amo-x)]:[&.big]:h-18 [&:not(amo-x)]:[&.big]:text-[30px] [.face_&]:[box-shadow:0_0_0_2px_var(--bg-header)] [.rail_.me-chip_&]:w-8 [.rail_.me-chip_&]:h-8 [.rail_.me-chip_&]:text-[13px] [&:not(amo-x)]:[.list-row-av_&]:w-8.5 [&:not(amo-x)]:[.list-row-av_&]:h-8.5 [&:not(amo-x)]:[.list-row-av_&]:text-[13px] [&.sq]:[border-radius:8px] [&.group]:[background:var(--muted-dot)] [&.group]:[color:#fff] [&:not(amo-x)]:[.msg-av_&]:w-8 [&:not(amo-x)]:[.msg-av_&]:h-8 [&:not(amo-x)]:[.msg-av_&]:text-[13px] [&.ai]:[border-radius:8px] [&:not(amo-x)]:[&.ai]:[background:var(--ai-bg)] [&:not(amo-x)]:[&.ai]:[color:var(--ai)] [&.ai]:[border:1px_solid_var(--ai-border)] [&.ai]:[font-family:var(--font-code)] [&:not(amo-x):not(amo-x)]:[&.ai]:text-[11px] [&.ai]:font-semibold [&:not(amo-x)]:[.person-head_&.big]:w-11 [&:not(amo-x)]:[.person-head_&.big]:h-11 [&:not(amo-x)]:[.person-head_&.big]:text-[17px] [&:not(amo-x):not(amo-x)]:[.group-box_&]:w-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:h-7.5 [&:not(amo-x):not(amo-x)]:[.group-box_&]:text-[12px] [.bd-viewers_&]:-mr-1 [.bd-viewers_&]:[border:2px_solid_var(--panel)] sq group">群</span>
          <span className="grow flex-1 [.group-box_&]:min-w-0 [.group-box_&]:flex [.group-box_&]:flex-col [.group-box_&]:gap-0.25 [.float-head_&]:flex-1">
            <b>{titleOf(t)}</b>
            <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5 ellipsis overflow-hidden text-ellipsis whitespace-nowrap min-w-0">
              {t.members.filter((n) => !hidden.has(n)).length} 人 · {t.members.filter((n) => !hidden.has(n)).map(show).join("、")}
            </span>
          </span>
          {t.archived && <span className="chip">已归档</span>}
        </button>
      ))}
      {!groups.length && <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">没有。在聊天里 @ 别人，就会把那个对话变成群聊。</div>}
    </>
  );
}

function NewTopicDialog({ other, onClose, onNewTopic }: { other: string; onClose: () => void; onNewTopic: (other: string, title: string) => Promise<void> }) {
  const show = useDisplayName();
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const start = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      await onNewTopic(other, title.trim());
      onClose();
    } catch (err) {
      setError(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="新话题"
      sub={`和 ${show(other)} 单独聊一件事；普通聊天还在`}
      onClose={onClose}
      foot={
        <>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || !title.trim()} onClick={() => void start()}>
            开始
          </button>
        </>
      }
    >
      <Field label="话题">
        <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void start()} placeholder="话题，比如：技能表结构" autoFocus />
      </Field>
      {error && <div className="notice [border-radius:var(--r-l)] [padding:8px_12px] [margin:8px_0] [font-size:var(--fs-sm)] flex gap-2 items-center flex-wrap [border:1px_solid_transparent] [&.update]:[background:var(--tint)] [&:not(amo-x)]:[&.update]:[border-color:var(--tint-strong)] [&.update]:justify-between [&.update.compact]:m-0 [&.update.compact]:[padding:3px_4px_3px_10px] [&.server-down]:flex-col [&.server-down]:items-start [&.server-down]:gap-0.5 [.topbar.own_&]:[-webkit-app-region:no-drag] error [.notice&]:[border-color:var(--error-border)] [.strip&:hover:not(:disabled)]:[background:var(--error-bg)]">{error}</div>}
    </Dialog>
  );
}

/** A chat: the plain one with someone, a topic, or a group. */
export function ChatView({ session, thread, toast, onArchive, onNewTopic }: { session: Session; thread: Thread; toast: (text: string) => void; onArchive: (thread: Thread, archived: boolean) => void; onNewTopic: (other: string, title: string) => Promise<void> }) {
  const me = session.me.name;
  const { members } = useSession(session);
  const show = useDisplayName();
  const { messages, error } = useMessages(session, thread.id);
  const other = thread.members.find((n) => n !== me) ?? me;
  const online = members.find((m) => m.name === other)?.online;
  const [dialog, setDialog] = useState<"add" | "rename" | "topic" | null>(null);
  const group = thread.kind === "group";
  const hidden = unlistedNames(members, me);
  const shown = thread.members.filter((n) => !hidden.has(n));
  const title = useChatTitle(me)(thread);

  const copyAll = async () => {
    if (!messages) return;
    await copyText(threadAsText(thread, messages));
    toast("已复制这个对话，可以贴给 AI");
  };
  const leave = async () => {
    try {
      await session.client.leave(thread.id);
      toast(`已退出「${title}」`);
    } catch (err) {
      toast(errorText(err));
    }
  };

  return (
    <section className="view flex-1 min-w-0 min-h-0 flex flex-col [&.session-view]:flex-row relative" aria-label={group ? title : other}>
      <header className="page-head flex items-center gap-3 [border-bottom:1px_solid_var(--border)] [&.with-tabs]:[border-bottom:none] [&.with-tabs]:pb-1 min-h-15 [padding:10px_16px_10px_20px] [background:var(--panel)]">
        <div className="head-main flex-1 min-w-0 flex flex-col gap-0.5">
          <h1 className="head-title m-0 [font-family:var(--font-display)] [line-height:1.3] overflow-hidden text-ellipsis whitespace-nowrap text-[18px] font-semibold [.head-title-row_&]:min-w-0">{group || thread.kind === "topic" ? title : <Who name={other} />}</h1>
          <div className="head-meta flex items-center flex-wrap [color:var(--text-dim)] [gap:4px_8px] [font-size:var(--fs-cap)] [&_code.branch]:ml-1">
            <span className="page-crumb [font-size:var(--fs-cap)] [color:var(--text-dim)] [&_button.link]:[font-size:var(--fs-cap)]">{group ? "群聊" : thread.kind === "topic" ? <>和 <Who name={other} /> 的话题</> : "私聊"}</span>
            {group ? (
              <span className="faces inline-flex items-center gap-0.5">
                {shown.map((n) => (
                  <span key={n} className="face -mr-1" title={show(n)}>
                    <Avatar name={n} small />
                  </span>
                ))}
                <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">{shown.length} 人</span>
              </span>
            ) : (
              <span className={`conn-chip inline-flex items-center gap-1.25 [font-size:var(--fs-cap)] [color:var(--text-faint)] whitespace-nowrap [&.offline]:[color:var(--error-text)] [&.offline]:font-semibold [.topbar.own_&]:[-webkit-app-region:no-drag] [.me-lines_&]:text-[11px] [.topbar_&]:[font-size:var(--fs-cap)] [.topbar_&]:[color:var(--text-dim)] [.topbar_&]:mr-2 [.topbar_&.offline]:[color:var(--error-text)] ${online ? "online" : ""}`}>
                <span className="conn-dot w-1.75 h-1.75 [border-radius:50%] [background:var(--muted-dot)] flex-none [.online_>_&]:[background:var(--running)] [&:not(amo-x)]:[.offline_>_&]:[background:var(--error)] [.connecting_>_&]:[animation:pulse_1.2s_ease-in-out_infinite] [.checking_>_&]:[animation:pulse_1.2s_ease-in-out_infinite]" />
                {online ? "在线" : "不在线"}
              </span>
            )}
            {thread.archived && <span className="chip">已归档</span>}
          </div>
        </div>
        <div className="head-actions flex items-center gap-1.5 flex-none flex-wrap justify-end">
          <button type="button" onClick={() => setDialog("add")} title={group ? "拉更多人进群" : "拉人进来，这个对话会变成群聊（他们能看到之前的内容）"}>
            ＋ 拉人
          </button>
          {!group && (
            <button type="button" onClick={() => setDialog("topic")} title={`和 ${show(other)} 另开一个话题，单独聊一件事`}>
              ＋ 新话题
            </button>
          )}
          {thread.kind !== "direct" && (
            <button type="button" onClick={() => setDialog("rename")}>
              改名
            </button>
          )}
          {thread.kind !== "direct" && (
            <button type="button" onClick={() => onArchive(thread, !thread.archived)} title={thread.archived ? "放回左边的列表" : "收起到「已归档」，只影响你自己；有新消息会回来"}>
              {thread.archived ? "放回列表" : "归档"}
            </button>
          )}
          {group && (
            <button type="button" onClick={() => void leave()}>
              退出群聊
            </button>
          )}
          <button type="button" onClick={() => void copyAll()} title="复制这个对话，贴给 AI">
            复制对话
          </button>
        </div>
      </header>
      <MessageList messages={messages} error={error} me={me} questions={[]} refOf={(m) => ({ text: messageRef(m.seq, { name: group || thread.kind === "topic" ? title : show(other) }), what: `这条消息（#${m.seq}）` })} empty={group ? "群聊里还没有消息。" : thread.kind === "topic" ? `新话题「${thread.title}」，说点什么吧。` : "还没有消息，说点什么吧。"} />
      <MentionComposer session={session} thread={thread} people={listedOthers(members, me)} toast={toast} />
      {dialog === "add" && <AddPeopleDialog session={session} thread={thread} onClose={() => setDialog(null)} toast={toast} />}
      {dialog === "rename" && <RenameDialog session={session} thread={thread} onClose={() => setDialog(null)} toast={toast} />}
      {dialog === "topic" && <NewTopicDialog other={other} onClose={() => setDialog(null)} onNewTopic={onNewTopic} />}
    </section>
  );
}

/** The box with @: typing @ offers people; @-ing someone not in the chat asks to bring them in first. */
function MentionComposer({ session, thread, people, toast }: { session: Session; thread: Thread; people: Member[]; toast: (t: string) => void }) {
  const show = useDisplayName();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState<{ from: number; query: string } | null>(null);
  const [confirm, setConfirm] = useState<string[] | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const title = useChatTitle(session.me.name)(thread);
  useEffect(() => setText(""), [thread.id]);

  const mentioned = useMemo(() => people.filter((p) => text.includes(`@${p.name}`)).map((p) => p.name), [text, people]);
  const outside = mentioned.filter((n) => !thread.members.includes(n));
  const choices = pick ? people.filter((p) => !pick.query || p.name.includes(pick.query) || p.nick.includes(pick.query)).slice(0, 8) : [];

  const onChange = (value: string, caret: number) => {
    setText(value);
    const at = value.lastIndexOf("@", caret - 1);
    const word = at >= 0 ? value.slice(at + 1, caret) : "";
    setPick(at >= 0 && (at === 0 || /\s/.test(value[at - 1]!)) && !/\s/.test(word) ? { from: at, query: word } : null);
  };
  const choose = (name: string) => {
    if (!pick) return;
    const caret = box.current?.selectionStart ?? text.length;
    const next = `${text.slice(0, pick.from)}@${name} ${text.slice(caret)}`;
    setText(next);
    setPick(null);
    box.current?.focus();
  };
  const send = async (bringIn: string[] = []) => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(true);
    setError(null);
    try {
      if (bringIn.length) await session.client.addMembers(thread.id, bringIn);
      await session.client.send(thread.id, { kind: "text", body, mentions: mentioned.length ? mentioned : undefined });
      setText("");
      setConfirm(null);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const trySend = () => (outside.length ? setConfirm(outside) : void send());
  const key = (e: KeyboardEvent) => {
    if (pick && choices.length && (e.key === "Enter" || e.key === "Tab")) {
      e.preventDefault();
      return choose(choices[0]!.name);
    }
    if (e.key === "Escape") setPick(null);
    if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      trySend();
    }
  };
  return (
    <div className="dock flex-none flex flex-col gap-2 [max-height:50vh] overflow-y-auto [margin:0_16px_14px_20px] [padding:10px_12px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [&.composer]:p-0 [&.composer]:gap-0 [&.composer]:overflow-visible [&.composer]:[max-height:none] [&.composer:focus-within]:[border-color:var(--primary)] [&.composer_textarea]:min-h-13.5 [&.composer_textarea]:border-0 [&.composer_textarea]:[box-shadow:none] [&.composer_textarea]:bg-transparent [&.composer_textarea]:[padding:10px_12px_4px] [&.composer_textarea]:resize-none [&.composer_textarea:hover]:min-h-13.5 [&.composer_textarea:hover]:border-0 [&.composer_textarea:hover]:[box-shadow:none] [&.composer_textarea:hover]:bg-transparent [&.composer_textarea:hover]:[padding:10px_12px_4px] [&.composer_textarea:hover]:resize-none [&.composer_textarea:focus]:min-h-13.5 [&.composer_textarea:focus]:border-0 [&.composer_textarea:focus]:[box-shadow:none] [&.composer_textarea:focus]:bg-transparent [&.composer_textarea:focus]:[padding:10px_12px_4px] [&.composer_textarea:focus]:resize-none [.cw-dock_&]:m-0 composer [&_textarea]:resize-none mention-box relative">
      {pick && choices.length > 0 && (
        <div className="mention-pop [-webkit-app-region:no-drag] absolute left-6 [bottom:calc(100%_-_6px)] z-30 min-w-60 p-1 [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--menu-bg)] [box-shadow:0_12px_32px_var(--shadow)] flex flex-col [&_button]:border-0 [&_button]:[background:none] [&_button]:justify-start [&_button]:flex [&_button]:items-center [&_button]:gap-2 [&_button]:h-8 [&_button]:text-left [&_button:first-child]:[background:var(--menu-hover)] [&_button:hover:not(:disabled)]:[background:var(--menu-hover)]" role="listbox">
          {choices.map((p) => (
            <button key={p.name} type="button" role="option" onMouseDown={(e) => e.preventDefault()} onClick={() => choose(p.name)}>
              <Avatar name={p.name} small />
              <Who name={p.name} />
              {!thread.members.includes(p.name) && <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">不在这里，发出时会问你要不要拉进来</span>}
            </button>
          ))}
        </div>
      )}
      <textarea
        ref={box}
        value={text}
        onChange={(e) => onChange(e.target.value, e.target.selectionStart)}
        onKeyDown={key}
        placeholder={thread.kind === "group" ? `发到「${title}」…（@ 某人会提醒他）` : `发给 ${show(thread.members.find((n) => n !== session.me.name) ?? "")}…（@ 别人会把他拉进来，变成群聊）`}
        rows={2}
      />
      <div className="acts flex gap-2 justify-end items-center flex-wrap [&_.why]:mr-auto [&_.why]:[font-size:var(--fs-cap)] [&_.why]:[color:var(--text-faint)] [.relay-note-draft_&]:flex [.relay-note-draft_&]:items-center [.relay-note-draft_&]:gap-1.5 [.dock.composer_&]:[padding:4px_6px_6px_12px] [.dock.composer_&_button]:h-7 [.dock_&_.why]:text-[11px] [.cw-composer_&_.small.ghost]:flex-none [.cw-composer_&_.why]:flex-1 [.cw-composer_&_.why]:min-w-0 [.cw-composer_&_.why]:overflow-hidden [.cw-composer_&_.why]:text-ellipsis [.cw-composer_&_.why]:whitespace-nowrap">
        <span className="why">{error ? <span className="error">{error}</span> : mentioned.length ? `会提醒 ${mentioned.map(show).join("、")}` : "Ctrl+Enter 发送 · 支持 Markdown · 输入 @ 提到某人"}</span>
        <button type="button" className="primary" disabled={busy || !text.trim()} onClick={trySend}>
          发送
        </button>
      </div>
      {confirm && (
        <Dialog
          title={thread.kind === "group" ? "拉人进群" : "变成群聊"}
          onClose={() => setConfirm(null)}
          foot={
            <>
              <button type="button" onClick={() => setConfirm(null)}>
                取消
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => void send(confirm)}>
                拉进来并发送
              </button>
            </>
          }
        >
          <p className="lead-p m-0">
            {confirm.map(show).join("、")} 还不在这个对话里。
            {thread.kind === "group" ? "拉进群后，他们能看到群里之前的消息。" : "拉进来后，这个对话会变成群聊，他们能看到之前的内容；你们俩以后的普通聊天会另开一个。"}
          </p>
        </Dialog>
      )}
    </div>
  );
}

function AddPeopleDialog({ session, thread, onClose, toast }: { session: Session; thread: Thread; onClose: () => void; toast: (t: string) => void }) {
  const { members } = useSession(session);
  const show = useDisplayName();
  const outside = listedOthers(members, session.me.name).filter((m) => !thread.members.includes(m.name));
  const [chosen, setChosen] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      await session.client.addMembers(thread.id, chosen);
      onClose();
      toast(`已拉 ${chosen.map(show).join("、")} 进来`);
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title={thread.kind === "group" ? "拉人进群" : "拉人，变成群聊"}
      sub={thread.kind === "group" ? "他们能看到群里之前的消息" : "这个对话会变成群聊，新的人能看到之前的内容"}
      onClose={onClose}
      foot={
        <>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || !chosen.length} onClick={() => void go()}>
            拉进来
          </button>
        </>
      }
    >
      {outside.length ? (
        <div className="pick flex flex-wrap gap-1.5 [&_button]:h-8 [&_button]:[padding:0_12px] [&_button]:[border-radius:var(--r-l)] [&_button]:[color:var(--text-dim)] [&_button]:inline-flex [&_button]:items-center [&_button]:gap-1.75 [&_button:hover:not(:disabled)]:[color:var(--text)] [&_button.on]:[border-color:var(--primary)] [&_button.on]:[background:var(--tint)] [&_button.on]:[color:var(--text)] [&_button.on]:font-semibold [&_button.on]:[box-shadow:inset_0_0_0_1px_var(--primary)] [&_button.on:hover]:[border-color:var(--primary)] [&_button.on:hover]:[background:var(--tint)] [&_button.on:hover]:[color:var(--text)] [&_button.on:hover]:font-semibold [&_button.on:hover]:[box-shadow:inset_0_0_0_1px_var(--primary)] [.viewer-title_&_button]:h-6.5 [.viewer-title_&_button]:[padding:0_9px] [.viewer-title_&_button]:[font-size:var(--fs-cap)] [.viewer-title_&_button]:[font-family:var(--font-ui)]">
          {outside.map((m) => (
            <button key={m.name} type="button" className={chosen.includes(m.name) ? "on" : ""} aria-pressed={chosen.includes(m.name)} onClick={() => setChosen((c) => (c.includes(m.name) ? c.filter((x) => x !== m.name) : [...c, m.name]))}>
              <Avatar name={m.name} small />
              <Who name={m.name} />
            </button>
          ))}
        </div>
      ) : (
        <div className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">大家都在这里了。</div>
      )}
    </Dialog>
  );
}

function RenameDialog({ session, thread, onClose, toast }: { session: Session; thread: Thread; onClose: () => void; toast: (t: string) => void }) {
  const [title, setTitle] = useState(useChatTitle(session.me.name)(thread));
  const go = async () => {
    try {
      await session.client.rename(thread.id, title.trim());
      onClose();
    } catch (err) {
      toast(errorText(err));
    }
  };
  return (
    <Dialog
      title={thread.kind === "group" ? "群聊改名" : "话题改名"}
      onClose={onClose}
      foot={
        <>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={!title.trim()} onClick={() => void go()}>
            保存
          </button>
        </>
      }
    >
      <Field label="名字">
        <input value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void go()} autoFocus />
      </Field>
    </Dialog>
  );
}
