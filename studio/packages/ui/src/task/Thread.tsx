import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent, type ReactNode, type SetStateAction } from "react";
import { appendSessionQuote, prependDraftText, readSessionDraft, SESSION_DRAFT_PREPEND, SESSION_DRAFT_QUOTE, SESSION_DRAFTS_KEY, writeSessionDraft } from "./sessionDraft.js";
import { WorkbenchPanelContext } from "../workbench/panelContext.js";
import { WorkbenchDictation } from "../workbench/dictation/WorkbenchDictation.js";
import { ArrowUp as OrcaSend, Plus as OrcaAttach, Square as OrcaStop } from "lucide-react";
import type { Annotation, ApprovalDecision, DecisionRequest, ModelProfile, Session, SessionItem, SessionPreset, SlashCommand, SubsessionNote, SubsessionSetup, Task, Workspace } from "@amo-studio/protocol";
import { call, copyText, HostApiError, type HostLink } from "../host/client.js";
import { PendingHandoffBar } from "./PendingHandoffBar.js";
import { handoffSendHold } from "../chat/modelHandoff.js";
import { SessionOptionsBar } from "../chat/SessionOptionsBar.js";
import { readSelection, type SelectionAnchor } from "../lib/selection.js";
import { ReplyNav } from "./ReplyNav.js";
import { navHistory } from "../shell/navHistory.js";
import { FindBar } from "../gitreview/FindBar.js";
import { AlsoReadContext, DrawnAsContext, Transcript, type DeliveryAction } from "../chat/Transcript.js";
import { SubagentStatusContext } from "../chat/ProcessRows.js";
import { LeadFeed, type LeadTalkView } from "../squads/LeadFeed.js";
import { toldId } from "../squads/leadTalk.js";
import { ToldCard } from "../squads/LeadWords.js";
import { useScrollOnSend, useTranscriptView } from "../chat/prefs.js";
import { IconArrowDown, IconArrowUp, IconStop } from "../chat/icons.js";
import { sessionStats, type ApprovalItem } from "../chat/turns.js";
import { useAttachments } from "../attach/useAttachments.js";
import { AttachTray } from "../attach/AttachTray.js";
import { AttachLink } from "../attach/MessageAttachments.js";
import { IconPaperclip } from "../attach/icons.js";
import { withFileRefs } from "../attach/refs.js";
import { MentionBackdrop, MentionList, useComposerMentions } from "../attach/useMentions.js";
import { FileSelector } from "../attach/FileSelector.js";
import { SubSessionDialog } from "../attach/SubSessionDialog.js";
import { QuickCommitDialog } from "../attach/QuickCommitDialog.js";
import { PromptTemplateDialog, remoteTaskTemplates } from "../attach/PromptTemplateDialog.js";
import { markFileMessage } from "../marks/open.js";
import { QuestionCard } from "../chat/questions/QuestionCard.js";
import { DecisionPrompt, SessionDecisions } from "../collab/DecisionPanel.js";
import { PlanReviewBar, sendRevision } from "../chat/questions/PlanReview.js";
import { WakeBar } from "../chat/WakeBar.js";
import { ContextHint } from "../chat/ContextHint.js";
import { ApprovalRulesContext, useApprovalRulesApi } from "../chat/ApprovalRules.js";
import { QuestionSeatContext } from "../chat/questions/QuestionRecord.js";
import { AnnotationBubble, contentRect, SelectionBar, type BubbleTarget, type ContentRect } from "../review/AnnotationBubble.js";
import { annotationAt, annotationRect, flashAnnotation, highlightsSupported, useAnnotationHighlights } from "../review/highlights.js";
import { READ_HERE_EVENT } from "../lib/scrollPin.js";
import { checkDrawnAfterSend } from "../chat/drawnCheck.js";
import { keepInView, readPlaceOf, restoreReadPlace, staysInView, type ReadPlace } from "./readPlace.js";
import { unansweredPrompt } from "./takeBack.js";
import type { AnnotationRefs } from "../review/annotationRefs.js";
import { pendingQuestion } from "../chat/questions/flow.js";
import { SlashMenu, useSlashCommands } from "../chat/cli/SlashMenu.js";
import { useCoworkJoined } from "../teamrelay/Cowork.js";
import { BackgroundTasks, latestSuggestion, SuggestionChips } from "../chat/cli/ComposerExtras.js";
import { useChatSettings } from "../chat/cli/chatSettings.js";
import { openReview } from "../gitreview/open.js";
import { awaitsPerson, useMarkSessionSeen, useSessionSeen } from "../lib/sessionSeen.js";
import { cameFromFocus, forgetFocusJump } from "../lib/focusJump.js";
import { TurnStartHint, useTurnStartHint } from "./TurnStartHint.js";
import { useAnnotationMarks } from "./annotationMarks.js";
import { AnnotationRefChips, ComposerStats, composerPlaceholder } from "./ThreadParts.js";
import { useReviewProgress, type ReviewView } from "../chat/ReviewProgress.js";

/** Studio's /compact, as the 压缩 button runs it. */
const COMPACT: SlashCommand = { name: "compact", description: "", group: "studio" };
/** A draft is kept this long after typing stops. */
const DRAFT_SAVE_MS = 400;
/** A message on its way this long: the composer's hint says so; this long with no answer: its text comes back (send). */
const SEND_SLOW_MS = 3000;
const SEND_GIVE_UP_MS = 30_000;

interface ThreadProps {
  link: HostLink;
  session: Session | null;
  /** The task was filed with this sentence (放进待办): shown while it has no session; its first session starts with it. */
  firstMessage?: string;
  /** The session's model profile (its account mark and models). */
  profile?: ModelProfile;
  /** Every model profile: 开子会话… in the @ list picks one. */
  profiles?: readonly ModelProfile[];
  /** 设置 → 子会话: the person's notes on models as sub-sessions. */
  subsessionNotes?: readonly SubsessionNote[];
  /** Tasks the composer can @ (the message then says which AMO tasks they are). */
  tasks?: readonly Task[];
  /** Sessions the composer can @ (those of the same project or topic are offered). */
  sessions?: readonly Session[];
  /** Projects the composer can @ once something is typed (2026-10-29; the message then says which folder). */
  projects?: readonly Workspace[];
  /** 常用预设, shown as chips for sessions on the same profile. */
  presets: readonly SessionPreset[];
  items: readonly SessionItem[];
  /** Unsent annotations are highlighted in the replies they point at. */
  annotations: readonly Annotation[];
  /** The annotations the next message refers to (批注N tags in the composer, 2026-10-15). */
  annotationRefs?: AnnotationRefs;
  model: string;
  busy: boolean;
  onApprove(item: ApprovalItem, decision: ApprovalDecision): void;
  onJump(sessionId: string): void;
  /** `attachments`: ids of uploaded media sent along; `now`: 立即发送 (Ctrl+Enter while it works, 2026-11-02). */
  /** `subsessions`: the 子会话设定 the message names (2026-11-05). */
  onSend(text: string, attachments: string[], now?: boolean, subsessions?: SubsessionSetup[]): Promise<boolean>;
  onInterrupt(): void;
  /** 立即发送 a waiting message / 重新发送 one never read (the buttons under it). */
  onDelivery?(itemId: string, action: DeliveryAction): void;
  /** 分支 from a turn (the icon under its reply); absent where the session cannot be forked. */
  onFork?(turnId: string): void;
  /** 远程分支 (2026-11-12): a copy's runtime on the other computer, and why its 分支 is greyed (Transcript's). */
  forkRuntime?: Session["runtime"];
  forkOff?: string;
  /** 立即发送 greyed on a remote task's copy, and why (2026-11-12; Transcript's). */
  sendNowOff?: string;
  /** 测试功能 「打字时不插队」 is on (2026-11-15): the composer tells the Host when it is written in. */
  typingHold?: boolean;
  /** 测试功能 「审阅进度」 is on (第二版 2026-11-16): the line at each reply's right (读到这里, 「!」), and 复盘 over the conversation. */
  reviewProgress?: boolean;
  /** Shown over the conversation, in its place (脉络的楼, 2026-11-15); the composer stays under it. */
  cover?: ReactNode;
  /**
   * The composer is in a 会话弹窗 window of this session (2026-11-16, the user: 弹窗开启时，下面的输入栏先隐藏，且输入栏的内容也
   * 展示到弹窗里; a window of its own since 2026-11-16): a faint line in its place, `onShow` brings that window forward. The
   * draft goes there and comes back through storage (sessionDraft.ts), which both windows read.
   */
  composerAway?: { onShow(): void };
  /** A small window of its own (the 会话弹窗): the annotation bubble scrolls the conversation to be seen whole. */
  shortView?: boolean;
  /** Annotating in place (the bubble by the selection): resolve true once saved. */
  onSaveAnnotation(anchor: SelectionAnchor, note: string): Promise<boolean>;
  /** 书签 (2026-10-19) on the selection bar: the selected passage under the session's topic. */
  onBookmark?(anchor: SelectionAnchor): void;
  /** 后退 back to this session: where it had been read (readPlace), restored once its messages are in. */
  initialScroll?: ReadPlace;
  /** Opened at a bookmarked passage (书签): it scrolls there, so no hint about where the turn starts. */
  atPassage?: boolean;
  onEditAnnotation(id: string, note: string): Promise<boolean>;
  onDeleteAnnotation(id: string): void;
  /** A command or another action of the composer failed (stage 12, S12-E). */
  onError?(text: string): void;
  /** Open decisions of this session (AMO decision_request), answered in the question popup. */
  decisions?: readonly DecisionRequest[];
  askDock?: ReactNode;
  notices?: ReactNode;
  leadTalk?: LeadTalkView | null;
  onSquadJump?(sessionId: string): void;
  afterChat?: ReactNode;
  /**
   * 远程 (step 2): the session is a copy of one on another computer. `blocked`: why nothing can be sent or answered now
   * (that computer is away: the draft stays, the send button greys); `revoked`: the grant is gone, read only.
   */
  remote?: { blocked: string | null; revoked: boolean };
}


