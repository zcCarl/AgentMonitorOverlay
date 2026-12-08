import type { IssueImport, IssueProvider, IssueQuery } from "./contracts.js";

export const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const POSITIVE_ID = /^[1-9][0-9]{0,19}$/;
const REPOSITORY = /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i;

export function githubRepo(value: unknown): string {
  if (typeof value !== "string" || !REPOSITORY.test(value.trim()) || /\/\.{1,2}$/.test(value.trim())) throw new Error("请输入 GitHub 仓库，格式为 所有者/仓库名。");
  return value.trim();
}

export function linearId(value: unknown, label: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error("请选择有效的 Linear " + label + "。");
  return value.toLowerCase();
}

export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

export function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

export function issuerText(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\u0000/g, "").trim().slice(0, max) : "";
}

export function pageCursor(input: unknown): string | undefined {
  if (input === undefined || input === null || input === "") return undefined;
  if (typeof input !== "string" || input.length > 2048 || /[\u0000-\u0020\u007f]/.test(input)) throw new Error("下一页游标无效，请重新搜索。");
  return input;
}

function providerOf(raw: unknown): IssueProvider {
  if (raw !== "github" && raw !== "linear") throw new Error("不支持这个事项来源。");
  return raw;
}

function scopeOf(provider: IssueProvider, scope: unknown): string {
  return provider === "github" ? githubRepo(scope) : linearId(scope, "团队");
}

export function parseQuery(input: unknown): IssueQuery {
  const raw = record(input);
  const provider = providerOf(raw.provider);
  const scope = scopeOf(provider, raw.scope);
  const state = raw.state ?? "open";
  if (state !== "open" && state !== "closed" && state !== "all") throw new Error("事项状态无效。");
  if (raw.query !== undefined && (typeof raw.query !== "string" || raw.query.length > 120 || /[\x00-\x1f]/.test(raw.query))) throw new Error("搜索词不超过 120 个字符。");
  return { provider, scope, state, query: raw.query?.trim() || undefined, cursor: pageCursor(raw.cursor) };
}

export function parseImport(input: unknown): IssueImport {
  const raw = record(input);
  const provider = providerOf(raw.provider);
  const scope = scopeOf(provider, raw.scope);
  const id = raw.id;
  if (typeof id !== "string" || (provider === "github" ? !POSITIVE_ID.test(id) : !UUID.test(id))) throw new Error("这个事项的编号无效。");
  if (typeof raw.workspaceId !== "string" || !/^ws-[a-z0-9_-]{1,130}$/i.test(raw.workspaceId)) throw new Error("请选择要导入到的 AMO 项目。");
  return { provider, scope, id, workspaceId: raw.workspaceId };
}
