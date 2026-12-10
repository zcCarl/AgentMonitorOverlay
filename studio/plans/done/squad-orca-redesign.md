# 小队界面 Orca 完整改造

状态：实现做完，待领队安排独立审查；未合入。用户于 2026-12-10 批准推荐方案完整实施。

目标：全部小队界面采用现有 Orca 组件与 tokens，稳定双栏 / 窄窗单面，四种创建入口共享字段且保留归属语义。
方案依据：工作台 AMO维护/S1-小队界面方案.md（十节全文）；本文件记录已批准决定，覆盖其第八节范围及第九节验收矩阵。由当前执行会话连续实施，领队安排独立审查，不重复请求开工批准。

## 约束与结构

- 只在 AMO-quota 的 feat/squad-orca-ui 修改产品；保留 Q1 分支。无正式 Host 重启、真实数据操作、打包发布推送或合入。
- 复用 React、Tailwind v4、Radix、Orca Button/Input/Command/DropdownMenu/Collapsible/Modal；不添加 UI 库，不改全局主题，不堆高优先级 CSS。
- 字体与浅深 tokens 原样使用。成员列默认300、拖动260–420；容器1000以上双栏，780–999依检查器切换，780以下单面。
- Task/Session/Squad 创建与权限不改。已有有效 task.leadSessionId 保留，新队伍只沿用项目，不自动归属原任务或专题；重大后端问题先交领队。
- 保留聊天/审批/档位/附件/MCP/草稿/多窗口/关注/深链接/中文输入与键盘行为。视图按职责拆分，不继续增大巨型文件。

## 实施任务与文件

### 1. 加载与统一创建表单

- [x] 先用隔离 e2e 复现 GET squads 失败永久加载、已有主控提示错误、独立队名缺失。
- [x] 从 desk/SquadsPanel.tsx 抽 useSquads.tsx：返回 data/setData 兼容通道及 loading/error/retry，保留旧数据，忽略卸载旧请求。
- [x] desk/SquadStart.tsx 拆字段与弹层职责；共享 SquadFields：模板搜索/用途/错误、独立小队名、派活工具。验证模板删除/损坏时禁用提交但保留草稿。
- [x] newtask/NewTaskPage.tsx 将建任务/起小队与模板分离，保留 draft.ts/view.tsx 请求组装；普通任务与小队字段、按钮和后果描述明确。任务内起队显示只读项目；设领队显示现有会话和真实主控后果。
- [x] e2e/studio/desk-squads.spec.ts 与新增 squad-orca.spec.ts 覆盖四入口创建数量、归属、命名、立即发送和落点，失败重试保留输入。

### 2. 稳定工作区与成员操作

- [x] squads/SquadPage.tsx 拆 Header/SessionDetails/ArchiveSection，独立归档确认；共享设置/更多菜单，停止与回答保留显式入口。
- [x] SquadTree.tsx、NavSquads.tsx 采用 Orca 导航行、状态图形与文字；保留层级/关注/折叠计数/长事项详情。稳定交互中的排序。
- [x] ModeButton.tsx/ModeMark.tsx 用 Radio 菜单，SquadTopic.tsx 用搜索列表；保持即时提交和错误回滚。
- [x] desk/SquadsPanel.tsx 管理活跃/归档/模板折叠区、单队摘要和详情，固定标题与底部；PillCheck保留语义。
- [x] squads.css/desk.css 删除被替代规则，仅保留必要布局；FocusSquad.tsx/canvas/cards.tsx 复用状态语义，不重造整页。

### 3. 聊天、待处理与动态

- [x] LeadFeed.tsx 与 SessionThread.tsx 接线：聊天/动态同一稳定阅读区，完整记录可定位原轮，保留输入与滚动状态；来源失败重试。
- [x] LeadDock.tsx、SquadNeeds.tsx：完整问题唯一展开位置，列表摘要定位；草稿跨切换保留。复用问题控件样式，选项长文换行。
- [x] LeadWords.tsx 通知按事项更新与历史不变；小结轻量可折叠，定位动态，确认不改变问题/卡住状态。
- [x] lead-talk.spec.ts、squad-view.spec.ts 及 model/leadTalk 单测验证回答路由、档位、撤回编辑、动态完整轨迹、关注/深链接。

### 4. 验收与交付

- [x] 在当前构建复用工作台 s1-audit.spec.ts 的同组 mock 数据拍前后对照；扩展6–12成员、两层子会话、3问题、长名/路径/错误、审批/交接/卡住。
- [x] 浅/深主题（computed值）、820×720、420px内容、125%缩放；聊天/动态/详情/批注、四创建路径、管理/专题/归档恢复、Focus/画布/搜索/需要你跳入全部逐项验证。
- [x] 模板空/损坏/删除、网络重试、模型不可用、附件失败、已有主控及无效会话限制；菜单键盘与焦点、草稿保留、无横向溢出。
- [x] BelowNormal、vitest maxWorkers=2、Playwright workers=1–2，测试端口47900–47999；针对性测试、typecheck/build通过后人工看截图。
- [x] 更新导航与CHANGELOG下一版，完成时计划移入done；只提交本次文件，不合master。工作台S1-实施.md列范围矩阵、原始测试结果、截图绝对路径和未验证项，handoff给领队审查。

## 容易遗漏的验收重点

1. 模板更新或重连不可清空已写名字、消息、附件；任务/小队模式来回切换保留草稿（任务1）。
2. 当前问题撤回/编辑、并发回答后不能提交旧卡片；成员与领队不出现两张完整卡（任务3）。
3. 窄窗通知深链自动切到能处理问题的页面，折叠祖先展开；检查器不把聊天压没（任务2/3）。
4. 运行/等待时树行不在用户操作菜单或答题中突然换位；交接不叫完成（任务2）。
5. 自有/任务内会话归档范围不同，已有主控不得被设领队覆盖；恢复失败留在原页（任务1/2）。

自查：方案第八节八类文件与第九节十一行矩阵均已映射到以上任务；无后端语义改造，审查由领队协调。

验证边界：回归使用隔离 mock Host；真实模型、跨电脑远程副本和长时间运行稳定性不由本次测试代替。未改变后端限制与权限规则；完整测试结果与现场截图见工作台 S1-实施.md。
