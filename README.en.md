# Codex Claw

[简体中文](./README.md)

One-line description: `codex_claw` is a local multi-conversation Agent workbench inspired by OpenClaw's interaction model, but powered by `codex app-server` underneath.

## Positioning

The goals are straightforward:

- Host multiple Codex conversation threads through a single `codex app-server`
- Provide a local Web chat interface
- Persist workspaces, conversations, messages, activities, and IM channels in local SQLite
- Support both Telegram and Feishu integrations

At this stage, it is closer to a long-running single-user local Agent service than a multi-user collaboration product.

If you want the system to automatically create a Feishu archive document and grant permissions to you, you need to provide a default Feishu email. Current supported sources:

- Environment variable: `DEFAULT_FEISHU_MEMBER_EMAIL`
- Local workspace config: `feishu.recipient_email` inside `data/workspaces/*/config.json`

## Core Capabilities

- Multiple workspaces: each workspace has its own `cwd / model / sandbox / approvalPolicy`
- Multiple conversations: each conversation maps to one Codex thread
- Web chat: message sending, SSE streaming, activity inspection, and turn interruption
- Scheduled tasks: cron-based prompts injected into a conversation, with run history, locks, and missed-run policies
- Local persistence: workspaces, conversations, messages, activities, IM channels, and bindings are stored in SQLite
- Feishu integration: WebSocket mode by default, no public webhook URL required
- Telegram integration: basic send/receive supported
- File logging: server logs are written to `data/logs/app.log` with rotation and cleanup

## Architecture

See the detailed design in [docs/architecture.md](/Users/bytedance/codex_claw/docs/architecture.md).

High-level layers:

### 1. Web Layer

- Static `HTML / CSS / JS`
- Main page for workspace navigation, conversation navigation, chat, and inspector panels
- Scheduled tasks can be created directly from the current conversation
- Global scheduled task management lives in `tasks.html`
- State via REST, streaming updates via SSE

### 2. Service Layer

- APIs for workspaces, conversations, messages, and IM channels
- Converts Codex runtime notifications into frontend-facing state
- Manages workspace config updates, thread resets, and IM lifecycle
- Manages scheduled task orchestration and manual triggers

### 3. Persistence Layer

- SQLite database: `data/codex_claw.sqlite`
- Workspace directories: `data/workspaces/<workspace-name>/`
- Logs: `data/logs/`
- Scheduled task state: `scheduled_tasks`
- Scheduled task history: `scheduled_task_runs`

### 4. Runtime Layer

- Single `codex app-server --listen stdio://`
- Communicates through JSON-RPC
- Core calls:
  - `initialize`
  - `thread/start`
  - `turn/start`
  - `turn/interrupt`

### 5. IM Layer

- `IMManager` handles channel lifecycle, inbound routing, and outbound replies
- Feishu uses the official WebSocket SDK by default
- External chats are mapped to local conversations through bindings
- Feishu replies support streaming card updates and continuation cards

### 6. Scheduler Layer

- Scheduled tasks are stored separately but always target a specific conversation
- The service polls `scheduled_tasks` and computes the next trigger time from cron expressions
- Task locks are persisted to avoid duplicate execution
- Missed-run policies support `run_once / skip / catch_up`
- Triggered tasks reuse the normal `runtime.sendUserMessage` flow instead of introducing a second executor

## Key Design Decisions

### Why `codex app-server`

This project uses `codex app-server` instead of `codex exec` because:

- It has explicit thread semantics for long-lived conversations
- It has a turn lifecycle, which is better for interruption and streaming
- It emits structured notifications, which makes activity tracking and live drafting easier

### Why a single process for many conversations

- Lower operational complexity
- No need to spawn a separate runtime per conversation
- Unified notification handling, persistence, and IM reply flow

### Why high-permission workspaces by default

The default local workspace execution policy is:

- `sandbox = danger-full-access`
- `approvalPolicy = never`

This is intentional for local single-user usage. Otherwise, network access, third-party CLIs, and out-of-workspace file access would fail too often and break the main path.

## Install and Run

### Requirements

1. `codex` CLI installed
2. `codex login` already completed
3. Node.js `>= 20`
4. Local `sqlite3` available

### Install dependencies

```bash
cd /Users/bytedance/codex_claw
npm install
```

### Start the service

```bash
cd /Users/bytedance/codex_claw
npm start
```

Default addresses:

