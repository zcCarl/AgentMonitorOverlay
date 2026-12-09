# 全部界面按 Orca 重写

> 状态：进行中（2026-12-08 开工）。上一步的工作台接入见 `plans/orca-workbench.md`，其中「保留经典布局」一条被这里取代。
> 12-09 停在：阶段 1、2 做完（经典布局已删，外壳是 Orca 的标题栏、侧边栏、标签条、状态栏），e2e 全部改到工作台上；阶段 3–5 先做了「换变量」这一步（见下文「旧页面先换变量」），所有窗口已是 Orca 的配色、字体、圆角、按钮、勾选框、下拉框和菜单，还没有逐页改成 Tailwind 组件。阶段 6 只删了经典布局的代码（顶栏、左栏的宽度和折叠、页脚），旧变量和 `data-layout` 那块还在。教程（`docs/tutorial/`）的示意图还画着经典布局，只改了文字里的按钮名，要照工作台重画。第一批提交是 e6aa23df，之后的没提交。

> 12-09 晚：阶段 3–5 的 UI 包部分做完：44 个页面样式表的规则全部变成元素上的 Tailwind 工具类（见下文「页面样式换成工具类」），14 个文件删掉，其余只剩变量、关键帧、元素规则和少数在 className 以外设的类。中转客户端 `relay-ui` 的 `styles.css` 同样换完（它的构建加了 Tailwind：`src/tailwind.css` 只有主题和工具类、没有 preflight；`legacy` 层的插件挪到 `packages/ui/legacyLayer.ts` 两边共用），要 `npm run release -- relay-service` 才到用户手里，还没部署。还没做：阶段 6。

## 用户决定

- 2026-12-08：现在的工作台视觉和动效「和 Orca 差得还远」，要完全复刻 Orca，可以重写；AMO 所有功能界面都按 Orca 的视觉表现重做。
- 2026-12-08：引入 Orca 同款技术栈：Tailwind v4、Radix（shadcn new-york 风格的组件）、tw-animate-css、class-variance-authority、tailwind-merge、lucide 图标。设计变量、动效和基础组件从 Orca 源码移植，不是照着截图仿。
- 2026-12-08：范围是 UI 包里的全部工具：Studio、Reviewer、便签、平台、中转客户端（`relay-ui`）。
- 2026-12-08：去掉经典布局（顶栏 + 看板），只留 Orca 工作台；看板、画布、设置等原来的页面都作为工作台里的标签页存在。
- 2026-12-08：在当前分支（master）上做，不另开分支。

