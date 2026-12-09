import type { ChecklistItem, Id, Session } from "@amo-studio/protocol";
import { call, type HostLink } from "../host/client.js";
import { upsertById, useLiveResource } from "../host/live.js";

/** Every checklist item (they are few: one list per templated task), kept live. */
export function useChecklist(link: HostLink) {
  const [items] = useLiveResource<readonly ChecklistItem[]>(
    { load: () => call(link, "GET /api/checklist"), initial: [], onEvent: (cur, e) => (e.type === "checklist.upserted" ? upsertById(cur, e.item) : cur) },
    [link],
  );
  return items;
}

/** Done/total per task, for the board cards. */
export function checklistByTask(items: readonly ChecklistItem[]): Map<Id, { done: number; total: number }> {
  const counts = new Map<Id, { done: number; total: number }>();
  for (const i of items) {
    const c = counts.get(i.taskId) ?? { done: 0, total: 0 };
    counts.set(i.taskId, { done: c.done + (i.done ? 1 : 0), total: c.total + 1 });
  }
  return counts;
}

/** "清单": the task's steps from its template. The person ticks them here; sessions tick theirs through the MCP. */
export function ChecklistPanel({ link, items, sessions }: { link: HostLink; items: readonly ChecklistItem[]; sessions: readonly Session[] }) {
  if (!items.length) return null;
  const sorted = [...items].sort((a, b) => a.position - b.position);
  const done = sorted.filter((i) => i.done).length;
  const by = (i: ChecklistItem) => (i.doneBySessionId ? sessions.find((s) => s.id === i.doneBySessionId)?.title || "会话" : "我");
  return (
    <section className="mail-panel flex flex-col gap-2 mb-3.5" aria-label="清单">
      <div className="anno-head flex items-baseline gap-2">
        <span className="anno-title font-semibold [font-size:var(--fs-sm)]">清单</span>
        <span className="anno-count text-[12px] [color:var(--text-dim)]" data-testid="checklist-count">
          {done}/{sorted.length}
        </span>
      </div>
      {sorted.map((i) => (
        <label key={i.id} className={i.done ? "check-row flex items-start gap-2 [padding:4px_2px] text-[13px] cursor-pointer [&_input]:mt-0.75 done" : "check-row flex items-start gap-2 [padding:4px_2px] text-[13px] cursor-pointer [&_input]:mt-0.75"} data-testid="checklist-item">
          <input type="checkbox" checked={i.done} onChange={(e) => void call(link, "PATCH /api/checklist/:id", { id: i.id }, { done: e.target.checked }).catch(() => undefined)} />
          <span className="check-text [.check-row.done_&]:[color:var(--text-dim)] [.check-row.done_&]:[text-decoration:line-through] flex-1 min-w-0 wrap-anywhere">{i.text}</span>
          {i.done && (
            <span className="check-by flex-none [max-width:40%] overflow-hidden text-ellipsis whitespace-nowrap text-[11.5px] [color:var(--text-dim)]" title={by(i)}>
              {by(i)}
            </span>
          )}
        </label>
      ))}
    </section>
  );
}
