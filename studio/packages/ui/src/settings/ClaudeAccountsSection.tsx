import { useEffect, useState } from "react";
import type { ClaudeAccount, ClaudeAccountsState, StudioSettings } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";

// 设置 → 模型 → Claude 订阅 (Claude 多账号, 2026-11-03, the user: 登录多账号在设置界面做). Each account is a Claude Code
// config dir of its own, signed in with Claude Code's own `auth login` (Studio keeps no Claude.ai credential); the
// added ones share the default dir's conversation records, so a session goes on under whichever account is current.
// Switching is refused while a Claude session is at work.

const PLAN: Record<string, string> = { max: "Max", pro: "Pro", team: "Team", enterprise: "Enterprise", free: "Free" };

export function ClaudeAccountsSection({ link, settings }: { link: HostLink; settings: StudioSettings }) {
  // Every change reaches here with the settings; the page also reads the list when it opens (a login made in a terminal,
  // or one gone, shows at once) and after each action.
  const [state, setState] = useState<ClaudeAccountsState>(settings.claudeAccounts);
  useEffect(() => setState(settings.claudeAccounts), [settings.claudeAccounts]);
  useEffect(() => {
    call(link, "GET /api/claude-accounts")
      .then(setState)
      .catch(() => undefined);
  }, [link]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; error?: boolean } | null>(null);
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const local = settings.claudeLocal;

  async function act(key: string, fn: () => Promise<ClaudeAccountsState>, done?: string) {
    setBusy(key);
    setMessage(null);
    try {
      setState(await fn());
      if (done) setMessage({ text: done });
    } catch (err) {
      setMessage({ text: err instanceof HostApiError ? err.message : String(err), error: true });
    } finally {
      setBusy(null);
    }
  }

  const current = state.accounts.find((a) => a.id === state.current);
  return (
    <div className="claude-login flex flex-col gap-2 [.channel-extra_.claude-code-section_+_&]:[border-top:1px_solid_var(--border)] [.channel-extra_.claude-code-section_+_&]:pt-2.5 [.channel-extra_.claude-code-section_+_&]:mt-2.5" aria-label="Claude 订阅" data-testid="claude-accounts">
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
        用本机 Claude Code 的登录。可以登录多个账号（每个账号一个独立的配置目录，Claude Code 官方的多账号做法），在这里或左下角的额度里切换；Claude 订阅的会话都用「正在使用」的那个账号。
      </span>
      <div className="claude-accounts flex flex-col [border:1px_solid_var(--border)] [border-radius:var(--r-s)]" role="list">
        {state.accounts.map((a) => (
          <AccountRow
            key={a.id}
            link={link}
            account={a}
            current={a.id === state.current}
            switchBlocked={state.switchBlocked}
            busy={busy}
            act={act}
          />
        ))}
      </div>
      {adding ? (
        <form
          className="claude-account-add flex items-center gap-1.5 flex-wrap [&_.field]:[flex:1_1_220px] [&_.field]:min-w-0"
          onSubmit={(e) => {
            e.preventDefault();
            void act("add", () => call(link, "POST /api/claude-accounts", {}, { label }), "已开始登录：在打开的浏览器里登录要添加的账号").then(() => {
              setAdding(false);
              setLabel("");
            });
          }}
        >
          <input className="field" value={label} onChange={(e) => setLabel(e.target.value)} placeholder="名字（可不填，默认用账号邮箱）" maxLength={60} aria-label="账号名字" data-testid="claude-account-label" autoFocus />
          <button type="submit" className="btn-primary small" disabled={busy === "add"} data-testid="claude-account-add-go">
            {busy === "add" ? "正在启动…" : "登录"}
          </button>
          <button type="button" className="btn-ghost small" onClick={() => setAdding(false)}>
            取消
          </button>
        </form>
      ) : (
        <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
          <button type="button" className="btn-ghost small" onClick={() => setAdding(true)} data-testid="claude-account-add">
            + 添加账号
          </button>
          {state.switchBlocked && (
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="claude-switch-blocked">
              {state.switchBlocked}
            </span>
          )}
        </div>
      )}
      {message && (
        <span className={message.error ? "form-error" : "settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]"} role={message.error ? "alert" : undefined}>
          {message.text}
        </span>
      )}
      <ul className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] claude-login-notes m-0 pl-4.5 flex flex-col gap-1" data-testid="claude-login-notes">
        <li>
          对话记录写进 <code>{local.dir}\projects</code>，和你终端的会话放在一起；添加的账号也用这一份（链接过去），所以切换账号后会话能接着聊，Claude 的记忆也是同一份。
        </li>
        <li>添加的账号沿用默认账号的 CLAUDE.md、settings.json、skills 和插件（以默认账号的为准）；MCP 服务器只用 Studio 自己的。</li>
        <li>有 Claude 会话正在进行时不能切换；切换后，空闲会话的下一条消息就用新账号。{current ? `现在用的是「${current.label}」。` : ""}</li>
        <li>左下角的额度按账号分开显示，各读各的登录（只读）。</li>
      </ul>
    </div>
  );
}

