import { useRef } from "react";
import type { Workspace } from "@amo-studio/protocol";
import { Modal } from "../lib/Modal.js";

export type SshTarget = { host: string; user?: string; port?: number };

export function ConnectSshDialog({ workspaces, workspaceId, onConnect, onClose }: {
  workspaces: readonly Workspace[];
  workspaceId?: string;
  onConnect(target: SshTarget, workspaceId: string): void;
  onClose(): void;
}) {
  const form = useRef<HTMLFormElement>(null);
  return (
    <Modal label="打开 SSH 终端" className="wb-ssh-dialog [width:min(460px,92vw)]" portal boxRef={form}
      onClose={onClose} onSubmit={(event) => {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const host = String(fields.get("host") ?? "").trim();
        const user = String(fields.get("user") ?? "").trim();
        const port = Number(fields.get("port") || 0);
        const directory = String(fields.get("workspace") ?? "");
        if (!host || !directory) return;
        onConnect({ host, ...(user ? { user } : {}), ...(port ? { port } : {}) }, directory);
      }}>
      <header className="modal-head"><h2>打开 SSH 终端</h2></header>
      <div className="wb-ssh-fields grid [grid-template-columns:1fr_1fr] gap-3 [margin-block:10px_16px] [&_label]:grid [&_label]:gap-1.25 [&_label]:min-w-0 [&_label]:[color:var(--text-dim)] [&_label:first-child]:[grid-column:1_/_-1] [&_label:last-child]:[grid-column:1_/_-1] [&_.field]:w-full">
        <label>主机或 SSH 别名<input className="field" name="host" placeholder="例如 dev-server" required maxLength={255} autoFocus /></label>
        <label>用户名<input className="field" name="user" placeholder="使用 SSH 配置" maxLength={80} /></label>
        <label>端口<input className="field" name="port" type="number" min={1} max={65535} placeholder="使用 SSH 配置" /></label>
        <label>本机起始目录<select className="field" name="workspace" defaultValue={workspaceId ?? workspaces[0]?.id} required>
          {workspaces.map((workspace) => <option value={workspace.id} key={workspace.id}>{workspace.name}</option>)}
        </select></label>
      </div>
      <footer className="modal-actions"><button type="button" className="btn-ghost" onClick={onClose}>取消</button><button type="submit" className="btn-primary" disabled={!workspaces.length}>打开终端</button></footer>
    </Modal>
  );
}
