import fs from 'fs';
import path from 'path';
import { SQLiteDatabase } from './sqlite.js';
import { ensureDir, makeId, nowIso, readJson, safeSlug } from './utils.js';
const DEFAULT_WORKSPACE_SANDBOX = 'danger-full-access';
const DEFAULT_WORKSPACE_APPROVAL_POLICY = 'never';
const DEFAULT_DEVELOPER_INSTRUCTIONS = 'You are Codex Claw, a pragmatic coding agent running inside a hosted workspace.';
export class Store {
    rootDir;
    dataDir;
    workspaceRoot;
    dbFile;
    legacyStoreFile;
    db;
    constructor(rootDir) {
        this.rootDir = rootDir;
        this.dataDir = path.join(rootDir, 'data');
        this.workspaceRoot = path.join(this.dataDir, 'workspaces');
        this.dbFile = path.join(this.dataDir, 'codex_claw.sqlite');
        this.legacyStoreFile = path.join(this.dataDir, 'store.json');
        ensureDir(this.dataDir);
        ensureDir(this.workspaceRoot);
        this.db = new SQLiteDatabase(this.dbFile);
        this.migrateLegacyJsonIfNeeded();
        this.migrateWorkspaceExecutionPolicyIfNeeded();
    }
    migrateLegacyJsonIfNeeded() {
        const workspaceCount = Number(this.db.scalar('SELECT COUNT(*) AS count FROM workspaces')) || 0;
        if (workspaceCount > 0 || !fs.existsSync(this.legacyStoreFile)) {
            return;
        }
        const legacy = readJson(this.legacyStoreFile, { workspaces: [], conversations: [] });
        for (const workspace of legacy.workspaces || []) {
            this.db.exec(`INSERT INTO workspaces (
          id, name, cwd, model, sandbox, approval_policy, developer_instructions, created_at, updated_at
        ) VALUES (
          ${this.db.value(workspace.id)},
          ${this.db.value(workspace.name)},
          ${this.db.value(workspace.cwd)},
          ${this.db.value(workspace.model || 'gpt-5.1-codex')},
          ${this.db.value(workspace.sandbox || DEFAULT_WORKSPACE_SANDBOX)},
          ${this.db.value(workspace.approvalPolicy || DEFAULT_WORKSPACE_APPROVAL_POLICY)},
          ${this.db.value(workspace.developerInstructions || DEFAULT_DEVELOPER_INSTRUCTIONS)},
          ${this.db.value(workspace.createdAt || nowIso())},
          ${this.db.value(workspace.updatedAt || nowIso())}
        )`);
        }
        for (const conversation of legacy.conversations || []) {
            this.replaceConversation(conversation);
        }
    }
    migrateWorkspaceExecutionPolicyIfNeeded() {
        this.db.exec(`UPDATE workspaces SET
        sandbox = ${this.db.value(DEFAULT_WORKSPACE_SANDBOX)},
        updated_at = ${this.db.value(nowIso())}
      WHERE sandbox = 'workspace-write'
        AND approval_policy = ${this.db.value(DEFAULT_WORKSPACE_APPROVAL_POLICY)}`);
    }
    rowToWorkspace(row) {
        if (!row)
            return null;
        return {
            id: row.id,
            name: row.name,
            cwd: row.cwd,
            model: row.model,
            sandbox: row.sandbox,
            approvalPolicy: row.approval_policy,
            developerInstructions: row.developer_instructions,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    hydrateConversationSummary(row) {
        if (!row)
            return null;
        const queuedMessageCount = Number(this.db.scalar(`SELECT COUNT(*) FROM queued_messages WHERE conversation_id = ${this.db.value(row.id)}`)) || 0;
        const totalMessageCount = Number(this.db.scalar(`SELECT COUNT(*) FROM messages WHERE conversation_id = ${this.db.value(row.id)}`)) || 0;
        const totalActivityCount = Number(this.db.scalar(`SELECT COUNT(*) FROM activities WHERE conversation_id = ${this.db.value(row.id)}`)) || 0;
        return {
            id: row.id,
            workspaceId: row.workspace_id,
            title: row.title,
            threadId: row.thread_id,
            currentTurnId: row.current_turn_id,
            status: row.status,
            draftAssistantText: row.draft_assistant_text,
            lastError: row.last_error,
            messages: [],
            totalMessageCount,
            hasMoreMessages: totalMessageCount > 0,
            oldestLoadedMessageAt: null,
            queuedMessages: [],
            queuedMessageCount,
            activities: [],
            totalActivityCount,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    listConversationMessages(conversationId, options) {
        const limit = Math.max(1, Math.min(Number(options?.limit || 20), 200));
        const beforeClause = options?.before ? `AND created_at < ${this.db.value(options.before)}` : '';
        return this.db.query(`SELECT id, role, text, created_at
       FROM messages
       WHERE conversation_id = ${this.db.value(conversationId)}
       ${beforeClause}
       ORDER BY created_at DESC
       LIMIT ${limit}`).map((item) => ({
            id: item.id,
            role: item.role,
            text: item.text,
            createdAt: item.created_at,
        })).reverse();
    }
    listConversationActivities(conversationId, limit = 30) {
        return this.db.query(`SELECT id, kind, title, detail, status, created_at
       FROM activities
       WHERE conversation_id = ${this.db.value(conversationId)}
       ORDER BY created_at DESC
       LIMIT ${Math.max(1, Math.min(Number(limit || 30), 200))}`).map((item) => ({
            id: item.id,
            kind: item.kind,
            title: item.title,
            detail: item.detail,
            status: item.status,
            createdAt: item.created_at,
        })).reverse();
    }
    hydrateConversation(row, options) {
        if (!row)
            return null;
        const messages = this.listConversationMessages(row.id, {
            limit: options?.messageLimit || 20,
            before: options?.messageBefore || null,
        });
        const queuedMessages = this.listQueuedConversationMessages(row.id);
        const activities = this.listConversationActivities(row.id, options?.activityLimit || 30);
        const totalMessageCount = Number(this.db.scalar(`SELECT COUNT(*) FROM messages WHERE conversation_id = ${this.db.value(row.id)}`)) || 0;
        const totalActivityCount = Number(this.db.scalar(`SELECT COUNT(*) FROM activities WHERE conversation_id = ${this.db.value(row.id)}`)) || 0;
        return {
            id: row.id,
            workspaceId: row.workspace_id,
            title: row.title,
            threadId: row.thread_id,
            currentTurnId: row.current_turn_id,
            status: row.status,
            draftAssistantText: row.draft_assistant_text,
            lastError: row.last_error,
            messages,
            totalMessageCount,
            hasMoreMessages: totalMessageCount > messages.length,
            oldestLoadedMessageAt: messages[0]?.createdAt || null,
            queuedMessages,
            queuedMessageCount: queuedMessages.length,
            activities,
            totalActivityCount,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    replaceConversation(conversation) {
        const exists = Number(this.db.scalar(`SELECT COUNT(*) FROM conversations WHERE id = ${this.db.value(conversation.id)}`)) > 0;
        const statements = exists
            ? [
                `UPDATE conversations SET
          workspace_id = ${this.db.value(conversation.workspaceId)},
          title = ${this.db.value(conversation.title)},
          thread_id = ${this.db.value(conversation.threadId)},
          current_turn_id = ${this.db.value(conversation.currentTurnId)},
          status = ${this.db.value(conversation.status)},
          draft_assistant_text = ${this.db.value(conversation.draftAssistantText || '')},
          last_error = ${this.db.value(conversation.lastError)},
          created_at = ${this.db.value(conversation.createdAt)},
          updated_at = ${this.db.value(conversation.updatedAt)}
        WHERE id = ${this.db.value(conversation.id)}`,
                `DELETE FROM messages WHERE conversation_id = ${this.db.value(conversation.id)}`,
                `DELETE FROM activities WHERE conversation_id = ${this.db.value(conversation.id)}`,
            ]
            : [
                `INSERT INTO conversations (
          id, workspace_id, title, thread_id, current_turn_id, status, draft_assistant_text, last_error, created_at, updated_at
        ) VALUES (
          ${this.db.value(conversation.id)},
          ${this.db.value(conversation.workspaceId)},
          ${this.db.value(conversation.title)},
          ${this.db.value(conversation.threadId)},
          ${this.db.value(conversation.currentTurnId)},
          ${this.db.value(conversation.status)},
          ${this.db.value(conversation.draftAssistantText || '')},
          ${this.db.value(conversation.lastError)},
          ${this.db.value(conversation.createdAt)},
          ${this.db.value(conversation.updatedAt)}
        )`,
                `DELETE FROM messages WHERE conversation_id = ${this.db.value(conversation.id)}`,
                `DELETE FROM activities WHERE conversation_id = ${this.db.value(conversation.id)}`,
            ];
        for (const message of conversation.messages || []) {
            statements.push(`INSERT INTO messages (id, conversation_id, role, text, created_at) VALUES (
          ${this.db.value(message.id)},
          ${this.db.value(conversation.id)},
          ${this.db.value(message.role)},
          ${this.db.value(message.text)},
          ${this.db.value(message.createdAt)}
        )`);
        }
        for (const activity of conversation.activities || []) {
            statements.push(`INSERT INTO activities (id, conversation_id, kind, title, detail, status, created_at) VALUES (
          ${this.db.value(activity.id)},
          ${this.db.value(conversation.id)},
          ${this.db.value(activity.kind)},
          ${this.db.value(activity.title)},
          ${this.db.value(activity.detail || '')},
          ${this.db.value(activity.status)},
          ${this.db.value(activity.createdAt)}
        )`);
        }
        this.db.execBatch(statements);
    }
    listWorkspaces() {
        return this.db
            .query('SELECT * FROM workspaces ORDER BY updated_at DESC')
            .map((row) => this.rowToWorkspace(row));
    }
    getWorkspace(workspaceId) {
        return this.rowToWorkspace(this.db.query(`SELECT * FROM workspaces WHERE id = ${this.db.value(workspaceId)} LIMIT 1`)[0]);
    }
    updateWorkspace(workspaceId, patch) {
        const current = this.getWorkspace(workspaceId);
        if (!current) {
            throw new Error(`Workspace not found: ${workspaceId}`);
        }
        const next = {
            ...current,
            ...patch,
            updatedAt: nowIso(),
        };
        this.db.exec(`UPDATE workspaces SET
        name = ${this.db.value(next.name)},
        cwd = ${this.db.value(next.cwd)},
        model = ${this.db.value(next.model)},
        sandbox = ${this.db.value(next.sandbox)},
        approval_policy = ${this.db.value(next.approvalPolicy)},
        developer_instructions = ${this.db.value(next.developerInstructions)},
        updated_at = ${this.db.value(next.updatedAt)}
      WHERE id = ${this.db.value(workspaceId)}`);
        return this.getWorkspace(workspaceId);
    }
    createWorkspace(input) {
        const timestamp = nowIso();
        const slugBase = safeSlug(input.name);
        let cwd = path.join(this.workspaceRoot, slugBase);
        let suffix = 2;
        while (this.db.scalar(`SELECT id FROM workspaces WHERE cwd = ${this.db.value(cwd)} LIMIT 1`)) {
            cwd = path.join(this.workspaceRoot, `${slugBase}-${suffix}`);
            suffix += 1;
        }
        ensureDir(cwd);
        const workspace = {
            id: makeId('ws'),
            name: input.name.trim(),
            cwd,
            model: input.model || 'gpt-5.1-codex',
            sandbox: input.sandbox || DEFAULT_WORKSPACE_SANDBOX,
            approvalPolicy: input.approvalPolicy || DEFAULT_WORKSPACE_APPROVAL_POLICY,
            developerInstructions: input.developerInstructions ||
                DEFAULT_DEVELOPER_INSTRUCTIONS,
            createdAt: timestamp,
            updatedAt: timestamp,
        };
        this.db.exec(`INSERT INTO workspaces (
        id, name, cwd, model, sandbox, approval_policy, developer_instructions, created_at, updated_at
      ) VALUES (
        ${this.db.value(workspace.id)},
        ${this.db.value(workspace.name)},
        ${this.db.value(workspace.cwd)},
        ${this.db.value(workspace.model)},
        ${this.db.value(workspace.sandbox)},
        ${this.db.value(workspace.approvalPolicy)},
        ${this.db.value(workspace.developerInstructions)},
        ${this.db.value(workspace.createdAt)},
        ${this.db.value(workspace.updatedAt)}
      )`);
        return workspace;
    }
    deleteWorkspace(workspaceId) {
        if (!this.getWorkspace(workspaceId)) {
            throw new Error(`Workspace not found: ${workspaceId}`);
        }
        this.db.exec(`DELETE FROM workspaces WHERE id = ${this.db.value(workspaceId)}`);
    }
    listConversations(workspaceId) {
        return this.db
            .query(`SELECT * FROM conversations
         WHERE workspace_id = ${this.db.value(workspaceId)}
         ORDER BY updated_at DESC`)
            .map((row) => this.hydrateConversationSummary(row));
    }
    getConversation(conversationId) {
        return this.hydrateConversation(this.db.query(`SELECT * FROM conversations WHERE id = ${this.db.value(conversationId)} LIMIT 1`)[0]);
    }
    getConversationWindow(conversationId, options) {
        return this.hydrateConversation(this.db.query(`SELECT * FROM conversations WHERE id = ${this.db.value(conversationId)} LIMIT 1`)[0], options);
    }
    findConversationByThreadId(threadId) {
        return this.hydrateConversation(this.db.query(`SELECT * FROM conversations WHERE thread_id = ${this.db.value(threadId)} LIMIT 1`)[0]);
    }
    createConversation(workspaceId, title) {
        const timestamp = nowIso();
        const conversation = {
            id: makeId('conv'),
            workspaceId,
            title: title?.trim() || 'New Conversation',
            threadId: null,
            currentTurnId: null,
            status: 'idle',
            draftAssistantText: '',
            lastError: null,
            messages: [],
            totalMessageCount: 0,
            hasMoreMessages: false,
            oldestLoadedMessageAt: null,
            queuedMessages: [],
            queuedMessageCount: 0,
            activities: [],
            totalActivityCount: 0,
            createdAt: timestamp,
            updatedAt: timestamp,
        };
        this.replaceConversation(conversation);
        return conversation;
    }
    deleteConversation(conversationId) {
        if (!this.getConversation(conversationId)) {
            throw new Error(`Conversation not found: ${conversationId}`);
        }
        this.db.exec(`DELETE FROM conversations WHERE id = ${this.db.value(conversationId)}`);
    }
    updateConversation(conversationId, updater) {
        const conversation = this.getConversation(conversationId);
        if (!conversation) {
            throw new Error(`Conversation not found: ${conversationId}`);
        }
        updater(conversation);
        conversation.updatedAt = nowIso();
        this.replaceConversation(conversation);
        return conversation;
    }
    resetWorkspaceConversationThreads(workspaceId) {
        const conversations = this.listConversations(workspaceId);
        let resetCount = 0;
        for (const conversation of conversations) {
            if (conversation.status === 'running') {
                continue;
            }
            if (!conversation.threadId && !conversation.currentTurnId) {
                continue;
            }
            this.updateConversation(conversation.id, (current) => {
                current.threadId = null;
                current.currentTurnId = null;
            });
            resetCount += 1;
        }
        return resetCount;
    }
    rowToChannel(row) {
        if (!row)
            return null;
        return {
            id: row.id,
            type: row.type,
            name: row.name,
            config: JSON.parse(row.config_json || '{}'),
            status: row.status,
            lastError: row.last_error,
            cursor: row.cursor,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    listChannels() {
        return this.db.query('SELECT * FROM im_channels ORDER BY created_at ASC').map((row) => this.rowToChannel(row));
    }
    getChannel(channelId) {
        return this.rowToChannel(this.db.query(`SELECT * FROM im_channels WHERE id = ${this.db.value(channelId)} LIMIT 1`)[0]);
    }
    createChannel(input) {
        if (!input?.type) {
            throw new Error('Channel type is required');
        }
        const channel = {
            id: makeId('im'),
            type: input.type,
            name: input.name,
            config: input.config || {},
            status: 'stopped',
            lastError: null,
            cursor: null,
            createdAt: nowIso(),
            updatedAt: nowIso(),
        };
        this.db.exec(`INSERT INTO im_channels (
        id, type, name, config_json, status, last_error, cursor, created_at, updated_at
      ) VALUES (
        ${this.db.value(channel.id)},
        ${this.db.value(channel.type)},
        ${this.db.value(channel.name)},
        ${this.db.value(JSON.stringify(channel.config))},
        ${this.db.value(channel.status)},
        NULL,
        NULL,
        ${this.db.value(channel.createdAt)},
        ${this.db.value(channel.updatedAt)}
      )`);
        return channel;
    }
    deleteChannel(channelId) {
        if (!this.getChannel(channelId)) {
            throw new Error(`Channel not found: ${channelId}`);
        }
        this.db.exec(`DELETE FROM im_channels WHERE id = ${this.db.value(channelId)}`);
    }
    updateChannel(channelId, patch) {
        const current = this.getChannel(channelId);
        if (!current) {
            throw new Error(`Channel not found: ${channelId}`);
        }
        const next = {
            ...current,
            ...patch,
            config: patch.config ? patch.config : current.config,
            updatedAt: nowIso(),
        };
        this.db.exec(`UPDATE im_channels SET
        name = ${this.db.value(next.name)},
        config_json = ${this.db.value(JSON.stringify(next.config || {}))},
        status = ${this.db.value(next.status)},
        last_error = ${this.db.value(next.lastError)},
        cursor = ${this.db.value(next.cursor)},
        updated_at = ${this.db.value(next.updatedAt)}
      WHERE id = ${this.db.value(channelId)}`);
        return this.getChannel(channelId);
    }
    rowToBinding(row) {
        if (!row)
            return null;
        return {
            id: row.id,
            channelId: row.channel_id,
            externalChatId: row.external_chat_id,
            conversationId: row.conversation_id,
            lastIncomingUpdateId: row.last_incoming_update_id,
            lastOutgoingMessageId: row.last_outgoing_message_id,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    listBindings() {
        return this.db.query('SELECT * FROM im_bindings ORDER BY created_at ASC').map((row) => this.rowToBinding(row));
    }
    listBindingsForConversation(conversationId) {
        return this.db.query(`SELECT * FROM im_bindings WHERE conversation_id = ${this.db.value(conversationId)} ORDER BY created_at ASC`).map((row) => this.rowToBinding(row));
    }
    listBindingsForChannel(channelId) {
        return this.db.query(`SELECT * FROM im_bindings WHERE channel_id = ${this.db.value(channelId)} ORDER BY created_at ASC`).map((row) => this.rowToBinding(row));
    }
    getBindingByExternalChat(channelId, externalChatId) {
        return this.rowToBinding(this.db.query(`SELECT * FROM im_bindings
         WHERE channel_id = ${this.db.value(channelId)}
         AND external_chat_id = ${this.db.value(String(externalChatId))}
         LIMIT 1`)[0]);
    }
    createBinding(input) {
        if (!this.getChannel(input.channelId)) {
            throw new Error(`Channel not found: ${input.channelId}`);
        }
        if (!this.getConversation(input.conversationId)) {
            throw new Error(`Conversation not found: ${input.conversationId}`);
        }
        const binding = {
            id: makeId('bind'),
            channelId: input.channelId,
            externalChatId: String(input.externalChatId),
            conversationId: input.conversationId,
            lastIncomingUpdateId: null,
            lastOutgoingMessageId: null,
            createdAt: nowIso(),
            updatedAt: nowIso(),
        };
        this.db.exec(`INSERT INTO im_bindings (
        id, channel_id, external_chat_id, conversation_id, last_incoming_update_id, last_outgoing_message_id, created_at, updated_at
      ) VALUES (
        ${this.db.value(binding.id)},
        ${this.db.value(binding.channelId)},
        ${this.db.value(binding.externalChatId)},
        ${this.db.value(binding.conversationId)},
        NULL,
        NULL,
        ${this.db.value(binding.createdAt)},
        ${this.db.value(binding.updatedAt)}
      )`);
        return binding;
    }
    updateBinding(bindingId, patch) {
        const current = this.rowToBinding(this.db.query(`SELECT * FROM im_bindings WHERE id = ${this.db.value(bindingId)} LIMIT 1`)[0]);
        if (!current) {
            throw new Error(`Binding not found: ${bindingId}`);
        }
        const next = {
            ...current,
            ...patch,
            updatedAt: nowIso(),
        };
        this.db.exec(`UPDATE im_bindings SET
        external_chat_id = ${this.db.value(next.externalChatId)},
        conversation_id = ${this.db.value(next.conversationId)},
        last_incoming_update_id = ${this.db.value(next.lastIncomingUpdateId)},
        last_outgoing_message_id = ${this.db.value(next.lastOutgoingMessageId)},
        updated_at = ${this.db.value(next.updatedAt)}
      WHERE id = ${this.db.value(bindingId)}`);
        return this.rowToBinding(this.db.query(`SELECT * FROM im_bindings WHERE id = ${this.db.value(bindingId)} LIMIT 1`)[0]);
    }
    deleteBinding(bindingId) {
        const binding = this.rowToBinding(this.db.query(`SELECT * FROM im_bindings WHERE id = ${this.db.value(bindingId)} LIMIT 1`)[0]);
        if (!binding) {
            throw new Error(`Binding not found: ${bindingId}`);
        }
        this.db.exec(`DELETE FROM im_bindings WHERE id = ${this.db.value(bindingId)}`);
    }
    rowToQueuedConversationMessage(row) {
        if (!row)
            return null;
        return {
            id: row.id,
            conversationId: row.conversation_id,
            messageId: row.message_id,
            text: row.text,
            createdAt: row.created_at,
        };
    }
    listQueuedConversationMessages(conversationId) {
        return this.db
            .query(`SELECT * FROM queued_messages
         WHERE conversation_id = ${this.db.value(conversationId)}
         ORDER BY created_at ASC`)
            .map((row) => this.rowToQueuedConversationMessage(row));
    }
    peekQueuedConversationMessage(conversationId) {
        return this.rowToQueuedConversationMessage(this.db.query(`SELECT * FROM queued_messages
         WHERE conversation_id = ${this.db.value(conversationId)}
         ORDER BY created_at ASC
         LIMIT 1`)[0]);
    }
    createQueuedConversationMessage(input) {
        if (!this.getConversation(input.conversationId)) {
            throw new Error(`Conversation not found: ${input.conversationId}`);
        }
        const queuedMessage = {
            id: makeId('qmsg'),
            conversationId: input.conversationId,
            messageId: input.messageId,
            text: input.text,
            createdAt: nowIso(),
        };
        this.db.exec(`INSERT INTO queued_messages (
        id, conversation_id, message_id, text, created_at
      ) VALUES (
        ${this.db.value(queuedMessage.id)},
        ${this.db.value(queuedMessage.conversationId)},
        ${this.db.value(queuedMessage.messageId)},
        ${this.db.value(queuedMessage.text)},
        ${this.db.value(queuedMessage.createdAt)}
      )`);
        return queuedMessage;
    }
    deleteQueuedConversationMessage(queuedMessageId) {
        this.db.exec(`DELETE FROM queued_messages WHERE id = ${this.db.value(queuedMessageId)}`);
    }
    rowToScheduledTask(row) {
        if (!row)
            return null;
        return {
            id: row.id,
            workspaceId: row.workspace_id,
            conversationId: row.conversation_id,
            title: row.title,
            prompt: row.prompt,
            cron: row.cron,
            timezone: row.timezone,
            status: row.status,
            missedRunPolicy: row.missed_run_policy || 'run_once',
            lastRunAt: row.last_run_at,
            nextRunAt: row.next_run_at,
            lastError: row.last_error,
            activeRunId: row.active_run_id,
            lockedAt: row.locked_at,
            createdAt: row.created_at,
            updatedAt: row.updated_at,
        };
    }
    rowToScheduledTaskRun(row) {
        if (!row)
            return null;
        return {
            id: row.id,
            taskId: row.task_id,
            conversationId: row.conversation_id,
            sourceMessageId: row.source_message_id,
            turnId: row.turn_id,
            triggerSource: row.trigger_source,
            scheduledFor: row.scheduled_for,
            startedAt: row.started_at,
            finishedAt: row.finished_at,
            status: row.status,
            detail: row.detail,
            error: row.error,
            conversationStatus: row.conversation_status,
            conversationCompletedAt: row.conversation_completed_at,
            conversationError: row.conversation_error,
        };
    }
    listScheduledTasks() {
        return this.db
            .query('SELECT * FROM scheduled_tasks ORDER BY created_at DESC')
            .map((row) => this.rowToScheduledTask(row));
    }
    listScheduledTasksForWorkspace(workspaceId) {
        return this.db
            .query(`SELECT * FROM scheduled_tasks
         WHERE workspace_id = ${this.db.value(workspaceId)}
         ORDER BY created_at DESC`)
            .map((row) => this.rowToScheduledTask(row));
    }
    listScheduledTasksForConversation(conversationId) {
        return this.db
            .query(`SELECT * FROM scheduled_tasks
         WHERE conversation_id = ${this.db.value(conversationId)}
         ORDER BY created_at DESC`)
            .map((row) => this.rowToScheduledTask(row));
    }
    listDueScheduledTasks(nowIsoValue) {
        return this.db
            .query(`SELECT * FROM scheduled_tasks
         WHERE status = 'enabled'
           AND next_run_at IS NOT NULL
           AND next_run_at <= ${this.db.value(nowIsoValue)}
         ORDER BY next_run_at ASC`)
            .map((row) => this.rowToScheduledTask(row));
    }
    getScheduledTask(taskId) {
        return this.rowToScheduledTask(this.db.query(`SELECT * FROM scheduled_tasks WHERE id = ${this.db.value(taskId)} LIMIT 1`)[0]);
    }
    listScheduledTaskRuns(taskId, limit = 20) {
        return this.db
            .query(`SELECT * FROM scheduled_task_runs
         WHERE task_id = ${this.db.value(taskId)}
         ORDER BY started_at DESC
         LIMIT ${this.db.value(limit)}`)
            .map((row) => this.rowToScheduledTaskRun(row));
    }
    findScheduledTaskRunByTurnId(turnId) {
        return this.rowToScheduledTaskRun(this.db.query(`SELECT * FROM scheduled_task_runs
         WHERE turn_id = ${this.db.value(turnId)}
         ORDER BY started_at DESC
         LIMIT 1`)[0]);
    }
    createScheduledTask(input) {
        if (!this.getWorkspace(input.workspaceId)) {
            throw new Error(`Workspace not found: ${input.workspaceId}`);
        }
        const conversation = this.getConversation(input.conversationId);
        if (!conversation) {
            throw new Error(`Conversation not found: ${input.conversationId}`);
        }
        if (conversation.workspaceId !== input.workspaceId) {
            throw new Error('Conversation does not belong to the workspace');
        }
        const task = {
            id: makeId('task'),
            workspaceId: input.workspaceId,
            conversationId: input.conversationId,
            title: input.title,
            prompt: input.prompt,
            cron: input.cron,
            timezone: input.timezone || 'Asia/Shanghai',
            status: input.status || 'enabled',
            missedRunPolicy: input.missedRunPolicy || 'run_once',
            lastRunAt: null,
            nextRunAt: input.nextRunAt || null,
            lastError: null,
            activeRunId: null,
            lockedAt: null,
            createdAt: nowIso(),
            updatedAt: nowIso(),
        };
        this.db.exec(`INSERT INTO scheduled_tasks (
        id, workspace_id, conversation_id, title, prompt, cron, timezone, status, missed_run_policy, last_run_at, next_run_at, last_error, active_run_id, locked_at, created_at, updated_at
      ) VALUES (
        ${this.db.value(task.id)},
        ${this.db.value(task.workspaceId)},
        ${this.db.value(task.conversationId)},
        ${this.db.value(task.title)},
        ${this.db.value(task.prompt)},
        ${this.db.value(task.cron)},
        ${this.db.value(task.timezone)},
        ${this.db.value(task.status)},
        ${this.db.value(task.missedRunPolicy)},
        ${this.db.value(task.lastRunAt)},
        ${this.db.value(task.nextRunAt)},
        ${this.db.value(task.lastError)},
        ${this.db.value(task.activeRunId)},
        ${this.db.value(task.lockedAt)},
        ${this.db.value(task.createdAt)},
        ${this.db.value(task.updatedAt)}
      )`);
        return task;
    }
    updateScheduledTask(taskId, patch) {
        const current = this.getScheduledTask(taskId);
        if (!current) {
            throw new Error(`Scheduled task not found: ${taskId}`);
        }
        const next = {
            ...current,
            ...patch,
            updatedAt: nowIso(),
        };
        this.db.exec(`UPDATE scheduled_tasks SET
        workspace_id = ${this.db.value(next.workspaceId)},
        conversation_id = ${this.db.value(next.conversationId)},
        title = ${this.db.value(next.title)},
        prompt = ${this.db.value(next.prompt)},
        cron = ${this.db.value(next.cron)},
        timezone = ${this.db.value(next.timezone)},
        status = ${this.db.value(next.status)},
        missed_run_policy = ${this.db.value(next.missedRunPolicy)},
        last_run_at = ${this.db.value(next.lastRunAt)},
        next_run_at = ${this.db.value(next.nextRunAt)},
        last_error = ${this.db.value(next.lastError)},
        active_run_id = ${this.db.value(next.activeRunId)},
        locked_at = ${this.db.value(next.lockedAt)},
        updated_at = ${this.db.value(next.updatedAt)}
      WHERE id = ${this.db.value(taskId)}`);
        return this.getScheduledTask(taskId);
    }
    deleteScheduledTask(taskId) {
        if (!this.getScheduledTask(taskId)) {
            throw new Error(`Scheduled task not found: ${taskId}`);
        }
        this.db.exec(`DELETE FROM scheduled_tasks WHERE id = ${this.db.value(taskId)}`);
    }
    createScheduledTaskRun(input) {
        const run = {
            id: makeId('taskrun'),
            taskId: input.taskId,
            conversationId: input.conversationId,
            sourceMessageId: input.sourceMessageId || null,
            turnId: input.turnId || null,
            triggerSource: input.triggerSource,
            scheduledFor: input.scheduledFor || null,
            startedAt: input.startedAt || nowIso(),
            finishedAt: input.status && input.status !== 'running' ? (input.startedAt || nowIso()) : null,
            status: input.status || 'running',
            detail: input.detail || null,
            error: input.error || null,
            conversationStatus: input.conversationStatus ?? (input.status === 'succeeded' ? 'pending' : null),
            conversationCompletedAt: input.conversationCompletedAt || null,
            conversationError: input.conversationError || null,
        };
        this.db.exec(`INSERT INTO scheduled_task_runs (
        id, task_id, conversation_id, source_message_id, turn_id, trigger_source, scheduled_for, started_at, finished_at, status, detail, error, conversation_status, conversation_completed_at, conversation_error
      ) VALUES (
        ${this.db.value(run.id)},
        ${this.db.value(run.taskId)},
        ${this.db.value(run.conversationId)},
        ${this.db.value(run.sourceMessageId)},
        ${this.db.value(run.turnId)},
        ${this.db.value(run.triggerSource)},
        ${this.db.value(run.scheduledFor)},
        ${this.db.value(run.startedAt)},
        ${this.db.value(run.finishedAt)},
        ${this.db.value(run.status)},
        ${this.db.value(run.detail)},
        ${this.db.value(run.error)},
        ${this.db.value(run.conversationStatus)},
        ${this.db.value(run.conversationCompletedAt)},
        ${this.db.value(run.conversationError)}
      )`);
        return this.rowToScheduledTaskRun(this.db.query(`SELECT * FROM scheduled_task_runs WHERE id = ${this.db.value(run.id)} LIMIT 1`)[0]);
    }
    updateScheduledTaskRun(runId, patch) {
        const current = this.rowToScheduledTaskRun(this.db.query(`SELECT * FROM scheduled_task_runs WHERE id = ${this.db.value(runId)} LIMIT 1`)[0]);
        if (!current) {
            throw new Error(`Scheduled task run not found: ${runId}`);
        }
        const next = {
            ...current,
            ...patch,
        };
        this.db.exec(`UPDATE scheduled_task_runs SET
        task_id = ${this.db.value(next.taskId)},
        conversation_id = ${this.db.value(next.conversationId)},
        source_message_id = ${this.db.value(next.sourceMessageId)},
        turn_id = ${this.db.value(next.turnId)},
        trigger_source = ${this.db.value(next.triggerSource)},
        scheduled_for = ${this.db.value(next.scheduledFor)},
        started_at = ${this.db.value(next.startedAt)},
        finished_at = ${this.db.value(next.finishedAt)},
        status = ${this.db.value(next.status)},
        detail = ${this.db.value(next.detail)},
        error = ${this.db.value(next.error)},
        conversation_status = ${this.db.value(next.conversationStatus)},
        conversation_completed_at = ${this.db.value(next.conversationCompletedAt)},
        conversation_error = ${this.db.value(next.conversationError)}
      WHERE id = ${this.db.value(runId)}`);
        return this.rowToScheduledTaskRun(this.db.query(`SELECT * FROM scheduled_task_runs WHERE id = ${this.db.value(runId)} LIMIT 1`)[0]);
    }
    clearStaleScheduledTaskLocks(staleBefore) {
        this.db.exec(`UPDATE scheduled_tasks SET
        active_run_id = NULL,
        locked_at = NULL,
        updated_at = ${this.db.value(nowIso())}
      WHERE active_run_id IS NOT NULL
        AND locked_at IS NOT NULL
        AND locked_at <= ${this.db.value(staleBefore)}`);
    }
    acquireScheduledTaskLock(taskId, runId, lockedAt) {
        this.db.exec(`UPDATE scheduled_tasks SET
        active_run_id = ${this.db.value(runId)},
        locked_at = ${this.db.value(lockedAt)},
        updated_at = ${this.db.value(nowIso())}
      WHERE id = ${this.db.value(taskId)}
        AND active_run_id IS NULL`);
        return this.getScheduledTask(taskId)?.activeRunId === runId;
    }
    releaseScheduledTaskLock(taskId, runId) {
        this.db.exec(`UPDATE scheduled_tasks SET
        active_run_id = NULL,
        locked_at = NULL,
        updated_at = ${this.db.value(nowIso())}
      WHERE id = ${this.db.value(taskId)}
        AND active_run_id = ${this.db.value(runId)}`);
        return this.getScheduledTask(taskId);
    }
}
