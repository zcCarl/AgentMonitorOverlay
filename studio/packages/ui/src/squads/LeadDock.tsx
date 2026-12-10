import { Button } from "../orca/components/ui/button.js";
import { Input } from "../orca/components/ui/input.js";
import { Textarea } from "../orca/components/ui/textarea.js";
import { useState, type KeyboardEvent } from "react";
import type { DecisionRequest, Session, SquadView } from "@amo-studio/protocol";
import { useSessionLatest } from "../board/sessionLatest.js";
import { call, type HostLink } from "../host/client.js";
import { readStoredJson, writeStoredJson } from "../lib/stored.js";
import { useOriginWho } from "../chat/originWho.js";
import { ackStuck, useStuckAcks } from "./ack.js";
import { isStuck, leadAsks, personName, squadNow, stuckKey, type LeadAsk } from "./model.js";

// 领队输入框上面的卡片区 (R4-14 第 1 步, 2026-12-08, plans/done/lead-talk.md; the user: 回来看到的是领队回了好几件别的事，还反复说
// 「3 个问题在等你」): what the 小队 waits for the person with, kept in place over the 领队's composer instead of told again in
// its replies. A member’s decision is answered here, and its native requests link to its conversation.

const FOLDED = "amo.leadDockFolded";
const ROWS = 3;
const STUCK_ROWS = 2;
/** What is being written on a card, kept while it is folded or another session is looked at. */
const drafts = new Map<string, string>();

const foldedLeads = (): string[] => {
  const v = readStoredJson(FOLDED);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
};

export function LeadDock({ link, squad, sessions, decisions, onJump }: { link: HostLink; squad: SquadView; sessions: readonly Session[]; decisions: readonly DecisionRequest[]; onJump(sessionId: string): void }) {
  const acked = useStuckAcks();
  const now = squadNow(squad, sessions, acked);
  const stuck = now.people.filter(isStuck);
  const asks = leadAsks(now, decisions);
  const latest = useSessionLatest(link, asks.flatMap((a) => (!a.card && !a.wait && a.x.s ? [a.x.s] : [])));
  const leadId = squad.lead.sessionId;
  const [folded, setFolded] = useState(() => foldedLeads().includes(leadId));
  // undefined: not chosen yet — the only question stands open, several are a row each.
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const [all, setAll] = useState(false);
  const [allStuck, setAllStuck] = useState(false);
  if (!stuck.length && !asks.length) return null;

  const fold = () => {
    const next = !folded;
    setFolded(next);
    writeStoredJson(FOLDED, [...foldedLeads().filter((id) => id !== leadId), ...(next ? [leadId] : [])].slice(-100));
  };
  const title = "待处理";
  const pickedHere = asks.some((a) => a.key === picked) ? picked : undefined;
  const openKey = pickedHere ?? (asks.length === 1 && picked !== null ? asks[0]!.key : null);
  // The open one is never among 「还有 N 个」.
  const shown = all ? asks : asks.filter((a, i) => i < ROWS || a.key === openKey);
  return (
    <div className="lead-dock" data-testid="lead-dock">
      {(allStuck ? stuck : stuck.slice(0, STUCK_ROWS)).map((x) => (
        <div key={x.p.sessionId} className="lead-stuck" role="status" data-testid="lead-stuck" data-session={x.p.sessionId}>
          <span className="lead-stuck-text" title={x.p.stuck}>
            <b>✕ 卡住：{personName(x.p).main}</b>
            {x.p.stuck && <span> {x.p.stuck}</span>}
          </span>
          <Button variant="ghost" size="xs" type="button" className="btn-ghost small" onClick={() => onJump(x.p.sessionId)} title="打开这个队员的对话" data-testid="lead-stuck-open">
            看
          </Button>
          <Button variant="ghost" size="xs" type="button" className="btn-ghost small" onClick={() => ackStuck(stuckKey(x))} title="收起这一条；它再卡住时会再出现" data-testid="lead-stuck-ack">
            知道了
          </Button>
        </div>
      ))}
      {!allStuck && stuck.length > STUCK_ROWS && (
        <Button variant="ghost" size="xs" type="button" className="lead-more" onClick={() => setAllStuck(true)}>
          还有 {stuck.length - STUCK_ROWS} 个卡住
        </Button>
      )}
      {asks.length > 0 && (
        <section className="lead-asks" aria-label={title} data-testid="lead-asks" data-folded={folded || undefined}>
          <Button variant="ghost" size="xs" type="button" className="lead-asks-head" aria-expanded={!folded} onClick={fold} data-testid="lead-asks-fold">
            <span>
              {title} {asks.length}
            </span>
            <small>{folded ? asks.map((a) => a.about).join("、") : ""}</small>
            <span aria-hidden="true">{folded ? "▸" : "▾"}</span>
          </Button>
          {!folded && (
            <div className="lead-asks-list">
              {shown.map((a) =>
                a.card ? (
                  <DecisionAsk key={`${a.key}:${a.card.editedAt ?? ""}`} link={link} a={a} card={a.card} open={a.key === openKey} onOpen={(open) => setPicked(open ? a.key : null)} onJump={onJump} />
                ) : (
                  <div key={a.key} className="lead-ask lead-ask-row" data-testid="lead-ask" data-session={a.x.p.sessionId} data-wait={a.wait?.kind}>
                    <span className="lead-ask-line">
                      <From a={a} />
                      <span className="lead-ask-text">{a.wait?.text ?? (latest.get(a.x.p.sessionId)?.text || (a.x.stand === "approval" ? "正在等你批准" : "停下来等你回答"))}</span>
                    </span>
                    <Button variant="ghost" size="xs" type="button" className="lead-quick" onClick={() => onJump(a.x.p.sessionId)} title={a.wait ? (a.wait.kind === "relay" ? "到它的对话里看全文，决定发不发" : "到它的对话里看全文，决定送不送进去") : "它停下来等着：到它的对话里回答"} data-testid="lead-ask-go">
                      {a.wait ? "去看" : a.x.stand === "approval" ? "去批准" : "去回答"}
                    </Button>
                  </div>
                ),
              )}
              {shown.length < asks.length && (
                <Button variant="ghost" size="xs" type="button" className="lead-more" onClick={() => setAll(true)} data-testid="lead-asks-more">
                  还有 {asks.length - shown.length} 个
                </Button>
              )}
            </div>
          )}
        </section>
      )}
    </div>
  );
}

