import { useState } from "react";
import type { CanvasOutline } from "@amo-studio/protocol";
import { call, copyText, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";

/**
 * "agent 视角": the canvas as an agent reads it (`canvas.read`): structure without coordinates, as an outline or JSON.
 * Refreshes when the canvas, tasks or sessions change.
 */
export function AgentTab({ link, topicId }: { link: HostLink; topicId: string }) {
  const [mode, setMode] = useState<"outline" | "json">("outline");
  const [copied, setCopied] = useState(false);

  const [data] = useLiveResource<{ outline: string; json: CanvasOutline } | null>(
    {
      load: () => call(link, "GET /api/topics/:id/canvas/outline", { id: topicId }),
      initial: null,
      reloadOn: (e) => e.type === "canvas.updated" || e.type === "task.upserted" || e.type === "session.upserted" || e.type === "workspace.upserted",
      reloadDelay: 150, // coalesce bursts (e.g. a turn updating several sessions)
    },
    [link, topicId],
  );

  const text = data ? (mode === "outline" ? data.outline : JSON.stringify(data.json, null, 2)) : "";

  return (
    <div className="side-section flex flex-col gap-2.5 [.canvas-detail_&]:gap-2.25" role="group" aria-label="agent 视角">
      <span className="side-note text-[12px] [color:var(--text-dim)]">agent 通过 MCP 读取画布时看到的就是这些：只有结构，没有坐标。</span>
      <div className="agent-tools flex items-center justify-between gap-2">
        <div className="side-tabs flex gap-0.5 p-0.75 [border-radius:9px] [background:var(--chip)] small">
          <button type="button" className="side-tab flex-auto h-7 [padding:0_6px] whitespace-nowrap border-0 [border-radius:7px] bg-transparent [color:var(--text-dim)] text-[12.5px] cursor-pointer aria-selected:[background:var(--border)] aria-selected:[color:var(--text)] [.side-tabs.small_&]:h-6 [.side-tabs.small_&]:[padding:0_12px] aria-pressed:[background:var(--border)] aria-pressed:[color:var(--text)] [.item-status-row_&]:flex-auto [.item-status-row_&]:h-6.5" aria-pressed={mode === "outline"} onClick={() => setMode("outline")}>
            大纲
          </button>
          <button type="button" className="side-tab flex-auto h-7 [padding:0_6px] whitespace-nowrap border-0 [border-radius:7px] bg-transparent [color:var(--text-dim)] text-[12.5px] cursor-pointer aria-selected:[background:var(--border)] aria-selected:[color:var(--text)] [.side-tabs.small_&]:h-6 [.side-tabs.small_&]:[padding:0_12px] aria-pressed:[background:var(--border)] aria-pressed:[color:var(--text)] [.item-status-row_&]:flex-auto [.item-status-row_&]:h-6.5" aria-pressed={mode === "json"} onClick={() => setMode("json")}>
            JSON
          </button>
        </div>
        <button
          type="button"
          className="btn-ghost small"
          disabled={!data}
          onClick={() =>
            void copyText(text).then(() => {
              setCopied(true);
              setTimeout(() => setCopied(false), 1200);
            })
          }
        >
          {copied ? "已复制" : "复制"}
        </button>
      </div>
      <pre className="agent-view m-0 [padding:10px_12px] [border-radius:8px] [border:1px_solid_var(--border)] [background:var(--code-bg)] [font-family:var(--font-code)] text-[12px] [color:var(--code-text)] whitespace-pre-wrap [word-break:break-word] [max-height:60vh] overflow-auto" data-testid="agent-view">
        {data ? text : "加载中…"}
      </pre>
    </div>
  );
}
