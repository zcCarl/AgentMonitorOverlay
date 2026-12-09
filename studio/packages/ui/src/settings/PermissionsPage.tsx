import { useCallback, useEffect, useState } from "react";
import { permissionRuleLabel, type PermissionRule, type PermissionRuleInput, type PermissionRuleKind, type PermissionShell, type PermissionsState, type PermissionTrial } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { KIND_LABEL } from "../chat/ApprovalRules.js";
import { Button } from "../orca/components/ui/button.js";
import { Textarea } from "../orca/components/ui/textarea.js";
import { cn } from "../orca/lib/class-names.js";

// 设置 → 审批规则 (R5-3, 2026-12-09, plans/permissions.md): the commands models may run without asking, 全局 and by
// project (the user: 每个项目最好有自己的规则), the groups of 总是问我 Studio brings, and 试一条命令. Only here and on an
// approval card: no AI tool writes rules.

const SECTION = "settings-section flex min-w-0 flex-col gap-2.5 border-t border-border pt-3 first:border-t-0 first:pt-0";
const HEADING = "settings-heading text-sm font-semibold text-foreground";
const HINT = "settings-hint text-xs leading-relaxed text-muted-foreground";
const ROW = "flex flex-wrap items-center gap-2";
const LINE = "rule-line flex min-h-8 min-w-0 flex-wrap items-center gap-2 rounded-md border border-border bg-card px-2.5 py-1.5 data-[off=true]:opacity-60 [&_input[type=checkbox]]:accent-primary";
const SELECT = "h-8 max-w-full rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
const errorText = (err: unknown) => (err instanceof HostApiError ? err.message : err instanceof Error ? err.message : String(err));
const when = (at?: string) => (at ? new Date(at).toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "");
const KIND_HINT: Record<PermissionRuleKind, string> = {
  prefix: "写命令开头的几个词，例如 git diff、Get-ChildItem、rg：后面的参数怎么写都放行，只存怎么写都只是读的程序。python、node、npm 这类能跑任意代码的不行。",
  script: "写解释器加脚本的完整路径，例如 python \"G:/项目/scripts/check.py\"。参数随意；AI 能改这个脚本。",
  exact: "整条命令，一字不差才放行。",
  read: "写文件夹的完整路径。只管 Gemini 读项目外的文件；放着登录信息、密钥的照旧问。",
  workflow: "写 Gemini 工作流脚本的完整路径，例如 G:/项目/scripts/run_batch_workflow.py。参数随意；AI 能改这个脚本。现写的工作流照旧问。",
};

