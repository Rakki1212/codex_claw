import fs from 'fs';
import http from 'http';
import path from 'path';
import { CodexAppServerClient } from './codex-app-server-client.js';
import { CodexRuntime } from './codex-runtime.js';
import { ConversationEventBus } from './event-bus.js';
import { IMManager } from './im-manager.js';
import { createAppLogger } from './logger.js';
import { FeishuDocService } from './feishu-doc-service.js';
import { createScheduleIntentHandler } from './schedule-intent-handler.js';
import { ScheduledTaskManager } from './scheduled-task-manager.js';
import { Store } from './store.js';
const APP_DIR = process.cwd();
const PUBLIC_DIR = path.join(APP_DIR, 'dist', 'public');
const HOST = process.env.HOST || '0.0.0.0';
const PORT = Number(process.env.PORT || 4242);
const APP_BASE_URL = process.env.APP_BASE_URL || '';
const DEFAULT_CONVERSATION_MESSAGE_LIMIT = 20;
const DEFAULT_CONVERSATION_ACTIVITY_LIMIT = 30;
const appLogger = createAppLogger(APP_DIR);
const runtimeLogger = appLogger.child('runtime');
const imLogger = appLogger.child('im');
const store = new Store(APP_DIR);
const bus = new ConversationEventBus();
const client = new CodexAppServerClient();
const imManager = new IMManager({
    store,
    logger: (...args) => imLogger.info(...args),
});
let scheduledTaskManager;
const feishuDocService = new FeishuDocService(APP_DIR);
const runtime = new CodexRuntime({
    client,
    store,
    bus,
    logger: (...args) => runtimeLogger.info(...args),
    onConversationUpdated: async (conversation) => {
        await imManager.onConversationUpdated(conversation);
    },
    onIntentMessage: createScheduleIntentHandler({
        scheduledTaskManager: {
            createTask: (input) => scheduledTaskManager.createTask(input),
        },
        feishuDocService,
        logger: (...args) => appLogger.child('schedule-intent').info(...args),
    }),
    onTurnFinished: async (payload) => {
        await scheduledTaskManager.onTurnFinished(payload);
    },
});
scheduledTaskManager = new ScheduledTaskManager({
    store,
    runtime,
    logger: (...args) => appLogger.child('tasks').info(...args),
});
imManager.setRuntime(runtime);
imManager.startConfiguredChannels().catch((error) => {
    appLogger.error('failed to start configured channels', error);
});
scheduledTaskManager.start();
function json(res, code, body) {
    const payload = JSON.stringify(body, null, 2);
    res.writeHead(code, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
    });
    res.end(payload);
}
function notFound(res) {
    json(res, 404, { error: 'Not Found' });
}
function readBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        req.on('data', (chunk) => chunks.push(chunk));
        req.on('end', () => {
            try {
                const raw = Buffer.concat(chunks).toString('utf8');
                resolve(raw ? JSON.parse(raw) : {});
            }
            catch (error) {
                reject(error);
            }
        });
        req.on('error', reject);
    });
}
function serveStatic(req, res) {
    const urlPath = new URL(req.url, 'http://localhost').pathname;
    const relativePath = urlPath === '/' ? 'index.html' : `.${urlPath}`;
    const filePath = path.resolve(PUBLIC_DIR, relativePath);
    if (!filePath.startsWith(PUBLIC_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        return false;
    }
    const ext = path.extname(filePath);
    const contentType = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'text/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
    }[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    fs.createReadStream(filePath).pipe(res);
    return true;
}
function matchPath(pattern, actualPath) {
    const expected = pattern.split('/').filter(Boolean);
    const actual = actualPath.split('/').filter(Boolean);
    if (expected.length !== actual.length) {
        return null;
    }
    const params = {};
    for (let i = 0; i < expected.length; i += 1) {
        const exp = expected[i];
        const act = actual[i];
        if (exp.startsWith(':')) {
            params[exp.slice(1)] = decodeURIComponent(act);
            continue;
        }
        if (exp !== act) {
            return null;
        }
    }
    return params;
}
function handleSse(req, res, conversationId) {
    const conversation = store.getConversationWindow(conversationId, {
        messageLimit: DEFAULT_CONVERSATION_MESSAGE_LIMIT,
        activityLimit: DEFAULT_CONVERSATION_ACTIVITY_LIMIT,
    });
    if (!conversation) {
        notFound(res);
        return;
    }
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
    });
    const send = (payload) => {
        res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };
    send({ type: 'ready', conversation });
    const unsubscribe = bus.subscribe(conversationId, send);
    req.on('close', unsubscribe);
}
const server = http.createServer(async (req, res) => {
    try {
        const url = new URL(req.url, 'http://localhost');
        if (req.method === 'GET' && url.pathname === '/api/health') {
            json(res, 200, {
                ok: true,
                codexReady: true,
                appBaseUrl: APP_BASE_URL,
                host: HOST,
                port: PORT,
                logFile: path.join(APP_DIR, 'data', 'logs', 'app.log'),
                channels: store.listChannels(),
                scheduledTasks: store.listScheduledTasks(),
            });
            return;
        }
        if (req.method === 'GET' && url.pathname === '/api/tasks') {
            const workspaceId = url.searchParams.get('workspaceId');
            const conversationId = url.searchParams.get('conversationId');
            const data = conversationId
                ? store.listScheduledTasksForConversation(conversationId)
                : workspaceId
                    ? store.listScheduledTasksForWorkspace(workspaceId)
                    : store.listScheduledTasks();
            json(res, 200, { data });
            return;
        }
        if (req.method === 'POST' && url.pathname === '/api/tasks') {
            const body = await readBody(req);
            const task = scheduledTaskManager.createTask(body);
            json(res, 201, task);
            return;
        }
        if (req.method === 'GET' && url.pathname === '/api/im/channels') {
            json(res, 200, { data: store.listChannels() });
            return;
        }
        const feishuWebhookParams = matchPath('/api/im/feishu/:channelId/events', url.pathname);
        if (feishuWebhookParams && req.method === 'POST') {
            const body = await readBody(req);
            const result = await imManager.handleFeishuWebhook(feishuWebhookParams.channelId, body);
            json(res, 200, result);
            return;
        }
        if (req.method === 'POST' && url.pathname === '/api/im/channels') {
            const body = await readBody(req);
            const channel = store.createChannel({
                type: body.type,
                name: body.name,
                config: body.config || {},
            });
            json(res, 201, channel);
            return;
        }
        const channelParams = matchPath('/api/im/channels/:channelId', url.pathname);
        if (channelParams && req.method === 'PATCH') {
            const existing = store.getChannel(channelParams.channelId);
            if (!existing) {
                notFound(res);
                return;
            }
            const body = await readBody(req);
            const updated = store.updateChannel(channelParams.channelId, {
                name: body.name ?? existing.name,
                config: body.config ?? existing.config,
            });
            const channel = existing.status === 'running'
                ? await imManager.restartChannel(channelParams.channelId)
                : updated;
            json(res, 200, channel);
            return;
        }
        if (channelParams && req.method === 'DELETE') {
            const existing = store.getChannel(channelParams.channelId);
            if (!existing) {
                notFound(res);
                return;
            }
            if (existing.status === 'running') {
                imManager.stopChannel(channelParams.channelId);
            }
            store.deleteChannel(channelParams.channelId);
            json(res, 200, { ok: true });
            return;
        }
        const channelStartParams = matchPath('/api/im/channels/:channelId/start', url.pathname);
        if (channelStartParams && req.method === 'POST') {
            const channel = await imManager.startChannel(channelStartParams.channelId);
            json(res, 202, channel);
            return;
        }
        const channelStopParams = matchPath('/api/im/channels/:channelId/stop', url.pathname);
        if (channelStopParams && req.method === 'POST') {
            imManager.stopChannel(channelStopParams.channelId);
            json(res, 202, { ok: true });
            return;
        }
        if (req.method === 'GET' && url.pathname === '/api/im/bindings') {
            json(res, 200, { data: store.listBindings() });
            return;
        }
        if (req.method === 'POST' && url.pathname === '/api/im/bindings') {
            const body = await readBody(req);
            const binding = store.createBinding({
                channelId: body.channelId,
                externalChatId: body.externalChatId,
                conversationId: body.conversationId,
            });
            json(res, 201, binding);
            return;
        }
        const bindingParams = matchPath('/api/im/bindings/:bindingId', url.pathname);
        if (bindingParams && req.method === 'DELETE') {
            store.deleteBinding(bindingParams.bindingId);
            json(res, 200, { ok: true });
            return;
        }
        const taskParams = matchPath('/api/tasks/:taskId', url.pathname);
        const taskRunsParams = matchPath('/api/tasks/:taskId/runs', url.pathname);
        if (taskRunsParams && req.method === 'GET') {
            const limit = Number(url.searchParams.get('limit') || 20);
            json(res, 200, { data: store.listScheduledTaskRuns(taskRunsParams.taskId, limit) });
            return;
        }
        if (taskParams && req.method === 'PATCH') {
            const existing = store.getScheduledTask(taskParams.taskId);
            if (!existing) {
                notFound(res);
                return;
            }
            const body = await readBody(req);
            const task = scheduledTaskManager.updateTask(taskParams.taskId, {
                workspaceId: body.workspaceId ?? existing.workspaceId,
                conversationId: body.conversationId ?? existing.conversationId,
                title: body.title ?? existing.title,
                prompt: body.prompt ?? existing.prompt,
                cron: body.cron ?? existing.cron,
                timezone: body.timezone ?? existing.timezone,
                status: body.status ?? existing.status,
                missedRunPolicy: body.missedRunPolicy ?? existing.missedRunPolicy,
                lastError: body.lastError ?? existing.lastError,
            });
            json(res, 200, task);
            return;
        }
        if (taskParams && req.method === 'DELETE') {
            store.deleteScheduledTask(taskParams.taskId);
            json(res, 200, { ok: true });
            return;
        }
        const taskRunParams = matchPath('/api/tasks/:taskId/run', url.pathname);
        if (taskRunParams && req.method === 'POST') {
            const task = await scheduledTaskManager.runTaskNow(taskRunParams.taskId);
            json(res, 202, task);
            return;
        }
        if (req.method === 'GET' && url.pathname === '/api/workspaces') {
            json(res, 200, { data: store.listWorkspaces() });
            return;
        }
        if (req.method === 'POST' && url.pathname === '/api/workspaces') {
            const body = await readBody(req);
            const workspace = store.createWorkspace({
                name: body.name || 'New Workspace',
                model: body.model,
                sandbox: body.sandbox,
                approvalPolicy: body.approvalPolicy,
                developerInstructions: body.developerInstructions,
            });
            json(res, 201, workspace);
            return;
        }
        const workspaceParams = matchPath('/api/workspaces/:workspaceId', url.pathname);
        if (workspaceParams && req.method === 'PATCH') {
            const existing = store.getWorkspace(workspaceParams.workspaceId);
            if (!existing) {
                notFound(res);
                return;
            }
            const body = await readBody(req);
            const workspace = store.updateWorkspace(workspaceParams.workspaceId, {
                name: body.name ?? existing.name,
                model: body.model ?? existing.model,
                sandbox: body.sandbox ?? existing.sandbox,
                approvalPolicy: body.approvalPolicy ?? existing.approvalPolicy,
                developerInstructions: body.developerInstructions ?? existing.developerInstructions,
            });
            const resetConversationCount = store.resetWorkspaceConversationThreads(workspaceParams.workspaceId);
            json(res, 200, { workspace, resetConversationCount });
            return;
        }
        if (workspaceParams && req.method === 'DELETE') {
            const workspace = store.getWorkspace(workspaceParams.workspaceId);
            if (!workspace) {
                notFound(res);
                return;
            }
            store.deleteWorkspace(workspaceParams.workspaceId);
            json(res, 200, { ok: true });
            return;
        }
        const workspaceConversationsParams = matchPath('/api/workspaces/:workspaceId/conversations', url.pathname);
        if (workspaceConversationsParams && req.method === 'GET') {
            json(res, 200, {
                data: store.listConversations(workspaceConversationsParams.workspaceId),
            });
            return;
        }
        if (workspaceConversationsParams && req.method === 'POST') {
            const body = await readBody(req);
            const workspace = store.getWorkspace(workspaceConversationsParams.workspaceId);
            if (!workspace) {
                notFound(res);
                return;
            }
            const conversation = store.createConversation(workspaceConversationsParams.workspaceId, body.title || 'New Conversation');
            json(res, 201, conversation);
            return;
        }
        const conversationParams = matchPath('/api/conversations/:conversationId', url.pathname);
        if (conversationParams && req.method === 'GET') {
            const conversation = store.getConversation(conversationParams.conversationId);
            if (!conversation) {
                notFound(res);
                return;
            }
            const limit = Number(url.searchParams.get('limit') || DEFAULT_CONVERSATION_MESSAGE_LIMIT);
            const before = url.searchParams.get('before');
            const activityLimit = Number(url.searchParams.get('activityLimit') || DEFAULT_CONVERSATION_ACTIVITY_LIMIT);
            json(res, 200, store.getConversationWindow(conversationParams.conversationId, {
                messageLimit: limit,
                messageBefore: before,
                activityLimit,
            }));
            return;
        }
        const conversationTasksParams = matchPath('/api/conversations/:conversationId/tasks', url.pathname);
        if (conversationTasksParams && req.method === 'GET') {
            json(res, 200, { data: store.listScheduledTasksForConversation(conversationTasksParams.conversationId) });
            return;
        }
        if (conversationTasksParams && req.method === 'POST') {
            const conversation = store.getConversation(conversationTasksParams.conversationId);
            if (!conversation) {
                notFound(res);
                return;
            }
            const body = await readBody(req);
            const task = scheduledTaskManager.createTask({
                workspaceId: conversation.workspaceId,
                conversationId: conversation.id,
                title: body.title,
                prompt: body.prompt,
                cron: body.cron,
                timezone: body.timezone,
                status: body.status,
                missedRunPolicy: body.missedRunPolicy,
            });
            json(res, 201, task);
            return;
        }
        if (conversationParams && req.method === 'DELETE') {
            const conversation = store.getConversation(conversationParams.conversationId);
            if (!conversation) {
                notFound(res);
                return;
            }
            if (conversation.status === 'running') {
                await runtime.interruptConversation(conversation.id);
            }
            store.deleteConversation(conversation.id);
            json(res, 200, { ok: true });
            return;
        }
        const messagesParams = matchPath('/api/conversations/:conversationId/messages', url.pathname);
        if (messagesParams && req.method === 'POST') {
            const body = await readBody(req);
            const conversation = await runtime.sendUserMessage(messagesParams.conversationId, body.text);
            json(res, 202, conversation);
            return;
        }
        const interruptParams = matchPath('/api/conversations/:conversationId/interrupt', url.pathname);
        if (interruptParams && req.method === 'POST') {
            await runtime.interruptConversation(interruptParams.conversationId);
            json(res, 202, { ok: true });
            return;
        }
        const eventsParams = matchPath('/api/conversations/:conversationId/events', url.pathname);
        if (eventsParams && req.method === 'GET') {
            handleSse(req, res, eventsParams.conversationId);
            return;
        }
        if (serveStatic(req, res)) {
            return;
        }
        notFound(res);
    }
    catch (error) {
        appLogger.error('request handling failed', error);
        json(res, 500, {
            error: error instanceof Error ? error.message : String(error),
        });
    }
});
server.listen(PORT, HOST, () => {
    appLogger.info(`codex_claw listening on http://${HOST}:${PORT} (local: http://127.0.0.1:${PORT})`);
});
