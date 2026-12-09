import { useState } from "react";
import type { ChannelKind, ModelChannel, ModelProfile, StudioSettings } from "@amo-studio/protocol";
import type { HostLink } from "../host/client.js";
import { CredentialMessage, useCredentials, type SettingsMessage } from "./CredentialsSection.js";
import { PresetsSection } from "./PresetsSection.js";
import { ChannelNavItem, ChannelPage, SCHEME, useChannels } from "./ChannelsSection.js";
import { ChannelDialog } from "./ChannelDialog.js";
import { QuickModelsSection } from "./QuickModelsSection.js";
import { DshSection } from "./DshSection.js";
import { ClaudeCodeSection } from "./ClaudeCodeSection.js";
import { ClaudeAccountsSection } from "./ClaudeAccountsSection.js";
import { useProfiles } from "../lib/balance.js";
import { AntigravityPage } from "./AntigravityPage.js";

/** What each 「+ … 方案」 adds. */
const ADD_HINT = {
  codex: "添加一个用 Codex 跑的第三方接口（OpenAI 兼容）",
  claude: "添加一个用 Claude Code 跑的第三方接口（Anthropic 兼容）",
  dsh: "添加一个用 DSH 跑的第三方 DeepSeek（要 Anthropic 兼容的地址，模型名和官方一致）",
} as const;

// 设置 → 模型. S18 (2026-10-18): a list on the left — 支持的渠道 (built in), 第三方 (the person's own endpoints, each run
// as a Codex or a Claude one; added from the two buttons under them), then 快速选择 and 常用预设, which belong to no
// channel — and the chosen entry on the right. A channel's page holds everything about it: key, balance, hiding, the
// Claude subscription's accounts (Claude 多账号, 2026-11-03) or the DSH clone, the order and defaults of its models, and its 自动压缩点.

/** The built-in Claude subscription channel: it signs in through the person's own Claude Code. */
const CLAUDE_SUBSCRIPTION = "claude-subscription";
const ANTIGRAVITY_NAV: ModelProfile = { id: "antigravity", label: "Antigravity", runtime: "antigravity", provider: null, model: null };

type View = { kind: "channel"; id: string } | { kind: "antigravity" } | { kind: "quick" } | { kind: "presets" };

/** What was open last: 设置 opens on it again (for this window). */
let lastView: View | null = null;

