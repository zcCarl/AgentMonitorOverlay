import { useCallback, useEffect, useState } from "react";
import { DESK_SERVICE_DIR, type DeskService, type DeskServiceApprovalField, type DeskServiceLog } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { onHostEvent, onHostReconnect } from "../host/events.js";
import { Modal } from "../lib/Modal.js";
import { Button } from "../orca/components/ui/button.js";
import { PillCheck } from "./PillCheck.js";

// 工作台服务 in AMO's own UI (R3-21 D, 2026-12-07, plans/done/desk-components.md; the user 12-05, D1: AMO 在工作台页头画): 「服务 2/3」
// beside 「小队」 and its panel — there even when page.html is broken — and the approval a page's amo.services.start asks for.
// Approving is only here: a page reaches it through no op of its bridge, and these dialogs are outside its frame.

const STATE: Record<DeskService["state"], string> = { running: "✓ 运行中", starting: "◐ 启动中", unhealthy: "! 没有响应", crashed: "! 挂了", blocked: "! 起不来", stopped: "○ 停着" };
const stateOf = (s: DeskService) => (waits(s) ? "! 等你批准" : STATE[s.state]);
/** Set to start by itself and not allowed yet. */
const waits = (s: DeskService) => s.state === "blocked" && !s.problem && !s.approved;
const bad = (s: DeskService) => s.state === "crashed" || s.state === "unhealthy" || s.state === "blocked";
const live = (s: DeskService) => s.state === "running" || s.state === "starting" || s.state === "unhealthy";
const words = (err: unknown) => (err instanceof HostApiError || err instanceof Error ? err.message : String(err));

function useServices(link: HostLink): DeskService[] {
  const [list, setList] = useState<DeskService[]>([]);
  const load = useCallback(() => {
    call(link, "GET /api/desk/services")
      .then(setList)
      .catch(() => setList([]));
  }, [link]);
  useEffect(load, [load]);
  useEffect(() => onHostReconnect(load), [load]);
  useEffect(() => onHostEvent((e) => void (e.type === "desk.services" && setList(e.services))), []);
  return list;
}

/** 「服务 2/3」 in the 工作台's head: how many run, and a mark when one crashed, cannot start or waits for the person. None: not there. */
export function ServicesButton({ link, folder }: { link: HostLink; folder: string }) {
  const list = useServices(link);
  const [open, setOpen] = useState(false);
  const wrong = list.filter(bad);
  if (!list.length && !open) return null;
  return (
    <>
      <Button type="button" variant="outline" size="xs" className="desk-squads-btn" onClick={() => setOpen(true)} title="工作台的本机服务：在跑的 / 一共的" data-testid="desk-services-open">
        服务 {list.filter((s) => s.state === "running").length}/{list.length}
        {wrong.length > 0 && (
          <span className="desk-squads-bad" title={wrong.map((s) => `${s.title}：${stateOf(s).slice(2)}`).join("\n")} data-testid="desk-services-bad">
            !
          </span>
        )}
      </Button>
      {open && <ServicesDialog link={link} folder={folder} list={list} onClose={() => setOpen(false)} />}
    </>
  );
}

