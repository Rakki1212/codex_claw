# 架构设计

## 目标

构建一个“交互形态参考 OpenClaw、底层运行时改为 `codex app-server`”的本地单用户 Agent 工作台。

当前版本的目标边界很明确：

1. 稳定托管多个 Codex 会话线程
2. 提供本地 Web 聊天主界面
3. 支持飞书与 Telegram 接入
4. 用最少依赖完成可长期运行的本地服务

## 总体分层

### 1. Web 层

- 纯静态 `HTML / CSS / TypeScript`
- 主界面采用单主线布局：
  - 左侧：工作区、会话、IM 状态
  - 中间：聊天主区域
  - 右侧：工作区设置、定时任务、活动轨迹
- IM 渠道管理独立放在 `im.html`
- 数据获取走 REST，流式更新走 SSE

### 2. 服务层

- HTTP 服务统一暴露工作区、会话、消息、IM 渠道、binding 等 API
- 负责连接前端、运行时、持久化和 IM 适配层
- 将 Codex 通知映射为前端和 IM 可消费的会话状态
- 负责工作区配置更新后触发 thread 重建

### 3. 持久化层

- SQLite 文件：`data/codex_claw.sqlite`
- 工作区目录：`data/workspaces/<workspace-name>/`
- 日志目录：`data/logs/`
- 持久化对象包括：
  - `workspaces`
  - `conversations`
  - `messages`
  - `activities`
  - `im_channels`
  - `im_bindings`
  - `scheduled_tasks`
  - `scheduled_task_runs`

### 4. 运行时层

- 单个 `codex app-server --listen stdio://`
- 通过 JSON-RPC 与 `codex app-server` 通信
- 关键调用：
  - `initialize`
  - `thread/start`
  - `turn/start`
  - `turn/interrupt`
- 一个 conversation 对应一个 Codex thread
- thread 丢失时会自动检测并重建

### 5. IM 层

- `IMManager` 统一管理渠道生命周期、入站消息路由、回发同步
- 飞书默认使用官方 SDK 的 `WebSocket` 长连接模式
- Telegram 使用轮询模式
- 外部 chat 通过 binding 映射到本地 conversation
- 飞书回发优先使用可更新卡片，并带节流和续卡机制

### 6. 调度层

- 定时任务独立成表，但目标始终绑定具体 conversation
- 通过 cron 表达式计算下一次执行时间
- 轮询到期任务后，直接复用 `runtime.sendUserMessage`
- 自然语言定时请求先经过 intent handler；如果请求里包含“飞书文档归档 + 授权”这类 setup 要求，会先执行一次初始化，再创建后续定时任务
- 支持会话内创建和全局页面管理
- 任务运行锁持久化到 `scheduled_tasks`，避免重复触发
- 每次调度结果写入 `scheduled_task_runs`
- 漏跑策略支持 `run_once / skip / catch_up`
- 运行记录显式区分“调度投递结果”和“会话最终完成结果”

## 关键设计决策

### 为什么使用 `codex app-server`

不用 `codex exec`，原因是：

- 有显式 thread 概念，适合长期托管会话
- 有 turn 生命周期，适合中断和运行状态管理
- 有结构化通知，便于做 SSE 流式回显和活动轨迹
- 可以统一承接 Web 与 IM 两类入口

### 为什么单进程托管多个会话

- 降低运行复杂度
- 避免每个会话都起独立 Agent 进程
- 统一接收通知、统一写库、统一做 IM 回发

### 为什么工作区是一级对象

工作区不是视觉分组，而是运行配置边界。每个工作区绑定：

- `cwd`
- `model`
- `sandbox`
- `approvalPolicy`
- `developerInstructions`

这样不同任务可以在不同执行策略下运行，而不是所有会话共享一套环境。

### 为什么默认使用高权限执行策略

默认工作区执行策略是：

- `sandbox = danger-full-access`
- `approvalPolicy = never`

原因不是激进，而是本项目的核心使用场景是“本地单用户 Agent”。如果默认落在强沙盒里，网络请求、第三方 CLI、工作区外访问会频繁失败，主链路不可用。

### 为什么保留 binding，而不直接把 chat 映射为会话

这是内部路由模型，不是用户心智模型。

