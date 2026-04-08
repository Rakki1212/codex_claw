import test from 'node:test';
import assert from 'node:assert/strict';
import { parseFeishuIncomingMessage } from '../src/feishu-message.js';
test('parseFeishuIncomingMessage extracts text message content', () => {
    const parsed = parseFeishuIncomingMessage({
        message: {
            chat_id: 'oc_text',
            message_id: 'om_text',
            message_type: 'text',
            content: JSON.stringify({ text: '你好，世界' }),
        },
        sender: {
            sender_id: {
                open_id: 'ou_text',
            },
        },
    });
    assert.equal(parsed.chatId, 'oc_text');
    assert.equal(parsed.messageId, 'om_text');
    assert.equal(parsed.messageType, 'text');
    assert.equal(parsed.senderId, 'ou_text');
    assert.equal(parsed.text, '你好，世界');
});
test('parseFeishuIncomingMessage summarizes interactive card content', () => {
    const parsed = parseFeishuIncomingMessage({
        message: {
            chat_id: 'oc_card',
            message_id: 'om_card',
            message_type: 'interactive',
            content: JSON.stringify({
                header: {
                    title: {
                        content: '监控告警',
                    },
                },
                elements: [
                    {
                        tag: 'markdown',
                        content: '**服务** payment-api',
                    },
                    {
                        tag: 'markdown',
                        content: '**错误率** 12%',
                    },
                ],
            }),
        },
        sender: {
            sender_id: {
                open_id: 'ou_card',
            },
        },
    });
    assert.equal(parsed.chatId, 'oc_card');
    assert.equal(parsed.messageType, 'interactive');
    assert.match(parsed.text, /\[Feishu 卡片消息\]/);
    assert.match(parsed.text, /监控告警/);
    assert.match(parsed.text, /payment-api/);
    assert.match(parsed.text, /12%/);
});
