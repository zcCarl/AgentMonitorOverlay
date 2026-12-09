import type { AntigravityAccountInput } from "@amo-studio/protocol";
import { HostError } from "../../core/shared.js";
import { obj, route, str, type Route } from "../../http/route.js";
import type { HostService } from "../../service.js";

const authMethods = ["oauth-personal", "oauth-business", "gemini-api-key", "agent-platform"] as const;

function accountInput(body: unknown): AntigravityAccountInput {
  const input = obj(body);
  const method = authMethods.find((option) => option === input.method);
  if (!method) throw new HostError("bad_request", "请选择 Antigravity 登录方式");
  const account: AntigravityAccountInput = { label: str(input.label, "账号名称"), method };
  if (input.id !== undefined) account.id = str(input.id, "账号编号");
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== "boolean") throw new HostError("bad_request", "账号启用状态无效");
    account.enabled = input.enabled;
  }
  for (const key of ["binaryPath", "project", "location", "apiKey"] as const) {
    const value = input[key];
    if (value !== undefined) account[key] = value === null ? null : str(value, key);
  }
  return account;
}

export function antigravityRoutes(service: HostService): Route[] {
  const provider = service.antigravity;
  return [
    route("GET /api/antigravity", () => provider.status()),
    route("POST /api/antigravity/check", () => provider.status(true)),
    route("POST /api/antigravity/install", () => provider.install()),
    route("POST /api/antigravity/install/cancel", () => provider.cancelInstall()),
    route("POST /api/antigravity/remove", () => provider.remove()),
    route("PUT /api/antigravity/accounts", ({ body }) => provider.save(accountInput(body))),
    route("DELETE /api/antigravity/accounts/:id", ({ params }) => provider.delete(params.id)),
    route("POST /api/antigravity/accounts/:id/login", ({ params }) => provider.startLogin(params.id)),
    route("POST /api/antigravity/accounts/:id/login/complete", ({ params, body }) => provider.finishLogin(params.id, str(obj(body).id, "登录编号"), str(obj(body).code, "验证码"))),
    route("POST /api/antigravity/accounts/:id/login/cancel", ({ params, body }) => provider.cancelLogin(params.id, str(obj(body).id, "登录编号"))),
    route("POST /api/antigravity/accounts/:id/logout", ({ params }) => provider.signOut(params.id)),
    route("POST /api/antigravity/accounts/:id/refresh", ({ params }) => provider.refresh(params.id)),
  ];
}
