import { mkdtemp, open, rm, rmdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { StringDecoder } from "node:string_decoder";

const AUTHENTICATED = /^(?:Authenticated to .+ using "[^"]+"\.|debug1: mux_client_request_session: master session id:)/;
const USEFUL = /^(?:ssh:|Warning:|WARNING:|Permission denied|Host key verification failed|kex_exchange_identification|Connection (?:closed|reset|to)|REMOTE HOST IDENTIFICATION|Offending .* key)/i;

/** Read status from OpenSSH's local debug log. Remote terminal output cannot impersonate the connection status. */
export class SshStatus {
  readonly path: string;
  private position = 0;
  private pending = "";
  private authenticated = false;
  private readonly decoder = new StringDecoder("utf8");
  private readonly messages: string[] = [];
  private reading: Promise<void> | undefined;
  private finishing: Promise<string[]> | undefined;

  static async create(onConnected: () => void): Promise<SshStatus> {
    return new SshStatus(await mkdtemp(join(tmpdir(), "amo-ssh-")), onConnected);
  }

  private constructor(private readonly directory: string, private readonly onConnected: () => void) {
    this.path = join(directory, "openssh.log");
  }

  read(): Promise<void> {
    if (this.finishing) return this.finishing.then(() => undefined);
    if (this.reading) return this.reading;
    this.reading = this.readLines().finally(() => { this.reading = undefined; });
    return this.reading;
  }

  finish(): Promise<string[]> {
    if (this.finishing) return this.finishing;
    this.finishing = (async () => {
      await this.reading?.catch(() => undefined);
      await this.readLines().catch(() => undefined);
      this.line(this.pending + this.decoder.end());
      await rm(this.path, { force: true }).catch(() => undefined);
      await rmdir(this.directory).catch(() => undefined);
      return this.messages;
    })();
    return this.finishing;
  }

  private async readLines(): Promise<void> {
    const file = await open(this.path, "r").catch(() => null);
    if (!file) return;
    try {
      const buffer = Buffer.allocUnsafe(64 * 1024);
      const { bytesRead } = await file.read(buffer, 0, buffer.length, this.position);
      if (!bytesRead) return;
      this.position += bytesRead;
      const lines = (this.pending + this.decoder.write(buffer.subarray(0, bytesRead))).split("\n");
      this.pending = (lines.pop() ?? "").slice(-8192);
      for (const line of lines) this.line(line);
    } finally {
      await file.close();
    }
  }

  private line(raw: string): void {
    const line = raw.trim().replace(/[\u0000-\u001f\u007f-\u009f]/g, "");
    if (!this.authenticated && AUTHENTICATED.test(line)) {
      this.authenticated = true;
      this.onConnected();
    } else if (USEFUL.test(line)) {
      this.messages.push(line.slice(0, 768));
      if (this.messages.length > 8) this.messages.shift();
    }
  }
}
