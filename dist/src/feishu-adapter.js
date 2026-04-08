import * as Lark from '@larksuiteoapi/node-sdk';
import { buildInteractiveCard, buildInteractiveCards, buildPostMdFallback, shouldUsePostFallback } from './feishu-card.js';
import { parseFeishuIncomingMessage } from './feishu-message.js';
export class FeishuAdapter {
    channel;
    store;
    logger;
    tokenCache;
    onTextMessage;
    wsClient;
    constructor({ channel, store, logger, onTextMessage }) {
        this.channel = channel;
        this.store = store;
        this.logger = logger;
        this.tokenCache = null;
        this.onTextMessage = onTextMessage;
        this.wsClient = null;
    }
    get appId() {
        return String(this.channel.config?.appId || '');
    }
    get appSecret() {
        return String(this.channel.config?.appSecret || '');
    }
    get verificationToken() {
        return String(this.channel.config?.verificationToken || '');
    }
    get connectionMode() {
        return String(this.channel.config?.connectionMode || 'websocket').trim() || 'websocket';
    }
    async start() {
        if (!this.appId || !this.appSecret) {
            throw new Error('Feishu appId and appSecret are required');
        }
        if (this.connectionMode === 'websocket') {
            await this.startWebsocketClient();
        }
        this.store.updateChannel(this.channel.id, {
            status: 'running',
            lastError: null,
        });
    }
    stop() {
        if (this.wsClient) {
            this.wsClient.close({ force: true });
            this.wsClient = null;
        }
        this.store.updateChannel(this.channel.id, { status: 'stopped' });
    }
    async startWebsocketClient() {
        if (this.wsClient) {
            this.wsClient.close({ force: true });
            this.wsClient = null;
        }
        const wsClient = new Lark.WSClient({
            appId: this.appId,
            appSecret: this.appSecret,
            loggerLevel: Lark.LoggerLevel.info,
            logger: {
                trace: (...args) => this.logger('[feishu-ws][trace]', ...args),
                debug: (...args) => this.logger('[feishu-ws][debug]', ...args),
                info: (...args) => this.logger('[feishu-ws][info]', ...args),
                warn: (...args) => this.logger('[feishu-ws][warn]', ...args),
                error: (...args) => this.logger('[feishu-ws][error]', ...args),
            },
        });
        await wsClient.start({
            eventDispatcher: new Lark.EventDispatcher({}).register({
                'im.message.receive_v1': async (data) => {
                    await this.handleWsTextMessage(data);
                },
            }),
        });
        this.wsClient = wsClient;
        this.logger('feishu websocket client started', JSON.stringify({ channelId: this.channel.id }));
    }
    async handleWsTextMessage(data) {
        const parsed = parseFeishuIncomingMessage({
            message: data?.message,
            sender: data?.sender,
        });
        if (!parsed.chatId || !parsed.messageType) {
            this.logger('feishu websocket message ignored because chatId or messageType is unsupported', JSON.stringify({ channelId: this.channel.id, chatId: parsed.chatId, messageType: parsed.messageType }));
            return;
        }
        if (!parsed.text) {
            this.logger('feishu websocket message ignored because parsed text is empty', JSON.stringify({ channelId: this.channel.id, chatId: parsed.chatId, messageId: parsed.messageId, messageType: parsed.messageType }));
            return;
        }
        this.logger('feishu websocket message parsed', JSON.stringify({
            channelId: this.channel.id,
            chatId: parsed.chatId,
            messageId: parsed.messageId,
            messageType: parsed.messageType,
            senderId: parsed.senderId,
            textPreview: parsed.text.slice(0, 120),
        }));
        if (!this.onTextMessage) {
            this.logger('feishu websocket message dropped because onTextMessage handler is missing', this.channel.id);
            return;
        }
        await this.onTextMessage({
            channelId: this.channel.id,
            externalChatId: parsed.chatId,
            text: parsed.text,
            updateId: parsed.messageId || Date.now(),
            raw: data,
            sourceMessageId: parsed.messageId,
            senderId: parsed.senderId,
        });
    }
    async getTenantAccessToken() {
        const now = Date.now();
        if (this.tokenCache && this.tokenCache.expiresAt > now + 60_000) {
            return this.tokenCache.token;
        }
        const response = await fetch('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
            },
            body: JSON.stringify({
                app_id: this.appId,
                app_secret: this.appSecret,
            }),
        });
        const json = await response.json();
        if (json.code !== 0 || !json.tenant_access_token) {
            throw new Error(json.msg || 'Failed to acquire Feishu tenant access token');
        }
        this.tokenCache = {
            token: json.tenant_access_token,
            expiresAt: now + Number(json.expire || 7200) * 1000,
        };
        return this.tokenCache.token;
    }
    async sendMessage(chatId, text) {
        return await this.sendRichMessage(chatId, text);
    }
    async sendRichMessage(chatId, text, options = {}) {
        this.logger('feishu sendRichMessage', JSON.stringify({
            channelId: this.channel.id,
            chatId,
            messageId: options.messageId || null,
            replyToMsgId: options.replyToMsgId || null,
            state: options.state || 'completed',
            textPreview: text.slice(0, 120),
        }));
        const token = await this.getTenantAccessToken();
        if (shouldUsePostFallback(text)) {
            return await this.sendPost(chatId, buildPostMdFallback(text), options.replyToMsgId);
        }
        try {
            return await this.sendInteractive(chatId, JSON.stringify(buildInteractiveCard(text, {
                state: options.state || 'completed',
                footerNote: options.footerNote,
                showInterrupt: !!options.showInterrupt,
            })), options.replyToMsgId, options.messageId, token);
        }
        catch (error) {
            this.logger('feishu interactive failed, fallback to post', error);
            return await this.sendPost(chatId, buildPostMdFallback(text), options.replyToMsgId, token);
        }
    }
    async sendRichMessageWithContinuation(chatId, text, options = {}) {
        this.logger('feishu sendRichMessageWithContinuation', JSON.stringify({
            channelId: this.channel.id,
            chatId,
            messageId: options.messageId || null,
            replyToMsgId: options.replyToMsgId || null,
            state: options.state || 'completed',
            textPreview: text.slice(0, 120),
        }));
        const token = await this.getTenantAccessToken();
        if (shouldUsePostFallback(text)) {
            return await this.sendPost(chatId, buildPostMdFallback(text), options.replyToMsgId, token);
        }
        const cards = buildInteractiveCards(text, {
            state: options.state || 'completed',
            footerNote: options.footerNote,
            showInterrupt: !!options.showInterrupt,
            systemStatus: options.systemStatus,
            recentActivities: options.recentActivities,
            titleOverride: options.titleOverride,
        });
        if (cards.length <= 1) {
            return await this.sendRichMessage(chatId, text, options);
        }
        try {
            const primary = await this.sendInteractive(chatId, JSON.stringify(cards[0]), options.replyToMsgId, options.messageId, token);
            for (let index = 1; index < cards.length; index += 1) {
                await this.sendInteractive(chatId, JSON.stringify(cards[index]), undefined, undefined, token);
            }
            return {
                ...(primary || {}),
                continuationCount: cards.length - 1,
            };
        }
        catch (error) {
            this.logger('feishu continuation card failed, fallback to post', error);
            return await this.sendPost(chatId, buildPostMdFallback(text), options.replyToMsgId, token);
        }
    }
    async sendPost(chatId, content, replyToMsgId, tokenArg) {
        this.logger('feishu sendPost', JSON.stringify({
            channelId: this.channel.id,
            chatId,
            replyToMsgId: replyToMsgId || null,
        }));
        const token = tokenArg || await this.getTenantAccessToken();
        const url = replyToMsgId
            ? `https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(replyToMsgId)}/reply`
            : 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id';
        const payload = replyToMsgId
            ? { msg_type: 'post', content }
            : { receive_id: String(chatId), msg_type: 'post', content };
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json; charset=utf-8',
            },
            body: JSON.stringify(payload),
        });
        const json = await response.json();
        if (json.code !== 0) {
            this.logger('feishu sendPost failed', JSON.stringify({ channelId: this.channel.id, code: json.code, msg: json.msg }));
            throw new Error(json.msg || 'Failed to send Feishu post');
        }
        return json.data;
    }
    async sendInteractive(chatId, content, replyToMsgId, messageId, tokenArg) {
        this.logger('feishu sendInteractive', JSON.stringify({
            channelId: this.channel.id,
            chatId,
            replyToMsgId: replyToMsgId || null,
            messageId: messageId || null,
        }));
        const token = tokenArg || await this.getTenantAccessToken();
        if (messageId) {
            const response = await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
                method: 'PATCH',
                headers: {
                    Authorization: `Bearer ${token}`,
                    'Content-Type': 'application/json; charset=utf-8',
                },
                body: JSON.stringify({ content }),
            });
            const json = await response.json();
            if (json.code !== 0) {
                this.logger('feishu patch message failed', JSON.stringify({ channelId: this.channel.id, code: json.code, msg: json.msg }));
                throw new Error(json.msg || 'Failed to patch Feishu message');
            }
            return json.data;
        }
        const url = replyToMsgId
            ? `https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(replyToMsgId)}/reply`
            : 'https://open.feishu.cn/open-apis/im/v1/messages?receive_id_type=chat_id';
        const payload = replyToMsgId
            ? { msg_type: 'interactive', content }
            : { receive_id: String(chatId), msg_type: 'interactive', content };
        const response = await fetch(url, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${token}`,
                'Content-Type': 'application/json; charset=utf-8',
            },
            body: JSON.stringify(payload),
        });
        const json = await response.json();
        if (json.code !== 0) {
            this.logger('feishu sendInteractive failed', JSON.stringify({ channelId: this.channel.id, code: json.code, msg: json.msg }));
            throw new Error(json.msg || 'Failed to send Feishu interactive card');
        }
        return json.data;
    }
    validateVerificationToken(body) {
        if (!this.verificationToken) {
            return true;
        }
        const token = body?.token || body?.header?.token;
        return token === this.verificationToken;
    }
}
