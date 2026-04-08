const CARD_MD_LIMIT = 4000;
const CARD_TABLE_LIMIT = 5;
const MAX_CONTENT_ELEMENTS_PER_CARD = 8;
export function countMarkdownTables(text) {
    return (String(text || '').match(/^\|[\s:-]+\|/gm) || []).length;
}
export function optimizeMarkdownStyle(text, cardVersion = 2) {
    try {
        let result = _optimizeMarkdownStyle(String(text || ''), cardVersion);
        result = stripInvalidImageKeys(result);
        return result;
    }
    catch {
        return String(text || '');
    }
}
function _optimizeMarkdownStyle(text, cardVersion = 2) {
    const placeholder = '___CB_';
    const codeBlocks = [];
    let result = text.replace(/```[\s\S]*?```/g, (block) => `${placeholder}${codeBlocks.push(block) - 1}___`);
    const hasH1toH3 = /^#{1,3} /m.test(text);
    if (hasH1toH3) {
        result = result.replace(/^#{2,6} (.+)$/gm, '##### $1');
        result = result.replace(/^# (.+)$/gm, '#### $1');
    }
    if (cardVersion >= 2) {
        result = result.replace(/^(#{4,5} .+)\n{1,2}(#{4,5} )/gm, '$1\n<br>\n$2');
        result = result.replace(/^([^|\n].*)\n(\|.+\|)/gm, '$1\n\n$2');
        result = result.replace(/\n\n((?:\|.+\|[^\S\n]*\n?)+)/g, '\n\n<br>\n\n$1');
        result = result.replace(/((?:^\|.+\|[^\S\n]*\n?)+)/gm, '$1\n<br>\n');
        result = result.replace(/^((?!#{4,5} )(?!\*\*).+)\n\n(<br>)\n\n(\|)/gm, '$1\n$2\n$3');
        result = result.replace(/^(\*\*.+)\n\n(<br>)\n\n(\|)/gm, '$1\n$2\n\n$3');
        result = result.replace(/(\|[^\n]*\n)\n(<br>\n)((?!#{4,5} )(?!\*\*))/gm, '$1$2$3');
        codeBlocks.forEach((block, index) => {
            result = result.replace(`${placeholder}${index}___`, `\n<br>\n${block}\n<br>\n`);
        });
    }
    else {
        codeBlocks.forEach((block, index) => {
            result = result.replace(`${placeholder}${index}___`, block);
        });
    }
    return result.replace(/\n{3,}/g, '\n\n');
}
function stripInvalidImageKeys(text) {
    return text.replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (full, _alt, value) => {
        if (String(value).startsWith('img_'))
            return full;
        return '';
    });
}
function splitAtParagraphs(text, maxLen) {
    if (text.length <= maxLen)
        return [text];
    const chunks = [];
    let remaining = text;
    while (remaining.length > maxLen) {
        let index = remaining.lastIndexOf('\n\n', maxLen);
        if (index < maxLen * 0.3)
            index = remaining.lastIndexOf('\n', maxLen);
        if (index < maxLen * 0.3)
            index = maxLen;
        chunks.push(remaining.slice(0, index).trim());
        remaining = remaining.slice(index).trim();
    }
    if (remaining)
        chunks.push(remaining);
    return chunks;
}
function extractTitleAndBody(text) {
    const lines = String(text || '').split('\n');
    let title = '';
    let bodyStartIndex = 0;
    for (let index = 0; index < lines.length; index += 1) {
        if (!lines[index].trim())
            continue;
        if (/^#{1,3}\s+/.test(lines[index])) {
            title = lines[index].replace(/^#+\s*/, '').trim();
            bodyStartIndex = index + 1;
        }
        break;
    }
    const body = lines.slice(bodyStartIndex).join('\n').trim();
    if (!title) {
        const firstLine = (lines.find((line) => line.trim()) || '').replace(/[*_`#\[\]]/g, '').trim();
        title = firstLine.length > 40 ? `${firstLine.slice(0, 37)}...` : firstLine || 'Reply';
    }
    return { title, body };
}
function buildContentElements(contentToRender) {
    const elements = [];
    if (contentToRender.length > CARD_MD_LIMIT) {
        for (const chunk of splitAtParagraphs(contentToRender, CARD_MD_LIMIT)) {
            elements.push({ tag: 'markdown', content: chunk });
        }
    }
    else if (contentToRender) {
        const sections = contentToRender.split(/\n-{3,}\n/);
        for (let index = 0; index < sections.length; index += 1) {
            if (index > 0)
                elements.push({ tag: 'hr' });
            const section = sections[index].trim();
            if (section)
                elements.push({ tag: 'markdown', content: section });
        }
    }
    return elements.length > 0 ? elements : [{ tag: 'markdown', content: '...' }];
}
function buildActivityLines(items) {
    return items.map((item) => {
        const kind = String(item.kind || 'activity');
        const title = String(item.title || '').trim();
        const status = String(item.status || '').trim();
        const detail = String(item.detail || '').trim().split('\n')[0].slice(0, 120);
        const head = [kind, title, status].filter(Boolean).join(' · ');
        return detail ? `- ${head}\n  ${detail}` : `- ${head}`;
    });
}
function buildAuxiliaryElements(options = {}) {
    const prefix = [];
    const suffix = [];
    const recentActivities = Array.isArray(options.recentActivities)
        ? options.recentActivities.filter(Boolean).slice(-6)
        : [];
    const systemStatus = options.systemStatus ? String(options.systemStatus).trim() : '';
    if (systemStatus) {
        prefix.push({
            tag: 'markdown',
            content: `> ${systemStatus}`,
        });
    }
    if (options.state === 'streaming') {
        prefix.push({
            tag: 'markdown',
            content: '⏳ 生成中...',
        });
    }
    else if (options.state === 'aborted') {
        prefix.push({
            tag: 'markdown',
            content: '⏹ 已中断',
        });
    }
    if (recentActivities.length > 0) {
        suffix.push({ tag: 'hr' });
        suffix.push({
            tag: 'markdown',
            content: `#### 最近活动\n${buildActivityLines(recentActivities).join('\n')}`,
        });
    }
    if (options.footerNote) {
        suffix.push({ tag: 'hr' });
        suffix.push({ tag: 'markdown', content: options.footerNote });
    }
    if (options.showInterrupt) {
        suffix.push({
            tag: 'action',
            actions: [{
                    tag: 'button',
                    text: { tag: 'plain_text', content: '⏹ 中断回复' },
                    type: 'danger',
                    value: { action: 'interrupt_stream' },
                }],
        });
    }
    return { prefix, suffix };
}
function buildCardSkeleton(title, state, elements) {
    return {
        config: {
            wide_screen_mode: true,
            enable_forward: true,
        },
        header: {
            title: { tag: 'plain_text', content: title },
            template: state === 'completed' ? 'green' : state === 'aborted' ? 'red' : 'indigo',
        },
        elements,
    };
}
function chunkElements(elements, firstCardBudget, nextCardBudget) {
    const chunks = [];
    let index = 0;
    let budget = Math.max(1, firstCardBudget);
    while (index < elements.length) {
        chunks.push(elements.slice(index, index + budget));
        index += budget;
        budget = Math.max(1, nextCardBudget);
    }
    return chunks;
}
export function buildPostMdFallback(text) {
    return JSON.stringify({
        zh_cn: {
            content: [[{ tag: 'md', text: optimizeMarkdownStyle(text, 1) }]],
        },
    });
}
export function buildInteractiveCard(text, options = {}) {
    const optimized = optimizeMarkdownStyle(text, 2);
    const { title } = extractTitleAndBody(text);
    const { prefix, suffix } = buildAuxiliaryElements(options);
    const contentElements = buildContentElements(optimized.trim());
    return buildCardSkeleton(options.titleOverride || title, options.state || 'completed', [...prefix, ...contentElements, ...suffix]);
}
export function buildInteractiveCards(text, options = {}) {
    const optimized = optimizeMarkdownStyle(text, 2);
    const { title } = extractTitleAndBody(text);
    const { prefix, suffix } = buildAuxiliaryElements(options);
    const contentElements = buildContentElements(optimized.trim());
    const firstCardBudget = Math.max(1, MAX_CONTENT_ELEMENTS_PER_CARD - prefix.length - suffix.length);
    const contentGroups = chunkElements(contentElements, firstCardBudget, MAX_CONTENT_ELEMENTS_PER_CARD);
    return contentGroups.map((group, index) => {
        const isFirst = index === 0;
        const cardTitle = isFirst ? (options.titleOverride || title) : `(续) ${title}`;
        return buildCardSkeleton(cardTitle, isFirst ? (options.state || 'completed') : 'completed', [...(isFirst ? prefix : []), ...group, ...(isFirst ? suffix : [])]);
    });
}
export function shouldUsePostFallback(text) {
    return countMarkdownTables(text) > CARD_TABLE_LIMIT;
}
