import { randomUUID } from "node:crypto";
import type { ModelProfile } from "@amo-studio/protocol";
import { BindingResumeUnavailableError, type PrepareBindingInput, type PrepareBindingResult } from "../runtime.js";
import { claudeEnv, type ClaudeHome } from "./claude-env.js";
import type { ClaudeRuntimeOptions } from "./options.js";
import { hasTranscript } from "./transcripts.js";

export function claudeNamespaceFingerprint(profile: ModelProfile, home: ClaudeHome, options: ClaudeRuntimeOptions, account: string): string {
  claudeEnv(profile, options.providers, options.credentials, home, options.baseEnv);
  return `claude:${profile.id}:home:${home.dir}:account:${home.login === "local" ? account : profile.credentialId ?? profile.provider}`;
}

/** Allocate a native identity; the handoff coordinator activates the existing logical session later. */
export function prepareClaudeBinding(input: PrepareBindingInput, profile: ModelProfile, home: ClaudeHome, options: ClaudeRuntimeOptions, account: string): PrepareBindingResult {
  const namespaceFingerprint = claudeNamespaceFingerprint(profile, home, options, account);
  if (input.resumeRef && !hasTranscript(input.resumeRef, home)) throw new BindingResumeUnavailableError(`Claude transcript ${input.resumeRef} is missing`);
  const previous = input.resumeRef ? options.store.findItems(input.sessionId, "turn", {}, { newest: true }).find(it => it.type === "turn" && it.bindingId === input.bindingId && it.runtime === "claude") : undefined;
  const usage = previous?.type === "turn" ? previous.usage : undefined;
  return { runtimeRef: input.resumeRef ?? randomUUID(), resumed: Boolean(input.resumeRef), namespaceFingerprint, ...(usage?.contextWindow !== undefined ? { contextWindow: usage.contextWindow } : {}), ...(usage?.context !== undefined ? { nativeUsedTokens: usage.context } : {}) };
}
