import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { existsSync } from "node:fs";
import { win32 } from "node:path";
import { createInterface } from "node:readline";
import type { DictationRecognizer } from "./protocol.js";
import type { DictationBackend, DictationRecording, WorkerEvent } from "./sessions.js";
import { listSpeechScript, recordSpeechScript } from "./windows-scripts.js";

type SpeechError = "permission" | "device" | "language" | "engine";
type Message =
  | { type: "locale"; id: string; locale: string; name: string }
  | { type: "ready" }
  | { type: "partial" | "final"; text: string }
  | { type: "error"; code: SpeechError };

const ERRORS: Record<SpeechError, string> = {
  permission: "Windows 未允许使用麦克风。请在设置的「隐私和安全性 → 麦克风」中允许桌面应用访问后重试。",
  device: "无法打开默认麦克风。请检查 Windows 声音设置中的输入设备和麦克风权限。",
  language: "所选语音识别语言已不可用。请检查 Windows 语言设置。",
  engine: "本机语音识别无法运行。请检查 Windows 语音语言包和麦克风。",
};
const LIST_TIMEOUT = 10_000;
const START_TIMEOUT = 15_000;
const STOP_TIMEOUT = 7500;

function decode(base64: string | undefined): string | null {
  if (base64 === undefined || !/^[a-z0-9+/]*={0,2}$/i.test(base64) || base64.length % 4 !== 0) return null;
  return Buffer.from(base64, "base64").toString("utf8");
}

export function parseWorkerLine(line: string): Message | null {
  if (!line.startsWith("AMO_DICTATION\t") || line.length > 20_000) return null;
  const [, kind, value, locale, encoded] = line.split("\t");
  if (kind === "ready") return { type: "ready" };
  if (kind === "partial" || kind === "final") {
    const text = decode(value);
    return text === null ? null : { type: kind, text };
  }
  if (kind === "locale" && value && /^[\w.:\-]{1,100}$/.test(value) && locale && /^[\w-]{1,32}$/.test(locale)) {
    const name = decode(encoded);
    if (name) return { type: "locale", id: value, locale, name: name.slice(0, 120) };
  }
  if (kind === "error" && value && Object.hasOwn(ERRORS, value)) return { type: "error", code: value as SpeechError };
  return null;
}

function run(script: string, recognizerId?: string): ChildProcessWithoutNullStreams {
  if (process.platform !== "win32") throw new Error("本机听写需要 Windows 桌面版 AMO Studio。");
  const powershell = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  if (!existsSync(powershell)) throw new Error("未找到用于本机听写的 Windows PowerShell。");
  const child = spawn(powershell, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    env: { ...process.env, AMO_DICTATION_RECOGNIZER: recognizerId ?? "" },
    stdio: "pipe",
  });
  child.stderr.resume();
  child.stdin.on("error", () => undefined);
  return child;
}

function speechOptions(): Promise<DictationRecognizer[]> {
  return new Promise((resolve, reject) => {
    const child = run(listSpeechScript);
    const locales = new Map<string, DictationRecognizer>();
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const timeout = setTimeout(() => {
      child.kill();
      reject(new Error("读取 Windows 语音语言超时。"));
    }, LIST_TIMEOUT);
    lines.on("line", (line) => {
      const message = parseWorkerLine(line);
      if (message?.type === "locale" && locales.size < 100) {
        const { id, name, locale } = message;
        locales.set(id, { id, locale, name });
      }
    });
    child.once("error", () => {
      clearTimeout(timeout);
      reject(new Error("无法打开 Windows 语音识别。"));
    });
    child.once("close", (code) => {
      clearTimeout(timeout);
      if (code === 0) resolve([...locales.values()]);
      else reject(new Error("无法读取 Windows 语音识别语言。请检查本机语音组件。"));
    });
    child.stdin.end();
  });
}

function recording(recognizerId: string, emit: (event: WorkerEvent) => void): DictationRecording {
  const child = run(recordSpeechScript, recognizerId);
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  let started = false;
  let ended = false;
  let stopping = false;
  let stopTimeout: ReturnType<typeof setTimeout> | undefined;
  let requestStop: () => void = () => undefined;
  let requestCancel: () => void = () => undefined;
  const ready = new Promise<void>((resolve, reject) => {
    const clear = () => {
      clearTimeout(startTimeout);
      clearTimeout(stopTimeout);
    };
    const fail = (message: string) => {
      if (ended) return;
      ended = true;
      clear();
      child.kill();
      if (started) emit({ type: "error", error: message });
      else reject(new Error(message));
    };
    const startTimeout = setTimeout(() => fail("麦克风启动超时。请检查输入设备和 Windows 权限。"), START_TIMEOUT);
    lines.on("line", (line) => {
      if (ended) return;
      const message = parseWorkerLine(line);
      if (message?.type === "error") {
        fail(ERRORS[message.code]);
      } else if (message?.type === "ready") {
        started = true;
        clearTimeout(startTimeout);
        resolve();
      } else if (message?.type === "partial") {
        emit(message);
      } else if (message?.type === "final") {
        ended = true;
        clear();
        emit(message);
      }
    });
    child.once("error", () => fail("无法启动本机语音识别。"));
    child.once("close", () => {
      clear();
      if (!ended) fail("本机语音识别已中断，请检查麦克风后重试。");
      else if (!started) reject(new Error("听写已取消。"));
    });
    requestStop = () => {
      if (stopping || ended) return;
      stopping = true;
      child.stdin.write("stop\n");
      stopTimeout = setTimeout(() => fail("结束听写超时。麦克风已关闭。"), STOP_TIMEOUT);
    };
    requestCancel = () => {
      if (ended) return;
      ended = true;
      clear();
      child.kill();
      if (!started) reject(new Error("听写已取消。"));
    };
  });

  return { ready, stop: () => requestStop(), cancel: () => requestCancel() };
}

export const windowsDictation: DictationBackend = { list: speechOptions, record: recording };
