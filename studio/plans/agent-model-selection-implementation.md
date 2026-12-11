# AI 自主选型与额度使用治理 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. 若用户另选并行实施，再使用 superpowers:subagent-driven-development。Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 完整实现用户要求的 1～5 项，AI 自主选择档位/型号，Host 保证复用、精简上下文、准确计量和派活前额度检查。

**Architecture:** 现有 Agent 做语义判断；Host 提供真实目录、权限和额度校验，不额外调用选型模型。新逻辑按选型、上下文、Claude 计量三个职责分层，继续走现有 session/inbox/runtime。逐轮记录模型快照，与另一份同对话切换方案对齐。

**Tech Stack:** 现有 TypeScript npm workspaces、SQLite、Zod、React/Tailwind/Radix、Claude Agent SDK、Codex app-server、ACP、Vitest、Playwright。

**Spec:** [agent-model-selection.md](agent-model-selection.md)。状态：2026-12-11 已在 `D:/Work/AMO/AMO-agent-governance` 将 `feat/agent-governance` rebase 到 `449bb676`，按 M2 的锁、binding/generation 和冻结统计结构接入治理功能，指定验证通过。未合并、未推送；等待主控另派非 GPT 的 A 档复审。

**后续审查状态（同日）：** 用户要求另开 GPT 子对话审查，发现 3 项 P1 和 5 项 P2；已据此修复。GPT 限定复核确认原 8 项中的 7 项已修复，并指出投递预检的暂停竞态和用户授权来源两处问题；这两处也已修复且定向回归通过，最终同一 GPT 已确认 A/B 均修复，本次限定源码复核没有剩余具体阻断。此结论不等于全套测试全绿或已批准合入；当前只获准提交，不合并或发布。

## Global Constraints

- 选择「AI 自己选择」时，AI 根据任务实际情况决定 A/B/C 档和具体模型型号；档位不固定绑定厂家或型号。
- 用户明确指定的模型优先。思考强度保持 high；型号不支持 high 时使用实际支持的设置并说明，不伪造参数。
- 同任务优先复用适合的会话和缓存；不为省额度降低已明确的功能、修复或验收要求。
- 五项全部交付：自主选型、会话复用与主控减负、首请求上下文瘦身、中断用量保存、派活前额度提醒。
- 整体作为实验功能提供，默认关闭，复用「设置 → 测试功能」现有机制。
- 先计划。实施不擅自重启运行中的 Host，不提交、推送或发布。
- 超过 600 逻辑行的类文件，修改时先进行不改变原逻辑的合理分层重构。
- 真实机器的数据、会话和凭据不作为测试夹具；mock 优先，真实模型调用遵循 budget.json。
- Windows 测试 BelowNormal、最多 4 workers；隔离环境端口 47900–47999；不跑 prettier。

## Review Focus

1. 用户 @setup/手选型号不能被 Agent 的选型字段覆盖，包括远程渠道限制（任务 1、3）。
2. 列目录后渠道变更、额度耗尽或重置，启动时仍重新校验；未知额度不冒充可用（任务 2、8）。
3. 同一派活请求超时重试、Host 重启、忙会话排队，不重复建任务或执行消息（任务 3）。
4. 按需工具代理不能绕过写操作审批、DSH 限制、取消信号和身份边界（任务 5）。
5. 流式重复块、子 agent、无 result 的中断和正常结束校准不双计；历史修复可重复运行（任务 6、7）。

## 执行安排与文件边界

按任务 1→2→3→4→5→6→7→8→9 顺序实施；任务 6/7 是独立的计量子系统，但本次不额外启动多个模型并行消耗上下文。各任务分别验证，最后一次集成验收。提交步骤统一由用户另行授权。

新增职责：
- `protocol/src/agent-selection.ts`：设置、目录、选型、派活结果类型。
- `host/src/features/model-selection/{policy,catalog,quota,launch,records,mcp}.ts`：规则、事实目录、额度判定、派活执行、审计/幂等、工具入口。
- `host/src/features/sessions/peer-launch.ts`：原 startPeer 的创建编排；`peer-models.ts`：原型号/强度/默认解析；service 保持公开委托接口。
- `host/src/features/context/{reports,policy,diagnostics,mcp}.ts`：交接摘要、阶段压缩、输入组成、上下文工具。
- `host/src/mcp/{tool-catalog,tool-dispatch}.ts`：稳定发现和受控代理。
- `host/src/runtime/claude/turn-usage.ts`：响应去重账本；`usage-recovery.ts`：日志归属和历史补账。
- UI 独立 `settings/AgentSelectionSettings.tsx`、`chat/SelectionReceipt.tsx`、`settings/UsageRecovery.tsx`，不把功能全部塞进现有页面。

路径以上均相对 `studio/packages/`。Host 新 feature 在 `host/src/features/index.ts` 注册；KV 在 `store/kv-keys.ts` 登记，需表结构时在 `store/migrations.ts` 追加兼容迁移。

### Task 1: 选型协议、设置与原编排分层

**Files:** 新增 `packages/protocol/src/agent-selection.ts`、`packages/host/src/features/model-selection/policy.ts`、`packages/host/src/features/sessions/peer-models.ts`、`peer-launch.ts`；修改 protocol `index.ts/api.ts`、host `features/config/service.ts`、`features/sessions/service.ts`、`store/kv-keys.ts`；新增测试 `features/model-selection/policy.test.ts`、`sessions/peer-permissions.test.ts`，复用现有 `sessions/peer.test.ts`。

