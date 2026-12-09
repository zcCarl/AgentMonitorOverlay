import { useEffect, useMemo, useRef, useState } from "react";
import { PROMPT_TEMPLATE_LIMITS, type PromptTemplate, type Workspace } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { usePromptTemplates } from "./usePromptTemplates.js";
import { Modal } from "../lib/Modal.js";

// 提示词模板 (2026-10-31): from the composer's @ list (AMO 扩展功能 → 提示词模板…). Search on top, the templates on the
// left (global ones and this project's), the picked one on the right; 粘进输入框 (or Enter) puts its text where @ was
// typed, to be read over and sent by the person. Templates are written here too (新建, 编辑, 删除), or by an agent through
// AMO's MCP when the person asks — those show「AI 写的」.

interface Editing {
  id: string | null;
  title: string;
  body: string;
  workspaceId: string | null;
}

/** A template of another computer (the one a remote task runs on, or the new-task page's device): read-only here. */
type Listed = PromptTemplate & { there?: boolean };

/** Another computer's templates: after this computer's (a remote task), or alone (`only`). */
export interface ThereTemplates {
  /** That computer's name. */
  name: string;
  /** Asked again when it changes. */
  key: string;
  load(): Promise<PromptTemplate[]>;
  /** What its project-scoped ones are called (「这个任务的项目」, or the project's name). */
  projectLabel: string;
  /** 问题 #1 (2026-10-31, the user: 只列被控端的): the new-task page's 「在别的设备上」 — no templates of this computer, nothing new written here. */
  only?: boolean;
}

/** A remote task's own computer (2026-10-31): its templates for the task, after this computer's. */
export const remoteTaskTemplates = (link: HostLink, taskId: string, name: string): ThereTemplates => ({
  name,
  key: taskId,
  load: () => call(link, "GET /api/remote/tasks/:id/prompt-templates", { id: taskId }),
  projectLabel: "这个任务的项目",
});

