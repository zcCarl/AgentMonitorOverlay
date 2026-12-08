import { useEffect, useRef, useState } from "react";
import { errorMessage, unwrap, type LinearIssueTeam, type SourcesStatus, type WorkbenchSourcesBridge } from "./bridge.js";

export function LinearConnection({ bridge, team, onTeam }: { bridge: WorkbenchSourcesBridge; team: string; onTeam(id: string): void }) {
  const [status, setStatus] = useState<SourcesStatus | null>(null);
  const [key, setKey] = useState("");
  const [teams, setTeams] = useState<LinearIssueTeam[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const version = useRef(0);

  async function load(next: string | undefined, token: number) {
    const page = unwrap(await bridge.teams(next));
    if (version.current !== token) return;
    setTeams((previous) => next ? [...new Map([...previous, ...page.items].map((item) => [item.id, item])).values()] : page.items);
    setCursor(page.nextCursor);
  }

  useEffect(() => {
    const token = ++version.current;
    setBusy(true);
    void bridge.status().then(unwrap).then(async (current) => {
      if (version.current !== token) return;
      setStatus(current);
      if (current.linearConnected) await load(undefined, token);
    }).catch((failure: unknown) => {
      if (version.current === token) setError(errorMessage(failure));
    }).finally(() => {
      if (version.current === token) setBusy(false);
    });
    return () => { version.current++; };
  }, [bridge]);

  async function perform(run: (token: number) => Promise<void>) {
    if (busy) return;
    const token = ++version.current;
    setBusy(true);
    setError("");
    try { await run(token); }
    catch (failure) { if (version.current === token) setError(errorMessage(failure)); }
    finally { if (version.current === token) setBusy(false); }
  }

  if (!status) return <p className={error ? "wbs-error" : "wbs-muted"} role={error ? "alert" : "status"}>{error || "正在读取连接状态…"}</p>;
  return (
    <div className="wbs-linear">
      {!status.linearConnected && <form className="wbs-linear-connect" onSubmit={(event) => {
        event.preventDefault();
        const value = key;
        if (!value.trim() || busy) return;
        setKey("");
        void perform(async (token) => {
          const connected = unwrap(await bridge.connectLinear(value));
          if (version.current !== token) return;
          setStatus(connected);
          await load(undefined, token);
        });
      }}>
        {status.linearError && <p className="wbs-error" role="alert">{status.linearError}</p>}
        <label className="wbs-field">
          <span>Linear API 密钥</span>
          <input className="field" type="password" autoComplete="new-password" maxLength={1024} value={key} onChange={(event) => setKey(event.currentTarget.value)} required />
        </label>
        <button className="wbs-button" type="submit" disabled={busy || !key.trim()}>连接 Linear</button>
        {!status.linearError && <p className="wbs-muted">密钥由系统加密保存，用于读取你选择的团队。</p>}
      </form>}
      {status.linearConnected && <div className="wbs-connection-row">
        <label className="wbs-field">
          <span>Linear 团队</span>
          <select className="field" value={team} onChange={(event) => onTeam(event.currentTarget.value)} disabled={busy}>
            <option value="">选择团队</option>
            {teams.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.key}</option>)}
          </select>
        </label>
        {cursor && <button type="button" className="wbs-button" disabled={busy} onClick={() => void perform((token) => load(cursor, token))}>更多团队</button>}
        {error && <button type="button" className="wbs-button" disabled={busy} onClick={() => void perform((token) => load(undefined, token))}>重试</button>}
      </div>}
      {(status.linearConnected || status.linearError) && <button type="button" className="wbs-button subtle" disabled={busy} onClick={() => void perform(async (token) => {
        const disconnected = unwrap(await bridge.disconnectLinear());
        if (version.current !== token) return;
        setStatus(disconnected);
        setCursor(null);
        setTeams([]);
        onTeam("");
      })}>移除本机密钥</button>}
      {error && <p className="wbs-error" role="alert">{error}</p>}
      {busy && <span className="wbs-muted" role="status">正在连接…</span>}
    </div>
  );
}
