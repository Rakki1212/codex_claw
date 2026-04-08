import { defaultConversationTitle, makeId, nowIso } from './utils.js';
function summarizeItem(item) {
    switch (item?.type) {
        case 'commandExecution':
            return {
                kind: 'command',
                title: item.command,
                detail: item.aggregatedOutput || '',
                status: item.status || 'completed',
            };
        case 'mcpToolCall':
            return {
                kind: 'mcp',
                title: `${item.server}/${item.tool}`,
                detail: item.error?.message || '',
                status: item.status || 'completed',
            };
        case 'plan':
            return {
                kind: 'plan',
                title: 'Plan',
                detail: item.text || '',
                status: 'completed',
            };
        case 'reasoning':
            return {
                kind: 'reasoning',
                title: 'Reasoning',
                detail: Array.isArray(item.summary) ? item.summary.join('\n') : '',
                status: 'completed',
            };
        case 'agentMessage':
            return {
                kind: 'message',
                title: 'Assistant',
                detail: item.text || '',
                status: 'completed',
            };
        default:
            return null;
    }
}
function isThreadNotFoundError(error) {
    const message = error instanceof Error ? error.message : String(error || '');
    return /thread not found/i.test(message);
}
export class CodexRuntime {
    client;
    store;
    bus;
    logger;
    onConversationUpdated;
    onIntentMessage;
    onTurnFinished;
    activeTurns;
    drainingQueues;
    constructor({ client, store, bus, logger, onConversationUpdated, onIntentMessage, onTurnFinished, }) {
        this.client = client;
        this.store = store;
        this.bus = bus;
        this.logger = logger;
        this.onConversationUpdated = onConversationUpdated;
        this.onIntentMessage = onIntentMessage;
        this.onTurnFinished = onTurnFinished;
        this.activeTurns = new Map();
        this.drainingQueues = new Set();
        this.client.on('notification', (message) => {
            this.handleNotification(message).catch((error) => {
                this.logger('runtime notification error', error);
            });
        });
        this.client.on('stderr', (line) => {
            this.logger('codex stderr', line);
        });
    }
    publishConversation(conversationId) {
        const fullConversation = this.store.getConversation(conversationId);
        if (!fullConversation) {
            return;
        }
        const conversation = this.store.getConversationWindow(conversationId, {
            messageLimit: 20,
            activityLimit: 30,
        }) || fullConversation;
        this.bus.publish(conversationId, {
            type: 'conversation.updated',
            conversation,
        });
        if (this.onConversationUpdated) {
            Promise.resolve(this.onConversationUpdated(fullConversation)).catch((error) => {
                this.logger('post-update hook failed', error);
            });
        }
    }
    async ensureThread(conversation) {
        if (conversation.threadId) {
            return conversation.threadId;
        }
        const workspace = this.store.getWorkspace(conversation.workspaceId);
        if (!workspace) {
            throw new Error(`Workspace not found: ${conversation.workspaceId}`);
        }
        const result = await this.client.request('thread/start', {
            cwd: workspace.cwd,
            approvalPolicy: workspace.approvalPolicy,
            sandbox: workspace.sandbox,
            model: workspace.model,
            developerInstructions: workspace.developerInstructions,
            serviceName: 'codex_claw',
            personality: 'pragmatic',
        });
        const threadId = result?.thread?.id;
        if (!threadId) {
            throw new Error('thread/start did not return thread id');
        }
        this.store.updateConversation(conversation.id, (current) => {
            current.threadId = threadId;
        });
        this.publishConversation(conversation.id);
        return threadId;
    }
    resetConversationThread(conversationId) {
        this.store.updateConversation(conversationId, (current) => {
            current.threadId = null;
            current.currentTurnId = null;
        });
        this.publishConversation(conversationId);
    }
    recoverStaleRunningConversation(conversationId) {
        const conversation = this.store.getConversation(conversationId);
        if (!conversation || conversation.status !== 'running') {
            return conversation;
        }
        if (conversation.currentTurnId && this.activeTurns.has(conversation.currentTurnId)) {
            return conversation;
        }
        this.logger('recovering stale running conversation', JSON.stringify({
            conversationId,
            currentTurnId: conversation.currentTurnId,
            threadId: conversation.threadId,
        }));
        this.store.updateConversation(conversationId, (current) => {
            current.status = 'idle';
            current.currentTurnId = null;
            current.draftAssistantText = '';
            current.lastError = current.lastError || 'Recovered stale running conversation state.';
            current.activities.push({
                id: makeId('act'),
                kind: 'system',
                title: 'Recovered Conversation',
                detail: 'Recovered stale running state before accepting a new message.',
                status: 'completed',
                createdAt: nowIso(),
            });
        });
        this.publishConversation(conversationId);
        return this.store.getConversation(conversationId);
    }
    async startTurn(conversationId, inputText, threadId, workspaceCwd) {
        const result = await this.client.request('turn/start', {
            threadId,
            cwd: workspaceCwd,
            input: [
                {
                    type: 'text',
                    text: inputText,
                    text_elements: [],
                },
            ],
        });
        const turnId = result?.turn?.id || null;
        this.store.updateConversation(conversationId, (current) => {
            current.currentTurnId = turnId;
        });
        if (turnId) {
            this.activeTurns.set(turnId, conversationId);
        }
        this.publishConversation(conversationId);
        return this.store.getConversation(conversationId);
    }
    async processConversationMessage(conversationId, text, options) {
        const inputText = String(text || '').trim();
        if (!inputText) {
            throw new Error('Message text is required');
        }
        const conversation = this.recoverStaleRunningConversation(conversationId);
        if (!conversation) {
            throw new Error(`Conversation not found: ${conversationId}`);
        }
        const message = {
            id: options?.messageId || makeId('msg'),
            role: 'user',
            text: inputText,
            createdAt: nowIso(),
        };
        const intentResult = this.onIntentMessage
            ? await this.onIntentMessage({ conversation, text: inputText })
            : null;
        if (intentResult) {
            this.store.updateConversation(conversationId, (current) => {
                if (!options?.skipUserMessageInsert) {
                    current.messages.push(message);
                }
                current.messages.push({
                    id: makeId('msg'),
                    role: 'assistant',
                    text: intentResult.assistantText,
                    createdAt: nowIso(),
                });
                current.status = 'idle';
                current.lastError = null;
                current.draftAssistantText = '';
                if (current.title === 'New Conversation' || current.messages.length === 1) {
                    current.title = defaultConversationTitle(inputText);
                }
                current.activities.push({
                    id: makeId('act'),
                    kind: 'plan',
                    title: 'Scheduled Task',
                    detail: intentResult.activityDetail || 'Natural-language schedule intent created a scheduled task.',
                    status: 'completed',
                    createdAt: nowIso(),
                });
            });
            this.publishConversation(conversationId);
            await this.drainQueuedMessages(conversationId);
            return this.store.getConversation(conversationId);
        }
        this.store.updateConversation(conversationId, (current) => {
            if (!options?.skipUserMessageInsert) {
                current.messages.push(message);
            }
            current.status = 'running';
            current.lastError = null;
            current.draftAssistantText = '';
            if (current.title === 'New Conversation' ||
                current.messages.length === 1) {
                current.title = defaultConversationTitle(inputText);
            }
        });
        this.publishConversation(conversationId);
        try {
            let threadId = await this.ensureThread(this.store.getConversation(conversationId));
            const workspace = this.store.getWorkspace(conversation.workspaceId);
            try {
                return await this.startTurn(conversationId, inputText, threadId, workspace.cwd);
            }
            catch (error) {
                if (!isThreadNotFoundError(error)) {
                    throw error;
                }
                this.logger('stale thread detected, recreating thread', conversationId, threadId);
                this.resetConversationThread(conversationId);
                threadId = await this.ensureThread(this.store.getConversation(conversationId));
                return await this.startTurn(conversationId, inputText, threadId, workspace.cwd);
            }
        }
        catch (error) {
            this.store.updateConversation(conversationId, (current) => {
                current.status = 'error';
                current.lastError = error instanceof Error ? error.message : String(error);
                current.currentTurnId = null;
                current.draftAssistantText = '';
            });
            this.publishConversation(conversationId);
            throw error;
        }
    }
    async drainQueuedMessages(conversationId) {
        const conversation = this.recoverStaleRunningConversation(conversationId);
        if (!conversation || conversation.status === 'running') {
            return;
        }
        if (this.drainingQueues.has(conversationId)) {
            return;
        }
        this.drainingQueues.add(conversationId);
        try {
            while (true) {
                const current = this.recoverStaleRunningConversation(conversationId);
                if (!current || current.status === 'running') {
                    return;
                }
                const nextQueued = this.store.peekQueuedConversationMessage(conversationId);
                if (!nextQueued) {
                    return;
                }
                this.store.deleteQueuedConversationMessage(nextQueued.id);
                await this.processConversationMessage(conversationId, nextQueued.text, {
                    messageId: nextQueued.messageId,
                    skipUserMessageInsert: true,
                });
                const updated = this.store.getConversation(conversationId);
                if (!updated || updated.status === 'running' || updated.status === 'error') {
                    return;
                }
            }
        }
        finally {
            this.drainingQueues.delete(conversationId);
        }
    }
    async sendUserMessage(conversationId, text, options) {
        const inputText = String(text || '').trim();
        if (!inputText) {
            throw new Error('Message text is required');
        }
        const conversation = this.recoverStaleRunningConversation(conversationId);
        if (!conversation) {
            throw new Error(`Conversation not found: ${conversationId}`);
        }
        if (conversation.status === 'running') {
            const queuedMessageId = options?.messageId || makeId('msg');
            this.store.updateConversation(conversationId, (current) => {
                current.messages.push({
                    id: queuedMessageId,
                    role: 'user',
                    text: inputText,
                    createdAt: nowIso(),
                });
                current.activities.push({
                    id: makeId('act'),
                    kind: 'system',
                    title: 'Queued Message',
                    detail: 'Message queued while the current turn is still running.',
                    status: 'completed',
                    createdAt: nowIso(),
                });
            });
            this.store.createQueuedConversationMessage({
                conversationId,
                messageId: queuedMessageId,
                text: inputText,
            });
            this.publishConversation(conversationId);
            return this.store.getConversation(conversationId);
        }
        return await this.processConversationMessage(conversationId, inputText, {
            messageId: options?.messageId,
        });
    }
    async interruptConversation(conversationId) {
        const conversation = this.store.getConversation(conversationId);
        if (!conversation) {
            throw new Error(`Conversation not found: ${conversationId}`);
        }
        if (!conversation.threadId || !conversation.currentTurnId) {
            throw new Error('No running turn to interrupt');
        }
        await this.client.request('turn/interrupt', {
            threadId: conversation.threadId,
            turnId: conversation.currentTurnId,
        });
    }
    conversationIdForThread(threadId) {
        return this.store.findConversationByThreadId(threadId)?.id || null;
    }
    async handleNotification(message) {
        const params = message.params || {};
        const threadId = params.threadId || params.thread?.id || null;
        const conversationId = threadId ? this.conversationIdForThread(threadId) : null;
        if (!conversationId) {
            return;
        }
        switch (message.method) {
            case 'turn/started': {
                this.store.updateConversation(conversationId, (conversation) => {
                    conversation.status = 'running';
                    conversation.currentTurnId = params.turn?.id || conversation.currentTurnId;
                });
                break;
            }
            case 'item/agentMessage/delta': {
                this.store.updateConversation(conversationId, (conversation) => {
                    conversation.draftAssistantText += params.delta || '';
                });
                break;
            }
            case 'item/started':
            case 'item/completed': {
                const item = params.item;
                const activity = summarizeItem(item);
                if (activity) {
                    this.store.updateConversation(conversationId, (conversation) => {
                        conversation.activities.push({
                            id: makeId('act'),
                            kind: activity.kind,
                            title: activity.title,
                            detail: activity.detail,
                            status: activity.status,
                            createdAt: nowIso(),
                        });
                    });
                }
                break;
            }
            case 'turn/completed': {
                let finishedTurnId = null;
                let finishedStatus = params.turn?.status === 'failed' ? 'failed' : 'completed';
                let finishedError = null;
                this.store.updateConversation(conversationId, (conversation) => {
                    const text = conversation.draftAssistantText.trim();
                    if (text) {
                        conversation.messages.push({
                            id: makeId('msg'),
                            role: 'assistant',
                            text,
                            createdAt: nowIso(),
                        });
                    }
                    conversation.draftAssistantText = '';
                    conversation.status = params.turn?.status === 'failed' ? 'error' : 'idle';
                    conversation.lastError = params.turn?.error ? JSON.stringify(params.turn.error) : null;
                    finishedTurnId = params.turn?.id || conversation.currentTurnId || null;
                    finishedError = conversation.lastError;
                    if (conversation.currentTurnId) {
                        this.activeTurns.delete(conversation.currentTurnId);
                    }
                    conversation.currentTurnId = null;
                });
                if (this.onTurnFinished) {
                    const updatedConversation = this.store.getConversation(conversationId);
                    if (updatedConversation) {
                        Promise.resolve(this.onTurnFinished({
                            conversation: updatedConversation,
                            turnId: finishedTurnId,
                            status: finishedStatus,
                            error: finishedError,
                        })).catch((error) => {
                            this.logger('turn-finished hook failed', error);
                        });
                    }
                }
                void this.drainQueuedMessages(conversationId);
                break;
            }
            case 'thread/status/changed': {
                this.store.updateConversation(conversationId, (conversation) => {
                    if (params.status === 'running' && conversation.status !== 'running') {
                        conversation.status = 'running';
                    }
                });
                break;
            }
            default:
                return;
        }
        this.publishConversation(conversationId);
    }
}
