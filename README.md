# Codex Claw

[English](./README.en.md)

一句话描述：`codex_claw` 是一个参考 OpenClaw 交互形态、但底层运行时改为 `codex app-server` 的本地多会话 Agent 工作台。

## 项目定位

它的目标很明确：

- 用单个 `codex app-server` 稳定托管多个会话线程
- 提供本地 Web 聊天界面
- 把工作区、会话、消息、活动轨迹、IM 渠道统一落到本地 SQLite
- 支持 Telegram 和飞书接入

当前它更接近一个“可长期跑在本机上的单用户 Agent 服务”，而不是面向多人协作的平台产品。

如果你希望系统自动创建飞书归档文档并授予你权限，需要提供一个默认飞书邮箱。当前支持两种来源：

- 环境变量：`DEFAULT_FEISHU_MEMBER_EMAIL`
- 工作区本地配置：`data/workspaces/*/config.json` 中的 `feishu.recipient_email`

## 核心能力

- 多工作区：每个工作区有自己的 `cwd / model / sandbox / approvalPolicy`
- 多会话：每个会话对应一个 Codex thread
- Web 聊天：支持消息发送、SSE 流式回显、活动轨迹查看、会话中断
- 定时任务：支持按 cron 表达式定时向 conversation 注入提示词，并提供执行历史、运行锁和漏跑策略
- 本地持久化：工作区、会话、消息、活动、IM 渠道和绑定都写入 SQLite
- 飞书接入：默认使用 WebSocket 长连接模式，不要求你自己配置公网回调地址
- Telegram 接入：支持基础收发
- 日志落盘：服务端日志写入 `data/logs/app.log`，并自动轮转清理

## 架构设计

详细设计见 [docs/architecture.md](/Users/bytedance/codex_claw/docs/architecture.md)。

高层分成五层：

### 1. Web 层

- 静态 `HTML / CSS / JS`
- 主界面负责工作区导航、会话导航、聊天主区域、设置检查器
- 当前会话可直接创建定时任务
- 全局定时任务页负责统一查看和管理
- 通过 REST 拉取状态，通过 SSE 接收流式更新

### 2. 服务层

- 提供工作区、会话、消息、IM 渠道 API
- 把 Codex runtime 的通知转换成前端可消费的数据模型
- 管理工作区配置更新、会话线程重建、IM 生命周期
- 管理定时任务调度与手动触发

### 3. 持久化层

- SQLite 文件：`data/codex_claw.sqlite`
- 工作区实际目录：`data/workspaces/<workspace-name>/`
- 日志目录：`data/logs/`
- 定时任务状态：`scheduled_tasks` 表
- 定时任务执行历史：`scheduled_task_runs` 表

### 4. 运行时层

- 使用单个 `codex app-server --listen stdio://`
- 通过 JSON-RPC 与其通信
- 关键调用：
  - `initialize`
  - `thread/start`
  - `turn/start`
  - `turn/interrupt`

### 5. IM 层

- `IMManager` 统一管理渠道启动、消息入站、消息回发
- 飞书默认走官方 SDK 的 WebSocket 长连接
- 外部 chat 通过 binding 映射到本地 conversation
- 飞书卡片回复支持流式更新和续卡

### 6. 调度层

- 定时任务独立存储，但目标始终指向具体 conversation
- 服务端轮询 `scheduled_tasks`，按 cron 表达式计算下一次执行时间
- 任务运行锁持久化在任务本身，避免同一任务被重复触发
- 漏跑策略支持 `run_once / skip / catch_up`
- 到点后复用原有 `runtime.sendUserMessage` 主链路，不单独维护第二套执行器

## 关键设计决策

### 为什么基于 `codex app-server`

不用 `codex exec`，而改用 `codex app-server`，核心原因是：

- 有显式 thread 概念，适合托管长期会话
- 有 turn 生命周期，适合中断和流式显示
- 有结构化通知，便于活动轨迹和草稿回显

### 为什么单进程托管多个会话

- 降低服务复杂度
- 避免每个会话都起独立运行时
- 统一接收通知、统一写数据库、统一做 IM 回发

### 为什么本地默认使用高权限工作区

本项目面向本地单用户使用，默认工作区执行策略是：

- `sandbox = danger-full-access`
- `approvalPolicy = never`

