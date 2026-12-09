import { useEffect, useRef, useState } from "react";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal, type ITheme } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import type { HostLink } from "../../host/client.js";
import { workbenchTerminal, type SshTerminalTarget } from "./bridge.js";
import { HostTerminalBridge } from "./HostTerminalBridge.js";

type TerminalStatus =
  | { phase: "idle" | "stopped" }
  | { phase: "starting" }
  | { phase: "running"; cwd: string; connected: boolean }
  | { phase: "exited"; exitCode: number }
  | { phase: "error"; error: string };

/** Whether a computed `rgb(…)` color is a light one. */
function isLight(color: string): boolean {
  const [r = 0, g = 0, b = 0] = (color.match(/[\d.]+/g) ?? []).map(Number);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 140;
}

function themeFor(element: HTMLElement): ITheme {
  const { backgroundColor: background, color: foreground } = getComputedStyle(element);
  // Read from the panel's own background (2026-12-08): with the theme following the system, data-theme and
  // color-scheme do not say light, and the dark palette's pale yellow landed on a white panel.
  const light = isLight(background);
  return {
    background,
    foreground,
    cursor: foreground,
    cursorAccent: background,
    // xterm's default slider is near-black: a thick dark bar on a light panel.
    scrollbarSliderBackground: light ? "#0000001f" : "#ffffff24",
    scrollbarSliderHoverBackground: light ? "#00000033" : "#ffffff38",
    scrollbarSliderActiveBackground: light ? "#00000047" : "#ffffff4d",
    selectionBackground: light ? "#a9c9ec92" : "#809abc68",
    red: light ? "#ae292e" : "#ed8087",
    green: light ? "#286f46" : "#91ca9c",
    yellow: light ? "#805a10" : "#e7bc74",
    blue: light ? "#2b5697" : "#91b2ed",
    magenta: light ? "#784c94" : "#c3a1e0",
    cyan: light ? "#096a77" : "#86c7d2",
    brightBlack: light ? "#66615a" : "#808793",
    // PowerShell paints commands bright yellow and some output white: on a light panel those vanish.
    ...(light ? { brightYellow: "#7a5600", white: "#4d4d4d", brightWhite: "#1f1f1f", brightRed: "#a02227", brightGreen: "#1f6a3e", brightBlue: "#244f8f", brightCyan: "#07606c", brightMagenta: "#6d4288" } : {}),
  };
}

function statusText(status: TerminalStatus, ssh: boolean): string {
  switch (status.phase) {
    case "idle": return "SSH 未连接";
    case "stopped": return "SSH 已断开";
    case "starting": return ssh ? "正在启动 SSH…" : "正在打开终端…";
    case "running": return ssh ? (status.connected ? "SSH 已连接" : "等待 SSH 连接或认证…") : "终端运行中";
    case "exited": return `${ssh ? "SSH" : "终端"}已退出 · ${status.exitCode}`;
    case "error": return status.error;
  }
}

function terminalError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.replace(/^Error invoking remote method '[^']+': Error: /, "") || "终端遇到错误。";
}

