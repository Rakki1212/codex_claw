const state = {
    workspaces: [],
    conversations: [],
    scheduledTasks: [],
    channels: [],
    currentWorkspaceId: null,
    currentConversationId: null,
    currentConversation: null,
    eventSource: null,
    inspectorTab: 'settings',
    newWorkspaceFormOpen: false,
    toastTimer: null,
};
const DEFAULT_MESSAGE_WINDOW = 20;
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
function formatTime(value) {
    if (!value)
        return '暂无';
    const date = new Date(value);
    if (Number.isNaN(date.getTime()))
        return String(value);
    return date.toLocaleString('zh-CN', {
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
    });
}
function ensureSelectOption(select, value) {
    if (!select || !value)
        return;
    const normalized = String(value);
    const exists = [...select.options].some((option) => option.value === normalized);
    if (exists)
        return;
    const option = document.createElement('option');
    option.value = normalized;
    option.textContent = `${normalized} (当前值)`;
    select.appendChild(option);
}
function readLaunchState() {
    const params = new URLSearchParams(window.location.search);
    return {
        workspaceId: params.get('workspaceId'),
        conversationId: params.get('conversationId'),
        tab: params.get('tab'),
    };
}
function currentWorkspace() {
    return state.workspaces.find((item) => item.id === state.currentWorkspaceId) || null;
}
function currentConversationSummary() {
    return state.conversations.find((item) => item.id === state.currentConversationId) || null;
}
function mergeConversationSnapshot(previous, incoming) {
    if (!previous) {
        return incoming;
    }
    const messageMap = new Map();
    for (const message of [...(previous.messages || []), ...(incoming.messages || [])]) {
        messageMap.set(message.id, message);
    }
    const mergedMessages = [...messageMap.values()].sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    return {
        ...incoming,
        messages: mergedMessages,
        hasMoreMessages: incoming.hasMoreMessages || mergedMessages.length < Number(incoming.totalMessageCount || 0),
        oldestLoadedMessageAt: mergedMessages[0]?.createdAt || incoming.oldestLoadedMessageAt || null,
    };
}
function showToast(message, tone = 'info') {
    const region = document.getElementById('toast-region');
    if (!region)
        return;
    region.innerHTML = '';
    const toast = document.createElement('div');
    toast.className = `toast ${tone}`;
    toast.textContent = String(message || '');
    region.appendChild(toast);
    window.clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
        region.innerHTML = '';
    }, 3200);
}
async function runTask(task, successMessage) {
    try {
        const result = await task();
        if (successMessage) {
            showToast(successMessage, 'success');
        }
        return result;
    }
    catch (error) {
        showToast(error instanceof Error ? error.message : String(error), 'error');
        return null;
    }
}
function setInspectorTab(tab) {
    state.inspectorTab = tab;
    const tabs = document.querySelectorAll('.inspector-tab');
    const panes = document.querySelectorAll('.inspector-pane');
    for (const item of Array.from(tabs)) {
        item.classList.toggle('active', item.getAttribute('data-tab') === tab);
    }
    for (const pane of Array.from(panes)) {
        pane.classList.toggle('active', pane.id === `pane-${tab}`);
    }
}
function renderNewWorkspaceForm() {
    const form = document.getElementById('new-workspace-form');
    const button = document.getElementById('show-new-workspace-btn');
    if (!form || !button)
        return;
    form.hidden = !state.newWorkspaceFormOpen;
    button.textContent = state.newWorkspaceFormOpen ? '收起' : '新增';
}
function renderWorkspaceList() {
    const root = document.getElementById('workspace-list');
    if (!root)
        return;
    root.innerHTML = '';
    if (!state.workspaces.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-card';
        empty.textContent = '还没有工作区。先创建一个工作区，再开始会话。';
        root.appendChild(empty);
        return;
    }
    for (const workspace of state.workspaces) {
        const selected = workspace.id === state.currentWorkspaceId;
        const card = document.createElement('div');
        card.className = `rail-card ${selected ? 'active' : ''}`;
        const content = document.createElement('button');
        content.className = 'rail-card-button';
        content.type = 'button';
        content.innerHTML = `
      <div class="rail-card-title">${escapeHtml(workspace.name)}</div>
      <div class="rail-card-meta">${escapeHtml(workspace.model)} · ${escapeHtml(workspace.sandbox)}</div>
    `;
        content.onclick = async () => {
            if (workspace.id === state.currentWorkspaceId)
                return;
            state.currentWorkspaceId = workspace.id;
            state.currentConversationId = null;
            await loadConversations(true);
            renderWorkspaceList();
            renderWorkspaceSettings();
        };
        const actions = document.createElement('div');
        actions.className = 'rail-card-actions';
        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'icon-button danger';
        removeButton.textContent = '删';
        removeButton.onclick = async (event) => {
            event.stopPropagation();
            if (!window.confirm(`删除工作区“${workspace.name}”？其下会话也会一起删除。`))
                return;
            const ok = await runTask(async () => await request(`/api/workspaces/${workspace.id}`, { method: 'DELETE' }), `已删除工作区“${workspace.name}”`);
            if (!ok)
                return;
            if (state.currentWorkspaceId === workspace.id) {
                state.currentWorkspaceId = null;
                state.currentConversationId = null;
                state.currentConversation = null;
                state.eventSource?.close();
                state.eventSource = null;
            }
            await loadWorkspaces();
            await loadConversations(true);
            renderConversation();
            renderWorkspaceSettings();
        };
        actions.appendChild(removeButton);
        card.appendChild(content);
        card.appendChild(actions);
        root.appendChild(card);
    }
}
function renderConversationList() {
    const root = document.getElementById('conversation-list');
    if (!root)
        return;
    root.innerHTML = '';
    if (!state.currentWorkspaceId) {
        const empty = document.createElement('div');
        empty.className = 'empty-card';
        empty.textContent = '先选择工作区。';
        root.appendChild(empty);
        return;
    }
    if (!state.conversations.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-card';
        empty.textContent = '当前工作区还没有会话。';
        root.appendChild(empty);
        return;
    }
    for (const conversation of state.conversations) {
        const selected = conversation.id === state.currentConversationId;
        const card = document.createElement('div');
        card.className = `rail-card ${selected ? 'active' : ''}`;
        const content = document.createElement('button');
        content.className = 'rail-card-button';
        content.type = 'button';
        const queueMeta = conversation.queuedMessageCount ? ` · 排队 ${conversation.queuedMessageCount}` : '';
        content.innerHTML = `
      <div class="rail-card-title">${escapeHtml(conversation.title)}</div>
      <div class="rail-card-meta">${escapeHtml(conversation.status)}${conversation.threadId ? ' · 已建线程' : ' · 新会话'}${escapeHtml(queueMeta)}</div>
    `;
        content.onclick = async () => {
            await selectConversation(conversation.id);
        };
        const actions = document.createElement('div');
        actions.className = 'rail-card-actions';
        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'icon-button danger';
        removeButton.textContent = '删';
        removeButton.onclick = async (event) => {
            event.stopPropagation();
            if (!window.confirm(`删除会话“${conversation.title}”？`))
                return;
            const ok = await runTask(async () => await request(`/api/conversations/${conversation.id}`, { method: 'DELETE' }), `已删除会话“${conversation.title}”`);
            if (!ok)
                return;
            if (state.currentConversationId === conversation.id) {
                state.currentConversationId = null;
                state.currentConversation = null;
                state.eventSource?.close();
                state.eventSource = null;
            }
            await loadConversations();
            renderConversation();
        };
        actions.appendChild(removeButton);
        card.appendChild(content);
        card.appendChild(actions);
        root.appendChild(card);
    }
}
function renderChannelList() {
    const root = document.getElementById('channel-list');
    if (!root)
        return;
    root.innerHTML = '';
    if (!state.channels.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-card compact';
        empty.textContent = '还没有 IM 渠道。';
        root.appendChild(empty);
        return;
    }
    for (const channel of state.channels) {
        const item = document.createElement('div');
        item.className = 'channel-pill';
        item.innerHTML = `
      <span class="status-dot ${channel.status}"></span>
      <span>${escapeHtml(channel.name)}</span>
      <span class="tiny">${escapeHtml(channel.type)}</span>
    `;
        root.appendChild(item);
    }
}
function renderWorkspaceSettings() {
    const workspace = currentWorkspace();
    const badge = document.getElementById('workspace-badge');
    const nameInput = document.getElementById('workspace-name-input');
    const modelInput = document.getElementById('workspace-model-input');
    const sandboxSelect = document.getElementById('workspace-sandbox-select');
    const approvalSelect = document.getElementById('workspace-approval-select');
    const saveButton = document.getElementById('save-workspace-settings-btn');
    if (badge) {
        badge.textContent = workspace
            ? `${workspace.name} · ${workspace.model} · ${workspace.sandbox} / ${workspace.approvalPolicy}`
            : '未选择工作区';
    }
    if (!nameInput || !modelInput || !sandboxSelect || !approvalSelect || !saveButton) {
        return;
    }
    if (!workspace) {
        nameInput.value = '';
        modelInput.value = 'gpt-5.1-codex';
        sandboxSelect.value = 'danger-full-access';
        approvalSelect.value = 'never';
        nameInput.disabled = true;
        modelInput.disabled = true;
        sandboxSelect.disabled = true;
        approvalSelect.disabled = true;
        saveButton.disabled = true;
        return;
    }
    nameInput.disabled = false;
    modelInput.disabled = false;
    sandboxSelect.disabled = false;
    approvalSelect.disabled = false;
    saveButton.disabled = false;
    nameInput.value = workspace.name || '';
    ensureSelectOption(modelInput, workspace.model || '');
    modelInput.value = workspace.model || 'gpt-5.1-codex';
    sandboxSelect.value = workspace.sandbox || 'danger-full-access';
    approvalSelect.value = workspace.approvalPolicy || 'never';
}
function renderSchedulePane() {
    const list = document.getElementById('schedule-list');
    const titleInput = document.getElementById('schedule-title-input');
    const cronInput = document.getElementById('schedule-cron-input');
    const policyInput = document.getElementById('schedule-missed-policy-input');
    const promptInput = document.getElementById('schedule-prompt-input');
    const saveButton = document.getElementById('save-schedule-btn');
    if (!list || !titleInput || !cronInput || !policyInput || !promptInput || !saveButton)
        return;
    const conversation = state.currentConversation;
    titleInput.disabled = !conversation;
    cronInput.disabled = !conversation;
    policyInput.disabled = !conversation;
    promptInput.disabled = !conversation;
    saveButton.disabled = !conversation;
    list.innerHTML = '';
    if (!conversation) {
        const empty = document.createElement('div');
        empty.className = 'empty-card compact';
        empty.textContent = '先选择一个会话，再为它创建定时任务。';
        list.appendChild(empty);
        return;
    }
    if (!state.scheduledTasks.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-card compact';
        empty.textContent = '当前会话还没有定时任务。';
        list.appendChild(empty);
        return;
    }
    for (const task of state.scheduledTasks) {
        const item = document.createElement('div');
        item.className = 'activity-card';
        item.innerHTML = `
      <div class="activity-top">
        <strong>${escapeHtml(task.title)}</strong>
        <span class="tiny">${escapeHtml(task.status)}</span>
      </div>
      <div class="tiny">Cron：${escapeHtml(task.cron)}</div>
      <div class="tiny">漏跑策略：${escapeHtml(task.missedRunPolicy || 'run_once')}</div>
      <div class="tiny">下一次：${escapeHtml(formatTime(task.nextRunAt))}</div>
      <div class="tiny">上一次：${escapeHtml(formatTime(task.lastRunAt))}</div>
      <div class="tiny">执行中：${task.activeRunId ? '是' : '否'}</div>
      <pre>${escapeHtml(task.prompt)}</pre>
      ${task.lastError ? `<div class="tiny" style="color:#b42318;">${escapeHtml(task.lastError)}</div>` : ''}
    `;
        const actions = document.createElement('div');
        actions.className = 'inline-actions';
        const toggleButton = document.createElement('button');
        toggleButton.type = 'button';
        toggleButton.className = 'secondary-button';
        toggleButton.textContent = task.status === 'enabled' ? '停用' : '启用';
        toggleButton.onclick = async () => {
            const ok = await runTask(async () => await request(`/api/tasks/${task.id}`, {
                method: 'PATCH',
                body: JSON.stringify({
                    status: task.status === 'enabled' ? 'disabled' : 'enabled',
                }),
            }), task.status === 'enabled' ? '已停用定时任务' : '已启用定时任务');
            if (!ok)
                return;
            await loadScheduledTasks();
        };
        const runNowButton = document.createElement('button');
        runNowButton.type = 'button';
        runNowButton.textContent = '立即执行';
        runNowButton.onclick = async () => {
            const ok = await runTask(async () => await request(`/api/tasks/${task.id}/run`, {
                method: 'POST',
                body: JSON.stringify({}),
            }), '已触发定时任务');
            if (!ok)
                return;
            await loadScheduledTasks();
        };
        const removeButton = document.createElement('button');
        removeButton.type = 'button';
        removeButton.className = 'danger-button';
        removeButton.textContent = '删除';
        removeButton.onclick = async () => {
            if (!window.confirm(`删除定时任务“${task.title}”？`))
                return;
            const ok = await runTask(async () => await request(`/api/tasks/${task.id}`, { method: 'DELETE' }), '已删除定时任务');
            if (!ok)
                return;
            await loadScheduledTasks();
        };
        actions.appendChild(toggleButton);
        actions.appendChild(runNowButton);
        actions.appendChild(removeButton);
        item.appendChild(actions);
        list.appendChild(item);
    }
}
function renderConversation() {
    const workspace = currentWorkspace();
    const conversation = state.currentConversation;
    const title = document.getElementById('chat-title');
    const meta = document.getElementById('chat-meta');
    const messages = document.getElementById('messages');
    const activity = document.getElementById('activity-list');
    const toolbar = document.getElementById('message-history-toolbar');
    if (title) {
        title.textContent = conversation?.title || (workspace ? '选择会话继续对话' : '先创建工作区');
    }
    if (meta) {
        meta.textContent = conversation
            ? `${conversation.status} · ${conversation.threadId || '下一条消息会创建线程'}${conversation.queuedMessageCount ? ` · 排队中 ${conversation.queuedMessageCount}` : ''}`
            : (workspace ? '当前工作区下还没有会话' : '工作区、会话和 IM 配置都在这里收口');
    }
    if (!messages || !activity || !toolbar)
        return;
    toolbar.innerHTML = '';
    messages.innerHTML = '';
    activity.innerHTML = '';
    if (!conversation) {
        const empty = document.createElement('div');
        empty.className = 'chat-empty';
        empty.innerHTML = `
      <div class="chat-empty-title">${workspace ? '还没有打开的会话' : '先创建一个工作区'}</div>
      <div class="chat-empty-copy">${workspace ? '从左侧新建或选择一个会话，再开始提问。' : '工作区代表一组共享的模型、权限和执行上下文。'}</div>
    `;
        messages.appendChild(empty);
        renderSchedulePane();
        return;
    }
    if (conversation.hasMoreMessages && conversation.oldestLoadedMessageAt) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'secondary-button';
        button.textContent = `加载更早消息（已加载 ${conversation.messages.length}/${conversation.totalMessageCount}）`;
        button.onclick = async () => {
            const older = await runTask(async () => await request(`/api/conversations/${conversation.id}?limit=${DEFAULT_MESSAGE_WINDOW}&before=${encodeURIComponent(conversation.oldestLoadedMessageAt)}`), '');
            if (!older)
                return;
            state.currentConversation = mergeConversationSnapshot(state.currentConversation, older);
            renderConversation();
        };
        toolbar.appendChild(button);
    }
    for (const message of conversation.messages) {
        const div = document.createElement('div');
        div.className = `message ${message.role}`;
        div.innerHTML = `
      <div class="role">${escapeHtml(message.role)}</div>
      <pre>${escapeHtml(message.text)}</pre>
    `;
        messages.appendChild(div);
    }
    if (conversation.queuedMessages?.length) {
        const queueCard = document.createElement('div');
        queueCard.className = 'queue-card';
        queueCard.innerHTML = `
      <div class="queue-card-top">
        <strong>待处理消息队列</strong>
        <span class="tiny">${conversation.queuedMessageCount} 条</span>
      </div>
      <div class="queue-card-copy">这些消息会在当前 turn 完成后按顺序继续处理。</div>
    `;
        const list = document.createElement('div');
        list.className = 'queue-list';
        for (const queued of conversation.queuedMessages) {
            const item = document.createElement('div');
            item.className = 'queue-item';
            item.innerHTML = `
        <div class="queue-item-top">
          <span class="tiny">排队消息</span>
          <span class="tiny">${escapeHtml(formatTime(queued.createdAt))}</span>
        </div>
        <pre>${escapeHtml(queued.text)}</pre>
      `;
            list.appendChild(item);
        }
        queueCard.appendChild(list);
        messages.appendChild(queueCard);
    }
    if (conversation.draftAssistantText) {
        const div = document.createElement('div');
        div.className = 'message assistant draft';
        div.innerHTML = `
      <div class="role">assistant · draft</div>
      <pre>${escapeHtml(conversation.draftAssistantText)}</pre>
    `;
        messages.appendChild(div);
    }
    if (!conversation.messages.length && !conversation.draftAssistantText) {
        const empty = document.createElement('div');
        empty.className = 'chat-empty compact';
        empty.innerHTML = `
      <div class="chat-empty-title">这个会话还没有内容</div>
      <div class="chat-empty-copy">直接在下方输入，Agent 会沿用当前工作区配置启动。</div>
    `;
        messages.appendChild(empty);
    }
    for (const item of [...conversation.activities].reverse()) {
        const div = document.createElement('div');
        div.className = 'activity-card';
        div.innerHTML = `
      <div class="activity-top">
        <strong>${escapeHtml(item.kind)}</strong>
        <span class="tiny">${escapeHtml(item.status)}</span>
      </div>
      <div>${escapeHtml(item.title)}</div>
      <pre>${escapeHtml(item.detail || '')}</pre>
    `;
        activity.appendChild(div);
    }
    if (!conversation.activities.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-card compact';
        empty.textContent = '这轮还没有活动记录。';
        activity.appendChild(empty);
    }
    messages.scrollTop = messages.scrollHeight;
    renderSchedulePane();
}
async function loadWorkspaces() {
    const data = await request('/api/workspaces');
    state.workspaces = data.data;
    if (!state.currentWorkspaceId || !state.workspaces.some((item) => item.id === state.currentWorkspaceId)) {
        state.currentWorkspaceId = state.workspaces[0]?.id || null;
    }
    renderWorkspaceList();
    renderWorkspaceSettings();
}
async function loadConversations(rebindSelected = false) {
    if (!state.currentWorkspaceId) {
        state.conversations = [];
        state.currentConversationId = null;
        state.currentConversation = null;
        state.scheduledTasks = [];
        renderConversationList();
        renderConversation();
        return;
    }
    const data = await request(`/api/workspaces/${state.currentWorkspaceId}/conversations`);
    state.conversations = data.data;
    if (!state.conversations.some((item) => item.id === state.currentConversationId)) {
        state.currentConversationId = state.conversations[0]?.id || null;
    }
    renderConversationList();
    if (state.currentConversationId) {
        if (rebindSelected || !state.currentConversation || state.currentConversation.id !== state.currentConversationId) {
            await selectConversation(state.currentConversationId, rebindSelected);
        }
        else {
            renderConversationList();
            renderConversation();
        }
    }
    else {
        state.currentConversation = null;
        state.scheduledTasks = [];
        state.eventSource?.close();
        state.eventSource = null;
        renderConversation();
    }
}
async function loadChannels() {
    const data = await request('/api/im/channels');
    state.channels = data.data;
    renderChannelList();
}
async function loadScheduledTasks() {
    if (!state.currentConversationId) {
        state.scheduledTasks = [];
        renderSchedulePane();
        return;
    }
    const data = await request(`/api/conversations/${state.currentConversationId}/tasks`);
    state.scheduledTasks = data.data;
    renderSchedulePane();
}
async function selectConversation(conversationId, rebindEvents = true) {
    state.currentConversationId = conversationId;
    state.currentConversation = await request(`/api/conversations/${conversationId}?limit=${DEFAULT_MESSAGE_WINDOW}`);
    await loadScheduledTasks();
    if (rebindEvents) {
        bindConversationEvents();
    }
    renderConversationList();
    renderConversation();
}
function bindConversationEvents() {
    state.eventSource?.close();
    if (!state.currentConversationId)
        return;
    state.eventSource = new EventSource(`/api/conversations/${state.currentConversationId}/events`);
    state.eventSource.onmessage = (event) => {
        const payload = JSON.parse(event.data);
        if (payload.conversation) {
            state.currentConversation = mergeConversationSnapshot(state.currentConversation, payload.conversation);
            renderConversation();
            loadConversations(false).catch((error) => {
                showToast(error instanceof Error ? error.message : String(error), 'error');
            });
            loadScheduledTasks().catch((error) => {
                showToast(error instanceof Error ? error.message : String(error), 'error');
            });
        }
    };
}
function bindEvents() {
    document.getElementById('show-new-workspace-btn')?.addEventListener('click', () => {
        state.newWorkspaceFormOpen = !state.newWorkspaceFormOpen;
        renderNewWorkspaceForm();
    });
    document.getElementById('cancel-new-workspace-btn')?.addEventListener('click', () => {
        state.newWorkspaceFormOpen = false;
        renderNewWorkspaceForm();
        const input = document.getElementById('new-workspace-name-input');
        if (input)
            input.value = '';
    });
    document.getElementById('new-workspace-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = document.getElementById('new-workspace-name-input');
        if (!input || !input.value.trim())
            return;
        const workspace = await runTask(async () => await request('/api/workspaces', {
            method: 'POST',
            body: JSON.stringify({ name: input.value.trim() }),
        }), `已创建工作区“${input.value.trim()}”`);
        if (!workspace)
            return;
        input.value = '';
        state.newWorkspaceFormOpen = false;
        renderNewWorkspaceForm();
        state.currentWorkspaceId = workspace.id;
        await loadWorkspaces();
        await loadConversations(true);
        renderWorkspaceList();
        renderWorkspaceSettings();
    });
    document.getElementById('workspace-settings-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!state.currentWorkspaceId)
            return;
        const nameInput = document.getElementById('workspace-name-input');
        const modelInput = document.getElementById('workspace-model-input');
        const sandboxSelect = document.getElementById('workspace-sandbox-select');
        const approvalSelect = document.getElementById('workspace-approval-select');
        if (!nameInput || !modelInput || !sandboxSelect || !approvalSelect)
            return;
        const result = await runTask(async () => await request(`/api/workspaces/${state.currentWorkspaceId}`, {
            method: 'PATCH',
            body: JSON.stringify({
                name: nameInput.value.trim() || 'New Workspace',
                model: modelInput.value,
                sandbox: sandboxSelect.value,
                approvalPolicy: approvalSelect.value,
            }),
        }), '');
        if (!result)
            return;
        await loadWorkspaces();
        await loadConversations(true);
        showToast(`工作区设置已保存，已重置 ${result.resetConversationCount || 0} 个非运行中会话的线程。`, 'success');
    });
    document.getElementById('new-conversation-btn')?.addEventListener('click', async () => {
        if (!state.currentWorkspaceId) {
            showToast('请先创建或选择工作区。', 'error');
            return;
        }
        const conversation = await runTask(async () => await request(`/api/workspaces/${state.currentWorkspaceId}/conversations`, {
            method: 'POST',
            body: JSON.stringify({}),
        }), '已创建新会话');
        if (!conversation)
            return;
        await loadConversations(true);
        if (conversation.id) {
            await selectConversation(conversation.id);
        }
    });
    document.getElementById('send-btn')?.addEventListener('click', async () => {
        const input = document.getElementById('prompt-input');
        if (!state.currentConversationId || !input || !input.value.trim())
            return;
        const text = input.value;
        input.value = '';
        const ok = await runTask(async () => await request(`/api/conversations/${state.currentConversationId}/messages`, {
            method: 'POST',
            body: JSON.stringify({ text }),
        }), '');
        if (!ok) {
            input.value = text;
        }
    });
    document.getElementById('interrupt-btn')?.addEventListener('click', async () => {
        if (!state.currentConversationId)
            return;
        await runTask(async () => await request(`/api/conversations/${state.currentConversationId}/interrupt`, {
            method: 'POST',
            body: JSON.stringify({}),
        }), '已发送中断请求');
    });
    document.getElementById('toggle-settings-btn')?.addEventListener('click', () => {
        setInspectorTab('settings');
    });
    document.getElementById('schedule-form')?.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (!state.currentConversationId || !state.currentWorkspaceId) {
            showToast('请先选择会话。', 'error');
            return;
        }
        const titleInput = document.getElementById('schedule-title-input');
        const cronInput = document.getElementById('schedule-cron-input');
        const policyInput = document.getElementById('schedule-missed-policy-input');
        const promptInput = document.getElementById('schedule-prompt-input');
        const titleField = titleInput;
        if (!titleField || !cronInput || !policyInput || !promptInput)
            return;
        const ok = await runTask(async () => await request(`/api/conversations/${state.currentConversationId}/tasks`, {
            method: 'POST',
            body: JSON.stringify({
                title: titleField.value.trim() || '定时任务',
                cron: cronInput.value.trim(),
                missedRunPolicy: policyInput.value,
                prompt: promptInput.value.trim(),
            }),
        }), '已创建定时任务');
        if (!ok)
            return;
        titleField.value = '';
        cronInput.value = '';
        policyInput.value = 'run_once';
        promptInput.value = '';
        await loadScheduledTasks();
    });
    for (const tab of Array.from(document.querySelectorAll('.inspector-tab'))) {
        tab.addEventListener('click', () => {
            setInspectorTab(tab.getAttribute('data-tab') || 'settings');
        });
    }
}
bindEvents();
renderNewWorkspaceForm();
const launchState = readLaunchState();
if (launchState.workspaceId) {
    state.currentWorkspaceId = launchState.workspaceId;
}
if (launchState.conversationId) {
    state.currentConversationId = launchState.conversationId;
}
setInspectorTab(launchState.tab || state.inspectorTab);
await loadWorkspaces();
await loadConversations(true);
await loadChannels();
await loadScheduledTasks();
renderConversation();
export {};
