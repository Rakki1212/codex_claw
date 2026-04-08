interface ParsedFeishuIncomingMessage {
  chatId: string | null;
  messageId: string | null;
  messageType: string | null;
  senderId: string | null;
  text: string;
}

function collectStringValues(value: unknown, bucket: string[]) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed) {
      bucket.push(trimmed);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      collectStringValues(item, bucket);
    }
    return;
  }
  if (value && typeof value === 'object') {
    for (const entry of Object.values(value)) {
      collectStringValues(entry, bucket);
    }
  }
}

function uniqueLines(lines: string[]) {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const line of lines) {
    if (seen.has(line)) {
      continue;
    }
    seen.add(line);
    result.push(line);
  }
  return result;
}

function summarizeStructuredContent(messageType: string, content: any) {
  const lines: string[] = [];
  if (messageType === 'post') {
    collectStringValues(content?.title, lines);
    collectStringValues(content?.content, lines);
  } else if (messageType === 'interactive') {
    collectStringValues(content?.header?.title?.content, lines);
    collectStringValues(content?.config?.summary, lines);
    collectStringValues(content?.elements, lines);
    collectStringValues(content, lines);
  } else {
    collectStringValues(content, lines);
  }

  const normalized = uniqueLines(
    lines
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter(Boolean),
  ).slice(0, 24);

  if (normalized.length === 0) {
    return '';
  }

  const prefix = messageType === 'interactive'
    ? '[Feishu 卡片消息]'
    : `[Feishu ${messageType} 消息]`;
  return `${prefix}\n${normalized.join('\n')}`.trim();
}

export function parseFeishuIncomingMessage(payload: { message?: any; sender?: any }): ParsedFeishuIncomingMessage {
  const message = payload?.message;
  const sender = payload?.sender;
  const chatId = message?.chat_id ? String(message.chat_id) : null;
  const messageType = message?.message_type ? String(message.message_type) : null;
  const messageId = message?.message_id ? String(message.message_id) : null;
  const senderId = sender?.sender_id?.open_id || sender?.sender_id?.user_id || null;

  let content: any = {};
  try {
    content = JSON.parse(message?.content || '{}');
  } catch {
    content = {};
  }

  let text = '';
  if (messageType === 'text') {
    text = String(content?.text || '').trim();
  } else if (messageType) {
    text = summarizeStructuredContent(messageType, content);
  }

  return {
    chatId,
    messageId,
    messageType,
    senderId: senderId ? String(senderId) : null,
    text,
  };
}