**Interfaces:**
- `AgentSelectionPolicy = { mode: "legacy" | "agent"; defaultEffort: "high"; warningPercent: number; criticalPercent: number }`，实验内默认 agent/high/80/95；总开关默认关闭，关闭时有效选型模式为 legacy。
- `governanceEnabled(settings: Pick<StudioSettings, "experimentalFeatures">): boolean` 复用 experimentalEnabled；`GovernanceSnapshot = { enabled: boolean; policy: AgentSelectionPolicy }` 在派活请求、turn 和工具集合创建时保存，避免中途切开关改变已经执行的操作。
- `AgentSelection = { requestId: string; catalogId: string; tier: "A" | "B" | "C"; profileId: Id; model: string; reason: string; reuseSessionId?: Id; newSessionReason?: string }`，requestId ≤100、理由 ≤500 字符。
- `readSelectionPolicy(store): AgentSelectionPolicy`、`checkSelectionPolicy(input: unknown): AgentSelectionPolicy`；设置字段 `StudioSettings.agentSelection`。
- 原 `modelByRef/effortFor/optionsFor/startPeer` 对外签名继续兼容，通过组合对象委托，不改变旧逻辑；新字段是可选扩展。

- [ ] 写测试：未配置实验默认关闭、有效 legacy；首次开启为 agent/high；`warningPercent >= criticalPercent` 或超出 0–100 拒绝；旧设置没有新字段可正常读取；关闭保留内部配置，再开启恢复。
- [ ] 运行 `npx vitest run packages/host/src/features/model-selection/policy.test.ts --maxWorkers=4`，新测试因尚无实现失败。
- [ ] 在 ExperimentalFeature/EXPERIMENTAL_FEATURES 注册 `agent-governance`（「AI 自主选型与额度优化」），实现类型/设置和统一门控。用 TypeScript AST 核对类逻辑行数，把 startPeer 和模型解析从 SessionsFeature 抽出。保持权限、setup、forPerson、report、远程、MCP 行为不变；同对话切换工作若已修改 service，先按函数边界合并。
- [ ] 新增 peer-permissions 测试断言只读调用者不能给子会话提权、用户 setup 授权保持原语义、远程权限上限不可突破；运行上述测试及 `npx vitest run packages/host/src/features/sessions/peer.test.ts packages/host/src/features/sessions/peer-permissions.test.ts --maxWorkers=4`，全部通过。

### Task 2: 结构化型号目录与额度事实

**Files:** 新增 model-selection `catalog.ts/quota.ts/mcp.ts` 及 `catalog.test.ts/quota.test.ts`；修改 `features/index.ts`、`features/config/routes.ts`、protocol `api.ts`、`features/guide/role.ts`。

**Interfaces:**
- `ModelCandidate = { profileId: Id; model: string; label: string; efforts: string[]; defaultEffort?: string; note: string; availability: "available" | "blocked" | "unknown"; quota: AccountUsage | null; reason?: string }`。
- `SelectionCatalog = { id: string; createdAt: string; candidates: ModelCandidate[]; nextCursor: string | null; reusable: Array<{ sessionId: Id; profileId: Id; model: string; status: SessionStatus; item: string | null; context: number | null }> }`。
- `catalogFor(callerId: Id, query: { profileId?: Id; cursor?: string; refresh?: boolean }): Promise<SelectionCatalog>`；新增只读 MCP `model_catalog`，HTTP `GET /api/sessions/:id/model-catalog` 复用相同鉴权。
- `assessQuota(usage: AccountUsage | null, model: string, now: number, policy: AgentSelectionPolicy): { state: "ok" | "warning" | "critical" | "blocked" | "unknown"; resetsAt: string | null; reason: string | null }`。

- [ ] 写测试断言：分页 30；只显示许可范围；改名保留 ID；账号重复 profile 不重复当成独立余额；模型专属限制不误伤其他型号；过期 100% 不直接 blocked；缺失用量为 unknown；无模型调用。
- [ ] 运行 `npx vitest run packages/host/src/features/model-selection/catalog.test.ts packages/host/src/features/model-selection/quota.test.ts --maxWorkers=4`，确认失败。
- [ ] 实现：复用 config.choices 和 runtime.cachedUsage；只刷新目标所需元数据，最多 2 并发，60 秒缓存合并同一查询。目录 ID 绑定调用者/权限/配置版本，过期目录返回 refresh_required。账号信息仅返回显示所需字段，不含邮件、token、凭据。
- [ ] 复跑通过；给 roleCard 增加有界规则和目录入口，完整型号列表不常驻身份卡。

### Task 3: 全部 AI 派活入口执行自主选型与复用

**Files:** 新增 model-selection `launch.ts/records.ts/launch.test.ts`；修改 sessions `peer-launch.ts/mcp.ts/inbox.ts`、desk `service.ts/mcp.ts`、tasks `service.ts`、taskplans `service.ts/mcp.ts`、store `migrations.ts/store.ts`、protocol `agent-selection.ts`。

**Interfaces:**
- `prepareSelection(callerId: Id, input: { selection?: AgentSelection; setup?: string; model?: string; effort?: string }, destination: { taskId?: Id; squadId?: Id; workspaceId: Id }): Promise<PreparedSelection>`。
- `PreparedSelection = { profileId: Id; model: string; effort?: string; source: "person" | "agent" | "legacy"; selection?: AgentSelection; action: "new" | "reuse"; targetSessionId?: Id; notes: string[] }`。
- `DelegationResult = { action: "started" | "reused" | "queued"; sessionId: Id; selection: PreparedSelection }`；旧调用返回字段继续保留，新增信息为可选扩展。
- 新审计表 `delegation_requests`：caller_id/request_id 唯一，保存 payload hash、prepared 选择、task_id/session_id、投递引用和状态 prepared/created/queued/delivered/uncertain/failed。

