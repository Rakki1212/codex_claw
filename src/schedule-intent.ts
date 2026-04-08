export type ScheduledTaskIntent = {
  cron: string;
  title: string;
  prompt: string;
  setup?: {
    kind: 'feishu_archive_document';
    documentTitle: string;
    grantManageAccess: boolean;
  } | null;
};

function normalizeChineseHour(rawHour: number, period: string) {
  let hour = rawHour;
  if (period === '下午' || period === '晚上') {
    if (hour < 12) {
      hour += 12;
    }
  }
  if (period === '中午' && hour < 11) {
    hour += 12;
  }
  if (period === '凌晨' && hour === 12) {
    hour = 0;
  }
  return hour;
}

function buildCron(hour: number, minute: number) {
  return `${minute} ${hour} * * *`;
}

export function parseScheduledTaskIntent(text: string) {
  const source = String(text || '').trim();
  if (!source) {
    return null;
  }

  const dailyMatch = source.match(
    /^(每天)(?:的)?(?:(凌晨|早上|上午|中午|下午|晚上))?(\d{1,2})点(?:(\d{1,2})分|(半))?/,
  );
  if (!dailyMatch) {
    return null;
  }

  const period = dailyMatch[2] || '';
  const rawHour = Number(dailyMatch[3]);
  const minute = dailyMatch[4] ? Number(dailyMatch[4]) : dailyMatch[5] ? 30 : 0;
  if (!Number.isInteger(rawHour) || rawHour < 0 || rawHour > 23 || minute < 0 || minute > 59) {
    return null;
  }

  const hour = normalizeChineseHour(rawHour, period);
  const prompt = source.slice(dailyMatch[0].length).trim().replace(/^[，,。.\s]+/, '');
  if (!prompt) {
    return null;
  }

  const hh = String(hour).padStart(2, '0');
  const mm = String(minute).padStart(2, '0');
  const shortTitle = prompt.slice(0, 18).replace(/\s+/g, '');

  const needsFeishuArchiveDocument = /飞书文档|文档归档|归档到.*文档|统一的飞书文档/.test(source);
  const grantManageAccess = /给我管理权限|授予.*管理权限|full[_\s-]?access/.test(source);
  const setup = needsFeishuArchiveDocument
    ? {
      kind: 'feishu_archive_document' as const,
      documentTitle: `${shortTitle || '定时归档'}归档`,
      grantManageAccess,
    }
    : null;

  return {
    cron: buildCron(hour, minute),
    title: `每天 ${hh}:${mm} ${shortTitle || '定时任务'}`.slice(0, 48),
    prompt,
    setup,
  } satisfies ScheduledTaskIntent;
}