这样 Agent 才能正常访问网络、调用第三方 CLI、读写工作区外资源。代价是权限更高，所以你需要信任当前输入和当前会话。

## 安装与启动

### 环境要求

1. 已安装 `codex` CLI
2. 已完成 `codex login`
3. Node.js `>= 20`
4. 本机可用 `sqlite3`

### 安装依赖

```bash
cd /Users/bytedance/codex_claw
npm install
```

### 启动服务

```bash
cd /Users/bytedance/codex_claw
npm start
```

默认地址：

- Web 主界面：`http://127.0.0.1:4242/`
- IM 管理页：`http://127.0.0.1:4242/im.html`
- 定时任务页：`http://127.0.0.1:4242/tasks.html`
- 健康检查：`http://127.0.0.1:4242/api/health`

### 常用命令

```bash
npm start
npm test
npm run typecheck
```

## 使用说明

### 1. 进入主界面

打开：

```text
http://127.0.0.1:4242/
```

主界面已经重构成“单主线”布局：

- 左侧：工作区、会话、IM 状态
- 中间：聊天主区域
- 右侧：工作区设置 / 定时任务 / 活动轨迹

### 2. 创建工作区

在左侧点击“新增”，填写工作区名称即可。  
工作区代表一组共享的：

- 模型
- sandbox
- approvalPolicy
- developer instructions
- 会话上下文目录

### 3. 创建会话

选中工作区后，点击“新建”会话。  
第一次发消息时会自动创建对应的 Codex thread。

### 4. 发送消息

在中间聊天区直接输入消息并发送。  
如果当前 conversation 已经在运行，新消息会先排队，等这一轮完成后自动继续处理，不会直接报 busy。
默认只会加载最近 20 条消息；如果你要继续往前看历史，可以在聊天区顶部点击“加载更早消息”。
运行中你会看到：

- assistant 草稿流式出现
- 右侧活动轨迹持续更新
- 会话内如果已经积压了后续消息，会直接看到待处理消息队列
- 需要时可点击“中断”

### 5. 修改工作区配置

右侧切到“工作区设置”，可以修改：

- `name`
- `model`
- `sandbox`
- `approvalPolicy`

保存后，系统会自动重置当前工作区下所有“非运行中会话”的 thread，所以这些会话的下一条消息会立刻按新配置生效。运行中的会话不会被强行打断。

### 6. 管理 IM 渠道

进入：

```text
http://127.0.0.1:4242/im.html
```

这里负责：

- 查看机器人概览与运行状态
- 创建 Telegram / 飞书机器人
- 启停和编辑已有机器人
- 在高级设置里查看或维护手工路由

当前 IM 管理页分三层：

- 概览：看当前有多少机器人在运行、有没有手工路由
- 主路径：直接创建机器人，并在机器人卡片里启动、停止、编辑
- 高级设置：只在你需要强制路由到指定 conversation 时才进入

### 7. 创建定时任务

在主界面选中一个 conversation 后，右侧切到“定时任务”标签，可以直接创建与当前 conversation 绑定的计划任务。

另外，明确的自然语言调度请求也会自动落成定时任务，例如：

- `每天早上11点查询一下最近一天的 AI 热点新闻然后发送给我`

如果请求里同时明确要求“统一飞书文档归档”“按日期追加”“给我管理权限”，系统会走两阶段：

1. 立即创建飞书文档并给默认邮箱授予 `full_access`
2. 再创建定时任务，后续每天把结果写入这同一份文档

也就是说，像下面这类请求不会只得到一个裸 cron，而是会先完成初始化：

- `每天早上11点查询一下最近一天的ai热点新闻然后发送给我。通过这些热点新闻要在一个统一的飞书文档上按日期进行归档，最近的日期在文档的上方，并且这个文档要给我管理权限`

最小字段：

- `title`
- `cron`
- `missedRunPolicy`
- `prompt`

示例：

- `0 9 * * 1-5`：工作日每天 09:00
- `*/30 * * * *`：每 30 分钟

服务按本机时区执行。到点后，系统会把 `prompt` 当成一条新的 user message 发到这个 conversation。

漏跑策略说明：

- `run_once`：如果服务停过一段时间，只合并补跑一次
- `skip`：直接跳过错过的触发点，等下一次正常执行
- `catch_up`：按顺序补跑漏掉的触发点，单轮轮询会做节流

