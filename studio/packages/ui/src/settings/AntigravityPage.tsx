import { useEffect, useRef, useState } from "react";
import type { AntigravityAccount, AntigravityAccountInput, AntigravityStatus, ModelProfile, StudioSettings } from "@amo-studio/protocol";
import { antigravityProfileId } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { AccountCard, pendingLogin, type AccountAction } from "./AntigravityAccountCard.js";
import { AccountForm } from "./AntigravityAccountForm.js";
import { AntigravityRuntime, type RuntimeAction } from "./AntigravityRuntime.js";
import "./antigravity.css";

type Operation = { action: RuntimeAction; id?: never } | { action: AccountAction | "save"; id: string };

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export function AntigravityPage({ link, settings, profiles }: {
  link: HostLink;
  settings: StudioSettings | null;
  profiles: readonly ModelProfile[];
}) {
  const [status, setStatus] = useState<AntigravityStatus | null>(null);
  const [op, setOp] = useState<Operation | null>(null);
  const [editing, setEditing] = useState<string | "new" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [readError, setReadError] = useState<string | null>(null);
  const error = actionError ?? readError;
  const [retry, setRetry] = useState(0);
  const sequence = useRef(0);
  const monitoring = op?.action === "install" || op?.action === "login" || !!status?.runtime.installing || !!status?.accounts.some((a) => pendingLogin(a.login));

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function load() {
      const before = sequence.current;
      try {
        const next = await call(link, "GET /api/antigravity");
        if (active && before === sequence.current) {
          setStatus(next);
          setReadError(null);
        }
      } catch (error) {
        if (active && before === sequence.current) setReadError(errorMessage(error));
      } finally {
        if (active && monitoring) timer = setTimeout(() => void load(), 1200);
      }
    }
    void load();
    return () => { active = false; clearTimeout(timer); };
  }, [link, monitoring, retry]);

  async function perform(operation: Operation, request: () => Promise<AntigravityStatus | void>, done?: () => void) {
    const turn = ++sequence.current;
    setOp(operation);
    setActionError(null);
    try {
      const next = await request();
      if (turn !== sequence.current) return;
      if (next) {
        setStatus(next);
        setReadError(null);
      }
      done?.();
    } catch (error) {
      if (turn === sequence.current) setActionError(errorMessage(error));
    } finally {
      if (turn === sequence.current) {
        ++sequence.current;
        setOp(null);
      }
    }
  }

  function runtimeAction(action: RuntimeAction) {
    const route = action === "check" ? "POST /api/antigravity/check" : action === "install" ? "POST /api/antigravity/install" : action === "cancel" ? "POST /api/antigravity/install/cancel" : "POST /api/antigravity/remove";
    void perform({ action }, () => call(link, route));
  }

  function save(input: AntigravityAccountInput) {
    void perform({ action: "save", id: input.id ?? "new" }, () => call(link, "PUT /api/antigravity/accounts", {}, input), () => setEditing(null));
  }

  function accountAction(account: AntigravityAccount, action: AccountAction, code?: string) {
    const { id, login } = account;
    const args = { id };
    void perform({ action, id }, async () => {
      switch (action) {
        case "toggle":
          return call(link, "PUT /api/antigravity/accounts", {}, { id, label: account.label, method: account.method, enabled: !account.enabled, binaryPath: account.binaryPath, project: account.project, location: account.location });
        case "visibility": {
          const profileId = antigravityProfileId(id);
          const profile = profiles.find((p) => p.id === profileId);
          if (profile) await call(link, "PUT /api/profiles/:id/hidden", { id: profileId }, { hidden: !profile.hidden });
          return;
        }
        case "login": {
          const started = await call(link, "POST /api/antigravity/accounts/:id/login", args);
          // A login can finish before the response arrives (API key), or after settings is reopened (Google OAuth).
          const next = await call(link, "GET /api/antigravity");
          return { ...next, accounts: next.accounts.map((a) => a.id === id && !a.login && pendingLogin(started) ? { ...a, login: started } : a) };
        }
        case "complete":
          if (login && code) return call(link, "POST /api/antigravity/accounts/:id/login/complete", args, { id: login.id, code });
          return;
        case "cancel":
          if (login) return call(link, "POST /api/antigravity/accounts/:id/login/cancel", args, { id: login.id });
          return;
        case "logout":
          return call(link, "POST /api/antigravity/accounts/:id/logout", args);
        case "refresh":
          return call(link, "POST /api/antigravity/accounts/:id/refresh", args);
        case "remove":
          return call(link, "DELETE /api/antigravity/accounts/:id", args);
      }
    });
  }

  const editingAccount = status?.accounts.find((a) => a.id === editing);
  return (
    <div className="agy-page" data-testid="antigravity-page">
      <header className="flex flex-col gap-1">
        <b className="settings-heading [font-family:var(--font-display)] font-bold">Google Antigravity</b>
        <span className="agy-hint">安装运行时并连接账号后，在新建任务或新会话里选择账号和模型。</span>
      </header>
      {!status && !error && <span className="agy-hint" role="status">正在读取状态…</span>}
      {error && <span className="form-error" role="alert">{error}</span>}
      {!status && error && <button type="button" className="btn-ghost small self-start" onClick={() => { setReadError(null); setRetry((i) => i + 1); }}>重试</button>}
      {status && (
        <>
          <AntigravityRuntime runtime={status.runtime} accounts={status.accounts} busy={op ? op.id === undefined ? op.action : "other" : null} onAction={runtimeAction} />
          <div className="agy-line">
            <b>账号</b>
            <button type="button" className="btn-ghost small" disabled={!!op || editing !== null} onClick={() => setEditing("new")}>添加账号</button>
          </div>
          {editing === "new" && <AccountForm account={null} busy={!!op} onSave={save} onCancel={() => setEditing(null)} />}
          {status.accounts.map((account) =>
            editingAccount?.id === account.id ? (
              <AccountForm key={account.id} account={account} busy={!!op} onSave={save} onCancel={() => setEditing(null)} />
            ) : (
              <AccountCard
                key={account.id}
                link={link}
                account={account}
                profile={profiles.find((p) => p.id === antigravityProfileId(account.id))}
                settings={settings}
                runtimeReady={account.binaryPath ? !!account.runtime?.version : !!status.runtime.version}
                busy={op?.id === account.id ? op.action : op ? "other" : null}
                onEdit={() => setEditing(account.id)}
                onAction={(action, code) => accountAction(account, action, code)}
              />
            ),
          )}
          {!status.accounts.length && editing === null && <span className="agy-hint">还没有 Antigravity 账号。</span>}
        </>
      )}
    </div>
  );
}