- [ ] 测试：agent 缺 selection 返回 selection_required 且不建任务；@setup 胜过冲突选择；high 不受 Agent 的 low 覆盖；不支持 high 的默认明确记录；旧模式继承行为不变。
- [ ] 测试：同 task 合法 idle 会话复用；busy 进入 inbox；人已停止的不自动恢复；跨权限、已归档拒绝；同 requestId 同 payload 返回原结果，异 payload 冲突。
- [ ] 运行 `npx vitest run packages/host/src/features/model-selection/launch.test.ts --maxWorkers=4` 确认失败。
- [ ] 实现预检在 desk.createTask 写入前执行；通过事务记录任务/会话和 requestId。新会话先不带 text 创建，保存 sessionId、startedBy、reportTo、选型收据，再经现有 inbox 投递第一条消息。补可选内部启动关联 ID，使 runtime 创建 session 的事务可关联 requestId，避免启动返回前崩溃丢关联。保留原首消息 by、附件、MCP、roleCard 语义。
- [ ] 故障注入覆盖创建前、创建后投递前、投递中、已投递未回包、重启恢复；uncertain 不自动重发，先查保存的投递引用与 user/turn 状态。所有路径均只执行一次业务消息。
- [ ] 接入 session_start、desk_session_start、desk_task_create、task_plan_propose；人审批提案的流程不变。远程执行在授权端校验，不能绕过既有受控限制。
- [ ] 跑 launch、peer、desk/desk、desk/squads 相关单测；确认 default each/handoff 行为兼容。

### Task 4: 有界交接、回读与阶段压缩

**Files:** 新增 `features/context/reports.ts/policy.ts/mcp.ts` 及对应测试；修改 `features/collab/mcp.ts`、`features/sessions/service.ts` 的 report 委托、`features/desk/snapshot.ts`、`runtime/compact.ts`、`runtime/runtime.ts`、protocol `api.ts`。

**Interfaces:**
- `HandoffDigest = { outcome: string; files: string[]; verification: string[]; pending: string[]; references: string[] }`，与旧 summary 共存。
- `reportPreview(summary: string, digest: HandoffDigest | undefined, ref: string): { text: string; truncated: boolean }`，最大 6000 字符，省略附可回读 ref。
- `readReport(callerId: Id, ref: string, offset: number, limit: number): { text: string; nextOffset: number | null }`，单页最多 6000 字符。
- `maybeCompact(sessionId: Id, stageId: string): Promise<"scheduled" | "skipped" | "unsupported">`；调用现有 commands 的 compact，支持能力显式查询。

- [ ] 测试超长交接、错误/待决事项保留、全文可回读、越权失败；用户原话不进入裁剪；用户 each 仍有效。
- [ ] 测试相同 stageId 只调一次 compact；忙/审批/问题/后台任务状态不触发；用户压缩配置优先；不支持返回 unsupported；压缩失败不删历史、不自动新建任务。
- [ ] 运行 `npx vitest run packages/host/src/features/context --maxWorkers=4` 确认失败，再实现；持久化阶段标记避免重启后循环压缩。
- [ ] 集成：handoff 事件在 runtime 完整停稳后才判断压缩；需要继续执行时保持 inbox 顺序，不能同时 compact 和发下一条 prompt。复跑测试并核对报告仍能完整导出。

### Task 5: 输入组成诊断与工具按需发现

**Files:** 新增 `features/context/diagnostics.ts`、`mcp/tool-catalog.ts/tool-dispatch.ts` 及测试；修改 `mcp/tools.ts/amo-mcp.ts`、`runtime/claude/processes.ts`、`runtime/mcp-launch.ts`、`features/guide/role.ts`，SDK 工具适配抽到独立 `runtime/claude/mcp-options.ts`；更新 `docs/nav/studio.json`。

**Interfaces:**
- `PromptFootprint = { sessionId: Id; sections: Array<{ name: string; bytes: number; chars: number; tokens: number | null; measurement: "actual" | "estimate" | "unavailable" }>; tools: number; generatedAt: string }`。
- `measurePromptFootprint(parts: Array<{ name: string; text?: string }>): PromptFootprint["sections"]`；无精确 tokenizer 时 tokens=null，按字节比较。
- `findTools(callerId: Id, query: { query?: string; names?: string[]; cursor?: string }): ToolCatalogPage`（最多 10 个完整 schema/页）。
- `ToolCatalogPage = { tools: Array<{ name: string; description: string; inputSchema: Record<string, unknown>; readOnly: boolean; requiresApproval: boolean }>; nextCursor: string | null }`，由原工具 schema 导出，不另写一份会漂移的参数定义。
- `dispatchTool(callerId: Id, name: string, args: unknown, signal?: AbortSignal): Promise<CallToolResult>`：执行原始 Zod schema 和已有包装，禁止代理递归调用自己。

- [ ] 先固化 dispatch/lead/executor 三种角色的加载快照，诊断仅保存大小，不保存敏感内容。
- [ ] 测试：低频 window/画布工具可发现；未知参数仍拒绝；匿名调用、远程副本、DSH prompted write、显式审批、取消信号与直接调用完全一致。
- [ ] 运行 `npx vitest run packages/host/src/mcp/tool-catalog.test.ts packages/host/src/mcp/tool-dispatch.test.ts packages/host/src/features/context/diagnostics.test.ts --maxWorkers=4` 确认失败。
- [ ] Claude 采用原生 deferred tools，去掉整个 AMO alwaysLoad。其他 runtime 使用稳定核心目录和 amo_tools/amo_tool_call；代理自动批准不得给底层本来需审批的操作放行，复用批准通道并传递原工具名及参数。工具注册和权限不随检索而扩张。
- [ ] 做冷启动、resume、compact 后三种 mock 场景验证工具能力完整；原有外部 MCP 明确选择不变；只对新建/安全重连生效，不中途重启活跃会话。
- [ ] 输出前后组成报告：AMO 初始可控定义字节减少至少 40%，所有必要用例通过；CLI 原生隐藏输入标 unavailable。实际 token 核验按预算进行一次，不能把 mock 字节改善称为真实账户额度提升。

