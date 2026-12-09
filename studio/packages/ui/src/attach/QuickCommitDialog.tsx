import { useEffect, useRef, useState } from "react";
import { QUICK_COMMIT } from "./mentions.js";
import { Modal } from "../lib/Modal.js";

// 快速提交 (2026-10-26): from the composer's @ list or Ctrl+Shift+P, the person confirms what the model is to do with
// the local changes — commit them split by content and pull with a merge, and with the second choice push after. It
// starts on the first each time. Confirmed, the composer gets「@快速提交」 and the message says what it means.

const CHOICES: Array<{ push: boolean; label: string; hint: string }> = [
  { push: false, label: "提交 + 拉取合并", hint: "按改动内容自动拆成几条 commit，再 pull 合并上游；不推送" },
  { push: true, label: "提交 + 拉取合并 + 推送", hint: "同上，合并好以后 push 到上游" },
];

export function QuickCommitDialog({ onDone }: { onDone(push: boolean | null): void }) {
  const [push, setPush] = useState(false);
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => confirm.current?.focus(), []);

  return (
    <Modal
      portal
      className="quickcommit-modal w-120 gap-3"
      labelledBy="quickcommit-title"
      testId="quickcommit-dialog"
      onClose={() => onDone(null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowDown" || e.key === "ArrowUp" || e.key === "1" || e.key === "2") {
          e.preventDefault();
          setPush(e.key === "1" ? false : e.key === "2" ? true : !push);
        }
      }}
    >
      <span className="modal-title" id="quickcommit-title">
        快速提交
      </span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">确认后在输入框里放一个「@{QUICK_COMMIT}」，发出去时按这里选的告诉模型怎么做。拿不准的改动和合并冲突，它会先问你。</span>
      <div className="quickcommit-choices flex flex-col gap-1.5" role="radiogroup" aria-label="做到哪一步">
        {CHOICES.map((c, i) => (
          <label key={c.label} className="quickcommit-choice flex items-start gap-2 [padding:8px_10px] [border:1px_solid_var(--border)] [border-radius:var(--r-m)] cursor-pointer [&:has(input:checked)]:[border-color:var(--primary)] [&:has(input:checked)]:[background:var(--tint)] [&_input]:mt-0.75" data-testid="quickcommit-choice">
            <input type="radio" name="quickcommit" checked={push === c.push} onChange={() => setPush(c.push)} />
            <span className="feature-text flex flex-col gap-0.5 flex-1 min-w-0">
              <span>
                {i + 1}. {c.label}
              </span>
              <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">{c.hint}</span>
            </span>
          </label>
        ))}
      </div>
      <div className="settings-row flex items-center gap-2 flex-wrap [&.end]:justify-end [&_.field]:flex-1 [&_.field]:min-w-0 [.maintenance-cli_&]:flex-nowrap [.subsession-note_>_&]:justify-between [&:not(amo-x)]:[.subsession-defaults_&]:justify-start [.subsession-defaults_&]:gap-2 [.duty-form_&_.field]:[flex:0_1_auto] [.duty-form_&_.field.duty-grow]:flex-1 [.duty-form_&_.field.duty-grow]:min-w-55 [.subsession-more_>_&]:mt-1.5 end">
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0] quickcommit-keys mr-auto">↑↓ 或 1 / 2 选，回车确定</span>
        <button type="button" className="btn-ghost small" onClick={() => onDone(null)}>
          取消
        </button>
        <button ref={confirm} type="button" className="btn-primary small" onClick={() => onDone(push)} data-testid="quickcommit-ok">
          放进输入框
        </button>
      </div>
    </Modal>
  );
}
