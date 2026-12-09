import { useEffect, useRef, useState, type JSX } from "react";
import { viewItemDetail, viewItemLabel, type StateSnapshot, type ViewItemKind, type ViewPack } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { showToast } from "../lib/toast.js";
import { pinViewer, viewerPinned } from "../viewer/open.js";
import { useFitWidth } from "../lib/fitWidth.js";
import { itemToShow } from "./logic.js";
import { VIEW_KIND_VIEWS, type ItemViewProps } from "./kinds.js";
import { TitleMark, WindowControls, WindowPlaceholder } from "../shell/WindowControls.js";
import { RemoteStaleBar, remoteWorkspace, type RemoteReview } from "../remote/reviewer.js";

// The 查看包 window (2026-10-23): the viewer window showing a pack — its items in a list on the left, the one picked
// on the right, drawn by its kind (kinds.tsx). The pack is read from the Host and followed: when the agent adds to
// it, the window shows what was added. Reused for the next pack until 固定, as the viewer is.

export function PackViewer({ link, state, packId, focus, nonce, remote = null }: { link: HostLink; state: StateSnapshot; packId: string; focus: string | null; nonce: string; /** 远程 Reviewer (2026-11-02): a remote task's pack; `link` goes to its computer. */ remote?: RemoteReview | null }) {
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [pinned, setPinned] = useState(false);
  const head = useRef<HTMLElement>(null);
  useFitWidth(head);

  // The pack as read (with the item it was opened at) or as its last event brought it; read again after a reconnect.
  const [got] = useLiveResource<{ pack: ViewPack; focus: string | null } | null>(
    {
      load: () => {
        setError(null);
        // Opened at an item (what the agent just added): that one, whatever was shown before.
        return call(link, "GET /api/viewpacks/:id", { id: packId }).then((p) => ({ pack: p, focus: focus && p.items.some((i) => i.id === focus) ? focus : null }));
      },
      initial: null,
      onEvent: (cur, e) => (e.type === "viewpack.upserted" && e.pack.id === packId ? { pack: e.pack, focus: null } : cur),
      onError: (err) => setError(err instanceof HostApiError ? err.message : String(err)),
    },
    [link, packId, nonce],
  );
  const pack = got?.pack ?? null;
  // What to show follows each new version of the pack: what was just added, else what was shown (itemToShow).
  const [seen, setSeen] = useState<typeof got>(null);
  if (got && got !== seen) {
    setSeen(got);
    setSelected((cur) => got.focus ?? itemToShow(seen && seen.pack.id === got.pack.id ? seen.pack : null, got.pack, cur));
  }

  useEffect(() => {
    void viewerPinned().then(setPinned).catch(() => undefined);
  }, []);

  // j / k through the list, as through Git Review's files (2026-10-23): the leftmost list takes them; a git item's
  // own files go by Ctrl+J / Ctrl+K then.
  useEffect(() => {
    if (!pack || pack.items.length < 2) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const k = e.key.toLowerCase();
      if (e.ctrlKey || e.metaKey || e.altKey || (k !== "j" && k !== "k") || el?.closest?.("input, textarea, select, [contenteditable]")) return;
      if (document.querySelector("[role=dialog]")) return;
      e.preventDefault();
      setSelected((cur) => {
        const i = Math.max(0, pack.items.findIndex((x) => x.id === cur));
        const next = pack.items[k === "j" ? Math.min(pack.items.length - 1, i + 1) : Math.max(0, i - 1)];
        return next?.id ?? cur;
      });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pack]);
  useEffect(() => {
    if (pack) document.title = `${pack.title} · 查看包`;
  }, [pack?.title]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <WindowPlaceholder title="查看包">打不开这个查看包：{error}</WindowPlaceholder>;
  if (!pack) return <WindowPlaceholder title="查看包">{remote ? `正在从 ${remote.device} 读取…` : "正在读取…"}</WindowPlaceholder>;
  // A remote task's project is not here: a stand-in named by its computer (paths start at 任务文件夹).
  const workspace = remote ? remoteWorkspace(pack.workspaceId, remote.device) : state.workspaces.find((w) => w.id === pack.workspaceId);
  if (!workspace) return <WindowPlaceholder title={pack.title}>这个查看包的项目已经不在了。</WindowPlaceholder>;
  const item = pack.items.find((i) => i.id === selected) ?? pack.items[0]!;
  const from = pack.sessionId ? state.sessions.find((s) => s.id === pack.sessionId) : undefined;
  const view = VIEW_KIND_VIEWS[item.kind] as { View(p: ItemViewProps<ViewItemKind>): JSX.Element };
  const many = pack.items.length > 1;
  const step = (by: number) => {
    const i = pack.items.findIndex((x) => x.id === item.id);
    const next = pack.items[i + by];
    if (next) setSelected(next.id);
  };

  return (
    <div className="vw-app h-full flex flex-col [background:var(--bg)] vp-app" data-testid="viewpack">
      {/* The window's title bar (2026-10-29): it drags the window and ends with the window buttons. */}
      <header className="vw-head flex items-center gap-3 [padding:8px_16px] [border-bottom:1px_solid_var(--border)] [background:var(--bg-header)] titlebar [-webkit-app-region:drag] select-none [&_:is(button,input,select,textarea,a,label,[title],[role='button'],[contenteditable])]:[-webkit-app-region:no-drag] [&:has(_>_.win-controls)]:pt-0 [&:has(_>_.win-controls)]:pb-0 [&:has(_>_.win-controls)]:pr-0 [&:has(_>_.win-controls)]:[min-height:var(--titlebar-h,44px)] [.mk-head&:has(_>_.win-controls)]:min-h-0" ref={head}>
        <TitleMark />
        <div className="vw-title flex items-baseline gap-2 min-w-20 flex-auto overflow-hidden">
          <span className="vw-name [font-family:var(--font-display)] font-semibold [font-size:var(--fs-title)] whitespace-nowrap" data-testid="viewpack-title">
            {pack.title}
          </span>
          <span className={remote ? "vw-dir min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left [font-family:var(--font-code)] [font-size:var(--fs-cap)] [color:var(--text-dim)] vw-dir-remote [&:not(amo-x)]:[direction:ltr]" : "vw-dir min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left [font-family:var(--font-code)] [font-size:var(--fs-cap)] [color:var(--text-dim)]"} data-testid="viewpack-where">
            {remote && <span className="remote-badge flex-none [padding:0_5px] [border-radius:var(--r-btn)] [border:1px_solid_var(--primary)] [color:var(--primary)] font-semibold text-[11px] leading-[16px] [letter-spacing:0.05em] [.card.remote-off_&]:[border-color:var(--text-faint)] [.card.remote-off_&]:[color:var(--text-faint)] [.remote-banner.offline_&]:[border-color:var(--text-faint)] [.remote-banner.offline_&]:[color:var(--text-faint)] [.remote-banner.revoked_&]:[border-color:var(--text-faint)] [.remote-banner.revoked_&]:[color:var(--text-faint)] [.meta-item_&]:mr-1.25 [.remote-banner-head_&]:w-9 [.remote-banner-head_&]:box-border [.remote-banner-head_&]:text-center [.vw-dir_&]:inline-block [.vw-dir_&]:mr-0.5 [.vw-dir_&]:[font-family:var(--font-ui,inherit)]">远程</span>} {workspace.name}
            {from ? ` · 来自「${from.title || "未命名会话"}」` : ""}
          </span>
        </div>
        <div className="vw-actions flex-none flex flex-nowrap justify-end items-center gap-1.5 [&_>_button]:whitespace-nowrap">
          <button
            type="button"
            className="btn-ghost enabled:hover:[background:var(--panel-raised)] [&.soft-danger:hover:not(:disabled)]:[background:var(--danger-soft-bg)] [&.soft-danger:hover:not(:disabled)]:[border-color:var(--danger-soft-text)] [&.soft-danger:hover:not(:disabled)]:[color:var(--danger-soft-text)] [&.danger:hover:not(:disabled)]:[border-color:var(--error)] [html_&:hover:not(:disabled)]:[background:var(--accent)] [html_&:hover:not(:disabled)]:[border-color:color-mix(in_srgb,var(--muted-foreground)_35%,transparent)] [html.dark_&]:[border-color:var(--input)] [html.dark_&]:[background:color-mix(in_srgb,var(--input)_30%,transparent)] [html.dark_&:hover:not(:disabled)]:[background:color-mix(in_srgb,var(--input)_50%,transparent)] [html_&:focus-visible]:[border-color:var(--ring)] small vw-pin aria-pressed:[color:var(--primary)] aria-pressed:[border-color:color-mix(in_srgb,var(--primary)_45%,transparent)] aria-pressed:[background:color-mix(in_srgb,var(--primary)_10%,transparent)] aria-pressed:opacity-100"
            aria-pressed={pinned}
            disabled={pinned}
            title={pinned ? "已锁定：这个窗口会保留，之后打开的在新窗口里" : "锁定这个窗口：之后打开的查看包和文件在新窗口里，这个窗口保留"}
            onClick={() =>
              void pinViewer()
                .then(setPinned)
                .catch((err: unknown) => showToast({ text: String(err), error: true }))
            }
            data-testid="viewer-pin"
          >
            {pinned ? "已锁定" : "锁定"}
          </button>
        </div>
        <WindowControls pin />
      </header>
      {remote && <RemoteStaleBar taskId={remote.taskId} />}
      <main className="vp-body flex-1 min-h-0 flex">
        {many && (
          <nav
            className="vp-list [flex:0_0_240px] min-w-0 flex flex-col gap-0.5 p-2 [border-right:1px_solid_var(--border)] [background:var(--bg-nav)] overflow-y-auto"
            aria-label="查看包的内容"
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              step(e.key === "ArrowDown" ? 1 : -1);
            }}
          >
            {pack.items.map((i) => {
              const k = VIEW_KIND_VIEWS[i.kind];
              const detail = viewItemDetail(i);
              return (
                <button
                  key={i.id}
                  type="button"
                  className="vp-entry flex items-start gap-2 w-full [padding:6px_8px] border-0 [border-radius:var(--r-m)] bg-transparent [color:var(--text)] text-left cursor-pointer hover:[background:var(--chip)] [&[aria-current='true']]:[background:var(--selected)]"
                  aria-current={i.id === item.id}
                  title={`${k.word}${detail ? ` · ${detail}` : ""}`}
                  onClick={() => setSelected(i.id)}
                  data-testid="viewpack-entry"
                  data-kind={i.kind}
                >
                  <span className="vp-entry-icon flex-none inline-flex pt-0.5 [color:var(--text-dim)] [&_svg]:[fill:none] [&_svg]:[stroke:currentColor] [&_svg]:[stroke-width:1.3] [&_svg]:[stroke-linecap:round] [&_svg]:[stroke-linejoin:round]">{k.icon}</span>
                  <span className="vp-entry-text min-w-0 flex flex-col">
                    <span className="vp-entry-name [font-size:var(--fs-body)] overflow-hidden text-ellipsis whitespace-nowrap [.vp-entry[aria-current='true']_&]:font-semibold">{viewItemLabel(i)}</span>
                    {detail && <span className="vp-entry-detail [font-size:var(--fs-cap)] [color:var(--text-dim)] overflow-hidden text-ellipsis whitespace-nowrap">{detail}</span>}
                  </span>
                </button>
              );
            })}
            <div className="vp-list-keys mt-auto [padding:8px_6px_2px] [color:var(--text-faint)] text-[11.5px]" data-testid="viewpack-keys">
              <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">J</kbd>
              <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">K</kbd> 切换条目
              {item.kind === "git" && (
                <>
                  <br />
                  <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">Ctrl J</kbd>
                  <kbd className="gr-key ml-1.5 [padding:0_4px] [border:1px_solid_var(--border)] [border-radius:3px] bg-transparent [color:var(--text-faint)] [font-family:var(--font-code)] text-[10.5px] leading-[14px] [button[aria-pressed='true']_&]:[color:var(--text-dim)] [button[aria-pressed='true']_&]:[border-color:var(--border-strong)] [.vw-keys_&]:[margin:0_3px_0_0] [.vp-list-keys_&]:[margin:0_3px_0_0]">Ctrl K</kbd> 切换里面的文件
                </>
              )}
            </div>
          </nav>
        )}
        <section className="vp-main flex-1 min-w-0 min-h-0 flex flex-col" aria-label={viewItemLabel(item)}>
          <view.View key={item.id} link={link} state={state} pack={pack} workspace={workspace} item={item} nonce={`${nonce}:${pack.updatedAt}`} active />
        </section>
      </main>
    </div>
  );
}
