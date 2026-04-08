import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { CodexRuntime } from '../src/codex-runtime.js';
import { ConversationEventBus } from '../src/event-bus.js';
import { createScheduleIntentHandler } from '../src/schedule-intent-handler.js';
import { parseScheduledTaskIntent } from '../src/schedule-intent.js';
import { Store } from '../src/store.js';
test('parseScheduledTaskIntent parses a daily chinese schedule request', () => {
    const intent = parseScheduledTaskIntent('每天早上11点查询一下最近一天的ai热点新闻然后发送给我。通过这些热点新闻要在一个统一的飞书文档上按日期进行归档。');
    assert.equal(intent?.cron, '0 11 * * *');
    assert.match(intent?.title || '', /每天 11:00/);
    assert.match(intent?.prompt || '', /查询一下最近一天的ai热点新闻/);
    assert.equal(intent?.setup?.kind, 'feishu_archive_document');
    assert.equal(intent?.setup?.grantManageAccess, false);
});
test('parseScheduledTaskIntent recognizes Feishu archive setup and management access request', () => {
    const intent = parseScheduledTaskIntent('每天早上11点查询一下最近一天的ai热点新闻然后发送给我。通过这些热点新闻要在一个统一的飞书文档上按日期进行归档，最近的日期在文档的上方，并且这个文档要给我管理权限');
    assert.equal(intent?.cron, '0 11 * * *');
    assert.equal(intent?.setup?.kind, 'feishu_archive_document');
    assert.equal(intent?.setup?.grantManageAccess, true);
});
test('CodexRuntime intercepts natural-language schedule requests before starting a turn', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-intent-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'New Conversation');
    let requestCount = 0;
    const runtime = new CodexRuntime({
        client: {
            on: () => { },
            request: async () => {
                requestCount += 1;
                return {};
            },
        },
        store,
        bus: new ConversationEventBus(),
        logger: () => { },
        onIntentMessage: async ({ text }) => {
            const intent = parseScheduledTaskIntent(text);
            if (!intent)
                return null;
            return {
                assistantText: `已创建：${intent.title}`,
                activityDetail: 'schedule created',
            };
        },
    });
    const updated = await runtime.sendUserMessage(conversation.id, '每天早上11点查询一下最近一天的ai热点新闻然后发送给我');
    assert.equal(requestCount, 0);
    assert.equal(updated?.status, 'idle');
    assert.equal(updated?.messages.at(-1)?.role, 'assistant');
    assert.match(updated?.messages.at(-1)?.text || '', /已创建/);
});
test('schedule intent handler performs Feishu document setup before creating task', async () => {
    const createdTasks = [];
    const handler = createScheduleIntentHandler({
        scheduledTaskManager: {
            createTask: (input) => {
                const task = { id: 'task_1', ...input };
                createdTasks.push(task);
                return task;
            },
        },
        feishuDocService: {
            createArchiveDocument: async () => ({
                documentId: 'doc_123',
                url: 'https://bytedance.feishu.cn/docx/doc_123',
                recipientEmail: 'wangyichen.02@bytedance.com',
            }),
        },
        logger: () => { },
    });
    const result = await handler({
        conversation: {
            id: 'conv_1',
            workspaceId: 'ws_1',
        },
        text: '每天早上11点查询一下最近一天的ai热点新闻然后发送给我。通过这些热点新闻要在一个统一的飞书文档上按日期进行归档，最近的日期在文档的上方，并且这个文档要给我管理权限',
    });
    assert.equal(createdTasks.length, 1);
    assert.match(createdTasks[0].prompt, /目标飞书文档 ID：doc_123/);
    assert.match(createdTasks[0].prompt, /最近的日期必须放在文档最上方/);
    assert.match(result?.assistantText || '', /已创建飞书归档文档/);
    assert.match(result?.assistantText || '', /已授予管理权限：wangyichen\.02@bytedance\.com/);
});
test('CodexRuntime recovers stale running conversations before accepting a new message', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-intent-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Stale Conversation');
    store.updateConversation(conversation.id, (current) => {
        current.status = 'running';
        current.currentTurnId = 'turn_stale';
        current.threadId = 'thread_stale';
        current.draftAssistantText = 'stale draft';
    });
    let startTurnCalls = 0;
    const runtime = new CodexRuntime({
        client: {
            on: () => { },
            request: async (method) => {
                if (method === 'thread/start') {
                    return { thread: { id: 'thread_new' } };
                }
                if (method === 'turn/start') {
                    startTurnCalls += 1;
                    return { turn: { id: 'turn_new' } };
                }
                return {};
            },
        },
        store,
        bus: new ConversationEventBus(),
        logger: () => { },
    });
    const updated = await runtime.sendUserMessage(conversation.id, '继续吧');
    assert.equal(startTurnCalls, 1);
    assert.equal(updated?.status, 'running');
    assert.equal(updated?.currentTurnId, 'turn_new');
    assert.equal(store.getConversation(conversation.id)?.draftAssistantText, '');
});
test('CodexRuntime queues follow-up messages and starts the next turn after completion', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-intent-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Queued Conversation');
    const startedInputs = [];
    const runtime = new CodexRuntime({
        client: {
            on: () => { },
            request: async (method, payload) => {
                if (method === 'thread/start') {
                    return { thread: { id: 'thread_queue' } };
                }
                if (method === 'turn/start') {
                    startedInputs.push(payload.input[0]?.text || '');
                    return {
                        turn: {
                            id: startedInputs.length === 1 ? 'turn_first' : 'turn_second',
                        },
                    };
                }
                return {};
            },
        },
        store,
        bus: new ConversationEventBus(),
        logger: () => { },
    });
    await runtime.sendUserMessage(conversation.id, '第一条');
    const queued = await runtime.sendUserMessage(conversation.id, '第二条');
    assert.equal(queued?.status, 'running');
    assert.equal(store.listQueuedConversationMessages(conversation.id).length, 1);
    assert.deepEqual(startedInputs, ['第一条']);
    store.updateConversation(conversation.id, (current) => {
        current.draftAssistantText = '第一条回复';
    });
    await runtime.handleNotification({
        method: 'turn/completed',
        params: {
            threadId: 'thread_queue',
            turn: {
                id: 'turn_first',
                status: 'completed',
            },
        },
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.deepEqual(startedInputs, ['第一条', '第二条']);
    assert.equal(store.listQueuedConversationMessages(conversation.id).length, 0);
    const updated = store.getConversation(conversation.id);
    assert.equal(updated?.status, 'running');
    assert.equal(updated?.currentTurnId, 'turn_second');
    assert.deepEqual(updated?.messages.map((message) => `${message.role}:${message.text}`), ['user:第一条', 'user:第二条', 'assistant:第一条回复']);
});