### Task 6: Claude 响应账本与中断保存

**Files:** 新增 `runtime/claude/turn-usage.ts/turn-usage.test.ts`、store `claude-usage.ts`；修改 `runtime/claude/messages.ts/turns.ts/live.ts/processes.ts/subagents.ts`、`store/migrations.ts`、protocol `entities.ts`。

**Interfaces:**
- `ClaudeCallUsage = { input: number; cacheWrite: number; cacheRead: number; output: number }`。
- `recordCallUsage(sessionId: Id, turnId: Id, messageId: string, usage: ClaudeCallUsage, model: string): void`：同 ID 更新最高已确认累计值，不叠加内容块。
- `settleTurnUsage(sessionId: Id, turnId: Id, final: ClaudeCallUsage | null): { usage: ClaudeCallUsage; status: "confirmed" | "partial"; source: "responses" | "result" }`。
- 表 `claude_call_usage` 主键 session_id/turn_id/message_id；turn usage 兼容原 input/cachedInput/output，并增加 cacheWrite、status/source 与 profileId/runtime/model/effort 快照。

- [ ] 测试同响应 text/thinking/tool 多块只计一次、输出增量取最大、无 result 中断保留已知值、result 校准不加倍、仅 result 可计量、合成限额错误不算真实响应。
- [ ] 测试 parent_tool_use_id 子 agent 路由，父子各计自己的响应；实际 SDK result 若包含子调用，测试 fixture 固化其口径并从父汇总排除已单列项，保留原始 result 对账信息。
- [ ] 运行 `npx vitest run packages/host/src/runtime/claude/turn-usage.test.ts --maxWorkers=4` 确认失败，再实现响应级事务落盘与停止/退出 flush。
- [ ] 重启仅从持久化账本恢复，不依赖 live Map；流式无稳定 ID 尾部标 partial。沿用既有 turn id，旧字段仍可读。运行 Claude runtime/mock SDK 相关测试，验证未影响对话/工具输出。

### Task 7: 历史补账与统计可解释性

**Files:** 新增 `runtime/claude/usage-recovery.ts/usage-recovery.test.ts`、`features/stats/recovery.ts`、UI `settings/UsageRecovery.tsx`；修改 stats `service.ts/routes.ts/stats.test.ts`、store `listTurnUsage`、protocol `api.ts`、现有统计页面。

**Interfaces:**
- `previewUsageRecovery(range: { from: string; to: string }): Promise<{ previewId: string; matched: number; unmatched: number; before: ClaudeCallUsage; after: ClaudeCallUsage; changes: RecoveryChange[] }>`。
- `RecoveryChange = { sessionId: Id; turnId: Id; before: ClaudeCallUsage | null; after: ClaudeCallUsage; matchedMessages: number; status: "recovered" | "partial"; evidence: Array<{ logPath: string; firstLine: number; lastLine: number }> }`，仅在本机有权查看该会话的界面返回证据路径。
- `applyUsageRecovery(previewId: string): Promise<{ changed: number; unchanged: number }>`，预览绑定日志指纹/现有账本版本，变化则重新预览。
- HTTP `POST /api/stats/claude-recovery/preview`、`POST /api/stats/claude-recovery/apply`；无 MCP 自动全盘扫描入口。

- [ ] 测试只扫 AMO 已知 runtimeRef 的正确账号目录；跨日时区；复制/续接日志去重；模糊归属不补；已完整轮不覆盖；重复 apply=0 新增。
- [ ] 运行 `npx vitest run packages/host/src/runtime/claude/usage-recovery.test.ts packages/host/src/features/stats/stats.test.ts --maxWorkers=4` 确认新用例失败，再实现。
- [ ] 统计按逐轮快照分组；旧数据回退原 session 信息并标推断，不伪造精确型号；显示 partial/recovered，输入说明含缓存写入、缓存读取单列。
- [ ] 用今天案例的脱敏夹具断言补回 10859291 input（含缓存）和 30720 output；真实历史先预览，实施时执行批准范围内的补账并保留审计。缺日志时显示无法恢复的尾部，不补成 0。

### Task 8: 设置界面、选型收据与额度提醒

**Files:** 新增 UI `settings/AgentSelectionSettings.tsx`、`chat/SelectionReceipt.tsx`；修改 `settings/SubsessionPage.tsx`、`attach/SubSessionDialog.tsx`、`chat/Transcript.tsx`、`board/UsageFooter.tsx`，model-selection `quota.ts/launch.ts`、protocol `api.ts/entities.ts`。

实验入口另修改 `settings/ExperimentalSection.tsx`，在现有「详细设置」中复用 AgentSelectionSettings；SubsessionPage 只显示状态/跳转，不创建第二份开关。

**Interfaces:** 使用任务 1 的设置和任务 2 的 assessQuota；新增时间线选型收据展示 source/tier/profileId/model/effort/reason/action，不包含内部推理。

