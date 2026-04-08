import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { computeNextRunAt } from '../src/cron.js';
import { ScheduledTaskManager } from '../src/scheduled-task-manager.js';
import { Store } from '../src/store.js';
test('computeNextRunAt resolves the next matching minute for a cron expression', () => {
    const next = computeNextRunAt('*/15 * * * *', new Date('2026-04-08T10:07:12.000Z'));
    assert.equal(next.toISOString(), '2026-04-08T10:15:00.000Z');
});
test('store creates and lists scheduled tasks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-scheduled-task-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const task = store.createScheduledTask({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        title: 'Daily Standup',
        prompt: '给我总结今天的工作重点',
        cron: '0 9 * * 1-5',
        timezone: 'Asia/Shanghai',
        nextRunAt: '2026-04-09T01:00:00.000Z',
    });
    assert.equal(store.listScheduledTasks().length, 1);
    assert.equal(store.listScheduledTasksForWorkspace(workspace.id).length, 1);
    assert.equal(store.listScheduledTasksForConversation(conversation.id)[0]?.id, task.id);
});
test('store acquires and releases scheduled task locks', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-scheduled-task-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const task = store.createScheduledTask({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        title: 'Hourly Check',
        prompt: '检查系统状态',
        cron: '0 * * * *',
        timezone: 'Asia/Shanghai',
        nextRunAt: '2026-04-08T11:00:00.000Z',
    });
    assert.equal(store.acquireScheduledTaskLock(task.id, 'run_1', '2026-04-08T11:00:00.000Z'), true);
    assert.equal(store.acquireScheduledTaskLock(task.id, 'run_2', '2026-04-08T11:01:00.000Z'), false);
    assert.equal(store.releaseScheduledTaskLock(task.id, 'run_1')?.activeRunId, null);
});
test('ScheduledTaskManager triggers runtime and records lastRunAt', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-scheduled-task-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const sentMessages = [];
    const manager = new ScheduledTaskManager({
        store,
        runtime: {
            sendUserMessage: async (conversationId, text) => {
                sentMessages.push({ conversationId, text });
                return store.getConversation(conversationId);
            },
        },
        logger: () => { },
    });
    const task = manager.createTask({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        title: 'Hourly Check',
        prompt: '请检查当前会话的待办和进展',
        cron: '0 * * * *',
    });
    const updated = await manager.runTaskNow(task.id);
    assert.deepEqual(sentMessages, [{
            conversationId: conversation.id,
            text: '请检查当前会话的待办和进展',
        }]);
    assert.ok(updated?.lastRunAt);
    assert.equal(updated?.lastError, null);
    assert.equal(store.listScheduledTaskRuns(task.id).length, 1);
    assert.equal(store.listScheduledTaskRuns(task.id)[0]?.status, 'succeeded');
    assert.equal(store.listScheduledTaskRuns(task.id)[0]?.conversationStatus, 'pending');
});
test('ScheduledTaskManager marks conversation result after turn completes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-scheduled-task-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const manager = new ScheduledTaskManager({
        store,
        runtime: {
            sendUserMessage: async () => {
                store.updateConversation(conversation.id, (current) => {
                    current.currentTurnId = 'turn_demo';
                });
                return store.getConversation(conversation.id);
            },
        },
        logger: () => { },
    });
    const task = manager.createTask({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        title: 'Hourly Check',
        prompt: '请检查当前会话的待办和进展',
        cron: '0 * * * *',
    });
    await manager.runTaskNow(task.id);
    await manager.onTurnFinished({
        conversation: { id: conversation.id },
        turnId: 'turn_demo',
        status: 'failed',
        error: 'runtime failed',
    });
    const run = store.listScheduledTaskRuns(task.id)[0];
    assert.equal(run?.conversationStatus, 'failed');
    assert.equal(run?.conversationError, 'runtime failed');
    assert.ok(run?.conversationCompletedAt);
});
test('ScheduledTaskManager records skipped runs when policy is skip', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-scheduled-task-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const manager = new ScheduledTaskManager({
        store,
        runtime: {
            sendUserMessage: async () => {
                throw new Error('should not run');
            },
        },
        logger: () => { },
    });
    const task = store.createScheduledTask({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        title: 'Skip Backlog',
        prompt: '巡检',
        cron: '*/5 * * * *',
        timezone: 'Asia/Shanghai',
        missedRunPolicy: 'skip',
        nextRunAt: '2026-04-08T10:00:00.000Z',
    });
    await manager.processDueTask(task, new Date('2026-04-08T10:16:00.000Z'));
    const runs = store.listScheduledTaskRuns(task.id);
    assert.equal(runs.length, 1);
    assert.equal(runs[0]?.status, 'skipped');
    assert.match(runs[0]?.detail || '', /跳过/);
    assert.equal(store.getScheduledTask(task.id)?.nextRunAt, '2026-04-08T10:20:00.000Z');
});
test('ScheduledTaskManager catches up backlog sequentially when policy is catch_up', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-scheduled-task-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const sentMessages = [];
    const manager = new ScheduledTaskManager({
        store,
        runtime: {
            sendUserMessage: async (_conversationId, text) => {
                sentMessages.push(text);
                return store.getConversation(conversation.id);
            },
        },
        logger: () => { },
    });
    const task = store.createScheduledTask({
        workspaceId: workspace.id,
        conversationId: conversation.id,
        title: 'Catch Up',
        prompt: '同步 backlog',
        cron: '*/5 * * * *',
        timezone: 'Asia/Shanghai',
        missedRunPolicy: 'catch_up',
        nextRunAt: '2026-04-08T10:00:00.000Z',
    });
    await manager.processDueTask(task, new Date('2026-04-08T10:16:00.000Z'));
    assert.equal(sentMessages.length, 4);
    assert.equal(store.listScheduledTaskRuns(task.id).length, 4);
    assert.equal(store.getScheduledTask(task.id)?.nextRunAt, '2026-04-08T10:20:00.000Z');
});