- Main UI: `http://127.0.0.1:4242/`
- IM management: `http://127.0.0.1:4242/im.html`
- Scheduled task management: `http://127.0.0.1:4242/tasks.html`
- Health check: `http://127.0.0.1:4242/api/health`

### Common commands

```bash
npm start
npm test
npm run typecheck
```

## Usage

### 1. Open the main page

Open:

```text
http://127.0.0.1:4242/
```

The main page is organized as a single primary workflow:

- Left: workspaces, conversations, IM status
- Center: chat
- Right: workspace settings / scheduled tasks / activity trace

### 2. Create a workspace

Click `新增` in the left rail and enter a workspace name.

A workspace groups:

- model
- sandbox
- approvalPolicy
- developer instructions
- conversation working directory

### 3. Create a conversation

Select a workspace, then click `新建`.
The first sent message will automatically create the corresponding Codex thread.

### 4. Send messages

Type directly in the center chat area.
If the current conversation is already running, the next message is queued and processed automatically after the current turn finishes instead of returning a busy error.

By default, only the latest 20 messages are loaded. Use `加载更早消息` at the top of the chat area to page backward through older history.

During execution you will see:

- assistant draft streaming in real time
- live activity updates in the right panel
- queued follow-up messages when backlog exists
- an `中断` button when needed

### 5. Update workspace settings

Use the `工作区设置` panel to change:

- `name`
- `model`
- `sandbox`
- `approvalPolicy`

After saving, all non-running conversations in that workspace have their threads reset, so the next message uses the new configuration immediately. Running conversations are not interrupted.

### 6. Manage IM channels

Open:

```text
http://127.0.0.1:4242/im.html
```

This page is responsible for:

- robot overview and runtime status
- creating Telegram / Feishu robots
- starting, stopping, and editing existing robots
- inspecting or maintaining manual routing in advanced mode

The IM page is structured into three levels:

- Overview: how many robots are running and whether manual routes exist
- Main path: create robots and operate them directly from robot cards
- Advanced settings: only for forcing a route to a specific conversation

### 7. Create scheduled tasks

From the main page, select a conversation and open the `定时任务` tab to create scheduled tasks bound to that conversation.

Clear natural-language schedule requests can also be turned into scheduled tasks automatically, for example:

- `每天早上11点查询一下最近一天的 AI 热点新闻然后发送给我`

If the request also explicitly asks for a shared Feishu archive document, date-based archival, and permission granting, the system uses a two-phase flow:

1. Create the Feishu document immediately and grant `full_access` to the default email
2. Create the scheduled task, which then writes into that same document every day

So requests like the following no longer produce only a bare cron task. They now perform setup first:

- `每天早上11点查询一下最近一天的ai热点新闻然后发送给我。通过这些热点新闻要在一个统一的飞书文档上按日期进行归档，最近的日期在文档的上方，并且这个文档要给我管理权限`

Minimum fields:

- `title`
- `cron`
- `missedRunPolicy`
- `prompt`

Examples:

- `0 9 * * 1-5`: weekdays at 09:00
- `*/30 * * * *`: every 30 minutes

The service runs by local timezone. At runtime, the task prompt is injected as a new user message into the target conversation.

Missed-run policy:

- `run_once`: collapse missed triggers into one run
- `skip`: skip missed triggers and wait for the next scheduled time
- `catch_up`: replay missed triggers sequentially with throttling

### 8. Manage scheduled tasks globally

Open:

```text
http://127.0.0.1:4242/tasks.html
```

This page is responsible for:

- viewing all scheduled tasks
- filtering by workspace
- checking execution history
- identifying failed or pending tasks quickly
- jumping from a task run back to the corresponding conversation

## Feishu Notes

Minimal path:

1. Create a Feishu channel in `IM 管理`
2. Start it
3. Enable `im.message.receive_v1` in Feishu
4. Add the bot to the target chat

After the first inbound Feishu message, the system automatically:

- selects the default workspace
- creates a conversation
- creates a binding
- sends the message to the Codex runtime

Supported inbound Feishu message types:

- `text`: goes into the conversation directly
- `interactive` / `post`: converted into readable text summaries before entering the conversation
- consecutive messages in the same chat are processed in order through the queue
- the IM management page shows whether a robot currently has queued backlog

## Data and Logs

### Data files

- SQLite: `data/codex_claw.sqlite`
- Workspaces: `data/workspaces/`
- Logs: `data/logs/app.log`

### Logs

Server logs are written to `data/logs/app.log` and rotated automatically.
