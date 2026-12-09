import { useRef, useState } from "react";
import type { NativeSubagent, NativeSubagentActivity, NativeSubagentBatch, NativeSubagentStep } from "@amo-studio/protocol";
import { Modal } from "../lib/Modal.js";
import { Markdown } from "../lib/markdown.js";
import { IconAgent, IconChevronDown, IconX } from "./icons.js";
import { PR } from "./processLook.js";

const childStatus = { working: "工作中", idle: "空闲", stopped: "已停止", completed: "已完成", failed: "失败", unknown: "状态未知" } as const;
const toolStatus = { running: "进行中", completed: "完成", failed: "失败", declined: "未执行" } as const;
const stepName: Record<string, string> = {
  PLANNER_RESPONSE: "回复", USER_INPUT: "收到消息", ERROR_MESSAGE: "错误", RUN_COMMAND: "运行命令", VIEW_FILE: "读取文件", LIST_DIRECTORY: "列出目录",
};
const activityName = { reply: "回复", reasoning: "思考", instruction: "收到消息", tool: "工具" } as const;
const stepStatus: Record<string, string> = { DONE: "完成", COMPLETED: "完成", RUNNING: "进行中", FAILED: "失败", CANCELLED: "已取消", PENDING: "等待中", ERROR: "错误" };

const childName = (child: NativeSubagent, position: number) => child.role || `子代理 ${position + 1}`;
const codeClass = `m-0 min-w-0 wrap-anywhere whitespace-pre-wrap ${PR.card} px-3 py-2`;
const panel = "min-h-0 min-w-0 overflow-auto scrollbar-sleek";
const line = "min-w-0 border-b border-border py-2.5 last:border-b-0";

/** Opens an independent view outside the transcript's collapsed groups and scroll containers. */
export function NativeSubagentWork({ batch }: { batch: NativeSubagentBatch }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={`${PR.link} ml-[22px] mt-0.5`} aria-haspopup="dialog" onClick={() => setOpen(true)} data-testid="native-subagent-work">
        <IconAgent /> 查看子代理工作{batch.children.length > 1 ? `（${batch.children.length}）` : ""}
      </button>
      {open && <WorkDialog batch={batch} onClose={() => setOpen(false)} />}
    </>
  );
}

interface Location { child: string; call: string }

