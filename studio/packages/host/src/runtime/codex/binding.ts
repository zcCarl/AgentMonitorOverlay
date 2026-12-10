import { createHash } from "node:crypto";
import type { ModelProfile, codex } from "@amo-studio/protocol";
import type { Store } from "../../store/store.js";
import { BindingResumeUnavailableError, type PrepareBindingInput, type PrepareBindingResult } from "../runtime.js";
import type { McpIdentities } from "../../mcp/identity.js";
import type { CodexServerHandle } from "./server-manager.js";
import { RpcError } from "./rpc-client.js";

type Applied = { model?: string; effort?: string };
interface BindingParts {
  store: Store;
  profile: ModelProfile;
  handle: CodexServerHandle;
  identities?: McpIdentities;
  permissions: Partial<codex.v2.ThreadStartParams>;
  threadParams(profile: ModelProfile, token: string | undefined): Partial<codex.v2.ThreadStartParams>;
  prepared(applied: Applied, ref: string, token: string | undefined): void;
  namespaceFingerprint?: string;
}

/** Only an explicit server diagnosis of a native record permits a fresh-thread fallback. */
export function unavailableResume(error: unknown): boolean {
  if (!(error instanceof RpcError) || error.method !== "thread/resume") return false;
  const message = error.message;
  if (/unauthori[sz]ed|forbidden|authenticat|quota|rate.?limit|timed? ?out|connection|network|ECONN|HTTP\s*[45]\d\d/i.test(message)) return false;
  return /no rollout found|(?:thread|rollout|session).*(?:not found|does not exist|cannot be found|corrupt|invalid record)|(?:corrupt|malformed|invalid json).*?(?:thread|rollout)|(?:thread|rollout).*archived.*(?:cannot|can't|unable|not resum)|cannot resume.*archived/i.test(message);
}

export async function prepareCodexBinding(input: PrepareBindingInput, parts: BindingParts): Promise<PrepareBindingResult> {
  const { profile, handle, identities } = parts;
  const token = identities?.issue({ runtime: "codex", permission: input.options.permission });
  try {
    const base = parts.threadParams(profile, token);
    const params = { cwd: input.workspace.path, ...parts.permissions, ...base, config: { ...base.config, ...(input.options.effort ? { model_reasoning_effort: input.options.effort } : {}) }, ...(input.options.model ? { model: input.options.model } : {}) };
    let response: codex.v2.ThreadStartResponse | codex.v2.ThreadResumeResponse;
    if (input.resumeRef) {
      try {
        response = await handle.client.request("thread/resume", { ...params, threadId: input.resumeRef, excludeTurns: true });
      } catch (error) {
        if (unavailableResume(error)) throw new BindingResumeUnavailableError(error instanceof Error ? error.message : String(error));
        throw error;
      }
    } else response = await handle.client.request("thread/start", params);
    const account = profile.provider === null ? (await handle.client.request("account/read", { refreshToken: false }) as { account?: unknown }).account : { provider: profile.provider, credentialId: profile.credentialId ?? null };
    const accountKey = createHash("sha256").update(JSON.stringify(account ?? null)).digest("hex").slice(0, 24);
    const usage = response.thread as unknown as { tokenUsage?: { modelContextWindow?: number; last?: { totalTokens?: number } } };
    const lastTurn = input.resumeRef ? parts.store.findItems(input.sessionId, "turn", {}, { newest: true }).find(it => it.type === "turn" && it.profileId === input.profileId && it.runtime === "codex" && it.bindingId === input.bindingId) : undefined;
    const contextWindow = usage.tokenUsage?.modelContextWindow ?? (lastTurn?.type === "turn" ? lastTurn.usage?.contextWindow : undefined);
    const nativeUsedTokens = usage.tokenUsage?.last?.totalTokens ?? (lastTurn?.type === "turn" ? lastTurn.usage?.context : undefined);
    parts.prepared({ model: response.model, ...(response.reasoningEffort ? { effort: response.reasoningEffort } : {}) }, response.thread.id, token);
    return { runtimeRef: response.thread.id, resumed: Boolean(input.resumeRef), namespaceFingerprint: parts.namespaceFingerprint ?? `codex:${profile.id}:account:${accountKey}`, ...(contextWindow !== undefined ? { contextWindow } : {}), ...(nativeUsedTokens !== undefined ? { nativeUsedTokens } : {}) };
  } catch (error) {
    identities?.discard(token);
    throw error;
  }
}