export function TerminalPane({ cwd, active = true, hostSession, ssh }: { cwd: string; active?: boolean; hostSession?: { link: HostLink; sessionId: string }; ssh?: SshTerminalTarget }) {
  const viewport = useRef<HTMLDivElement>(null);
  const terminal = useRef<Terminal | null>(null);
  const sshHost = ssh?.host;
  const sshUser = ssh?.user;
  const sshPort = ssh?.port;
  const [enabled, setEnabled] = useState(active && !ssh);
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<TerminalStatus>({ phase: ssh ? "idle" : "starting" });
  const hostUrl = hostSession?.link.url;
  const hostToken = hostSession?.link.token;
  const hostSessionId = hostSession?.sessionId;

  useEffect(() => {
    if (active && !sshHost) setEnabled(true);
  }, [active, sshHost]);

  useEffect(() => {
    const view = viewport.current;
    if (!enabled || !view) return;
    const bridge = hostUrl && hostToken && hostSessionId ? new HostTerminalBridge({ url: hostUrl, token: hostToken }, hostSessionId) : workbenchTerminal();
    if (!bridge) {
      setStatus({ phase: "error", error: "请在桌面版 AMO Studio 中打开内嵌终端。" });
      return;
    }

    setStatus({ phase: "starting" });
    const fit = new FitAddon();
    const term = new Terminal({
      cursorBlink: !matchMedia("(prefers-reduced-motion: reduce)").matches,
      fontFamily: getComputedStyle(view).getPropertyValue("--font-code"),
      fontSize: 13,
      lineHeight: 1.25,
      scrollback: 4000,
      disableStdin: true,
      theme: themeFor(view),
    });
    terminal.current = term;
    term.loadAddon(fit);
    term.open(view);

    const id = crypto.randomUUID();
    let disposed = false;
    let screenOpen = false;
    let running = false;
    let connected = false;
    let finished = false;
    let frame = 0;

    const fail = (error: unknown) => {
      if (disposed || finished) return;
      finished = true;
      running = false;
      term.options.disableStdin = true;
      setStatus({ phase: "error", error: terminalError(error) });
      if (screenOpen) void bridge.close(id).catch(() => undefined);
    };

    const update = () => {
      if (disposed || finished || view.clientWidth < 20 || view.clientHeight < 20) return;
      fit.fit();
      if (screenOpen) return;
      screenOpen = true;
      const size = { cols: term.cols, rows: term.rows };
      void bridge.start({ id, cwd, ...size, ...(sshHost ? { ssh: { host: sshHost, ...(sshUser ? { user: sshUser } : {}), ...(sshPort !== undefined ? { port: sshPort } : {}) } } : {}) }).then((started) => {
        if (disposed || finished) return;
        running = true;
        term.options.disableStdin = false;
        setStatus({ phase: "running", cwd: started.cwd, connected });
        if (size.cols !== term.cols || size.rows !== term.rows) {
          void bridge.resize(id, term.cols, term.rows).catch(fail);
        }
      }, fail);
    };

    const scheduleUpdate = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    const size = new ResizeObserver(scheduleUpdate);
    size.observe(view);
    const appearance = new MutationObserver(() => { term.options.theme = themeFor(view); });
    appearance.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "data-layout", "class", "style"] });
    const appearanceMedia = matchMedia("(prefers-color-scheme: dark)");
    const updateTheme = () => { term.options.theme = themeFor(view); };
    appearanceMedia.addEventListener("change", updateTheme);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const updateMotion = () => { term.options.cursorBlink = !motion.matches; };
    motion.addEventListener("change", updateMotion);

    const unsubscribe = bridge.onEvent((event) => {
      if (disposed || event.id !== id) return;
      if (event.type === "data") {
        term.write(event.data, () => {
          if (!disposed) void bridge.ack(id, event.sequence).catch(fail);
        });
      } else if (event.type === "connected") {
        connected = true;
        setStatus((current) => current.phase === "running" ? { ...current, connected: true } : current);
      } else if (event.type === "error") {
        fail(new Error(event.error));
      } else {
        finished = true;
        running = false;
        term.options.disableStdin = true;
        setStatus({ phase: "exited", exitCode: event.exitCode });
      }
    });

    const input = term.onData((data) => {
      if (running) void bridge.write(id, data).catch(fail);
    });
    const dimensions = term.onResize(({ cols, rows }) => {
      if (running) void bridge.resize(id, cols, rows).catch(fail);
    });

    scheduleUpdate();
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      size.disconnect();
      appearance.disconnect();
      appearanceMedia.removeEventListener("change", updateTheme);
      motion.removeEventListener("change", updateMotion);
      unsubscribe();
      input.dispose();
      dimensions.dispose();
      if (screenOpen) void bridge.close(id).catch(() => undefined);
      terminal.current = null;
      term.dispose();
    };
  }, [cwd, enabled, generation, hostUrl, hostToken, hostSessionId, sshHost, sshUser, sshPort]);

  useEffect(() => {
    if (active && enabled) terminal.current?.focus();
  }, [active, enabled, generation]);

  const restartable = status.phase === "exited" || status.phase === "error";
  const label = statusText(status, !!sshHost);
  const localDirectory = status.phase === "running" ? status.cwd : cwd;
  const endpoint = sshHost && `${sshUser ? `${sshUser}@` : ""}${sshHost}${sshPort !== undefined ? ` · ${sshPort}` : ""}`;
  const connect = () => {
    setEnabled(true);
    setGeneration((value) => value + 1);
  };

  return (
    <section className="workbench-terminal flex-1 min-w-0 min-h-0 h-full flex flex-col overflow-hidden [background:var(--bg)] [color:var(--text)]" aria-label="内嵌终端">
      <header className="workbench-terminal-header flex flex-none items-center gap-2.5 min-h-8.25 [padding:0_10px] [border-bottom:1px_solid_var(--border)] [color:var(--text-dim)] text-[12px] [&_button]:flex-none [&_button]:border-0 [&_button]:[border-radius:5px] [&_button]:bg-transparent [&_button]:[color:inherit] [&_button]:[padding:3px_6px] [&_button]:cursor-pointer [&_button:not(:disabled):hover]:[background:var(--chip)] [&_button:not(:disabled):hover]:[color:var(--text)] [&_button:disabled]:[opacity:0.5] [&_button:disabled]:cursor-default">
        <span className="workbench-terminal-cwd overflow-hidden text-ellipsis whitespace-nowrap flex-1 [font-family:var(--font-code)]" title={localDirectory}>{endpoint || localDirectory}</span>
        <span className="workbench-terminal-state overflow-hidden text-ellipsis whitespace-nowrap [&[data-status='running']::before]:[content:''] [&[data-status='running']::before]:inline-block [&[data-status='running']::before]:w-1.5 [&[data-status='running']::before]:h-1.5 [&[data-status='running']::before]:[margin:0_6px_2px_0] [&[data-status='running']::before]:[border-radius:50%] [&[data-status='running']::before]:[background:var(--green,#78ad84)] data-[status=connecting]:[color:var(--attention,#be8641)] data-[status=error]:[color:var(--danger,#b54a4a)]" data-status={sshHost && status.phase === "running" && !status.connected ? "connecting" : status.phase} role="status" title={label}>{label}</span>
        {sshHost && (!enabled || restartable) ? (
          <button type="button" onClick={connect}>{status.phase === "idle" ? "连接 SSH" : "重新连接"}</button>
        ) : sshHost ? (
          <button type="button" onClick={() => { setEnabled(false); setStatus({ phase: "stopped" }); }}>断开</button>
        ) : restartable ? (
          <button type="button" onClick={connect}>重新打开</button>
        ) : (
          <button type="button" onClick={() => terminal.current?.clear()} disabled={status.phase !== "running"}>清屏</button>
        )}
      </header>
      <div className="workbench-terminal-surface flex-1 min-h-0 overflow-hidden [padding:8px_3px_4px_8px] [background:var(--bg)] [color:var(--text)] [&_>_.terminal]:h-full focus-within:[box-shadow:inset_0_-1px_0_var(--border)] [&_.xterm-viewport]:[background-color:transparent]!" ref={viewport} data-testid="workbench-terminal-screen" />
    </section>
  );
}
