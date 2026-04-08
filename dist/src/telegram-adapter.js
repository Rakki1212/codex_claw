function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
export class TelegramAdapter {
    channel;
    store;
    logger;
    onTextMessage;
    running;
    abort;
    constructor({ channel, store, logger, onTextMessage }) {
        this.channel = channel;
        this.store = store;
        this.logger = logger;
        this.onTextMessage = onTextMessage;
        this.running = false;
        this.abort = false;
    }
    get botToken() {
        return this.channel.config?.botToken || '';
    }
    apiUrl(method) {
        return `https://api.telegram.org/bot${this.botToken}/${method}`;
    }
    async request(method, body) {
        const response = await fetch(this.apiUrl(method), {
            method: body ? 'POST' : 'GET',
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined,
        });
        const json = await response.json();
        if (!json.ok) {
            throw new Error(json.description || `Telegram API failed: ${method}`);
        }
        return json.result;
    }
    async start() {
        if (!this.botToken) {
            throw new Error('Telegram botToken is required');
        }
        this.abort = false;
        this.running = true;
        this.store.updateChannel(this.channel.id, { status: 'running', lastError: null });
        this.loop().catch((error) => {
            this.logger('telegram adapter loop failed', error);
            this.store.updateChannel(this.channel.id, {
                status: 'error',
                lastError: error instanceof Error ? error.message : String(error),
            });
        });
    }
    stop() {
        this.abort = true;
        this.running = false;
        this.store.updateChannel(this.channel.id, { status: 'stopped' });
    }
    async sendMessage(chatId, text) {
        await this.request('sendMessage', {
            chat_id: chatId,
            text,
        });
    }
    async loop() {
        while (!this.abort) {
            try {
                const fresh = this.store.getChannel(this.channel.id);
                this.channel = fresh || this.channel;
                const offset = this.channel.cursor ? Number(this.channel.cursor) : undefined;
                const updates = await this.request('getUpdates', {
                    timeout: 25,
                    ...(offset ? { offset } : {}),
                    allowed_updates: ['message'],
                });
                for (const update of updates) {
                    const nextOffset = Number(update.update_id) + 1;
                    this.store.updateChannel(this.channel.id, { cursor: String(nextOffset), status: 'running', lastError: null });
                    const text = update.message?.text;
                    const chatId = update.message?.chat?.id;
                    if (!text || chatId === undefined || chatId === null) {
                        continue;
                    }
                    await this.onTextMessage({
                        channelId: this.channel.id,
                        externalChatId: String(chatId),
                        text,
                        updateId: Number(update.update_id),
                        raw: update,
                    });
                }
            }
            catch (error) {
                this.logger('telegram polling error', error);
                this.store.updateChannel(this.channel.id, {
                    status: 'error',
                    lastError: error instanceof Error ? error.message : String(error),
                });
                await sleep(3000);
            }
        }
    }
}
