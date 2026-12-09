import { useEffect, useRef, useState, type JSX } from "react";
import { viewItemDetail, viewItemLabel, type StateSnapshot, type ViewItemKind, type ViewPack } from "@amo-studio/protocol";
import { call, HostApiError, type HostLink } from "../host/client.js";
import { useLiveResource } from "../host/live.js";
import { isWriting } from "../gitreview/drafts.js";
import { dropOffer, offer, offered } from "../viewer/offer.js";
import { sessionLabel, windowTitle } from "../viewer/owner.js";
import { PinButtons, SessionTag } from "../viewer/ViewerParts.js";
import { useFitWidth } from "../lib/fitWidth.js";
import { itemToShow } from "./logic.js";
import { VIEW_KIND_VIEWS, type ItemViewProps } from "./kinds.js";
import { TitleMark, WindowControls, WindowPlaceholder } from "../shell/WindowControls.js";
import { RemoteStaleBar, remoteWorkspace, type RemoteReview } from "../remote/reviewer.js";

// The 查看包 window (2026-10-23): the viewer window showing a pack — its items in a list on the left, the one picked
// on the right, drawn by its kind (kinds.tsx). The pack is read from the Host and followed: when the agent adds to
// it, the window shows what was added (R4-20: while a comment is being written here, only when the person says so).
// Reused for the next pack until 固定, as the viewer is.

export function PackViewer({ link, state, packId, focus, nonce, sessionId = null, remote = null }: { link: HostLink; state: StateSnapshot; packId: string; focus: string | null; nonce: string; /** Whose window it is (R4-20; a branch may open its parent's pack again). */ sessionId?: string | null; /** 远程 Reviewer (2026-11-02): a remote task's pack; `link` goes to its computer. */ remote?: RemoteReview | null }) {
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const head = useRef<HTMLElement>(null);
  useFitWidth(head);

  // The pack as read (with the item it was opened at) or as its last event brought it; read again after a reconnect.
  // `open`: the open it was read for; null as an event brought it.
  const [got] = useLiveResource<{ pack: ViewPack; focus: string | null; open: string | null } | null>(
    {
      load: () => {
        setError(null);
        // Opened at an item (what the agent just added): that one, whatever was shown before.
        return call(link, "GET /api/viewpacks/:id", { id: packId }).then((p) => ({ pack: p, focus: focus && p.items.some((i) => i.id === focus) ? focus : null, open: nonce }));
      },
      initial: null,
      onEvent: (cur, e) => (e.type === "viewpack.upserted" && e.pack.id === packId ? { pack: e.pack, focus: null, open: null } : cur),
      onError: (err) => setError(err instanceof HostApiError ? err.message : String(err)),
    },
    [link, packId, nonce],
  );
  // What to show follows each new version of the pack: what was just added, else what was shown (itemToShow).
  const [seen, setSeen] = useState<typeof got>(null);
  const [openSeen, setOpenSeen] = useState<string | null>(null);
  const take = (next: NonNullable<typeof got>) => {
    setSeen(next);
    if (next.open !== null) setOpenSeen(next.open);
    setSelected((cur) => next.focus ?? itemToShow(seen && seen.pack.id === next.pack.id ? seen.pack : null, next.pack, cur));
  };
  // A version that came while a comment was being written waits for the click, also once the comment is saved.
  const [held, setHeld] = useState<typeof got>(null);
  if (got && got !== seen && got !== held) {
    if (seen?.pack.id === got.pack.id && (got.open === null || got.open === openSeen) && isWriting()) setHeld(got);
    else take(got);
  }
  const takeRef = useRef(take);
  takeRef.current = take;
  useEffect(() => {
    if (!held || held === seen) return;
    const mine = { text: "AI 往这个查看包里加了内容。这里有没写完的批注，先没换过去", open: () => takeRef.current(held) };
    offer(mine);
    return () => {
      if (offered() === mine) dropOffer();
    };
  }, [held, seen]);
  const pack = seen?.pack ?? null;
  const session = sessionLabel(state, sessionId ?? pack?.sessionId);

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
    if (pack) document.title = windowTitle(session, `${pack.title} · 查看包`);
  }, [pack?.title, session]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) return <WindowPlaceholder title="查看包">打不开这个查看包：{error}</WindowPlaceholder>;
  if (!pack) return <WindowPlaceholder title="查看包">{remote ? `正在从 ${remote.device} 读取…` : "正在读取…"}</WindowPlaceholder>;
  // A remote task's project is not here: a stand-in named by its computer (paths start at 任务文件夹).
  const workspace = remote ? remoteWorkspace(pack.workspaceId, remote.device) : state.workspaces.find((w) => w.id === pack.workspaceId);
  if (!workspace) return <WindowPlaceholder title={pack.title}>这个查看包的项目已经不在了。</WindowPlaceholder>;
  const item = pack.items.find((i) => i.id === selected) ?? pack.items[0]!;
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
          <SessionTag name={session} />
          <span className={remote ? "vw-dir min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left [font-family:var(--font-code)] [font-size:var(--fs-cap)] [color:var(--text-dim)] vw-dir-remote [&:not(amo-x)]:[direction:ltr]" : "vw-dir min-w-0 overflow-hidden text-ellipsis whitespace-nowrap [direction:rtl] text-left [font-family:var(--font-code)] [font-size:var(--fs-cap)] [color:var(--text-dim)]"} data-testid="viewpack-where">
            {remote && <span className="remote-badge flex-none [padding:0_5px] [border-radius:var(--r-btn)] [border:1px_solid_var(--primary)] [color:var(--primary)] font-semibold text-[11px] leading-[16px] [letter-spacing:0.05em] [.card.remote-off_&]:[border-color:var(--text-faint)] [.card.remote-off_&]:[color:var(--text-faint)] [.remote-banner.offline_&]:[border-color:var(--text-faint)] [.remote-banner.offline_&]:[color:var(--text-faint)] [.remote-banner.revoked_&]:[border-color:var(--text-faint)] [.remote-banner.revoked_&]:[color:var(--text-faint)] [.meta-item_&]:mr-1.25 [.remote-banner-head_&]:w-9 [.remote-banner-head_&]:box-border [.remote-banner-head_&]:text-center [.vw-dir_&]:inline-block [.vw-dir_&]:mr-0.5 [.vw-dir_&]:[font-family:var(--font-ui,inherit)]">远程</span>} {workspace.name}
            {workspace.name}
          </span>
        </div>
        <div className="vw-actions flex-none flex flex-nowrap justify-end items-center gap-1.5 [&_>_button]:whitespace-nowrap">
          <PinButtons what="打开的查看包和文件" />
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