function WorkDialog({ batch, onClose }: { batch: NativeSubagentBatch; onClose(): void }) {
  const [selected, select] = useState<string>();
  const [path, setPath] = useState<Location[]>([]);
  const [source, setSource] = useState<"live" | "file">("live");
  const scroll = useRef<HTMLDivElement>(null);
  let current = batch;
  const parents: Array<{ key: string; name: string }> = [];
  for (const here of path) {
    const index = current.children.findIndex((candidate) => candidate.key === here.child);
    const parent = current.children[index];
    const next = parent?.activity?.find((activity) => activity.key === here.call)?.batch;
    if (!parent || !next) break;
    parents.push({ key: here.child, name: childName(parent, index) });
    current = next;
  }
  const child = current.children.find((candidate) => candidate.key === selected) ?? current.children[0];
  const hasLive = !!child?.activity?.length;
  const hasFiles = !!child?.steps?.length;
  const fromFiles = hasFiles && (!hasLive || source === "file");
  const show = (key: string | undefined) => {
    select(key);
    setSource("live");
    scroll.current?.scrollTo(0, 0);
  };

  return (
    <Modal label="Antigravity 子代理工作" testId="native-subagent-dialog" className="w-[min(800px,calc(100vw-24px))] max-w-none max-h-[min(720px,calc(100vh-36px))] min-h-0 gap-0! overflow-hidden p-0!" onClose={onClose} portal>
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <IconAgent />
        <h2 className="m-0 min-w-0 flex-1 text-sm font-semibold">Antigravity 子代理工作</h2>
        <span className="text-xs text-muted-foreground">只读</span>
        <button type="button" className="btn-ghost grid size-7 place-items-center p-0!" aria-label="关闭子代理工作" onClick={onClose}><IconX /></button>
      </div>
      {!!parents.length && (
        <nav aria-label="子代理层级" className="flex flex-wrap items-center gap-1 border-b border-border px-4 py-2 text-xs">
          <button type="button" className="btn-ghost" onClick={() => { setPath([]); show(parents[0]?.key); }}>父会话</button>
          {parents.map((parent, index) => (
            <button type="button" key={`${index}-${parent.key}`} className="btn-ghost" onClick={() => { setPath(path.slice(0, index)); show(parent.key); }}>› {parent.name}</button>
          ))}
        </nav>
      )}
      {child ? (
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(140px,1fr)_minmax(0,3fr)] max-[540px]:grid-cols-1 max-[540px]:grid-rows-[auto_minmax(0,1fr)]">
          <aside aria-label="本批子代理" className={`${panel} flex flex-col gap-1 border-r border-border p-2 max-[540px]:max-h-28 max-[540px]:flex-row max-[540px]:border-r-0 max-[540px]:border-b`}>
            {current.children.map((candidate, index) => (
              <button key={candidate.key} type="button" aria-pressed={candidate.key === child.key} onClick={() => show(candidate.key)}
                className="flex min-w-0 cursor-pointer flex-col items-start gap-1 rounded-md border-0 bg-transparent px-2.5 py-2 text-left text-foreground hover:bg-foreground/6 aria-pressed:bg-foreground/10 max-[540px]:min-w-26">
                <span className="max-w-full truncate text-[13px] font-medium" title={childName(candidate, index)}>{childName(candidate, index)}</span>
                <span className="text-[11px] text-muted-foreground">{childStatus[candidate.state ?? "unknown"]}</span>
              </button>
            ))}
          </aside>
          <div ref={scroll} className={`${panel} px-4 py-3`} data-testid="native-subagent-detail">
            <h3 className="m-0 mb-1 text-sm font-semibold">{childName(child, current.children.indexOf(child))}</h3>
            {child.model && <div className="mb-2 truncate text-xs text-muted-foreground" title={child.model}>{child.model}</div>}
            {child.prompt && <section className="my-3 min-w-0" aria-label="发给子代理的任务"><h4 className="m-0 mb-1 text-xs text-muted-foreground">任务</h4><pre className={codeClass}>{child.prompt}</pre></section>}
            {hasLive && hasFiles && (
              <div className="mt-3 flex gap-1 border-b border-border pb-2" aria-label="子代理记录来源">
                <button type="button" className="btn-ghost aria-pressed:bg-foreground/10" aria-pressed={!fromFiles} onClick={() => setSource("live")}>会话动态</button>
                <button type="button" className="btn-ghost aria-pressed:bg-foreground/10" aria-pressed={fromFiles} onClick={() => setSource("file")}>CLI 记录</button>
              </div>
            )}
            {child.truncated && <p className="my-2 text-xs text-muted-foreground">这里显示最近的活动。</p>}
            {fromFiles ? child.steps?.map((step) => <Step key={step.index} step={step} />) : child.activity?.map((entry) => (
              <Activity key={entry.key} entry={entry} descend={() => { setPath([...path.slice(0, parents.length), { child: child.key, call: entry.key }]); show(undefined); }} />
            ))}
            {!hasLive && !hasFiles && <p className="my-3 text-xs text-muted-foreground">Antigravity 尚未提供这个子代理的活动记录。</p>}
          </div>
        </div>
      ) : <p className="m-0 px-4 py-5 text-sm text-muted-foreground">Antigravity 尚未提供这个批次的子代理资料。</p>}
    </Modal>
  );
}

function Activity({ entry, descend }: { entry: NativeSubagentActivity; descend(): void }) {
  if (entry.kind === "tool") return (
    <details className={`${line} group`}>
      <summary className="flex min-w-0 cursor-pointer list-none items-center gap-2 text-[13px]">
        <span className="size-3 shrink-0 -rotate-90 group-open:rotate-0"><IconChevronDown /></span>
        <span className="min-w-0 flex-1 truncate" title={entry.title}>{entry.title ?? "工具"}</span>
        {entry.status && <span className="shrink-0 text-xs text-muted-foreground">{toolStatus[entry.status]}</span>}
      </summary>
      {entry.input && <pre className={`${codeClass} mt-2`}>{entry.input}</pre>}
      {entry.text && <pre className={`${codeClass} mt-2`}>{entry.text}</pre>}
      {entry.batch && <button type="button" className={`${PR.link} mt-2`} onClick={descend}>查看子代理工作</button>}
    </details>
  );
  return (
    <section className={line} aria-label={activityName[entry.kind]}>
      <div className="mb-1 text-xs text-muted-foreground">{activityName[entry.kind]}</div>
      {entry.text && <div className="min-w-0 wrap-anywhere text-[13px]"><Markdown source={entry.text} /></div>}
    </section>
  );
}

function Step({ step }: { step: NativeSubagentStep }) {
  return (
    <section className={line}>
      <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
        <span title={step.type}>{stepName[step.type] ?? step.type}</span>{step.status && <span>{stepStatus[step.status] ?? step.status}</span>}
      </div>
      {step.text && <div className="mt-1 min-w-0 wrap-anywhere whitespace-pre-wrap text-[13px]">{step.text}</div>}
      {step.tools?.map((tool, index) => <Activity key={`${index}-${tool.name}`} entry={{ kind: "tool", key: tool.name, title: tool.name, input: tool.input }} descend={() => undefined} />)}
    </section>
  );
}
