import { useEffect, useMemo, useState } from "react";
import { canHandToStudio, toMySession } from "./coworkHandoff.js";
import { agentOf, CoworkComposer, CoworkMessages, DraftCard, subState, useCowork } from "./CoworkChat.js";
import { useDisplayName } from "./bits.js";
import { Dialog } from "./Dialog.js";
import { copyRef } from "./RefChips.js";
import { subRef } from "./refs.js";
import { errorText, useMessages } from "./Messages.js";
import type { Answer, CoworkSession, Question } from "./shared.js";

// A 子会话's window (2026-11-23, plans/cowork.md 第 9 条): floats over the 协作 page, several at once. Its rounds; the
// person asked answers the questions one by one; anyone in the 协作 writes in (插话 — @ an AI to wake it); the asker or
// the person asked settles it (定下结论, into 已定的事); 在白板上看 shows its card; 转到我的会话 takes it to my Studio
// (coworkHandoff.ts: through the shell's 在 Studio 里打开; copied when no Studio here takes it).

export function SubSessionBody({ sub }: { sub: CoworkSession }) {
  const { session, cowork, data, me, toast, openBoard } = useCowork();
  const show = useDisplayName();
  const thread = session.snapshot.threads.find((t) => t.id === sub.id);
  const { messages, error } = useMessages(session, sub.id);
  const [typing, setTyping] = useState(false);
  const [concluding, setConcluding] = useState(false);
  const st = subState(sub, show, me);
  const asker = sub.agent ? (agentOf(cowork, sub.agent)?.name ?? `${show(sub.from)} 的 AI`) : show(sub.from);
  // The questions of the latest round (the request's, or a follow-up's that asked more).
  const round = useMemo<Question[]>(() => [...(messages ?? [])].reverse().find((m) => m.kind !== "reply" && m.questions?.length)?.questions ?? [], [messages]);
  const rounds = (messages ?? []).filter((m) => m.kind === "request" || (m.kind === "text" && m.questions?.length) || m.kind === "reply").length;
  const mayConclude = sub.state !== "done" && !cowork.endedAt && (sub.from === me || sub.to === me);
  const answering = sub.state !== "done" && sub.waitingOn === me && sub.to === me && round.length > 0;
  const drafts = data.drafts.filter((d) => d.state === "pending" && d.threadId === sub.id);
  const device = session.snapshot.device?.id ?? null;
  const [studio, setStudio] = useState(false);
  useEffect(() => {
    let alive = true;
    void canHandToStudio(device, sub.id).then((v) => alive && setStudio(v));
    return () => void (alive = false);
  }, [device, sub.id]);

  const hand = async () => {
    if (!thread || !messages) return;
    try {
      const r = await toMySession(device, cowork, thread, messages);
      toast(r.sent ? "在 Studio 里选一个会话（或新开一个任务）接手它" : `${r.why ? `${r.why}。` : ""}已复制这个子会话的全文，贴进你的 Studio 会话`);
    } catch (err) {
      toast(errorText(err));
    }
  };
  return (
    <div className="cw-sub flex-1 min-h-0 flex flex-col">
      <div className="cw-sub-head flex-none flex flex-col gap-2 [padding:10px_14px] [border-bottom:1px_solid_var(--border)]">
        <div className="cw-sub-meta flex items-center gap-2 flex-wrap text-[12px] [color:var(--text-dim)]">
          <span>
            {asker} 问 → {show(sub.to)}
          </span>
          <span className={`cw-state flex-none text-[11px] [padding:0_7px] leading-[18px] [border-radius:var(--r-s)] [border:1px_solid_var(--border)] [color:var(--text-dim)] whitespace-nowrap [&.wait]:[color:var(--text)] [&.wait]:[background:var(--attention-bg)] [&.wait]:[border-color:var(--attention-border)] [&:not(amo-x)]:[&.done]:[color:var(--running-text,var(--running))] [&:not(amo-x)]:[&.done]:[border-color:var(--running)] ${st.cls}`}>{st.word}</span>
          <span className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal">{rounds} 轮</span>
        </div>
        <div className="cw-sub-acts flex gap-1.5 flex-wrap">
          <button type="button" className="small primary" onClick={() => void hand()} title={studio ? "到这台电脑的 Studio 里选一个会话（或新开一个任务）接手：全文送进去，那个会话也拉进这个协作" : "这台电脑上没有开着的 Studio：复制全文，贴进你的会话"}>
            转到我的会话
          </button>
          <button type="button" className="small" onClick={() => openBoard(sub.id)}>
            在白板上看
          </button>
          <button type="button" className="small ghost [button&]:[border-color:transparent] [button&]:bg-transparent [button&]:[color:var(--text-dim)] [button&:hover:not(:disabled)]:[border-color:transparent] [button&:hover:not(:disabled)]:[background:var(--chip)] [button&:hover:not(:disabled)]:[color:var(--text)]" onClick={() => copyRef(subRef(sub, cowork.id), `子会话「${sub.title}」`, toast)} title="复制一行引用（标题、thread:<id> 和它的协作），贴进聊天或 AI 会话里都认得">
            复制引用
          </button>
          {mayConclude && (
            <button type="button" className="small" onClick={() => setConcluding(true)}>
              定下结论…
            </button>
          )}
        </div>
        {sub.conclusion && (
          <div className="cw-conclusion [padding:6px_10px] [border-radius:var(--r-m)] [background:var(--tint)] text-[13px]">
            <b>结论</b> {sub.conclusion}
          </div>
        )}
      </div>
      <CoworkMessages threadId={sub.id} messages={messages} error={error} typing={typing} empty="还没有消息。" after={drafts.map((d) => <DraftCard key={d.id} draft={d} />)} />
      {answering && <AnswerForm threadId={sub.id} questions={round} asker={asker} />}
      {sub.state !== "done" && !cowork.endedAt && <CoworkComposer threadId={sub.id} placeholder="插话或回答…（协作里的人都能看到；@ 谁就叫醒谁，AI 也一样）" onTyping={setTyping} />}
      {concluding && <ConcludeDialog sub={sub} onClose={() => setConcluding(false)} />}
    </div>
  );
}