export function ModelsPage({ link, settings }: { link: HostLink; settings: StudioSettings | null }) {
  const [list] = useCredentials(link);
  const profiles = useProfiles(link);
  const [channels, reloadChannels] = useChannels(link);
  const [view, setViewState] = useState<View | null>(lastView);
  const setView = (v: View | null) => {
    lastView = v;
    setViewState(v);
  };
  const [dialog, setDialog] = useState<{ channel: ModelChannel | null; kind: ChannelKind } | null>(null);
  const [message, setMessage] = useState<SettingsMessage>(null);
  if (!profiles) return <span className="settings-hint text-[12.5px] [color:var(--text-dim)] [&_code]:[font-family:var(--font-code)] [&_code]:text-[12px] [&_code]:[padding:0_4px] [&_code]:[border-radius:4px] [&_code]:[background:var(--code-bg)] [.feature-has_li_&]:block [.feature-has_li_&]:mt-0.5 [.channel-endpoint_&]:wrap-anywhere [&.error]:[color:var(--error)] [.remote-group-title_+_&]:[border-top:none] [.remote-security-who_&]:font-normal [.remote-pair-list_>_&]:[padding:8px_0]">正在读取渠道…</span>;

  const channelProfiles = profiles.filter((p) => p.runtime !== "antigravity");
  const builtin = channelProfiles.filter((p) => !p.custom);
  const custom = channelProfiles.filter((p) => p.custom);
  // The chosen channel, or the first one when nothing (or a channel since removed) is chosen.
  const chosen = view?.kind === "channel" ? channelProfiles.find((p) => p.id === view.id) : undefined;
  const current: View = view && (view.kind !== "channel" || chosen) ? view : channelProfiles[0] ? { kind: "channel", id: channelProfiles[0].id } : { kind: "antigravity" };
  const profile = current.kind === "channel" ? channelProfiles.find((p) => p.id === current.id) : undefined;
  const channel = profile ? channels.find((c) => c.id === profile.id) : undefined;

  // A channel on Claude Code: which one it runs on (none in the portable build until installed), and the Claude
  // subscription's sign-in; DeepSeek on DSH's own harness (stage 17): where the clone is, and 「检查」.
  const extra =
    profile?.runtime === "claude" ? (
      <>
        <ClaudeCodeSection link={link} />
        {!profile.custom && profile.id === CLAUDE_SUBSCRIPTION && settings && <ClaudeAccountsSection link={link} settings={settings} />}
      </>
    ) : profile && !profile.custom && profile.runtime === "dsh" ? (
      <DshSection link={link} credentialId={profile.credentialId} />
    ) : undefined;

  const select = (v: View) => {
    setView(v);
    setMessage(null);
  };

  return (
    <div className="models-layout flex-1 min-h-0 flex gap-3.5">
      <nav className="models-nav flex-none w-44 overflow-y-auto flex flex-col gap-0.5 pr-2.5 [border-right:1px_solid_var(--border)]" aria-label="渠道">
        <span className="models-nav-group text-[11.5px] font-semibold [color:var(--text-dim)] [padding:10px_6px_4px] [letter-spacing:0.02em] first:pt-0">支持的渠道</span>
        {builtin.map((p) => (
          <ChannelNavItem key={p.id} profile={p} channel={undefined} selected={current.kind === "channel" && current.id === p.id} onSelect={() => select({ kind: "channel", id: p.id })} />
        ))}
        <ChannelNavItem profile={ANTIGRAVITY_NAV} channel={undefined} subtitle="Google 官方" selected={current.kind === "antigravity"} onSelect={() => select({ kind: "antigravity" })} />
        <span className="models-nav-group text-[11.5px] font-semibold [color:var(--text-dim)] [padding:10px_6px_4px] [letter-spacing:0.02em] first:pt-0">第三方</span>
        {custom.map((p) => (
          <ChannelNavItem key={p.id} profile={p} channel={channels.find((c) => c.id === p.id)} selected={current.kind === "channel" && current.id === p.id} onSelect={() => select({ kind: "channel", id: p.id })} />
        ))}
        {(["codex", "claude", "dsh"] as const).map((k) => (
          <button key={k} type="button" className="models-nav-add self-start [margin:1px_0_1px_4px] [padding:3px_6px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:var(--primary)] [font-style:inherit] [font-variant:inherit] [font-weight:inherit] [line-height:inherit] [font-family:inherit] text-[12.5px] cursor-pointer hover:[background:var(--tint)]" onClick={() => setDialog({ channel: null, kind: k })} title={ADD_HINT[k]} data-testid={`channel-add-${k}`}>
            + {SCHEME[k]}
          </button>
        ))}
        <span className="models-nav-sep h-0.25 [background:var(--border)] [margin:10px_4px_6px] flex-none" aria-hidden="true" />
        <button type="button" aria-current={current.kind === "quick" ? "page" : undefined} className="models-nav-item flex items-center gap-2 min-w-0 [padding:5px_6px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:var(--text)] [font:inherit] text-left cursor-pointer hover:[background:var(--tint)] aria-[current=page]:[background:var(--chip)] [&.plain]:[padding:6px_8px] [&.plain]:text-[13px] plain" onClick={() => select({ kind: "quick" })} data-testid="models-nav-quick">
          快速选择
        </button>
        <button type="button" aria-current={current.kind === "presets" ? "page" : undefined} className="models-nav-item flex items-center gap-2 min-w-0 [padding:5px_6px] border-0 [border-radius:var(--r-btn)] bg-transparent [color:var(--text)] [font:inherit] text-left cursor-pointer hover:[background:var(--tint)] aria-[current=page]:[background:var(--chip)] [&.plain]:[padding:6px_8px] [&.plain]:text-[13px] plain" onClick={() => select({ kind: "presets" })} data-testid="models-nav-presets">
          常用预设
        </button>
      </nav>
      <div className="models-detail flex-1 min-w-0 overflow-y-auto flex flex-col gap-4 pr-1" key={current.kind === "channel" ? current.id : current.kind}>
        <CredentialMessage message={message} />
        {profile && (
          <ChannelPage
            link={link}
            settings={settings}
            profile={profile}
            channel={channel}
            credentials={list}
            extra={extra}
            onEdit={(c) => setDialog({ channel: c, kind: c.kind })}
            onRemoved={(c) => {
              setView(null);
              setMessage({ text: `已删除渠道「${c.label}」` });
            }}
          />
        )}
        {current.kind === "quick" && <QuickModelsSection link={link} settings={settings} profiles={profiles} />}
        {current.kind === "presets" && <PresetsSection link={link} presets={settings?.presets ?? []} />}
        {current.kind === "antigravity" && <AntigravityPage link={link} settings={settings} profiles={profiles} />}
      </div>
      {dialog && (
        <ChannelDialog
          link={link}
          channel={dialog.channel}
          kind={dialog.kind}
          onClose={() => setDialog(null)}
          onSaved={(c, note) => {
            const added = !dialog.channel;
            setDialog(null);
            reloadChannels();
            setView({ kind: "channel", id: c.id });
            setMessage({ text: note ?? (added ? `已添加渠道「${c.label}」，新建任务和新会话里可以选它了` : `已保存渠道「${c.label}」`) });
          }}
        />
      )}
    </div>
  );
}
