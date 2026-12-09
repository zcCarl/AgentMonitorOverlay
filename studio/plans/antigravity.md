# Google Antigravity 渠道

状态：待真实 Google 账号对照验收

2026-12-09 用户确认按 T3 Code 的完整 Antigravity 渠道对齐。Studio 提供 CLI 安装与更新、Google 登录和多账号、模型与思考等级、会话恢复和分支、流式工具输出、权限审批、附件、订阅额度。基础是 Google 官方 `agy acp`，参考 T3 Code 的 Windows 行为。实际验收时使用同一个 `agy` 版本和 Google 账号。

## 实现

- Host 安装 Google 发布的 Windows CLI。每次更新写到新目录，通过切换活动版本供新进程使用。单个账号可指定本机的 `agy.exe`。安装包和账号状态放 Studio 数据目录。Google 登录在浏览器完成，CLI 负责身份验证。API Key 使用 Windows 加密存储。设置与 REST API 只返回登录状态。
- 个人 Google 登录按账号隔离。Gemini Enterprise 使用 Windows 当前的企业登录。Studio 绑定该登录，断开时保留 Windows 凭据，避免影响本机的官方 CLI 和 T3 Code。
- `runtime/antigravity/` 接入 ACP。独立账号的选项进入现有模型列表。ACP 负责模型及思考等级、会话续接、工具和审批。AMO 保留自己的会话记录和工具。分支重建保留的历史上下文。权限配置同时遵守 AMO 的子会话和远程协作上限。
- 设置 → 模型提供 Antigravity 安装、账号和登录状态。复用正常的模型、思考等级与额度控件。审批展示 ACP 返回的实际操作，图片、PDF、文本和音频按运行时声明发送或作为文件引用交给 agent。

## 验收

- [x] 用替身覆盖下载取消、失败回退、账号隔离和登录回调。
- [x] 用替身跑 ACP 会话，包括模型选择、审批、附件、停止和断开后续接。
- [x] 验证账号启停状态立即反映在模型列表，既有会话记录随任务保留。
- [x] 用官方 Windows x64 包验证下载、校验、握手和卸载，用 Electron 截图验收设置页。
- [ ] 使用同一个 Google 账号和 CLI 版本对比 T3 Code 与 AMO 的模型、权限和额度。需要用户完成浏览器登录。