保留 binding 的原因是：

- 一个渠道可能接多个群聊/私聊
- 一个外部 chat 需要稳定复用同一个 conversation
- Web 与 IM 入口都需要落到统一的会话对象
- 定时任务也要落到统一的会话对象，而不是新开一套执行上下文

产品层已经尽量把这层自动化：

- 飞书/Telegram 首次来消息时自动创建 conversation
- 自动创建 binding
- 默认无需手工绑定

## 运行时主链路

### Web 消息链路

1. 前端调用 `POST /api/conversations/:conversationId/messages`
2. 服务层把用户消息写入 SQLite
3. Runtime 为 conversation 创建或复用 thread
4. 调用 `turn/start`
5. Codex 通知持续写入草稿回复和活动轨迹
6. 服务通过 SSE 把更新推给前端
7. turn 完成后固化 assistant 消息

### IM 消息链路

1. 飞书或 Telegram 适配器收到外部消息
2. `IMManager` 按 `channelId + externalChatId` 查找 binding
3. 如果不存在，则自动创建 conversation 和 binding
4. 将文本投递到对应 conversation
5. Runtime 正常产出 assistant 回复
6. `IMManager` 监听 conversation 更新并回发到对应 chat

### 定时任务链路

1. 用户在当前 conversation 下创建定时任务，或在全局页面管理已有任务
2. 任务持久化到 `scheduled_tasks`
3. 调度器按 cron 计算 `nextRunAt`
4. 到点后调用 `runtime.sendUserMessage(conversationId, prompt)`
5. 调度结果和失败原因写入 `scheduled_task_runs`
6. 后续执行、SSE、IM 回发都走原有 conversation 主链路

## 数据模型

### Workspace

- `id`
- `name`
- `cwd`
- `model`
- `sandbox`
- `approvalPolicy`
- `developerInstructions`
- `createdAt`
- `updatedAt`

### Conversation

- `id`
- `workspaceId`
- `title`
- `threadId`
- `currentTurnId`
- `status`
- `draftAssistantText`
- `lastError`
- `createdAt`
- `updatedAt`

消息和活动轨迹单独存表，不内嵌在 conversation 中。

### Message

- `id`
- `conversationId`
- `role`
- `text`
- `createdAt`

### Activity

- `id`
- `conversationId`
- `kind`
- `title`
- `detail`
- `status`
- `createdAt`

### IMChannel

- `id`
- `type`
- `name`
- `config`
- `status`
- `lastError`
- `cursor`
- `createdAt`
- `updatedAt`

### IMBinding

- `id`
- `channelId`
- `externalChatId`
- `conversationId`
- `lastIncomingUpdateId`
- `lastOutgoingMessageId`
- `createdAt`
- `updatedAt`

### ScheduledTask

- `id`
- `workspaceId`
- `conversationId`
- `title`
- `prompt`
- `cron`
- `timezone`
- `status`
- `missedRunPolicy`
- `lastRunAt`
- `nextRunAt`
- `lastError`
- `activeRunId`
- `lockedAt`
- `createdAt`
- `updatedAt`

### ScheduledTaskRun

- `id`
- `taskId`
- `triggerSource`
- `scheduledFor`
- `startedAt`
- `finishedAt`
- `status`
- `detail`
- `error`

## 事件映射

Codex 通知到 UI/IM 的映射关系：

- `turn/started` -> conversation 进入 `running`
- `item/agentMessage/delta` -> 更新草稿回复
- `item/started` / `item/completed` -> 追加活动轨迹
- `turn/completed` -> 固化 assistant 消息并结束本轮
- conversation 更新 -> 触发 IM 回发同步

## 可观测性

### 日志

- 服务端日志同时输出到终端和 `data/logs/app.log`
- 日志按大小轮转
- 定时清理旧日志

### 健康检查

- `GET /api/health` 返回服务、Codex runtime、日志路径等基础状态

## 已知边界

当前明确不做：

- 用户认证
- 团队权限
- 计费
- 自定义 MCP 管理 UI
- 多运行时 / 多 provider 调度
- 复杂审批流 UI

当前仍待继续收口的方向：

- 进一步隐藏 `channel / binding / conversation` 等内部概念
- 补飞书真实群聊/私聊的持续联调验证
