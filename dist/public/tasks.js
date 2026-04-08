const state = {
    workspaces: [],
    conversationsById: new Map(),
    tasks: [],
    taskRuns: [],
    latestTaskRuns: new Map(),
    workspaceFilter: '',
    issueFilter: '',
    currentTaskId: '',
    taskRunStatusFilter: '',
    taskRunConversationFilter: '',
    currentTaskRunId: '',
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
    toast.textContent = String(message || '');
    region.innerHTML = '';
    region.appendChild(toast);
    window.setTimeout(() => {
        region.innerHTML = '';
    }, 2800);
}
function workspaceNameById(workspaceId) {
    return state.workspaces.find((item) => item.id === workspaceId)?.name || workspaceId || '未知工作区';
}
function conversationById(conversationId) {
    return state.conversationsById.get(conversationId) || null;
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
async function loadWorkspaces() {
    const data = await request('/api/workspaces');
    state.workspaces = data.data;
    const conversations = await Promise.all(state.workspaces.map(async (workspace) => {
        const payload = await request(`/api/workspaces/${workspace.id}/conversations`);
        return payload.data;
    }));
    state.conversationsById = new Map(conversations.flat().map((item) => [item.id, item]));
}
async function loadTasks() {
    const query = state.workspaceFilter ? `?workspaceId=${encodeURIComponent(state.workspaceFilter)}` : '';
    const data = await request(`/api/tasks${query}`);
    state.tasks = data.data;
}
async function loadTaskRuns() {
    if (!state.currentTaskId) {
        state.taskRuns = [];
        return;
    }
    const data = await request(`/api/tasks/${state.currentTaskId}/runs?limit=20`);
    state.taskRuns = data.data;
}
async function loadLatestTaskRuns() {
    const snapshots = await Promise.all(state.tasks.map(async (task) => {
        const data = await request(`/api/tasks/${task.id}/runs?limit=1`);
        return [task.id, data.data[0] || null];
    }));
    state.latestTaskRuns = new Map(snapshots);
}
function renderSummary() {
    const taskCount = document.getElementById('summary-task-count');
    const enabledCount = document.getElementById('summary-enabled-count');
    const workspaceCount = document.getElementById('summary-workspace-count');
    const runningCount = document.getElementById('summary-running-count');
    const pendingCount = document.getElementById('summary-pending-count');
    const latestFailedTask = document.getElementById('summary-latest-failed-task');
    const latestFailedTime = document.getElementById('summary-latest-failed-time');
    const latestRuns = Array.from(state.latestTaskRuns.entries())
        .map(([taskId, run]) => ({ task: state.tasks.find((item) => item.id === taskId) || null, run }))
        .filter((item) => item.run);
    const pendingRuns = latestRuns.filter((item) => item.run.conversationStatus === 'pending');
    const failedRuns = latestRuns
        .filter((item) => item.run.status === 'failed' || item.run.conversationStatus === 'failed')
        .sort((left, right) => {
        const leftTime = left.run.conversationCompletedAt || left.run.finishedAt || left.run.startedAt || '';
        const rightTime = right.run.conversationCompletedAt || right.run.finishedAt || right.run.startedAt || '';
        return rightTime.localeCompare(leftTime);
    });
    const latestFailed = failedRuns[0] || null;
    if (taskCount)
        taskCount.textContent = String(state.tasks.length);
    if (enabledCount)
        enabledCount.textContent = String(state.tasks.filter((item) => item.status === 'enabled').length);
    if (workspaceCount)
        workspaceCount.textContent = String(new Set(state.tasks.map((item) => item.workspaceId)).size);
    if (runningCount)
        runningCount.textContent = String(state.tasks.filter((item) => Boolean(item.activeRunId)).length);
    if (pendingCount)
        pendingCount.textContent = String(pendingRuns.length);
    if (latestFailedTask)
        latestFailedTask.textContent = latestFailed?.task?.title || '-';
    if (latestFailedTime)
        latestFailedTime.textContent = latestFailed
            ? `最近失败：${formatTime(latestFailed.run.conversationCompletedAt || latestFailed.run.finishedAt || latestFailed.run.startedAt)}`
            : '暂无失败记录';
}
function renderFilter() {
    const select = document.getElementById('tasks-workspace-filter');
    const issueFilter = document.getElementById('tasks-issue-filter');
    if (!select || !issueFilter)
        return;
    select.innerHTML = '';
    const allOption = document.createElement('option');
    allOption.value = '';
    allOption.textContent = '全部工作区';
    select.appendChild(allOption);
    for (const workspace of state.workspaces) {
        const option = document.createElement('option');
        option.value = workspace.id;
        option.textContent = workspace.name;
        select.appendChild(option);
    }
    select.value = state.workspaceFilter;
    issueFilter.value = state.issueFilter;
}
function latestRunForTask(taskId) {
    return state.latestTaskRuns.get(taskId) || null;
}
function taskHasIssue(task) {
    const run = latestRunForTask(task.id);
    return Boolean(task.lastError ||
        task.activeRunId ||
        run?.status === 'failed' ||
        run?.conversationStatus === 'failed' ||
        run?.conversationStatus === 'pending');
}
function filteredTasks() {
    if (state.issueFilter !== 'issues') {
        return state.tasks;
    }
    return state.tasks.filter((task) => taskHasIssue(task));
}
function renderEditForm() {
    const select = document.getElementById('task-edit-select');
    const titleInput = document.getElementById('task-edit-title');
    const cronInput = document.getElementById('task-edit-cron');
    const policyInput = document.getElementById('task-edit-policy');
    const promptInput = document.getElementById('task-edit-prompt');
    const statusInput = document.getElementById('task-edit-status');
    if (!select || !titleInput || !cronInput || !policyInput || !promptInput || !statusInput)
        return;
    select.innerHTML = '';
    for (const task of state.tasks) {
        const option = document.createElement('option');
        option.value = task.id;
        option.textContent = `${task.title} · ${workspaceNameById(task.workspaceId)}`;
        select.appendChild(option);
    }
    if (!state.currentTaskId || !state.tasks.some((item) => item.id === state.currentTaskId)) {
        state.currentTaskId = state.tasks[0]?.id || '';
    }
    select.value = state.currentTaskId;
    const task = state.tasks.find((item) => item.id === state.currentTaskId);
    titleInput.disabled = !task;
    cronInput.disabled = !task;
    policyInput.disabled = !task;
    promptInput.disabled = !task;
    statusInput.disabled = !task;
    if (!task) {
        titleInput.value = '';
        cronInput.value = '';
        policyInput.value = 'run_once';
        promptInput.value = '';
        statusInput.value = 'enabled';
        return;
    }
    titleInput.value = task.title || '';
    cronInput.value = task.cron || '';
    policyInput.value = task.missedRunPolicy || 'run_once';
    promptInput.value = task.prompt || '';
    statusInput.value = task.status || 'enabled';
}
function filteredTaskRuns() {
    return state.taskRuns.filter((run) => {
        if (state.taskRunStatusFilter && run.status !== state.taskRunStatusFilter) {
            return false;
        }
        if (state.taskRunConversationFilter && (run.conversationStatus || 'pending') !== state.taskRunConversationFilter) {
            return false;
        }
        return true;
    });
}
function renderRunFilters() {
    const statusFilter = document.getElementById('task-runs-status-filter');
    const conversationFilter = document.getElementById('task-runs-conversation-filter');
    if (statusFilter)
        statusFilter.value = state.taskRunStatusFilter;
    if (conversationFilter)
        conversationFilter.value = state.taskRunConversationFilter;
}
function renderRunDetail() {
    const root = document.getElementById('task-run-detail');
    if (!root)
        return;
    const run = state.taskRuns.find((item) => item.id === state.currentTaskRunId) || null;
    const task = state.tasks.find((item) => item.id === state.currentTaskId) || null;
    if (!run) {
        root.className = 'empty-card compact';
        root.innerHTML = '先从上面的执行记录里选一条。';
        return;
    }
    root.className = 'activity-card';
    root.innerHTML = `
    <div class="activity-top">
      <strong>${escapeHtml(run.status)}</strong>
      <span class="tiny">${escapeHtml(run.triggerSource)}</span>
    </div>
    <div class="tiny">任务运行 ID：${escapeHtml(run.id)}</div>
    <div class="tiny">Conversation：${escapeHtml(conversationById(run.conversationId)?.title || run.conversationId)}</div>
    <div class="tiny">消息 ID：${escapeHtml(run.sourceMessageId || '暂无')}</div>
    <div class="tiny">Turn ID：${escapeHtml(run.turnId || '暂无')}</div>
    <div class="tiny">投递结果：${escapeHtml(run.status)}</div>
    <div class="tiny">会话结果：${escapeHtml(run.conversationStatus || 'pending')}</div>
    <div class="tiny">计划触发：${escapeHtml(formatTime(run.scheduledFor))}</div>
    <div class="tiny">开始时间：${escapeHtml(formatTime(run.startedAt))}</div>
    <div class="tiny">投递完成：${escapeHtml(formatTime(run.finishedAt))}</div>
    <div class="tiny">会话结束：${escapeHtml(formatTime(run.conversationCompletedAt))}</div>
    ${run.detail ? `<pre>${escapeHtml(run.detail)}</pre>` : ''}
    ${run.error ? `<div class="robot-error">${escapeHtml(run.error)}</div>` : ''}
    ${run.conversationError ? `<div class="robot-error">${escapeHtml(run.conversationError)}</div>` : ''}
  `;
    if (task?.workspaceId) {
        const actions = document.createElement('div');
        actions.className = 'inline-actions robot-actions';
        const jumpLink = document.createElement('a');
        jumpLink.className = 'button-link secondary-button';
        jumpLink.href = `/?workspaceId=${encodeURIComponent(task.workspaceId)}&conversationId=${encodeURIComponent(run.conversationId)}&tab=schedules`;
        jumpLink.textContent = '打开对应会话';
        actions.appendChild(jumpLink);
        root.appendChild(actions);
    }
}
function renderRunHistory() {
    const root = document.getElementById('task-runs-list');
    if (!root)
        return;
    root.innerHTML = '';
    if (!state.currentTaskId) {
        root.innerHTML = '<div class="empty-card compact">先选择一个任务，再看执行记录。</div>';
        return;
    }
    if (!state.taskRuns.length) {
        root.innerHTML = '<div class="empty-card compact">这个任务还没有执行记录。</div>';
        state.currentTaskRunId = '';
        renderRunDetail();
        return;
    }
    const runs = filteredTaskRuns();
    if (!runs.length) {
        root.innerHTML = '<div class="empty-card compact">当前筛选条件下没有执行记录。</div>';
        state.currentTaskRunId = '';
        renderRunDetail();
        return;
    }
    if (!state.currentTaskRunId || !runs.some((item) => item.id === state.currentTaskRunId)) {
        state.currentTaskRunId = runs[0]?.id || '';
    }
    for (const run of runs) {
        const item = document.createElement('div');
        item.className = `activity-card ${run.id === state.currentTaskRunId ? 'selected-run' : ''}`;
        item.innerHTML = `
      <div class="activity-top">
        <strong>${escapeHtml(run.status)}</strong>
        <span class="tiny">${escapeHtml(run.triggerSource)}</span>
      </div>
      <div class="tiny">投递结果：${escapeHtml(run.status)}</div>
      <div class="tiny">会话结果：${escapeHtml(run.conversationStatus || 'pending')}</div>
      <div class="tiny">计划触发：${escapeHtml(formatTime(run.scheduledFor))}</div>
      <div class="tiny">开始时间：${escapeHtml(formatTime(run.startedAt))}</div>
      <div class="tiny">结束时间：${escapeHtml(formatTime(run.finishedAt))}</div>
      <div class="tiny">会话结束：${escapeHtml(formatTime(run.conversationCompletedAt))}</div>
      ${run.detail ? `<div class="tiny">${escapeHtml(run.detail)}</div>` : ''}
      ${run.error ? `<div class="robot-error">${escapeHtml(run.error)}</div>` : ''}
      ${run.conversationError ? `<div class="robot-error">${escapeHtml(run.conversationError)}</div>` : ''}
    `;
        item.role = 'button';
        item.tabIndex = 0;
        item.onclick = () => {
            state.currentTaskRunId = run.id;
            renderRunHistory();
        };
        item.onkeydown = (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                state.currentTaskRunId = run.id;
                renderRunHistory();
            }
        };
        root.appendChild(item);
    }
    renderRunDetail();
}
function renderTasks() {
    const root = document.getElementById('tasks-list');
    if (!root)
        return;
    root.innerHTML = '';
    const tasks = filteredTasks();
    if (!tasks.length) {
        root.innerHTML = `
      <div class="empty-card admin-empty">
        <div class="chat-empty-title">${state.issueFilter === 'issues' ? '当前没有异常任务' : '还没有定时任务'}</div>
        <div class="chat-empty-copy">${state.issueFilter === 'issues' ? '所有任务当前都处于正常状态。' : '先回到会话页，在具体 conversation 里创建定时任务。'}</div>
      </div>
    `;
        return;
    }
    for (const task of tasks) {
        const conversation = conversationById(task.conversationId);
        const latestRun = latestRunForTask(task.id);
        const card = document.createElement('article');
        card.className = 'robot-card';
        card.innerHTML = `
      <div class="robot-card-top">
        <div>
          <div class="robot-name">${escapeHtml(task.title)}</div>
          <div class="robot-meta">${escapeHtml(workspaceNameById(task.workspaceId))} · ${escapeHtml(conversation?.title || task.conversationId)}</div>
        </div>
        <div class="status-badge ${task.status === 'enabled' ? 'running' : 'stopped'}">
          <span class="status-dot ${task.status === 'enabled' ? 'running' : 'stopped'}"></span>
          ${escapeHtml(task.status)}
        </div>
      </div>
      <div class="robot-facts">
        <div class="fact-pill">Cron：${escapeHtml(task.cron)}</div>
        <div class="fact-pill">漏跑：${escapeHtml(task.missedRunPolicy || 'run_once')}</div>
        <div class="fact-pill">下一次：${escapeHtml(formatTime(task.nextRunAt))}</div>
        <div class="fact-pill">上一次：${escapeHtml(formatTime(task.lastRunAt))}</div>
        <div class="fact-pill">运行锁：${task.activeRunId ? '持有中' : '空闲'}</div>
      </div>
      ${taskHasIssue(task) ? `
        <div class="robot-diagnostic">
          <div class="robot-diagnostic-title">当前需要关注</div>
          <div class="robot-copy">
            ${escapeHtml(task.lastError
            ? `任务配置或最近一次调度报错：${task.lastError}`
            : task.activeRunId
                ? '任务当前仍在运行中。'
                : latestRun?.conversationStatus === 'pending'
                    ? '最近一次已投递，但会话尚未结束。'
                    : '最近一次运行失败，请查看执行记录详情。')}
          </div>
        </div>
      ` : ''}
      <pre>${escapeHtml(task.prompt)}</pre>
      ${task.lastError ? `<div class="robot-error">${escapeHtml(task.lastError)}</div>` : ''}
    `;
        const actions = document.createElement('div');
        actions.className = 'inline-actions robot-actions';
        const toggleButton = document.createElement('button');
        toggleButton.textContent = task.status === 'enabled' ? '停用' : '启用';
        toggleButton.className = 'secondary-button';
        toggleButton.onclick = async () => {
            try {
                await request(`/api/tasks/${task.id}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                        status: task.status === 'enabled' ? 'disabled' : 'enabled',
                    }),
                });
                showToast(task.status === 'enabled' ? '已停用定时任务' : '已启用定时任务', 'success');
                await refresh();
            }
            catch (error) {
                showToast(error instanceof Error ? error.message : String(error), 'error');
            }
        };
        const runNowButton = document.createElement('button');
        runNowButton.textContent = '立即执行';
        runNowButton.onclick = async () => {
            try {
                await request(`/api/tasks/${task.id}/run`, {
                    method: 'POST',
                    body: JSON.stringify({}),
                });
                showToast('已触发定时任务', 'success');
                await refresh();
            }
            catch (error) {
                showToast(error instanceof Error ? error.message : String(error), 'error');
            }
        };
        const removeButton = document.createElement('button');
        removeButton.textContent = '删除';
        removeButton.className = 'danger-button';
        removeButton.onclick = async () => {
            if (!window.confirm(`删除定时任务“${task.title}”？`))
                return;
            try {
                await request(`/api/tasks/${task.id}`, { method: 'DELETE' });
                showToast('已删除定时任务', 'success');
                await refresh();
            }
            catch (error) {
                showToast(error instanceof Error ? error.message : String(error), 'error');
            }
        };
        const editButton = document.createElement('button');
        editButton.textContent = '编辑';
        editButton.className = 'secondary-button';
        editButton.onclick = async () => {
            state.currentTaskId = task.id;
            renderEditForm();
            await loadTaskRuns();
            renderRunHistory();
            document.getElementById('task-edit-select')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        };
        actions.appendChild(editButton);
        actions.appendChild(toggleButton);
        actions.appendChild(runNowButton);
        actions.appendChild(removeButton);
        card.appendChild(actions);
        root.appendChild(card);
    }
}
async function refresh() {
    await loadWorkspaces();
    await loadTasks();
    await loadLatestTaskRuns();
    renderSummary();
    renderFilter();
    renderTasks();
    renderEditForm();
    renderRunFilters();
    await loadTaskRuns();
    renderRunHistory();
}
document.getElementById('tasks-workspace-filter')?.addEventListener('change', async (event) => {
    state.workspaceFilter = event.target.value;
    await refresh();
});
document.getElementById('tasks-issue-filter')?.addEventListener('change', async (event) => {
    state.issueFilter = event.target.value;
    renderFilter();
    renderTasks();
});
document.getElementById('task-edit-select')?.addEventListener('change', async (event) => {
    state.currentTaskId = event.target.value;
    state.currentTaskRunId = '';
    renderEditForm();
    await loadTaskRuns();
    renderRunHistory();
});
document.getElementById('task-runs-status-filter')?.addEventListener('change', (event) => {
    state.taskRunStatusFilter = event.target.value;
    renderRunHistory();
});
document.getElementById('task-runs-conversation-filter')?.addEventListener('change', (event) => {
    state.taskRunConversationFilter = event.target.value;
    renderRunHistory();
});
document.getElementById('task-edit-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!state.currentTaskId) {
        showToast('没有可编辑的任务', 'error');
        return;
    }
    const titleInput = document.getElementById('task-edit-title');
    const cronInput = document.getElementById('task-edit-cron');
    const policyInput = document.getElementById('task-edit-policy');
    const promptInput = document.getElementById('task-edit-prompt');
    const statusInput = document.getElementById('task-edit-status');
    if (!titleInput || !cronInput || !policyInput || !promptInput || !statusInput)
        return;
    try {
        await request(`/api/tasks/${state.currentTaskId}`, {
            method: 'PATCH',
            body: JSON.stringify({
                title: titleInput.value.trim(),
                cron: cronInput.value.trim(),
                missedRunPolicy: policyInput.value,
                prompt: promptInput.value.trim(),
                status: statusInput.value,
            }),
        });
        showToast('任务配置已保存', 'success');
        await refresh();
    }
    catch (error) {
        showToast(error instanceof Error ? error.message : String(error), 'error');
    }
});
await refresh();
export {};
