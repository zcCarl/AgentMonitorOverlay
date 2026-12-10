import type { ProfileChoices, Session } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";

/** session_start's permission levels, as each runtime's own permission option. */
export const PERMISSION_LEVELS = ["read-only", "write", "full"] as const;
export type PermissionLevel = (typeof PERMISSION_LEVELS)[number];
type PeerRuntime = Exclude<Session["runtime"], "remote">;
export const PERMISSIONS: Record<PeerRuntime, Record<PermissionLevel, string>> = {
  codex: { "read-only": "read-only", write: "workspace-write", full: "full-auto" },
  // write = 帮我审批 (10-29): 自动接受编辑 asked about every command, read-only ones too — narrower than the caller's
  // 帮我审批 and than Codex's and DSH's write, which run commands in their folder without asking.
  claude: { "read-only": "plan", write: "auto", full: "bypassPermissions" },
  dsh: { "read-only": "read-only", write: "workspace-write", full: "full-access" },
  antigravity: { "read-only": "read-only", write: "approval-required", full: "full-access" },
};
/** Each runtime's permission options, narrowest first (for 「不比开它的会话宽」 on the same CLI). */
const PERMISSION_ORDER: Record<PeerRuntime, string[]> = {
  codex: ["read-only", "ask", "workspace-write", "auto-review", "on-request", "full-auto"],
  claude: ["plan", "default", "acceptEdits", "auto", "bypassPermissions"],
  dsh: ["read-only", "workspace-write", "full-access"],
  antigravity: ["read-only", "plan", "approval-required", "auto-accept-edits", "auto", "full-access"],
};

export function isPeerRuntime(runtime: string): runtime is PeerRuntime {
  return runtime in PERMISSIONS;
}

/** The level a permission amounts to across CLIs: 0 read-only, 1 write (anything between), 2 full. */
function permissionLevel(runtime: PeerRuntime, permission: string): number {
  return permission === PERMISSIONS[runtime]["read-only"] || (runtime === "antigravity" && permission === "plan") ? 0 : permission === PERMISSIONS[runtime].full ? 2 : 1;
}

/** Whether `permission` (of `runtime`) lets a session do more than the caller's: by order on the same CLI, by level across. */
export function widerPermission(runtime: PeerRuntime, permission: string, callerRuntime: PeerRuntime, callerPermission: string): boolean {
  if (runtime === callerRuntime) {
    const order = PERMISSION_ORDER[runtime];
    const [a, b] = [order.indexOf(permission), order.indexOf(callerPermission)];
    if (a >= 0 && b >= 0) return a > b;
  }
  return permissionLevel(runtime, permission) > permissionLevel(callerRuntime, callerPermission);
}

/** 开会话's permission for a session of `runtime` (see SessionService.peerPermission); undefined = the model's default. */
export function peerPermission(caller: { runtime: PeerRuntime; permission: string } | null, runtime: PeerRuntime, level: PermissionLevel | null, choices: Pick<ProfileChoices, "permissions" | "defaultPermission"> | null): string | undefined {
  const usable = (id: string) => !choices || choices.permissions.some((p) => p.id === id && !p.unavailable);
  const forLevel = (l: PermissionLevel) => {
    const id = PERMISSIONS[runtime][l];
    // 帮我审批 needs Anthropic's classifier: a Claude Code session on another endpoint (GLM…) gets 自动接受编辑.
    return usable(id) ? id : runtime === "claude" && l === "write" ? "acceptEdits" : id;
  };
  if (level) {
    const permission = forLevel(level);
    if (caller && widerPermission(runtime, permission, caller.runtime, caller.permission)) {
      const allowed = PERMISSION_LEVELS.filter((l) => !widerPermission(runtime, forLevel(l), caller.runtime, caller.permission));
      throw new HostError("bad_request", `你自己的权限是 ${caller.permission}，开的会话不能比你宽：permission ${allowed.length ? `用 ${allowed.join(" 或 ")}，或者` : ""}不填（沿用你的）`);
    }
    return permission;
  }
  if (!caller) return undefined;
  if (caller.runtime === runtime) return caller.permission;
  const fallback = choices?.defaultPermission;
  if (!fallback || !widerPermission(runtime, fallback, caller.runtime, caller.permission)) return undefined;
  return forLevel(PERMISSION_LEVELS[permissionLevel(caller.runtime, caller.permission)]!);
}