export function PromptTemplateDialog({ link, workspaceId, projects, remote, onDone }: { link: HostLink; workspaceId: string | null; projects: readonly Workspace[]; /** Another computer's templates too, or only those. */ remote?: ThereTemplates; onDone(text: string | null): void }) {
  const local = usePromptTemplates(link, workspaceId);
  const only = !!remote?.only;
  const [there, setThere] = useState<PromptTemplate[] | null>(null);
  const [thereError, setThereError] = useState("");
  useEffect(() => {
    if (!remote) return;
    let live = true;
    remote.load().then(
      (t) => live && setThere(t),
      (err: unknown) => live && setThereError(err instanceof HostApiError ? err.message : String(err)),
    );
    return () => {
      live = false;
    };
    // By what it is about (`load` is made anew each render).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link, remote?.key]);
  const fromThere: Listed[] = (there ?? []).map((t) => ({ ...t, id: `there:${t.id}`, there: true }));
  const thereDone = !remote || !!there || !!thereError;
  const templates: Listed[] | null = only ? (thereDone ? fromThere : null) : local && thereDone ? [...local, ...fromThere] : null;
  const [query, setQuery] = useState("");
  const [pickedId, setPickedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const title = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);
  // Escape leaves the form, else closes — also when the focus is nowhere (after 删除; lib/Modal.tsx).
  const escape = () => (editing ? closeEdit() : onDone(null));

  const projectName = (id: string | null) => (id ? (projects.find((w) => w.id === id)?.name ?? "某个项目") : "全局");
  const where = (t: Listed) => (t.there ? `在 ${remote?.name} 上 · ${t.workspaceId ? remote?.projectLabel : "全局"}` : projectName(t.workspaceId));
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return (templates ?? []).filter((t) => !q || t.title.toLowerCase().includes(q) || t.body.toLowerCase().includes(q));
  }, [templates, query]);
  const picked = shown.find((t) => t.id === pickedId) ?? shown[0] ?? null;

  const move = (step: number) => {
    if (!shown.length) return;
    const at = picked ? shown.indexOf(picked) : -1;
    setPickedId(shown[(at + step + shown.length) % shown.length]!.id);
  };
  const edit = (next: Editing) => {
    setError("");
    setEditing(next);
    requestAnimationFrame(() => title.current?.focus());
  };
  const closeEdit = () => {
    setEditing(null);
    setError("");
    requestAnimationFrame(() => search.current?.focus());
  };

  async function save() {
    if (!editing || busy) return;
    if (!editing.title.trim()) return setError("写个标题。");
    if (!editing.body.trim()) return setError("写上模板的内容。");
    setBusy(true);
    setError("");
    try {
      const input = { title: editing.title, body: editing.body, workspaceId: editing.workspaceId };
      const saved: PromptTemplate = editing.id ? await call(link, "PATCH /api/prompt-templates/:id", { id: editing.id }, input) : await call(link, "POST /api/prompt-templates", {}, input);
      setQuery("");
      setPickedId(saved.id);
      closeEdit();
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  async function remove(t: PromptTemplate) {
    if (busy || !window.confirm(`删除模板「${t.title}」？`)) return;
    setBusy(true);
    setError("");
    try {
      await call(link, "DELETE /api/prompt-templates/:id", { id: t.id });
      setPickedId(null);
      requestAnimationFrame(() => search.current?.focus());
    } catch (err) {
      setError(err instanceof HostApiError ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  // The scopes a template can have: everywhere, or one project (this one first).
  const scopes = [...projects].sort((a, b) => Number(b.id === workspaceId) - Number(a.id === workspaceId));

  return (
    <Modal portal className="prompt-modal w-205 gap-3" labelledBy="prompt-title" testId="prompt-dialog" onClose={escape} onBackdrop={() => onDone(null)}>
      <span className="modal-title" id="prompt-title">
        提示词模板
      </span>
      <div className="prompt-body [.resume-modal_&]:h-105 flex gap-3 h-95 min-h-0">
        <div className="prompt-side w-65 flex-none flex flex-col gap-1.5 min-h-0">
          <input
            ref={search}
            className="field"
            value={query}
            placeholder="搜索标题或内容"
            aria-label="搜索模板"
            disabled={!!editing}
            onChange={(e) => {
              setQuery(e.target.value);
              setPickedId(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                move(e.key === "ArrowDown" ? 1 : -1);
              } else if (e.key === "Enter" && !e.nativeEvent.isComposing && picked) {
                e.preventDefault();
                onDone(picked.body);
              }
            }}
          />
          <div className="prompt-list flex-1 min-h-0 overflow-auto flex flex-col gap-0.5" role="listbox" aria-label="模板">
            {shown.map((t) => (
              <button
                key={t.id}
                type="button"
                role="option"
                aria-selected={t.id === picked?.id}
                className="prompt-item flex flex-col gap-0.5 [padding:6px_8px] [border:1px_solid_transparent] [border-radius:var(--r-m)] bg-transparent [color:var(--text)] [font:inherit] text-left cursor-pointer hover:[background:var(--tint)] aria-selected:[border-color:var(--primary)] aria-selected:[background:var(--tint)] disabled:cursor-default disabled:[opacity:0.6]"
                disabled={!!editing}
                onClick={() => setPickedId(t.id)}
                onDoubleClick={() => onDone(t.body)}
                data-testid="prompt-item"
              >
                <span className="prompt-item-title text-[13px] font-medium wrap-anywhere">{t.title}</span>
                <span className="prompt-item-sub text-[12px] [color:var(--text-dim)]">
                  {where(t)}
                  {t.by === "agent" ? " · AI 写的" : ""}
                </span>
              </button>
            ))}
            {thereError && <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] prompt-empty [padding:6px_2px]" data-testid="prompt-there-error">{`${remote?.name} 上的模板读不到：${thereError}`}</span>}
            {templates && !shown.length && !(only && thereError) && (
              <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] prompt-empty [padding:6px_2px]">
                {templates.length ? "没有符合的模板。" : only ? `${remote?.name} 上还没有能用在这里的模板（全局的，或「${remote?.projectLabel}」的）。要在那台电脑上写。` : "还没有模板。点「新建模板」写一条，或者在对话里让 AI 帮你存：「把下面这段存成提示词模板」。"}
              </span>
            )}
          </div>
        </div>
        <div className="prompt-main flex-1 min-w-0 flex flex-col [border:1px_solid_var(--border)] [border-radius:var(--r-m)] [padding:10px_12px]">
          {editing ? (
            <div className="prompt-form flex-1 min-h-0 flex flex-col gap-2 [&_select]:flex-1 [&_select]:min-w-0" data-testid="prompt-form">
              <input ref={title} className="field" value={editing.title} maxLength={PROMPT_TEMPLATE_LIMITS.title} placeholder="标题，比如：每日巡检" aria-label="模板标题" onChange={(e) => setEditing({ ...editing, title: e.target.value })} />
              <label className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5">
                <span className="settings-label text-[13px] [color:var(--text-dim)] min-w-12 [.maintenance-cli_&]:min-w-22 [.maintenance-cli_&]:flex-none [.subsession-field_>_&]:flex-none [.subsession-field_>_&]:w-19 [.subsession-field_>_&]:pt-1.25">在哪里出现</span>
                <select value={editing.workspaceId ?? ""} aria-label="在哪里出现" onChange={(e) => setEditing({ ...editing, workspaceId: e.target.value || null })}>
                  <option value="">全局：所有项目</option>
                  {scopes.map((w) => (
                    <option key={w.id} value={w.id}>
                      只在「{w.name}」
                    </option>
                  ))}
                </select>
              </label>
              <textarea
                className="field [html_&]:font-normal prompt-text flex-1 min-h-0 resize-none [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [font-family:inherit] text-[13px] [line-height:var(--lh)]"
                value={editing.body}
                maxLength={PROMPT_TEMPLATE_LIMITS.body}
                placeholder="选中后粘进输入框的内容"
                aria-label="模板内容"
                onChange={(e) => setEditing({ ...editing, body: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    void save();
                  }
                }}
              />
            </div>
          ) : picked ? (
            <div className="prompt-preview flex-1 min-h-0 flex flex-col gap-2" data-testid="prompt-preview">
              <div className="prompt-preview-head flex items-baseline gap-2.5 flex-wrap">
                <span className="prompt-item-title text-[13px] font-medium wrap-anywhere">{picked.title}</span>
                <span className="prompt-item-sub text-[12px] [color:var(--text-dim)]">
                  {where(picked)}
                  {picked.by === "agent" ? " · AI 写的" : ""}
                </span>
                {picked.there ? (
                  <span className="prompt-preview-actions ml-auto flex gap-1 [&_.link-btn.danger]:[color:var(--danger-text)] settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">要改去那台电脑上改</span>
                ) : (
                  <span className="prompt-preview-actions ml-auto flex gap-1 [&_.link-btn.danger]:[color:var(--danger-text)]">
                    <button type="button" className="link-btn" disabled={busy} onClick={() => edit({ id: picked.id, title: picked.title, body: picked.body, workspaceId: picked.workspaceId })}>
                      编辑
                    </button>
                    <button type="button" className="link-btn danger" disabled={busy} onClick={() => void remove(picked)}>
                      删除
                    </button>
                  </span>
                )}
              </div>
              <pre className="prompt-preview-text flex-1 min-h-0 overflow-auto m-0 [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [font-family:inherit] text-[13px] [line-height:var(--lh)] whitespace-pre-wrap wrap-anywhere">{picked.body}</pre>
            </div>
          ) : (
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] prompt-empty [padding:6px_2px]">{templates ? "选一条模板看内容。" : "正在读取…"}</span>
          )}
        </div>
      </div>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        {editing ? (
          <>
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] prompt-keys mr-1">Ctrl+Enter 保存</span>
            <button type="button" className="btn-ghost small" onClick={closeEdit}>
              取消
            </button>
            <button type="button" className="btn-primary small" disabled={busy} onClick={() => void save()} data-testid="prompt-save">
              保存
            </button>
          </>
        ) : (
          <>
            {only ? (
              <span className="prompt-new mr-auto" />
            ) : (
              <button type="button" className="btn-ghost small prompt-new mr-auto" onClick={() => edit({ id: null, title: "", body: "", workspaceId: null })} data-testid="prompt-new">
                新建模板
              </button>
            )}
            <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] prompt-keys mr-1">↑↓ 选，回车粘进输入框</span>
            <button type="button" className="btn-ghost small" onClick={() => onDone(null)}>
              取消
            </button>
            <button type="button" className="btn-primary small" disabled={!picked} onClick={() => picked && onDone(picked.body)} data-testid="prompt-ok">
              粘进输入框
            </button>
          </>
        )}
      </div>
    </Modal>
  );
}