### 8. 全局管理定时任务

进入：

```text
http://127.0.0.1:4242/tasks.html
```

这里负责：

- 查看全部定时任务
- 按工作区筛选
- 启用 / 停用
- 立即执行
- 编辑任务配置
- 查看最近执行记录
- 区分“调度已投递”与“会话最终完成/失败”
- 按运行结果筛选执行记录，并查看单次运行详情
- 从单次运行详情直接跳回对应 conversation
- 在顶部直接看到最近失败任务、待完成会话数和最近失败时间
- 支持一键切到“只看异常任务”
- 删除任务

## 飞书使用说明

### 推荐模式：WebSocket 长连接

默认推荐飞书走 `WebSocket` 模式，对齐 OpenClaw 的接入体验。

最小步骤：

1. 在 IM 管理页创建飞书渠道，填 `App ID / App Secret`
2. 保持 `connectionMode = websocket`
3. 启动渠道
4. 在飞书开放平台开启 `im.message.receive_v1`
5. 将机器人拉进目标私聊或群聊

收到第一条飞书消息后，系统会自动：

- 选择默认工作区
- 创建 conversation
- 创建 binding
- 把消息投递给 Codex runtime

### 飞书入站支持范围

- `text`：直接作为文本进入会话
- `interactive` / `post`：提取卡片或富文本中的可读内容，降级成文本摘要后进入会话
- 同一个飞书会话里连续发多条消息时，后续消息会按顺序排队处理
- `IM 管理` 页会直接显示每个机器人当前关联会话里是否还有排队消息

### 飞书回发行为

- 运行中优先使用可更新的 interactive card
- 同一轮回复会持续更新一张卡片
- 长内容完成后会拆成“首卡 + 续卡”
- 卡片失败时会回退到 `post + markdown`

## Telegram 使用说明

最小步骤：

1. 在 IM 管理页创建 Telegram 渠道并填写 `Bot Token`
2. 启动渠道
3. 让目标 chat 给机器人发消息
4. 正常情况下会自动建会话并回发

## 数据与日志

### 数据文件

- SQLite：`data/codex_claw.sqlite`
- 工作区目录：`data/workspaces/`
- 定时任务也落在同一个 SQLite 文件中

### 日志文件

- 主日志：`data/logs/app.log`

日志特性：

- 同时输出到终端和文件
- 按大小轮转
- 定时清理旧日志

排查飞书或 runtime 问题时，直接看这个文件最有效：

```bash
tail -f data/logs/app.log
```

## 当前边界

这是 MVP，不是完整平台产品。

当前明确不做：

- 用户认证
- 团队权限
- 计费
- 多租户
- 自定义 MCP 管理 UI
- 多 provider / 多 runtime 调度

## 开发与验证

```bash
npm test
```

当前测试覆盖的重点包括：

- Store 基础行为
- 工作区更新与 thread 重置
- IM binding 保持不被误删
- 飞书入站解析
- 飞书流式回发去重

## API 摘要

- `GET /api/health`
- `GET /api/workspaces`
- `POST /api/workspaces`
- `PATCH /api/workspaces/:workspaceId`
- `DELETE /api/workspaces/:workspaceId`
- `GET /api/workspaces/:workspaceId/conversations`
- `POST /api/workspaces/:workspaceId/conversations`
- `GET /api/conversations/:conversationId`
- `DELETE /api/conversations/:conversationId`
- `POST /api/conversations/:conversationId/messages`
- `POST /api/conversations/:conversationId/interrupt`
- `GET /api/conversations/:conversationId/events`
- `GET /api/im/channels`
- `POST /api/im/channels`
- `PATCH /api/im/channels/:channelId`
- `DELETE /api/im/channels/:channelId`
- `POST /api/im/channels/:channelId/start`
- `POST /api/im/channels/:channelId/stop`
- `GET /api/im/bindings`
- `POST /api/im/bindings`
- `DELETE /api/im/bindings/:bindingId`
- `GET /api/tasks`
- `POST /api/tasks`
- `PATCH /api/tasks/:taskId`
- `DELETE /api/tasks/:taskId`
- `POST /api/tasks/:taskId/run`
- `GET /api/conversations/:conversationId/tasks`
- `POST /api/conversations/:conversationId/tasks`
- `POST /api/im/feishu/:channelId/events`