/** Conversation of one session plus its composer. */
export function Thread({ link, presets, session, firstMessage, profile, profiles = [], subsessionNotes = [], tasks = [], sessions = [], projects, items, annotations, annotationRefs, model, busy, onApprove, onJump, onSend, onInterrupt, onDelivery, onFork, forkRuntime, forkOff, sendNowOff, typingHold = false, reviewProgress = false, cover, composerAway, shortView = false, onSaveAnnotation, onEditAnnotation, onDeleteAnnotation, onBookmark, initialScroll, atPassage = false, onError, decisions: ownDecisions = [], askDock, notices, leadTalk, onSquadJump, afterChat, remote }: ThreadProps) {
  const decisions = askDock ? [] : ownDecisions;
  const shownItems = leadTalk?.shown ?? items;
  const told = leadTalk?.squad.lead.told;
  const toldCards = new Map((told ?? []).map((t): [string, ReactNode] => [toldId(t), <ToldCard key={t.key} told={t} leadId={session?.id ?? ""} />]));
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [atBottom, setAtBottom] = useState(true);
  // The composer's text, kept per session across switching and restarts (sessionDraft.ts).
  const sessionId = session?.id ?? null;
  const [held, setHeld] = useState(() => ({ id: sessionId, text: readSessionDraft(sessionId) }));
  const draft = held.id === sessionId ? held.text : readSessionDraft(sessionId);
  // Kept a moment after typing stops, not on every key (2026-10-20: each key read, sorted and wrote every session's
  // draft); written at once when the session changes or the page goes.
  const pendingDraft = useRef<{ id: string | null; text: string } | null>(null);
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flushDraft = useCallback(() => {
    clearTimeout(draftTimer.current);
    const p = pendingDraft.current;
    pendingDraft.current = null;
    if (p) writeSessionDraft(p.id, p.text);
  }, []);
  // 打字时不插队 (2026-11-15, plans/collab-framework.md; only with its 测试功能 switch on): the Host hears that this composer is being written in — at
  // most once a minute, its hold lasts five — and holds what agents send here until the person's message goes; emptied
  // by hand, it hears that too. Only keys count: a draft left from yesterday holds nothing.
  const typingSaid = useRef<{ id: string; at: number } | null>(null);
  const sayTyping = (text: string) => {
    if (!sessionId || !typingHold) return;
    const active = !!text.trim();
    const last = typingSaid.current?.id === sessionId ? typingSaid.current : null;
    if (active ? last && Date.now() - last.at < 60_000 : !last) return;
    typingSaid.current = active ? { id: sessionId, at: Date.now() } : null;
    void call(link, "POST /api/sessions/:id/typing", { id: sessionId }, { active }).catch(() => undefined);
  };
  // Sent (the box is empty again, and the Host let the held ones in with the message): the next key says it anew.
  useEffect(() => {
    if (!draft) typingSaid.current = null;
  }, [draft]);
  // 协作 (2026-11-23, teamrelay/cowork.ts): while this composer has words, the session's AI is 「等主人」 to its 协作 and what
  // they send it waits. Said when that changes and again every minute while it holds (the Host forgets it after three).
  const coworkJoined = useCoworkJoined(link);
  const inCowork = !!sessionId && coworkJoined.some((j) => j.sessionId === sessionId);
  const composerHasText = !!draft.trim();
  useEffect(() => {
    if (!inCowork || !sessionId) return;
    const say = () => void call(link, "POST /api/sessions/:id/composer", { id: sessionId }, { hasText: composerHasText }).catch(() => undefined);
    say();
    if (!composerHasText) return;
    const timer = setInterval(say, 60_000);
    return () => clearInterval(timer);
  }, [inCowork, sessionId, composerHasText, link]);
  useEffect(() => {
    window.addEventListener("pagehide", flushDraft);
    return () => {
      window.removeEventListener("pagehide", flushDraft);
      flushDraft();
    };
  }, [sessionId, flushDraft]);
  const setDraft = useCallback(
    (v: SetStateAction<string>) =>
      setHeld((h) => {
        const text = typeof v === "function" ? v(h.id === sessionId ? h.text : readSessionDraft(sessionId)) : v;
        pendingDraft.current = { id: sessionId, text };
        clearTimeout(draftTimer.current);
        draftTimer.current = setTimeout(flushDraft, DRAFT_SAVE_MS);
        return { id: sessionId, text };
      }),
    [sessionId, flushDraft],
  );
  // The same session's composer in another window (the 会话弹窗, 2026-11-16) wrote its draft: this one follows it, unless
  // something typed here is still waiting to be kept. Stepping aside for that window, what is here is kept at once.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if ((e.key !== SESSION_DRAFTS_KEY && e.key !== null) || !sessionId || pendingDraft.current) return;
      const text = readSessionDraft(sessionId);
      setHeld((h) => (h.id === sessionId && h.text === text ? h : { id: sessionId, text }));
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [sessionId]);
  const away = !!composerAway;
  useEffect(() => {
    if (away) flushDraft();
  }, [away, flushDraft]);
  const view = useTranscriptView();
  const nativeAntigravityMedia = session?.runtime === "antigravity" || forkRuntime === "antigravity";
  const attach = useAttachments(link, nativeAntigravityMedia);
  // 找文件: the selector, opened with Ctrl+P or from the @ list (with what was typed after @).
  const [finding, setFinding] = useState<{ query: string } | null>(null);
  // How far the composer's text is scrolled, for the @ colour layer behind it.
  const [inputScroll, setInputScroll] = useState(0);
  const mentions = useComposerMentions({
    link,
    text: draft,
    setText: setDraft,
    tasks,
    sessions,
    current: session,
    onFile: (path) => attach.addFiles([path]),
    onFind: (query) => setFinding({ query }),
    onMark: (ref) => attach.addRefs([ref]),
    ...(projects ? { projects } : {}),
  });
  const chat = useChatSettings(link);
  const suggestion = useMemo(() => latestSuggestion(items), [items]);
  const compacting = useMemo(() => items.some((i) => i.type === "compaction" && i.state === "running"), [items]);
  const resetAttach = attach.reset;
  useEffect(() => resetAttach(), [session?.id, resetAttach]);
  useEffect(() => setFinding(null), [session?.id]);
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);

  // A question the agent waits on opens as a card over the conversation (a second-level popup: the conversation and
  // the composer keep their place; a plan review sits above the composer instead). It can be folded to a strip, or
  // closed and opened again from its row in the conversation; "要修改" turns the composer into the feedback box.
  const asked = useMemo(() => pendingQuestion(items), [items]);
  const [hiddenCards, setHiddenCards] = useState<ReadonlySet<string>>(new Set());
  const [decisionId, setDecisionId] = useState<string | null>(null);
  const [revising, setRevising] = useState<string | null>(null);
  useEffect(() => {
    setHiddenCards(new Set());
    setDecisionId(null);
    setRevising(null);
  }, [session?.id]);
  const planReview = asked?.source === "plan-review" ? asked : null;
  const isRevising = !!planReview && revising === planReview.id;
  // 计划窗口 (2026-11-09, plans/done/plan-review-window.md): a plan is read, annotated and answered in its own window; a
  // session run on another computer, or a page without the app around it, keeps the plan card and the composer.
  const openPlan = useMemo(
    () => (sessionId && session?.runtime !== "remote" && window.amo?.openPlan ? (itemId?: string) => void window.amo?.openPlan?.({ sessionId, ...(itemId ? { itemId } : {}) }) : undefined),
    [sessionId, session?.runtime],
  );
  const seat = useMemo(
    () => ({
      ...(openPlan ? { openPlan } : {}),
      isOpen: (id: string) => asked?.id === id && asked.source !== "plan-review" && !hiddenCards.has(id),
      reopen: (id: string) =>
        setHiddenCards((cur) => {
          const next = new Set(cur);
          next.delete(id);
          return next;
        }),
    }),
    [asked, hiddenCards, openPlan],
  );
  const nativeQuestionOpen = !!asked && seat.isOpen(asked.id);
  const decision = decisions.find((d) => d.id === decisionId && !hiddenCards.has(d.id)) ?? decisions.find((d) => !hiddenCards.has(d.id));
  const hideCard = (id: string) => setHiddenCards((cur) => new Set(cur).add(id));
  const openDecision = (id: string) => {
    setDecisionId(id);
    setHiddenCards((cur) => {
      const next = new Set(cur);
      next.delete(id);
      if (asked) next.add(asked.id);
      return next;
    });
  };

  // Annotating in place: a bar by a fresh selection in a reply, then the bubble to write in (or to change a note, from
  // its highlighted passage).
  const [bar, setBar] = useState<{ anchor: SelectionAnchor; at: ContentRect } | null>(null);
  const [bubble, setBubble] = useState<BubbleTarget | null>(null);
  useEffect(() => {
    setBar(null);
    setBubble(null);
  }, [session?.id]);
  const selectionRect = (): ContentRect | null => {
    const sel = window.getSelection();
    const el = scroller.current;
    if (!el || !sel || sel.rangeCount === 0) return null;
    const r = sel.getRangeAt(0).getBoundingClientRect();
    return r.width || r.height ? contentRect(el, r) : null;
  };
  const inBubble = (t: EventTarget | null) => t instanceof Element && !!t.closest(".anno-bubble, .sel-bar");

  const sources = new Map(items.filter((i) => i.type === "agent").map((i) => [i.id, (i as { markdown: string }).markdown]));
  // Painted: the unsent ones, and sent ones the next message refers to again; each gets its 批注N mark.
  const shownAnnotations = annotations.filter((a) => !a.sentAt || annotationRefs?.has(a.id));
  useAnnotationHighlights(scroller, shownAnnotations, sources);
  const marks = useAnnotationMarks(scroller, shownAnnotations, annotations);
  const quoteToDraft = (quote: string) =>
    setDraft((d) => `${d.trim() ? `${d.trimEnd()}\n\n` : ""}${quote.split("\n").map((l) => `> ${l}`).join("\n")}\n\n`);

  // Keep following the bottom while new output arrives, unless the person scrolled up to read. Content also grows
  // without new items (a group opening, a running command's output), so watch its size as well.
  const toBottom = () => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  };
  useLayoutEffect(toBottom, [shownItems, !!afterChat, session?.status]);
  // 后退 back here: where it had been read, not the end; once the messages are in.
  const restoreTo = useRef(initialScroll);
  // …and the first "a new session: follow its end" below is not for this one.
  const keepRestored = useRef(initialScroll !== undefined);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (restoreTo.current === undefined || !el || !items.length) return;
    stick.current = false;
    restoreReadPlace(el, restoreTo.current);
    restoreTo.current = undefined;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
  }, [items]);
  // Between a 领队's chat and 全部按时间看: at the end it stays at the end, else what is read stays where it is.
  const switching = useRef<{ at: { key: string; top: number } | null } | null>(null);
  const leadView = leadTalk && {
    ...leadTalk,
    setAll: (all: boolean) => {
      const el = scroller.current;
      if (el && all !== leadTalk.all) switching.current = { at: stick.current ? null : staysInView(el, all ? null : leadTalk.talk.hidden) };
      leadTalk.setAll(all);
    },
  };
  useLayoutEffect(() => {
    const el = scroller.current;
    const to = switching.current;
    switching.current = null;
    if (!el || !to || (to.at && keepInView(el, to.at))) return;
    stick.current = true;
    setAtBottom(true);
    toBottom();
  }, [leadTalk?.all]);
  // Where it is read, noted for 后退 once a frame while it scrolls.
  const noting = useRef(0);
  useEffect(() => () => cancelAnimationFrame(noting.current), []);
  // Scrolled to a passage or an annotation (scrollToBox): stop following the end at once.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const stay = () => {
      stick.current = false;
      setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 40);
    };
    el.addEventListener(READ_HERE_EVENT, stay);
    return () => el.removeEventListener(READ_HERE_EVENT, stay);
  }, [session?.id]);
  useEffect(() => {
    const el = scroller.current?.firstElementChild;
    if (!el) return;
    const ro = new ResizeObserver(toBottom);
    ro.observe(el);
    return () => ro.disconnect();
  }, [session?.id]);
  useEffect(() => {
    // Not for a place gone back to (its reading place was just restored).
    if (keepRestored.current) {
      keepRestored.current = false;
      return;
    }
    stick.current = true;
    setAtBottom(true);
  }, [session?.id]);
  // 发送后跳到最新 (设置 → 界面): a message sent goes straight to the end, wherever the conversation was being read,
  // and the reply is followed. Right away, and once more after the cleared composer and the new message have laid
  // out (a scroll event in between would otherwise turn following off). Off: the reading place stays.
  const jumpOnSend = useScrollOnSend();
  const jumpToEnd = () => {
    if (scroller.current) checkDrawnAfterSend(scroller.current, session?.id);
    if (!jumpOnSend) return;
    const el = scroller.current;
    stick.current = true;
    setAtBottom(true);
    if (!el) return;
    el.scrollTop = el.scrollHeight;
    requestAnimationFrame(() => {
      stick.current = true;
      el.scrollTop = el.scrollHeight;
    });
  };

  // A Claude subagent has no conversation of its own; it is followed from its parent session. So is a DSH one
  // (2026-11-06): Studio shows it from DSH's log; messages to it go through its parent (DSH's send_message).
  const claudeSub = (session?.runtime === "claude" || session?.runtime === "dsh") && session.kind === "sub";
  // 远程 (step 2): a copy of another computer's session — its subagents follow their parent there too, a revoked one is
  // only read, and while that computer is away nothing goes out (what is typed stays).
  const isRemote = session?.runtime === "remote";
  const remoteSub = isRemote && session.kind === "sub";
  const blocked = isRemote ? (remote?.blocked ?? null) : null;
  // The copy's own computer (远程选 MCP, 2026-11-17: the composer's MCP is that one's).
  const copyRemote = isRemote && session?.taskId ? tasks?.find((t) => t.id === session.taskId)?.remote : undefined;
  const readOnly = !session || claudeSub || remoteSub || !!remote?.revoked || session.writer === "archived" || session.writer === "terminal-handoff";
  const approvalRules = useApprovalRulesApi(link, session?.id ?? null, isRemote || !!readOnly);
  const workbenchFocus = useContext(WorkbenchPanelContext);
  const focusedPane = workbenchFocus ?? true;
  const [glow, setGlow] = useState(false);
  const glowTimer = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (!sessionId || readOnly) return;
    const receive = (event: Event) => {
      const quote = event as CustomEvent<{ sessionId: string; quote: string }>;
      if (quote.defaultPrevented || quote.detail.sessionId !== sessionId) return;
      quote.preventDefault();
      setDraft((current) => appendSessionQuote(current, quote.detail.quote));
      // Orca's composer glows for a moment when something is quoted into it (2026-12-08; workbench only).
      if (workbenchFocus !== null) {
        setGlow(true);
        window.clearTimeout(glowTimer.current);
        glowTimer.current = window.setTimeout(() => setGlow(false), 2000);
      }
    };
    const prepend = (event: Event) => {
      const { detail } = event as CustomEvent<{ sessionId: string; text: string }>;
      if (event.defaultPrevented || detail.sessionId !== sessionId) return;
      event.preventDefault();
      setDraft((current) => prependDraftText(current, detail.text));
    };
    window.addEventListener(SESSION_DRAFT_QUOTE, receive);
    window.addEventListener(SESSION_DRAFT_PREPEND, prepend);
    return () => {
      window.removeEventListener(SESSION_DRAFT_QUOTE, receive);
      window.removeEventListener(SESSION_DRAFT_PREPEND, prepend);
    };
  }, [sessionId, readOnly, setDraft, workbenchFocus]);
  useEffect(() => () => window.clearTimeout(glowTimer.current), []);
  // An archived session has no composer (stage 14): the task page's banner says so and restores it.
  const archived = !!session && (session.writer === "archived" || !!session.archivedAt);
  const generating = !!session && (session.status === "running" || session.status === "awaiting-approval" || session.status === "awaiting-answer");
  // Opened to deal with it (2026-10-21): it waited for the person or had ended unseen, judged as it opens, before
  // opening it counts as seeing it; or Focus just sent the person here for it. Not when it opens at a place of its own
  // (后退, a bookmarked passage).
  const seenData = useSessionSeen();
  // The ▸ rows' subagents, by session id (their status shows on the row).
  const waitsForSubagents = session?.runtime === "dsh" && sessions.some((s) => s.parentId === session.id && s.kind === "sub" && s.status === "running");
  const subagentStatus = useMemo(() => {
    const byId = new Map(sessions.filter((s) => s.kind === "sub").map((s) => [s.id, s.status]));
    return (id: string) => byId.get(id);
  }, [sessions]);
  const arrival = useRef<{ id: string | null; awaits: boolean }>({ id: null, awaits: false });
  if (session && arrival.current.id !== session.id) arrival.current = { id: session.id, awaits: initialScroll === undefined && !atPassage && (awaitsPerson(session, sessions, seenData) || (cameFromFocus(session.id) && session.status !== "running")) };
  useEffect(() => {
    if (sessionId) forgetFocusJump(sessionId);
  }, [sessionId]);
  const loaded = !!session && items.length > 0 && items[items.length - 1]!.sessionId === session.id;
  const turnStart = useTurnStartHint(scroller, sessionId, generating, arrival.current.id === sessionId && arrival.current.awaits, loaded);
  // Focus lists replies that ended while the person was elsewhere; looking at the session here clears them there.
  useMarkSessionSeen(focusedPane ? session : null);
  const waitsForTurn = session?.runtime === "dsh" || (forkRuntime ?? session?.runtime) === "antigravity";
  const queues = session?.runtime === "claude" || waitsForTurn;
  const handoffHold = isRevising ? "" : handoffSendHold(session);
  const placeholder = remoteSub
    ? "子 agent 不能单独接收消息，请在父会话里继续。"
    : blocked
      ? `${blocked}${readOnly ? "" : "（可以先写好）"}`
      : handoffHold ? "可先写好交接消息，本轮结束后再发送" : composerPlaceholder({ readOnly, claudeSub, isRevising, planReview: !!planReview, planWindow: !!openPlan, generating, queues, waitsForTurn });
  const stats = useMemo(() => sessionStats(items), [items]);
  const slash = useSlashCommands({ link, session, text: draft, setText: setDraft, onRun: (command, args) => void runCommand(command, args),
    preload: nativeAntigravityMedia && focusedPane && !readOnly && !isRemote && stats.turns > 0 });
  const canCompact = session?.runtime !== "dsh" && (!nativeAntigravityMedia || slash.commands.some((command) => command.name === "compact" && command.group === "runtime"));
  const sendLabel = handoffHold ? "等待本轮结束" : generating ? (queues ? "排队" : "插话") : "发送";
  // 立即发送 (2026-11-02): Claude and Codex (a remote copy's computer says what it can); DSH waits for the turn's end.
  const sendsNow = generating && !readOnly && !planReview && !isRevising && !handoffHold;
  // 问题 #16 (2026-11-03): 停止 and 立即发送 ask the model to stop, and it can take a few seconds to (a command or a reply
  // in flight); until the turn ends the composer and the waiting message say so, so it does not read as failed.
  const turnId = items.findLast((item) => item.type === "turn" && item.sessionId === session?.id)?.id;
  const [haltAsked, setHaltAsked] = useState<{ sessionId: string; turnId: string | undefined; kind: "stop" | "now" } | null>(null);
  /** The session a message of the person's has been on its way to for SEND_SLOW_MS (send). */
  const [sending, setSending] = useState<string | null>(null);
  useEffect(() => {
    if (!generating) setHaltAsked(null);
  }, [generating]);
  const halting = generating && haltAsked && haltAsked.sessionId === session?.id && haltAsked.turnId === turnId ? haltAsked.kind : null;
  const askHalt = (kind: "stop" | "now") => session && setHaltAsked((cur) => (cur?.sessionId === session.id && cur.turnId === turnId && cur.kind === "stop" ? cur : { sessionId: session.id, turnId, kind }));
  // Kept the same between keystrokes, as the Transcript is drawn again only when its props change (2026-10-20).
  const halt = useRef(askHalt);
  halt.current = askHalt;
  const deliver = useCallback(
    (itemId: string, action: DeliveryAction) => {
      if (action === "now") halt.current("now");
      onDelivery?.(itemId, action);
    },
    [onDelivery],
  );
  // Images must finish uploading (or be removed when they failed) before the message can go.
  const attachHold = attach.uploading ? "附件上传中…" : attach.failed ? "有附件上传失败，移除后再发送" : "";
  const referring = !isRevising && (annotationRefs?.list.length ?? 0) > 0;
  const canSend = !readOnly && !blocked && !attachHold && !handoffHold && (!!draft.trim() || (!attach.empty && !isRevising) || referring);

  /** "要修改": text already typed goes at once; otherwise the composer collects it. */
  async function revise(feedback: string): Promise<boolean> {
    if (!session || !planReview) return false;
    const failed = await sendRevision(link, session.id, planReview.id, feedback);
    if (failed) return false;
    setRevising(null);
    return true;
  }

  /** Runs a `/` command: Studio's own here (open the Review window), the rest through the Host. */
  async function runCommand(command: SlashCommand, args: string): Promise<boolean> {
    if (!session) return false;
    if (command.local === "open-review") {
      openReview({ workspaceId: session.workspaceId, sessionId: session.id });
      return true;
    }
    jumpToEnd();
    try {
      await call(link, "POST /api/sessions/:id/commands", { id: session.id }, { name: command.name, ...(args ? { args } : {}) });
      return true;
    } catch (err) {
      onError?.(err instanceof HostApiError ? err.message : String(err));
      return false;
    }
  }

  async function send(now = false) {
    const text = draft.trim();
    if (!canSend) return;
    if (isRevising) {
      setDraft("");
      if (!(await revise(text))) setDraft((d) => (d.trim() ? d : text));
      return;
    }
    // A message that starts with a known command runs it; any other text (an unknown /name, a path) is a message.
    const command = text.startsWith("/") ? await slash.match(text) : null;
    if (command) {
      if (!attach.empty) {
        onError?.("命令不能带图片或文件，先移除它们再运行。");
        return;
      }
      setDraft("");
      if (!(await runCommand(command.command, command.args))) setDraft((d) => (d.trim() ? d : text));
      return;
    }
    // Clear at once so the next message can be typed while this one is on its way; put it back if sending failed
    // (and nothing new was typed meanwhile). Clearing after the request would wipe what was typed in between.
    setDraft("");
    const sent = attach.take();
    jumpToEnd();
    const setups = text ? mentions.setups(text) : [];
    const message = withFileRefs(text ? mentions.expand(text) : "", sent.refs);
    const ids = sent.images.flatMap((i) => (i.id ? [i.id] : []));
    const givesWay = now && sendsNow;
    if (givesWay) askHalt("now");
    // 2026-11-05: a message sent right after 停止 never came back — no row, no error, the composer already empty. Slow:
    // the hint says it is on its way; given up on: its text comes back into the composer, saying why.
    const sid = session?.id ?? "";
    let settled = false;
    let gaveUp = false;
    const slow = setTimeout(() => !settled && setSending(sid), SEND_SLOW_MS);
    const giveUp = setTimeout(() => {
      if (settled) return;
      gaveUp = true;
      setSending((cur) => (cur === sid ? null : cur));
      setDraft((d) => (d.trim() ? d : text));
      onError?.(`发出去 ${SEND_GIVE_UP_MS / 1000} 秒了，Host 还没回应：文字放回了输入框。先看一眼对话里有没有这条，没有再发。`);
    }, SEND_GIVE_UP_MS);
    const ok = await onSend(message, ids, givesWay, setups);
    settled = true;
    clearTimeout(slow);
    clearTimeout(giveUp);
    setSending((cur) => (cur === sid ? null : cur));
    if (ok) attach.release(sent);
    else {
      if (givesWay) setHaltAsked((cur) => (cur?.kind === "now" ? null : cur));
      if (!gaveUp) setDraft((d) => (d.trim() ? d : text));
      attach.restore(sent);
    }
  }

  /** 停止 before anything came back for the message (2026-10-28): it goes back into the composer, ahead of what is there. */
  function stop() {
    const back = unansweredPrompt(items);
    askHalt("stop");
    onInterrupt();
    if (back) setDraft((d) => prependDraftText(d, back));
  }

  // Ctrl+P anywhere on the session's page opens the file selector, Ctrl+Shift+P 快速提交 (10-26) — not while another
  // dialog holds the keys.
  const askCommit = mentions.askCommit;
  useEffect(() => {
    // A remote session's files are on its own computer (step 3).
    if (readOnly || isRemote || !focusedPane) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== "p") return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      if (!e.shiftKey) return setFinding({ query: "" });
      const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
      askCommit(el && document.activeElement === el ? el.selectionStart : (el?.value.length ?? 0));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [readOnly, askCommit, isRemote, focusedPane]);

  // Files dragged in from Explorer (or anywhere) over the conversation or the composer. Into a remote session too since
  // 2026-10-29 evening: this computer's Host sends them to the computer it runs on before the message.
  const dropTarget = readOnly
    ? {}
    : {
        onDragOver: (e: DragEvent) => {
          if (attach.onDragOver(e)) setDragging(true);
        },
        onDragLeave: (e: DragEvent) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
        },
        onDrop: (e: DragEvent) => {
          setDragging(false);
          attach.onDrop(e);
        },
      };

  // 脉络的楼 (2026-11-16): the stage is `display: contents` without a cover, so the page lays out as it always did; with
  // one, it puts the building where the conversation was and the composer under it (the conversation hidden behind).
  // Always there, never added or taken away, so the building does not make the conversation's elements anew.
  const towerMode = cover ? "under" : undefined;

  // 审阅进度 (plans/review-progress.md, 测试功能; 第二版 2026-11-16): the Host's record of how far this session's replies
  // were read; each reply's line at its right is the Transcript's (ReadMarks). 复盘 was taken out on 2026-11-16 (the user: 现在的复盘我
  // 觉得可以删掉，因为本体已经有右侧的看到哪的线了). Nothing is
  // recorded by itself (the user: 也不要做自动标记完成).
  const progress = useReviewProgress(link, reviewProgress ? sessionId : null, reviewProgress, onError);
  const review = useMemo<ReviewView | undefined>(() => (reviewProgress && progress.loaded ? { replies: progress.replies, change: progress.change } : undefined), [reviewProgress, progress.loaded, progress.replies, progress.change]);
  return (
    <>
      <div className="thread-stage contents data-[tower]:flex-1 data-[tower]:min-h-0 data-[tower]:relative data-[tower]:grid data-[tower]:[grid-template-rows:minmax(0,1fr)_auto] data-[tower]:[grid-template-columns:minmax(0,1fr)]" data-tower={towerMode}>
      {cover && (
        <div className="thread-cover relative z-1 [grid-area:1_/_1_/_2_/_2] min-h-0 flex [background:var(--bg)]" data-testid="thread-cover">
          {cover}
        </div>
      )}
      <div className="thread-wrap flex-1 min-h-0 relative flex flex-col overflow-hidden [&[data-dragging]::after]:[content:'松开即可加入输入框'] [&[data-dragging]::after]:absolute [&[data-dragging]::after]:inset-2 [&[data-dragging]::after]:z-6 [&[data-dragging]::after]:pointer-events-none [&[data-dragging]::after]:flex [&[data-dragging]::after]:items-center [&[data-dragging]::after]:justify-center [&[data-dragging]::after]:[color:var(--text-dim)] [&[data-dragging]::after]:[font-size:var(--fs-sm)] [&[data-dragging]::after]:[border:2px_dashed_var(--attention-border)] [&[data-dragging]::after]:[border-radius:var(--r-l)] [&[data-dragging]::after]:[background:color-mix(in_srgb,var(--selection)_30%,transparent)] [.thread-stage[data-tower='under']_&]:[grid-area:1_/_1_/_2_/_2] [.thread-stage[data-tower='under']_&]:z-2 [.thread-stage[data-tower='under']_&]:invisible [.thread-stage[data-tower='under']_&_>_.q-popup]:visible" data-dragging={dragging || undefined} {...dropTarget}>
        <SessionDecisions decisions={decisions} openId={!readOnly && !nativeQuestionOpen ? decision?.id ?? null : null} onOpen={readOnly ? undefined : openDecision} />
        {leadView && <LeadFeed key={leadView.squad.lead.sessionId} link={link} view={leadView} sessions={sessions} onJump={onSquadJump ?? onJump} />}
        {!leadView?.reading && <ReplyNav scroller={scroller} itemCount={shownItems.length} belowToolbar={!!leadView} />}
        {/* Ctrl+F finds in the conversation on the page (folded steps are not searched); not while the building covers it. */}
        <FindBar active={!!session && !cover && !leadView?.reading} container={scroller} within=".thread-inner" />
        <div
          className="thread @max-[560px]/pane:[.wb-tab-panel_&]:[padding:12px_12px_8px] [.thread-col_&]:flex-1 [.thread-wrap_>_&]:flex-1 [.thread-wrap_>_&]:min-h-0 flex-1 min-w-0 overflow-y-auto [padding:24px_24px_8px] [scrollbar-gutter:stable] data-[reading]:[container:chat-thread_/_inline-size] data-[reading]:pr-8.5 data-[reading]:[background:repeating-linear-gradient(to_bottom,color-mix(in_srgb,var(--chat-dim)_32%,transparent)_0_3px,transparent_3px_7px)_right_14px_top_/_1px_100%_no-repeat_local] relative [@supports_not_selector(::highlight(a))]:[&_[data-item-type='agent']_[data-annotated]]:cursor-pointer"
          style={leadView?.reading ? { display: "none" } : undefined}
          data-testid="thread"
          data-view={view}
          data-reading={review ? "" : undefined}
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget;
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
            stick.current = bottom;
            setAtBottom(bottom);
            if (session && !noting.current) {
              const id = session.id;
              noting.current = requestAnimationFrame(() => {
                noting.current = 0;
                navHistory.noteScroll(id, readPlaceOf(el));
              });
            }
          }}
          onMouseDown={(e) => {
            if (!inBubble(e.target)) setBar(null);
          }}
          onMouseUp={(e) => {
            if (inBubble(e.target) || e.button !== 0) return;
            // After the browser has settled the selection.
            requestAnimationFrame(() => {
              const anchor = readSelection(sources);
              const at = anchor && selectionRect();
              setBar(anchor && at && !bubble ? { anchor, at } : null);
            });
          }}
          onMouseMove={(e) => {
            // The highlighted text takes clicks (stage 13: only the quoted text is highlighted, not its block).
            if (!highlightsSupported()) return;
            const over = !inBubble(e.target) && annotationAt(e.clientX, e.clientY) !== null;
            e.currentTarget.style.cursor = over ? "pointer" : "";
          }}
          onClick={(e) => {
            // A highlighted passage opens its note (when nothing is being selected).
            if (inBubble(e.target) || !window.getSelection()?.isCollapsed) return;
            if (highlightsSupported()) {
              const id = annotationAt(e.clientX, e.clientY);
              const annotation = id ? annotations.find((a) => a.id === id && !a.sentAt) : undefined;
              const rect = id ? annotationRect(id) : null;
              if (annotation && rect && scroller.current) setBubble({ kind: "edit", annotation, at: contentRect(scroller.current, rect) });
              return;
            }
            const block = (e.target as Element).closest<HTMLElement>("[data-annotated]");
            const itemId = block?.closest<HTMLElement>("[data-item-id]")?.dataset.itemId;
            if (!block || !itemId || !scroller.current) return;
            const from = Number(block.dataset.srcStart);
            const to = Number(block.dataset.srcEnd);
            const annotation = annotations.find((a) => a.itemId === itemId && !a.sentAt && a.start < to && a.end > from);
            if (annotation) setBubble({ kind: "edit", annotation, at: contentRect(scroller.current, block.getBoundingClientRect()) });
          }}
        >
          {marks.map((m) => (
            <button
              key={m.id}
              type="button"
              className={`anno-mark absolute z-2 h-4.25 [padding:0_5px] [border:1px_solid_var(--attention-border,var(--border-strong))] [border-radius:9px] [background:var(--attention-bg)] [color:var(--attention)] text-[10.5px] font-semibold leading-[15px] cursor-pointer whitespace-nowrap [&:not(.referred)]:[opacity:0.6] [&:not(amo-x)]:hover:opacity-100${annotationRefs?.has(m.id) ? " referred" : ""}`}
              style={{ top: m.top, left: m.left }}
              title={m.title}
              onClick={() => flashAnnotation(m.id)}
              data-testid="annotation-mark"
            >
              批注{m.n}
            </button>
          ))}
          <div className="thread-inner [.wb-tab-panel_.thread-col_&]:pt-11 @max-[560px]/pane:[.wb-tab-panel_&]:gap-5 [max-width:var(--chat-width)] [margin:0_auto] flex flex-col gap-7 text-[14px] leading-[22px] [color:var(--chat-label)] [.thread[data-reading]_&]:[--read-edge:calc((100cqw_-_min(100cqw,var(--chat-width)))_/_2_+_30px)]">
            {!session &&
              (firstMessage ? (
                <div className="thread-empty [color:var(--text-dim)] text-[13px] thread-first" data-testid="task-first-message">
                  <div>这个任务还没有会话。放进待办时写的第一句话在这里，在左侧新建一个会话，它会放进输入框，看过再发：</div>
                  <blockquote className="thread-first-text [margin:10px_0_0] [padding:10px_12px] [border-left:3px_solid_var(--border-strong)] [background:var(--panel-raised)] [border-radius:var(--r-s)] [color:var(--text)] whitespace-pre-wrap [word-break:break-word] [max-height:50vh] overflow-auto">{firstMessage}</blockquote>
                </div>
              ) : (
                <div className="thread-empty [color:var(--text-dim)] text-[13px]">这个任务还没有会话。在左侧新建一个会话即可开始。</div>
              ))}
            <AttachLink.Provider value={link}>
              <QuestionSeatContext.Provider value={seat}>
                <ApprovalRulesContext.Provider value={approvalRules}>
                  {/* A remote session's approvals grey while its computer is away (or the grant is gone): they are checked again there. */}
                  <SubagentStatusContext.Provider value={subagentStatus}>
                    <AlsoReadContext.Provider value={leadTalk && !leadTalk.all ? leadTalk.talk.also : null}>
                    <DrawnAsContext.Provider value={toldCards}>
                    <Transcript session={session} profiles={profiles} items={shownItems} annotations={annotations} model={model} busy={busy || !!blocked} view={view} onApprove={onApprove} onJump={onJump} keepTurn={switching.current?.at?.key ?? initialScroll?.key} {...(leadTalk && !leadTalk.all ? { elsewhere: "领队正在处理队员的消息，在上面的「动态」里" } : {})} {...(onDelivery && !readOnly && !blocked ? { onDelivery: deliver, ...(sendNowOff ? { sendNowOff } : {}) } : {})} givingWay={halting === "now"} waitsForSubagents={waitsForSubagents} {...(onFork && !readOnly && !blocked ? { onFork, ...(forkRuntime ? { forkRuntime } : {}), ...(forkOff ? { forkOff } : {}) } : {})} {...(review ? { review } : {})} />
                    </DrawnAsContext.Provider>
                    </AlsoReadContext.Provider>
                    {afterChat}
                  </SubagentStatusContext.Provider>
                </ApprovalRulesContext.Provider>
              </QuestionSeatContext.Provider>
            </AttachLink.Provider>
          </div>
          {bar && !bubble && (
            <SelectionBar
              scroller={scroller}
              at={bar.at}
              canQuote={!readOnly}
              onAnnotate={() => {
                setBubble({ kind: "new", anchor: bar.anchor, at: bar.at });
                setBar(null);
              }}
              onQuote={() => {
                quoteToDraft(bar.anchor.quote);
                setBar(null);
              }}
              onCopy={() => void copyText(bar.anchor.quote)}
              {...(onBookmark
                ? {
                    onBookmark: () => {
                      onBookmark(bar.anchor);
                      setBar(null);
                      window.getSelection()?.removeAllRanges();
                    },
                  }
                : {})}
            />
          )}
          {bubble && (
            <AnnotationBubble
              key={bubble.kind === "edit" ? bubble.annotation.id : `${bubble.anchor.itemId}:${bubble.anchor.start}`}
              scroller={scroller}
              target={bubble}
              keepInView={shortView}
              onSave={(note) => (bubble.kind === "edit" ? onEditAnnotation(bubble.annotation.id, note) : onSaveAnnotation(bubble.anchor, note))}
              {...(bubble.kind === "edit"
                ? {
                    onDelete: () => {
                      onDeleteAnnotation(bubble.annotation.id);
                      setBubble(null);
                    },
                  }
                : {})}
              onClose={() => {
                setBubble(null);
                window.getSelection()?.removeAllRanges();
              }}
            />
          )}
        </div>
        {turnStart.shown && <TurnStartHint raised={!atBottom} onJump={turnStart.jump} />}
        {!atBottom && (
          <button
            type="button"
            className="to-bottom absolute [left:50%] bottom-3 z-6 w-8 h-8 [transform:translateX(-50%)] inline-flex items-center justify-center [border-radius:50%] [border:0.5px_solid_var(--chat-input-border)] [background:var(--chat-panel)] [color:var(--chat-dim-hover)] [box-shadow:var(--chat-elevation)] cursor-pointer hover:[color:var(--chat-label)]"
            aria-label="回到底部"
            title="回到底部"
            onClick={() => {
              const el = scroller.current;
              if (!el) return;
              stick.current = true;
              setAtBottom(true);
              el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
            }}
          >
            <IconArrowDown />
          </button>
        )}
        {session && !readOnly && !blocked && (nativeQuestionOpen || decision) && (
          // Over the conversation, which dims behind it; nothing moves. Folded, it is a strip at the bottom and lets the
          // conversation be read and scrolled (Tailwind since 2026-12-09; `q-popup` stays for tracks.css).
          <div
            className="q-popup absolute inset-0 z-20 flex items-center justify-center bg-background/55 p-6 transition-none animate-in fade-in-0 duration-150 motion-reduce:animate-none has-[[data-minimized]]:pointer-events-none has-[[data-minimized]]:top-auto has-[[data-minimized]]:animate-none has-[[data-minimized]]:bg-transparent has-[[data-minimized]]:pt-0 has-[[data-minimized]]:pb-2"
            data-testid="question-popup"
          >
            {nativeQuestionOpen && asked ? <QuestionCard link={link} sessionId={session.id} item={asked} onClose={() => hideCard(asked.id)} /> : decision && <DecisionPrompt link={link} decision={decision} onClose={() => hideCard(decision.id)} />}
          </div>
        )}
      </div>
      {session && composerAway && (
        <div className="composer-dock [.wb-tab-panel_&]:[padding:4px_clamp(10px,2.4vw,24px)_14px] [.wb-tab-panel_&]:gap-1 @max-[560px]/pane:[.wb-tab-panel_&]:px-2.5 [padding:4px_24px_12px] flex flex-col items-center gap-1.5 [.thread-stage[data-tower='under']_&]:[grid-area:2_/_1_/_3_/_2] [.round-win_&]:flex-none [.round-win_&]:min-w-0 [&:not(amo-x)]:[.round-win_&]:[padding:4px_12px_10px] composer-away flex-row justify-center [&:not(amo-x)]:gap-1 [padding:8px_24px_10px] [font-size:var(--fs-cap)] [color:var(--text-faint)]" data-testid="composer-away">
          <span>输入栏在会话弹窗里</span>
          <button type="button" className="link-btn" onClick={composerAway.onShow} title="把开着这个会话的弹窗带到前面" data-testid="composer-away-show">
            切到弹窗
          </button>
        </div>
      )}
      {session && !composerAway && (
        <div className="composer-dock [.wb-tab-panel_&]:[padding:4px_clamp(10px,2.4vw,24px)_14px] [.wb-tab-panel_&]:gap-1 @max-[560px]/pane:[.wb-tab-panel_&]:px-2.5 [padding:4px_24px_12px] flex flex-col items-center gap-1.5 [.thread-stage[data-tower='under']_&]:[grid-area:2_/_1_/_3_/_2] [.round-win_&]:flex-none [.round-win_&]:min-w-0 [&:not(amo-x)]:[.round-win_&]:[padding:4px_12px_10px]" {...dropTarget}>
          {planReview && !readOnly && (
            <PlanReviewBar
              link={link}
              sessionId={session.id}
              item={planReview}
              revising={isRevising}
              {...(openPlan ? { onOpen: () => openPlan(planReview.id) } : {})}
              onRevise={() => {
                const text = draft.trim();
                if (text) {
                  setDraft("");
                  void revise(text).then((ok) => !ok && setDraft((d) => (d.trim() ? d : text)));
                  return;
                }
                setRevising(planReview.id);
                requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-input textarea")?.focus());
              }}
              onCancelRevise={() => setRevising(null)}
            />
          )}
          {!readOnly && askDock}
          {!readOnly && notices}
          <BackgroundTasks link={link} sessionId={session.id} items={items} readOnly={readOnly || isRemote} onError={(text) => onError?.(text)} />
          {!readOnly && !isRemote && <WakeBar link={link} session={session} />}
          {!readOnly && !isRemote && <ContextHint link={link} session={session} context={stats.context} items={items} busy={generating || compacting} canCompact={canCompact} onCompact={() => void runCommand(COMPACT, "")} />}
          {suggestion && chat.settings.promptSuggestions && !generating && !readOnly && !planReview && !draft.trim() && (
            <SuggestionChips
              text={suggestion}
              onPick={(text) => {
                setDraft(text);
                requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-input textarea")?.focus());
              }}
            />
          )}
          {session.pendingHandoff && <PendingHandoffBar key={session.id} link={link} session={session} profiles={profiles} disabled={readOnly || isRemote} />}
          {!archived && (
          <div className={`composer-card [.wb-tab-panel_&]:relative [.wb-tab-panel_&]:gap-0 [.wb-tab-panel_&]:p-1.5 [.wb-tab-panel_&]:[border-radius:14px] [.wb-tab-panel_&]:[border-color:var(--chat-composer-border)] [.wb-tab-panel_&]:[background:var(--chat-composer-surface)] [.wb-tab-panel_&]:[box-shadow:var(--chat-elevation)] [.wb-tab-panel_&:focus-within]:[border-color:var(--chat-focus-ring)] [.wb-tab-panel_&.orca-glow]:[animation:orca-composer-glow_2s_ease-out] motion-reduce:[.wb-tab-panel_&.orca-glow]:[animation:none] w-full [max-width:var(--chat-width)] flex flex-col gap-0.5 pt-2 [border-radius:calc(var(--r-l)_+_4px)] [border:1px_solid_var(--chat-input-border)] [background:var(--chat-input-bg)] [box-shadow:var(--chat-elevation)] [&:not(amo-x)]:focus-within:[border-color:color-mix(in_srgb,var(--chat-brand)_45%,var(--chat-input-border))] [&.disabled]:[opacity:0.7] relative [&.dropping]:[border-style:dashed] [&:not(amo-x)]:[&.dropping]:[border-color:var(--attention-border)] [&:not(amo-x)]:[&.dropping]:[background:color-mix(in_srgb,var(--selection)_40%,var(--chat-input-bg))] [&_.slash-menu]:[width:min(620px,calc(100%_-_24px))] [&_.slash-menu]:[max-width:none] [&_.slash-menu]:max-h-90 [&_.slash-menu]:overflow-y-auto${readOnly ? " disabled" : ""}${dragging ? " dropping" : ""}${glow ? " orca-glow" : ""}`}>
            <AttachTray attach={attach} disabled={readOnly} />
            {annotationRefs && annotationRefs.list.length > 0 && !isRevising && <AnnotationRefChips refs={annotationRefs} annotations={annotations} />}
            <label className={mentions.names.length ? "chat-input [.wb-tab-panel_&_textarea]:[padding:6px_8px] [.wb-tab-panel_&_textarea]:text-[14px] [.wb-tab-panel_&_textarea]:leading-[20px] [.wb-tab-panel_&_textarea]:min-h-10 flex [&_textarea]:flex-1 [&_textarea]:min-h-11 [&_textarea]:max-h-60 [&_textarea]:[padding:4px_16px] [&_textarea]:border-0 [&_textarea]:outline-none [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:[color:var(--chat-label)] [&_textarea]:[font-style:inherit] [&_textarea]:[font-variant:inherit] [&_textarea]:[font-weight:inherit] [&_textarea]:[font-family:inherit] [&_textarea]:text-[14px] [&_textarea]:leading-[22px] [&_textarea]:[field-sizing:content] [&_textarea::placeholder]:[color:var(--chat-caption)] relative [&_textarea]:relative [&_textarea]:[scrollbar-gutter:stable] [&_textarea]:[overflow-wrap:break-word] [&.marked_textarea]:[color:transparent] [&.marked_textarea]:[caret-color:var(--chat-label)] marked" : "chat-input [.wb-tab-panel_&_textarea]:[padding:6px_8px] [.wb-tab-panel_&_textarea]:text-[14px] [.wb-tab-panel_&_textarea]:leading-[20px] [.wb-tab-panel_&_textarea]:min-h-10 flex [&_textarea]:flex-1 [&_textarea]:min-h-11 [&_textarea]:max-h-60 [&_textarea]:[padding:4px_16px] [&_textarea]:border-0 [&_textarea]:outline-none [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:[color:var(--chat-label)] [&_textarea]:[font-style:inherit] [&_textarea]:[font-variant:inherit] [&_textarea]:[font-weight:inherit] [&_textarea]:[font-family:inherit] [&_textarea]:text-[14px] [&_textarea]:leading-[22px] [&_textarea]:[field-sizing:content] [&_textarea::placeholder]:[color:var(--chat-caption)] relative [&_textarea]:relative [&_textarea]:[scrollbar-gutter:stable] [&_textarea]:[overflow-wrap:break-word] [&.marked_textarea]:[color:transparent] [&.marked_textarea]:[caret-color:var(--chat-label)]"}>
              <span className="sr-only">输入消息</span>
              <MentionBackdrop text={draft} names={mentions.names} scrollTop={inputScroll} />
              <textarea
                value={draft}
                onScroll={(e) => setInputScroll(e.currentTarget.scrollTop)}
                onChange={(e) => {
                  setDraft(e.target.value);
                  sayTyping(e.target.value);
                  mentions.track(e.target);
                  slash.track(e.target);
                }}
                onSelect={(e) => {
                  mentions.track(e.currentTarget);
                  slash.track(e.currentTarget);
                }}
                onPaste={readOnly ? undefined : attach.onPaste}
                disabled={readOnly}
                rows={2}
                placeholder={placeholder}
                onKeyDown={(e) => {
                  if (slash.onKeyDown(e)) return;
                  if (mentions.onKeyDown(e)) return;
                  if (isRevising && e.key === "Escape") {
                    e.preventDefault();
                    setRevising(null);
                    return;
                  }
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    // Ctrl+Enter while it works: 立即发送, as Claude Code's Send now (otherwise the same as Enter).
                    void send(e.ctrlKey || e.metaKey);
                  }
                }}
              />
            </label>
            <MentionList mentions={mentions} />
            <SlashMenu slash={slash} />
            <div className="chat-bar [.wb-tab-panel_&]:gap-0.5 [.wb-tab-panel_&]:[padding:4px_0_0] [.wb-tab-panel_&]:flex-nowrap [.wb-tab-panel_&_>_.attach]:[order:0] [.wb-tab-panel_&_[data-testid='switch-permission']]:[order:1] [.wb-tab-panel_&_[data-testid='switch-mcp']]:[order:2] [&:not(amo-x)]:[.wb-tab-panel_&_.form-error]:[order:3] [&:not(amo-x)]:[.wb-tab-panel_&_[data-testid='switch-model']]:[order:6] [&:not(amo-x):not(amo-x)]:[.wb-tab-panel_&_>_.stop]:[order:9] [&:not(amo-x):not(amo-x):not(amo-x)]:[.wb-tab-panel_&_>_.send]:[order:10] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[content:''] [.wb-tab-panel_&_[data-testid='switch-model']::after]:w-1.25 [.wb-tab-panel_&_[data-testid='switch-model']::after]:h-1.25 [.wb-tab-panel_&_[data-testid='switch-model']::after]:[margin:-3px_0_0_2px] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[border-right-width:1.5px] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[border-right-style:solid] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[border-right-color:currentColor] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[border-bottom-width:1.5px] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[border-bottom-style:solid] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[border-bottom-color:currentColor] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[transform:rotate(45deg)] [.wb-tab-panel_&_[data-testid='switch-model']::after]:[opacity:0.7] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[content:''] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:w-1.25 [.wb-tab-panel_&_[data-testid='switch-permission']::after]:h-1.25 [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[margin:-3px_0_0_2px] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[border-right-width:1.5px] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[border-right-style:solid] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[border-right-color:currentColor] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[border-bottom-width:1.5px] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[border-bottom-style:solid] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[border-bottom-color:currentColor] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[transform:rotate(45deg)] [.wb-tab-panel_&_[data-testid='switch-permission']::after]:[opacity:0.7] @max-[560px]/pane:[.wb-tab-panel_&_[data-testid='switch-mcp']]:hidden @max-[560px]/pane:[.wb-tab-panel_&_[data-testid='switch-permission']_>_span:last-of-type]:hidden @max-[380px]/pane:[.wb-tab-panel_&_[data-testid='switch-model']_>_span:not(.mark)]:hidden flex items-center gap-2 [padding:2px_8px_8px_12px] min-w-0">
              <button
                type="button"
                className="round-btn [.wb-tab-panel_.chat-bar_&.attach]:w-7 [.wb-tab-panel_.chat-bar_&.attach]:h-7 [.wb-tab-panel_.chat-bar_&.attach]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&.attach]:[background:none] [.wb-tab-panel_.chat-bar_&.attach]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&.send]:w-7.5 [.wb-tab-panel_.chat-bar_&.send]:h-7.5 [.wb-tab-panel_.chat-bar_&.stop]:w-7.5 [.wb-tab-panel_.chat-bar_&.stop]:h-7.5 [.wb-tab-panel_.chat-bar_&.send]:[background:var(--foreground)] [.wb-tab-panel_.chat-bar_&.send]:[color:var(--background)] [.wb-tab-panel_.chat-bar_&.send:disabled]:[background:color-mix(in_srgb,var(--foreground)_35%,var(--chat-canvas))] [.wb-tab-panel_.chat-bar_&.send:disabled]:[color:var(--chat-canvas)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] flex-none w-8 h-8 inline-flex items-center justify-center border-0 [border-radius:50%] cursor-pointer [&.send]:[background:var(--primary)] [&.send]:[color:var(--on-primary)] [&.send:disabled]:[background:var(--chat-hover)] [&.send:disabled]:[color:var(--chat-caption)] [&.send:disabled]:cursor-default [&.stop]:[background:var(--chat-hover)] [&.stop]:[color:var(--chat-label)] [&.stop:hover]:[background:color-mix(in_srgb,var(--chat-label)_18%,transparent)] [&:not(amo-x)]:[&.stop.stopping]:[background:var(--chat-hover)] [&.stop.stopping]:cursor-default [&.stop.stopping]:[color:var(--chat-caption)] [&.stop.stopping]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.stop.stopping:hover]:[background:var(--chat-hover)] [&.stop.stopping:hover]:cursor-default [&:not(amo-x)]:[&.stop.stopping:hover]:[color:var(--chat-caption)] [&.stop.stopping:hover]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.attach]:bg-transparent [&:not(amo-x)]:[&.attach]:[color:var(--chat-dim)] [&:not(amo-x)]:[&.attach:hover:not(:disabled)]:[background:var(--chat-hover)] [&:not(amo-x):not(amo-x)]:[&.attach:hover:not(:disabled)]:[color:var(--chat-label)] [&.attach:disabled]:cursor-default [&.attach:disabled]:[opacity:0.5] attach"
                aria-label="添加图片或文件"
                title={isRemote ? "添加图片或文件（也可以粘贴截图或拖进来）：发送时一起传到那台电脑，每个最多 20 MB" : "添加图片或文件（也可以粘贴或拖进来）"}
                disabled={readOnly}
                onClick={() => picker.current?.click()}
              >
                {workbenchFocus !== null ? <OrcaAttach size={16} strokeWidth={2} aria-hidden="true" /> : <IconPaperclip />}
              </button>
              <input
                ref={picker}
                type="file"
                multiple
                hidden
                data-testid="attach-input"
                onChange={(e) => {
                  attach.addDropped([...(e.currentTarget.files ?? [])]);
                  e.currentTarget.value = "";
                }}
              />
              <SessionOptionsBar link={link} session={session} profile={profile} profiles={profiles} presets={presets} disabled={readOnly || isRemote} {...(isRemote && copyRemote ? { remote: { name: copyRemote.name, mcp: !!copyRemote.mcp, writable: !readOnly && !blocked && copyRemote.state === "active" } } : {})} />
              <span
                className="composer-hint [.wb-tab-panel_.chat-bar_>_&]:[order:4] [.wb-tab-panel_.chat-bar_>_&]:flex-1 [.wb-tab-panel_.chat-bar_>_&]:min-w-0 [.wb-tab-panel_.chat-bar_>_&]:[padding:0_6px] @max-[380px]/pane:[.wb-tab-panel_.chat-bar_>_&]:hidden min-w-0 overflow-hidden text-ellipsis whitespace-nowrap text-[12px] [color:var(--chat-dim)]"
                {...(blocked ? { "data-testid": "remote-blocked" } : {})}
                {...(sending && sending === session?.id && !blocked && !attachHold ? { title: `Host 还没回应这条消息；${SEND_GIVE_UP_MS / 1000} 秒内还没有，文字会放回输入框` } : halting && !blocked && !attachHold ? { title: "模型手上的命令或回复收住可能要几秒，这一轮结束前会一直显示" } : {})}
              >{blocked || attachHold || handoffHold || (sending && sending === session?.id ? "正在发送…" : "") || (halting === "stop" ? "正在停止…" : halting === "now" ? "正在打断，停下后马上发出…" : "") || (generating && !readOnly && !planReview ? (waitsForTurn ? "本轮结束后发出 · Ctrl+Enter 立即发送" : `${sendsNow ? "" : "生成中："}${queues ? "工具调用后或本轮结束后读到" : "发送会插入到当前回合"}${sendsNow ? " · Ctrl+Enter 立即发送" : ""}`) : "")}</span>
              <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
              {workbenchFocus !== null && <WorkbenchDictation key={sessionId} disabled={!focusedPane || readOnly}
                onText={(text) => setDraft((current) => current && !/\s$/.test(current) ? current + " " + text : current + text)} />}
              {generating && !readOnly && !blocked && (
                <button
                  type="button"
                  className={`round-btn [.wb-tab-panel_.chat-bar_&.attach]:w-7 [.wb-tab-panel_.chat-bar_&.attach]:h-7 [.wb-tab-panel_.chat-bar_&.attach]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&.attach]:[background:none] [.wb-tab-panel_.chat-bar_&.attach]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&.send]:w-7.5 [.wb-tab-panel_.chat-bar_&.send]:h-7.5 [.wb-tab-panel_.chat-bar_&.stop]:w-7.5 [.wb-tab-panel_.chat-bar_&.stop]:h-7.5 [.wb-tab-panel_.chat-bar_&.send]:[background:var(--foreground)] [.wb-tab-panel_.chat-bar_&.send]:[color:var(--background)] [.wb-tab-panel_.chat-bar_&.send:disabled]:[background:color-mix(in_srgb,var(--foreground)_35%,var(--chat-canvas))] [.wb-tab-panel_.chat-bar_&.send:disabled]:[color:var(--chat-canvas)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] flex-none w-8 h-8 inline-flex items-center justify-center border-0 [border-radius:50%] cursor-pointer [&.send]:[background:var(--primary)] [&.send]:[color:var(--on-primary)] [&.send:disabled]:[background:var(--chat-hover)] [&.send:disabled]:[color:var(--chat-caption)] [&.send:disabled]:cursor-default [&.stop]:[background:var(--chat-hover)] [&.stop]:[color:var(--chat-label)] [&.stop:hover]:[background:color-mix(in_srgb,var(--chat-label)_18%,transparent)] [&:not(amo-x)]:[&.stop.stopping]:[background:var(--chat-hover)] [&.stop.stopping]:cursor-default [&.stop.stopping]:[color:var(--chat-caption)] [&.stop.stopping]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.stop.stopping:hover]:[background:var(--chat-hover)] [&.stop.stopping:hover]:cursor-default [&:not(amo-x)]:[&.stop.stopping:hover]:[color:var(--chat-caption)] [&.stop.stopping:hover]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.attach]:bg-transparent [&:not(amo-x)]:[&.attach]:[color:var(--chat-dim)] [&:not(amo-x)]:[&.attach:hover:not(:disabled)]:[background:var(--chat-hover)] [&:not(amo-x):not(amo-x)]:[&.attach:hover:not(:disabled)]:[color:var(--chat-label)] [&.attach:disabled]:cursor-default [&.attach:disabled]:[opacity:0.5] stop${halting === "stop" ? " stopping" : ""}`}
                  onClick={stop}
                  disabled={halting === "stop"}
                  aria-label={halting === "stop" ? "正在停止" : "打断"}
                  title={halting === "stop" ? "正在停止：等模型收住手上的这一步" : unansweredPrompt(items) ? "停止生成：还没有回复，刚发的消息放回输入框" : "停止生成"}
                >
                  {workbenchFocus !== null ? <OrcaStop size={12} fill="currentColor" strokeWidth={0} aria-hidden="true" /> : <IconStop />}
                </button>
              )}
              <button
                type="button"
                className="round-btn [.wb-tab-panel_.chat-bar_&.attach]:w-7 [.wb-tab-panel_.chat-bar_&.attach]:h-7 [.wb-tab-panel_.chat-bar_&.attach]:[border-radius:8px] [.wb-tab-panel_.chat-bar_&.attach]:[background:none] [.wb-tab-panel_.chat-bar_&.attach]:[color:var(--chat-foreground-faint)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[background:var(--pill-hover-bg)] [.wb-tab-panel_.chat-bar_&.attach:hover:not(:disabled)]:[color:var(--chat-foreground)] [.wb-tab-panel_.chat-bar_&.send]:w-7.5 [.wb-tab-panel_.chat-bar_&.send]:h-7.5 [.wb-tab-panel_.chat-bar_&.stop]:w-7.5 [.wb-tab-panel_.chat-bar_&.stop]:h-7.5 [.wb-tab-panel_.chat-bar_&.send]:[background:var(--foreground)] [.wb-tab-panel_.chat-bar_&.send]:[color:var(--background)] [.wb-tab-panel_.chat-bar_&.send:disabled]:[background:color-mix(in_srgb,var(--foreground)_35%,var(--chat-canvas))] [.wb-tab-panel_.chat-bar_&.send:disabled]:[color:var(--chat-canvas)] [transition:color_150ms_cubic-bezier(0.4,0,0.2,1),background-color_150ms_cubic-bezier(0.4,0,0.2,1),border-color_150ms_cubic-bezier(0.4,0,0.2,1),opacity_150ms_cubic-bezier(0.4,0,0.2,1)] flex-none w-8 h-8 inline-flex items-center justify-center border-0 [border-radius:50%] cursor-pointer [&.send]:[background:var(--primary)] [&.send]:[color:var(--on-primary)] [&.send:disabled]:[background:var(--chat-hover)] [&.send:disabled]:[color:var(--chat-caption)] [&.send:disabled]:cursor-default [&.stop]:[background:var(--chat-hover)] [&.stop]:[color:var(--chat-label)] [&.stop:hover]:[background:color-mix(in_srgb,var(--chat-label)_18%,transparent)] [&:not(amo-x)]:[&.stop.stopping]:[background:var(--chat-hover)] [&.stop.stopping]:cursor-default [&.stop.stopping]:[color:var(--chat-caption)] [&.stop.stopping]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.stop.stopping:hover]:[background:var(--chat-hover)] [&.stop.stopping:hover]:cursor-default [&:not(amo-x)]:[&.stop.stopping:hover]:[color:var(--chat-caption)] [&.stop.stopping:hover]:[animation:msg-delivery-pulse_1.4s_ease-in-out_infinite] [&:not(amo-x)]:[&.attach]:bg-transparent [&:not(amo-x)]:[&.attach]:[color:var(--chat-dim)] [&:not(amo-x)]:[&.attach:hover:not(:disabled)]:[background:var(--chat-hover)] [&:not(amo-x):not(amo-x)]:[&.attach:hover:not(:disabled)]:[color:var(--chat-label)] [&.attach:disabled]:cursor-default [&.attach:disabled]:[opacity:0.5] send"
                onClick={() => void send()}
                disabled={!canSend}
                aria-label={isRevising ? "发送修改意见" : sendLabel}
                title={isRevising ? "把修改意见发给 Claude" : generating ? `${queues ? "排队发送" : "插话发送"}${sendsNow ? "（Ctrl+Enter 立即发送：打断当前这一步）" : ""}` : "发送消息"}
              >
                {workbenchFocus !== null ? <OrcaSend size={16} strokeWidth={2.25} aria-hidden="true" /> : <IconArrowUp />}
              </button>
            </div>
          </div>
          )}
          <ComposerStats stats={stats} canCompact={!readOnly && canCompact && !isRemote} busy={generating || compacting} compacting={compacting} onCompact={() => void runCommand(COMPACT, "")} />
        </div>
      )}
      </div>
      {finding && session && (
        <FileSelector
          link={link}
          workspaceId={session.workspaceId}
          initialQuery={finding.query}
          onPick={(path) => attach.addFiles([path])}
          onMark={(path) => markFileMessage(link, path, session?.id)}
          onClose={() => {
            setFinding(null);
            requestAnimationFrame(() => document.querySelector<HTMLTextAreaElement>(".chat-input textarea")?.focus());
          }}
        />
      )}
      {mentions.askingTemplate && (
        <PromptTemplateDialog
          link={link}
          workspaceId={session?.workspaceId ?? null}
          projects={projects ?? []}
          {...(isRemote && session.taskId ? { remote: remoteTaskTemplates(link, session.taskId, tasks.find((t) => t.id === session.taskId)?.remote?.name ?? "那台电脑") } : {})}
          onDone={(body) => {
            const caret = mentions.finishTemplate(body);
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
              el?.focus();
              if (el && caret !== null) el.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {mentions.askingCommit && (
        <QuickCommitDialog
          onDone={(push) => {
            const caret = mentions.finishCommit(push);
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
              el?.focus();
              if (el && caret !== null) el.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
      {mentions.askingSubsession && session && (
        <SubSessionDialog
          link={link}
          profiles={profiles}
          defaultPick={{ profileId: session.profileId, model: session.options.model ?? null }}
          notes={subsessionNotes}
          onDone={(spec) => {
            const caret = mentions.finishSubsession(spec);
            requestAnimationFrame(() => {
              const el = document.querySelector<HTMLTextAreaElement>(".chat-input textarea");
              el?.focus();
              if (el && caret !== null) el.setSelectionRange(caret, caret);
            });
          }}
        />
      )}
    </>
  );
}
