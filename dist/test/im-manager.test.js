import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { IMManager } from '../src/im-manager.js';
import { Store } from '../src/store.js';
test('IMManager auto-creates binding and conversation in channel default workspace', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-im-manager-'));
    const store = new Store(dir);
    const fallbackWorkspace = store.createWorkspace({ name: 'Fallback' });
    const defaultWorkspace = store.createWorkspace({ name: 'Default' });
    const channel = store.createChannel({
        type: 'feishu',
        name: 'Feishu Bot',
        config: { defaultWorkspaceId: defaultWorkspace.id },
    });
    const manager = new IMManager({
        store,
        logger: () => { },
    });
    const sentMessages = [];
    manager.runtime = {
        sendUserMessage: async (conversationId, text) => {
            sentMessages.push({ conversationId, text });
            return store.getConversation(conversationId);
        },
    };
    await manager.handleIncomingText({
        channelId: channel.id,
        externalChatId: 'oc_test_chat',
        text: 'hello from feishu',
        updateId: 'evt_1',
        sourceMessageId: 'om_123',
    });
    const bindings = store.listBindings();
    assert.equal(bindings.length, 1);
    const binding = bindings[0];
    const conversation = store.getConversation(binding.conversationId);
    assert.equal(conversation?.workspaceId, defaultWorkspace.id);
    assert.equal(binding.externalChatId, 'oc_test_chat');
    assert.equal(binding.lastIncomingUpdateId, 'evt_1');
    assert.deepEqual(sentMessages, [{ conversationId: binding.conversationId, text: 'hello from feishu' }]);
    assert.deepEqual(manager.pendingFeishuReplyTargets.get(binding.id), [
        {
            replyToMsgId: 'om_123',
            chatId: 'oc_test_chat',
        },
    ]);
    assert.notEqual(conversation?.workspaceId, fallbackWorkspace.id);
});
test('IMManager falls back to the most recently updated workspace for auto-created bindings', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-im-manager-'));
    const store = new Store(dir);
    store.createWorkspace({ name: 'Older Workspace' });
    const latestWorkspace = store.createWorkspace({ name: 'Latest Workspace' });
    const channel = store.createChannel({
        type: 'telegram',
        name: 'Telegram Bot',
        config: {},
    });
    const manager = new IMManager({
        store,
        logger: () => { },
    });
    manager.runtime = {
        sendUserMessage: async (conversationId) => store.getConversation(conversationId),
    };
    await manager.handleIncomingText({
        channelId: channel.id,
        externalChatId: '12345',
        text: 'ping',
        updateId: 1,
    });
    const binding = store.listBindings()[0];
    const conversation = store.getConversation(binding.conversationId);
    assert.equal(conversation?.workspaceId, latestWorkspace.id);
});
test('IMManager coalesces concurrent Feishu streaming updates into a single initial card send', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-im-manager-'));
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
        current.draftAssistantText = '...';
    });
    const manager = new IMManager({
        store,
        logger: () => { },
    });
    let sendCount = 0;
    manager.adapters.set(channel.id, {
        sendRichMessage: async () => {
            sendCount += 1;
            await new Promise((resolve) => setTimeout(resolve, 20));
            return { message_id: 'om_card_1' };
        },
        sendRichMessageWithContinuation: async () => null,
        sendMessage: async () => null,
    });
    manager.pendingFeishuReplyTargets.set(binding.id, [
        {
            replyToMsgId: 'om_source_1',
            chatId: binding.externalChatId,
        },
    ]);
    const latestConversation = store.getConversation(conversation.id);
    await Promise.all([
        manager.onConversationUpdated(latestConversation),
        manager.onConversationUpdated(latestConversation),
        manager.onConversationUpdated(latestConversation),
    ]);
    await new Promise((resolve) => setTimeout(resolve, 60));
    assert.equal(sendCount, 1);
});
test('IMManager queues follow-up Feishu reply targets instead of rejecting busy conversations', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-claw-im-manager-'));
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
    });
    const sentMessages = [];
    const manager = new IMManager({
        store,
        logger: () => { },
    });
    manager.runtime = {
        sendUserMessage: async (conversationId, text) => {
            sentMessages.push(text);
            return store.getConversation(conversationId);
        },
    };
    manager.adapters.set(channel.id, {
        sendMessage: async (chatId, text) => {
            sentMessages.push(`${chatId}:${text}`);
            return null;
        },
    });
    await manager.handleIncomingText({
        channelId: channel.id,
        externalChatId: binding.externalChatId,
        text: 'second message',
        updateId: 'evt_2',
        sourceMessageId: 'om_234',
    });
    assert.deepEqual(sentMessages, ['second message']);
    assert.deepEqual(manager.pendingFeishuReplyTargets.get(binding.id), [
        {
            replyToMsgId: 'om_234',
            chatId: binding.externalChatId,
        },
    ]);
});
