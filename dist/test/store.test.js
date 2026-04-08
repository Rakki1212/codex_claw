import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { Store } from '../src/store.js';
test('store creates workspace and conversation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    assert.equal(store.listWorkspaces().length, 1);
    assert.equal(store.listConversations(workspace.id).length, 1);
    assert.equal(store.getConversation(conversation.id)?.title, 'Chat');
    assert.equal(workspace.sandbox, 'danger-full-access');
    assert.equal(workspace.approvalPolicy, 'never');
});
test('store creates channels and bindings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const channel = store.createChannel({
        type: 'telegram',
        name: 'Telegram Bot',
        config: { botToken: 'test-token' },
    });
    const binding = store.createBinding({
        channelId: channel.id,
        externalChatId: '12345',
        conversationId: conversation.id,
    });
    assert.equal(store.listChannels().length, 1);
    assert.equal(store.listBindings().length, 1);
    assert.equal(store.getBindingByExternalChat(channel.id, '12345')?.id, binding.id);
});
test('store preserves bindings when updating conversation', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Chat');
    const channel = store.createChannel({
        type: 'feishu',
        name: 'Feishu Bot',
        config: { appId: 'app', appSecret: 'secret' },
    });
    const binding = store.createBinding({
        channelId: channel.id,
        externalChatId: 'oc_test_chat',
        conversationId: conversation.id,
    });
    store.updateConversation(conversation.id, (current) => {
        current.status = 'running';
        current.threadId = 'thread_123';
    });
    assert.equal(store.listBindings().length, 1);
    assert.equal(store.getBindingByExternalChat(channel.id, 'oc_test_chat')?.id, binding.id);
});
test('store migrates legacy workspace-write policy to danger-full-access', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({
        name: 'Legacy',
        sandbox: 'workspace-write',
        approvalPolicy: 'never',
    });
    const reloaded = new Store(dir);
    const migrated = reloaded.getWorkspace(workspace.id);
    assert.equal(migrated?.sandbox, 'danger-full-access');
    assert.equal(migrated?.approvalPolicy, 'never');
});
test('store updates workspace settings', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const updated = store.updateWorkspace(workspace.id, {
        name: 'Prod Workspace',
        model: 'gpt-5.4',
        sandbox: 'workspace-write',
        approvalPolicy: 'on-request',
    });
    assert.equal(updated?.name, 'Prod Workspace');
    assert.equal(updated?.model, 'gpt-5.4');
    assert.equal(updated?.sandbox, 'workspace-write');
    assert.equal(updated?.approvalPolicy, 'on-request');
});
test('store resets non-running conversation threads for a workspace', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const idleConversation = store.createConversation(workspace.id, 'Idle Chat');
    const runningConversation = store.createConversation(workspace.id, 'Running Chat');
    store.updateConversation(idleConversation.id, (current) => {
        current.threadId = 'thread_idle';
        current.currentTurnId = 'turn_idle';
    });
    store.updateConversation(runningConversation.id, (current) => {
        current.status = 'running';
        current.threadId = 'thread_running';
        current.currentTurnId = 'turn_running';
    });
    const resetCount = store.resetWorkspaceConversationThreads(workspace.id);
    const resetIdle = store.getConversation(idleConversation.id);
    const preservedRunning = store.getConversation(runningConversation.id);
    assert.equal(resetCount, 1);
    assert.equal(resetIdle?.threadId, null);
    assert.equal(resetIdle?.currentTurnId, null);
    assert.equal(preservedRunning?.threadId, 'thread_running');
    assert.equal(preservedRunning?.currentTurnId, 'turn_running');
});
test('store hydrates queued conversation messages with count', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Queued Chat');
    store.createQueuedConversationMessage({
        conversationId: conversation.id,
        messageId: 'msg_1',
        text: '第二条消息',
    });
    store.createQueuedConversationMessage({
        conversationId: conversation.id,
        messageId: 'msg_2',
        text: '第三条消息',
    });
    const hydrated = store.getConversation(conversation.id);
    assert.equal(hydrated?.queuedMessageCount, 2);
    assert.deepEqual(hydrated?.queuedMessages.map((item) => item.text), ['第二条消息', '第三条消息']);
});
test('store lists conversation summaries without hydrating full history', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Summary Chat');
    store.updateConversation(conversation.id, (current) => {
        current.messages.push({
            id: 'msg_1',
            role: 'user',
            text: '历史消息',
            createdAt: new Date().toISOString(),
        });
        current.activities.push({
            id: 'act_1',
            kind: 'message',
            title: 'Assistant',
            detail: '历史活动',
            status: 'completed',
            createdAt: new Date().toISOString(),
        });
    });
    store.createQueuedConversationMessage({
        conversationId: conversation.id,
        messageId: 'msg_q',
        text: '排队消息',
    });
    const summary = store.listConversations(workspace.id)[0];
    assert.equal(summary?.title, 'Summary Chat');
    assert.equal(summary?.messages.length, 0);
    assert.equal(summary?.activities.length, 0);
    assert.equal(summary?.queuedMessageCount, 1);
    assert.equal(summary?.totalMessageCount, 1);
    assert.equal(summary?.hasMoreMessages, true);
});
test('store returns conversation windows and older message pages', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-store-'));
    const store = new Store(dir);
    const workspace = store.createWorkspace({ name: 'Demo' });
    const conversation = store.createConversation(workspace.id, 'Paged Chat');
    store.updateConversation(conversation.id, (current) => {
        for (let index = 0; index < 5; index += 1) {
            current.messages.push({
                id: `msg_${index}`,
                role: 'user',
                text: `消息 ${index}`,
                createdAt: new Date(Date.UTC(2026, 0, 1, 0, index, 0)).toISOString(),
            });
        }
    });
    const recent = store.getConversationWindow(conversation.id, { messageLimit: 2 });
    const older = store.getConversationWindow(conversation.id, {
        messageLimit: 2,
        messageBefore: recent?.oldestLoadedMessageAt,
    });
    assert.deepEqual(recent?.messages.map((item) => item.text), ['消息 3', '消息 4']);
    assert.equal(recent?.hasMoreMessages, true);
    assert.deepEqual(older?.messages.map((item) => item.text), ['消息 1', '消息 2']);
});
