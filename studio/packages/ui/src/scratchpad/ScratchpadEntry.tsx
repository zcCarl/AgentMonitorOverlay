import { useState } from "react";
import type { HostLink } from "../host/client.js";
import { PadImages, PadImageViewer } from "./PadImages.js";
import { SAVE_LABELS, useScratchpad } from "./useScratchpad.js";

/**
 * The scratchpad edited inside 设置 → 便签, for a plain browser only: there the app's scratchpad window does not exist
 * (S14-B: the task page no longer shows the scratchpad).
 */
export function ScratchpadEntry({ link }: { link: HostLink }) {
  const pad = useScratchpad(link);
  const [viewing, setViewing] = useState<string | null>(null);
  const active = pad.doc?.activePage ?? 0;
  const text = pad.textOf(active);
  const images = pad.doc?.pages[active]?.attachments ?? [];
  const status = pad.state === "error" ? (pad.error ?? SAVE_LABELS.error) : SAVE_LABELS[pad.state];

  return (
    <section className="settings-section flex flex-col gap-2 pt-3 [border-top:1px_solid_var(--border)] [.settings-page_>_&:first-child]:[border-top:none] [.settings-page_>_&:first-child]:pt-0 [.models-detail_>_&:first-of-type]:[border-top:none] [.models-detail_>_&:first-of-type]:pt-0 [.channel-page_>_&:first-child]:[border-top:none] [.channel-page_>_&:first-child]:pt-0 [&_>_.chips]:justify-start scratchpad" aria-label="便签内容">
      <span className="settings-heading [font-family:var(--font-display)] font-bold">便签内容</span>
      <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="scratchpad-page">
        {pad.doc ? `第 ${active + 1} / ${pad.doc.pages.length} 页。浏览器里没有便签小窗，在这里编辑。` : "正在读取…"}
      </span>
      <textarea value={text} aria-label="便签内容" placeholder="随手记点什么，所有任务共用。" rows={6} onChange={(e) => pad.setText(active, e.target.value)} />
      {status && (
        <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]" data-testid="scratchpad-status">
          {status}
        </span>
      )}
      <PadImages link={link} ids={images} onOpen={setViewing} />
      {viewing && <PadImageViewer link={link} id={viewing} onClose={() => setViewing(null)} />}
    </section>
  );
}
