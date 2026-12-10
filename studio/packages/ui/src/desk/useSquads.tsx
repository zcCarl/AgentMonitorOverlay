import { useCallback, useEffect, useRef, useState } from "react";
import { SQUAD_TEMPLATE_DIR, type DeskSquads } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { Button } from "../orca/components/ui/button.js";

export function useSquads(link: HostLink) {
  const [data, setData] = useState<DeskSquads | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const generation = useRef(0);
  const load = useCallback(() => {
    const request = ++generation.current;
    setLoading(true);
    setError("");
    void call(link, "GET /api/desk/squads").then(value => {
      if (request === generation.current) setData(value);
    }).catch(err => {
      if (request === generation.current) setError(err instanceof HostApiError ? err.message : "无法读取小队，请重试。");
    }).finally(() => { if (request === generation.current) setLoading(false); });
  }, [link]);
  useEffect(() => { load(); return () => { generation.current++; }; }, [load]);
  useEffect(() => onHostReconnect(load), [load]);
  useEffect(() => onHostEvent(e => {
    if (e.type === "desk.changed" && e.paths.some(p => p === "_amo/squads.json" || p.startsWith(`${SQUAD_TEMPLATE_DIR}/`))) load();
  }), [load]);
  return [data, setData, { error, loading, retry: load }] as const;
}

export function SquadsLoadState({ state }: { state: ReturnType<typeof useSquads>[2] }) {
  if (state.error) return <div role="alert" className="flex items-center gap-2 rounded-md border border-destructive/30 p-3 text-xs text-destructive wrap-anywhere" data-testid="squads-load-error"><span className="min-w-0 flex-1">{state.error}</span><Button variant="outline" size="xs" onClick={state.retry} data-testid="squads-retry">重试</Button></div>;
  return state.loading ? <p className="m-0 text-xs text-muted-foreground" role="status">正在同步小队…</p> : null;
}
