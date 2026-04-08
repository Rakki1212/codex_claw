export type ConversationStatus = 'idle' | 'running' | 'error';
export type ChannelStatus = 'stopped' | 'running' | 'error';
export type ChannelType = 'telegram' | 'feishu';
export type MessageRole = 'user' | 'assistant';
export type ScheduledTaskStatus = 'enabled' | 'disabled';
export type ScheduledTaskMissedRunPolicy = 'run_once' | 'skip' | 'catch_up';
export type ScheduledTaskRunStatus = 'running' | 'succeeded' | 'failed' | 'skipped';

export interface Workspace {
  id: string;
  name: string;
  cwd: string;
  model: string;
  sandbox: string;
  approvalPolicy: string;
  developerInstructions: string;
  createdAt: string;
  updatedAt: string;
}

export interface ConversationMessage {
  id: string;
  role: MessageRole;
  text: string;
  createdAt: string;
}

export interface ConversationActivity {
  id: string;
  kind: string;
  title: string;
  detail: string;
  status: string;
  createdAt: string;
}

export interface Conversation {
  id: string;
  workspaceId: string;
  title: string;
  threadId: string | null;
  currentTurnId: string | null;
  status: ConversationStatus;
  draftAssistantText: string;
  lastError: string | null;
  messages: ConversationMessage[];
  totalMessageCount: number;
  hasMoreMessages: boolean;
  oldestLoadedMessageAt: string | null;
  queuedMessages: QueuedConversationMessage[];
  queuedMessageCount: number;
  activities: ConversationActivity[];
  totalActivityCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Channel {
  id: string;
  type: ChannelType;
  name: string;
  config: Record<string, unknown>;
  status: ChannelStatus;
  lastError: string | null;
  cursor: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface Binding {
  id: string;
  channelId: string;
  externalChatId: string;
  conversationId: string;
  lastIncomingUpdateId: number | string | null;
  lastOutgoingMessageId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTask {
  id: string;
  workspaceId: string;
  conversationId: string;
  title: string;
  prompt: string;
  cron: string;
  timezone: string;
  status: ScheduledTaskStatus;
  missedRunPolicy: ScheduledTaskMissedRunPolicy;
  lastRunAt: string | null;
  nextRunAt: string | null;
  lastError: string | null;
  activeRunId: string | null;
  lockedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduledTaskRun {
  id: string;
  taskId: string;
  conversationId: string;
  sourceMessageId: string | null;
  turnId: string | null;
  triggerSource: 'schedule' | 'manual';
  scheduledFor: string | null;
  startedAt: string;
  finishedAt: string | null;
  status: ScheduledTaskRunStatus;
  detail: string | null;
  error: string | null;
  conversationStatus: 'pending' | 'completed' | 'failed' | null;
  conversationCompletedAt: string | null;
  conversationError: string | null;
}

export interface CreateWorkspaceInput {
  name: string;
  model?: string;
  sandbox?: string;
  approvalPolicy?: string;
  developerInstructions?: string;
}

export interface CreateChannelInput {
  type: ChannelType;
  name: string;
  config?: Record<string, unknown>;
}

export interface CreateBindingInput {
  channelId: string;
  externalChatId: string | number;
  conversationId: string;
}

export interface CreateScheduledTaskInput {
  workspaceId: string;
  conversationId: string;
  title: string;
  prompt: string;
  cron: string;
  timezone?: string;
  status?: ScheduledTaskStatus;
  missedRunPolicy?: ScheduledTaskMissedRunPolicy;
}

export interface IncomingTextMessage {
  channelId: string;
  externalChatId: string;
  text: string;
  updateId: string | number;
  raw?: unknown;
  sourceMessageId?: string | null;
  senderId?: string | null;
}

export interface FeishuSession {
  chatId: string;
  messageId: string | null;
  lastText: string;
  lastStatus: string;
  lastActivitySignature: string;
  conversationId: string;
  lastSentAt: number;
  creating: boolean;
}

export interface PendingFeishuReplyTarget {
  replyToMsgId: string | null;
  chatId: string;
}

export interface QueuedConversationMessage {
  id: string;
  conversationId: string;
  messageId: string;
  text: string;
  createdAt: string;
}

export interface TurnActivitySummary {
  kind: string;
  title: string;
  detail: string;
  status: string;
}

export interface CardBuildOptions {
  state?: 'streaming' | 'completed' | 'aborted';
  footerNote?: string;
  showInterrupt?: boolean;
  systemStatus?: string;
  recentActivities?: Array<Partial<ConversationActivity>>;
  titleOverride?: string;
}

export interface JsonRpcNotification {
  method: string;
  params?: Record<string, any>;
}

export interface Logger {
  (...args: unknown[]): void;
}
