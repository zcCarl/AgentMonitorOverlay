import { delegationEffect, selectionRequestId, readDelegation } from "../model-selection/records.js";
import { selectionSchema } from "../model-selection/launch.js";
import { z } from "zod";
import { answer, fail, writeAsync, type AmoTool, type ToolContext } from "../../mcp/tool-kit.js";
import { dshPermissionMode } from "../../runtime/choices.js";

/** The AMO MCP tools of this feature (gathered in mcp/tools.ts). */
export function sessionsTools({ service, caller, model }: ToolContext): AmoTool[] {
  return [
    {
      name: "session_tree",
      title: "会话树",
      description: "A task's sessions as a tree (main sessions, branches, subagents) with an excerpt of each one's latest reply.",
      inputSchema: { taskId: z.string() },
      readOnly: true,
      autoApprove: true,
      run: (args) => answer(() => model.sessionTree(String(args.taskId))),
    },
    {
      // 模型交接 (M1-3): an agent reading its own conversation back after a handoff, paged and without blowing up one
      // long item. It may only read the caller's own session: there is deliberately no sessionId parameter.
      name: "session_history_read",
      title: "读自己的会话历史",
      description:
        "Read back your own session's history, a page at a time — for example after a model handoff. Only your current session: there is no way to name another one. itemId reads that one item (from your session) and returns the sliced text; afterSeq continues after the last item of a page; limit is at most 50 (default 20); maxCharsPerItem bounds all text fields together (default 4000), and when an item is longer, nextTextOffset says where to continue with textOffset. Answers { sessionId, items, nextAfterSeq, nextTextOffset }.",
      inputSchema: { itemId: z.string().optional(), afterSeq: z.number().optional(), limit: z.number().optional(), maxCharsPerItem: z.number().optional(), textOffset: z.number().optional() },
      readOnly: true,
      autoApprove: true,
      run: (args) => {
        if (!caller) return fail("这次调用没有 AMO 会话身份，不能读取会话历史。");
        if (!service.store.getSession(caller.sessionId)) return fail("这个会话已经不存在，读不到它的历史。");
        return answer(() => {
          const page = service.store.listItemsBounded(caller.sessionId, {
            ...(typeof args.itemId === "string" && args.itemId ? { itemId: args.itemId } : {}),
            ...(typeof args.afterSeq === "number" ? { afterSeq: args.afterSeq } : {}),
            ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
            ...(typeof args.maxCharsPerItem === "number" ? { maxCharsPerItem: args.maxCharsPerItem } : {}),
            ...(typeof args.textOffset === "number" ? { textOffset: args.textOffset } : {}),
          });
          return { sessionId: caller.sessionId, items: page.items, nextAfterSeq: page.nextAfterSeq, nextTextOffset: page.nextTextOffset ?? null };
        });
      },
    },
    {
      name: "session_start",
      title: "开会话",
      description:
        "Start another main session in your own task, at once (no approval), to work on a part in parallel or with a fresh context. text: its first message — enough to work on its own. model: a model's name or id from amo_whoami (default yours), or '<that name>/<one of its models>' for a particular model of it — e.g. a cheaper one to carry out a detailed plan of yours. title: its name in the session list (optional). report: true when you need its result — each time one of its turns ends, its last reply comes back into your conversation as a message (or that the person stopped it, or its error), and that message starts your next turn: once only its result is left to wait for, end your turn — do not sleep or poll for it; leave it out when you do not. workspace: another project to work in (its name, id or path from project_context) when the work is not in the task's own folder; it stays a session of your task. permission: read-only, write (its folder, asking beyond it) or full (no sandbox, no approvals — for long runs of commands); yours when left out (another CLI's model: its default). Never wider than your own: a wider one is refused. effort: its reasoning effort (low, medium, high, xhigh, max… — which ones depends on the model; a wrong one is refused with the list); the person's default when left out. fast: true for the model's Fast speed where it has one (Codex's Fast tier, Claude's fast mode — Claude's is billed as extra usage, so only when the person asked for it). setup: when the person's message names a sub-session they set up (「@子会话·模型·强度」, its line under 子会话的设定 gives the name), pass that name: the model, effort, Fast, permission and the person's own words for it come from there and win over yours; you still write text. Left out, what you leave out comes from the person's defaults for that model (设置 → 子会话), then the usual defaults. mcp: MCP servers to turn on or off in it, e.g. {\"playwright\": true, \"figma\": false} (names from mcp_server_list; amo always goes with it); left out, it has what the task's latest session has — name one when its work needs it (a browser, a design tool). Not for Codex, whose MCP is set when its app-server starts. It shows under you in the task's session list, where the person can watch or stop it; it is archived on its own. forPerson: true when the person asks for a session they will work in themselves (\"另起一个 session，我来处理…\"): it stands beside you in the list like one they opened, Focus tells them when it waits, and nothing comes back to you (no report). To tell it more later (the next stage, a correction), session_send. For another task use task_message (主控) or mailbox_send.",
      inputSchema: { requestId: z.string().min(1).max(100).optional(), selection: selectionSchema.optional(), text: z.string(), item: z.string().optional(), model: z.string().optional(), title: z.string().optional(), report: z.boolean().optional(), workspace: z.string().optional(), permission: z.enum(["read-only", "write", "full"]).optional(), effort: z.string().optional(), forPerson: z.boolean().optional(), fast: z.boolean().optional(), setup: z.string().optional(), mcp: z.record(z.string(), z.boolean()).optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const since = new Date().toISOString();
          const s = await service.sessions.startPeer(c.sessionId, args);
          const requestId=selectionRequestId(args);
          const receipt=requestId?readDelegation(service.store,c.sessionId,requestId)?.receipt:undefined;
          delegationEffect(service.store,c.sessionId,requestId,"session-item",row=>service.desk.itemFor(c.sessionId,s.id,args.item,since)?.note(row?.receipt.action==="queued"));
          // A DeepSeek · DSH session sandboxed to its folder, where the folder is not set up for it (2026-10-23).
          const folder = s.runtime === "dsh" && dshPermissionMode(s.options.permission) === "workspace-write" ? await service.dsh.folder(s.workspaceId).catch(() => null) : null;
          const sandbox =
            folder && folder.state !== "ready"
              ? "这个项目还没为 DSH 的「工作区可写」沙箱设置过权限：它的命令可能一条条要人批准，项目里的 exe 也会降级运行。要跑很多命令就用 permission: full 重开；要沙箱就请人在 设置 → 项目与目录 → DSH 沙箱权限 里设置。"
              : null;
          return { ...(receipt ? { selection:receipt, action:receipt.action } : {}), sessionId: s.id, title: s.title, model: s.options.model ? `${service.requireProfile(s.profileId).label}/${s.options.model}` : service.requireProfile(s.profileId).label, project: service.store.getWorkspace(s.workspaceId)?.name, permission: s.options.permission ?? "default", effort: s.options.effort ?? "default", ...(s.options.fast !== undefined ? { fast: s.options.fast } : {}), ...(typeof args.setup === "string" && args.setup ? { setup: args.setup } : {}), ...(args.mcp && Object.keys(args.mcp).length ? { mcp: s.options.mcp ?? {} } : {}), report: args.report === true, note: args.forPerson === true ? "已开会话，给人自己推进：它和你平级列在任务的会话列表里，结果不回到你这里。" : args.report === true ? "已开会话；它每一轮做完后，回复会作为消息回到你这里（被人停下或出错也会告诉你）。" : "已开会话；它在任务的会话列表里。", ...(sandbox ? { sandbox } : {}) };
        }),
    },
    {
      // 2026-11-01 (a session running a staged test: 「让我能往自己开的子会话里继续发消息」).
      name: "session_send",
      title: "往会话里续发",
      description:
        "Send another message into a session you started with session_start (its id from session_start or session_tree), at once (no approval) — the next stage, a correction, an answer to what it asked. It arrives marked as from you. Only sessions you started: not yourself, not the person's, not another session's, not one you opened forPerson, not an archived one. One still in a turn (running, or waiting on an approval or an answer) gets it when that turn is over — with report: true its report of that turn reaches you first; several sent meanwhile go in together. The person sees it in that session and can stop it.",
      inputSchema: { sessionId: z.string(), text: z.string(), item: z.string().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const next = typeof args.sessionId === "string" && typeof args.text === "string" && args.text.trim() ? service.desk.itemFor(c.sessionId, args.sessionId, args.item) : null;
          const r = await service.sessions.sendPeer(c.sessionId, next ? { ...args, text: `这件事：${next.item}\n${args.text}` } : args);
          next?.note(!r.delivered);
          return { sessionId: r.session.id, title: r.session.title, delivered: r.delivered, waiting: r.waiting, note: r.delivered ? "已发进会话。" : `它这一轮还没结束（${r.session.status}），等它停下就送进去（排着 ${r.waiting} 条）。` };
        }),
    },
    {
      // 2026-11-11 (the user: 最好能直接修改 session 的名字): an AMO维护 session names itself by its number and what it does.
      name: "session_rename",
      title: "会话改名",
      description:
        "Rename a session, at once (no approval): yourself when sessionId is left out, or a session you started with session_start (as session_archive). The name shows in the task's session list and Focus; keep it short (at most 100 characters), e.g. what the session works on.",
      inputSchema: { sessionId: z.string().optional(), title: z.string() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          const s = await service.sessions.renamePeer(c.sessionId, args);
          return { sessionId: s.id, title: s.title };
        }),
    },
    {
      // 问题 #6 (2026-11-01): what session_start opens, the session can put away again.
      name: "session_archive",
      title: "归档会话",
      description:
        "Archive a session you started with session_start, at once, when its work is done: its branches and subagents go with it; the person can unarchive it. Only sessions you started (not yourself, the person's, another session's, or forPerson ones). One still in a turn (running, or waiting on an approval or answer) is refused; stop: true stops it first. Or under (yourself or one you started) instead of sessionId: the finished subagents and delegated sessions below it, still for olderThanDays (default 3, 0 = any); branches, 小队 members and any at work stay; answers a count.",
      inputSchema: { sessionId: z.string().optional(), under: z.string().optional(), olderThanDays: z.number().optional(), stop: z.boolean().optional() },
      readOnly: false,
      autoApprove: true,
      run: (args) =>
        writeAsync(caller, async (c) => {
          if (args.under !== undefined) return service.retention.under.byTool(c.sessionId, args, (under) => service.sessions.underScope(c.sessionId, under));
          const archived = await service.sessions.archivePeer(c.sessionId, args);
          return { archived: archived.map((s) => ({ sessionId: s.id, title: s.title, kind: s.kind })), note: "已归档；人可以在任务的会话列表里取消归档。" };
        }),
    },
  ];
}
