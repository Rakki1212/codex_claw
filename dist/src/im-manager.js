import { FeishuAdapter } from './feishu-adapter.js';
import { parseFeishuIncomingMessage } from './feishu-message.js';
import { TelegramAdapter } from './telegram-adapter.js';
const FEISHU_MIN_UPDATE_INTERVAL_MS = 1200;
export class IMManager {
    store;
    logger;
    runtime;
    adapters;
    feishuSessions;
    pendingFeishuReplyTargets;
    pendingFeishuSyncs;
    constructor({ store, logger }) {
        this.store = store;
        this.logger = logger;
        this.runtime = null;
        this.adapters = new Map();
        this.feishuSessions = new Map();
        this.pendingFeishuReplyTargets = new Map();
        this.pendingFeishuSyncs = new Map();
    }
    enqueueFeishuReplyTarget(bindingId, target) {
        const queue = this.pendingFeishuReplyTargets.get(bindingId) || [];
        queue.push(target);
        this.pendingFeishuReplyTargets.set(bindingId, queue);
    }
    peekFeishuReplyTarget(bindingId) {
        return this.pendingFeishuReplyTargets.get(bindingId)?.[0] || null;
    }
    shiftFeishuReplyTarget(bindingId) {
        const queue = this.pendingFeishuReplyTargets.get(bindingId) || [];
        if (!queue.length) {
            return null;
        }
        const target = queue.shift() || null;
        if (queue.length) {
            this.pendingFeishuReplyTargets.set(bindingId, queue);
        }
        else {
            this.pendingFeishuReplyTargets.delete(bindingId);
        }
        return target;
    }
    setRuntime(runtime) {
        this.runtime = runtime;
    }
    async startConfiguredChannels() {
        for (const channel of this.store.listChannels()) {
            if ((channel.type === 'telegram' || channel.type === 'feishu') && channel.status === 'running') {
                await this.startChannel(channel.id);
            }
        }
    }
    getAdapter(channelId) {
        return this.adapters.get(channelId) || null;
    }
    async startChannel(channelId) {
        const channel = this.store.getChannel(channelId);
        if (!channel) {
            throw new Error(`Channel not found: ${channelId}`);
        }
        if (this.adapters.has(channelId)) {
            return channel;
        }
        let adapter = null;
        if (channel.type === 'telegram') {
            adapter = new TelegramAdapter({
                channel,
                store: this.store,
                logger: this.logger,
                onTextMessage: async (message) => {
                    await this.handleIncomingText(message);
                },
            });
        }
        else if (channel.type === 'feishu') {
            adapter = new FeishuAdapter({
                channel,
                store: this.store,
                logger: this.logger,
                onTextMessage: async (message) => {
                    await this.handleIncomingText(message);
                },
            });
        }
        else {
            throw new Error(`Unsupported channel type: ${channel.type}`);
        }
        this.adapters.set(channelId, adapter);
        await adapter.start();
        return this.store.getChannel(channelId);
    }
    async restartChannel(channelId) {
        this.stopChannel(channelId);
        return await this.startChannel(channelId);
    }
    stopChannel(channelId) {
        const adapter = this.adapters.get(channelId);
        if (adapter) {
            adapter.stop();
            this.adapters.delete(channelId);
        }
        else {
            this.store.updateChannel(channelId, { status: 'stopped' });
        }
    }
    resolveWorkspaceForIncomingMessage(channel) {
        const workspaceId = String(channel?.config?.defaultWorkspaceId || '').trim();
        if (workspaceId) {
            const workspace = this.store.getWorkspace(workspaceId);
            if (workspace) {
                return workspace;
            }
            this.logger('configured default workspace missing for channel', channel?.id, workspaceId);
        }
        return this.store.listWorkspaces()[0] || null;
    }
    ensureBindingForIncomingMessage(message) {
        const existing = this.store.getBindingByExternalChat(message.channelId, message.externalChatId);
        if (existing) {
            this.logger('incoming message matched existing binding', JSON.stringify({
                channelId: message.channelId,
                externalChatId: message.externalChatId,
                bindingId: existing.id,
                conversationId: existing.conversationId,
            }));
            return existing;
        }
        const channel = this.store.getChannel(message.channelId);
        const workspace = this.resolveWorkspaceForIncomingMessage(channel);
        if (!workspace) {
            throw new Error(`No workspace available for channel ${message.channelId}`);
        }
        const conversation = this.store.createConversation(workspace.id, 'New Conversation');
        const binding = this.store.createBinding({
            channelId: message.channelId,
            externalChatId: message.externalChatId,
            conversationId: conversation.id,
        });
        this.logger('auto-created binding for incoming chat', JSON.stringify({
            channelId: message.channelId,
            externalChatId: message.externalChatId,
            workspaceId: workspace.id,
            conversationId: conversation.id,
        }));
        return binding;
    }
    async handleIncomingText(message) {
        this.logger('incoming text received', JSON.stringify({
            channelId: message.channelId,
            externalChatId: message.externalChatId,
            updateId: message.updateId,
            textPreview: String(message.text || '').slice(0, 120),
            sourceMessageId: message.sourceMessageId || null,
            senderId: message.senderId || null,
        }));
        const binding = this.ensureBindingForIncomingMessage(message);
        const adapter = this.getAdapter(message.channelId);
        const conversation = this.store.getConversation(binding.conversationId);
        if (!conversation) {
            this.logger('binding points to missing conversation', JSON.stringify({
                bindingId: binding.id,
                conversationId: binding.conversationId,
            }));
            return;
        }
        this.store.updateBinding(binding.id, {
            lastIncomingUpdateId: message.updateId,
        });
        if (this.store.getChannel(message.channelId)?.type === 'feishu' && message.sourceMessageId) {
            this.enqueueFeishuReplyTarget(binding.id, {
                replyToMsgId: message.sourceMessageId,
                chatId: message.externalChatId,
            });
        }
        this.logger('dispatching incoming message to runtime', JSON.stringify({
            channelId: message.channelId,
            bindingId: binding.id,
            conversationId: binding.conversationId,
        }));
        await this.runtime.sendUserMessage(binding.conversationId, message.text);
    }
    async onConversationUpdated(conversation) {
        if (!conversation)
            return;
        const bindings = this.store.listBindingsForConversation(conversation.id);
        for (const binding of bindings) {
            const adapter = this.getAdapter(binding.channelId);
            if (!adapter) {
                continue;
            }
            const channel = this.store.getChannel(binding.channelId);
            if (channel?.type === 'feishu') {
                this.scheduleFeishuSync(binding, conversation, adapter);
                continue;
            }
            if (conversation.status !== 'idle')
                continue;
            const latest = [...conversation.messages].reverse().find((item) => item.role === 'assistant');
            if (!latest || binding.lastOutgoingMessageId === latest.id)
                continue;
            await adapter.sendMessage(binding.externalChatId, latest.text);
            this.store.updateBinding(binding.id, { lastOutgoingMessageId: latest.id });
        }
    }
    scheduleFeishuSync(binding, conversation, adapter) {
        const existing = this.pendingFeishuSyncs.get(binding.id);
        if (existing) {
            existing.binding = binding;
            existing.conversation = conversation;
            existing.adapter = adapter;
            if (existing.processing) {
                existing.queued = true;
                return;
            }
            existing.processing = true;
            existing.queued = false;
            void this.flushFeishuSync(binding.id);
            return;
        }
        this.pendingFeishuSyncs.set(binding.id, {
            binding,
            conversation,
            adapter,
            processing: true,
            queued: false,
        });
        void this.flushFeishuSync(binding.id);
    }
    async flushFeishuSync(bindingId) {
        const pending = this.pendingFeishuSyncs.get(bindingId);
        if (!pending) {
            return;
        }
        while (true) {
            const currentBinding = pending.binding;
            const currentConversation = pending.conversation;
            const currentAdapter = pending.adapter;
            await this.syncFeishuConversation(currentBinding, currentConversation, currentAdapter);
            if (!pending.queued) {
                break;
            }
            pending.queued = false;
        }
        const latest = this.pendingFeishuSyncs.get(bindingId);
        if (latest === pending) {
            latest.processing = false;
            this.pendingFeishuSyncs.delete(bindingId);
        }
    }
    async syncFeishuConversation(binding, conversation, adapter) {
        const session = this.feishuSessions.get(binding.id) || null;
        const draft = conversation.draftAssistantText || '';
        const latest = [...conversation.messages].reverse().find((item) => item.role === 'assistant') || null;
        const recentActivities = [...(conversation.activities || [])].slice(-6);
        const runningStatus = this.buildFeishuStatus(conversation, recentActivities);
        if (conversation.status === 'running') {
            let current = session;
            if (!current) {
                const target = this.peekFeishuReplyTarget(binding.id) || {
                    replyToMsgId: null,
                    chatId: binding.externalChatId,
                };
                current = {
                    chatId: target.chatId,
                    messageId: null,
                    lastText: draft || '...',
                    lastStatus: runningStatus,
                    lastActivitySignature: JSON.stringify(recentActivities),
                    conversationId: conversation.id,
                    lastSentAt: 0,
                    creating: true,
                };
                this.feishuSessions.set(binding.id, current);
                try {
                    const sent = await adapter.sendRichMessage(target.chatId, draft || '...', {
                        state: 'streaming',
                        replyToMsgId: target.replyToMsgId || undefined,
                        showInterrupt: true,
                        systemStatus: runningStatus,
                        recentActivities,
                    });
                    current.messageId = sent?.message_id || sent?.messageId || sent?.data?.message_id || null;
                    current.lastSentAt = Date.now();
                    current.creating = false;
                    this.feishuSessions.set(binding.id, current);
                }
                catch (error) {
                    this.feishuSessions.delete(binding.id);
                    throw error;
                }
                return;
            }
            if (current.creating) {
                return;
            }
            const nextText = draft || current.lastText || '...';
            const nextActivitySignature = JSON.stringify(recentActivities);
            if ((nextText !== current.lastText ||
                runningStatus !== current.lastStatus ||
                nextActivitySignature !== current.lastActivitySignature) &&
                current.messageId) {
                if (Date.now() - current.lastSentAt < FEISHU_MIN_UPDATE_INTERVAL_MS) {
                    return;
                }
                await adapter.sendRichMessage(current.chatId, nextText, {
                    state: 'streaming',
                    messageId: current.messageId,
                    showInterrupt: true,
                    systemStatus: runningStatus,
                    recentActivities,
                });
                current.lastText = nextText;
                current.lastStatus = runningStatus;
                current.lastActivitySignature = nextActivitySignature;
                current.lastSentAt = Date.now();
                this.feishuSessions.set(binding.id, current);
            }
            return;
        }
        if (latest && binding.lastOutgoingMessageId !== latest.id) {
            const current = session;
            if (current?.messageId) {
                this.logger('sending final feishu response by updating existing card', JSON.stringify({
                    bindingId: binding.id,
                    conversationId: conversation.id,
                    messageId: current.messageId,
                }));
                await adapter.sendRichMessageWithContinuation(current.chatId, latest.text, {
                    state: 'completed',
                    messageId: current.messageId,
                    systemStatus: '✅ 已完成',
                    recentActivities,
                });
                this.feishuSessions.delete(binding.id);
                this.shiftFeishuReplyTarget(binding.id);
            }
            else {
                this.logger('sending final feishu response as new message', JSON.stringify({
                    bindingId: binding.id,
                    conversationId: conversation.id,
                    chatId: binding.externalChatId,
                }));
                await adapter.sendRichMessageWithContinuation(binding.externalChatId, latest.text, {
                    state: 'completed',
                    systemStatus: '✅ 已完成',
                    recentActivities,
                });
                this.shiftFeishuReplyTarget(binding.id);
            }
            this.store.updateBinding(binding.id, { lastOutgoingMessageId: latest.id });
            return;
        }
        if (conversation.status === 'error' && session?.messageId) {
            await adapter.sendRichMessageWithContinuation(session.chatId, conversation.lastError || 'Generation failed.', {
                state: 'aborted',
                messageId: session.messageId,
                systemStatus: '❌ 执行失败',
                recentActivities,
            });
            this.feishuSessions.delete(binding.id);
            this.shiftFeishuReplyTarget(binding.id);
        }
    }
    buildFeishuStatus(conversation, recentActivities) {
        if (conversation.status === 'running') {
            const last = [...recentActivities].reverse().find(Boolean);
            if (last) {
                return `⏳ 生成中 · ${last.kind || 'activity'} · ${last.title || ''}`.trim();
            }
            return '⏳ 生成中';
        }
        if (conversation.status === 'error') {
            return '❌ 执行失败';
        }
        return '✅ 已完成';
    }
    async handleFeishuWebhook(channelId, body) {
        this.logger('feishu webhook received', JSON.stringify({
            channelId,
            type: body?.type || null,
            eventType: body?.header?.event_type || null,
            eventId: body?.header?.event_id || null,
        }));
        const channel = this.store.getChannel(channelId);
        if (!channel) {
            throw new Error(`Channel not found: ${channelId}`);
        }
        let adapter = this.getAdapter(channelId);
        if (!adapter) {
            await this.startChannel(channelId);
            adapter = this.getAdapter(channelId);
        }
        if (!adapter.validateVerificationToken(body)) {
            this.logger('feishu webhook rejected due to invalid verification token', JSON.stringify({ channelId }));
            throw new Error('Invalid Feishu verification token');
        }
        if (body?.type === 'url_verification' && body?.challenge) {
            this.logger('feishu url verification challenge handled', JSON.stringify({ channelId }));
            return { challenge: body.challenge };
        }
        const eventType = body?.header?.event_type;
        if (eventType === 'card.action.trigger') {
            const action = body?.event?.action?.value?.action || body?.action?.value?.action;
            const messageId = body?.event?.context?.open_message_id ||
                body?.context?.open_message_id ||
                body?.open_message_id ||
                null;
            if (action === 'interrupt_stream' && messageId) {
                this.logger('feishu card interrupt requested', JSON.stringify({ channelId, messageId }));
                for (const session of this.feishuSessions.values()) {
                    if (session?.messageId === messageId && session?.conversationId) {
                        await this.runtime.interruptConversation(session.conversationId);
                        break;
                    }
                }
            }
            return { ok: true };
        }
        if (eventType !== 'im.message.receive_v1') {
            this.logger('feishu webhook ignored because event type is unsupported', JSON.stringify({ channelId, eventType }));
            return { ok: true, ignored: true };
        }
        const parsed = parseFeishuIncomingMessage({
            message: body?.event?.message,
            sender: body?.event?.sender,
        });
        if (!parsed.chatId || !parsed.messageType) {
            this.logger('feishu message ignored because chatId or messageType is unsupported', JSON.stringify({ channelId, chatId: parsed.chatId, messageType: parsed.messageType }));
            return { ok: true, ignored: true };
        }
        if (!parsed.text) {
            this.logger('feishu message ignored because parsed text is empty', JSON.stringify({ channelId, chatId: parsed.chatId, messageId: parsed.messageId, messageType: parsed.messageType }));
            return { ok: true, ignored: true };
        }
        this.logger('feishu message parsed', JSON.stringify({
            channelId,
            chatId: parsed.chatId,
            messageId: parsed.messageId,
            messageType: parsed.messageType,
            senderId: parsed.senderId,
            textPreview: parsed.text.slice(0, 120),
        }));
        await this.handleIncomingText({
            channelId,
            externalChatId: parsed.chatId,
            text: parsed.text,
            updateId: parsed.messageId || body?.header?.event_id || Date.now(),
            raw: body,
            sourceMessageId: parsed.messageId,
            senderId: parsed.senderId,
        });
        this.logger('feishu message handed to runtime successfully', JSON.stringify({
            channelId,
            chatId: parsed.chatId,
            messageId: parsed.messageId,
        }));
        return { ok: true };
    }
}