- [ ] UI 测试：实验默认关闭；开启一次可使用五项；可切 AI 自己选择；@setup 显式型号仍优先；high 不支持有说明；收据能区分新开/复用/排队；关闭不删除历史，设置可恢复。
- [ ] 对任务 2～7 补门控集成测试：实验关闭时旧 MCP/API 客户端正常使用原行为，不能绕过 Host 开启新策略；在启动/排队/流式响应/补账事务中关闭不重复执行、不丢账、不强停；待执行 compact 取消；原工具集合安全更新前仍可调用且审批不变。
- [ ] 额度测试：79/80/94/95/100 边界；reset 后刷新；未知/网络失败；专属窗口；100% 自动返回备选、锁定不换；已有运行不被终止；同等级提示去重。
- [ ] 实现完整链路：启动前额度重新检查，临近用尽时把风险/候选交给 Agent 判断，拒绝已知耗尽的自动目标；人工锁定显示恢复时间；不弹每次选型审批、不唤醒额外路由模型。
- [ ] 把每会话缓存写入/读取/输出/上下文/实际型号接到已有详情和统计页面，真实额度与 token 分开展示。
- [ ] 增加 `e2e/studio/agent-selection.spec.ts` 与 `usage-recovery.spec.ts`；隔离 mock 场景截图检查深浅主题、长型号/中文理由、额度未知提示。

### Task 9: 集成验收、文档与交付

**Files:** `docs/nav/studio.json`、`packages/app/CHANGELOG.md`、`HANDOFF.md` 受影响行、两份本计划文档；新增 `scripts/check-agent-governance-structure.mjs`（语法树检查此次修改的类逻辑行数）。

- [ ] 五项端到端剧本：用户在测试功能开启实验→主控读目录→按任务选择具体型号/high→复用合适会话→交接有界/全文可读→工具按需发现→中断仍计量→临近限额再次派活收到事实并自主选择备选→关闭恢复旧行为且记录保留→重新开启恢复配置。整个过程无额外审批、无额外选型模型调用。
- [ ] 启动隔离测试前设当前 PowerShell 进程 `PriorityClass = 'BelowNormal'`，运行 `npm run typecheck`、本计划相关 Vitest（`--maxWorkers=4`）、`npm run build`；无产品更改后的重复全量跑测。
- [ ] 先用 `node scripts/e2e-related.mjs --why` 核对影响面。本次涉及 protocol/runtime/store/MCP，属于该脚本标记的广泛影响变更；迭代阶段只跑相关用例，最终统一运行一次 `npm run e2e`，沿用仓库 runner 的隔离、锁、BelowNormal 和 4 workers。不绕开 e2e 锁，也不为测试重启正式 Host。
- [ ] `npx vitest run scripts/nav.test.mjs --maxWorkers=4`、`node scripts/check-agent-governance-structure.mjs`、`git diff --check` 通过；检查每个超过 600 逻辑行的被修改类已经分层。导航测试导入 Vitest，不能用 node 直接运行。
- [ ] 输出完整验收清单：5 项全部有结果；mock、静态和真实模型验证分开标明；未进行的真实账户验证不得宣称通过。更新 CHANGELOG 和文档，不自动提交/推送/发布。

## 计划自检结果

- 用户 1→任务 1/2/3/8；2→任务 3/4；3→任务 5；4→任务 6/7；5→任务 2/8。没有降级成仅提示词或只显示提醒。
- 五个 Review Focus 均有具体测试归属；设置、目录、选型、复用、账本类型在首次使用前定义。
- 同对话跨 runtime 切换不另造实现；逐轮快照和未来 handoff 接口是衔接边界，执行前与该方案当前落地情况核对。
- 计划阶段只新增文档；后续用户批准实施。实施全程使用隔离工作区与 mock，不更改真实设置、不重启正式 Host、不改其他任务文件。

## 实施定位与验证记录

- 选型与投递：`features/model-selection/`；`sessions/peer-models.ts` 抽出原型号/权限辅助逻辑。复用沿用 inbox 并重新验证目标目录和权限。
- 提案恢复：`features/taskplans/execution.ts`；工具发现/调用合在 `mcp/tool-dispatch.ts`，审批专用工具保留直接通道。
- 交接/压缩/启动快照：`features/context/`；用量账本和补账分别在 `runtime/claude/turn-usage.ts`、`usage-recovery.ts` 及 `features/stats/recovery.ts`。
- 独立代码审查指出的 13 个重要边界已修正，细项及取舍保存在本工作区 `.superpowers/sdd/agent-model-selection-implementation/progress.md`。
- 完整 Vitest：2455 通过、9 跳过；随后交付前相关测试 55 项通过，最终 MCP/连接/快速命令测试 25 项通过，类型检查通过。新增 Electron 场景 3 项通过；真实 Claude Agent SDK 连接 mock 的中断/去重集成用例通过。全量 e2e 及基线对照结果见下面，不能把单测通过当作界面全通过。
- 没有对真实 Claude 账户执行付费测试，也未自动应用真实历史补账；补账在实验详情中先预览再应用。

## 最终验收记录（2026-12-10）

以下为最终交付状态；前面的逐步清单保留原实施顺序，具体落地文件及取舍以上面的记录为准。

| 用户要求 | 已实现行为 | 验证 |
|---|---|---|
| 1 自主选型 | Agent 选择 A/B/C 和具体型号，目录来自实际渠道，用户指定优先，默认 high，重试幂等 | catalog/launch/policy 测试；Electron 实际 MCP 派活、重试、复用通过 |
| 2 会话复用与主控减负 | 所有权与目标权限复核、inbox 排队、结构化有界交接、全文回读、空闲阶段原生压缩 | launch/reports/phase/plan 恢复测试通过；不支持原生压缩时一次性说明并保留历史 |
| 3 启动输入与工具加载 | 保存真实启动组成；Claude 原生延迟加载；HTTP 精简目录及原权限代理 | MCP 和连接测试通过，HTTP 初始工具定义体积下降至少 40%；Claude 实际 token 降幅未知 |
| 4 中断用量与补账 | 按响应落盘、去重、最终校准、partial/recovered、已知会话历史预览与幂等应用 | 账本、恢复测试及真实 SDK 对 mock 中断用例通过；深色预览界面检查通过 |
| 5 额度预检 | 真实账户额度/渠道余额、共享刷新、80/95 默认提醒、已知耗尽拒绝新派活并提供候选 | quota/preflight/shared-balance 测试通过；不主动终止正在执行的任务 |

