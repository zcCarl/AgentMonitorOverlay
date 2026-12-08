import { appendFile, stat } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { SshStatus } from "./ssh-status.js";

describe("OpenSSH status from the local client log", () => {
  it("distinguishes a TCP connection from authentication and forwards useful failure details", async () => {
    let connected = 0;
    const trace = await SshStatus.create(() => { connected++; });
    try {
      await appendFile(trace.path, "debug1: Connecting to mock-host\n debug1: Connection established.\n");
      await trace.read();
      expect(connected).toBe(0);
      await appendFile(trace.path, "Authenticated to mock-host ([192.0.2.1]:2222) using \"publickey\".\n");
      await trace.read();
      await trace.read();
      expect(connected).toBe(1);
      await appendFile(trace.path, "debug1: irrelevant identity path\nConnection to mock-host closed by remote host.\n");
      expect(await trace.finish()).toEqual(["Connection to mock-host closed by remote host."]);
      await expect(stat(trace.path)).rejects.toThrow();
    } finally {
      await trace.finish();
    }
  });
});
