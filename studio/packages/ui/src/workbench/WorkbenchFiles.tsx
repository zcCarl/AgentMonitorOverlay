import { useEffect, useMemo, useState } from "react";
import { absolutePath, FILE_MARK_MIME, type ProjectFile, type ProjectFiles, type Workspace } from "@amo-studio/protocol";
import { FilePreview } from "../files/FilePreview.js";
import { call, type HostLink } from "../host/client.js";
import { WorkbenchIcon } from "./WorkbenchIcon.js";

type Tree = { dirs: Map<string, Tree>; files: ProjectFile[] };
const branch = (): Tree => ({ dirs: new Map(), files: [] });

function treeOf(files: ProjectFile[]) {
  const tree = branch();
  for (const file of files) {
    let node = tree;
    for (const name of file.path.split("/").slice(0, -1)) {
      const next = node.dirs.get(name) ?? branch();
      node.dirs.set(name, next);
      node = next;
    }
    node.files.push(file);
  }
  return tree;
}

function FileTree({ node, root, selected, select }: { node: Tree; root: string; selected: string; select(path: string): void }) {
  const folders = [...node.dirs].sort(([a], [b]) => a.localeCompare(b));
  return (
    <ul className="wb-file-tree [padding:2px_0_2px_13px] m-0 list-none [&_summary]:flex [&_summary]:items-center [&_summary]:gap-1.5 [&_summary]:cursor-pointer [&_summary]:[color:var(--wb-muted)] [&_summary]:text-[13px] [&_summary]:min-h-6.5 [&_button]:w-full [&_button]:px-1 [&_button_span]:overflow-hidden [&_button_span]:text-ellipsis [&_button_span]:whitespace-nowrap">
      {folders.map(([name, folder]) => <li key={name}><details open={folders.length === 1 && node.files.length === 0}><summary><WorkbenchIcon name="folder" />{name}</summary><FileTree node={folder} root={root} selected={selected} select={select} /></details></li>)}
      {node.files.map((file) => <li key={file.path}>
        <button type="button" className="wb-primary-row flex items-center gap-2 min-w-0 min-h-7.5 [padding:5px_8px] border-0 [border-radius:6px] [background:none] [color:inherit] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[13px] text-left cursor-pointer hover:[background:var(--wb-hover)] hover:[color:var(--wb-ink)] [&[aria-current]]:[background:var(--wb-hover)] [&[aria-current]]:[color:var(--wb-ink)] [&_svg]:flex-none [&_svg]:[color:var(--wb-muted)]" aria-current={selected === file.path ? "true" : undefined}
          title={`${file.path}（可拖入会话引用）`} onClick={() => select(file.path)} draggable
          onDragStart={(event) => {
            const path = absolutePath(root, file.path);
            // The composer already handles file marks as typed file references, including unannotated files.
            event.dataTransfer.setData(FILE_MARK_MIME, JSON.stringify({ path }));
            event.dataTransfer.setData("text/plain", path);
            event.dataTransfer.effectAllowed = "copy";
          }}>
          <WorkbenchIcon name="file" /><span>{file.path.split("/").at(-1)}</span>
        </button>
      </li>)}
    </ul>
  );
}

export function WorkbenchFiles({ link, workspace }: { link: HostLink; workspace: Workspace }) {
  const [query, setQuery] = useState("");
  const [index, setIndex] = useState<ProjectFiles | null>(null);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState("");
  const tree = useMemo(() => treeOf(index?.files ?? []), [index]);
  useEffect(() => {
    let closed = false;
    setError("");
    const timer = window.setTimeout(() => {
      void call(link, "GET /api/workspaces/:id/files", { id: workspace.id }, undefined, { q: query, limit: "200" }).then(
        (files) => { if (!closed) setIndex(files); },
        (err: unknown) => { if (!closed) setError(err instanceof Error ? err.message : String(err)); },
      );
    }, query ? 140 : 0);
    return () => { closed = true; window.clearTimeout(timer); };
  }, [link, workspace.id, query, refresh]);
  return (
    <div className="wb-files h-full flex overflow-hidden @max-[560px]/pane:flex-col">
      <section className="wb-files-list flex-1 min-w-40 overflow-auto p-2 [&_>_header]:flex [&_>_header]:items-center [&_>_header]:justify-between [&_>_header]:mb-1.75 [&_input]:w-full [&_input]:box-border [&_input]:max-w-full @max-[560px]/pane:flex-none @max-[560px]/pane:[max-height:45%] @max-[560px]/pane:min-w-0 @max-[560px]/pane:[border-bottom:1px_solid_var(--border)]" aria-label="项目文件">
        <header><strong>{workspace.name}</strong><button type="button" className="btn-ghost small" onClick={() => setRefresh((n) => n + 1)}>刷新</button></header>
        <input className="field" type="search" placeholder="搜索文件" aria-label="搜索项目文件" value={query} onChange={(event) => setQuery(event.target.value)} />
        {error ? <p role="alert">{error}</p> : index ? <>
          {index.total > index.files.length && <p className="wb-nav-empty [margin:5px_6px] [color:var(--wb-muted)] text-[12px]">已显示 {index.files.length} / {index.total} 项，可按文件名或路径搜索。</p>}
          <FileTree node={tree} root={index.root} selected={selected} select={setSelected} />
        </> : <p className="wb-nav-empty [margin:5px_6px] [color:var(--wb-muted)] text-[12px]">正在读取文件…</p>}
      </section>
      {selected && <FilePreview key={selected} link={link} file={{ path: selected, workspaceId: workspace.id }} onClose={() => setSelected("")} />}
    </div>
  );
}
