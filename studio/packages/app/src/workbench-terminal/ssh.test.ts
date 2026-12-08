import { describe, expect, it } from "vitest";
import { parseSshTarget, sshArguments } from "./ssh.js";

describe("SSH terminal target", () => {
  it("passes a configured alias without overriding its user or port", () => {
    expect(sshArguments(parseSshTarget({ host: "team-development" }))).toEqual(["-t", "-o", "ForkAfterAuthentication=no", "--", "team-development"]);
  });

  it("passes endpoint fields as separate OpenSSH arguments", () => {
    expect(sshArguments(parseSshTarget({ host: "[2001:db8::1]", user: "qa-user", port: 2222 }))).toEqual([
      "-t", "-o", "ForkAfterAuthentication=no", "-l", "qa-user", "-p", "2222", "--", "2001:db8::1",
    ]);
  });

  it.each([
    { host: "-oProxyCommand=sh" },
    { host: "server command" },
    { host: "user@server" },
    { host: "server", user: "invalid\nname" },
    { host: "server", port: 65536 },
    { host: "server", command: "whoami" },
    { host: "server", args: ["-F", "other-config"] },
  ])("rejects invalid addresses or renderer-supplied OpenSSH commands: %j", (target) => {
    expect(() => parseSshTarget(target)).toThrow();
  });
});