- 全量 Electron e2e：336 项中 328 通过、6 失败、2 项重试后通过（`governance-full-e2e.log`）。
- 对原始提交 `214982d2` 的隔离基线复测这 6 项：4 失败、2 通过（`governance-baseline-e2e.log`）。四项为协作白板 `cowork`、远程列表 `remote-task-list`、审阅标记 `review-progress`、发送后滚动 `scroll-on-send`，断言失败与当前分支一致。
- 修复本次引入的旧模式调度工具缓存问题：新增连接级回归先失败再通过。旧模式不冻结身份工具列表，实验模式继续保留稳定代理入口。
- 最终对上述 6 项及新增 3 项复测：5 通过、4 基线同样失败（`governance-delivery-e2e.log`）。新增 3 项、调度及中转重连全部通过，没有把整套界面测试报告为全绿。
- 最终 `npm run typecheck`、构建、导航测试、`git diff --check` 通过；语法树检查 18 个修改后的生产类文件均不超过 600 逻辑行。亮/暗设置截图已检查。
- 代码交付目录：`D:/Work/AMO/AMO-agent-governance`。正式 Host 未重启、真实设置未开启、真实历史未补账，未提交/合入/推送/发布。合入后入口为「设置 → 测试功能 → AI 自主选型与额度优化」。

## 用户追加 GPT Review 的处理

审查会话：`s-48d50b0d-ca84-49d6-a3f0-e58f4eebfc3a`，GPT / high / 只读。初审结论暂不建议合入；未发现 P0。

| 原问题 | 修复与验证边界 |
|---|---|
| P1 首消息失败却标成功 | inbox 保存发送尝试状态；确定未发送可原 itemId 重试，发送结果未知不自动重发；launch 依据消息实际状态判定完成或排队 |
| P1 重启后工具协议改变 | 按原生连接 token 落盘协议和精简工具形状；普通调用不会升级未知连接；重建 Host 正反开关测试通过 |
| P1 小队存在即提前返回 | 小队只作为创建检查点，仍校验请求内容并恢复首消息；模板权限回退在幂等请求登记之前完成 |
| P2 session_send 绕过治理 | 续派与实际 inbox 投递共享工作目录、当前授权、权限和额度预检；保持人明确授权的操作语义 |
| P2 provisional 丢计数 | 临时行、正式行和当前 usage 逐字段最大值在同一事务合并；响应账本与 turn 汇总也在同一事务更新 |
| P2 部分补账不能再补 | 日志来源与完整性分开：source=log、status=partial；保存源指纹，后续日志变化可再次增量恢复 |
| P2 并发 setup 内容冲突 | in-flight 请求同时保存 hash；异步型号解析后重新读取持久记录，拒绝不同内容共用 ID |
| P2 已完成子项额度阻塞重试 | 提案只预检尚需启动/投递的子项；A 已完成后耗尽不阻塞 B 恢复，A 不重复发送 |

另外补齐了子 agent 持久化计量、实际型号/缓存写入/partial、内存状态丢失后响应重放去重；子日志按响应回到原 turn，不把生命周期总量覆盖到最后一轮。复用目录提供真实 context、800 字摘要/全文 ref 和独立分页。启动诊断保留首个测得启动的组成，不混入后来重连定义。历史归属去掉 endedAt 后 1500ms 的宽松窗口；多份日志保守留为未匹配，同 runtimeRef 的重复会话已有数据库唯一约束。

修复后验证：

- 全量 Vitest：2468 通过、9 跳过、3 失败。关闭实验时旧 inbox 返回值的兼容差异随后修复；相关 41 项（含备份超时及端口分配的单独复测）全部通过。
- 暂停竞态与用户授权：保存可信的首消息权限来源，但不授予后续自主续派；投递前异步读取完成后再次检查暂停/归档/撤回/压缩/当前选项。最终 35 项（新定向回归与已有 peer）全部通过。
- Electron 最后一次 4 项通过：实验默认关闭及设置保留、实际模型派活/重试/复用/工具代理、深色补账预览、旧调度流程。
- 真实 Claude Agent SDK 对 mock 集成通过：临时 ID 转正式 ID 后累计计数不回退；子 agent 去重内存清空后重放同响应不双计，型号/cacheWrite/partial 保存。
- 类型检查及结构检查通过，19 个修改后的生产类文件均不超过 600 逻辑行，`git diff --check` 通过。真实供应商额度、付费模型、生产历史补账和正式 Host 重启未执行。
- 日志：`review-full-tests.log`、`review-rerun-tests.log`、`review-pause-final.log`、`review-native-usage.log`、`review-final-typecheck.log`、`review-final-e2e.log`。原 4 项基线界面失败未纳入此次修复。
- GPT 最终只读复核：A/B 两条均已修复，未发现本次限定范围内剩余具体阻断。审查者未运行测试；测试证据来自上述执行侧日志，二者分别记录。

## M2 合入后的集成（2026-12-11）

目标基线 `449bb6763a935defa1b484fccccadab9a72eb95d`，包含 M2、额度显示修复和小队 Orca 重做。原功能提交 `f5949d9a` 已重放到该基线上，没有合并或推送。