对照版本仍是 Orca [15cbff3](https://github.com/stablyai/orca/tree/15cbff3d8141537886b678987b01f1cf7e3e4944)（MIT，Copyright (c) 2026 Lovecast Inc.，已在 `THIRD_PARTY_NOTICES.md`）。本机参考副本在仓库外的 `C:\Users\Administrator\code\orca-ref`，不进仓库。品牌、图标和应用名用 AMO 自己的。

## 做法

**为什么不继续手写 CSS**：Orca 的样子来自 shadcn 组件（按钮、菜单、对话框、提示、标签条）上一层层的 Tailwind 类和 `main.css` 里的 5700 行变量与动效。手抄成 AMO 的类名只能做到「像」，菜单弹出、焦点环、悬停渐变这些细节对不上，也跟不上 Orca 以后的改动。同一套技术栈可以直接搬组件源码。

**过渡期两套样式共存**：
- Tailwind 只引入 `theme` 和 `utilities` 两层，不引入 preflight。preflight 会把 AMO 现有 52 个 CSS 文件依赖的默认样式全部清掉，等所有页面迁完再打开。
- Orca 和 AMO 都用 `--border`、`--primary`、`--muted` 这类名字，含义不同。Orca 的变量在 `workbench/orca/theme.css`，12-09 起对所有窗口生效（不再看 `data-layout`），AMO 的旧变量由它派生，见下文「旧页面先换变量」。`workbench/workbench.css` 里还有一块按 `data-layout="workbench"` 设的工作台专用值，全部迁完后和 AMO 的旧变量一起删。
- 组件放 `packages/ui/src/orca/`：`ui/`（从 Orca `components/ui/` 移植的基础组件）、`lib/cn.ts`、`styles/`（从 `main.css` 拆出的变量、动效、滚动条）。

**旧页面先换变量**（2026-12-09）：还没改写的页面（任务页、看板、设置、Reviewer、便签、平台、中转客户端）读的是 AMO 自己的变量（`--bg`、`--panel`、`--text`、`--r-btn`……）。`workbench/orca/theme.css` 末尾把这些变量全部指到 Orca 的变量上（没有对应的颜色用 Orca 的前景和背景按比例混出来，一份规则同时管深浅色），`workbench/orca/pages.css` 再把共用控件（`.btn-primary`、`.btn-ghost`、`.field`、`.chip`、菜单、对话框）画成 Orca 的 Button / Input / ToggleGroup / DropdownMenu / Dialog。这样一步让所有窗口先变成 Orca 的样子，之后再逐页换成 Tailwind 组件，换完一页删一页的旧样式。
- 两个文件不再挂在 `data-layout="workbench"` 下：经典布局没了，其它工具也要同样的样子。每个入口（`main.tsx`、`notes-main.tsx`、`platform-main.tsx`、`reviewer-main.tsx`、中转的 `relay-ui/src/main.tsx`）在 `controls.css` 后引 `theme.css`，最后引 `pages.css`。
- `pages.css` 的选择器都以 `html` 开头：Vite 会把几个窗口共用的样式拆成自己的块，引入顺序保证不了谁在后面；多一个元素选择器，就能压过页面样式里同样的类，同时仍输给页面里更具体的写法（归档按钮的红色悬停、某个对话框的宽度）。不用新的 cascade layer，是因为 layer 会连这些更具体的写法一起压掉。

**类名撞车**（2026-12-09）：Tailwind 扫全部源码生成工具类，AMO 自己的类名碰上工具类名就被它改了样子（`hidden` 把设置里隐藏的渠道整个藏掉，`static` 把定位改成 static）。已把 AMO 的 `hidden`、`static`、`inline` 改成 `is-hidden`、`is-static`、`is-inline`。Orca 的 `orca.css` 不在 layer 里，比 AMO 的样式优先：它给 `.titlebar` 定了 36px 高，把书签、Reviewer、查看器这些窗口共用 `titlebar` 类的标题栏截掉了，现在那条规则排除了 AMO 自己的窗口头。新写 AMO 类名时避开 Tailwind 的工具类名（`block`、`flex`、`grid`、`hidden`、`static`、`inline`、`group`、`grow`……）。

**e2e 跟着换**（2026-12-09）：e2e 以前在经典布局里跑（`AMO_STUDIO_INITIAL_LAYOUT`），经典布局删了以后全部改到工作台上。「+ 新任务」→ 侧边栏的「新建任务」（`new-task`）；「+ 添加项目」→ 侧边栏的「添加项目」；「画布」→ `nav-canvas`；顶栏的 `topbar-*` 测试编号留在状态栏上。`e2e/support/studio.ts` 里的几个帮手管工作台和经典布局的差别：
- `skipHiddenTabs`：工作台把切走的标签页留在页面里（隐藏），同一个测试编号会出现两次；`launchStudio` 让 `page.getByTestId / getByLabel / getByPlaceholder / getByTitle / getByText` 跳过隐藏标签页里的元素（`getByRole` 本来就跳过）。
- `scopeNav` / `closeScopeNav`：置顶、折叠、排序、分组、右键菜单都在「管理项目与专题」对话框里，用例先打开它再在里面找；点一行会打开那个范围的看板并关掉对话框，只做了检查或右键编辑的要自己关。
- `backToBoard` / `backToTab(page, 页面种类)`：「返回看板」「返回画布」「返回全景」变成选中那个页面的标签（标签上有 `data-view`）。
- `taskAction`：书签、复制编号、归档、专题这些任务操作在任务的「⋯」菜单里。
- 任务名、状态、专题、项目、编号和会话名、会话编号在检查器（任务页的右栏）顶上；检查器关着时，会话头里还有 `task-title` 和 `task-status`。测试默认开着检查器、开着会话列表（`taskSidebar`，`amo.workbench.sessions`）。
- 这台机器 12-09 装了 codex CLI（`npm install -g @openai/codex`，用户同意的），用 codex-mock 的用例能跑了。

**页面样式换成工具类**（2026-12-09，阶段 3–5）：一万多条声明逐页手改不现实，用一次性的转换脚本做（脚本不进仓库，做法记在这里，以后照着改）：
- 每条规则挑一个「目标类」（选择器里最右边、自己有规则的页面类），其余部分变成变体：`.a:hover` → `hover:`，`.wb-tab-panel .a` → `[.wb-tab-panel_&]:`，`.a button` → `[&_button]:`，`@container pane (max-width: 560px)` → `@max-[560px]/pane:`。这样特异性和原来一样。类名本身留在元素上，e2e 和代码里的 `querySelector` 还靠它。
- Tailwind 按属性排序，不按样式表顺序：`[border:…]`、`[font:…]`、`[background:…]` 这类简写会排在 `border-color` 之类长写后面，所以碰上同族长写时拆成长写；同一元素上两条特异性相同、可能同时生效的规则，后写的那条加 `:not(amo-x)`（多一个元素的特异性，匹配所有元素），保住原来的胜负。共用控件（`btn-ghost`、`field`、`chip`）还在 `legacy` 层，页面工具类会盖过它们；原来共用控件赢的地方，把共用控件那条写成工具类补在元素上。
- 只在 className 以外出现的类（`<body>` 上的 `focus-mode`、通过 props 传的 `mark-ds`、`turn`、HTML 字符串里的类）保留原规则，放在样式表自己的 `@layer utilities {}` 里（`vite.config.ts` 不把它包进 `legacy`），和工具类按特异性比。
- `workbench/orca/pages.css` 里给页面类的 Orca 样式也合进了工具类，文件本身原样留着：中转客户端没有 Tailwind，还在引它。`review/floatbox.css` 同理（中转客户端用 FloatBox）。`tracks/tower/tower.css` 是 three.js 页面，不动。
- e2e 里 `toHaveClass(/x/)` 改成整词匹配：类名串里多了工具类，`/selected/` 会撞上 `[&.selected]:…`。
- 新写界面直接用 Tailwind 和 `orca/components/ui`；转换出来的长类名串以后改到哪页顺手收拾成 Orca 组件的写法。

中转客户端（12-09 晚）照同样的做法：它从 Studio 引的 `base.css`、`pages.css` 当共用控件不动；它自己的 `.md p`、`.md h3` 这类 Markdown 规则因为 Markdown 内容从字符串来而留在 `@layer utilities`，排在 Tailwind 的工具类后面，同特异性时会压过外层写在元素上的 `[&_p]:`，原来靠先后顺序赢的外层（`.cw-goal p`、`.help-part h3`）加了 `:not(amo-x)`。以后再有这种「留下的类 + 外层后代规则」也要这样查。

**移植时的规矩**：
- 保留 Orca 的类名组合、尺寸、时长和缓动，只改数据来源和文字（中文）。删掉 AMO 用不到的分支（插件主题、窗口材质、移动端）。
- 组件文件开头注明来自 Orca 的哪个文件。
- `prefers-reduced-motion` 和 Orca 的 `data-reduce-effects` 都关掉动效。

## 阶段

| 阶段 | 内容 | 验收 |
|---|---|---|
| 1 基础 | 装依赖；Vite 接 `@tailwindcss/vite`；移植变量（浅/深色）、字体、动效关键帧、滚动条；移植基础组件：Button、Input、Textarea、Select、DropdownMenu、ContextMenu、Dialog、AlertDialog、Popover、Tooltip、Tabs、Switch、Checkbox、Badge、Separator、ScrollArea、Command、Sonner | typecheck、build；一页组件样张截图对照 Orca |
| 2 外壳 | 去掉经典布局；工作台外壳（标题栏、侧边栏、标签条、分屏、状态栏）按 Orca 的 `app-shell`、`sidebar`、`tab-bar`、`tab-group`、`status-bar` 重写 | e2e workbench；深浅色截图 |
| 3 会话 | 任务页、对话、输入框、工具输出、审批、提问卡片按 Orca `native-chat`、`task-page` 重写 | e2e taskpage |
| 4 其余 Studio 页面 | 看板、新建任务、画布、Focus、设置、Git Review、文件预览、终端、浏览器、Bots 等 | 各自 e2e；截图 |
| 5 其它工具 | Reviewer、便签、平台、中转客户端 | 各 Playwright project |
| 6 收尾 | 打开 preflight，删 AMO 旧变量和旧 CSS、`data-layout` 开关；更新 `docs/nav/` | `npm run verify`、全量 e2e |

每个阶段单独提交（用户要求时），CHANGELOG 写进各包「下一版」。
