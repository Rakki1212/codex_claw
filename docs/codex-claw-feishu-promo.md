# Codex Claw

一句话描述：`codex_claw` 是一个面向本地开发者的多会话 Agent 工作台，参考 OpenClaw的交互体验，但把底层核心收敛到 `codex app-server` 和本地开发工作流。

---

## 为什么做 Codex Claw

很多 Agent 产品把重点放在“多渠道接入”和“平台化托管”上，这没有问题，但对日常写代码的人来说，真正高频的需求其实更直接：

- 一个稳定的本地 Agent 服务
- 多个会话可以长期保留，不是一次性问答
- 能直接连本机工作区、CLI、网络和真实项目代码
- Web 和飞书都能接进来，但不要把系统做成一个很重的平台

`codex_claw` 就是围绕这个目标设计的：它不是要做“大而全的 Agent 平台”，而是要做“一个开发者愿意长期开着跑的本地 Agent 工作台”。

---

## 它和 OpenClaw 的区别

先说结论：两者不是简单替代关系，而是产品重心不同。

| 维度 | OpenClaw | Codex Claw |
| --- | --- | --- |
| 核心定位 | 更偏通用 Agent 产品形态和渠道体验 | 更偏本地开发者工作台 |
| 运行重心 | 侧重接入层、产品层、渠道能力 | 侧重 `codex app-server` 会话托管和本地执行 |
| 用户心智 | 机器人 / 渠道 / 平台接入 | 工作区 / 会话 / 真实开发任务 |
| 典型入口 | 飞书等 IM 渠道 | Web 聊天页 + 飞书 / Telegram |
| 环境依赖 | 更接近托管式或统一产品体验 | 明确运行在你的本机环境里 |
| 目标用户 | 想快速接入 Agent 渠道的用户 | 想把 Agent 深度嵌入本地开发流的工程师 |

如果只看“接飞书机器人”，OpenClaw 的产品包装更成熟。  
如果看“让 Agent 真正跑在本地开发环境里，直接面对代码库、CLI、网络和工作区配置”，`codex_claw` 的路线更直接。

---

## Codex Claw 的优势

### 1. 底层围绕 `codex app-server` 设计，不是聊天壳

`codex_claw` 的核心不是“把模型包成一个对话框”，而是直接围绕 `codex app-server` 的 thread 和 turn 生命周期来设计。

这带来几个直接收益：

- 一个 conversation 就是一个真实的 Codex thread
- 支持中断、草稿流式回显、活动轨迹
- 更适合长期托管真实开发任务，而不是一次性问答

### 2. 本地开发工作流更顺手

`codex_claw` 默认面向本地单用户场景，工作区配置直接绑定：

- `cwd`
- `model`
- `sandbox`
- `approvalPolicy`
- developer instructions

这意味着你不是在一个抽象平台里“试用 Agent”，而是在真实的本机环境里让 Agent 工作。

### 3. 多工作区、多会话、更像真实工作台

它不是单会话聊天产品，而是一个可以长期运行的工作台：

- 一个服务里托管多个工作区
- 每个工作区下有多个 conversation
- 不同 conversation 可以保留各自上下文和 thread
- 工作区配置修改后，可对下一条消息立即生效

这更接近日常开发中的多任务并行，而不是单窗口聊天。

### 4. Web 和 IM 都能接进来，但主心骨仍然是本地服务

`codex_claw` 不是只做网页，也不是只做机器人：

- Web 端适合持续调试和查看活动轨迹
- 飞书适合把 Agent 接进值班、报警、日常协作场景
- 两边最终都落到同一个本地 runtime 和同一套会话模型

换句话说，IM 只是入口之一，不是系统中心。

### 5. 可观测性和状态沉淀更适合排障

当前版本已经把这些状态沉淀到本地：

- SQLite 持久化工作区、会话、消息、活动、渠道和路由
- 服务端日志落盘到 `data/logs/app.log`
- IM 管理页直接展示机器人运行状态、路由情况和基础诊断信息

这让“为什么机器人不回”“为什么会话报错”“为什么消息没有入站”这类问题可以被持续排查，而不是只能靠猜。

---

## 一个更贴近开发者的架构

```mermaid
flowchart TD
    User[开发者] --> Web[Web 聊天页]
    User --> IM[飞书和 Telegram]

    subgraph Service[本地服务]
        API[HTTP API 和 SSE]
        IMManager[IM Manager]
        Runtime[Codex Runtime]
    end

    subgraph State[本地状态]
        DB[(SQLite)]
        Files[Workspace Files]
        Logs[App Log]
    end

    Web --> API
    IM --> IMManager
    API --> Runtime
    IMManager --> Runtime
    API --> DB
    Runtime --> DB
    IMManager --> DB
    Runtime --> Files
    API --> Logs
```

这张图背后的设计重点很简单：

- 所有入口统一落到本地服务
- 所有会话统一映射到 `codex app-server`
- 所有状态统一沉淀到 SQLite 和日志

这比“多做几层平台抽象”更直接，也更容易对开发者负责。

---

## 适合谁

`codex_claw` 更适合下面这类人：

- 希望 Agent 直接在自己机器上工作，而不是跑在一个黑盒平台里
- 需要多工作区、多会话，长期保留任务上下文
- 想同时拥有 Web 调试界面和飞书入口
- 需要 Agent 真正调用本地 CLI、访问网络、处理真实代码库

如果你最关心的是“平台化、多租户、团队权限、产品托管”，那 OpenClaw 这类路线会更合适。  
如果你最关心的是“本地开发体验、真实执行能力、长期工作台形态”，那 `codex_claw` 更值得继续往下做。

---

## 当前阶段

当前 `codex_claw` 已经具备这些能力：

- 基于 `codex app-server` 的多会话托管
- 本地 Web 聊天页和 SSE 流式回显
- 工作区配置管理
- 飞书 WebSocket 长连接接入
- Telegram 基础接入
- SQLite 持久化
- 日志落盘和基础诊断

它还不是一个“完成度极高的平台产品”，但已经是一条方向明确、且足够能跑通真实场景的路线。

---

## 总结

OpenClaw 更像一个面向更广泛接入场景的 Agent 产品。  
`codex_claw` 更像一个面向开发者本地工作流的 Agent 工作台。

它的优势不在“功能看起来更多”，而在于：

- 离真实开发环境更近
- 离 `codex app-server` 更近
- 离长期可用的本地工作流更近

如果目标是把 Agent 真正变成开发过程中的常驻能力，而不是一个偶尔打开的聊天窗口，`codex_claw` 值得继续投入。
