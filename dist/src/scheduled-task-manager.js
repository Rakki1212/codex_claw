import { computeNextRunAt, validateCronExpression } from './cron.js';
import { makeId, nowIso } from './utils.js';
const POLL_INTERVAL_MS = 30_000;
const STALE_LOCK_MS = 30 * 60 * 1000;
const MAX_CATCH_UP_RUNS_PER_POLL = 12;
const MAX_DUE_SCAN_COUNT = 24;
export class ScheduledTaskManager {
    store;
    runtime;
    logger;
    pollTimer;
    polling;
    constructor({ store, runtime, logger }) {
        this.store = store;
        this.runtime = runtime;
        this.logger = logger;
        this.pollTimer = null;
        this.polling = false;
    }
    start() {
        if (this.pollTimer) {
            return;
        }
        this.pollTimer = setInterval(() => {
            void this.pollDueTasks();
        }, POLL_INTERVAL_MS);
        void this.pollDueTasks();
    }
    stop() {
        if (this.pollTimer) {
            clearInterval(this.pollTimer);
            this.pollTimer = null;
        }
    }
    normalizeTaskInput(input) {
        if (!input.workspaceId)
            throw new Error('Workspace is required');
        if (!input.conversationId)
            throw new Error('Conversation is required');
        const title = String(input.title || '').trim();
        const prompt = String(input.prompt || '').trim();
        const cron = String(input.cron || '').trim();
        if (!title)
            throw new Error('Task title is required');
        if (!prompt)
            throw new Error('Task prompt is required');
        validateCronExpression(cron);
        const workspace = this.store.getWorkspace(input.workspaceId);
        if (!workspace)
            throw new Error(`Workspace not found: ${input.workspaceId}`);
        const conversation = this.store.getConversation(input.conversationId);
        if (!conversation)
            throw new Error(`Conversation not found: ${input.conversationId}`);
        if (conversation.workspaceId !== input.workspaceId) {
            throw new Error('Conversation does not belong to the selected workspace');
        }
        const missedRunPolicy = this.normalizeMissedRunPolicy(input.missedRunPolicy);
        return {
            workspaceId: input.workspaceId,
            conversationId: input.conversationId,
            title,
            prompt,
            cron,
            timezone: String(input.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Shanghai'),
            status: input.status || 'enabled',
            missedRunPolicy,
            nextRunAt: computeNextRunAt(cron).toISOString(),
        };
    }
    normalizeMissedRunPolicy(input) {
        if (input === 'skip' || input === 'catch_up' || input === 'run_once') {
            return input;
        }
        return 'run_once';
    }
    createTask(input) {
        return this.store.createScheduledTask(this.normalizeTaskInput(input));
    }
    updateTask(taskId, patch) {
        const current = this.store.getScheduledTask(taskId);
        if (!current) {
            throw new Error(`Scheduled task not found: ${taskId}`);
        }
        const next = {
            ...current,
            ...patch,
        };
        const normalized = this.normalizeTaskInput({
            workspaceId: next.workspaceId,
            conversationId: next.conversationId,
            title: next.title,
            prompt: next.prompt,
            cron: next.cron,
            timezone: next.timezone,
            status: next.status,
            missedRunPolicy: next.missedRunPolicy,
        });
        return this.store.updateScheduledTask(taskId, {
            workspaceId: normalized.workspaceId,
            conversationId: normalized.conversationId,
            title: normalized.title,
            prompt: normalized.prompt,
            cron: normalized.cron,
            timezone: normalized.timezone,
            status: next.status,
            missedRunPolicy: normalized.missedRunPolicy,
            nextRunAt: next.status === 'enabled' ? normalized.nextRunAt : null,
            lastError: patch.lastError !== undefined ? patch.lastError : current.lastError,
        });
    }
    async runTaskNow(taskId) {
        const task = this.store.getScheduledTask(taskId);
        if (!task) {
            throw new Error(`Scheduled task not found: ${taskId}`);
        }
        return await this.executeTask(task, {
            source: 'manual',
            scheduledFor: null,
            nextRunAt: task.nextRunAt,
            detail: null,
        });
    }
    async onTurnFinished(payload) {
        if (!payload.turnId) {
            return;
        }
        const run = this.store.findScheduledTaskRunByTurnId(payload.turnId);
        if (!run) {
            return;
        }
        this.store.updateScheduledTaskRun(run.id, {
            conversationStatus: payload.status,
            conversationCompletedAt: nowIso(),
            conversationError: payload.error,
        });
    }
    async pollDueTasks() {
        if (this.polling) {
            return;
        }
        this.polling = true;
        try {
            this.store.clearStaleScheduledTaskLocks(new Date(Date.now() - STALE_LOCK_MS).toISOString());
            const now = new Date();
            const dueTasks = this.store.listDueScheduledTasks(now.toISOString());
            for (const task of dueTasks) {
                await this.processDueTask(task, now);
            }
        }
        catch (error) {
            this.logger('scheduled task polling failed', error);
        }
        finally {
            this.polling = false;
        }
    }
    buildDuePlan(task, now) {
        if (!task.nextRunAt) {
            return { executeTimes: [], skippedCount: 0, nextRunAt: null, detail: null };
        }
        const dueTimes = [];
        let scanCursor = new Date(task.nextRunAt);
        let scanCount = 0;
        while (scanCursor.getTime() <= now.getTime() && scanCount < MAX_DUE_SCAN_COUNT) {
            dueTimes.push(new Date(scanCursor.getTime()));
            scanCursor = computeNextRunAt(task.cron, scanCursor);
            scanCount += 1;
        }
        const futureRunAt = computeNextRunAt(task.cron, now).toISOString();
        if (!dueTimes.length) {
            return { executeTimes: [], skippedCount: 0, nextRunAt: task.nextRunAt, detail: null };
        }
        if (task.missedRunPolicy === 'skip') {
            return {
                executeTimes: [],
                skippedCount: dueTimes.length,
                nextRunAt: futureRunAt,
                detail: `按 skip 策略跳过 ${dueTimes.length} 次漏跑`,
            };
        }
        if (task.missedRunPolicy === 'run_once') {
            const skippedCount = Math.max(0, dueTimes.length - 1);
            return {
                executeTimes: [dueTimes[dueTimes.length - 1]],
                skippedCount,
                nextRunAt: futureRunAt,
                detail: skippedCount > 0 ? `合并补跑，跳过 ${skippedCount} 次漏跑` : null,
            };
        }
        const executeTimes = dueTimes.slice(0, MAX_CATCH_UP_RUNS_PER_POLL);
        const remainingDue = dueTimes.length - executeTimes.length;
        return {
            executeTimes,
            skippedCount: 0,
            nextRunAt: remainingDue > 0 ? dueTimes[executeTimes.length].toISOString() : futureRunAt,
            detail: dueTimes.length > 1 ? `按 catch_up 策略补跑 ${dueTimes.length} 次中的 ${executeTimes.length} 次` : null,
        };
    }
    async processDueTask(task, now) {
        const current = this.store.getScheduledTask(task.id);
        if (!current || current.status !== 'enabled' || !current.nextRunAt || current.nextRunAt > now.toISOString()) {
            return current;
        }
        const plan = this.buildDuePlan(current, now);
        if (!plan.executeTimes.length && plan.skippedCount > 0) {
            this.store.createScheduledTaskRun({
                taskId: current.id,
                conversationId: current.conversationId,
                triggerSource: 'schedule',
                scheduledFor: current.nextRunAt,
                status: 'skipped',
                detail: plan.detail,
            });
            return this.store.updateScheduledTask(current.id, {
                nextRunAt: plan.nextRunAt,
                lastError: null,
            });
        }
        for (let index = 0; index < plan.executeTimes.length; index += 1) {
            const scheduledFor = plan.executeTimes[index];
            const nextRunAt = index < plan.executeTimes.length - 1
                ? plan.executeTimes[index + 1].toISOString()
                : plan.nextRunAt;
            await this.executeTask(current, {
                source: 'schedule',
                scheduledFor: scheduledFor.toISOString(),
                nextRunAt,
                detail: index === 0 ? plan.detail : null,
            });
        }
        return this.store.getScheduledTask(current.id);
    }
    async executeTask(task, options) {
        const runId = makeId('taskrun');
        const messageId = makeId('msg');
        const lockedAt = nowIso();
        if (!this.store.acquireScheduledTaskLock(task.id, runId, lockedAt)) {
            return this.store.getScheduledTask(task.id);
        }
        const run = this.store.createScheduledTaskRun({
            taskId: task.id,
            conversationId: task.conversationId,
            sourceMessageId: messageId,
            triggerSource: options.source,
            scheduledFor: options.scheduledFor,
            startedAt: lockedAt,
            detail: options.detail,
        });
        try {
            const current = this.store.getScheduledTask(task.id);
            if (!current) {
                throw new Error(`Scheduled task not found: ${task.id}`);
            }
            if (options.source === 'schedule' && current.status !== 'enabled') {
                this.store.updateScheduledTaskRun(run.id, {
                    finishedAt: nowIso(),
                    status: 'skipped',
                    detail: '任务已停用，跳过本次调度',
                    error: null,
                });
                return this.store.releaseScheduledTaskLock(task.id, runId);
            }
            this.store.updateScheduledTask(current.id, {
                nextRunAt: options.nextRunAt,
                lastError: null,
            });
            this.logger('scheduled task triggered', JSON.stringify({
                taskId: current.id,
                conversationId: current.conversationId,
                source: options.source,
                scheduledFor: options.scheduledFor,
            }));
            const conversation = await this.runtime.sendUserMessage(current.conversationId, current.prompt, { messageId });
            this.store.updateScheduledTaskRun(run.id, {
                finishedAt: nowIso(),
                status: 'succeeded',
                error: null,
                turnId: conversation.currentTurnId,
                conversationStatus: 'pending',
            });
            return this.store.updateScheduledTask(current.id, {
                lastRunAt: nowIso(),
                lastError: null,
            });
        }
        catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.logger('scheduled task execution failed', JSON.stringify({
                taskId: task.id,
                error: message,
                source: options.source,
                scheduledFor: options.scheduledFor,
            }));
            this.store.updateScheduledTaskRun(run.id, {
                finishedAt: nowIso(),
                status: 'failed',
                error: message,
            });
            return this.store.updateScheduledTask(task.id, {
                lastError: message,
                nextRunAt: options.nextRunAt,
            });
        }
        finally {
            this.store.releaseScheduledTaskLock(task.id, runId);
        }
    }
}
