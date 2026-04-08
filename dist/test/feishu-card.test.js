import test from 'node:test';
import assert from 'node:assert/strict';
import { buildInteractiveCard, buildInteractiveCards } from '../src/feishu-card.js';
test('buildInteractiveCard keeps status and activity blocks on a single card', () => {
    const card = buildInteractiveCard('# Reply\nhello world', {
        state: 'streaming',
        systemStatus: '⏳ 生成中',
        recentActivities: [{ kind: 'command', title: 'npm test', status: 'running' }],
        showInterrupt: true,
    });
    assert.equal(card.header.title.content, 'Reply');
    assert.equal(card.header.template, 'indigo');
    assert.ok(card.elements.some((item) => item.tag === 'markdown' && item.content.includes('⏳ 生成中')));
    assert.ok(card.elements.some((item) => item.tag === 'markdown' && item.content.includes('#### 最近活动')));
    assert.ok(card.elements.some((item) => item.tag === 'action'));
});
test('buildInteractiveCards splits long content into continuation cards', () => {
    const text = [
        '# Long Reply',
        'Section 1',
        '---',
        'Section 2',
        '---',
        'Section 3',
        '---',
        'Section 4',
        '---',
        'Section 5',
        '---',
        'Section 6',
        '---',
        'Section 7',
    ].join('\n');
    const cards = buildInteractiveCards(text, {
        state: 'completed',
        systemStatus: '✅ 已完成',
        recentActivities: [{ kind: 'turn', title: 'done', status: 'completed' }],
    });
    assert.ok(cards.length > 1);
    assert.equal(cards[0].header.title.content, 'Long Reply');
    assert.equal(cards[1].header.title.content, '(续) Long Reply');
    assert.ok(cards[0].elements.some((item) => item.tag === 'markdown' && item.content.includes('#### 最近活动')));
    assert.ok(!cards[1].elements.some((item) => item.tag === 'markdown' && item.content.includes('#### 最近活动')));
});