function ServicesDialog({ link, folder, list, onClose }: { link: HostLink; folder: string; list: DeskService[]; onClose(): void }) {
  return (
    <Modal portal className="desk-services-modal" labelledBy="desk-services-title" testId="desk-services-dialog" onClose={onClose}>
      <span className="modal-title" id="desk-services-title">
        工作台服务
      </span>
      <span className="text-xs font-normal leading-relaxed text-muted-foreground">调度写的、给工作台页面用的本机小程序，在工作台的 {DESK_SERVICE_DIR}/ 里。关掉 Studio 窗口它们照跑，完全退出时一起停。首次启动以及运行配置或代码变动后，需要你批准。</span>
      {list.length === 0 ? (
        <span className="desk-squads-none">现在没有服务。</span>
      ) : (
        <ul className="desk-squads-list">
          {list.map((s) => (
            <ServiceRow key={s.name} link={link} s={s} folder={folder} />
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="xs" onClick={onClose}>
          关闭
        </Button>
      </div>
    </Modal>
  );
}

function ServiceRow({ link, s, folder }: { link: HostLink; s: DeskService; folder: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [log, setLog] = useState(false);
  const [asking, setAsking] = useState<{ service: DeskService; restart: boolean } | null>(null);
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    setError("");
    work()
      .catch((err) => setError(words(err)))
      .finally(() => setBusy(false));
  };
  const at = { name: s.name };
  const start = (restart: boolean) => run(async () => {
    const current = await call(link, "GET /api/desk/services/:name/approval", at);
    if (current.problem) throw new Error(current.problem);
    if (!current.approved) setAsking({ service: current, restart });
    else await call(link, restart ? "POST /api/desk/services/:name/restart" : "POST /api/desk/services/:name/start", at);
  });
  // What the state already says is not said twice.
  const says = s.problem ?? (waits(s) ? null : s.error);
  return (
    <li className="desk-squad" data-testid="desk-service" data-service={s.name} data-state={s.state}>
      <div className="desk-squad-head">
        <span className="desk-squad-name">{s.title}</span>
        <code className="desk-squad-template">
          {s.name}
          {s.port ? ` · 端口 ${s.port}` : ""}
        </code>
        <span className="spacer" />
        <span className="desk-service-state" data-tone={bad(s) ? "bad" : s.state === "running" ? "ok" : undefined} data-testid="desk-service-state">
          {stateOf(s)}
        </span>
      </div>
      {s.brief && <span className="desk-service-brief">{s.brief}</span>}
      <ServiceFacts s={s} folder={folder} />
      {!s.approved && !s.problem && <span className="settings-hint">当前版本需要批准。</span>}
      {(error || says) && (
        <span className="form-error" role="alert" data-testid="desk-service-error">
          {error || says}
        </span>
      )}
      <div className="desk-service-acts">
        {live(s) ? (
          <>
            <Button type="button" variant="outline" size="xs" disabled={busy} onClick={() => run(() => call(link, "POST /api/desk/services/:name/stop", at))} data-testid="desk-service-stop">
              停止
            </Button>
            {s.approved || s.problem ? (
              <Button type="button" variant="outline" size="xs" disabled={busy || !!s.problem} onClick={() => start(true)} data-testid="desk-service-restart">
                重启
              </Button>
            ) : (
              <Button type="button" size="xs" disabled={busy} onClick={() => start(true)} data-testid="desk-service-allow">
                允许并重启
              </Button>
            )}
          </>
        ) : s.approved ? (
          <Button type="button" variant="outline" size="xs" disabled={busy || !!s.problem} onClick={() => start(false)} data-testid="desk-service-start">
            启动
          </Button>
        ) : (
          <Button type="button" size="xs" disabled={busy || !!s.problem} onClick={() => start(false)} data-testid="desk-service-allow">
            允许并启动
          </Button>
        )}
        <Button type="button" variant="outline" size="xs" aria-expanded={log} onClick={() => setLog(!log)} data-testid="desk-service-log-open">
          {log ? "收起日志" : "看日志"}
        </Button>
        <span className="min-w-0 flex-1" />
        <PillCheck label="自动启动" checked={s.autostart} disabled={busy || !!s.problem} onChange={(autostart) => run(() => call(link, "PATCH /api/desk/services/:name/autostart", at, { autostart }))} testId="desk-service-autostart" title="Studio 的后台启动时跟着启动。本机偏好，服务配置文件里的自动启动设置变更后以新值为准" />
      </div>
      {log && <ServiceLog link={link} name={s.name} />}
      {asking && <ServiceApproval s={asking.service} restart={asking.restart} fromPage={false} onAnswer={(ok) => {
        setAsking(null);
        if (ok) run(() => allowAndStart(link, asking.service, asking.restart));
      }} />}
    </li>
  );
}

/** What it runs and where: in the panel always, and in the approval. */
function ServiceFacts({ s, folder }: { s: DeskService; folder?: string }) {
  const posix = (path: string) => path.replaceAll("\\", "/");
  const root = folder ? posix(folder).replace(/\/+$/, "") + "/" : "";
  const cwd = posix(s.cwd);
  const dir = root && cwd.toLowerCase().startsWith(root.toLowerCase()) ? cwd.slice(root.length) : s.cwd;
  return (
    <dl className="desk-service-facts">
      <dt>命令</dt>
      <dd>
        <code className="whitespace-pre-wrap" dir="ltr" data-testid="desk-service-command">{s.command || "（不可用）"}</code>
      </dd>
      <dt>目录</dt>
      <dd>
        <code title={s.cwd}>{dir}</code>
      </dd>
    </dl>
  );
}

/** Its last lines, read again every 2 s while open. */
function ServiceLog({ link, name }: { link: HostLink; name: string }) {
  const [log, setLog] = useState<DeskServiceLog | null>(null);
  useEffect(() => {
    let on = true;
    const load = () =>
      call(link, "GET /api/desk/services/:name/log", { name }, undefined, { tail: "200" })
        .then((l) => on && setLog(l))
        .catch(() => undefined);
    void load();
    const timer = setInterval(load, 2000);
    return () => {
      on = false;
      clearInterval(timer);
    };
  }, [link, name]);
  if (!log) return <span className="settings-hint">正在读取…</span>;
  return (
    <div className="desk-service-log">
      {/* column-reverse keeps it at the newest line. */}
      <div className="desk-service-lines" tabIndex={0} aria-label="最近的日志" data-testid="desk-service-log">
        <pre>{log.lines.join("\n") || "还没有日志。"}</pre>
      </div>
      <code className="desk-folder" title={log.path}>
        {log.path}
      </code>
    </div>
  );
}

/** Approve exactly the settings and code fingerprint the person saw. */
async function allowAndStart(link: HostLink, { name, approval }: DeskService, restart = false): Promise<DeskService> {
  if (!approval) throw new Error("当前版本无法批准，请检查服务配置");
  await call(link, "POST /api/desk/services/:name/approve", { name }, { revision: approval.revision });
  return call(link, restart ? "POST /api/desk/services/:name/restart" : "POST /api/desk/services/:name/start", { name });
}

/**
 * amo.services.start from a page: a service not allowed yet has the person asked (`ask`), in AMO's dialog over the page.
 * `ask` answers whether they allowed it.
 */
export async function startForPage(link: HostLink, name: string, ask: (s: DeskService) => Promise<boolean>): Promise<DeskService> {
  const s = await call(link, "GET /api/desk/services/:name/approval", { name });
  if (live(s) || s.approved || s.problem) return call(link, "POST /api/desk/services/:name/start", { name });
  if (!(await ask(s))) throw new Error(`你没有允许启动「${s.title}」`);
  return allowAndStart(link, s);
}

/** 「允许并启动」 takes a press only after a moment: a page can bring this up under a click or key meant for the page. */
const ALLOW_AFTER_MS = 600;

const FIELD_LABEL: Record<DeskServiceApprovalField, string> = { command: "命令", cwd: "运行目录", port: "端口", connect: "连接文件" };

export function ServiceApproval({ s, onAnswer, restart = false, fromPage = true }: { s: DeskService; onAnswer(ok: boolean): void; restart?: boolean; fromPage?: boolean }) {
  const [ready, setReady] = useState(false);
  const approval = s.approval;
  const changes = [...(approval?.fieldsChanged.map((field) => FIELD_LABEL[field]) ?? []), ...(approval?.codeChanged ? ["代码"] : [])];
  useEffect(() => {
    const t = setTimeout(() => setReady(true), ALLOW_AFTER_MS);
    return () => clearTimeout(t);
  }, []);
  return (
    <Modal portal role="alertdialog" className="desk-service-approval" labelledBy="desk-service-approval-title" testId="desk-service-approval" closeOnBackdrop={false} onClose={() => onAnswer(false)}>
      <span className="modal-title" id="desk-service-approval-title">
        {restart ? "重启" : "启动"}服务「{s.title}」？
      </span>
      <span className="text-xs font-normal leading-relaxed text-muted-foreground">{fromPage ? "工作台页面请求启动此服务。" : "批准后，Studio 会在这台电脑上运行此服务。"} 批准记录包括下列运行配置和服务代码。</span>
      {s.brief && <span className="desk-service-brief">{s.brief}</span>}
      <p className="m-0 rounded-md border border-border bg-muted/60 px-2.5 py-2 text-xs" data-testid="desk-service-approval-changes">
        {changes.length ? `与上次批准相比，${changes.join("、")}有变动。` : "当前版本还没有批准记录。"}
      </p>
      <ServiceFacts s={s} />
      <dl className="desk-service-facts">
        <dt>名字</dt>
        <dd>
          <code>{s.name}</code>
        </dd>
        <dt>端口</dt>
        <dd>{approval?.port ?? "没有"}</dd>
        <dt>连接文件</dt>
        <dd><code>{approval?.connect ?? "没有"}</code></dd>
        <dt>代码指纹</dt>
        <dd><code data-testid="desk-service-fingerprint" title="SHA-256">{approval?.fingerprint}</code></dd>
      </dl>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" size="xs" onClick={() => onAnswer(false)} data-testid="desk-service-approval-no">
          不允许
        </Button>
        <Button type="button" size="xs" disabled={!ready || !approval} onClick={() => onAnswer(true)} data-testid="desk-service-approval-yes">
          {restart ? "允许并重启" : "允许并启动"}
        </Button>
      </div>
    </Modal>
  );
}