export function PermissionsPage({ link }: { link: HostLink }) {
  const [state, setState] = useState<PermissionsState | null>(null);
  const [scope, setScope] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(() => {
    call(link, "GET /api/permissions")
      .then(setState)
      .catch((err: unknown) => setError(errorText(err)));
  }, [link]);
  useEffect(reload, [reload]);

  async function run(work: () => Promise<PermissionsState | unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const next = await work();
      if (next && typeof next === "object" && "rules" in next) setState(next as PermissionsState);
      else reload();
      return true;
    } catch (err) {
      setError(errorText(err));
      return false;
    } finally {
      setBusy(false);
    }
  }

  if (!state) return <section className={SECTION}>{error ? <span className="text-xs text-destructive">{error}</span> : <span className={HINT}>正在读取…</span>}</section>;
  const project = state.projects.find((p) => p.key === scope) ?? null;
  const own = state.rules.filter((r) => r.project === scope);
  const globalAllows = scope ? state.rules.filter((r) => r.project === null && r.effect === "allow") : [];
  const count = (key: string | null) => state.rules.filter((r) => r.project === key).length;

  return (
    <>
      <section className={SECTION} aria-label="审批规则">
        <h2 className={HEADING}>审批规则</h2>
        <span className={HINT}>
          允许的请求会自动批准，对话里会标出用到的规则。「只读」「只做计划」和「帮我审批」转给你的请求仍按各自的档位处理。
        </span>
        <div className="rule-scopes flex flex-wrap gap-1.5" role="group" aria-label="范围">
          <Button type="button" size="sm" variant={scope === null ? "secondary" : "outline"} aria-pressed={scope === null} onClick={() => setScope(null)} data-testid="rules-scope-global">
            全局{count(null) ? ` · ${count(null)}` : ""}
          </Button>
          {state.projects.map((p) => (
            <Button type="button" size="sm" variant={scope === p.key ? "secondary" : "outline"} key={p.key} aria-pressed={scope === p.key} onClick={() => setScope(p.key)} title={p.paths.join("\n") || "这个项目已经不在 Studio 里了"}>
              {p.label}
              {count(p.key) ? ` · ${count(p.key)}` : ""}
            </Button>
          ))}
        </div>
        <span className={HINT}>
          {project
            ? `只在 ${project.label} 里算${project.paths.length > 1 ? `（同一个仓库的 ${project.paths.length} 个 worktree 共用）` : ""}；命令要在这个项目的文件夹里跑。全局的规则在这里也算，「允许」可以在这个项目里单独关掉。`
            : "所有项目都算。"}
        </span>
        <div className="rule-list flex flex-col gap-1.5" data-testid="rule-list">
          {own.length === 0 && <span className={HINT}>这里还没有规则。</span>}
          {own.map((r) => (
            <RuleLine key={r.id} rule={r} busy={busy} onEnable={(on) => void run(() => call(link, "PATCH /api/permissions/rules/:id", { id: r.id }, { enabled: on }))} onEdit={(rule) => run(() => call(link, "PATCH /api/permissions/rules/:id", { id: r.id }, { rule }))} onRemove={() => window.confirm(`删掉规则「${permissionRuleLabel(r)}」？`) && void run(() => call(link, "DELETE /api/permissions/rules/:id", { id: r.id }))} />
          ))}
        </div>
        {globalAllows.length > 0 && (
          <>
            <span className={HINT}>全局的「允许」，在这个项目里：</span>
            <div className="rule-list flex flex-col gap-1.5">
              {globalAllows.map((r) => {
                const off = r.offIn.includes(scope!);
                return (
                  <label className={LINE} key={r.id} data-off={off || !r.enabled || undefined}>
                    <input type="checkbox" checked={!off} disabled={busy || !r.enabled} onChange={(e) => void run(() => call(link, "PATCH /api/permissions/rules/:id", { id: r.id }, { offIn: e.target.checked ? r.offIn.filter((k) => k !== scope) : [...r.offIn, scope!] }))} />
                    <code className="font-mono text-xs break-all text-foreground">{permissionRuleLabel(r)}</code>
                    <span className={HINT}>{r.enabled ? (off ? "在这个项目里关了" : "也算") : "全局停用了"}</span>
                  </label>
                );
              })}
            </div>
          </>
        )}
        <AddRule key={scope ?? "global"} busy={busy} onAdd={(rules) => run(() => call(link, "POST /api/permissions/rules", {}, { rules: rules.map((r) => ({ ...r, project: scope })) }))} />
      </section>

      <section className={SECTION} aria-label="总是问我">
        <h2 className={HEADING}>总是问我（自带）</h2>
        <span className={HINT}>当运行时向 Studio 请求审批时，这几类规则优先于「允许」。可以停用，也可以在上面添加自己的规则。</span>
        {state.groups.map((g) => (
          <label className="flex items-start gap-2.5 [&_input]:mt-1 [&_input]:accent-primary" key={g.id}>
            <input type="checkbox" checked={g.enabled} disabled={busy} onChange={(e) => void run(() => call(link, "PATCH /api/permissions/groups/:id", { id: g.id }, { enabled: e.target.checked }))} data-testid={`rule-group-${g.id}`} />
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{g.label}</span>
              <span className={HINT}>{g.description}</span>
            </span>
          </label>
        ))}
      </section>

      <Trial link={link} scope={scope} label={project?.label ?? "全局"} />
      {error && (
        <span className="text-xs text-destructive" role="alert">
          {error}
        </span>
      )}
    </>
  );
}

function RuleLine({ rule, busy, onEnable, onEdit, onRemove }: { rule: PermissionRule; busy: boolean; onEnable(on: boolean): void; onEdit(rule: PermissionRuleInput): Promise<boolean>; onRemove(): void }) {
  const [editing, setEditing] = useState(false);
  return (
    <div className={LINE} data-off={!rule.enabled || undefined} data-testid="rule-line">
      <span className={cn("rounded-md border border-border px-1.5 text-xs", rule.effect === "allow" ? "text-primary" : "text-status-warning-text")}>{rule.effect === "allow" ? "允许" : "总是问我"}</span>
      <code className="font-mono text-xs break-all text-foreground" title={KIND_LABEL[rule.kind]}>{permissionRuleLabel(rule)}</code>
      <span className={HINT} title={rule.lastText ? `最近放行：${rule.lastText}` : undefined}>
        {KIND_LABEL[rule.kind]}
        {rule.effect === "allow" && (rule.used ? ` · 放行过 ${rule.used} 次，最近 ${when(rule.lastUsedAt)}` : " · 还没用上")}
      </span>
      <span className="flex-1" />
      <label className={`${HINT} inline-flex items-center gap-1.5`}>
        <input type="checkbox" checked={rule.enabled} disabled={busy} onChange={(e) => onEnable(e.target.checked)} />
        启用
      </label>
      <Button type="button" size="xs" variant="ghost" disabled={busy} aria-expanded={editing} onClick={() => setEditing((value) => !value)}>
        编辑
      </Button>
      <Button type="button" size="xs" variant="ghost" disabled={busy} onClick={onRemove}>
        删除
      </Button>
      {editing && (
        <div className="basis-full border-t border-border pt-2">
          <AddRule initial={rule} busy={busy} onCancel={() => setEditing(false)} onAdd={async ([input]) => {
            if (!input || !await onEdit({ ...input, project: rule.project })) return false;
            setEditing(false);
            return true;
          }} />
        </div>
      )}
    </div>
  );
}

