const state = {
    workspaces: [],
    conversationsByWorkspace: new Map(),
    channels: [],
    bindings: [],
    appBaseUrl: '',
    createType: 'feishu',
};
async function request(url, options = {}) {
    const response = await fetch(url, {
        headers: { 'Content-Type': 'application/json' },
        ...options,
    });
    if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        throw new Error(payload.error || `HTTP ${response.status}`);
    }
    return await response.json();
}
function escapeHtml(value) {
    return String(value || '')
        .replaceAll('&', '&amp;')
        .replaceAll('<', '&lt;')
        .replaceAll('>', '&gt;');
}
function showToast(message, tone = 'info') {
    const region = document.getElementById('toast-region');
    if (!region)
        return;
    const toast = document.createElement('div');
    toast.className = `toast ${tone}`;
    toast.textContent = message;
    region.appendChild(toast);
    window.setTimeout(() => {
        toast.remove();
    }, 2400);
}
function workspaceNameById(workspaceId) {
    return state.workspaces.find((item) => item.id === workspaceId)?.name || '未设置';
}
function getChannelById(channelId) {
    return state.channels.find((item) => item.id === channelId) || null;
}
function conversationLabel(conversation) {
    return `${conversation.title} · ${conversation.status}`;
}
function conversationById(conversationId) {
    return [...state.conversationsByWorkspace.values()].flat().find((item) => item.id === conversationId) || null;
}
function resolveWebhookBaseUrl() {
    if (state.appBaseUrl) {
        return state.appBaseUrl.replace(/\/$/, '');
    }
    return window.location.origin.replace(/\/$/, '');
}
function buildFeishuWebhookUrl(channelId) {
    return `${resolveWebhookBaseUrl()}/api/im/feishu/${channelId}/events`;
}
function bindingCountByChannel(channelId) {
    return state.bindings.filter((item) => item.channelId === channelId).length;
}
function bindingsForChannel(channelId) {
    return state.bindings.filter((item) => item.channelId === channelId);
}
function currentModeLabel(channel) {
    return escapeHtml(channel.config?.connectionMode || (channel.type === 'feishu' ? 'websocket' : 'polling'));
}
function formatTime(value) {
    if (!value)
        return '暂无';
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        return value;
    return date.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    });
}
function channelDiagnostics(channel) {
    const bindings = bindingsForChannel(channel.id);
    const conversations = bindings
        .map((binding) => conversationById(binding.conversationId))
        .filter(Boolean);
    const lastBinding = [...bindings].sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))[0] || null;
    const hasIncoming = bindings.some((binding) => Boolean(binding.lastIncomingUpdateId));
    const hasOutgoing = bindings.some((binding) => Boolean(binding.lastOutgoingMessageId));
    const runningConversations = conversations.filter((conversation) => conversation.status === 'running').length;
    const queuedMessages = conversations.reduce((sum, conversation) => sum + Number(conversation.queuedMessageCount || 0), 0);
    let headline = '尚未收到真实消息';
    let detail = '当前还没有自动创建或手工创建的路由记录。';
    if (bindings.length > 0 && !hasIncoming) {
        headline = '已有路由，但还没有有效入站';
        detail = '通常说明你提前做了手工路由，或者消息还没有真正进入服务。';
    }
    else if (hasIncoming && !hasOutgoing) {
        headline = '已收到消息，尚未观察到回发';
        detail = '说明机器人已经入站，但最近还没有成功回发 assistant 消息。';
    }
    else if (hasIncoming && hasOutgoing) {
        headline = '最近已跑通收发';
        detail = '至少有一条外部消息已经进入会话，并产生过回发。';
    }
    return {
        routeCount: bindings.length,
        activeConversationCount: conversations.length,
        runningConversationCount: runningConversations,
        queuedMessageCount: queuedMessages,
        latestActivityAt: lastBinding?.updatedAt || null,
        headline,
        detail,
    };
}
async function loadHealth() {
    const data = await request('/api/health');
    state.appBaseUrl = String(data.appBaseUrl || '').trim();
}
async function loadWorkspaces() {
    const data = await request('/api/workspaces');
    state.workspaces = data.data;
    const conversations = await Promise.all(state.workspaces.map(async (workspace) => {
        const payload = await request(`/api/workspaces/${workspace.id}/conversations`);
        return [workspace.id, payload.data];
    }));
    state.conversationsByWorkspace = new Map(conversations);
}
async function loadChannels() {
    const data = await request('/api/im/channels');
    state.channels = data.data;
}
async function loadBindings() {
    const data = await request('/api/im/bindings');
    state.bindings = data.data;
}
function fillWorkspaceSelect(selectId) {
    const select = document.getElementById(selectId);
    if (!select)
        return;
    const currentValue = select.value;
    select.innerHTML = '';
    for (const workspace of state.workspaces) {
        const option = document.createElement('option');
        option.value = workspace.id;
        option.textContent = workspace.name;
        select.appendChild(option);
    }
    if (currentValue && state.workspaces.some((item) => item.id === currentValue)) {
        select.value = currentValue;
    }
}
function fillEditChannelSelect() {
    const select = document.getElementById('edit-channel-select');
    if (!select)
        return;
    const currentValue = select.value;
    select.innerHTML = '';
    for (const channel of state.channels) {
        const option = document.createElement('option');
        option.value = channel.id;
        option.textContent = `${channel.name} · ${channel.type}`;
        select.appendChild(option);
    }
    if (currentValue && state.channels.some((item) => item.id === currentValue)) {
        select.value = currentValue;
    }
}
function fillBindingChannelSelect() {
    const select = document.getElementById('binding-channel-select');
    if (!select)
        return;
    const currentValue = select.value;
    select.innerHTML = '';
    for (const channel of state.channels) {
        const option = document.createElement('option');
        option.value = channel.id;
        option.textContent = `${channel.name} · ${channel.type}`;
        select.appendChild(option);
    }
    if (currentValue && state.channels.some((item) => item.id === currentValue)) {
        select.value = currentValue;
    }
}
function fillBindingConversationSelect(workspaceId) {
    const workspaceSelect = document.getElementById('binding-workspace-select');
    const conversationSelect = document.getElementById('binding-conversation-select');
    if (!workspaceSelect || !conversationSelect)
        return;
    const resolvedWorkspaceId = workspaceId || workspaceSelect.value || state.workspaces[0]?.id || '';
    workspaceSelect.value = resolvedWorkspaceId;
    const conversations = state.conversationsByWorkspace.get(resolvedWorkspaceId) || [];
    conversationSelect.innerHTML = '';
    for (const conversation of conversations) {
        const option = document.createElement('option');
        option.value = conversation.id;
        option.textContent = conversationLabel(conversation);
        conversationSelect.appendChild(option);
    }
}
function setCreateType(nextType) {
    state.createType = nextType;
    const hiddenInput = document.getElementById('create-channel-type');
    const feishuFields = document.getElementById('create-feishu-fields');
    const telegramFields = document.getElementById('create-telegram-fields');
    const copy = document.getElementById('create-type-copy');
    const modeSelect = document.getElementById('create-connection-mode');
    if (hiddenInput)
        hiddenInput.value = nextType;
    if (feishuFields)
        feishuFields.hidden = nextType !== 'feishu';
    if (telegramFields)
        telegramFields.hidden = nextType !== 'telegram';
    if (copy) {
        copy.textContent = nextType === 'feishu'
            ? '推荐默认用飞书 WebSocket 长连接模式。本机能访问公网即可，不需要额外暴露一个公网 webhook。'
            : 'Telegram 只需要一个 Bot Token。正常情况下，首次收到消息时会自动创建会话并开始回发。';
    }
    if (modeSelect && nextType === 'feishu' && !modeSelect.value) {
        modeSelect.value = 'websocket';
    }
    document.querySelectorAll('[data-create-type]').forEach((element) => {
        element.classList.toggle('active', element.dataset.createType === nextType);
    });
}
function syncEditChannelForm(channelId) {
    const select = document.getElementById('edit-channel-select');
    const nameInput = document.getElementById('edit-channel-name');
    const workspaceSelect = document.getElementById('edit-workspace-select');
    const telegramFields = document.getElementById('edit-telegram-fields');
    const feishuFields = document.getElementById('edit-feishu-fields');
    const botTokenInput = document.getElementById('edit-bot-token');
    const appIdInput = document.getElementById('edit-app-id');
    const appSecretInput = document.getElementById('edit-app-secret');
    const verificationTokenInput = document.getElementById('edit-verification-token');
    const connectionModeSelect = document.getElementById('edit-connection-mode');
    if (!select || !nameInput || !workspaceSelect || !telegramFields || !feishuFields)
        return;
    const resolvedChannelId = channelId || select.value || state.channels[0]?.id || '';
    const channel = getChannelById(resolvedChannelId);
    if (!channel) {
        telegramFields.hidden = true;
        feishuFields.hidden = true;
        nameInput.value = '';
        return;
    }
    select.value = channel.id;
    nameInput.value = channel.name || '';
    workspaceSelect.value = channel.config?.defaultWorkspaceId || state.workspaces[0]?.id || '';
    telegramFields.hidden = channel.type !== 'telegram';
    feishuFields.hidden = channel.type !== 'feishu';
    if (botTokenInput)
        botTokenInput.value = String(channel.config?.botToken || '');
    if (appIdInput)
        appIdInput.value = String(channel.config?.appId || '');
    if (appSecretInput)
        appSecretInput.value = String(channel.config?.appSecret || '');
    if (verificationTokenInput)
        verificationTokenInput.value = String(channel.config?.verificationToken || '');
    if (connectionModeSelect)
        connectionModeSelect.value = String(channel.config?.connectionMode || 'websocket');
}
function renderSummary() {
    const channelCount = document.getElementById('summary-channel-count');
    const runningCount = document.getElementById('summary-running-count');
    const bindingCount = document.getElementById('summary-binding-count');
    if (channelCount)
        channelCount.textContent = String(state.channels.length);
    if (runningCount)
        runningCount.textContent = String(state.channels.filter((item) => item.status === 'running').length);
    if (bindingCount)
        bindingCount.textContent = String(state.bindings.length);
}
function renderChannelList() {
    const root = document.getElementById('admin-channel-list');
    if (!root)
        return;
    root.innerHTML = '';
    if (!state.channels.length) {
        root.innerHTML = `
      <div class="empty-card admin-empty">
        <div class="chat-empty-title">还没有机器人</div>
        <div class="chat-empty-copy">先在下面创建一个飞书或 Telegram 机器人。正常主路径不需要手工绑定。</div>
      </div>
    `;
        return;
    }
    for (const channel of state.channels) {
        const card = document.createElement('article');
        card.className = 'robot-card';
        const mode = currentModeLabel(channel);
        const bindingCount = bindingCountByChannel(channel.id);
        const workspaceName = workspaceNameById(channel.config?.defaultWorkspaceId);
        const statusTone = channel.status === 'running' ? 'running' : channel.status === 'error' ? 'error' : 'stopped';
        const diagnostics = channelDiagnostics(channel);
        card.innerHTML = `
      <div class="robot-card-top">
        <div>
          <div class="robot-name">${escapeHtml(channel.name)}</div>
          <div class="robot-meta">${escapeHtml(channel.type)} · 渠道 ID：${escapeHtml(channel.id)}</div>
        </div>
        <div class="status-badge ${statusTone}">
          <span class="status-dot ${statusTone}"></span>
          ${escapeHtml(channel.status)}
        </div>
      </div>
      <div class="robot-facts">
        <div class="fact-pill">模式：${mode}</div>
        <div class="fact-pill">默认工作区：${escapeHtml(workspaceName)}</div>
        <div class="fact-pill">手工路由：${bindingCount}</div>
        <div class="fact-pill">最近活动：${escapeHtml(formatTime(diagnostics.latestActivityAt || undefined))}</div>
        <div class="fact-pill">排队消息：${diagnostics.queuedMessageCount}</div>
      </div>
      <div class="robot-diagnostic">
        <div class="robot-diagnostic-title">${escapeHtml(diagnostics.headline)}</div>
        <div class="robot-copy">${escapeHtml(diagnostics.detail)}</div>
        <div class="tiny">关联会话：${diagnostics.activeConversationCount} · 运行中：${diagnostics.runningConversationCount} · 排队中：${diagnostics.queuedMessageCount}</div>
      </div>
      <div class="robot-copy">${channel.type === 'feishu' && (channel.config?.connectionMode || 'websocket') === 'webhook'
            ? `Webhook 回调地址：<code>${escapeHtml(buildFeishuWebhookUrl(channel.id))}</code>`
            : channel.type === 'feishu'
                ? 'WebSocket 长连接模式：不需要公网回调地址，只要本机能访问公网即可。'
                : 'Telegram 通过轮询收消息，不需要额外的回调地址。'}</div>
      ${channel.lastError ? `<div class="robot-error">${escapeHtml(channel.lastError)}</div>` : ''}
    `;
        const actions = document.createElement('div');
        actions.className = 'inline-actions robot-actions';
        const toggleButton = document.createElement('button');
        toggleButton.textContent = channel.status === 'running' ? '停止' : '启动';
        toggleButton.onclick = async () => {
            try {
                const action = channel.status === 'running' ? 'stop' : 'start';
                await request(`/api/im/channels/${channel.id}/${action}`, { method: 'POST', body: '{}' });
                showToast(channel.status === 'running' ? '机器人已停止' : '机器人已启动', 'success');
                await refresh();
            }
            catch (error) {
                showToast(error instanceof Error ? error.message : '操作失败', 'error');
            }
        };
        const editButton = document.createElement('button');
        editButton.className = 'secondary-button';
        editButton.textContent = '编辑';
        editButton.onclick = () => {
            const details = document.querySelectorAll('.detail-card');
            details.forEach((item) => {
                if (item.querySelector('#channel-edit-form'))
                    item.open = true;
            });
            syncEditChannelForm(channel.id);
            document.getElementById('edit-channel-select')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
        const removeButton = document.createElement('button');
        removeButton.className = 'danger-button';
        removeButton.textContent = '删除';
        removeButton.onclick = async () => {
            if (!window.confirm(`删除机器人“${channel.name}”？相关绑定也会一起删除。`))
                return;
            try {
                await request(`/api/im/channels/${channel.id}`, { method: 'DELETE' });
                showToast('机器人已删除', 'success');
                await refresh();
            }
            catch (error) {
                showToast(error instanceof Error ? error.message : '删除失败', 'error');
            }
        };
        actions.appendChild(toggleButton);
        actions.appendChild(editButton);
        actions.appendChild(removeButton);
        card.appendChild(actions);
        root.appendChild(card);
    }
}
function renderBindingList() {
    const root = document.getElementById('admin-binding-list');
    if (!root)
        return;
    root.innerHTML = '';
    if (!state.bindings.length) {
        root.innerHTML = `
      <div class="empty-card compact">
        当前没有手工路由记录。正常情况下，系统会在首次收到消息时自动创建会话和路由。
      </div>
    `;
        return;
    }
    for (const binding of state.bindings) {
        const conversation = conversationById(binding.conversationId);
        const channel = getChannelById(binding.channelId);
        const card = document.createElement('div');
        card.className = 'list-item route-card';
        card.innerHTML = `
      <div class="route-card-top">
        <strong>${escapeHtml(channel?.name || binding.channelId)}</strong>
        <span class="tiny">${escapeHtml(channel?.type || 'unknown')}</span>
      </div>
      <div class="tiny">外部 Chat ID：${escapeHtml(binding.externalChatId)}</div>
      <div class="tiny">目标会话：${escapeHtml(conversation?.title || binding.conversationId)}</div>
      <div class="tiny">工作区：${escapeHtml(workspaceNameById(conversation?.workspaceId || ''))}</div>
    `;
        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        const removeButton = document.createElement('button');
        removeButton.className = 'danger-button';
        removeButton.textContent = '删除路由';
        removeButton.onclick = async () => {
            if (!window.confirm('删除这条手工路由？'))
                return;
            try {
                await request(`/api/im/bindings/${binding.id}`, { method: 'DELETE' });
                showToast('手工路由已删除', 'success');
                await refresh();
            }
            catch (error) {
                showToast(error instanceof Error ? error.message : '删除失败', 'error');
            }
        };
        actions.appendChild(removeButton);
        card.appendChild(actions);
        root.appendChild(card);
    }
}
function renderForms() {
    fillWorkspaceSelect('create-workspace-select');
    fillWorkspaceSelect('binding-workspace-select');
    fillWorkspaceSelect('edit-workspace-select');
    fillBindingChannelSelect();
    fillEditChannelSelect();
    fillBindingConversationSelect();
    syncEditChannelForm();
    setCreateType(state.createType);
}
async function refresh() {
    await loadHealth();
    await loadWorkspaces();
    await loadChannels();
    await loadBindings();
    renderSummary();
    renderForms();
    renderChannelList();
    renderBindingList();
}
document.getElementById('binding-workspace-select')?.addEventListener('change', (event) => {
    const target = event.target;
    fillBindingConversationSelect(target.value);
});
document.getElementById('edit-channel-select')?.addEventListener('change', (event) => {
    const target = event.target;
    syncEditChannelForm(target.value);
});
document.querySelectorAll('[data-create-type]').forEach((element) => {
    element.addEventListener('click', () => {
        setCreateType(element.dataset.createType || 'feishu');
    });
});
document.getElementById('channel-create-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const type = String(formData.get('type') || 'feishu');
    try {
        if (type === 'telegram') {
            await request('/api/im/channels', {
                method: 'POST',
                body: JSON.stringify({
                    type: 'telegram',
                    name: formData.get('name'),
                    config: {
                        botToken: formData.get('botToken'),
                        defaultWorkspaceId: formData.get('defaultWorkspaceId'),
                    },
                }),
            });
        }
        else {
            await request('/api/im/channels', {
                method: 'POST',
                body: JSON.stringify({
                    type: 'feishu',
                    name: formData.get('name'),
                    config: {
                        appId: formData.get('appId'),
                        appSecret: formData.get('appSecret'),
                        verificationToken: formData.get('verificationToken'),
                        connectionMode: formData.get('connectionMode') || 'websocket',
                        defaultWorkspaceId: formData.get('defaultWorkspaceId'),
                    },
                }),
            });
        }
        form.reset();
        setCreateType(type === 'telegram' ? 'telegram' : 'feishu');
        showToast('机器人已创建', 'success');
        await refresh();
    }
    catch (error) {
        showToast(error instanceof Error ? error.message : '创建失败', 'error');
    }
});
document.getElementById('binding-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    try {
        await request('/api/im/bindings', {
            method: 'POST',
            body: JSON.stringify({
                channelId: formData.get('channelId'),
                externalChatId: formData.get('externalChatId'),
                conversationId: formData.get('conversationId'),
            }),
        });
        form.reset();
        showToast('手工路由已创建', 'success');
        await refresh();
    }
    catch (error) {
        showToast(error instanceof Error ? error.message : '创建失败', 'error');
    }
});
document.getElementById('channel-edit-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const formData = new FormData(form);
    const channelId = String(formData.get('channelId') || '');
    const channel = getChannelById(channelId);
    if (!channel) {
        showToast('未找到机器人', 'error');
        return;
    }
    let config = {
        ...channel.config,
        defaultWorkspaceId: formData.get('defaultWorkspaceId'),
    };
    if (channel.type === 'telegram') {
        config = {
            ...config,
            botToken: formData.get('botToken'),
        };
    }
    if (channel.type === 'feishu') {
        config = {
            ...config,
            appId: formData.get('appId'),
            appSecret: formData.get('appSecret'),
            verificationToken: formData.get('verificationToken'),
            connectionMode: formData.get('connectionMode') || 'websocket',
        };
    }
    try {
        await request(`/api/im/channels/${channelId}`, {
            method: 'PATCH',
            body: JSON.stringify({
                name: formData.get('name'),
                config,
            }),
        });
        showToast('机器人配置已保存', 'success');
        await refresh();
    }
    catch (error) {
        showToast(error instanceof Error ? error.message : '保存失败', 'error');
    }
});
await refresh();
export {};