/** The person asked answers this round's questions one by one (as a reply: back to the asker). */
function AnswerForm({ threadId, questions, asker }: { threadId: string; questions: Question[]; asker: string }) {
  const { session, toast } = useCowork();
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [texts, setTexts] = useState<Record<string, string>>({});
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const answers: Answer[] = questions.map((q) => ({ questionId: q.id, choice: choice[q.id] || undefined, text: texts[q.id]?.trim() || undefined })).filter((a) => a.choice || a.text);
  const send = async () => {
    setBusy(true);
    try {
      await session.client.send(threadId, { kind: "reply", answers });
      toast(`已回答，回到 ${asker} 手里`);
      setOpen(false);
      setChoice({});
      setTexts({});
    } catch (err) {
      toast(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  if (!open)
    return (
      <div className="cw-answer-bar [.cw-sub_&]:[margin:0_12px_12px] flex items-center justify-between gap-2 [padding:8px_12px] [border-radius:var(--r-l)] [background:var(--attention-bg)] [border:1px_solid_var(--attention-border)] text-[13px]">
        <span>等你回答 {questions.length} 个问题</span>
        <button type="button" className="small primary" onClick={() => setOpen(true)}>
          逐条回答
        </button>
      </div>
    );
  return (
    <div className="dock flex-none flex flex-col gap-2 [max-height:50vh] overflow-y-auto [margin:0_16px_14px_20px] [padding:10px_12px] [border:1px_solid_var(--border-strong)] [border-radius:var(--r-l)] [background:var(--panel)] [&.composer]:p-0 [&.composer]:gap-0 [&.composer]:overflow-visible [&.composer]:[max-height:none] [&.composer:focus-within]:[border-color:var(--primary)] [&.composer_textarea]:min-h-13.5 [&.composer_textarea]:border-0 [&.composer_textarea]:[box-shadow:none] [&.composer_textarea]:bg-transparent [&.composer_textarea]:[padding:10px_12px_4px] [&.composer_textarea]:resize-none [&.composer_textarea:hover]:min-h-13.5 [&.composer_textarea:hover]:border-0 [&.composer_textarea:hover]:[box-shadow:none] [&.composer_textarea:hover]:bg-transparent [&.composer_textarea:hover]:[padding:10px_12px_4px] [&.composer_textarea:hover]:resize-none [&.composer_textarea:focus]:min-h-13.5 [&.composer_textarea:focus]:border-0 [&.composer_textarea:focus]:[box-shadow:none] [&.composer_textarea:focus]:bg-transparent [&.composer_textarea:focus]:[padding:10px_12px_4px] [&.composer_textarea:focus]:resize-none [&:not(amo-x)]:[.cw-dock_&]:m-0 reply-form cw-answer [.cw-sub_&]:[margin:0_12px_12px] [&:not(amo-x)]:[max-height:50%] [&:not(amo-x)]:overflow-auto">
      {questions.map((q, i) => (
        <div key={q.id} className="rq grid [grid-template-columns:minmax(150px,30%)_1fr] items-center [gap:4px_12px] [&_input]:[min-height:var(--ctl-s)] [&_input]:[padding:2px_8px]">
          <div className="rq-text flex gap-2 items-center [font-size:var(--fs-sm)]">
            <span className="rq-n w-4.5 h-4.5 [border-radius:50%] inline-grid [place-items:center] [background:var(--text)] [color:var(--panel)] text-[11px] font-bold flex-none">{i + 1}</span>
            {q.text}
          </div>
          <div>
            {q.options && (
              <div className="options flex flex-wrap gap-1.25 [margin:4px_0] [.rq_&]:m-0">
                {q.options.map((o) => (
                  <button key={o} type="button" className={`opt inline-flex items-center h-6 [padding:0_10px] [border:1px_solid_var(--border-strong)] [border-radius:999px] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-cap)] [button&:hover:not(:disabled)]:[border-color:var(--primary)] [button&:hover:not(:disabled)]:[background:var(--panel)] [&.on]:[background:var(--primary)] [&.on]:[border-color:var(--primary)] [&.on]:[color:var(--on-primary)] [&:not(amo-x)]:[button&.on:hover]:[background:var(--primary)] [button&.on:hover]:[border-color:var(--primary)] [button&.on:hover]:[color:var(--on-primary)] ${choice[q.id] === o ? "on" : ""}`} onClick={() => setChoice((c) => ({ ...c, [q.id]: c[q.id] === o ? "" : o }))}>
                    {o}
                  </button>
                ))}
              </div>
            )}
            <input value={texts[q.id] ?? ""} onChange={(e) => setTexts((t) => ({ ...t, [q.id]: e.target.value }))} placeholder={q.options ? "补充说明，或写自己的答案" : "你的回答"} aria-label={`回答：${q.text}`} />
          </div>
        </div>
      ))}
      <div className="acts flex gap-2 justify-end items-center flex-wrap [&_.why]:mr-auto [&_.why]:[font-size:var(--fs-cap)] [&_.why]:[color:var(--text-faint)] [.relay-note-draft_&]:flex [.relay-note-draft_&]:items-center [.relay-note-draft_&]:gap-1.5 [.dock.composer_&]:[padding:4px_6px_6px_12px] [.dock.composer_&_button]:h-7 [.dock_&_.why]:text-[11px] [.cw-composer_&_.small.ghost]:flex-none [.cw-composer_&_.why]:flex-1 [.cw-composer_&_.why]:min-w-0 [.cw-composer_&_.why]:overflow-hidden [.cw-composer_&_.why]:text-ellipsis [.cw-composer_&_.why]:whitespace-nowrap">
        <span className="why">回答后回到 {asker} 手里</span>
        <button type="button" onClick={() => setOpen(false)}>
          收起
        </button>
        <button type="button" className="primary" disabled={busy || !answers.length} onClick={() => void send()}>
          回答
        </button>
      </div>
    </div>
  );
}

function ConcludeDialog({ sub, onClose }: { sub: CoworkSession; onClose: () => void }) {
  const { session, cowork, toast } = useCowork();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await session.client.concludeCowork(cowork.id, sub.id, text.trim());
      session.putEvent(r.event);
      toast("结论记进了「已定的事」");
      onClose();
    } catch (err) {
      toast(errorText(err));
      setBusy(false);
    }
  };
  return (
    <Dialog
      title="定下结论"
      sub={sub.title}
      onClose={onClose}
      foot={
        <>
          <button type="button" onClick={onClose}>
            取消
          </button>
          <button type="button" className="primary" disabled={busy || !text.trim()} onClick={() => void save()}>
            定下
          </button>
        </>
      }
    >
      <p className="muted [color:var(--text-faint)] [.conn-bar_&]:[flex-basis:100%] [.faces_&]:ml-2.5 [.xfer-title_&]:flex-none [.xfer-title_&]:[font-size:var(--fs-cap)] [.xfer-file_&]:flex-none [.person-view_.pane_h3_&]:[font-family:var(--font-ui)] [.person-view_.pane_h3_&]:font-normal tiny [font-size:var(--fs-cap)] [.xfer-person_.muted&]:pl-7 [.cw-person-text_&]:overflow-hidden [.cw-person-text_&]:text-ellipsis [.cw-person-text_&]:whitespace-nowrap [.cw-event_.link&]:ml-1.5">子会话就此结束，结论记进协作的「已定的事」，所有人和 AI 都看得到。</p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={4} placeholder="定了什么，比如：回落 1.2 秒线性，回落期间不能开火" aria-label="结论" autoFocus />
    </Dialog>
  );
}