/** Rules typed in: one a line, all of one kind. */
function AddRule({ busy, initial, onAdd, onCancel }: {
  busy: boolean; initial?: PermissionRule; onAdd(rules: Array<Omit<PermissionRuleInput, "project">>): Promise<boolean>; onCancel?(): void;
}) {
  const [effect, setEffect] = useState<"allow" | "ask">(initial?.effect ?? "allow");
  const [kind, setKind] = useState<PermissionRuleKind>(initial?.kind ?? "prefix");
  const [text, setText] = useState(initial?.text ?? "");
  const lines = (initial ? [text] : text.split(/\r?\n/)).map((l) => l.trim()).filter(Boolean);
  const kinds: PermissionRuleKind[] = effect === "ask" ? ["prefix", "exact"] : ["prefix", "script", "exact", "read", "workflow"];
  return (
    <div className="rule-add flex flex-col gap-2 pt-1" data-testid={initial ? "rule-edit" : "rule-add"}>
      <div className={ROW}>
        <select className={SELECT} value={effect} disabled={busy} onChange={(e) => (setEffect(e.target.value as "allow" | "ask"), setKind("prefix"))} aria-label="允许还是总是问我">
          <option value="allow">允许</option>
          <option value="ask">总是问我</option>
        </select>
        <select className={SELECT} value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as PermissionRuleKind)} aria-label="怎么认">
          {kinds.map((k) => (
            <option key={k} value={k}>
              {KIND_LABEL[k]}
            </option>
          ))}
        </select>
      </div>
      <Textarea variant="code" className="resize-y text-xs md:text-xs" rows={3} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} placeholder={initial ? undefined : "一行一条"} aria-label="规则" data-testid="rule-add-text" />
      <span className={HINT}>{KIND_HINT[kind]}</span>
      {effect === "allow" && lines.some((l) => /^git(?:\.exe)?\s/i.test(l)) && (
        <span className={HINT} data-testid="rule-add-git">
          git 会照 .git/config 和 .git/hooks 跑别的程序；能改文件的 AI 也能改它们，改了以后 git 的规则照样放行。
        </span>
      )}
      <div className={`${ROW} justify-end`}>
        {onCancel && <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={onCancel}>取消</Button>}
        <Button type="button" size="sm" variant="outline" disabled={busy || !lines.length} onClick={() => void onAdd(lines.map((t) => ({ effect, kind, text: t }))).then((ok) => ok && setText(""))} data-testid="rule-add-save">
          {initial ? "保存" : `添加${lines.length > 1 ? ` ${lines.length} 条` : ""}`}
        </Button>
      </div>
    </div>
  );
}

function Trial({ link, scope, label }: { link: HostLink; scope: string | null; label: string }) {
  const [command, setCommand] = useState("");
  const [shell, setShell] = useState<PermissionShell | "">("");
  const [result, setResult] = useState<PermissionTrial | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setResult(null), [scope, command, shell]);
  const go = () =>
    call(link, "POST /api/permissions/try", {}, { command, project: scope, ...(shell ? { shell } : {}) })
      .then((r) => (setResult(r), setError(null)))
      .catch((err: unknown) => setError(errorText(err)));
  return (
    <section className={SECTION} aria-label="试一条命令">
      <h2 className={HEADING}>试一条命令</h2>
      <span className={HINT}>看看在「{label}」里这条命令会不会直接放行。Gemini 和 Codex 用 PowerShell 的写法，Claude 的 Bash 工具用 Bash 的写法；不知道时两种都要放行才算。</span>
      <Textarea variant="code" className="resize-y text-xs md:text-xs" rows={2} value={command} onChange={(e) => setCommand(e.target.value)} placeholder={'例如 python "G:/项目/scripts/check.py" ch1'} aria-label="命令" data-testid="rule-try-text" />
      <div className={ROW}>
        <select className={SELECT} value={shell} onChange={(e) => setShell(e.target.value as PermissionShell | "")} aria-label="写法">
          <option value="">不知道是哪种</option>
          <option value="powershell">PowerShell</option>
          <option value="bash">Bash</option>
        </select>
        <Button type="button" size="sm" variant="outline" disabled={!command.trim()} onClick={() => void go()} data-testid="rule-try">
          试一下
        </Button>
      </div>
      {result && (
        <span className={cn(HINT, result.allowed && "text-primary")} data-testid="rule-try-result">
          {result.allowed ? `✓ 会直接放行（${result.rules.map((r) => r.label).join("、")}）` : `○ 会问你：${result.why}`}
        </span>
      )}
      {error && <span className="text-xs text-destructive">{error}</span>}
    </section>
  );
}
