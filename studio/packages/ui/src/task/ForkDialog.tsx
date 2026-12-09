import { useEffect, useMemo, useState } from "react";
import type { ForkRequest, ForkTurn, McpSessionState, ModelProfile, Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { Modal } from "../lib/Modal.js";
import { activeModel, effortLabel, useProfileChoices } from "../lib/choices.js";
import { EffortBars, FastToggle, Mark, PermissionTiles } from "../chat/pickers.js";
import { McpPick, mcpToSend, type McpOfferLoad } from "../mcp/McpPick.js";

/** A session's MCP as the picker lists it (2026-11-17: one picker for 新任务, 新会话, 分支, here and remote). */
const offerOf = (s: McpSessionState): McpOfferLoad => ({ list: { entries: s.entries.map((e) => ({ name: e.name, source: e.source, on: e.on, ...(e.note ? { note: e.note } : {}) })), perSession: s.perSession, ...(s.locked ? { locked: s.locked } : {}) } });

// 分支 (2026-11-10, plans/done/session-fork.md; the look picked from plans/done/session-fork-dialog.html): from which turn, under
// the session or beside it, its title, and — folded until asked — the model of the same channel, effort, Fast,
// permissions and (Claude) MCP. Everything starts as the session has it.

type Mode = "sub" | "peer";

const defaultTitle = (session: Session, turn: ForkTurn | undefined) => `${session.title || "会话"} · ${turn ? `第 ${turn.n} 轮分支` : "分支"}`;

/**
 * `remote` (远程分支, 2026-11-12): the session is a remote task's copy — the branch is made on that computer (`name`),
 * on the session's model and settings (this one has no list of that computer's models to pick from); `runtime`: its CLI
 * there, where that computer said.
 */
export function ForkDialog({ link, session, profile, turnId, remote, onClose, onForked }: { link: HostLink; session: Session; profile: ModelProfile | undefined; turnId?: string; remote?: { name: string; runtime?: Session["runtime"]; /** That computer lists its MCP to pick from (2026-11-17). */ mcp?: boolean }; onClose(): void; onForked(s: Session): void }) {
  const [picked, setPicked] = useState<string | undefined>(turnId);
  const [mode, setMode] = useState<Mode>("sub");
  const [title, setTitle] = useState<string | null>(null);
  const [more, setMore] = useState(false);
  const [model, setModel] = useState<string | null>(session.options.model ?? null);
  const [effort, setEffort] = useState<string | null>(session.options.effort ?? null);
  const [fast, setFast] = useState<boolean | undefined>(session.options.fast);
  const [permission, setPermission] = useState<string | null>(session.options.permission ?? null);
  // The session's MCP to start the branch from (a remote copy's: that computer's, 远程选 MCP 2026-11-17).
  const [mcp, setMcp] = useState<McpOfferLoad>(null);
  const [mcpWant, setMcpWant] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const { choices } = useProfileChoices(link, session.profileId);
  const claude = (remote ? remote.runtime : session.runtime) === "claude";

  // Reply text can arrive before its turn is final. Keep the dialog in sync while the person reads it.
  const [turns] = useLiveResource<ForkTurn[] | null>({
    initial: null,
    reset: true,
    load: () => call(link, "GET /api/sessions/:id/fork-turns", { id: session.id }).then((list) => {
      setReadError(null);
      return list;
    }),
    reloadOn: (event) => ((event.type === "item.appended" || event.type === "item.updated") && event.item.sessionId === session.id && event.item.type === "turn")
      || (event.type === "items.reloaded" && event.sessionId === session.id)
      || (event.type === "session.upserted" && event.session.id === session.id),
    reloadDelay: 45,
    onError: (err) => setReadError(err instanceof HostApiError ? err.message : String(err)),
  }, [link, session.id]);

  useEffect(() => {
    // Codex's MCP is fixed when its app-server starts: a branch has the session's. A copy's is read on the computer it
    // runs on (an older Studio there has none to give).
    if (claude && (!remote || remote.mcp))
      call(link, "GET /api/sessions/:id/mcp", { id: session.id }).then(
        (s) => setMcp(offerOf(s)),
        (err: unknown) => setMcp({ error: err instanceof HostApiError ? err.message : String(err) }),
      );
  }, [link, session.id, claude, !remote, !!remote?.mcp]);

  const turn = turns?.find((item) => item.turnId === picked && item.forkable)
    ?? turns?.slice().reverse().find((item) => item.forkable);
  const current = useMemo(() => (choices ? activeModel(choices, { ...session.options, ...(model ? { model } : {}) }) : undefined), [choices, model, session.options]);
  const mcpSend = mcpToSend(mcp, mcpWant);
  const mcpCount = mcp && "list" in mcp ? mcp.list.entries.filter((e) => mcpWant[e.name] ?? e.on).length : null;
  const options: NonNullable<ForkRequest["options"]> = {
    ...(model !== (session.options.model ?? null) ? { model } : {}),
    ...(effort !== (session.options.effort ?? null) ? { effort } : {}),
    ...(fast !== session.options.fast ? { fast: fast ?? null } : {}),
    ...(permission !== (session.options.permission ?? null) ? { permission } : {}),
    ...(mcpSend ? { mcp: mcpSend } : {}),
  };
  const changed = Object.keys(options).length;
  const permissionLabel = choices?.permissions.find((p) => p.id === (permission ?? choices.defaultPermission))?.label ?? "默认权限";
  const summary = [current?.label ?? model ?? "默认型号", current?.efforts.length ? effortLabel(effort ?? current.defaultEffort ?? "") || "默认" : null, fast ? "Fast" : null, permissionLabel, mcpCount !== null && claude ? `MCP ${mcpCount} 个` : null].filter(Boolean).join(" · ");

  const pickModel = (id: string) => {
    setModel(id);
    const m = choices?.models.find((x) => x.id === id);
    if (m && effort && !m.efforts.includes(effort)) setEffort(null);
    if (m && !m.fast) setFast(undefined);
  };

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const body: ForkRequest = { ...(turn ? { turnId: turn.turnId } : {}), as: mode, ...(title !== null && title.trim() ? { title: title.trim() } : {}), ...(changed ? { options } : {}) };
      const s = await call(link, "POST /api/sessions/:id/fork", { id: session.id }, body);
      onForked(s);
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
      setBusy(false);
    }
  };

  return (
    <Modal className="fork-dialog w-150 gap-3" labelledBy="fork-dialog-title" testId="fork-dialog" busy={busy} onClose={onClose}>
      <div className="fork-head flex items-baseline gap-2.5">
        <span className="modal-title" id="fork-dialog-title">
          分支
        </span>
        <span className="fork-from [color:var(--text-faint)] [font-size:var(--fs-cap)] min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">从「{session.title || "会话"}」</span>
      </div>
      <div className="fork-field grid [grid-template-columns:64px_1fr] gap-2.5 items-start [&_>_div]:flex [&_>_div]:flex-col [&_>_div]:gap-1 [&_>_div]:min-w-0">
        <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">从哪轮</span>
        <div>
          <select className="fork-select w-full [height:var(--ctl)] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--bg)] [color:var(--text)] [padding:0_10px] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)]" aria-label="从哪一轮分支" value={turn?.turnId ?? ""} disabled={!turns?.length} onChange={(e) => setPicked(e.target.value)} data-testid="fork-turn">
            {!turns && <option value="">正在读取…</option>}
            {turns && !turns.length && <option value="">还没有对话</option>}
            {turns?.map((t) => (
              <option key={t.turnId} value={t.turnId} disabled={!t.forkable} title={t.why}>
                第 {t.n} 轮 · {t.prompt || "（没有文字）"}
                {t.forkable ? "" : `（${t.state === "running" ? "还在跑" : "不能选"}）`}
              </option>
            ))}
          </select>
          {turns && turn && (
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
              带上第 1 到第 {turn.n} 轮{turns.length > turn.n ? `，后面 ${turns.length - turn.n} 轮不带` : ""}
            </span>
          )}
          {claude && turns?.some((t) => !t.forkable && t.state !== "running") && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">灰掉的轮次是 Studio 开始记录分支位置之前跑的，只能从最新一轮分支。</span>}
        </div>
      </div>
      <div className="fork-field grid [grid-template-columns:64px_1fr] gap-2.5 items-start [&_>_div]:flex [&_>_div]:flex-col [&_>_div]:gap-1 [&_>_div]:min-w-0">
        <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">方式</span>
        <div>
          <div className="fork-seg inline-flex self-start [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] overflow-hidden [&_button]:[border-width:0] [&_button]:[border-style:none] [&_button]:[border-color:currentcolor] [&_button]:[border-right-width:1px] [&_button]:[border-right-style:solid] [&_button]:[border-right-color:var(--border)] [&_button]:bg-transparent [&_button]:[color:var(--text-dim)] [&_button]:[height:var(--ctl-s)] [&_button]:[padding:0_14px] [&_button]:[font-style:inherit] [&_button]:[font-variant:inherit] [&_button]:[font-weight:inherit] [&_button]:[line-height:inherit] [&_button]:[font-family:inherit] [&_button]:[font-size:var(--fs-sm)] [&_button]:cursor-pointer [&_button:last-child]:[border-right:0] [&_button[aria-checked='true']]:[background:var(--selected)] [&_button[aria-checked='true']]:[color:var(--primary)] [&_button[aria-checked='true']]:font-semibold" role="radiogroup" aria-label="方式">
            {(["sub", "peer"] as const).map((m) => (
              <button key={m} type="button" role="radio" aria-checked={mode === m} onClick={() => setMode(m)} data-testid={`fork-mode-${m}`}>
                {m === "sub" ? "子会话" : "平级会话"}
              </button>
            ))}
          </div>
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">{mode === "sub" ? "挂在原会话下面，原会话归档时一起归档" : "和原会话并列，各自归档"}</span>
        </div>
      </div>
      <div className="fork-field grid [grid-template-columns:64px_1fr] gap-2.5 items-start [&_>_div]:flex [&_>_div]:flex-col [&_>_div]:gap-1 [&_>_div]:min-w-0">
        <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">标题</span>
        <input className="fork-input w-full [height:var(--ctl)] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--bg)] [color:var(--text)] [padding:0_10px] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] [font-size:var(--fs-sm)]" aria-label="标题" value={title ?? defaultTitle(session, turn)} maxLength={100} onChange={(e) => setTitle(e.target.value)} data-testid="fork-title" />
      </div>
      {remote ? (
        <div className="fork-field grid [grid-template-columns:64px_1fr] gap-2.5 items-start [&_>_div]:flex [&_>_div]:flex-col [&_>_div]:gap-1 [&_>_div]:min-w-0" data-testid="fork-remote">
          <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">设置</span>
          <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">和原会话一样：分支建在 {remote.name} 上、在那边跑，用原会话的模型、思考强度和审批（那边设了远程权限上限的，按上限）。建好后在这里看、接着发消息。</span>
        </div>
      ) : null}
      {remote && claude ? (
        <div className="fork-field grid [grid-template-columns:64px_1fr] gap-2.5 items-start [&_>_div]:flex [&_>_div]:flex-col [&_>_div]:gap-1 [&_>_div]:min-w-0" data-testid="fork-remote-mcp">
          <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">MCP</span>
          <McpPick where={remote.name} state={mcp} want={mcpWant} onWant={setMcpWant} old={!remote.mcp} disabled={busy} />
        </div>
      ) : null}
      {remote ? null : (
      <button type="button" className="fork-summary flex items-center gap-2.5 w-full text-left [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--bg)] [color:var(--text)] [padding:4px_10px] [font:inherit] cursor-pointer" aria-expanded={more} onClick={() => setMore((v) => !v)} data-testid="fork-more">
        <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">设置</span>
        <span className="fork-summary-text flex-1 min-w-0 [color:var(--text-dim)] [font-size:var(--fs-sm)] overflow-hidden text-ellipsis whitespace-nowrap">
          {changed ? `改了 ${changed} 项：` : "和原会话一样："}
          {summary}
        </span>
        <span className="fork-summary-chev [color:var(--text-faint)] [font-size:var(--fs-cap)] whitespace-nowrap">{more ? "收起 ▴" : "改 ▾"}</span>
      </button>
      )}
      {more && choices && !remote && (
        <div className="fork-more flex flex-col gap-3 [border-left:2px_solid_var(--border)] pl-3">
          <div className="fork-sub flex flex-col gap-1.5">
            <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">模型</span>
            <div className="tray-row flex gap-1.5 flex-wrap items-stretch" role="group" aria-label="型号">
              {choices.models.map((m) => (
                <button key={m.id} type="button" className="mtile inline-flex items-center gap-1.75 [height:var(--ctl)] [padding:0_10px_0_4px] [border:1px_solid_var(--border)] [border-radius:var(--r-btn)] [background:var(--panel)] [color:var(--text)] [font-size:var(--fs-sm)] whitespace-nowrap cursor-pointer enabled:hover:[border-color:var(--text-faint)] aria-pressed:[border-color:var(--primary)] aria-pressed:[box-shadow:inset_0_0_0_1px_var(--primary)] disabled:[opacity:0.45] disabled:cursor-default [&.small]:h-6 [&.small]:[padding:0_8px_0_3px] [&.small]:gap-1.5 [&.small]:[font-size:var(--fs-cap)] [html_&[aria-pressed='true']]:[border-color:color-mix(in_srgb,var(--foreground)_35%,var(--background))] [html_&[aria-pressed='true']]:[box-shadow:none] [html_&[aria-pressed='true']]:[background:var(--accent)]" aria-pressed={current?.id === m.id} title={m.description} onClick={() => pickModel(m.id)}>
                  <Mark profile={profile} small />
                  <span className="mtile-main">{m.label}</span>
                </button>
              ))}
            </div>
            <div className="fork-row flex items-center gap-3 flex-wrap">
              {current && current.efforts.length > 0 && <EffortBars efforts={current.efforts} value={effort} fallback={current.defaultEffort} onChange={setEffort} />}
              <FastToggle fast={current?.fast} value={fast} onChange={setFast} />
            </div>
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">只列 {profile?.label ?? "这个渠道"} 的模型：分支不能换到别的渠道。</span>
          </div>
          <div className="fork-sub flex flex-col gap-1.5">
            <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">审批</span>
            <PermissionTiles choices={choices} value={permission} onChange={setPermission} />
          </div>
          <div className="fork-sub flex flex-col gap-1.5">
            <span className="fork-label [color:var(--text-dim)] [font-size:var(--fs-cap)] [letter-spacing:var(--ls-label)] [line-height:var(--ctl)] whitespace-nowrap [.fork-summary_&]:[line-height:1.6] [&:not(amo-x)]:[.fork-sub_&]:[line-height:1.4]">MCP</span>
            {claude ? (
              <McpPick state={mcp} want={mcpWant} onWant={setMcpWant} disabled={busy} testId="fork-mcp" />
            ) : (
              <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">和原会话一样：Codex 的 MCP 跟着它的后台进程，分支时改不了。</span>
            )}
          </div>
        </div>
      )}
      {(error || readError) && (
        <span className="form-error" role="alert">
          {error || readError}
        </span>
      )}
      <div className="fork-actions flex items-center gap-2">
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">原会话不受影响</span>
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        <button type="button" className="btn-ghost" onClick={onClose}>
          取消
        </button>
        <button type="button" className="btn-primary" disabled={busy || !turns || (turns.length > 0 && !turn?.forkable)} onClick={() => void submit()} data-testid="fork-submit">
          分支
        </button>
      </div>
    </Modal>
  );
}
