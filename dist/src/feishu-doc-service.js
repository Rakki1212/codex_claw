import fs from 'fs';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
const execFileAsync = promisify(execFile);
function parseJsonOutput(output) {
    try {
        return JSON.parse(String(output || '').trim());
    }
    catch {
        return null;
    }
}
function parseDocumentId(output) {
    const source = String(output || '').trim();
    if (!source) {
        return null;
    }
    const parsed = parseJsonOutput(source);
    const candidates = [
        parsed?.document_id,
        parsed?.data?.document_id,
        parsed?.document?.document_id,
        parsed?.token,
        parsed?.data?.token,
    ];
    for (const candidate of candidates) {
        if (candidate) {
            return String(candidate);
        }
    }
    const matched = source.match(/[A-Za-z0-9]{10,}/);
    return matched ? matched[0] : null;
}
function discoverRecipientEmails(rootDir) {
    const discovered = new Set();
    const configured = String(process.env.DEFAULT_FEISHU_MEMBER_EMAIL || '').trim();
    if (configured) {
        discovered.add(configured);
    }
    const workspaceRoot = path.join(rootDir, 'data', 'workspaces');
    if (!fs.existsSync(workspaceRoot)) {
        return [...discovered];
    }
    for (const workspaceName of fs.readdirSync(workspaceRoot)) {
        const configFile = path.join(workspaceRoot, workspaceName, 'config.json');
        if (!fs.existsSync(configFile)) {
            continue;
        }
        try {
            const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
            const email = String(config?.feishu?.recipient_email || '').trim();
            if (email) {
                discovered.add(email);
            }
        }
        catch {
            continue;
        }
    }
    return [...discovered];
}
export class FeishuDocService {
    rootDir;
    executor;
    constructor(rootDir, executor) {
        this.rootDir = rootDir;
        this.executor = executor || (async (command, args) => {
            const result = await execFileAsync(command, args, { encoding: 'utf8' });
            return `${result.stdout || ''}${result.stderr || ''}`.trim();
        });
    }
    resolveRecipientEmail() {
        const candidates = discoverRecipientEmails(this.rootDir);
        if (candidates.length === 1) {
            return candidates[0];
        }
        if (!candidates.length) {
            throw new Error('无法确定飞书授权邮箱。请设置 DEFAULT_FEISHU_MEMBER_EMAIL，或在 data/workspaces/*/config.json 中配置 feishu.recipient_email。');
        }
        throw new Error(`检测到多个飞书授权邮箱：${candidates.join(', ')}。请通过 DEFAULT_FEISHU_MEMBER_EMAIL 指定默认邮箱。`);
    }
    async createArchiveDocument(input) {
        const title = String(input.title || '').trim() || 'Codex Claw 定时归档';
        const recipientEmail = this.resolveRecipientEmail();
        const createOutput = await this.executor('feishu-cli', ['doc', 'create', '--title', title, '--output', 'json']);
        const documentId = parseDocumentId(createOutput);
        if (!documentId) {
            throw new Error(`创建飞书文档失败，未解析出 document_id。输出：${createOutput}`);
        }
        if (input.grantManageAccess) {
            await this.executor('feishu-cli', [
                'perm',
                'add',
                documentId,
                '--doc-type',
                'docx',
                '--member-type',
                'email',
                '--member-id',
                recipientEmail,
                '--perm',
                'full_access',
                '--notification',
            ]);
        }
        return {
            documentId,
            url: `https://bytedance.feishu.cn/docx/${documentId}`,
            recipientEmail,
        };
    }
}
export function buildFeishuArchiveTaskPrompt(input) {
    return [
        '你在执行一条定时归档任务。',
        `目标飞书文档 ID：${input.document.documentId}`,
        `目标飞书文档链接：${input.document.url}`,
        '执行要求：',
        '- 查询最近一天的 AI 热点新闻并做简明整理。',
        '- 所有结果都写入上面这同一份飞书文档，不要新建文档。',
        '- 按日期归档，最近的日期必须放在文档最上方。',
        '- 如果文档还没有结构，先初始化一个清晰的归档结构，再写入当天内容。',
        '- 写入完成后，再给我一条简短摘要回复。',
        `原始需求：${String(input.userPrompt || '').trim()}`,
    ].join('\n');
}