/**
 * Whose question and about what: 「队员」 marks one its 领队 did not ask. `to`: the 队员 it is about, whose name then opens it
 * (R5-8, the user: 卡片…标出是哪个队员、能跳过去) — the one asking, or the one on the work the 领队's card names.
 */
function From({ a, to, onJump }: { a: LeadAsk; to?: string | null; onJump?(sessionId: string): void }) {
  return (
    <span className="lead-ask-from" title={a.own ? `领队在问你：${a.about}` : `${a.wait ? "队员在等你" : "队员自己在问你"}：${a.about}${a.wait ? "" : "\n回答直接发给它，不经过领队"}`}>
      {!a.own && <span className="sq-tag">队员</span>}
      {to && onJump ? (
        <Button variant="ghost" size="xs" type="button" className="lead-ask-who" onClick={() => onJump(to)} title={`打开「${a.about}」的对话`} data-testid="lead-ask-who">
          {a.about} ›
        </Button>
      ) : (
        <b>{a.about}</b>
      )}
    </span>
  );
}

export function DecisionAsk({ link, a, card, open, onOpen, onJump }: { link: HostLink; a: LeadAsk; card: DecisionRequest; open: boolean; onOpen(open: boolean): void; onJump(sessionId: string): void }) {
  const who = useOriginWho();
  // A 队员's own card: that 队员. The 领队's: the 队员 on the work it names, if there is one.
  const to = a.own ? (card.squad?.item && who ? who.byItem(card.squad.item) : null) : a.x.p.sessionId;
  const [text, setTextState] = useState(() => drafts.get(card.id) ?? "");
  // 不答了 asks why first, as the popup card does; null: not asked for.
  const [why, setWhy] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const setText = (v: string) => {
    setTextState(v);
    if (v) drafts.set(card.id, v);
    else drafts.delete(card.id);
  };
  // Gone once the Host says it is answered; until then nothing on it is pressed twice.
  const send = (go: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    go().then(
      () => drafts.delete(card.id),
      (err: unknown) => {
        setError(err instanceof Error ? err.message : String(err));
        setBusy(false);
      },
    );
  };
  const answer = (value: string) => value.trim() && send(() => call(link, "POST /api/decisions/:id/answer", { id: card.id }, { answer: value.trim() }));
  const decline = () => send(() => call(link, "POST /api/decisions/:id/decline", { id: card.id }, why?.trim() ? { reason: why.trim() } : {}));
  const [title = "", ...rest] = card.question.split(/\n\s*\n/);
  const options = card.options;
  const onEnter = (go: () => void, back?: () => void) => (e: KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!busy) go();
    } else if (e.key === "Escape" && back) {
      e.preventDefault();
      back();
    }
  };
  const failed = error && (
    <span className="form-error" role="alert">
      {error}
    </span>
  );

  if (!open)
    return (
      <div className="lead-ask" data-testid="lead-ask" data-session={card.sessionId}>
        <div className="lead-ask-row">
          <Button variant="ghost" size="xs" type="button" className="lead-ask-line" aria-expanded={false} onClick={() => onOpen(true)} title={card.question} data-testid="lead-ask-open">
            <From a={a} />
            <span className="lead-ask-text">{title}</span>
          </Button>
          {card.recommend && (
            <Button variant="ghost" size="xs" type="button" className="lead-quick" disabled={busy} title={`按建议回答：${card.recommend}`} onClick={() => answer(card.recommend!)} data-testid="lead-ask-quick">
              建议：{card.recommend}
            </Button>
          )}
        </div>
        {failed}
      </div>
    );
  return (
    <div className="lead-ask open" data-testid="lead-ask" data-session={card.sessionId} data-open="true">
      {/* The name opens the 队员 (R5-8), so the line is no button any more: ▴ folds it. */}
      <div className="lead-ask-line">
        <From a={a} to={to} onJump={onJump} />
        {card.editedAt && (
          <span className="lead-ask-note" title="AI 在你回答前改过这个问题">
            改过
          </span>
        )}
        <Button variant="ghost" size="xs" type="button" className="lead-ask-fold" aria-expanded={true} onClick={() => onOpen(false)} title="收起" data-testid="lead-ask-fold">
          ▴
        </Button>
      </div>
      <h4>{title}</h4>
      {rest.length > 0 && <p>{rest.join("\n\n").trim()}</p>}
      {card.detail && <p className="lead-ask-back">{card.detail}</p>}
      {options.length > 0 && (
        <div className="lead-opts" role="group" aria-label="选项">
          {options.map((o) => (
            <Button variant={o === card.recommend ? "default" : "outline"} size="xs" className="h-auto whitespace-normal text-left wrap-anywhere" key={o} type="button" data-rec={o === card.recommend || undefined} disabled={busy} onClick={() => answer(o)} data-testid="lead-opt">
              {o}{o === card.recommend && "（建议）"}
            </Button>
          ))}
        </div>
      )}
      {why === null ? (
        <div className="lead-own">
          <Textarea className="field min-h-8 resize-none" rows={1} value={text} disabled={busy} placeholder={options.length ? "或者自己写" : "写下你的回答"} aria-label="自己写回答" onChange={(e) => setText(e.target.value)} onKeyDown={onEnter(() => answer(text))} />
          <Button variant="ghost" size="xs" type="button" className="btn-ghost small" disabled={busy || !text.trim()} onClick={() => answer(text)} data-testid="lead-own-send">
            回答
          </Button>
          <Button variant="ghost" size="xs" type="button" className="btn-ghost small dim" disabled={busy} onClick={() => setWhy("")} title="不回答：卡片收起，告诉 AI 你没答" data-testid="lead-decline">
            不答了
          </Button>
        </div>
      ) : (
        <div className="lead-own">
          <Input className="field" value={why} disabled={busy} autoFocus placeholder="为什么不答（可以不写）" aria-label="不答的原因" onChange={(e) => setWhy(e.target.value)} onKeyDown={onEnter(decline, () => setWhy(null))} />
          <Button variant="ghost" size="xs" type="button" className="btn-ghost small" disabled={busy} onClick={decline} data-testid="lead-decline-go">
            不答了
          </Button>
          <Button variant="ghost" size="xs" type="button" className="btn-ghost small dim" disabled={busy} onClick={() => setWhy(null)}>
            返回
          </Button>
        </div>
      )}
      {failed}
    </div>
  );
}
