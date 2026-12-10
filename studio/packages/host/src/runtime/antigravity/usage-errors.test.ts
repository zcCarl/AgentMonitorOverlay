import { expect, it } from "vitest";
import { usageFailure, usageOutputNote } from "./usage-errors.js";
it("reports account verification without exposing CLI output or verification links", () => {
  const note = usageFailure({ stderr: "Your account is not eligible. Verify your account in your browser https://secret.example/token" });
  expect(note).toContain("验证");
  expect(note).not.toContain("secret");
  expect(usageFailure({ killed: true })).toContain("超时");
  expect(usageFailure({ stderr: "please sign in" })).toContain("重新连接");
});
it("distinguishes malformed and failed output from an empty successful quota", () => {
  expect(usageOutputNote("bad")).toContain("格式");
  expect(usageOutputNote('{"status":"ERROR","message":"verify your account"}')).toContain("验证");
  expect(usageOutputNote('{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[]}}}')).toBeNull();
});
