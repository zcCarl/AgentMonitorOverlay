import { useState } from "react";
import type { ModelProfile, Session } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { sessionModelName, useChoicesFor } from "../lib/choices.js";
import { canSelectHandoff, channelModelLabel, handoffSendHold } from "../chat/modelHandoff.js";

export function PendingHandoffBar({ link, session, profiles, disabled }: { link: HostLink; session: Session; profiles: readonly ModelProfile[]; disabled: boolean }) {
  const pending = session.pendingHandoff;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = useChoicesFor(link, pending ? [session.profileId, pending.profileId] : []);
  if (!pending) return null;
  const label = (id: string, options: Session["options"]) => channelModelLabel(profiles, id, sessionModelName(choices.get(id) ?? null, options) ?? profiles.find((p) => p.id === id)?.model ?? undefined);
  const cancel = async () => {
    setBusy(true);
    setError(null);
    try { await call(link, "DELETE /api/sessions/:id/handoff", { id: session.id }); }
    catch (err) { setError(err instanceof HostApiError ? err.message : String(err)); }
    finally { setBusy(false); }
  };
  return <div className="w-full [max-width:var(--chat-width)] rounded-lg border [border-color:var(--chat-hairline)] [background:var(--chat-hover)] px-3 py-2 text-xs [color:var(--chat-label)]" data-testid="pending-handoff">
    <div className="flex items-center gap-2"><span className="min-w-0 flex-1 [overflow-wrap:anywhere]" role="status">下一条消息将交接上下文：{label(session.profileId, session.options)} → {label(pending.profileId, pending.options)}</span>
      <button type="button" className="link-btn shrink-0" disabled={busy || !canSelectHandoff(session, disabled)} onClick={() => void cancel()}>{busy ? "正在取消…" : "取消"}</button></div>
    {handoffSendHold(session) && <p aria-live="polite" className="mt-2 leading-relaxed text-muted-foreground">{handoffSendHold(session)}</p>}
    {error && <div role="alert" className="form-error mt-1">{error}</div>}
  </div>;
}