function AccountRow({
  link,
  account: a,
  current,
  switchBlocked,
  busy,
  act,
}: {
  link: HostLink;
  account: ClaudeAccount;
  current: boolean;
  switchBlocked: string | null;
  busy: string | null;
  act(key: string, fn: () => Promise<ClaudeAccountsState>, done?: string): Promise<void>;
}) {
  const [code, setCode] = useState("");
  const [renaming, setRenaming] = useState<string | null>(null);
  const signedIn = a.signedIn !== false;
  const waiting = a.login?.state === "waiting";
  const sub = [a.email && a.email !== a.label ? a.email : null, a.plan ? (PLAN[a.plan] ?? a.plan) : null].filter(Boolean).join(" · ");
  return (
    <div className={current ? "claude-account flex flex-col gap-1 [padding:8px_10px] [.claude-account_+_&]:[border-top:1px_solid_var(--border)] [&.current]:[background:var(--chip)] current" : "claude-account flex flex-col gap-1 [padding:8px_10px] [.claude-account_+_&]:[border-top:1px_solid_var(--border)] [&.current]:[background:var(--chip)]"} role="listitem" data-testid="claude-account" data-id={a.id} data-current={current ? "1" : "0"}>
      <div className="claude-account-head flex items-center gap-2 flex-wrap min-w-0">
        {renaming !== null ? (
          <form
            className="claude-account-rename flex items-center gap-1.5 flex-wrap [&_.field]:w-50"
            onSubmit={(e) => {
              e.preventDefault();
              void act(`rename:${a.id}`, () => call(link, "PATCH /api/claude-accounts/:id", { id: a.id }, { label: renaming })).then(() => setRenaming(null));
            }}
          >
            <input className="field" value={renaming} onChange={(e) => setRenaming(e.target.value)} maxLength={60} aria-label="账号名字" autoFocus />
            <button type="submit" className="btn-ghost small">
              保存
            </button>
            <button type="button" className="btn-ghost small" onClick={() => setRenaming(null)}>
              取消
            </button>
          </form>
        ) : (
          <b className="claude-account-name text-[13px] max-w-65 overflow-hidden text-ellipsis whitespace-nowrap" title={a.dir}>
            {a.label}
          </b>
        )}
        {current && <span className="claude-account-badge text-[12px] [color:var(--running-text)]">✓ 正在使用</span>}
        {a.isDefault && <span className="claude-account-tag text-[11.5px] [color:var(--text-dim)] [border:1px_solid_var(--border)] [border-radius:9px] [padding:0_6px] leading-[17px]">本机默认</span>}
        <span className="spacer [.wb-tab-panel_.thread-head.docked_&]:flex-1 [.wb-tab-panel_.thread-head.docked_&]:min-w-1 [.wb-tab-panel_.chat-bar_>_&]:[order:5] [.wb-tab-panel_.chat-bar_>_&]:[flex:0_0_0] [.plan-win-bar_&]:flex-1 [.plan-win-actions_&]:flex-1 flex-1 [.description-dialog-actions_&]:flex-1 [.fork-actions_&]:flex-1 [.duty-dialog_&]:flex-1 [.stats-top_&]:flex-1 [.stats-card-head_&]:flex-1 [.gr-head_>_&]:min-w-0 [.file-picker-foot_&]:flex-1 [.folder-picker-foot_&]:flex-1 [.mk-head_&]:flex-1 [.mk-actions_&]:flex-1 [.mk-group-head_&]:flex-1 [.plan-actions_&]:flex-1" />
        {!current && signedIn && !waiting && (
          <button
            type="button"
            className="btn-primary small"
            disabled={!!busy || !!switchBlocked}
            title={switchBlocked ?? `切换到「${a.label}」：之后 Claude 订阅的会话都用这个账号`}
            onClick={() => void act(`switch:${a.id}`, () => call(link, "PUT /api/claude-accounts/current", {}, { id: a.id }), `已切换到「${a.label}」`)}
            data-testid="claude-account-switch"
          >
            {busy === `switch:${a.id}` ? "切换中…" : "切换"}
          </button>
        )}
        {!waiting && (
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => void act(`login:${a.id}`, () => call(link, "POST /api/claude-accounts/:id/login", { id: a.id }))} title="在浏览器里重新登录这个账号">
            {signedIn ? "重新登录" : "登录"}
          </button>
        )}
        {renaming === null && !waiting && (
          <button type="button" className="btn-ghost small" disabled={!!busy} onClick={() => setRenaming(a.label)}>
            改名
          </button>
        )}
        {!a.isDefault && !current && !waiting && (
          <button
            type="button"
            className="btn-ghost small danger"
            disabled={!!busy}
            onClick={() => {
              if (window.confirm(`删除账号「${a.label}」？会删掉它在本机的登录和配置目录；对话记录在默认账号那里，不受影响。`)) void act(`remove:${a.id}`, () => call(link, "DELETE /api/claude-accounts/:id", { id: a.id }), `已删除「${a.label}」`);
            }}
            data-testid="claude-account-remove"
          >
            删除
          </button>
        )}
      </div>
      <span className="claude-account-sub flex items-center gap-2.5 flex-wrap text-[12px] [color:var(--text-dim)] min-w-0">
        <span className={`credential-state text-[12px] [color:var(--text-dim)] [&.saved]:[color:var(--running-text)]${signedIn ? " saved" : ""}`}>{a.signedIn === null ? "无法检测登录" : signedIn ? "已登录" : "未登录"}</span>
        {sub && <span>{sub}</span>}
        <code className="login-dir min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [font-family:var(--font-code)] text-[12px] [color:var(--text-dim)] [.claude-account-sub_&]:min-w-0 [.claude-account-sub_&]:overflow-hidden [.claude-account-sub_&]:text-ellipsis [.claude-account-sub_&]:whitespace-nowrap [.claude-account-sub_&]:max-w-full" title={a.dir}>
          {a.dir}
        </code>
      </span>
      {a.login && (
        <div className="claude-account-login flex flex-col gap-1.5 pt-1" data-testid="claude-account-login" data-state={a.login.state}>
          {waiting ? (
            <>
              <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">◐ 正在等你在浏览器里登录…{a.login.url ? "" : "（正在打开浏览器）"}</span>
              {a.login.url && (
                <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">
                  浏览器没打开？
                  <button type="button" className="link-btn" onClick={() => void (window.amo?.openExternal ? window.amo.openExternal(a.login!.url!) : window.open(a.login!.url!, "_blank"))}>
                    打开登录页
                  </button>
                  。登录后页面给了一串代码的话，粘贴到这里：
                </span>
              )}
              <form
                className="claude-account-code flex items-center gap-1.5 flex-wrap [&_.field]:[flex:1_1_220px] [&_.field]:min-w-0"
                onSubmit={(e) => {
                  e.preventDefault();
                  void act(`code:${a.id}`, () => call(link, "POST /api/claude-accounts/:id/login/code", { id: a.id }, { code })).then(() => setCode(""));
                }}
              >
                <input className="field" value={code} onChange={(e) => setCode(e.target.value)} placeholder="登录页给的代码（浏览器自动完成时不用填）" aria-label="登录代码" />
                <button type="submit" className="btn-ghost small" disabled={!code.trim()}>
                  提交
                </button>
                <button type="button" className="btn-ghost small" onClick={() => void act(`cancel:${a.id}`, () => call(link, "DELETE /api/claude-accounts/:id/login", { id: a.id }))}>
                  取消登录
                </button>
              </form>
            </>
          ) : (
            <span className="form-error" role="alert">
              ! {a.login.error ?? "登录没有完成"}
              <button type="button" className="link-btn" onClick={() => void act(`cancel:${a.id}`, () => call(link, "DELETE /api/claude-accounts/:id/login", { id: a.id }))}>
                知道了
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
