import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { join } from "node:path";
import { createInterface } from "node:readline";

// A single broker owns the Windows job handles. A Bash worker is attached before it reads a command.
// A job covers grandchildren even after the intermediate shell exits. Closing the broker's stdin
// (including when the Host dies) closes every job and its remaining processes.
const BROKER = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class AmoShellJobs {
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits {
        public long PerProcess, PerJob;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcesses;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits {
        public BasicLimits Basic;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs, IntPtr name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int info, ref ExtendedLimits limits, uint length);
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr handle);
    public static int Attach(int pid, out IntPtr job) {
        job = CreateJobObject(IntPtr.Zero, IntPtr.Zero);
        if (job == IntPtr.Zero) return Marshal.GetLastWin32Error();
        var limits = new ExtendedLimits();
        limits.Basic.Flags = 0x2000;
        if (!SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits))) return Marshal.GetLastWin32Error();
        IntPtr process = OpenProcess(0x0101, false, pid);
        if (process == IntPtr.Zero) return Marshal.GetLastWin32Error();
        try { return AssignProcessToJobObject(job, process) ? 0 : Marshal.GetLastWin32Error(); }
        finally { CloseHandle(process); }
    }
}
'@
$jobs = @{}
while ($line = [Console]::ReadLine()) {
    if ($line -eq 'P') {
        [Console]::WriteLine(0)
        continue
    }
    if ($line -notmatch '^([AK]) (\d+)$') { break }
    $key = $Matches[2]
    $errorCode = 0
    if ($Matches[1] -eq 'A') {
        $job = [IntPtr]::Zero
        $errorCode = [AmoShellJobs]::Attach([int]$key, [ref]$job)
        if ($errorCode -eq 0) { $jobs[$key] = $job }
        elseif ($job -ne [IntPtr]::Zero) { [void][AmoShellJobs]::CloseHandle($job) }
    } elseif ($jobs.ContainsKey($key)) {
        [void][AmoShellJobs]::CloseHandle($jobs[$key])
        $jobs.Remove($key)
    }
    [Console]::WriteLine($errorCode)
}
foreach ($job in $jobs.Values) { [void][AmoShellJobs]::CloseHandle($job) }
`;

type Reply = (error: number | null) => void;

export class WindowsJobs {
  private child?: ChildProcessWithoutNullStreams;
  private readonly pending: Reply[] = [];

  prewarm(): void {
    if (!this.child) void this.ask("P");
  }

  async attach(pid: number): Promise<void> {
    const code = await this.ask(`A ${pid}`);
    if (code !== 0) throw new Error(code === null ? "Windows 进程清理服务未能启动" : `无法为命令建立 Windows Job Object（Win32 ${code}）`);
  }

  async kill(pid: number): Promise<void> {
    if (this.child) await this.ask(`K ${pid}`);
  }

  close(): void {
    this.child?.stdin.end();
  }

  private ask(request: string): Promise<number | null> {
    const child = this.child ?? this.start();
    return new Promise((resolve) => {
      const timeout = setTimeout(() => {
        child.kill();
        this.lost(child);
      }, 15_000);
      this.pending.push((code) => {
        clearTimeout(timeout);
        resolve(code);
      });
      child.stdin.write(`${request}\n`);
    });
  }

  private start(): ChildProcessWithoutNullStreams {
    const powershell = join(process.env.SystemRoot ?? "C:/Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    const child = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", Buffer.from(BROKER, "utf16le").toString("base64")], { windowsHide: true });
    this.child = child;
    child.stderr.resume();
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (this.child === child) this.pending.shift()?.(/^\d+$/.test(line) ? Number(line) : null);
    });
    child.stdin.on("error", () => this.lost(child));
    child.on("error", () => this.lost(child));
    child.on("exit", () => this.lost(child));
    return child;
  }

  private lost(child: ChildProcessWithoutNullStreams): void {
    if (this.child !== child) return;
    this.child = undefined;
    for (const reply of this.pending.splice(0)) reply(null);
  }
}