- 8 个文本冲突文件：CHANGELOG、sessions/inbox.ts、sessions/service.ts、sessions/terminals.ts、stats/service.ts、claude/turns.ts、migrations.ts、entities.ts。CHANGELOG 保留两边条目；类型保留 M2 的 handoff/model_switch/bindingId，同时增加治理状态。
- inbox 的入箱去重和投递均沿用 M2 SessionLock，重发走 `resendLocked`，不直接绕过交接引擎；保留 M2 的交接失败/不确定状态和稳定 user item ID。治理的权限/额度/暂停复核在锁内完成。用户停止先记录暂停意图，运行时停止仍在锁内执行。
- SessionsFeature 继续持有 HandoffOrchestrator 和 SessionForks；模型辅助逻辑由 SessionPeerModels 分层。M2 移到 inbox 的汇报职责保持原位，接上有界摘要/全文回读。阶段压缩也使用同一锁，用户已有 pendingHandoff 时不抢先压缩。
- M2 第 31 条迁移完整保留；delegation_requests、claude_call_usage 分别为第 32、33 条。新增 v31 升级用例验证原 binding/generation 不变；当前版本断言使用 MIGRATIONS.length。重复 runtimeRef 的旧唯一约束断言改为 M2 命名空间语义及歧义日志拒绝测试。
- Claude turn 使用 `live.applied` 冻结 binding/profile/runtime/model/effort，治理响应写入也检查当前 live/generation。Codex 的 binding/sending 拆分和 generation 路由保持不变。MCP 协议快照随旧 token 轮换一起清理。
- 统计保留 M2 的逐轮冻结归属，缺失型号标未知；历史补账按 turn.bindingId 查旧 Claude runtimeRef 和 home，逻辑会话切到 Codex 后仍可补旧 Claude 轮。启动诊断冻结 binding/generation，不把后续绑定响应冒充首次启动输入。续派检查 pendingHandoff 实际目标渠道的额度。

原始验证结果（TEMP/TMP 均在仓库外，重任务 BelowNormal）：

| 检查 | 原始结果 | 日志 |
|---|---|---|
| `npm run typecheck` | exit 0 | `rebase-final-typecheck.log` |
| `npx vitest run --maxWorkers=4` | 2702 passed、9 skipped、0 failed；340 files passed、1 skipped；197.06s | `rebase-full-tests.log` |
| `npm run build` | exit 0 | `rebase-build.log` |
| nav + test-ports | 7 passed，2 files passed | `rebase-nav-ports.log` |
| 相关 Playwright / studio（清掉 ELECTRON_RUN_AS_NODE，2 workers，0 retries） | 15 passed，0 failed，1.1m | `rebase-related-e2e.log` |
| M2/治理定向集成 | 71 passed，5 files passed | `rebase-integration-tests.log` |

此次 e2e 包含自主选型、历史补账、MCP 读写及审批、MCP 设置、远程文件/MCP、会话传话、调度。没有重跑全量 e2e。测试刷出的截图已全部还原，没有新截图遗留；19 个修改后的生产类文件结构检查通过（均 ≤600 逻辑行）。

baseline 的日志和 test-results 已保留在当前 worktree 的本地忽略目录；`git worktree remove --force D:/Work/AMO/AMO-governance-baseline` 成功，登记已删除。Windows 遗留 `studio/node_modules/@amo-studio/` 下指向已删目录的 junction；补清理命令被自动安全策略拒绝（仅返回 blocked by policy），未继续尝试绕过。

## Neon 合并前复审修复（2026-12-11）

审查输入：工作台报告 `报告/2026-12-11 额度治理合并前复审.md`。本轮在 `de464c5e` 上修复，不再次 rebase；M2 基线仍为 `449bb676`，迁移 31/32/33 的顺序不变。复核由主控另派非 GPT A 档，本记录不代表复核放行。

| 问题 | 修复 | 回归依据 |
|---|---|---|
| P1-1 默认权限错误上限、跨运行时授权、目标默认型号漏检 | 子会话设置仅作创建默认；续派按调用者权限及当前远程上限复核。原首消息授权必须匹配实际目标渠道/运行时；pending 目标用 fillDefaults + modelPrefs 解析后检查型号额度 | neon-permissions.test.ts：显式 write/full 首发及续派、跨运行时允许/拒绝、默认型号专属耗尽窗口 |
| P1-2 跨任务/小队复用、成员身份越过手动边界 | 复用归属按本次 into 严格匹配；只允许 startedPeer，目录同样过滤。desk_task_create 在创建之前拒绝 reuseSessionId | neon-ownership.test.ts：两个方向的任务/小队串用、manual/semi 人自建成员；desk/squads.test.ts：不遗留空任务 |
| P1-3 工作台传话绕过预检、解冻用户停止 | 实验开启时 desk_message 走共享预检和 inbox；自动消息不调用 resume，人停止后排队。关闭实验的直接传话也在运行时发送之前拒绝已暂停会话。sendMessageLocked 区分人和带原始 origin 的代理消息 | desk/squads.test.ts：开启/关闭两种状态下停止边界、暂停与队列、人的明确恢复、额度/权限/远程限制 |
| P2-1 sending 崩溃卡住 | watch 恢复持久 inbox 时将遗留 sending 转 unsent/unknown 并提示，稳定 ID 重试拒绝盲目重发 | inbox-recovery.test.ts |
| P2-2 report_read 发现时缺失 | 实验开启时绑定前也公布完整定义，执行仍要求当前 caller；关闭后已保存报告仍可读 | governance-connection.test.ts：Codex/DSH/Antigravity 预绑定与绑定后 |
| P2-3 Antigravity 发现身份 | 原生 start/fork 签发带 runtime 的 discovery token；不错误授予仅 Codex/DSH 支持的 FastShell | antigravity-runtime.test.ts、MCP 连接测试 |
| P2-4 空子 agent turn 停在 running | 创建初始 turn 时即登记到子用量状态，结束事件即使没响应也能关闭该轮 | Claude SDK mock 集成：无 usage 子任务失败后 turn 为 failed |
| P2-5 关闭实验仍落状态、压缩目标不受支持、空任务 | 新关闭态不写 governanceReady 或 full 模式连接 KV；内存快照保留同进程切换语义，旧 compact 兼容记录到安全重连才清。压缩前后过滤 terminal/remote/sub。选型未开启/legacy/未就绪在任务分配前拒绝，额度等待后再核对 | governance-connection、context/policy、desk/squads 及 Claude SDK mock 测试 |

