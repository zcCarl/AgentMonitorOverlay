import { Button } from "../orca/components/ui/button.js";
import { SQUAD_MODE_LABEL, type ArchivedSquad } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { ModeButton } from "./ModeButton.js";
import { lasted, type Person } from "./model.js";

export function Archived({ list, busy, open = false, onRestore }: { list: readonly ArchivedSquad[]; busy: boolean; open?: boolean; onRestore(id: string): void }) {
  if (!list.length) return null;
  return (
    <details className="desk-squads-archived squad-archived" open={open || undefined} data-testid="squad-archived">
      <summary>已归档的小队 {list.length}</summary>
      <ul>
        {list.map((q) => (
          <li key={q.id} data-squad={q.id}>
            <span className="squad-archived-name" title={q.name}>
              {q.name}
            </span>
            <span className="desk-squads-tnote">{new Date(q.archivedAt).toLocaleDateString("zh-CN")}</span>
            <span className="spacer flex-1" />
            <Button variant="ghost" size="xs" type="button" disabled={busy} onClick={() => onRestore(q.id)} data-testid="squad-archived-restore">
              恢复
            </Button>
          </li>
        ))}
      </ul>
    </details>
  );
}

/** What is only looked up now and then: 做过的事项, 档位, 目录, the commands still running. */
export function Details({ link, x, clock }: { link: HostLink; x: Person; clock: number }) {
  const { p } = x;
  const at = (iso: string) => new Date(iso).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
  return (
    <dl className="squad-details" data-testid="squad-details">
      {p.mode && p.role === "member" && (
        <>
          <dt>档位</dt>
          <dd>
            <ModeButton link={link} p={p} />
          </dd>
        </>
      )}
      <dt>目录</dt>
      <dd>
        <code>{p.folder ?? "不知道"}</code>
      </dd>
      <dt>后台命令</dt>
      <dd>
        {p.background.length
          ? p.background.map((b) => (
              <div key={b.startedAt + b.command}>
                {b.description && `${b.description} · `}
                <code>{b.command}</code> · 跑了 {lasted(b.startedAt, clock)}
              </div>
            ))
          : "没有在跑的"}
      </dd>
      {p.role !== "lead" && (
        <>
          <dt>事项</dt>
          <dd>
            {p.items.length
              ? [...p.items].reverse().map((i, n) => (
                  <div key={i.since} data-testid="squad-item">
                    {i.handoffAt ? "✓" : n === 0 ? "●" : "○"} {i.item}
                    <span className="sq-time">
                      {at(i.since)} 开始{i.handoffAt ? `，${at(i.handoffAt)} 交接` : ""}
                    </span>
                  </div>
                ))
              : "没有记事项"}
          </dd>
        </>
      )}
    </dl>
  );
}
