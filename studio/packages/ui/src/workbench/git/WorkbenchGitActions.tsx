import { useState, type FormEvent } from "react";
import type { GitStatus } from "@amo-studio/protocol";
import type { GitWorktree, WorkbenchGitAction, WorkbenchGitRepository } from "./bridge.js";

interface RepoControls {
  repo: WorkbenchGitRepository;
  busy: boolean;
  onAction(action: WorkbenchGitAction): Promise<boolean>;
}

export function RepositoryCommands({ repo, status, onAction, busy }: RepoControls & { status: GitStatus; }) {
  const [chosenRemote, setChosenRemote] = useState("");
  const remote = repo.remotes.find((candidate) => candidate.name === chosenRemote) ?? repo.remotes.find((candidate) => status.upstream?.startsWith(candidate.name + "/")) ?? repo.remotes[0];
  const [remoteBranch, setRemoteBranch] = useState("");
  const [chosenBranch, setChosenBranch] = useState("");
  const [mergeRef, setMergeRef] = useState("");
  const [message, setMessage] = useState("");
  const local = repo.branches.filter((branch) => !branch.remote);
  const target = remoteBranch.trim() || (remote && status.upstream?.startsWith(remote.name + "/") ? status.upstream.slice(remote.name.length + 1) : repo.branch ?? "");
  return (
    <div className="wbg-command-groups">
      <section className="wbg-command-group" aria-label="本地分支">
        <strong>本地分支</strong>
        <div className="wbg-command-row">
          <select className="field" aria-label="切换到分支" value={chosenBranch} onChange={(event) => setChosenBranch(event.currentTarget.value)}>
            <option value="">选择分支</option>
            {local.map((branch) => <option key={branch.ref} value={branch.name} disabled={branch.name === repo.branch}>{branch.name}</option>)}
          </select>
          <button type="button" className="wbg-button" disabled={busy || !chosenBranch || chosenBranch === repo.branch || repo.merging} onClick={() => void onAction({ kind: "switchBranch", branch: chosenBranch })}>切换</button>
        </div>
        {repo.merging ? <button type="button" className="wbg-button" disabled={busy} onClick={() => void onAction({ kind: "abortMerge" })}>取消合并</button> : (
          <div className="wbg-command-row">
            <select className="field" aria-label="选择要合并的分支" value={mergeRef} onChange={(event) => setMergeRef(event.currentTarget.value)}>
              <option value="">选择合并来源</option>
              {repo.branches.map((branch) => <option key={branch.ref} value={branch.ref} disabled={!branch.remote && branch.name === repo.branch}>{branch.name}</option>)}
            </select>
            <button type="button" className="wbg-button" disabled={busy || !repo.branch || !mergeRef} onClick={() => void onAction({ kind: "merge", ref: mergeRef })}>合并</button>
          </div>
        )}
      </section>
      <section className="wbg-command-group" aria-label="远程仓库">
        <strong>远程仓库</strong>
        {remote ? <>
          <div className="wbg-command-row">
            <select className="field" aria-label="选择远程仓库" value={remote.name} onChange={(event) => { setChosenRemote(event.currentTarget.value); setRemoteBranch(""); }}>
              {repo.remotes.map((item) => <option value={item.name} key={item.name}>{item.name}</option>)}
            </select>
            <button type="button" className="wbg-button" disabled={busy} onClick={() => void onAction({ kind: "fetch", remote: remote.name })}>获取</button>
          </div>
          <div className="wbg-command-row">
            <input className="field" aria-label="远程分支" placeholder={target || "远程分支"} value={remoteBranch} onChange={(event) => setRemoteBranch(event.currentTarget.value)} />
            <button type="button" className="wbg-button" disabled={busy || !target || !repo.branch || !repo.head || repo.merging} onClick={() => void onAction({ kind: "pull", remote: remote.name, branch: target })}>拉取</button>
            <button type="button" className="wbg-button" disabled={busy || !target || !repo.branch || !repo.head} onClick={() => void onAction({ kind: "push", remote: remote.name, branch: target })}>推送</button>
          </div>
        </> : <p className="wbg-muted">此仓库还没有远程地址。</p>}
      </section>
      <form className="wbg-command-group wbg-commit-form" onSubmit={(event) => {
        event.preventDefault();
        if (!busy && message.trim()) void onAction({ kind: "commit", message }).then((performed) => { if (performed) setMessage(""); });
      }}>
        <strong>提交暂存改动</strong>
        <textarea className="field" rows={2} maxLength={4000} placeholder="提交说明" aria-label="提交说明" value={message} onChange={(event) => setMessage(event.currentTarget.value)} />
        <button type="submit" className="wbg-button" disabled={busy || !message.trim()}>提交</button>
      </form>
    </div>
  );
}