所有 P1 都补了定向回归；本轮五个 P2 均处理，没有将明确缺陷降级为后续事项。首次红灯与修复过程日志保留在 worktree 忽略的 `neon-*.log`；其中首次 P1 绿灯尝试的 1 项失败是测试缺少完整 legacy 设置字段，修正夹具后通过。

提交前补查关闭态的停止语义：`neon-disabled-pause-red.log` 证实旧直接入口仍返回 start；将代理发送的暂停检查移出实验门控，并以新回归验证关闭实验也不能唤醒会话。该补查后重新完成下述最终检查。

本轮验证（TEMP/TMP 在仓库外，重任务 BelowNormal）：

| 检查 | 原始结果 | 日志 |
|---|---|---|
| `npm run typecheck` | exit 0 | `neon-final-typecheck.log` |
| P1/P2 定向测试 | 150 passed，19 files passed，20.67s | `neon-targeted-tests.log` |
| 关闭态暂停修复及小队回归 | 38 passed，1 file passed，19.56s | `neon-disabled-pause-green.log` |
| `npx vitest run --maxWorkers=4` | 2729 passed、9 skipped、0 failed；343 files passed、1 skipped；198.26s | `neon-final-full-tests.log` |
| `npm run build` | exit 0 | `neon-final-build.log` |
| nav + test-ports | 7 passed，2 files passed | `neon-final-nav-ports.log` |
| 相关 Playwright / studio（清掉 ELECTRON_RUN_AS_NODE，2 workers，0 retries） | 18 passed、0 failed，1.2m | `neon-final-related-e2e.log` |

全量单测包含真实 Claude SDK 对本地 mock 的集成，无付费模型调用；正式 Host 未重启、实验设置未改、真实历史未补账。结构脚本检查 20 个本分支修改的生产类文件均 ≤600 逻辑行，`git diff --check` 通过。

相关 e2e 覆盖自主选型、历史补账、MCP 读写/审批/设置、远程文件/MCP、会话传话、调度、工作台派活及小队创建。没有重跑全量 e2e；全部测试截图已还原，没有新增截图遗留。

## Neon 修复复核：跨运行时与手动重发（2026-12-11）

复核报告：工作台 `报告/2026-12-11 额度治理修复复核.md`，对象 `0e91009f`。前序 P1-2/P1-3 核心边界和五个 P2 获认可；本轮针对剩余一个 P1 与两个 P2 修复，不改 M2 迁移及绑定代际结构。

| 问题 | 最终处理 | 回归边界 |
|---|---|---|
| P1 跨运行时权限自锁 | `validatePeerReuse` 不再用无级别的创建权限函数当上限；无显式要求时直接将目标权限与调用者实际运行时/权限比较。有明确请求或可信首消息授权时保留其上限 | 新四运行时夹具，覆盖 Codex↔Claude、两者→Antigravity/DSH 的 write/full 首消息、session_send、desk_message、无 permission 复用；额外覆盖 desk_session_start 和 pendingHandoff |
| P2 人重发带 origin 的消息被误拦 | 操作者取自本次调用，旧消息 origin 不决定操作权限；inbox 自动投递显式标记 session/studio。人可在暂停时立即发送或重发单条消息，`userItemId` 重试不恢复其余队列 | M2 编排测试在实验开启/关闭下分别覆盖 sendNow/resend、稳定 itemId 和仍暂停的其他 held 消息；session/studio 自动调用仍拒绝 |
| P2 远程/pending 授权放大与默认设置污染 | 远程权限独立作为额外上限；pending.options.permission 不再被当作调用者授权。仅 pending 目标使用 fillDefaults；已有目标和调用者的隐式权限读取 runtime.choices，不读取已叠加 modelPrefs 的 config.choices | read-only 调用者遇 full 远程授权/full pending 仍被拒；full 调用者仍受窄远程上限限制；四运行时的已有目标/调用者不随新建默认权限变宽 |

新多渠道夹具只模拟供应商 I/O；选择目录、任务归属、收件箱、M2 交接和 SQLite 存储均走真实实现。首轮红灯 34 failed / 62 passed（其中四项是测试对已省略 undefined 字段的断言写法，随后修正）；首次类型检查发现测试夹具的 readonly 参数和必填字段缺失，补齐后通过。生产修复后定向回归 184 passed / 12 files，20.63s（`neon2-targeted-final.log`）；类型检查 exit 0（`neon2-typecheck-final.log`）。

最终验证（重任务 BelowNormal，TEMP/TMP 在仓库外，Vitest 最多 4 workers）：

| 检查 | 原始结果 | 日志 |
|---|---|---|
| 全量 Vitest | 2781 passed、9 skipped、0 failed；344 files passed、1 skipped；206.32s | `neon2-full-tests.log` |
| 构建 | exit 0 | `neon2-build.log` |
| nav + test-ports | 7 passed，2 files passed | `neon2-nav-ports.log` |
| 相关 Electron / studio（2 workers，0 retries） | 18 passed、0 failed，1.2m | `neon2-related-e2e.log` |

Electron 已清除 ELECTRON_RUN_AS_NODE；覆盖选型、补账、MCP 读写/审批/设置、远程文件/MCP、会话传话、调度、工作台与小队。生成截图已全部还原/删除。`git diff --check` 通过；20 个本分支修改的生产类文件均 ≤600 逻辑行。没有付费模型调用、正式 Host 重启、真实设置修改或真实历史补账；没有重跑全量 e2e，独立复核仍由主控安排。
