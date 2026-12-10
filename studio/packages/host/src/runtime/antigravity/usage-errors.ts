const signIn = "请在设置 → 模型 → Antigravity 中重新连接这个 Google 账号，再查看额度";
export const usageUpdate = "请将 Antigravity CLI 更新到 1.5.22 或更新版本后查看额度";

/** CLI output may contain private verification links and tokens: only return fixed messages. */
export function usageFailure(error: { stdout?: string; stderr?: string; killed?: boolean; code?: unknown }): string {
  const output = `${error.stderr ?? ""}\n${error.stdout ?? ""}`;
  if (/verify your account|account verification/i.test(output)) return "Google 要求验证此账号。请在 Google 网页完成账号验证，然后刷新额度。如需重新登录，入口在设置 → 模型 → Antigravity；重新登录不代表已通过验证。";
  if (/not eligible/i.test(output)) return "Google 表示此账号暂不符合使用条件，请在 Google 页面检查账号资格后再刷新额度。";
  if (/please sign in|invalid_grant|invalid_token|unauthorized|\b401\b/i.test(output)) return signIn;
  if (/unexpected argument ["']usage["']/i.test(output)) return usageUpdate;
  if (error.killed || /timed? ?out|ETIMEDOUT/i.test(output)) return "Google 额度查询超时，请稍后刷新。";
  if (/\b429\b|rate.?limit/i.test(output)) return "Google 暂时限制了查询频率，请稍后刷新。";
  if (/fetch|network|ENOTFOUND|ECONN|connection|certificate|TLS/i.test(output)) return "无法连接 Google 额度服务，请检查网络后刷新。";
  return "Google 额度查询失败，请稍后刷新；若持续失败，请检查账号连接和 Antigravity CLI。";
}

/** A successful process can still return a failed command or an incompatible payload. */
export function usageOutputNote(stdout: string): string | null {
  let value;
  try { value = JSON.parse(stdout); } catch { return "Google 额度返回格式异常，请检查 Antigravity CLI 版本后重试。"; }
  if (value?.status !== "SUCCESS") return usageFailure({ stdout });
  if (value.command?.name !== "usage" || !Array.isArray(value.command?.data?.groups)) return "Google 额度返回格式异常，请检查 Antigravity CLI 版本后重试。";
  return null;
}
