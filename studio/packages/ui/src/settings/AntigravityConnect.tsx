import { useState } from "react";
import { X } from "lucide-react";
import type { ModelProfile } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { AntigravityIcon } from "../chat/AntigravityIcon.js";
import { Modal } from "../lib/Modal.js";
import { AntigravityPage } from "./AntigravityPage.js";
import { useSettings } from "./useSettings.js";

/** Connect an account without losing the draft or settings the person was working on. */
export function AntigravityConnect({ link, profiles }: { link: HostLink; profiles: readonly ModelProfile[] }) {
  const [open, setOpen] = useState(false);
  const ready = profiles.some((p) => p.runtime === "antigravity" && !p.unavailable);
  return (
    <>
      {!ready && <button type="button" className="btn-ghost small inline-flex items-center gap-1.5 self-start" onClick={() => setOpen(true)}><AntigravityIcon small />连接 Antigravity</button>}
      {open && <ConnectDialog link={link} profiles={profiles} onClose={() => setOpen(false)} />}
    </>
  );
}

function ConnectDialog({ link, profiles, onClose }: { link: HostLink; profiles: readonly ModelProfile[]; onClose(): void }) {
  const settings = useSettings(link);
  return (
    <Modal portal label="连接 Antigravity" backdropClassName="confirm-backdrop" className="w-[min(550px,calc(100vw-32px))] max-h-[calc(100dvh-48px)] overflow-y-auto" onClose={onClose}>
      <div className="modal-head">
        <span className="modal-title">连接 Antigravity</span>
        <button type="button" className="modal-x ml-auto" aria-label="关闭" onClick={onClose}><X aria-hidden="true" /></button>
      </div>
      <div onSubmit={(event) => event.stopPropagation()} onKeyDown={(event) => { if (event.key === "Enter") event.stopPropagation(); }}>
        <AntigravityPage link={link} settings={settings} profiles={profiles} />
      </div>
    </Modal>
  );
}