export function WorktreeCommands({ repo, busy, onAction, onOpen, projectFor }: RepoControls & {
  onOpen(tree: GitWorktree): void;
  projectFor(tree: GitWorktree): string | undefined;
}) {
  const [mode, setMode] = useState<"create" | "existing">("create");
  const [branch, setBranch] = useState("");
  const [existing, setExisting] = useState("");
  const [base, setBase] = useState("HEAD");
  const [path, setPath] = useState("");
  const [opening, setOpening] = useState(false);
  const [pickError, setPickError] = useState("");
  const available = repo.branches.filter((item) => !item.remote && !repo.worktrees.some((tree) => tree.branch === item.name));
  const provided = mode === "create" ? branch.trim() : existing;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!path.trim() || !provided || busy) return;
    const action: WorkbenchGitAction = mode === "create" ? { kind: "createWorktree", path: path.trim(), branch: provided, base }
      : { kind: "addWorktree", path: path.trim(), branch: provided };
    void onAction(action).then((performed) => {
      if (!performed) return;
      setBranch("");
      setExisting("");
      setPath("");
    });
  };

  async function pickParent() {
    if (!window.amo?.pickDirectory) return;
    setOpening(true);
    setPickError("");
    try {
      const from = repo.root;
      const separator = from.includes("\\") ? "\\" : "/";
      const parent = await window.amo.pickDirectory(from);
      if (parent) setPath(provided
        ? parent.replace(/[\\/]+$/, "") + separator + provided.replace(/[\\/:*?"<>|]+/g, "-")
        : parent);
    } catch (error) {
      setPickError(error instanceof Error ? error.message : String(error));
    } finally {
      setOpening(false);
    }
  }

  return (
    <section className="wbg-worktrees" aria-label="Git 工作树">
      <div className="wbg-section-head"><strong>工作树</strong><span>{repo.worktrees.length}</span></div>
      <ul className="wbg-worktree-list">
        {repo.worktrees.map((tree) => {
          const project = projectFor(tree);
          const stale = tree.prunable || tree.bare;
          const current = tree.path === repo.root;
          return <li key={tree.path} className="wbg-tree-row">
            <div className="wbg-tree-info">
              <strong>{tree.branch ?? (tree.bare ? "裸仓库" : "分离的 HEAD")}</strong>
              {current && <small>当前</small>}
              {tree.main && <small>主工作树</small>}
              {tree.locked && <small>已锁定</small>}
              {tree.prunable && <small>路径失效</small>}
              <code title={tree.path}>{tree.path}</code>
            </div>
            {!current && <button type="button" className="wbg-compact" disabled={busy || stale} onClick={() => onOpen(tree)}>{project ? "打开项目" : "登记为项目"}</button>}
            {!current && !tree.main && <button type="button" className="wbg-compact wbg-danger" disabled={busy || stale || tree.locked || !!project} title={project ? "先归档此工作树关联的 AMO 项目" : "保留分支，移除此工作树"} onClick={() => void onAction({ kind: "removeWorktree", path: tree.path })}>移除</button>}
          </li>;
        })}
      </ul>
      <form className="wbg-tree-create" onSubmit={submit}>
        <div className="wbg-segments" role="group" aria-label="工作树创建方式">
          <button type="button" aria-pressed={mode === "create"} onClick={() => setMode("create")}>新分支</button>
          <button type="button" aria-pressed={mode === "existing"} onClick={() => setMode("existing")}>已有分支</button>
        </div>
        {mode === "create" ? <>
          <label className="wbg-field"><span>新分支</span><input className="field" value={branch} onChange={(event) => setBranch(event.currentTarget.value)} placeholder="feature/我的改动" required /></label>
          <label className="wbg-field"><span>起点</span><select className="field" value={base} onChange={(event) => setBase(event.currentTarget.value)}>
            <option value="HEAD">当前提交</option>{repo.branches.map((item) => <option key={item.ref} value={item.ref}>{item.name}</option>)}
          </select></label>
        </> : <label className="wbg-field"><span>本地分支</span><select className="field" value={existing} onChange={(event) => setExisting(event.currentTarget.value)} required>
          <option value="">选择未检出的本地分支</option>{available.map((item) => <option key={item.ref} value={item.name}>{item.name}</option>)}
        </select></label>}
        <label className="wbg-field"><span>工作树路径</span><input className="field" value={path} onChange={(event) => setPath(event.currentTarget.value)} placeholder="输入绝对路径" required /></label>
        {pickError && <div role="alert" className="wbg-error">{pickError}</div>}
        <div className="wbg-command-row">
          {window.amo?.pickDirectory && <button type="button" className="wbg-button" disabled={busy || opening} onClick={() => void pickParent()}>选择目录</button>}
          <button type="submit" className="wbg-button" disabled={busy || opening || !path.trim() || !provided || (mode === "create" && !repo.head)}>创建工作树</button>
        </div>
      </form>
    </section>
  );
}
