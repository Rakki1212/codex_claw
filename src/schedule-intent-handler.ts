import type { CreateScheduledTaskInput, Logger } from './types.js';
import type { FeishuDocService } from './feishu-doc-service.js';
import { buildFeishuArchiveTaskPrompt } from './feishu-doc-service.js';
import type { ScheduledTaskManager } from './scheduled-task-manager.js';
import { parseScheduledTaskIntent } from './schedule-intent.js';

export function createScheduleIntentHandler({
  scheduledTaskManager,
  feishuDocService,
  logger,
}: {
  scheduledTaskManager: Pick<ScheduledTaskManager, 'createTask'>;
  feishuDocService: Pick<FeishuDocService, 'createArchiveDocument'>;
  logger?: Logger;
}) {
  return async ({
    conversation,
    text,
  }: {
    conversation: { id: string; workspaceId: string };
    text: string;
  }) => {
    const intent = parseScheduledTaskIntent(text);
    if (!intent) {
      return null;
    }

    let taskInput: CreateScheduledTaskInput = {
      workspaceId: conversation.workspaceId,
      conversationId: conversation.id,
      title: intent.title,
      cron: intent.cron,
      prompt: intent.prompt,
    };

    let assistantLines = [
      `已为当前会话创建定时任务：${intent.title}`,
      `Cron：${intent.cron}`,
    ];
    let activityDetail = 'Created scheduled task from natural-language request.';

    if (intent.setup?.kind === 'feishu_archive_document') {
      const document = await feishuDocService.createArchiveDocument({
        title: intent.setup.documentTitle,
        grantManageAccess: intent.setup.grantManageAccess,
      });
      taskInput = {
        ...taskInput,
        prompt: buildFeishuArchiveTaskPrompt({
          userPrompt: intent.prompt,
          document,
        }),
      };
      assistantLines = [
        ...assistantLines,
        `已创建飞书归档文档：${document.url}`,
        `已授予管理权限：${document.recipientEmail}`,
      ];
      activityDetail = `Created scheduled task with Feishu archive document ${document.documentId}.`;
      logger?.('schedule setup completed', JSON.stringify({
        conversationId: conversation.id,
        documentId: document.documentId,
        recipientEmail: document.recipientEmail,
      }));
    }

    const task = scheduledTaskManager.createTask(taskInput);
    return {
      assistantText: `${assistantLines.join('\n')}\n你也可以在 /tasks.html 里继续查看、编辑或立即执行。`,
      activityDetail: `${activityDetail} Task ID: ${task.id}.`,
    };
  };
}
