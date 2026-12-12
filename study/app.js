'use strict';

(() => {
  const SUBJECT_LABELS = Object.freeze({ ds: 'DS', co: 'CO', os: 'OS', cn: 'CN' });
  const subjectName = (subject = {}) => SUBJECT_LABELS[subject.id || subject.subject_id] || subject.name || subject.subject_name || '';
  const $ = (id) => document.getElementById(id);
  const escape = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));
  const icon = (name, extraClass = '') => `<svg class="icon ${extraClass}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const cloneAssignments = () => state.assignments.map((assignment) => ({ ...assignment }));
  let library = [];
  let retiredTasks = new Map();
  let catalogIndex = null;
  let stateIndex = null;
  const preparedCatalogues = new WeakMap();
  let state = null;
  let dirty = false;
  let changeVersion = 0;
  let saveTimer = null;
  let searchTimer = null;
  let savePromise = null;
  let actionBusy = false;
  let errorRetry = null;
  let toastTimer = null;
  let toastAction = null;
  let subjectDraft = null;
  let historyDate = null;
  let historyRecord = null;
  let historyRequest = 0;
  let historyFacetRequest = 0;
  let historyQuery = null;
  let loadRequest = 0;
  let installPrompt = null;
  let completionDraft = null;
  let planEditing = null;
  let chapterDraft = null;
  let chapterSubjectId = null;
  let sectionDraft = null;
  let subjectEditing = null;
  let planDeleteDraft = null;
  let backupRestoreDraft = null;
  let planCatalogue = null;
  let planOptionsSource = null;
  const planPages = new Map();
  const planChapterFilters = new Map();
  const planFoldState = new Map();
  const planSectionFolds = new Map();
  const planOpenNotes = new Set();
  const PLAN_PAGE_SIZE = 12;
  const PLAN_EDITOR_FORMS = ['plan-form', 'plan-chapter-form', 'plan-phase-form', 'plan-subject-form'];
  let planEditBaseline = null;
  let planDraggedTask = null;
  let cloudAccount = null;
  let cloudRefreshRevision = 0;
  let refreshing = false;
  let accountChanging = false;
  let accountReloading = false;
  const dialogOpeners = new Map();
  const expandedSubjects = new Set();
  const expandedDailyChapters = new Set();
  const expandedDailySections = new Set();
  const openDailyNotes = new Set();
  const expandedDailyCompleted = new Set();
  const studyPhaseKey = (subjectId, phase) => JSON.stringify([subjectId, phase]);
  const recordStore = () => cloudAccount?.store || window.StudyStore;

  class ApiError extends Error {
    constructor(message, status) {
      super(message);
      this.name = 'ApiError';
      this.status = status;
    }
  }

  async function api(path, options = {}) {
    if (!window.StudyStore) throw new ApiError('记录模块没有载入，请刷新页面后重试。', 0);
    return recordStore().request(path, options);
  }

  function normaliseState(value) {
    if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value.date) || !Array.isArray(value.assignments)) {
      throw new Error('学习记录的格式不正确，请重新载入。');
    }
    return { ...value, history: Array.isArray(value.history) ? value.history : [], completed_ids: Array.isArray(value.completed_ids) ? value.completed_ids : [], library_completed_ids: Array.isArray(value.library_completed_ids) ? value.library_completed_ids : [], library_reopened_ids: Array.isArray(value.library_reopened_ids) ? value.library_reopened_ids : [], task_modes: value.task_modes || {}, subject_phases: value.subject_phases || {}, plan_tasks: Array.isArray(value.plan_tasks) ? value.plan_tasks : [], task_progress: value.task_progress || {}, assignments: value.assignments.map((assignment) => ({ ...assignment, done: Boolean(assignment.done) })) };
  }

  function dateParts(date) {
    const [year, month, day] = date.split('-').map(Number);
    return { year, month, day, value: new Date(year, month - 1, day) };
  }

  function readableDate(date) {
    const { year, month, day } = dateParts(date);
    return `${year}.${String(month).padStart(2, '0')}.${String(day).padStart(2, '0')}`;
  }

  class CatalogueIndex {
    constructor(subjects, retired) {
      this.source = subjects;
      this.retired = retired;
      this.subjects = new Map(subjects.map(subject => [subject.id, subject]));
      this.tasks = new Map();
      this.chapters = new Map();
      this.identities = new Map();
      this.groups = new Map();
      this.searchText = new WeakMap();
      for (const subject of subjects) for (const chapter of subject.chapters) {
        this.chapters.set(chapter.id, chapter);
        for (const task of chapter.tasks) {
          this.tasks.set(task.id, { task, subject, chapter });
          const identity = task.estimate_group || task.id;
          this.identities.set(task.id, identity);
          if (!this.groups.has(identity)) this.groups.set(identity, []);
          this.groups.get(identity).push(task.id);
        }
      }
    }

    text(item, fields) {
      if (!this.searchText.has(item)) this.searchText.set(item, fields.map((field) => String(item[field] || '').toLocaleLowerCase()).join('\n'));
      return this.searchText.get(item);
    }

    get plan() {
      if (!this.planTasks) {
        this.planTasks = new Map(window.StudyStore.plan.entries({ subjects: this.source }).map(entry => [entry.task_id, entry]));
      }
      return this.planTasks;
    }
  }

  function catalogue() {
    if (!catalogIndex || catalogIndex.source !== library || catalogIndex.retired !== retiredTasks) catalogIndex = new CatalogueIndex(library, retiredTasks);
    return catalogIndex;
  }

  function applyCatalogue(source) {
    if (!Array.isArray(source?.subjects)) throw new Error('章节任务库的格式不正确。');
    if (!preparedCatalogues.has(source)) {
      const subjects = source.subjects.map(subject => window.StudyModels.createSubject(subject));
      const retired = new Map((source.metadata?.retired_tasks || []).map(task => [task.id, task]));
      preparedCatalogues.set(source, { subjects, retired });
    }
    const prepared = preparedCatalogues.get(source);
    planCatalogue = source;
    library = prepared.subjects;
    retiredTasks = prepared.retired;
  }

  class StateIndex {
    constructor(source) {
      this.source = source;
      this.version = changeVersion;
      this.assignments = source.assignments;
      this.completedSource = source.completed_ids;
      this.markedSource = source.library_completed_ids;
      this.reopenedSource = source.library_reopened_ids;
      this.byId = new Map();
      this.bySubject = new Map();
      for (const task of source.assignments) {
        this.byId.set(task.task_id, task);
        if (!this.bySubject.has(task.subject_id)) this.bySubject.set(task.subject_id, []);
        this.bySubject.get(task.subject_id).push(task);
      }
      this.completed = new Set(source.completed_ids);
      this.marked = new Set(source.library_completed_ids);
      this.reopened = new Set(source.library_reopened_ids);
      this.modeOf = taskMode;
      this.subjectProgress = new Map();
    }

    matches(source) {
      return this.source === source && this.version === changeVersion && this.assignments === source.assignments && this.completedSource === source.completed_ids && this.markedSource === source.library_completed_ids && this.reopenedSource === source.library_reopened_ids;
    }
  }

  function currentIndex() {
    if (!stateIndex || !stateIndex.matches(state)) stateIndex = new StateIndex(state);
    return stateIndex;
  }

  function subjectAssignments(id, assignments = state?.assignments || []) {
    return state && assignments === state.assignments ? currentIndex().bySubject.get(id) || [] : assignments.filter((assignment) => assignment.subject_id === id);
  }

  function chapterLine(assignment, className, fullContext = false) {
    const definition = catalogue().tasks.get(assignment.task_id || assignment.id);
    const section = assignment.section_name || (fullContext ? definition?.subject.learningInfo(assignment).section_name : canonicalTask(assignment)?.section_name) || '';
    const chapter = assignment.chapter_title || catalogue().chapters.get(assignment.chapter_id)?.title || (fullContext ? definition?.chapter.title : '') || '';
    const chapterTitle = String(fullContext ? [...new Set([chapter, section].filter(Boolean))].join(' · ') : section || chapter).trim();
    if (!chapterTitle || String(assignment.title || '').includes(chapterTitle)) return '';
    return `<span class="${className}">${escape(chapterTitle)}</span>`;
  }

  function canonicalTask(task) {
    const id = task.task_id || task.id;
    const entry = catalogue().tasks.get(id);
    if (entry && (!task.subject_id || task.subject_id === entry.subject.id)) return entry.task;
    return retiredTasks.get(id) || null;
  }

  function actualSummary(tasks) {
    return window.StudyTime.summarizeActual(tasks);
  }

  function formattedTime(minutes) {
    return window.StudyTime?.formatMinutes(minutes) || `${minutes}分钟`;
  }

  function actualSummaryText(tasks) {
    const summary = actualSummary(tasks);
    if (!summary.actualKnown && summary.actualUnknown) return `实际用时待补记 · ${summary.actualUnknown}项未记录`;
    return `实际 ${formattedTime(summary.actualMinutes || 0)}${summary.actualUnknown ? ` · 另${summary.actualUnknown}项未记录` : ''}`;
  }

  function completionKey(task) {
    return task.estimate_group || canonicalTask(task)?.estimate_group || task.task_id;
  }

  function expandedCompletionTasks(tasks, mode = 'complete') {
    const keys = new Set(tasks.map(completionKey));
    return state.assignments.filter(task => keys.has(completionKey(task)) && (mode !== 'edit' || task.done) && (mode !== 'batch' || batchCheckinEligible(task)));
  }

  function completionInitial(rows, multi) {
    return window.StudyModels.defaultActualInput(rows.map(task => ({ ...task, estimated_minutes: Object.hasOwn(task, 'estimated_minutes') ? task.estimated_minutes : canonicalTask(task)?.estimated_minutes })), { useRecorded: !multi });
  }

  function openCompletion(taskIds, mode = 'complete') {
    if (!state || actionBusy) return;
    const requested = state.assignments.filter(task => taskIds.includes(task.task_id) && (mode === 'batch' ? batchCheckinEligible(task) : mode === 'status' || (taskMode(task) === 'multi-day' ? !new LearningTask(task).completed : mode === 'edit' ? task.done : !task.done)));
    if (!requested.length) return;
    const tasks = expandedCompletionTasks(requested, mode);
    const groups = new Map();
    tasks.forEach((task) => {
      const key = completionKey(task);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(task);
    });
    const entries = [...groups.values()].map(rows => ({ taskIds: rows.map(task => task.task_id), rows, multi: taskMode(rows[0]) === 'multi-day', statusOnly: mode === 'status' }));
    completionDraft = { date: state.date, version: changeVersion, mode, entries };
    $('completion-title').textContent = mode === 'batch' ? `批量打卡 · ${tasks.length} 项任务` : mode === 'status' ? '多日任务打卡记录' : entries.some(entry => entry.multi) ? '记录本次学习片段' : mode === 'edit' ? '记录实际用时' : '完成任务，记下实际用时';
    $('completion-description').textContent = mode === 'batch' ? '仅打卡今日清单中未打卡的任务，已有记录不会覆盖。多日任务需勾选“标记完成”才结束整项任务。' : entries.some(entry => entry.multi) ? '多日任务每次用时累加到当天；只有勾选“标记完成”才结束整项任务。' : mode === 'edit' ? '可修改已记录的实际用时。' : '填写本次实际用时后保存打卡。';
    $('completion-fields').innerHTML = entries.map(({ rows, multi, statusOnly }, index) => {
      const task = rows[0];
      const initial = completionInitial(rows, multi);
      const subjects = [...new Set(rows.map((item) => subjectName(item) || subjectName(library.find((subject) => subject.id === item.subject_id) || {})))].filter(Boolean);
      const segments = window.StudyModels.segmentsOf(task);
      const history = multi && segments.length ? `<p class="segment-summary">今日已记录 ${segments.length} 段 · 累计 ${escape(formattedTime(task.actual_minutes))}</p><ol class="segment-list">${segments.map((minutes, i) => `<li>第${i + 1}段 · ${escape(formattedTime(minutes))}</li>`).join('')}</ol><button type="button" class="text-button undo-segment" data-undo-segment="${escape(task.task_id)}">撤销最后一段</button>` : '';
      const finish = multi ? `<label class="finish-multiday"><input type="checkbox" data-completion-finish="${index}" ${new LearningTask(task).completed ? 'checked' : ''}><span><strong>标记完成</strong><small>勾选后结束整项多日任务；未勾选可继续分段打卡。</small></span></label>` : '';
      const input = statusOnly ? '' : `<label class="completion-input-label" for="actual-minutes-${index}">${multi ? '本次实际用时' : '实际用时'}<span class="completion-input-row"><input id="actual-minutes-${index}" data-completion-index="${index}" type="number" min="0" max="525600" step="any" inputmode="decimal" required placeholder="填写实际分钟" value="${initial}" aria-describedby="completion-help completion-error"><span>分钟</span></span></label>`;
      return `<section class="completion-entry ${multi ? 'is-multiday' : ''}"><div class="completion-entry-copy"><h3>${escape(task.title)}</h3><p>${escape(subjects.join(' · '))}${rows.length > 1 ? ` · ${rows.length} 个共享条目，只计一次` : ''}</p>${history}</div>${input}${finish}</section>`;
    }).join('');
    $('completion-error').hidden = true;
    $('save-completion').textContent = mode === 'status' ? '保存完成状态' : mode === 'edit' ? '保存实际用时' : '保存本次打卡';
    openDialog('completion-dialog');
    [...$('completion-fields').querySelectorAll('input[data-completion-index]')].forEach((input, index) => {
      const entry = entries[Number(input.dataset.completionIndex)];
      const rows = entry.rows;
      const initial = completionInitial(rows, entry.multi);
      input.defaultValue = initial;
      input.value = initial;
    });
    const firstInput = $('completion-fields').querySelector('input');
    firstInput?.focus({ preventScroll: true });
    firstInput?.select();
  }

  async function saveCompletion() {
    if (!completionDraft || !state || actionBusy) return;
    const draft = completionDraft;
    if (draft.date !== state.date || draft.version !== changeVersion || draft.entries.some((entry) => entry.taskIds.some((id) => !state.assignments.some((task) => task.task_id === id)))) {
      closeDialog('completion-dialog');
      showToast('今日清单已更新，请重新选择任务记录实际用时。');
      return;
    }
    const inputs = [...$('completion-fields').querySelectorAll('input[data-completion-index]')];
    const values = inputs.map(input => ({ input, index: Number(input.dataset.completionIndex), raw: input.value.trim(), minutes: Number(input.value) }));
    const invalid = values.find(({ input, raw, minutes }) => raw === '' || input.validity?.badInput || !Number.isFinite(minutes) || minutes < 0 || minutes > 525600);
    if (invalid || values.length !== draft.entries.filter(entry => !entry.statusOnly).length) {
      $('completion-error').textContent = '请为每项任务填写 0 至 525600 的实际分钟数，支持小数；没有耗时可填 0。';
      $('completion-error').hidden = false;
      invalid?.input.focus();
      return;
    }
    try {
      draft.entries.forEach((entry, index) => {
        if (entry.multi && !entry.statusOnly) {
          const minutes = values.find(value => value.index === index).minutes;
          entry.rows.forEach(row => window.StudyModels.appendSegment(row, minutes));
        }
      });
    } catch (error) { $('completion-error').textContent = error.message; $('completion-error').hidden = false; return; }
    draft.entries.forEach((entry, index) => {
      const task = state.assignments.find(item => item.task_id === entry.taskIds[0]);
      const model = new LearningTask(task);
      if (!entry.statusOnly) model.recordCheckin(values.find(value => value.index === index).minutes, draft.mode === 'batch' ? entry.taskIds : null);
      if (entry.multi) {
        const finish = $('completion-fields').querySelector(`[data-completion-finish="${index}"]`).checked;
        if (finish !== model.completed) model.setCompleted(finish);
      }
    });
    const count = draft.entries.reduce((sum, entry) => sum + entry.taskIds.length, 0);
    const focusId = draft.entries[0].taskIds[0];
    closeDialog('completion-dialog');
    changed();
    [...document.querySelectorAll('#daily-tbody input[data-task]')].find((input) => input.dataset.task === focusId)?.focus({ preventScroll: true });
    try {
      await flushAutosave();
      renderDay();
      showToast(draft.mode === 'status' ? '多日任务完成状态已保存，已记录用时保留。' : draft.mode === 'edit' ? '实际用时已保存。' : `${count} 项任务已打卡，实际用时已保存。`, null, 4500);
    } catch {
      showToast('本次打卡尚未保存，请查看页面提示后重试。', null, 6500);
    }
  }

  function undoCompletion(tasks) {
    tasks.forEach((task) => new LearningTask(task).undoCheckin());
    changed();
  }

  function setStatus(status, message) {
    $('save-status').dataset.status = status;
    $('save-status-text').textContent = message;
  }

  function showError(message, retry = null) {
    $('error-text').textContent = message;
    $('error-banner').hidden = false;
    $('retry-button').hidden = !retry;
    errorRetry = retry;
  }

  function clearError() {
    $('error-banner').hidden = true;
    errorRetry = null;
  }

  function showToast(message, action = null, timeout = 5000) {
    window.clearTimeout(toastTimer);
    const openModal = document.querySelector('dialog[open]');
    (openModal || document.body).append($('toast'));
    $('toast').classList.toggle('toast-in-dialog', Boolean(openModal));
    $('toast-message').textContent = message;
    $('toast-action').hidden = !action;
    toastAction = action;
    $('toast').hidden = false;
    if (timeout) toastTimer = window.setTimeout(() => { $('toast').hidden = true; }, timeout);
  }

  function updateControls() {
    const unavailable = !state || actionBusy;
    $('history-button').disabled = unavailable;
    $('data-button').disabled = unavailable;
    $('plan-button').disabled = unavailable;
    const editing = !$('plan-editor-panel').hidden;
    $('new-plan-subject').disabled = unavailable || editing;
    $('new-plan-task').disabled = unavailable || editing || !planTaskTarget();
    $('plan-fields').disabled = actionBusy;
    $('plan-chapter-fields').disabled = actionBusy;
    $('plan-phase-fields').disabled = actionBusy;
    $('plan-subject-fields').disabled = actionBusy;
    $('confirm-plan-delete').disabled = unavailable;
    $('confirm-backup-restore').disabled = unavailable;
    $('manage-plan-button').disabled = unavailable;
    $('export-button').disabled = unavailable;
    $('export-history-button').disabled = actionBusy || !historyRecord;
    $('save-completion').disabled = unavailable;
    document.querySelectorAll('#completion-fields input').forEach((input) => { input.disabled = unavailable; });
    document.querySelectorAll('#daily-tbody button, #daily-tbody input').forEach((element) => { element.disabled = unavailable; });
    $('task-sheet').setAttribute('aria-busy', String(unavailable));
  }

  class LearningNode {
    constructor(data) {
      this.data = data;
      this.id = data.task_id || data.id;
    }
  }

  class LearningTask extends LearningNode {
    get taskIds() {
      const index = catalogue();
      const identity = index.identities.get(this.id);
      return identity ? index.groups.get(identity) : [this.id];
    }

    get mode() {
      return state.task_modes[this.id] || this.data.task_mode || currentIndex().byId.get(this.id)?.task_mode || canonicalTask(this.data)?.task_mode || 'single-day';
    }

    get completed() {
      return window.StudyModels.taskCompleted(this.taskIds, this.mode, currentIndex());
    }

    setCompleted(completed) {
      if (this.mode !== 'multi-day') return false;
      const marked = new Set(state.library_completed_ids);
      const reopened = new Set(state.library_reopened_ids);
      this.taskIds.forEach((id) => {
        if (completed) { marked.add(id); reopened.delete(id); }
        else { marked.delete(id); reopened.add(id); }
      });
      state.library_completed_ids = [...marked];
      state.library_reopened_ids = [...reopened];
      return completed;
    }

    toggleCompleted() {
      return this.setCompleted(!this.completed);
    }

    setMode(mode) {
      if (!['single-day', 'multi-day'].includes(mode)) return;
      const ids = new Set(this.taskIds);
      ids.forEach((id) => { state.task_modes[id] = mode; });
      state.assignments.filter((task) => ids.has(task.task_id)).forEach((task) => { task.task_mode = mode; });
    }

    recordCheckin(minutes, taskIds = null) {
      const index = currentIndex();
      const rows = this.taskIds.filter(id => !taskIds || taskIds.includes(id)).map(id => index.byId.get(id)).filter(Boolean);
      const updates = rows.map(task => this.mode === 'multi-day' ? window.StudyModels.appendSegment(task, minutes) : { done: true, actual_minutes: minutes, ...(task.checkin_segments ? { checkin_segments: [minutes] } : {}) });
      rows.forEach((task, index) => Object.assign(task, updates[index]));
      if (this.mode !== 'multi-day') state.library_reopened_ids = state.library_reopened_ids.filter(id => !this.taskIds.includes(id));
    }

    undoCheckin() {
      const index = currentIndex();
      const reopen = this.mode === 'multi-day' && this.completed;
      this.taskIds.forEach((id) => { const task = index.byId.get(id); if (task) { task.done = false; task.actual_minutes = null; if (task.checkin_segments) task.checkin_segments = []; } });
      if (reopen) this.setCompleted(false);
    }

    undoLastCheckin() {
      if (this.mode !== 'multi-day') return;
      const wasCompleted = this.completed;
      this.taskIds.forEach(id => {
        const task = currentIndex().byId.get(id);
        if (!task) return;
        const segments = window.StudyModels.segmentsOf(task);
        segments.pop();
        Object.assign(task, { checkin_segments: segments, done: segments.length > 0, actual_minutes: segments.length ? window.StudyModels.sumSegments(segments) : null });
      });
      if (wasCompleted) this.setCompleted(false);
    }
  }

  class LearningGroup extends LearningNode {
    constructor(data, children) {
      super(data);
      this.children = children;
    }

    get completed() {
      return this.children.length > 0 && this.children.every(child => child.completed);
    }

    partition(children = this.children) {
      return children.reduce((groups, child) => {
        groups[child.completed ? 'completed' : 'pending'].push(child);
        return groups;
      }, { pending: [], completed: [] });
    }

    renderGroups(renderItems, { key = this.id, open = false, title = '已完成' } = {}) {
      const groups = this.partition();
      return (groups.pending.length ? renderItems(groups.pending) : '') +
        (groups.completed.length ? LearningGroup.renderFold(key, groups.completed.length, renderItems(groups.completed), open, title) : '');
    }

    static renderFold(key, count, content, open = false, title = '已完成') {
      return `<details class="completed-group" data-completed-group="${escape(key)}" ${open ? 'open' : ''}><summary><span>${escape(title)}</span><span class="completed-group-count">${count}</span>${icon('chevron')}</summary><div class="completed-group-content">${content}</div></details>`;
    }
  }

  class LearningChapter extends LearningGroup {
    constructor(chapter, tasks = chapter.tasks) {
      super(chapter, tasks.map(task => new LearningTask(task)));
    }
  }

  function taskMode(task) {
    return new LearningTask(task).mode;
  }

  function taskModeControl(task) {
    const id = task.task_id || task.id;
    const mode = taskMode(task);
    return `<label class="task-mode-control"><span>任务类别</span><select data-task-mode="${escape(id)}" aria-label="任务类别：${escape(task.title)}"><option value="single-day" ${mode === 'single-day' ? 'selected' : ''}>单日任务</option><option value="multi-day" ${mode === 'multi-day' ? 'selected' : ''}>多日任务</option></select></label>`;
  }

  class TaskCardView {
    constructor(task, options = {}) {
      this.task = task;
      this.options = options;
      this.model = new LearningTask(task);
    }

    get id() { return this.model.id; }
    get mode() { return this.model.mode; }
    get completed() { return this.model.completed; }
    get variant() { return 'task'; }
    get timeTask() { return this.options.assignment || this.task; }
    get subject() {
      return catalogue().subjects.get(this.task.subject_id) || catalogue().tasks.get(this.id)?.subject;
    }
    get learningInfo() {
      if (this.cachedLearningInfo) return this.cachedLearningInfo;
      return this.cachedLearningInfo = this.subject?.learningInfo?.(this.task) || window.StudyModels.learningInfo(this.task);
    }
    get presentation() {
      if (this.cachedPresentation) return this.cachedPresentation;
      const remarks = /〔原图/.test(this.task.remarks || '') ? canonicalTask(this.task)?.remarks || this.task.remarks : this.task.remarks;
      return this.cachedPresentation = new window.StudyModels.TaskPresentation({ ...this.task, ...this.learningInfo, remarks }, null, { showLearningInfo: this.subject?.supportsLearningInfo || undefined });
    }

    get notes() {
      if (!this.subject?.supportsLearningInfo) return this.presentation.remarks ? [this.presentation.remarks] : [];
      const chapter = catalogue().chapters.get(this.task.chapter_id) || catalogue().tasks.get(this.id)?.chapter;
      return this.subject.taskNotes({ ...this.task, remarks: this.presentation.remarks }, chapter, { inherit: this.variant !== 'history' });
    }

    status() {
      const tags = [this.mode === 'multi-day' ? '<span class="card-status is-multi">持续学习</span>' : '<span class="card-status">待学习</span>'];
      if (this.completed) tags.push('<span class="card-status is-done">已完成</span>');
      else if (this.timeTask.done) tags.push('<span class="card-status is-today">今日已打卡</span>');
      if (this.completed && this.mode !== 'multi-day') tags.shift();
      if (this.mode === 'multi-day' && this.variant === 'daily') tags.push(`<span class="card-progress">累计打卡 ${state.task_progress[this.id]?.checkins || 0} 天</span>`);
      if (this.options.compact && this.mode !== 'multi-day' && !this.completed && !this.timeTask.done) return '';
      return `<div class="card-status-row">${tags.join('')}</div>`;
    }

    title() {
      const chapter = this.options.chapter ? chapterLine(this.task, 'card-eyebrow', this.options.fullContext) : '';
      return `<span class="card-titleblock">${chapter}<span class="card-title">${escape(this.presentation.title)}</span></span>`;
    }

    heading() { return `<div class="card-heading">${this.title()}</div>`; }

    content() {
      const presentation = this.presentation;
      const detailText = presentation.detail;
      const detail = detailText ? `<p class="card-detail">${escape(detailText)}</p>` : '';
      const metadata = presentation.metadata.filter(([label]) => label === '任务类型' || label === '任务量').map(([label, value]) => `${label}：${value}`);
      const tags = learningTagsMarkup(this.subject, [{ ...this.task, ...this.learningInfo, done: this.timeTask.done, actual_minutes: this.timeTask.actual_minutes }]) + (metadata.length ? `<div class="card-metadata">${metadata.map((text) => `<span>${escape(text)}</span>`).join('')}</div>` : '');
      const remarks = this.options.grouped && !this.options.showGroupedNotes && !this.subject?.supportsLearningInfo ? [] : this.notes;
      const notes = remarks.length ? `<details class="card-notes" ${this.options.exporting ? 'open' : ''}><summary>学习备注${icon('chevron')}</summary>${remarks.map(note => `<p>${escape(note)}</p>`).join('')}</details>` : '';
      return detail || tags || notes ? `<div class="card-content">${detail}${tags}${notes}</div>` : '';
    }

    controls() { return ''; }
    footer() { const controls = this.controls(); return controls ? `<div class="card-footer">${controls}</div>` : ''; }

    exportSnapshot() {
      const progress = state.task_progress[this.id];
      return {
        ...this.task,
        ...this.learningInfo,
        remarks: /〔原图/.test(this.task.remarks || '') ? canonicalTask(this.task)?.remarks || this.task.remarks : this.task.remarks,
        task_mode: this.mode,
        overall_completed: this.completed,
        checkin_days: progress?.checkins || 0,
        total_actual_minutes: progress?.actual_minutes || 0,
        export_context: this.variant,
      };
    }

    render() {
      const tag = this.variant === 'daily' ? 'li' : 'article';
      const classes = ['study-card', `${this.variant}-card`, this.options.compact ? 'is-compact' : '', this.completed ? 'is-finished' : '', this.options.selected ? 'is-selected' : '', this.timeTask.done ? 'is-checked-in' : ''].filter(Boolean).join(' ');
      return `<${tag} class="${classes}" data-card-key="${this.variant}:${escape(this.id)}" data-finished="${this.completed}">${this.status()}${this.heading()}${this.content()}${this.footer()}</${tag}>`;
    }
  }

  class DailyTaskCardView extends TaskCardView {
    get variant() { return 'daily'; }

    heading() {
      const task = this.task;
      return `<div class="card-heading"><label class="card-selection"><input id="daily-task-${escape(this.id)}" type="checkbox" data-task="${escape(this.id)}" ${task.done ? 'checked' : ''} aria-label="${escape(task.title)}，${task.done ? '今日已打卡' : '今日未打卡'}">${this.title()}</label></div>`;
    }

    controls() {
      const label = this.mode === 'multi-day' ? this.completed ? '查看打卡' : this.task.done ? '继续打卡' : '打卡' : this.task.done ? '已打卡' : '打卡';
      return `<div class="card-controls"><button type="button" class="card-checkin-button" data-action="record-actual" data-task="${escape(this.id)}" aria-label="${escape(label)}：${escape(this.task.title)}">${icon('check')}<span class="card-checkin-label">${label}</span></button>${canonicalTask(this.task) ? taskModeControl(this.task) : ''}<button type="button" class="card-remove" data-action="remove" data-task="${escape(this.id)}" aria-label="从今日清单移除：${escape(this.task.title)}" title="移除今日任务">${icon('close')}</button></div>`;
    }
  }

  class LibraryTaskCardView extends TaskCardView {
    get variant() { return 'library'; }

    heading() {
      return `<div class="card-heading"><label class="card-selection"><input type="checkbox" data-library-task="${escape(this.id)}" ${this.options.selected ? 'checked' : ''} aria-label="选择今日任务：${escape(this.task.title)}">${this.title()}</label></div>`;
    }

    controls() {
      return `<div class="card-controls">${taskModeControl(this.task)}</div>`;
    }
  }

  class HistoryTaskCardView extends TaskCardView {
    get variant() { return 'history'; }
    get mode() { return this.task.task_mode || canonicalTask(this.task)?.task_mode || 'single-day'; }
    get completed() { return Boolean(this.task.done); }

    exportSnapshot() {
      return {
        ...super.exportSnapshot(),
        overall_completed: this.mode === 'multi-day' ? Boolean(this.task.overall_completed) : Boolean(this.task.done),
        checkin_days: this.task.done ? 1 : 0,
        total_actual_minutes: this.task.done ? this.task.actual_minutes || 0 : 0,
        export_context: 'history',
      };
    }

    status() {
      const duration = this.task.done ? `<span class="card-status">${Number.isFinite(this.task.actual_minutes) ? escape(formattedTime(this.task.actual_minutes)) : '用时待补记'}</span>` : '';
      return `<div class="card-status-row"><span class="card-status ${this.task.done ? 'is-done' : ''}">${this.task.done ? '当日已打卡' : '当日未打卡'}</span><span class="card-status">${this.mode === 'multi-day' ? '多日任务' : '单日任务'}</span>${duration}</div>`;
    }

  }

  class CardMotion {
    static patch(container, html) {
      if ((container.tagName !== 'TBODY' && container.id !== 'daily-tbody') || !document.createElement) { container.innerHTML = html; return; }
      CardMotion.rowMarkup ||= new WeakMap();
      const incoming = document.createElement(container.tagName === 'TBODY' ? 'tbody' : 'div');
      incoming.innerHTML = html;
      const existing = new Map([...container.children].map((row) => [row.dataset.subjectRow, row]));
      const retained = new Set();
      [...incoming.children].forEach((next, index) => {
        const old = existing.get(next.dataset.subjectRow);
        const markup = next.outerHTML;
        const unchanged = old && (CardMotion.rowMarkup.get(old) || old.outerHTML) === markup;
        const row = unchanged ? old : next;
        if (old && !unchanged) old.replaceWith(row);
        if (container.children[index] !== row) container.insertBefore(row, container.children[index] || null);
        CardMotion.rowMarkup.set(row, markup);
        retained.add(row);
      });
      [...container.children].forEach((row) => { if (!retained.has(row)) row.remove(); });
    }

    static play(card, frames, options) {
      const animation = card.animate(frames, options);
      // Release temporary compositing after motion; resting text uses native rendering.
      animation.onfinish = () => animation.cancel();
      return animation;
    }

    static update(container, html) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const active = document.activeElement;
      const activeCard = container.contains?.(active) ? active?.closest?.('[data-card-key]') : null;
      const focusIndex = activeCard ? [...activeCard.querySelectorAll('button,input,select,summary')].indexOf(active) : -1;
      const noteStates = new Map([...(container.querySelectorAll?.('.card-notes') || [])].map((notes) => [notes.closest('[data-card-key]').dataset.cardKey, CardMotion.folds?.get(notes)?.opening ?? notes.open]));
      const previous = new Map((reduced ? [] : [...(container.querySelectorAll?.('[data-card-key]') || [])].filter(card => !card.closest('[hidden]'))).map((card) => [card.dataset.cardKey, { rect: card.getBoundingClientRect(), finished: card.dataset.finished }]));
      CardMotion.patch(container, html);
      (container.querySelectorAll?.('[data-card-key]') || []).forEach((card) => {
        if (noteStates.has(card.dataset.cardKey)) { const notes = card.querySelector('.card-notes'); if (notes) notes.open = noteStates.get(card.dataset.cardKey); }
        if (activeCard && card.dataset.cardKey === activeCard.dataset.cardKey && focusIndex >= 0) {
          const target = card.querySelectorAll('button,input,select,summary')[focusIndex];
          const fold = card.closest('details');
          (fold && !fold.open ? fold.querySelector('summary') : target)?.focus({ preventScroll: true });
        }
      });
      if (reduced || !previous.size) return;
      let entered = 0;
      const viewportHeight = window.innerHeight || Infinity;
      const measured = [...(container.querySelectorAll?.('[data-card-key]') || [])].filter(card => !card.closest('[hidden]')).map((card) => ({ card, rect: card.getBoundingClientRect() }));
      measured.forEach(({ card, rect }) => {
        if (!card.animate || !rect.height || !rect.width || rect.bottom < -80 || rect.top > viewportHeight + 80 || entered >= 12) return;
        const before = previous.get(card.dataset.cardKey);
        if (!before || !before.rect.height) {
          CardMotion.play(card, [{ opacity: 0, transform: 'translateY(7px)' }, { opacity: 1, transform: 'translateY(0)' }], { duration: 230, delay: Math.min(entered++ * 22, 88), easing: 'cubic-bezier(.22,1,.36,1)', fill: 'backwards' });
        } else {
          const y = Math.round(before.rect.top - rect.top);
          if (Math.abs(y) > 2 && Math.abs(y) < 350) CardMotion.play(card, [{ transform: `translateY(${y}px)` }, { transform: 'translateY(0)' }], { duration: 240, easing: 'cubic-bezier(.22,1,.36,1)' });
          if (before.finished !== card.dataset.finished) CardMotion.play(card, [{ opacity: .65 }, { opacity: 1 }], { duration: 200 });
        }
      });
    }

    static toggleFold(details) {
      if (!details.animate || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return false;
      CardMotion.folds ||= new WeakMap();
      const current = CardMotion.folds.get(details);
      const opening = current ? !current.opening : !details.open;
      const start = details.getBoundingClientRect().height;
      current?.animation.cancel();
      details.open = true;
      details.style.overflow = 'hidden';
      const end = opening ? details.scrollHeight + 2 : details.querySelector('summary').getBoundingClientRect().height + 2;
      const animation = details.animate([{ height: `${start}px` }, { height: `${end}px` }], { duration: 220, easing: 'cubic-bezier(.22,1,.36,1)' });
      CardMotion.folds.set(details, { animation, opening });
      animation.onfinish = () => { details.open = opening; details.style.overflow = ''; CardMotion.folds.delete(details); };
      return true;
    }

    static finishSubject(group) {
      const motion = CardMotion.subjectMotions?.get(group);
      if (!motion) return;
      motion.height.onfinish = null;
      motion.height.cancel();
      motion.fade.cancel();
      motion.wrapper.style.overflow = '';
      motion.wrapper.style.overflowAnchor = '';
      motion.wrapper.removeAttribute('data-animating');
      CardMotion.subjectMotions.delete(group);
      CardMotion.activeSubjects.delete(group);
    }

    static finishSubjects() {
      for (const group of CardMotion.activeSubjects || []) CardMotion.finishSubject(group);
    }

    static switchSubject(group, open, materialize, fitWidth) {
      const wrapper = group.querySelector('.subject-transition');
      const body = group.querySelector('.subject-body');
      const summary = group.querySelector('.subject-stage-summary');
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      // Read the current animated height before canceling, so rapid reversal is continuous.
      const start = !reduced && wrapper.animate ? wrapper.getBoundingClientRect().height : 0;
      CardMotion.finishSubject(group);
      if (open && body.dataset.loaded !== 'true') {
        materialize(body);
        body.dataset.loaded = 'true';
      }
      body.hidden = !open;
      if (summary) summary.hidden = summary.dataset?.keepVisible === 'true' ? false : open;
      fitWidth?.();
      const incoming = open ? body : summary;
      if (reduced || !wrapper.animate || !incoming?.animate || !group.isConnected) return;
      const end = wrapper.getBoundingClientRect().height;
      if (!start && !end) return;
      wrapper.style.overflow = 'hidden';
      wrapper.style.overflowAnchor = 'none';
      wrapper.setAttribute('data-animating', '');
      const options = { duration: 300, easing: 'cubic-bezier(.22,1,.36,1)', fill: 'both' };
      const height = wrapper.animate([{ height: `${start}px` }, { height: `${end}px` }], options);
      const fade = incoming.animate([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'translateY(0)' }], { ...options, duration: 230 });
      CardMotion.subjectMotions ||= new WeakMap();
      CardMotion.activeSubjects ||= new Set();
      CardMotion.subjectMotions.set(group, { wrapper, height, fade });
      CardMotion.activeSubjects.add(group);
      height.onfinish = () => { if (CardMotion.subjectMotions.get(group)?.height === height) CardMotion.finishSubject(group); };
    }
  }

  function libraryTaskCompleted(taskId) {
    return new LearningTask({ task_id: taskId }).completed;
  }

  function currentSubjectStage(subject) {
    const phases = subject.phases || window.StudyModels.createSubject(subject).phases;
    const saved = state?.subject_phases?.[subject.id];
    if (phases.includes(saved) || (saved === '' && subject.chapters.some(chapter => !chapter.phase))) return saved;
    const property = subject.studyStage ?? subject.study_stage;
    return phases.includes(property) ? property : phases[0] || '';
  }

  function currentSubjectProperty(subject) {
    const phases = subject.phases || window.StudyModels.createSubject(subject).phases;
    const saved = state?.subject_phases?.[subject.id];
    if (saved !== undefined && (phases.includes(saved) || saved === '')) return currentSubjectStage(subject);
    return subject.studyStage ?? subject.study_stage ?? currentSubjectStage(subject);
  }

  function subjectProgress(subject, historyProgress, phase = currentSubjectStage(subject)) {
    if (historyProgress) return historyProgress;
    const cache = currentIndex().subjectProgress;
    const key = `${subject.id}:${phase ?? '<auto>'}`;
    if (cache.has(key)) return cache.get(key);
    const model = subject instanceof window.StudyModels.StudySubject ? subject : window.StudyModels.createSubject(subject);
    const progress = model.stageProgress({ phase, exactPhase: true, selectedIds: subjectAssignments(subject.id).map(task => task.task_id), isCompleted: task => new LearningTask(task).completed });
    cache.set(key, progress);
    return progress;
  }

  function learningTagsMarkup(subject, tasks) {
    const model = subject?.learningInfo ? subject : window.StudyModels.createSubject(subject || {id:'',chapters:[]});
    const infos = tasks.map(task => model.learningInfo(task));
    const range = (values, format = String) => {
      const known = values.filter(value => value !== null && value !== undefined);
      if (!known.length) return '未提供';
      const min = Math.min(...known), max = Math.max(...known);
      return min === max ? format(min) : `${format(min)}–${format(max)}`;
    };
    const estimates = new Map();
    for (const task of tasks) {
      const key = task.estimate_group || canonicalTask(task)?.estimate_group || task.task_id || task.id;
      const value = Object.hasOwn(task, 'estimated_minutes') ? task.estimated_minutes : canonicalTask(task)?.estimated_minutes;
      if (!estimates.has(key)) estimates.set(key, null);
      if (Number.isFinite(value) && value >= 0) estimates.set(key, Math.max(estimates.get(key) ?? 0, value));
    }
    const knownTimes = [...estimates.values()].filter(value => value !== null);
    const unknownTimes = estimates.size - knownTimes.length;
    const minutes = knownTimes.reduce((sum, value) => sum + value, 0);
    const labels = [
      `任务时间：${knownTimes.length ? formattedTime(minutes) + (unknownTimes ? `（另 ${unknownTimes} 项未提供）` : '') : '未提供'}`,
    ];
    const keepUnknownMetrics = ['ds', 'co', 'os', 'cn'].includes(model.id);
    const metrics = [
      ['难度', infos.map(info => /^[☆★]{1,5}$/.test(info.difficulty || '') ? info.difficulty.length : null), value => '☆'.repeat(value)],
      ['小题考频', infos.map(info => info.exam_frequency.small)],
      ['大题考频', infos.map(info => info.exam_frequency.large)],
    ];
    for (const [label, values, format] of metrics) {
      if (keepUnknownMetrics || values.some(value => value != null)) labels.push(`${label}：${range(values, format)}`);
    }
    if (tasks.some(task => task.done)) {
      const actual = actualSummary(tasks);
      labels.push(`实际用时：${actual.actualKnown ? formattedTime(actual.actualMinutes || 0) : '待补记'}${actual.actualUnknown && actual.actualKnown ? '（部分待补记）' : ''}`);
    }
    return `<span class="learning-tags">${labels.map(label => `<span>${escape(label)}</span>`).join('')}</span>`;
  }

  function taskCardsMarkup(tasks, CardView = DailyTaskCardView, grouped = false, showGroupedNotes = false, exporting = false, fullContext = false) {
    const tag = CardView === DailyTaskCardView ? 'ul' : 'div';
    return tasks.length ? `<${tag} class="task-list">${tasks.map(task => new CardView(task, { compact: true, chapter: !grouped, grouped, showGroupedNotes, exporting, fullContext }).render()).join('')}</${tag}>` : '';
  }

  function chapterNotesMarkup(notes, key, { plan = false, closed = true } = {}) {
    if (!notes.length) return '';
    return `<details class="${plan ? 'plan-chapter-notes' : 'study-chapter-notes'}" data-notes-key="${escape(key)}" ${closed ? '' : 'open'}><summary>学习备注${icon('chevron')}</summary>${notes.map(note => `<p>${escape(note)}</p>`).join('')}</details>`;
  }

  function rememberChapterNotes(event, openedNotes) {
    const notes = event.target.closest('details[data-notes-key] > summary')?.parentElement;
    if (!notes) return false;
    if (notes.open) openedNotes.delete(notes.dataset.notesKey);
    else openedNotes.add(notes.dataset.notesKey);
    return true;
  }

  function batchCheckinEligible(task) {
    return !task.done && (taskMode(task) !== 'multi-day' || !new LearningTask(task).completed);
  }

  function chapterCheckinButton(tasks, title, exporting, CardView) {
    if (exporting || CardView !== DailyTaskCardView) return '';
    const ids = tasks.filter(batchCheckinEligible).map(task => task.task_id);
    if (!ids.length) return '';
    return `<button type="button" class="chapter-checkin-button" data-action="checkin-group" data-task-ids="${escape(JSON.stringify(ids))}" aria-label="批量打卡：${escape(title)}，${ids.length}项任务" title="只打卡今日清单中未打卡的任务">${icon('check')}<span>打卡 ${ids.length}项</span></button>`;
  }

  class DailyChapterView {
    constructor(subject, chapter, CardView = DailyTaskCardView) {
      this.subject = subject;
      this.chapter = chapter;
      this.CardView = CardView;
      this.subjectKey = CardView === HistoryTaskCardView ? `history:${subject.id}` : subject.id;
    }

    get key() { return studyPhaseKey(this.subjectKey, this.chapter.id || this.chapter.title); }

    render(exporting = false) {
      const { subject, chapter, CardView, key } = this;
      const open = exporting || expandedDailyChapters.has(key);
      let content = '';
      if (open) {
        const groups = new Map();
        for (const task of chapter.tasks) {
          const name = subject.learningInfo(task).section_name || '';
          if (!groups.has(name)) groups.set(name, []);
          groups.get(name).push(task);
        }
        const notes = subject.supportsLearningInfo ? '' : chapterNotesMarkup(subject.chapterNotes({ ...chapter, tasks: [] }), key, { closed: !exporting && !openDailyNotes.has(key) });
        const choose = !exporting && CardView === DailyTaskCardView && subject.chapters.some(item => item.id === chapter.id)
          ? `<button type="button" class="text-button" data-action="choose-chapter" data-subject="${escape(subject.id)}" data-chapter="${escape(chapter.id)}">选择本章任务</button>` : '';
        content = `<div class="daily-chapter-content">${choose}${notes}${[...groups].map(([name, tasks]) => {
          const sectionKey = studyPhaseKey(this.subjectKey, `${chapter.id || chapter.title}::${name || '未分小节'}`);
          const sectionOpen = exporting || expandedDailySections.has(sectionKey);
          return `<details class="daily-subsection-group" data-daily-subsection-key="${escape(sectionKey)}" ${sectionOpen ? 'open' : ''}><summary class="daily-subsection-summary"><span class="chapter-title">${escape(name || '未分小章节')}</span>${chapterCheckinButton(tasks, name || '未分小章节', exporting, CardView)}${learningTagsMarkup(subject, tasks)}${icon('chevron')}</summary>${sectionOpen ? taskCardsMarkup(tasks, CardView, true, true, exporting) : ''}</details>`;
        }).join('')}</div>`;
      }
      return `<details class="daily-chapter-group" data-daily-chapter-key="${escape(key)}" ${open ? 'open' : ''}><summary class="daily-chapter-summary"><span class="chapter-title">${escape(chapter.title)}</span>${chapterCheckinButton(chapter.tasks, chapter.title, exporting, CardView)}${learningTagsMarkup(subject, chapter.tasks)}${icon('chevron')}</summary>${content}</details>`;
    }
  }

  function assignedChapter(subject, task) {
    const chapter = task.chapter_id ? catalogue().chapters.get(task.chapter_id) : catalogue().tasks.get(task.task_id)?.chapter;
    return subject.chapters.includes(chapter) ? chapter : null;
  }

  function dailyPhasesMarkup(subject, tasks, exporting = false, CardView = DailyTaskCardView) {
    const model = subject instanceof window.StudyModels.StudySubject ? subject : window.StudyModels.createSubject(subject);
    const chapters = new Map();
    for (const task of tasks) {
      const definition = assignedChapter(subject, task);
      const chapterId = task.chapter_id || definition?.id || '';
      const title = task.chapter_title || definition?.title || '未分大章节';
      const key = chapterId || title;
      if (!chapters.has(key)) chapters.set(key, { ...definition, id: chapterId, title, tasks: [] });
      chapters.get(key).tasks.push(task);
    }
    const order = new Map(subject.chapters.map((chapter, index) => [chapter.id, index]));
    return `<div class="daily-chapters">${[...chapters.values()].sort((a, b) => (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity)).map(chapter => new DailyChapterView(model, chapter, CardView).render(exporting)).join('')}</div>`;
  }

  function dailySubjectTasksMarkup(subject, tasks, exporting = false) {
    if (!tasks.length) return exporting ? '' : '<p class="subject-empty-state">今日尚未安排任务，点击学科名称添加。</p>';
    const pending = tasks.filter(task => !task.done);
    const completed = tasks.filter(task => task.done);
    const key = studyPhaseKey(state.date, subject.id);
    const open = exporting || expandedDailyCompleted.has(key);
    return (pending.length ? dailyPhasesMarkup(subject, pending, exporting) : '') +
      (completed.length ? LearningGroup.renderFold(key, completed.length, open ? taskCardsMarkup(completed, DailyTaskCardView, false, true, exporting, true) : '', open) : '');
  }

  function stageProgressMarkup(subject, progress) {
    const percent = progress.percent;
    const label = percent === null ? '暂无用时数据' : percent > 0 && percent < 0.1 ? '<0.1%' : `${Math.min(percent < 100 ? 99.9 : 100, Math.round(percent * 10) / 10)}%`;
    const bar = percent === null ? '' : `<div class="subject-stage-track" role="progressbar" aria-label="${escape(subjectName(subject))}阶段进度${progress.unknown ? '（按已知用时）' : ''}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${percent}" aria-valuetext="${escape(label)}"><span style="width:${percent}%"></span></div>`;
    return `<div class="subject-stage-line"><strong class="subject-stage-value">${escape(label)}</strong></div>${bar}`;
  }

  function progressSummary(subject, tasks, progress) {
    if (!tasks.length && !subject.chapters?.length && !subject.phases?.length) return '';
    return `<div class="subject-stage-summary" data-keep-visible="true">${stageProgressMarkup(subject, progress)}${tasks.length ? `<span class="subject-daily-time">今日${escape(actualSummaryText(tasks))}</span>` : ''}</div>`;
  }

  function subjectsForAssignments(assignments) {
    const active = catalogue().subjects;
    if (assignments.every(task => active.has(task.subject_id))) return library;
    const subjects = new Map(library.map(subject => [subject.id, subject]));
    for (const task of assignments) {
      if (!subjects.has(task.subject_id)) subjects.set(task.subject_id, { id: task.subject_id, name: task.subject_name, chapters: [] });
    }
    return [...subjects.values()];
  }

  function subjectGroupsMarkup(assignments, { history = false, stageProgress = null, exporting = false } = {}) {
    if (!library.length && !assignments.length) return '<div class="empty-state"><strong>还没有学科</strong><p>在计划看板中新增学科。</p></div>';
    return subjectsForAssignments(assignments).map((subject) => {
      const tasks = subjectAssignments(subject.id, assignments);
      const allDone = tasks.length && tasks.every(task => task.done);
      const open = exporting ? tasks.length > 0 : !history && expandedSubjects.has(subject.id);
      const taskContent = open ? history ? dailyPhasesMarkup(subject, tasks, exporting, HistoryTaskCardView) : dailySubjectTasksMarkup(subject, tasks, exporting) : '';
      const summary = progressSummary(subject, tasks, subjectProgress(subject, stageProgress?.[subject.id]));
      const name = escape(subjectName(subject));
      const stage = history ? stageProgress?.[subject.id]?.phase ?? currentSubjectProperty(subject) : currentSubjectProperty(subject);
      const title = `<strong class="subject-name" id="subject-name-${escape(subject.id)}">${name}</strong>${stage ? `<span class="subject-property">${escape(stage)}</span>` : ''}`;
      const heading = catalogue().subjects.has(subject.id)
        ? `<button type="button" class="subject-button" data-action="choose" aria-haspopup="dialog" aria-controls="library-dialog" data-subject="${escape(subject.id)}" aria-label="选择${name}的章节任务">${title}</button>`
        : `<span class="subject-button">${title}</span>`;
      const hasPlan = !exporting && (subject.chapters.length || subject.phases?.length);
      return `<section role="listitem" aria-labelledby="subject-name-${escape(subject.id)}" data-subject-row="${escape(subject.id)}" data-record-version="${state.revision}:${changeVersion}" class="subject-group ${tasks.length ? 'has-tasks' : 'is-empty'} ${hasPlan ? 'has-plan-phases' : ''} ${allDone ? 'is-complete' : ''}">
        <div class="subject-heading"><h3>${heading}</h3><button type="button" class="subject-toggle" data-action="toggle-subject" data-subject="${escape(subject.id)}" aria-controls="subject-body-${escape(subject.id)}" aria-expanded="${open}" aria-label="${open ? '收起' : '展开'}${name}任务">${icon('chevron', 'subject-chevron')}</button></div>
        <div class="subject-transition">${summary}<div class="subject-body" id="subject-body-${escape(subject.id)}" data-loaded="${open}" ${open ? '' : 'hidden'}>${taskContent}</div></div>
      </section>`;
    }).join('');
  }

  function toggleSubject(subjectId) {
    if (expandedSubjects.has(subjectId)) expandedSubjects.delete(subjectId);
    else expandedSubjects.add(subjectId);
    const group = [...document.querySelectorAll('[data-subject-row]')].find(row => row.dataset.subjectRow === subjectId);
    if (!group) return;
    const open = expandedSubjects.has(subjectId);
    const button = group.querySelector('.subject-toggle');
    const tasks = subjectAssignments(subjectId);
    const subject = catalogue().subjects.get(subjectId) || { id: subjectId, chapters: [] };
    CardMotion.switchSubject(group, open, body => { body.innerHTML = dailySubjectTasksMarkup(subject, tasks); }, fitJournalWidth);
    button.setAttribute('aria-expanded', String(open));
    button.setAttribute('aria-label', `${open ? '收起' : '展开'}${subjectName(catalogue().subjects.get(subjectId) || subjectAssignments(subjectId)[0])}任务`);
  }

  function fitJournalWidth() {
    const sheet = $('task-sheet');
    const page = sheet.closest?.('.journal-page');
    if (!page) return;
    if (!sheet.querySelector('.card-title, .subject-stage-line')) {
      page.style.removeProperty('--journal-width');
      return;
    }
    const range = document.createRange();
    const widths = [];
    const singleLine = element => {
      range.selectNodeContents(element);
      const fragments = [...range.getClientRects()].filter(rect => rect.width > 0);
      if (!fragments.length || Math.max(...fragments.map(rect => rect.top)) >= Math.min(...fragments.map(rect => rect.bottom))) return 0;
      return Math.max(...fragments.map(rect => rect.right)) - Math.min(...fragments.map(rect => rect.left));
    };

    // Compare visible content with the previous full-width layout before choosing the narrowest fit.
    page.classList.add('fitting-journal', 'measuring-journal');
    const originalWidth = sheet.getBoundingClientRect().width;
    const visible = selector => [...sheet.querySelectorAll(selector)].filter(element => !element.closest('[hidden], details:not([open]) > :not(summary)'));
    for (const element of visible('.card-title, .card-eyebrow, .card-detail')) {
      const width = singleLine(element);
      if (width) widths.push({ element, width });
    }
    for (const element of visible('.card-metadata, .card-status-row, .subject-stage-line')) {
      const items = [...element.children].filter(child => singleLine(child)).map(child => child.getBoundingClientRect());
      if (!items.length) continue;
      const oneRow = items.length === element.children.length && Math.max(...items.map(rect => rect.top)) < Math.min(...items.map(rect => rect.bottom));
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0;
      const width = oneRow ? items.reduce((sum, rect) => sum + rect.width, 0) + gap * (items.length - 1) : Math.max(...items.map(rect => rect.width));
      widths.push({ element, width });
    }
    page.classList.remove('measuring-journal');
    page.style.removeProperty('--journal-width');
    const compactWidth = sheet.getBoundingClientRect().width;
    const extra = Math.max(0, ...widths.map(({ element, width }) => width - element.getBoundingClientRect().width));
    page.style.setProperty('--journal-width', `${Math.min(originalWidth, Math.ceil(compactWidth + extra))}px`);
    page.classList.remove('fitting-journal');
  }

  function renderDay() {
    if (!state) return;
    CardMotion.finishSubjects();
    const { value } = dateParts(state.date);
    $('study-date').textContent = readableDate(state.date);
    $('study-date').dateTime = state.date;
    $('study-weekday').textContent = value.toLocaleDateString('zh-CN', { weekday: 'long' });
    const total = state.assignments.length;
    $('task-total').textContent = `${total} 项`;
    const duration = actualSummary(state.assignments);
    $('actual-time').textContent = !duration.actualKnown && duration.actualUnknown ? '待补记' : formattedTime(duration.actualMinutes || 0);
    CardMotion.update($('daily-tbody'), subjectGroupsMarkup(state.assignments));
    renderDayProgress($, state.assignments);
    fitJournalWidth();
    updateControls();
  }

  function renderDayProgress(find, assignments) {
    const total = assignments.length;
    const completed = assignments.filter(task => task.done).length;
    find('completion-text').textContent = total ? `${completed} / ${total} 项` : '';
    find('completion-text').hidden = !total;
    const progress = total ? completed / total * 100 : 0;
    find('summary-progress-fill').style.width = `${progress}%`;
    find('completion-rate').textContent = `${Math.round(progress)}%`;
    find('summary-progress').setAttribute('aria-valuemax', String(total || 1));
    find('summary-progress').setAttribute('aria-valuenow', String(completed));
    find('summary-progress').setAttribute('aria-valuetext', total ? `已完成 ${completed} / ${total} 项任务` : '今天还未安排任务');
  }

  function imageSurface(record, isCurrent) {
    CardMotion.finishSubjects();
    const surface = document.createElement('div');
    surface.className = 'page-shell export-surface';
    surface.style.width = `${Math.ceil($('task-sheet').getBoundingClientRect().width) + 32}px`;
    surface.append(document.querySelector('.page-heading').cloneNode(true), $('task-sheet').cloneNode(true));
    const emblem = document.createElement('img');
    emblem.className = 'export-emblem';
    emblem.src = new URL('./assets/terabyte-flow.svg', document.baseURI).href;
    emblem.alt = 'Terabyte 标志';
    emblem.width = emblem.height = 76;
    surface.querySelector('.page-heading').append(emblem);
    const find = id => surface.querySelector(`[id="${id}"]`);
    find('task-sheet').setAttribute('aria-busy', 'false');
    find('save-status-text').textContent = '已保存';
    if (!isCurrent) {
      const { value } = dateParts(record.date);
      find('study-date').textContent = readableDate(record.date);
      find('study-date').dateTime = record.date;
      find('study-weekday').textContent = value.toLocaleDateString('zh-CN', { weekday: 'long' });
      const duration = actualSummary(record.assignments);
      find('actual-time').textContent = !duration.actualKnown && duration.actualUnknown ? '待补记' : formattedTime(duration.actualMinutes || 0);
      find('sheet-title').textContent = '当天的任务';
      find('task-total').textContent = `${record.assignments.length} 项`;
      renderDayProgress(find, record.assignments);
    }
    find('daily-tbody').innerHTML = subjectGroupsMarkup(record.assignments, {
      history: !isCurrent, stageProgress: record.subject_stage_progress, exporting: true,
    });
    return surface;
  }

  function changed() {
    dirty = true;
    changeVersion += 1;
    setStatus('saving', '正在保存');
    clearError();
    renderDay();
    window.clearTimeout(saveTimer);
    saveTimer = window.setTimeout(() => { flushAutosave().catch(() => {}); }, 450);
  }

  async function recoverConflict() {
    const { library: freshLibrary, state: freshState } = await api('/api/day');
    const fresh = normaliseState(freshState);
    let backedUp = false;
    if (dirty) {
      // Preserve unsaved work before replacing it with the other window's record.
      // Keep the local definitions and any new remote tasks so both sets of snapshots stay restorable.
      const backup = await recordStore().exportBackup();
      backup.plan_library = window.StudyStore.plan.merge(planCatalogue, backup.plan_library);
      backup.plan_customized = true;
      backup.current = { date: state.date, assignments: cloneAssignments() };
      backup.archives = backup.archives.filter(day => day.date !== state.date);
      for (const key of ['library_completed_ids', 'library_reopened_ids', 'task_modes', 'subject_phases']) backup[key] = structuredClone(state[key]);
      downloadBackup(backup, `未保存修改_${state.date}_${Date.now()}.json`);
      backedUp = true;
    }
    applyCatalogue(freshLibrary);
    state = fresh;
    dirty = false;
    changeVersion += 1;
    closeDialog('library-dialog');
    closeDialog('completion-dialog');
    subjectDraft = null;
    completionDraft = null;
    renderDay();
    if ($('plan-dialog').open) renderPlans();
    setStatus('saved', '已同步最新记录');
    showError(`另一个窗口或设备更新了学习记录。${backedUp ? '未保存修改的备份已开始下载，请保留备份文件。' : ''}页面已载入最新内容，请重新操作。`);
    showToast(backedUp ? '未保存修改已开始下载备份，已载入最新记录。' : '已载入最新记录，请重新操作。');
  }

  async function flushAutosave() {
    window.clearTimeout(saveTimer);
    if (savePromise) {
      await savePromise;
      if (dirty) return flushAutosave();
      return;
    }
    if (!dirty || !state) return;
    const version = changeVersion;
    const snapshot = { date: state.date, revision: state.revision, assignments: cloneAssignments(), library_completed_ids: [...state.library_completed_ids], library_reopened_ids: [...state.library_reopened_ids], task_modes: { ...state.task_modes }, subject_phases: { ...state.subject_phases } };
    setStatus('saving', '正在保存');
    savePromise = (async () => {
      try {
        const saved = normaliseState(await api('/api/state', { method: 'PUT', body: JSON.stringify(snapshot) }));
        if (version === changeVersion) {
          state = saved;
          dirty = false;
        } else {
          state.revision = saved.revision;
          state.history = saved.history;
          state.completed_ids = saved.completed_ids;
        }
        clearError();
        if (!dirty) setStatus('saved', '已自动保存');
      } catch (error) {
        if (error.status === 409) {
          try { await recoverConflict(); }
          catch (recoveryError) {
            setStatus('error', '尚未保存');
            showError(`同步冲突，未保存修改仍保留在页面中：${recoveryError.message}`, () => flushAutosave());
          }
        } else {
          setStatus('error', '尚未保存');
          showError(`自动保存未完成：${error.message}`, () => flushAutosave());
        }
        throw error;
      } finally {
        savePromise = null;
        refreshCloudIfIdle();
      }
    })();
    await savePromise;
    if (dirty) return flushAutosave();
  }

  function openDialog(id, opener = document.activeElement) {
    const dialog = $(id);
    if (dialog.open) return;
    dialogOpeners.set(id, opener);
    $('toast').hidden = true;
    dialog.showModal();
  }

  function closeDialog(id) {
    if ($(id).open) $(id).close();
  }

  function chooseSubject(id, requestedChapter) {
    if (actionBusy || !state) return;
    const subject = library.find((item) => item.id === id);
    if (!subject) return;
    const available = new Set(subject.chapters.flatMap((chapter) => chapter.tasks.map((task) => task.id)));
    const selected = new Set(subjectAssignments(id).filter((assignment) => available.has(assignment.task_id)).map((assignment) => assignment.task_id));
    const phases = [...subject.phases];
    if (subject.chapters.some(chapter => !chapter.phase)) phases.push('');
    const phase = currentSubjectStage(subject);
    subjectDraft = {
      subject, selected, chapterId: requestedChapter || null, query: '', phase, progressPhase: phase,
      chapterFolds: new Map(), sectionFolds: new Map(), openNotes: new Set(),
    };
    $('library-search').value = '';
    $('library-phase').innerHTML = phases.length ? phases.map(value => `<option value="${escape(value)}">${escape(value || '未分阶段')}</option>`).join('') : '<option value="">未分阶段</option>';
    $('library-phase').value = phase;
    renderLibrary();
    openDialog('library-dialog');
    $('library-search').focus({ preventScroll: true });
  }

  function matchesSearch(chapter, task = null) {
    const query = subjectDraft.query.trim().toLocaleLowerCase();
    if (!query) return true;
    const index = catalogue();
    return index.text(chapter, ['title', 'phase']).includes(query) || Boolean(task && index.text(task, ['title', 'detail', 'reference', 'quantity', 'remarks']).includes(query));
  }

  function filteredChapters() {
    return subjectDraft.subject.chapters.filter((chapter) => (chapter.phase || '') === subjectDraft.phase && (matchesSearch(chapter) || chapter.tasks.some((task) => matchesSearch(chapter, task))));
  }

  function libraryGroupCompleted(tasks) {
    return tasks.length > 0 && tasks.every(task => libraryTaskCompleted(task.id));
  }

  function pendingFirst(items, isCompleted) {
    return items.map(item => ({item, completed: Boolean(isCompleted(item))})).sort((a, b) => Number(a.completed) - Number(b.completed)).map(entry => entry.item);
  }

  function visibleTasks(chapter) {
    return pendingFirst(chapter.tasks.filter((task) => matchesSearch(chapter, task)), task => libraryTaskCompleted(task.id));
  }

  function updateSelectionSummary() {
    const size = subjectDraft.selected.size;
    $('selection-summary').innerHTML = `已选 <strong>${size}</strong> 项任务`;
    $('apply-library').innerHTML = `${subjectAssignments(subjectDraft.subject.id).length ? '更新今日清单' : '加入今日清单'}${icon('arrow')}`;
  }

  function updateChapterSelectionBadge() {
    const chapter = subjectDraft.subject.chapters.find((item) => item.id === subjectDraft.chapterId);
    if (!chapter) return;
    const button = [...$('chapter-list').querySelectorAll('[data-chapter]')].find((item) => item.dataset.chapter === chapter.id);
    if (!button) return;
    const count = chapter.tasks.filter((task) => subjectDraft.selected.has(task.id)).length;
    let badge = button.querySelector('.chapter-selected');
    if (!count) { badge?.remove(); return; }
    if (!badge) { badge = document.createElement('span'); badge.className = 'chapter-selected'; button.append(badge); }
    badge.textContent = count;
    badge.setAttribute('aria-label', `已选 ${count} 项`);
  }

  function renderLibraryNavigation(chapters) {
    const { subject } = subjectDraft;
    $('chapter-list').innerHTML = pendingFirst(chapters, chapter => libraryGroupCompleted(chapter.tasks)).map(chapter => {
      const completed = libraryGroupCompleted(chapter.tasks);
      const open = subjectDraft.chapterFolds?.get(chapter.id) ?? false;
      const chosen = chapter.tasks.filter(task => subjectDraft.selected.has(task.id)).length;
      return `<details class="library-chapter-panel${completed ? ' is-finished' : ''}" data-library-chapter-key="${escape(chapter.id)}" data-finished="${completed}" ${open ? 'open' : ''}><summary><span class="chapter-title">${escape(chapter.title)}</span>${learningTagsMarkup(subject, chapter.tasks)}<span>${chapter.tasks.length} 项${chosen ? ` · 已选 ${chosen}` : ''}${completed ? ' · 已完成' : ''}</span>${icon('chevron')}</summary>${open ? `<button type="button" class="chapter-button" data-chapter="${escape(chapter.id)}" aria-current="${chapter.id === subjectDraft.chapterId}"><span>查看本章小章节</span>${chosen ? `<span class="chapter-selected">${chosen}</span>` : ''}</button>` : ''}</details>`;
    }).join('') || '<div class="empty-state"><p>没有匹配的大章节</p></div>';
  }

  function renderLibraryContent(chapter, hasChapters) {
    if (!chapter) {
      const message = hasChapters ? '展开大章节，查看其中的小章节' : subjectDraft.query ? '没有找到匹配的任务' : '暂无大章节任务';
      $('chapter-content').innerHTML = `<div class="empty-state">${icon('search')}<strong>${message}</strong></div>`;
      return;
    }
    const visible = visibleTasks(chapter);
    const pending = visible.filter(task => !libraryTaskCompleted(task.id));
    const allChosen = pending.length && pending.every(task => subjectDraft.selected.has(task.id));
    const today = new Map(subjectAssignments(subjectDraft.subject.id).map(task => [task.task_id, task]));
    const groups = new Map(subjectDraft.subject.chapterSections(chapter).map(name => [name, []]));
    for (const task of visible) {
      const name = subjectDraft.subject.learningInfo(task).section_name || '';
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(task);
    }
    const notes = subjectDraft.subject.supportsLearningInfo ? '' : chapterNotesMarkup(subjectDraft.subject.chapterNotes(chapter), chapter.id, { closed: !subjectDraft.openNotes?.has(chapter.id) });
    const sectionGroups = [...groups].filter(([, tasks]) => !subjectDraft.query || tasks.length);
    const sections = pendingFirst(sectionGroups, ([name]) => libraryGroupCompleted(chapter.tasks.filter(task => (subjectDraft.subject.learningInfo(task).section_name || '') === name))).map(([name, tasks]) => {
      const completed = libraryGroupCompleted(chapter.tasks.filter(task => (subjectDraft.subject.learningInfo(task).section_name || '') === name));
      const key = studyPhaseKey(chapter.id, name);
      const open = subjectDraft.sectionFolds?.get(key) ?? false;
      const cards = open ? `<div class="library-tasks">${tasks.map(task => new LibraryTaskCardView(task, {compact:true,grouped:true,assignment:today.get(task.id),selected:subjectDraft.selected.has(task.id)}).render()).join('') || '<p class="plan-board-empty">暂无任务</p>'}</div>` : '';
      return `<details class="library-section-panel${completed ? ' is-finished' : ''}" data-library-section-key="${escape(key)}" data-finished="${completed}" ${open ? 'open' : ''}><summary><span class="chapter-title">${escape(name || '未分小章节')}${completed ? ' · 已完成' : ''}</span>${learningTagsMarkup(subjectDraft.subject, tasks)}${icon('chevron')}</summary>${cards}</details>`;
    }).join('');
    CardMotion.update($('chapter-content'), `<div class="chapter-heading"><h3>${escape(chapter.title)}</h3>${pending.length ? `<button class="text-button" id="toggle-chapter" type="button">${allChosen ? '取消未完成全选' : '全选未完成'}</button>` : ''}</div>${notes}${sections}`);
  }

  function changeLibraryStage(phase) {
    if (!subjectDraft || !state || actionBusy) return;
    const subject = subjectDraft.subject;
    if (!subject.phases.includes(phase) && !(phase === '' && (!subject.phases.length || subject.chapters.some(chapter => !chapter.phase)))) return;
    subjectDraft.phase = phase;
    subjectDraft.progressPhase = phase;
    subjectDraft.chapterId = null;
    subjectDraft.chapterFolds.clear();
    subjectDraft.sectionFolds.clear();
    state.subject_phases[subject.id] = phase;
    changed();
    renderLibrary();
    $('chapter-list').scrollTop = 0;
    $('chapter-content').scrollTop = 0;
  }

  function renderLibrary() {
    window.clearTimeout(searchTimer);
    const stage = subjectDraft.phase || '未分阶段';
    $('library-title').textContent = `${subjectName(subjectDraft.subject)} · ${stage} · 选择学习任务`;
    const chapters = filteredChapters();
    const chapter = chapters.find(item => item.id === subjectDraft.chapterId && subjectDraft.chapterFolds?.get(item.id));
    if (chapter) subjectDraft.chapterId = chapter.id;
    renderLibraryNavigation(chapters);
    renderLibraryContent(chapter, chapters.length > 0);
    updateSelectionSummary();
    renderLibraryProgress();
  }

  function renderLibraryProgress() {
    const subject = subjectDraft.subject;
    const markup = stageProgressMarkup(subject, subjectProgress(subject, null, subjectDraft.progressPhase ?? subjectDraft.phase));
    const target = $('library-stage-summary');
    if (target.innerHTML !== markup) target.innerHTML = markup;
  }

  function applyLibrary() {
    if (!subjectDraft || actionBusy) return;
    const id = subjectDraft.subject.id;
    const existing = new Map(subjectAssignments(id).map((assignment) => [assignment.task_id, assignment]));
    const available = new Set(subjectDraft.subject.chapters.flatMap((chapter) => chapter.tasks.map((task) => task.id)));
    const preserved = subjectAssignments(id).filter((assignment) => !available.has(assignment.task_id));
    const replacement = [];
    subjectDraft.subject.chapters.forEach((chapter) => chapter.tasks.forEach((task) => {
      if (subjectDraft.selected.has(task.id)) {
        const notes = subjectDraft.subject.supportsLearningInfo ? subjectDraft.subject.taskNotes(task, chapter).join('\n') : task.remarks || '';
        replacement.push({ ...task, ...subjectDraft.subject.learningInfo(task), remarks: notes, ...(existing.get(task.id) || { task_id: task.id, subject_id: id, chapter_id: chapter.id, done: false }), subject_name: subjectDraft.subject.name, chapter_title: chapter.title, task_mode: taskMode(task), estimate_group: task.estimate_group || null });
      }
    }));
    const assignments = state.assignments.filter((assignment) => assignment.subject_id !== id).concat(replacement, preserved);
    const limit = Math.max(window.StudyStore.MAX_TASKS, state.assignments.length);
    if (assignments.length > limit) {
      showToast(`今日最多安排 ${limit} 项任务，请取消部分选择后再加入。`, null, 6500);
      return;
    }
    state.assignments = assignments;
    closeDialog('library-dialog');
    changed();
    [...document.querySelectorAll('.subject-button')].find((element) => element.dataset.subject === id)?.focus({ preventScroll: true });
    showToast(replacement.length ? `${subjectName(subjectDraft.subject)}已安排 ${replacement.length} 项任务。${preserved.length ? '既有记录已保留。' : ''}` : preserved.length ? '可选任务已清空，既有记录已保留。' : `已清空${subjectName(subjectDraft.subject)}今天的任务。`, null, 3000);
  }

  function historyEntries() {
    return [...state.history].sort((a, b) => b.date.localeCompare(a.date));
  }

  function checkinCount(completed, total) {
    return completed === total ? `已打卡 ${completed} 项` : `打卡 ${completed} / ${total} 项`;
  }

  function renderHistoryList() {
    const entries = historyQuery?.dates || historyEntries();
    $('history-list').innerHTML = entries.map((entry) => `<button class="history-date-button" type="button" data-history-date="${escape(entry.date)}" aria-current="${entry.date === historyDate}"><span><strong>${escape(readableDate(entry.date))}</strong><small>${checkinCount(entry.completed, entry.total)}</small></span>${icon('chevron')}</button>`).join('');
    $('history-summary').textContent = historyQuery ? `匹配 ${historyQuery.total} 天` : entries.length ? `已记录 ${entries.length} 天` : '从今天开始积累';
    $('history-pagination').hidden = !historyQuery || historyQuery.total <= historyQuery.limit;
    if (historyQuery) {
      $('history-previous').disabled = historyQuery.offset === 0;
      $('history-next').disabled = historyQuery.offset + historyQuery.limit >= historyQuery.total;
    }
  }

  function renderHistoryRecord(record) {
    if (historyRecord?.date !== record.date) {
      for (const expanded of [expandedDailyChapters, expandedDailySections]) {
        for (const key of expanded) if (key.startsWith('["history:')) expanded.delete(key);
      }
    }
    historyRecord = record;
    const assignments = record.assignments;
    const completed = assignments.filter(task => task.done).length;
    $('history-content').innerHTML = `<div class="history-detail-heading"><h3>${escape(readableDate(record.date))}</h3><span>${checkinCount(completed, assignments.length)}<small class="history-time-line">${escape(actualSummaryText(assignments))}</small></span></div>${assignments.length ? subjectsForAssignments(assignments).map(subject => {
      const tasks = subjectAssignments(subject.id, assignments);
      if (!tasks.length) return '';
      return `<section class="history-subject"><h4 class="subject-name">${escape(subjectName(subject))}</h4>${dailyPhasesMarkup(subject, tasks, false, HistoryTaskCardView)}</section>`;
    }).join('') : '<div class="empty-state"><strong>这一天没有安排任务</strong></div>'}`;
    $('export-history-button').hidden = !assignments.length;
    updateControls();
  }

  async function selectHistoryDate(date) {
    const restoreHistoryFocus = $('history-list').contains(document.activeElement);
    historyDate = date;
    historyRecord = null;
    const request = ++historyRequest;
    renderHistoryList();
    if (restoreHistoryFocus) [...document.querySelectorAll('[data-history-date]')].find((element) => element.dataset.historyDate === date)?.focus({ preventScroll: true });
    $('export-history-button').hidden = true;
    const match = historyQuery?.dates.find(entry => entry.date === date);
    if (match) {
      renderHistoryRecord(match);
      return;
    }
    $('history-content').innerHTML = '<div class="empty-state"><span class="loading-spinner" aria-hidden="true"></span><p>正在载入这一天的记录</p></div>';
    try {
      const record = await api(`/api/history/${encodeURIComponent(date)}`);
      if (request !== historyRequest || !$('history-dialog').open) return;
      renderHistoryRecord(record);
    } catch (error) {
      if (request !== historyRequest) return;
      $('history-content').innerHTML = `<div class="empty-state">${icon('folder')}<strong>记录暂时没有载入</strong><p>${escape(error.message)}</p><button type="button" class="text-button" id="retry-history">重新载入</button></div>`;
    }
  }

  async function loadHistoryChapters() {
    const subject = $('history-query-subject').value;
    const chapter = $('history-query-chapter');
    const request = ++historyFacetRequest;
    chapter.disabled = true;
    chapter.innerHTML = `<option value="">${subject ? '载入章节…' : '先选学科'}</option>`;
    if (!subject && !$('history-query').open) return;
    try {
      const { chapters, subjects } = await api(`/api/history?subject_id=${encodeURIComponent(subject)}&limit=1`);
      if (request !== historyFacetRequest || !$('history-dialog').open) return;
      historySubjectOptions(subjects);
      if (!subject) return;
      const matching = chapters.filter(item => item.subject_id === subject);
      chapter.innerHTML = '<option value="">全部章节</option>' + matching.map(item =>
        `<option value="${escape(item.id)}">${escape(item.title)}</option>`).join('');
      chapter.disabled = !matching.length;
    } catch {
      if (subject && request === historyFacetRequest) chapter.innerHTML = '<option value="">章节加载失败</option>';
    }
  }

  async function runHistoryQuery(query, offset = 0) {
    const params = new URLSearchParams(query);
    params.set('offset', offset);
    const request = ++historyRequest;
    historyRecord = null;
    $('history-list').innerHTML = '';
    $('history-pagination').hidden = true;
    $('history-summary').textContent = '';
    $('export-history-button').hidden = true;
    $('history-content').innerHTML = '<div class="empty-state"><span class="loading-spinner" aria-hidden="true"></span><p>正在查询</p></div>';
    try {
      await flushAutosave();
      if (request !== historyRequest || !$('history-dialog').open) return;
      const result = await api(`/api/history?${params}`);
      if (request !== historyRequest || !$('history-dialog').open) return;
      if (result.total && !result.dates.length && offset > 0) {
        return runHistoryQuery(query, Math.floor((result.total - 1) / result.limit) * result.limit);
      }
      historyQuery = { ...result, query };
      const match = result.dates.find(entry => entry.date === historyDate) || result.dates[0];
      historyDate = match?.date;
      renderHistoryList();
      if (match) renderHistoryRecord(match);
      else $('history-content').innerHTML = '<div class="empty-state"><strong>没有匹配的记录</strong></div>';
    } catch (error) {
      if (request !== historyRequest) return;
      $('history-content').innerHTML = `<div class="empty-state"><strong>查询未完成</strong><p>${escape(error.message)}</p></div>`;
    }
  }

  function historySubjectOptions(historicalSubjects = []) {
    const filter = $('history-query-subject');
    const selected = filter.value;
    const subjects = new Map([...library, ...historicalSubjects].map(subject => [subject.id, subject.name]));
    filter.innerHTML = '<option value="">全部学科</option>' + [...subjects].map(([id, name]) =>
      `<option value="${escape(id)}">${escape(name)}</option>`).join('');
    filter.value = subjects.has(selected) ? selected : '';
  }

  function openHistory() {
    if (!state || actionBusy) return;
    if ($('history-dialog').open && historyQuery) {
      runHistoryQuery(historyQuery.query, historyQuery.offset);
      return;
    }
    if (!$('history-dialog').open) {
      $('history-query').open = false;
      historySubjectOptions();
      $('history-query-form').reset();
      loadHistoryChapters();
    }
    const entries = historyEntries();
    historyDate = entries.some((entry) => entry.date === historyDate) ? historyDate : entries[0]?.date;
    renderHistoryList();
    openDialog('history-dialog');
    if (historyDate) selectHistoryDate(historyDate);
    else {
      historyRecord = null;
      $('history-content').innerHTML = `<div class="empty-state">${icon('book')}<strong>还没有保存过的学习记录</strong><p>有打卡的日期会在换日后自动出现在这里。</p></div>`;
      $('export-history-button').hidden = true;
    }
  }

  function setBusy(busy, action = '') {
    actionBusy = busy;
    updateControls();
    $('export-button').innerHTML = `${busy && action === 'export' ? '<span class="loading-spinner" aria-hidden="true"></span>' : icon('image')}<span>${busy && action === 'export' ? '正在导出' : '导出今日图片'}</span>`;
    if (!busy) refreshCloudIfIdle();
  }

  async function exportDay(date, isCurrent) {
    if (actionBusy || !state) return;
    setBusy(true, 'export');
    const historyButtonText = $('export-history-button').innerHTML;
    if (!isCurrent) $('export-history-button').innerHTML = '<span class="loading-spinner" aria-hidden="true"></span>正在导出';
    try {
      await flushAutosave();
      const record = isCurrent ? { date: state.date, assignments: cloneAssignments() } :
        { ...(!historyQuery && historyRecord?.date === date ? historyRecord : await api(`/api/history/${encodeURIComponent(date)}`)) };
      record.assignments = record.assignments.map((task) => new (isCurrent ? DailyTaskCardView : HistoryTaskCardView)(task).exportSnapshot());
      record.surface = imageSurface(record, isCurrent);
      const result = await window.StudyImage.exportDaily(record);
      if (!result.files?.length) throw new Error('没有收到图片保存结果，请重试。');
      clearError();
      if (isCurrent) setStatus('saved', '已自动保存');
      const destination = result.destination === 'directory' ? `已保存到“${result.directoryName || '所选文件夹'}”` : '已开始下载，请查看浏览器下载记录';
      const label = result.archiveName ? `图片压缩包（${result.files.length} 张）` : (result.files.length > 1 ? `${result.files.length} 张图片` : '打卡图片');
      showToast(`${label}${destination}。${result.warning || ''}`, null, 14000);
    } catch (error) {
      if (error.status === 409) {
        if (!String($('error-text').textContent).includes('另一个窗口')) await recoverConflict().catch(() => {});
      } else {
        showError(`图片还没有导出：${error.message}`, () => exportDay(date, isCurrent));
        showToast(`导出未完成：${error.message}`, null, 8000);
      }
    } finally {
      $('export-history-button').innerHTML = historyButtonText;
      setBusy(false);
    }
  }

  function planChapterFilter(subject) {
    const phase = planChapterFilters.get(subject.id);
    return subject.chapters.some(chapter => chapter.id === phase) ? phase : '';
  }

  function phaseOptions(subject, selected = '') {
    return subject.phases.map(phase => `<option value="${escape(phase)}" ${phase === selected ? 'selected' : ''}>${escape(phase)}</option>`).join('');
  }

  function planTaskTarget() {
    const subjectId = $('plan-filter').value;
    const subject = subjectId ? catalogue().subjects.get(subjectId) : library.find(item => item.chapters.length);
    if (!subject) return null;
    const phase = subjectId ? planChapterFilter(subject) : '';
    const chapter = subject.chapters.find(item => !phase || item.id === phase);
    return chapter ? { subjectId: subject.id, chapterId: chapter.id } : null;
  }

  function planRows(chapters, query) {
    const entries = catalogue().plan;
    return chapters.flatMap(chapter => {
      const matchesChapter = !query || chapter.title.toLowerCase().includes(query);
      if (!chapter.tasks.length) return matchesChapter ? [{ chapter, task: null }] : [];
      return chapter.tasks.map(task => entries.get(task.id))
        .filter(task => matchesChapter || `${task.title} ${task.detail || ''} ${chapter.title}`.toLowerCase().includes(query))
        .map(task => ({ chapter, task }));
    });
  }

  function planTaskCardMarkup(task, subject, chapter, locked, planned) {
    const disabled = locked ? 'disabled' : '';
    const added = planned.has(task.task_id);
    const key = `plan-task:${task.task_id}`;
    const notes = subject.supportsLearningInfo ? subject.taskNotes(task, chapter) : [];
    const notesMarkup = notes.length ? `<details class="card-notes" data-notes-key="${escape(key)}" ${planOpenNotes.has(key) ? 'open' : ''}><summary>学习备注${icon('chevron')}</summary>${notes.map(note => `<p>${escape(note)}</p>`).join('')}</details>` : '';
    return `<article class="plan-card ${planEditing === task.task_id ? 'is-editing' : ''}" data-plan-task="${escape(task.task_id)}" draggable="${!locked}"><button type="button" class="plan-card-title" data-plan-action="edit" ${disabled}>${escape(task.title)}</button>${learningTagsMarkup(subject, [task])}${task.detail ? `<p class="plan-card-detail">${escape(task.detail)}</p>` : ''}${notesMarkup}<div class="plan-actions"><button class="text-button" type="button" data-plan-action="add" ${locked || added ? 'disabled' : ''}>${added ? '已在今日清单' : '加入今天'}</button><button class="text-button" type="button" data-plan-action="edit" ${disabled}>编辑</button><button class="text-button" type="button" data-plan-action="remove" ${disabled}>删除</button></div></article>`;
  }

  function planSectionMarkup(subject, chapter, name, tasks, pageIds, locked, planned) {
    const key = studyPhaseKey(studyPhaseKey(subject.id, chapter.id), name);
    const open = planSectionFolds.get(key) ?? false;
    const disabled = locked ? 'disabled' : '';
    const cards = open ? tasks.filter(task => pageIds.has(task.task_id)).map(task => planTaskCardMarkup(task, subject, chapter, locked, planned)).join('') : '';
    const content = open ? `<div class="plan-column-actions"><button type="button" class="text-button" data-board-action="new" ${disabled}>＋任务</button>${name ? `<button type="button" class="text-button" data-board-action="rename-section" ${disabled}>重命名小章节</button>` : ''}</div><div class="plan-chapter-cards">${cards || '<p class="plan-board-empty">本页暂无任务</p>'}</div>` : '';
    return `<details class="plan-section-panel" data-plan-section-key="${escape(key)}" data-board-section-name="${escape(name)}" ${open ? 'open' : ''}><summary><span class="chapter-title">${escape(name || '未分小章节')}</span>${learningTagsMarkup(subject, tasks)}${icon('chevron')}</summary>${content}</details>`;
  }

  function renderPlanChapter({ chapter, tasks }, { subject, locked, planned }) {
    const key = studyPhaseKey(subject.id, chapter.id);
    const open = planFoldState.get(key) ?? false;
    const title = escape(chapter.title);
    const disabled = locked ? 'disabled' : '';
    let content = '';
    if (open) {
      const pageCount = Math.max(1, Math.ceil(tasks.length / PLAN_PAGE_SIZE));
      const page = Math.min(Math.max(0, planPages.get(key) || 0), pageCount - 1);
      planPages.set(key, page);
      const pageIds = new Set(tasks.slice(page * PLAN_PAGE_SIZE, (page + 1) * PLAN_PAGE_SIZE).map(task => task.task_id));
      const groups = new Map(subject.chapterSections(chapter).map(name => [name, []]));
      for (const task of tasks) {
        const name = subject.learningInfo(task).section_name || '';
        if (!groups.has(name)) groups.set(name, []);
        groups.get(name).push(task);
      }
      const sections = [...groups].map(([name, rows]) => planSectionMarkup(subject, chapter, name, rows, pageIds, locked, planned)).join('');
      const notes = subject.supportsLearningInfo ? '' : chapterNotesMarkup(subject.chapterNotes(chapter), chapter.id, {plan:true,closed:!planOpenNotes.has(chapter.id)});
      const rename = chapter.id.startsWith('custom-chapter-') ? `<button type="button" class="text-button" data-board-action="rename-chapter" ${disabled}>重命名大章节</button>` : '';
      const pagination = pageCount > 1 ? `<div class="plan-column-pagination"><button type="button" class="text-button" data-board-action="previous" ${page === 0 ? 'disabled' : ''}>上一页</button><span>${page + 1} / ${pageCount}</span><button type="button" class="text-button" data-board-action="next" ${page + 1 === pageCount ? 'disabled' : ''}>下一页</button></div>` : '';
      content = `<div class="plan-chapter-content"><div class="plan-column-actions"><button type="button" class="text-button" data-board-action="new-chapter" ${disabled}>＋小章节</button><button type="button" class="text-button" data-board-action="new" ${disabled}>＋任务</button>${rename}<button type="button" class="text-button plan-remove-chapter" data-board-action="delete-chapter" ${disabled}>删除大章节</button></div>${notes}${sections || '<p class="plan-board-empty">暂无小章节</p>'}${pagination}</div>`;
    }
    return `<details class="plan-chapter-panel" data-plan-chapter-key="${escape(key)}" data-board-chapter-id="${escape(chapter.id)}" ${open ? 'open' : ''}><summary><span class="chapter-title">${title}</span>${learningTagsMarkup(subject, chapter.tasks)}<span>${tasks.length} 项</span>${icon('chevron')}</summary>${content}</details>`;
  }

  function renderPlans() {
    if (planOptionsSource !== planCatalogue) {
      const filter = $('plan-filter');
      const editorSubject = $('plan-subject');
      const selectedId = filter.value;
      const editorId = editorSubject.value;
      const subjects = catalogue().subjects;
      editorSubject.innerHTML = library.map(subject => `<option value="${escape(subject.id)}">${escape(subject.name)}</option>`).join('');
      editorSubject.value = subjects.has(editorId) ? editorId : library[0]?.id || '';
      filter.innerHTML = '<option value="">全部学科</option>' + editorSubject.innerHTML;
      filter.value = subjects.has(selectedId) ? selectedId : '';
      filter.disabled = !library.length;
      planOptionsSource = planCatalogue;
    }
    const query = $('plan-search').value.trim().toLowerCase();
    const subjectId = $('plan-filter').value;
    const subjects = library.filter(subject => !subjectId || subject.id === subjectId);
    const phaseFilter = $('plan-phase-filter');
    const selectedSubject = subjectId ? subjects[0] : null;
    const phase = selectedSubject ? planChapterFilter(selectedSubject) : '';
    phaseFilter.disabled = !selectedSubject?.chapters.length;
    phaseFilter.innerHTML = selectedSubject
      ? '<option value="">全部大章节</option>' + selectedSubject.chapters.map(chapter => `<option value="${escape(chapter.id)}" ${phase === chapter.id ? 'selected' : ''}>${escape(chapter.title)}</option>`).join('')
      : '<option value="">先选学科</option>';
    const planned = new Set(state.assignments.map(task => task.task_id));
    const locked = actionBusy || !$('plan-editor-panel').hidden;
    $('new-plan-task').disabled = locked || !planTaskTarget();
    $('new-plan-subject').disabled = locked;
    let visibleCount = 0;
    $('plan-list').innerHTML = subjects.map(subject => {
      const panels = subject.chapters.filter(chapter => !phase || chapter.id === phase).flatMap(chapter => {
        const rows = planRows([chapter], query);
        if (query && !rows.length) return [];
        const tasks = rows.filter(row => row.task).map(row => row.task);
        return [{count:tasks.length,html:renderPlanChapter({chapter,tasks},{subject,locked,planned})}];
      });
      const taskCount = panels.reduce((total, panel) => total + panel.count, 0);
      visibleCount += taskCount;
      const disabled = locked ? 'disabled' : '';
      const empty = query ? '暂无匹配的小章节或任务' : '先新建大章节';
      return `<section class="plan-column" data-board-subject="${escape(subject.id)}" aria-labelledby="plan-column-${escape(subject.id)}">
        <div class="plan-column-heading">
          <div class="plan-column-context"><h3 id="plan-column-${escape(subject.id)}">${escape(subject.name)}</h3>${currentSubjectProperty(subject) ? `<span class="subject-property">${escape(currentSubjectProperty(subject))}</span>` : ''}<span>${taskCount} 项</span></div>
          <div class="plan-column-actions"><button type="button" class="text-button" data-board-action="edit-subject" ${disabled}>学科属性</button><button type="button" class="text-button" data-board-action="new-phase" ${disabled}>＋大章节</button></div>
        </div>
        <div class="plan-column-cards">${panels.map(panel => panel.html).join('') || `<p class="plan-board-empty">${empty}</p>`}</div>
      </section>`;
    }).join('') || '<div class="empty-state"><strong>暂无学科</strong><p>使用「新建学科」开始添加任务。</p></div>';
    $('plan-page-label').textContent = `${subjects.length} 个学科 · ${visibleCount} 项任务`;
  }

  function chapterOptions(subject, selected) {
    const groups = new Map();
    for (const chapter of subject.chapters) {
      const phase = chapter.phase || '不分阶段';
      if (!groups.has(phase)) groups.set(phase, []);
      groups.get(phase).push(`<option value="${escape(chapter.id)}" ${chapter.id === selected ? 'selected' : ''}>${escape(chapter.title)}</option>`);
    }
    return [...groups].map(([phase, options]) => `<optgroup label="${escape(phase)}">${options.join('')}</optgroup>`).join('');
  }

  function planChapterOptions(selected = '') {
    const subject = catalogue().subjects.get($('plan-subject').value);
    $('plan-chapter').innerHTML = '<option value="">选择大章节</option>' + (subject ? chapterOptions(subject, selected) : '');
    if (!subject?.chapters.some(chapter => chapter.id === selected)) $('plan-chapter').value = '';
  }

  function planTaskFingerprint(task) {
    return JSON.stringify([task.title, task.detail || '', task.subject_id, task.chapter_id, task.section_name || '', task.estimated_minutes ?? null, task.task_mode || 'single-day']);
  }

  function showPlanEditor(form, title, focus) {
    $('plan-editor-title').textContent = title;
    for (const id of PLAN_EDITOR_FORMS) $(id).hidden = id !== form;
    $('plan-editor-panel').hidden = false;
    $('plan-message').textContent = '';
    renderPlans();
    $(focus).focus({ preventScroll: true });
  }

  function planSectionOptions(selected = '') {
    const subject = catalogue().subjects.get($('plan-subject').value);
    const chapter = subject?.chapters.find(item => item.id === $('plan-chapter').value);
    const names = chapter ? subject.chapterSections(chapter).filter(Boolean) : [];
    $('plan-section').innerHTML = '<option value="">未分小章节</option>' + names.map(name => `<option value="${escape(name)}" ${name === selected ? 'selected' : ''}>${escape(name)}</option>`).join('');
    $('plan-section').value = names.includes(selected) ? selected : '';
  }

  function editPlanTask(task = null, subjectId = '', chapterId = '', sectionName = '') {
    if (chapterDraft || sectionDraft || chapterSubjectId || (!$('plan-editor-panel').hidden && !$('plan-subject-form').hidden) || !library.length) return;
    planEditing = task?.task_id || null;
    planEditBaseline = task ? planTaskFingerprint(task) : null;
    $('plan-task-title').value = task?.title || '';
    $('plan-detail').value = task?.detail || '';
    $('plan-estimated').value = task?.estimated_minutes ?? '';
    $('plan-task-mode').value = task?.task_mode || 'single-day';
    $('plan-subject').value = task?.subject_id || subjectId || library[0].id;
    planChapterOptions(task?.chapter_id || chapterId);
    const subject = catalogue().subjects.get($('plan-subject').value);
    planSectionOptions(task ? subject.learningInfo(task).section_name : sectionName);
    showPlanEditor('plan-form', task ? '编辑任务' : '新建任务', 'plan-task-title');
  }

  function editPlanChapter(subject, chapter = null) {
    chapterDraft = { subjectId: subject.id, id: chapter?.id || `custom-chapter-${crypto.randomUUID()}`, original: chapter };
    chapterSubjectId = subject.id;
    $('plan-phase-name').value = chapter?.title || '';
    showPlanEditor('plan-phase-form', `${chapter ? '编辑大章节' : '新建大章节'} · ${subject.name}`, 'plan-phase-name');
  }

  function editPlanSection(subject, chapter, originalName) {
    sectionDraft = {subjectId:subject.id,chapterId:chapter.id,originalName};
    $('plan-chapter-phase').innerHTML = chapterOptions(subject, chapter.id);
    $('plan-chapter-title').value = originalName || '';
    showPlanEditor('plan-chapter-form', `${originalName ? '编辑小章节' : '新建小章节'} · ${subject.name}`, 'plan-chapter-title');
  }

  function editPlanSubject(subject = null) {
    subjectEditing = subject ? {id:subject.id,name:subject.name,stage:subject.studyStage} : null;
    $('plan-subject-name').value = subject?.name || '';
    $('plan-subject-stage').value = subject?.studyStage ?? '基础一轮';
    showPlanEditor('plan-subject-form', subject ? '编辑学科属性' : '新建学科', 'plan-subject-name');
  }

  function closePlanEditor() {
    planEditing = null;
    planEditBaseline = null;
    chapterDraft = null;
    sectionDraft = null;
    subjectEditing = null;
    chapterSubjectId = null;
    $('plan-editor-panel').hidden = true;
    renderPlans();
  }

  function openPlans() {
    if (!state || actionBusy) return;
    planPages.clear();
    planFoldState.clear();
    planSectionFolds.clear();
    planOpenNotes.clear();
    $('plan-search').value = '';
    $('plan-message').textContent = '';
    closePlanEditor();
    openDialog('plan-dialog');
  }

  async function commitJournalChange(save, expectedRevision) {
    setBusy(true);
    try {
      await flushAutosave();
      if (expectedRevision != null && state.revision !== expectedRevision) throw new Error('手账已更新，请重新选择后再确认。');
      state = normaliseState(await save());
      dirty = false;
      changeVersion += 1;
      closeDialog('library-dialog');
      await load({ duringPlanSave: true });
    } catch (error) {
      if (error.status === 409) await recoverConflict().catch(() => {});
      throw error;
    } finally {
      setBusy(false);
      if ($('plan-dialog').open) renderPlans();
    }
  }

  function mutatePlan(method, payload, expectedRevision) {
    return commitJournalChange(() => api('/api/plan', { method, body: JSON.stringify({ date: state.date, revision: state.revision, ...payload }) }), expectedRevision);
  }

  async function savePlan(catalogue, message, modeTaskId) {
    await mutatePlan('PUT', { catalogue, mode_task_id: modeTaskId });
    showToast(message);
  }

  function confirmPlanDelete(payload, title, taskCount) {
    planDeleteDraft = { payload, revision: state.revision };
    const kind = payload.phase || payload.chapter_id ? '大章节' : '任务';
    $('plan-delete-target').textContent = `删除${kind}「${title}」${taskCount ? `及其中 ${taskCount} 项任务` : ''}`;
    $('plan-delete-detail').textContent = payload.phase
      ? '所属小章节、打卡记录、实际用时和完成状态也会删除。'
      : '相关打卡记录、实际用时和完成状态也会删除。';
    $('plan-delete-error').textContent = '';
    openDialog('plan-delete-dialog');
  }

  function planError(error) {
    if ($('plan-dialog').open) $('plan-message').textContent = error.message;
    else showToast(error.message);
  }

  function newPlanTask(subject_id, title, detail) {
    return { task_id: `custom-${crypto.randomUUID()}`, subject_id, title, detail };
  }

  function downloadBackup(value, filename = `学习手账备份_${state.date}_${Date.now()}.json`) {
    downloadFile(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json;charset=utf-8' }), filename);
  }

  function downloadFile(blob, filename) {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60000);
  }

  async function updateDirectoryInfo() {
    try {
      const info = await window.StudyImage.getDirectoryInfo();
      $('directory-button').hidden = !info.supported;
      $('clear-directory-button').hidden = !info.configured;
      $('directory-status').textContent = info.configured ? `导出的打卡图片会优先保存到“${info.name}”。` : '图片将按浏览器的下载设置保存。';
      $('directory-hint').textContent = info.supported ? '选择一次文件夹，之后导出图片会优先保存到这里。' : '当前浏览器使用普通下载；需要固定保存到桌面时，可在 Chrome 或 Edge 中选择文件夹。';
    } catch (error) {
      $('directory-status').textContent = `保存位置暂时无法读取：${error.message}`;
    }
  }

  async function dataAction(callback) {
    if (!state || actionBusy) return;
    setBusy(true);
    const buttons = [...document.querySelectorAll('#backup-button,#import-button,#directory-button,#clear-directory-button')];
    buttons.forEach((button) => { button.disabled = true; });
    try {
      await flushAutosave();
      await callback();
    } catch (error) {
      if (error.status === 409) await recoverConflict().catch(() => {});
      showToast(error.message || '操作没有完成，请重试。', null, 9000);
    } finally {
      buttons.forEach((button) => { button.disabled = false; });
      setBusy(false);
    }
  }

  function exportJournal() {
    return dataAction(async () => {
      downloadBackup(await recordStore().exportBackup());
      showToast('完整手账备份已开始下载。');
    });
  }

  async function importJournalFile(event, acceptsPlan = false) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !state || actionBusy) return;
    try {
      let value;
      try { value = JSON.parse(await file.text()); }
      catch { throw new Error('请选择有效的 JSON 文件。'); }
      if (window.StudyStore.backup.isFile(value)) {
        await flushAutosave();
        const replace = window.StudyStore.backup.isFull(value);
        backupRestoreDraft = { value, replace, revision: state.revision };
        $('backup-restore-name').textContent = file.name;
        $('backup-restore-detail').textContent = replace
          ? '完整还原会替换当前手账的计划、打卡记录和学习进度。'
          : '这份旧版备份将与当前记录合并。';
        $('backup-restore-error').textContent = '';
        $('confirm-backup-restore').textContent = replace ? '完整还原' : '合并记录';
        openDialog('backup-restore-dialog');
        return;
      }
      if (!acceptsPlan) throw new Error('请选择学习手账备份。');
      if (file.size > 24 * 1024 * 1024) throw new Error('计划模板超过 24 MB。');
      const incoming = window.StudyStore.plan.unpack(value, planCatalogue);
      const catalogue = $('plan-import-mode').value === 'replace' ? incoming : window.StudyStore.plan.merge(planCatalogue, incoming);
      await savePlan(catalogue, '计划模板已导入。');
    } catch (error) { planError(error); }
  }

  async function load({ duringPlanSave = false } = {}) {
    const request = ++loadRequest;
    const version = changeVersion;
    const canApply = () => request === loadRequest && version === changeVersion && !dirty && !savePromise && (!actionBusy || duringPlanSave);
    clearError();
    $('task-sheet').setAttribute('aria-busy', 'true');
    setStatus('saving', '正在载入');
    try {
      if (cloudAccount?.user) await cloudAccount.migrateLocal();
      const { library: libraryResult, state: stateResult } = await api('/api/day');
      if (!canApply()) return;
      const fresh = normaliseState(stateResult);
      if (state && fresh.revision < state.revision) return;
      applyCatalogue(libraryResult);
      const externalUpdate = state && fresh.revision !== state.revision;
      if (externalUpdate) {
        const choosing = $('library-dialog').open;
        const recordingCompletion = $('completion-dialog').open;
        closeDialog('library-dialog');
        closeDialog('completion-dialog');
        subjectDraft = null;
        completionDraft = null;
        if (choosing) showToast('另一页面更新了学习记录，请按最新进度重新选择任务。', null, 6500);
        else if (recordingCompletion) showToast('另一页面更新了学习记录，请按最新清单重新打卡。', null, 6500);
      }
      state = fresh;
      dirty = false;
      renderDay();
      setStatus('saved', '已自动保存');
      if ($('plan-dialog').open) renderPlans();
      if (externalUpdate && $('history-dialog').open) openHistory();
    } catch (error) {
      if (!canApply()) return;
      setStatus('error', '载入未完成');
      if (!state) $('daily-tbody').innerHTML = `<div class="empty-state">${icon('book')}<strong>学习清单暂时没有载入</strong><p>请检查网络及存储配置，再点上方“重试”。</p></div>`;
      showError(error.message, load);
      $('task-sheet').setAttribute('aria-busy', 'false');
    } finally {
      if (request === loadRequest && state) {
        updateControls();
        if (!dirty && !savePromise && !actionBusy && $('save-status').dataset.status === 'saving') setStatus('saved', '已自动保存');
      }
    }
  }

  function refreshCloudIfIdle() {
    if (accountReloading || dirty || savePromise || actionBusy || refreshing || !cloudRefreshRevision) return;
    const revision = cloudRefreshRevision;
    cloudRefreshRevision = 0;
    if (!state || revision > state.revision) {
      refreshing = true;
      load().finally(() => {
        refreshing = false;
        refreshCloudIfIdle();
      });
    }
  }

  function queueCloudRefresh(revision) {
    cloudRefreshRevision = Math.max(cloudRefreshRevision, Number.isSafeInteger(revision) ? revision : Infinity);
    refreshCloudIfIdle();
  }

  function syncCloud() {
    cloudAccount?.sync?.().then(({ revision }) => { if (revision) queueCloudRefresh(revision); }).catch(() => {});
  }

  function reloadAccount() {
    accountReloading = true;
    if (cloudAccount?.user) document.body.hidden = true;
    window.location.reload();
  }

  async function changeAccount(action) {
    if (!cloudAccount || actionBusy || accountReloading) return;
    accountChanging = true;
    setBusy(true);
    $('cloud-form').querySelectorAll('input, button').forEach((element) => { element.disabled = true; });
    $('cloud-sign-out').disabled = true;
    $('cloud-message').textContent = '';
    try {
      await flushAutosave();
      await action();
      reloadAccount();
    } catch (error) {
      $('cloud-message').textContent = error.message;
    } finally {
      $('cloud-password').value = '';
      accountChanging = false;
      if (!accountReloading) {
        $('cloud-form').querySelectorAll('input, button').forEach((element) => { element.disabled = false; });
        $('cloud-sign-out').disabled = false;
        setBusy(false);
      }
    }
  }

  async function start() {
    if (!window.StudyCloud?.configured) {
      cloudAccount = { store: window.StudyStore.createStore(window, null, ':guest') };
      return load();
    }
    try {
      cloudAccount = await window.StudyCloud.connect();
    } catch (error) {
      showError(error.message, start);
      setStatus('error', '登录状态载入未完成');
      $('daily-tbody').textContent = '请检查同步设置后重试。';
      $('task-sheet').setAttribute('aria-busy', 'false');
      return;
    }

    const { user } = cloudAccount;
    $('cloud-button').hidden = false;
    $('cloud-button-text').textContent = user ? '云端同步' : '登录同步';
    $('cloud-status').textContent = user ? '云端记录 · 正在载入' : '访客手账 · 仅保存在此浏览器';
    $('cloud-account-name').textContent = cloudAccount.accountName || '';
    $('cloud-form').hidden = Boolean(user);
    $('cloud-signed-in').hidden = !user;
    if (user) $('offline-status').textContent = '页面可以安装到桌面，云端记录需要联网读写。';
    cloudAccount.onAccountChange(async () => {
      if (accountChanging || accountReloading) return;
      if (!user) {
        // Let an in-flight local save finish before switching to the account.
        try { await flushAutosave(); } catch { return; }
      }
      if (!accountChanging && !accountReloading) reloadAccount();
    });
    await load();
    if (user && !accountReloading) {
      syncCloud();
      cloudAccount.watch(queueCloudRefresh);
    }
  }

  function handleTaskModeChange(event) {
    const input = event.target.closest('[data-task-mode]');
    if (!input) return false;
    if (!state || actionBusy || !['single-day', 'multi-day'].includes(input.value)) return true;
    new LearningTask({ task_id: input.dataset.taskMode }).setMode(input.value);
    changed();
    if (subjectDraft && $('library-dialog').open) renderLibrary();
    flushAutosave().then(() => showToast('任务类别已保存。')).catch(() => {});
    return true;
  }



  $('daily-tbody').addEventListener('click', (event) => {
    if (actionBusy || !state) return;
    const batch = event.target.closest('button[data-action="checkin-group"]');
    if (batch) {
      event.preventDefault();
      openCompletion(JSON.parse(batch.dataset.taskIds), 'batch');
      return;
    }
    const completedSummary = event.target.closest('.completed-group > summary');
    if (completedSummary) {
      event.preventDefault();
      const panel = completedSummary.parentElement;
      const key = panel.dataset.completedGroup;
      if (panel.open) expandedDailyCompleted.delete(key);
      else expandedDailyCompleted.add(key);
      renderDay();
      [...$('daily-tbody').querySelectorAll('[data-completed-group]')].find(item => item.dataset.completedGroup === key)?.querySelector(':scope > summary').focus({ preventScroll: true });
      return;
    }
    const sectionSummary = event.target.closest('.daily-subsection-group > .daily-subsection-summary');
    if (sectionSummary) {
      event.preventDefault();
      const sectionPanel = sectionSummary.parentElement;
      const key = sectionPanel.dataset.dailySubsectionKey;
      if (sectionPanel.open) expandedDailySections.delete(key);
      else expandedDailySections.add(key);
      renderDay();
      [...$('daily-tbody').querySelectorAll('[data-daily-subsection-key]')].find(panel => panel.dataset.dailySubsectionKey === key)?.querySelector(':scope > summary').focus({ preventScroll: true });
      return;
    }
    const chapterSummary = event.target.closest('.daily-chapter-group > .daily-chapter-summary');
    if (chapterSummary) {
      event.preventDefault();
      const chapterPanel = chapterSummary.parentElement;
      const key = chapterPanel.dataset.dailyChapterKey;
      if (chapterPanel.open) expandedDailyChapters.delete(key);
      else expandedDailyChapters.add(key);
      renderDay();
      [...$('daily-tbody').querySelectorAll('[data-daily-chapter-key]')].find(panel => panel.dataset.dailyChapterKey === key)?.querySelector(':scope > summary').focus({ preventScroll: true });
      return;
    }
    if (rememberChapterNotes(event, openDailyNotes)) return;
    const button = event.target.closest('button[data-action]');
    if (!button) return;
    const { action, subject: subjectId, task: taskId } = button.dataset;
    if (action === 'choose') chooseSubject(subjectId);
    else if (action === 'choose-chapter') chooseSubject(subjectId, button.dataset.chapter);
    else if (action === 'toggle-subject') toggleSubject(subjectId);
    else if (action === 'record-actual') {
      const task = state.assignments.find((item) => item.task_id === taskId);
      if (task) openCompletion([taskId], taskMode(task) === 'multi-day' ? new LearningTask(task).completed ? 'status' : 'segment' : task.done ? 'edit' : 'complete');
    }
    else if (action === 'remove') {
      const removedSubject = state.assignments.find((assignment) => assignment.task_id === taskId)?.subject_id;
      state.assignments = state.assignments.filter((assignment) => assignment.task_id !== taskId);
      changed();
      [...document.querySelectorAll('.subject-button')].find((element) => element.dataset.subject === removedSubject)?.focus({ preventScroll: true });
    }
  });

  $('daily-tbody').addEventListener('change', (event) => {
    if (handleTaskModeChange(event)) return;
    const input = event.target.closest('input[data-task]');
    if (!input || actionBusy || !state) return;
    const assignment = state.assignments.find((item) => item.task_id === input.dataset.task);
    if (!assignment) return;
    const complete = input.checked;
    input.checked = assignment.done;
    const taskId = input.dataset.task;
    if (complete) openCompletion([taskId]);
    else undoCompletion([assignment]);
    [...document.querySelectorAll('#daily-tbody input[data-task]')].find((element) => element.dataset.task === taskId)?.focus({ preventScroll: true });
  });

  document.addEventListener('click', (event) => {
    if (event.defaultPrevented) return;
    const summary = event.target.closest('summary');
    const details = summary?.parentElement;
    if (details?.matches('details.completed-group, details.card-notes') && CardMotion.toggleFold(details)) event.preventDefault();
  });

  $('library-search').addEventListener('input', (event) => {
    if (!subjectDraft) return;
    subjectDraft.query = event.target.value;
    const draft = subjectDraft;
    window.clearTimeout(searchTimer);
    searchTimer = window.setTimeout(() => { if (subjectDraft === draft && $('library-dialog').open) renderLibrary(); }, 90);
  });
  $('library-phase').addEventListener('change', event => changeLibraryStage(event.target.value));
  $('chapter-list').addEventListener('click', (event) => {
    if (!subjectDraft || actionBusy) return;
    const summary = event.target.closest('.library-chapter-panel > summary');
    if (summary) {
      event.preventDefault();
      const panel = summary.parentElement;
      const key = panel.dataset.libraryChapterKey;
      subjectDraft.chapterFolds.set(key, !panel.open);
      subjectDraft.chapterId = key;
      const top = $('chapter-list').scrollTop;
      renderLibrary();
      $('chapter-list').scrollTop = top;
      [...$('chapter-list').querySelectorAll('[data-library-chapter-key]')].find(item => item.dataset.libraryChapterKey === key)?.querySelector(':scope > summary').focus({preventScroll:true});
      return;
    }
    const button = event.target.closest('[data-chapter]');
    if (!button) return;
    subjectDraft.chapterId = button.dataset.chapter;
    renderLibrary();
    $('chapter-content').scrollTop = 0;
    const current = [...$('chapter-list').querySelectorAll('[data-chapter]')].find((element) => element.dataset.chapter === subjectDraft.chapterId);
    const completed = current?.closest('details.completed-group');
    (completed && !completed.open ? completed.querySelector('summary') : current)?.focus({ preventScroll: true });
  });
  $('chapter-content').addEventListener('change', (event) => {
    if (handleTaskModeChange(event)) return;
    const input = event.target.closest('[data-library-task]');
    if (!input || !subjectDraft) return;
    if (input.checked) subjectDraft.selected.add(input.dataset.libraryTask);
    else subjectDraft.selected.delete(input.dataset.libraryTask);
    input.closest('.study-card').classList.toggle('is-selected', input.checked);
    updateChapterSelectionBadge();
    updateSelectionSummary();
    const chapter = subjectDraft.subject.chapters.find((item) => item.id === subjectDraft.chapterId);
    const tasks = visibleTasks(chapter).filter((task) => !libraryTaskCompleted(task.id));
    if ($('toggle-chapter')) $('toggle-chapter').textContent = tasks.every((task) => subjectDraft.selected.has(task.id)) ? '取消未完成全选' : '全选未完成';
  });
  $('chapter-content').addEventListener('click', (event) => {
    if (!subjectDraft || actionBusy) return;
    const summary = event.target.closest('.library-section-panel > summary');
    if (summary) {
      event.preventDefault();
      const panel = summary.parentElement;
      const key = panel.dataset.librarySectionKey;
      subjectDraft.sectionFolds.set(key, !panel.open);
      renderLibrary();
      [...$('chapter-content').querySelectorAll('[data-library-section-key]')].find(item => item.dataset.librarySectionKey === key)?.querySelector(':scope > summary').focus({preventScroll:true});
      return;
    }
    if (rememberChapterNotes(event, subjectDraft.openNotes)) return;
    if (!event.target.closest('#toggle-chapter') || !subjectDraft) return;
    const chapter = subjectDraft.subject.chapters.find((item) => item.id === subjectDraft.chapterId);
    const tasks = visibleTasks(chapter).filter((task) => !libraryTaskCompleted(task.id));
    const allChosen = tasks.every((task) => subjectDraft.selected.has(task.id));
    tasks.forEach((task) => allChosen ? subjectDraft.selected.delete(task.id) : subjectDraft.selected.add(task.id));
    renderLibrary();
    $('toggle-chapter')?.focus({ preventScroll: true });
  });

  $('apply-library').addEventListener('click', applyLibrary);
  $('plan-button').addEventListener('click', openPlans);
  $('plan-search').addEventListener('input', () => { planPages.clear(); renderPlans(); });
  $('plan-filter').addEventListener('change', () => { planPages.clear(); renderPlans(); });
  $('plan-phase-filter').addEventListener('change', event => {
    const subjectId = $('plan-filter').value;
    planChapterFilters.set(subjectId, event.target.value);
    planPages.set(studyPhaseKey(subjectId, event.target.value), 0);
    renderPlans();
  });
  $('plan-subject').addEventListener('change', () => { planChapterOptions(); planSectionOptions(); });
  $('plan-chapter').addEventListener('change', () => planSectionOptions());
  $('new-plan-task').addEventListener('click', () => {
    const target = planTaskTarget();
    if (!actionBusy && target) editPlanTask(null, target.subjectId, target.chapterId);
  });
  $('new-plan-subject').addEventListener('click', () => {
    if (actionBusy || !$('plan-editor-panel').hidden) return;
    editPlanSubject();
  });
  $('cancel-plan-edit').addEventListener('click', closePlanEditor);
  $('cancel-plan-chapter').addEventListener('click', closePlanEditor);
  $('cancel-plan-phase').addEventListener('click', closePlanEditor);
  $('cancel-plan-subject').addEventListener('click', closePlanEditor);
  $('plan-subject-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!state || actionBusy) return;
    try {
      const original = subjectEditing;
      if (original) {
        const current = catalogue().subjects.get(original.id);
        if (!current || current.name !== original.name || current.studyStage !== original.stage) throw new Error('该学科已在其他页面更新，请重新打开编辑。');
      }
      const id = original?.id || `custom-subject-${crypto.randomUUID()}`;
      const nextCatalogue = window.StudyStore.plan.updateSubject(planCatalogue, { id, name: $('plan-subject-name').value, study_stage: $('plan-subject-stage').value });
      await savePlan(nextCatalogue, original ? '学科属性已保存。' : '学科已创建。');
      $('plan-filter').value = id;
      $('plan-search').value = '';
      closePlanEditor();
      $('plan-filter').focus({ preventScroll: true });
    } catch (error) { planError(error); }
  });
  $('plan-chapter-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!sectionDraft || actionBusy) return;
    const {subjectId, originalName} = sectionDraft;
    const chapterId = $('plan-chapter-phase').value;
    try {
      const nextCatalogue = window.StudyStore.plan.updateSection(planCatalogue, {subject_id:subjectId,chapter_id:chapterId,name:$('plan-chapter-title').value,...(originalName !== undefined ? {original_name:originalName} : {})});
      await savePlan(nextCatalogue, originalName ? '小章节已保存。' : '小章节已创建。');
      $('plan-filter').value = subjectId;
      $('plan-search').value = '';
      closePlanEditor();
    } catch (error) { planError(error); }
  });
  $('plan-phase-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!chapterDraft || actionBusy) return;
    const {subjectId,id,original} = chapterDraft;
    try {
      if (original) {
        const current = catalogue().subjects.get(subjectId)?.chapters.find(chapter => chapter.id === id);
        if (!current || current.title !== original.title || current.phase !== original.phase) throw new Error('该大章节已在其他页面更新，请重新打开编辑。');
      }
      const nextCatalogue = window.StudyStore.plan.updateChapter(planCatalogue, {id,subject_id:subjectId,title:$('plan-phase-name').value,phase:original?.phase || ''});
      await savePlan(nextCatalogue, original ? '大章节已保存。' : '大章节已创建。');
      $('plan-filter').value = subjectId;
      planChapterFilters.set(subjectId, id);
      $('plan-search').value = '';
      closePlanEditor();
    } catch (error) { planError(error); }
  });
  $('confirm-plan-delete').addEventListener('click', async () => {
    if (!planDeleteDraft || actionBusy) return;
    const { payload, revision } = planDeleteDraft;
    $('plan-delete-error').textContent = '';
    try {
      await mutatePlan('DELETE', payload, revision);
      closeDialog('plan-delete-dialog');
      if (payload.task_id && planEditing === payload.task_id) closePlanEditor();
      const phaseFilter = $('plan-phase-filter');
      const filter = (payload.chapter_id || payload.phase) && !phaseFilter.disabled ? phaseFilter : $('plan-filter');
      filter.focus({ preventScroll: true });
      showToast(payload.phase || payload.chapter_id ? '大章节已删除。' : '任务已删除。');
    } catch (error) {
      if ($('plan-delete-dialog').open) $('plan-delete-error').textContent = error.message;
      else planError(error);
    }
  });
  $('confirm-backup-restore').addEventListener('click', async () => {
    if (!backupRestoreDraft || actionBusy) return;
    const { value, replace, revision } = backupRestoreDraft;
    $('backup-restore-error').textContent = '';
    try {
      await commitJournalChange(() => recordStore().importBackup(value, { replace, revision }), revision);
      closeDialog('backup-restore-dialog');
      if ($('plan-dialog').open) closePlanEditor();
      showToast(replace ? '完整手账已还原。' : '备份已合并。');
    } catch (error) { $('backup-restore-error').textContent = error.message; }
  });
  $('plan-form').addEventListener('submit', async event => {
    event.preventDefault();
    if (!state || actionBusy) return;
    $('save-plan-task').disabled = true;
    $('plan-message').textContent = '';
    const task = {
      ...newPlanTask($('plan-subject').value, $('plan-task-title').value, $('plan-detail').value),
      chapter_id: $('plan-chapter').value,
      section_name: $('plan-section').value,
      estimated_minutes: $('plan-estimated').value === '' ? null : $('plan-estimated').valueAsNumber,
      task_mode: $('plan-task-mode').value,
    };
    try {
      const original = catalogue().plan.get(planEditing);
      if (planEditing && !original) throw new Error('该任务已删除，请取消编辑。');
      if (original && planTaskFingerprint(original) !== planEditBaseline) throw new Error('该任务已在其他页面更新，请取消编辑后重新打开。');
      if (task.estimated_minutes !== null && (!Number.isFinite(task.estimated_minutes) || task.estimated_minutes < 0 || task.estimated_minutes > 525600)) throw new Error('请填写有效的计划分钟数。');
      if (!task.chapter_id) throw new Error('请选择大章节。');
      const entry = { ...task, task_id: planEditing || task.task_id };
      const modeTaskId = original && (original.task_mode || 'single-day') !== entry.task_mode ? entry.task_id : undefined;
      await savePlan(window.StudyStore.plan.update(planCatalogue, entry), '计划任务已保存。', modeTaskId);
      closePlanEditor();
    } catch (error) { planError(error); }
    finally { $('save-plan-task').disabled = false; }
  });
  $('plan-list').addEventListener('click', event => {
    if (!state || actionBusy) return;
    const chapterSummary = event.target.closest('.plan-chapter-panel > summary');
    const sectionSummary = event.target.closest('.plan-section-panel > summary');
    if (chapterSummary || sectionSummary) {
      event.preventDefault();
      const panel = (chapterSummary || sectionSummary).parentElement;
      const attribute = chapterSummary ? 'planChapterKey' : 'planSectionKey';
      const key = panel.dataset[attribute];
      const folds = chapterSummary ? planFoldState : planSectionFolds;
      const top = panel.closest('.plan-column-cards').scrollTop;
      folds.set(key, !panel.open);
      renderPlans();
      const selector = chapterSummary ? '[data-plan-chapter-key]' : '[data-plan-section-key]';
      const fresh = [...$('plan-list').querySelectorAll(selector)].find(item => item.dataset[attribute] === key);
      if (fresh) {
        fresh.closest('.plan-column-cards').scrollTop = top;
        fresh.querySelector(':scope > summary').focus({preventScroll:true});
      }
      return;
    }
    if (rememberChapterNotes(event, planOpenNotes)) return;
    if (!$('plan-editor-panel').hidden) return;
    const columnButton = event.target.closest('[data-board-action]');
    if (columnButton) {
      const subjectId = columnButton.closest('[data-board-subject]').dataset.boardSubject;
      const action = columnButton.dataset.boardAction;
      const subject = catalogue().subjects.get(subjectId);
      const panel = columnButton.closest('[data-plan-chapter-key]');
      const chapterId = columnButton.closest('[data-board-chapter-id]')?.dataset.boardChapterId;
      const chapter = subject.chapters.find(item => item.id === chapterId);
      const sectionName = columnButton.closest('[data-board-section-name]')?.dataset.boardSectionName;
      if (action === 'new') editPlanTask(null, subjectId, chapterId, sectionName || '');
      else if (action === 'new-chapter' && chapter) editPlanSection(subject, chapter);
      else if (action === 'rename-section' && chapter && sectionName) editPlanSection(subject, chapter, sectionName);
      else if (action === 'edit-subject') editPlanSubject(subject);
      else if (action === 'new-phase') editPlanChapter(subject);
      else if (action === 'rename-chapter' || action === 'delete-chapter') {
        if (!chapter) return;
        if (action === 'delete-chapter') confirmPlanDelete({ subject_id: subjectId, chapter_id: chapterId }, chapter.title, chapter.tasks.length);
        else if (chapter.id.startsWith('custom-chapter-')) editPlanChapter(subject, chapter);
      } else if (action === 'next' || action === 'previous') {
        const key = panel.dataset.planChapterKey;
        planPages.set(key, (planPages.get(key) || 0) + (action === 'next' ? 1 : -1));
        renderPlans();
      }
      return;
    }
    const button = event.target.closest('[data-plan-action]');
    if (!button) return;
    const task = catalogue().plan.get(button.closest('[data-plan-task]')?.dataset.planTask);
    if (!task) return;
    $('plan-message').textContent = '';
    const action = button.dataset.planAction;
    if (action === 'edit') {
      editPlanTask(task);
    } else if (action === 'remove') {
      confirmPlanDelete({ task_id: task.task_id }, task.title);
    } else if (action === 'add' && !state.assignments.some(item => item.task_id === task.task_id)) {
      if (state.assignments.length >= window.StudyStore.MAX_TASKS) { planError(new Error('今日任务已达上限。')); return; }
      const subject = catalogue().subjects.get(task.subject_id);
      const chapter = catalogue().chapters.get(task.chapter_id);
      const remarks = subject.supportsLearningInfo ? subject.taskNotes(task, chapter).join('\n') : task.remarks || '';
      state.assignments = [...state.assignments, { ...task, ...subject.learningInfo(task), remarks, subject_name: subject.name, task_mode: taskMode(task), done: false }];
      changed();
      renderPlans();
      flushAutosave().then(() => showToast('已加入今日清单。')).catch(planError);
    }
  });
  $('plan-list').addEventListener('dragstart', event => {
    const card = event.target.closest('[data-plan-task]');
    if (!card || actionBusy || !$('plan-editor-panel').hidden) { event.preventDefault(); return; }
    planDraggedTask = card.dataset.planTask;
    event.dataTransfer.setData('application/x-study-plan-task', planDraggedTask);
    event.dataTransfer.effectAllowed = 'move';
    card.classList.add('is-dragging');
  });
  $('plan-list').addEventListener('dragover', event => {
    const chapter = event.target.closest('[data-board-chapter-id]');
    if (!chapter || !planDraggedTask || actionBusy) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    chapter.classList.add('is-drop-target');
  });
  $('plan-list').addEventListener('dragleave', event => {
    const chapter = event.target.closest('[data-board-chapter-id]');
    if (chapter && !chapter.contains(event.relatedTarget)) chapter.classList.remove('is-drop-target');
  });
  $('plan-list').addEventListener('dragend', () => {
    planDraggedTask = null;
    $('plan-list').querySelectorAll('.is-dragging,.is-drop-target').forEach(element => element.classList.remove('is-dragging', 'is-drop-target'));
  });
  $('plan-list').addEventListener('drop', event => {
    const chapter = event.target.closest('[data-board-chapter-id]');
    if (!chapter || !planDraggedTask || actionBusy) return;
    event.preventDefault();
    chapter.classList.remove('is-drop-target');
    const task = catalogue().plan.get(planDraggedTask);
    planDraggedTask = null;
    if (!task) return;
    const subjectId = chapter.closest('[data-board-subject]').dataset.boardSubject;
    const chapterId = chapter.dataset.boardChapterId;
    if (chapterId === task.chapter_id) return;
    savePlan(window.StudyStore.plan.update(planCatalogue, { ...task, subject_id: subjectId, chapter_id: chapterId }), '任务已移动。').catch(planError);
  });
  $('download-default-plan').addEventListener('click', async event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const { href, download } = event.currentTarget;
    try {
      const response = await fetch(href);
      if (!response.ok) throw new Error('默认计划暂时无法下载，请稍后重试。');
      downloadFile(await response.blob(), download);
    } catch {
      planError(new Error('默认计划暂时无法下载，请稍后重试。'));
    }
  });
  $('download-plan').addEventListener('click', exportJournal);
  $('download-plan-template').addEventListener('click', () => {
    if (!state) return;
    downloadBackup(window.StudyStore.plan.pack(planCatalogue), `学习计划_${state.date}.json`);
  });
  $('upload-plan').addEventListener('click', () => $('plan-file').click());
  $('plan-file').addEventListener('change', event => importJournalFile(event, true));
  $('completion-fields').addEventListener('click', async (event) => {
    const button = event.target.closest('[data-undo-segment]');
    if (!button || !completionDraft || actionBusy || completionDraft.version !== changeVersion) return;
    const id = button.dataset.undoSegment;
    const task = state.assignments.find(item => item.task_id === id);
    if (!task || taskMode(task) !== 'multi-day') return;
    new LearningTask(task).undoLastCheckin();
    closeDialog('completion-dialog');
    changed();
    try { await flushAutosave(); openCompletion([id], 'segment'); showToast('已撤销最后一段，其余学习记录保留。'); }
    catch { showToast('撤销尚未保存，请查看页面提示后重试。'); }
  });
  $('completion-form').addEventListener('submit', (event) => { event.preventDefault(); saveCompletion(); });
  $('manage-plan-button').addEventListener('click', openPlans);
  $('data-button').addEventListener('click', () => {
    openDialog('data-dialog');
    updateDirectoryInfo();
  });
  $('backup-button').addEventListener('click', exportJournal);
  $('import-button').addEventListener('click', () => { if (!actionBusy) $('backup-file').click(); });
  $('backup-file').addEventListener('change', event => importJournalFile(event));
  $('directory-button').addEventListener('click', async () => {
    try {
      const result = await window.StudyImage.chooseDirectory();
      await updateDirectoryInfo();
      if (!result?.cancelled) showToast(`图片保存位置已设置。${result.warning || ''}`, null, result.warning ? 10000 : 5000);
    } catch (error) { showToast(`没有更改保存位置：${error.message}`, null, 7000); }
  });
  $('clear-directory-button').addEventListener('click', async () => {
    try { await window.StudyImage.clearDirectory(); await updateDirectoryInfo(); showToast('已恢复普通下载。'); }
    catch (error) { showToast(error.message, null, 7000); }
  });
  window.addEventListener('study-store-changed', event => {
    queueCloudRefresh(event.detail?.revision);
  });
  $('cloud-button').addEventListener('click', () => {
    if (actionBusy) return;
    $('cloud-message').textContent = '';
    openDialog('cloud-dialog');
  });
  $('cloud-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (!cloudAccount?.user) changeAccount(() => cloudAccount.signIn($('cloud-identifier').value.trim(), $('cloud-password').value));
  });
  $('cloud-sign-out').addEventListener('click', () => {
    if (cloudAccount?.user) changeAccount(() => cloudAccount.signOut());
  });
  $('cloud-use-remote').addEventListener('click', () => {
    changeAccount(async () => {
      const revision = state.revision;
      downloadBackup(await recordStore().exportBackup());
      await cloudAccount.useCloud(revision);
    });
  });
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    installPrompt = event;
    $('install-button').hidden = false;
  });
  $('install-button').addEventListener('click', async () => {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice;
    if (choice.outcome === 'accepted') showToast('已添加桌面入口，以后可以直接打开。');
    installPrompt = null;
    $('install-button').hidden = true;
  });
  window.addEventListener('appinstalled', () => { installPrompt = null; $('install-button').hidden = true; });
  $('history-button').addEventListener('click', openHistory);
  $('history-query').addEventListener('toggle', () => {
    if ($('history-query').open) loadHistoryChapters();
  });
  $('history-query-subject').addEventListener('change', loadHistoryChapters);
  $('history-query-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!state || actionBusy) return;
    const values = [...new FormData(event.currentTarget)].filter(([, value]) => value.trim());
    runHistoryQuery(new URLSearchParams(values));
  });
  $('clear-history-query').addEventListener('click', () => {
    $('history-query-form').reset();
    historyQuery = null;
    historyRequest += 1;
    loadHistoryChapters();
    openHistory();
  });
  $('history-previous').addEventListener('click', () => {
    if (historyQuery && !actionBusy) runHistoryQuery(historyQuery.query, Math.max(0, historyQuery.offset - historyQuery.limit));
  });
  $('history-next').addEventListener('click', () => {
    if (historyQuery && !actionBusy && historyQuery.offset + historyQuery.limit < historyQuery.total) {
      runHistoryQuery(historyQuery.query, historyQuery.offset + historyQuery.limit);
    }
  });
  $('history-list').addEventListener('click', (event) => {
    const button = event.target.closest('[data-history-date]');
    if (button) selectHistoryDate(button.dataset.historyDate);
  });
  $('history-content').addEventListener('click', event => {
    if (event.target.closest('#retry-history') && historyDate) { selectHistoryDate(historyDate); return; }
    if (!historyRecord) return;
    const chapterSummary = event.target.closest('.daily-chapter-summary');
    const sectionSummary = event.target.closest('.daily-subsection-summary');
    if (!chapterSummary && !sectionSummary) return;
    event.preventDefault();
    const panel = (chapterSummary || sectionSummary).parentElement;
    const key = chapterSummary ? panel.dataset.dailyChapterKey : panel.dataset.dailySubsectionKey;
    const expanded = chapterSummary ? expandedDailyChapters : expandedDailySections;
    if (panel.open) expanded.delete(key); else expanded.add(key);
    const top = $('history-content').scrollTop;
    renderHistoryRecord(historyRecord);
    $('history-content').scrollTop = top;
  });
  $('export-button').addEventListener('click', () => exportDay(state.date, true));
  $('export-history-button').addEventListener('click', () => { if (historyDate) exportDay(historyDate, historyDate === state.date); });
  $('retry-button').addEventListener('click', async () => {
    if (!errorRetry) return;
    $('retry-button').disabled = true;
    try { await errorRetry(); } catch {} finally { $('retry-button').disabled = false; }
  });
  $('toast-close').addEventListener('click', () => { $('toast').hidden = true; });
  $('toast-action').addEventListener('click', () => { if (toastAction) toastAction(); });
  document.querySelectorAll('[data-close]').forEach((button) => button.addEventListener('click', () => closeDialog(button.dataset.close)));
  document.querySelectorAll('dialog').forEach((dialog) => {
    dialog.addEventListener('click', (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
    });
    dialog.addEventListener('close', () => {
      if (dialog.id === 'history-dialog') {
        historyRequest += 1;
        historyFacetRequest += 1;
        historyQuery = null;
        historyRecord = null;
      }
      if (dialog.id === 'completion-dialog') completionDraft = null;
      if (dialog.id === 'plan-delete-dialog') planDeleteDraft = null;
      if (dialog.id === 'backup-restore-dialog') backupRestoreDraft = null;
      if (dialog.contains($('toast'))) {
        $('toast').hidden = true;
        $('toast').classList.remove('toast-in-dialog');
        document.body.append($('toast'));
      }
      const opener = dialogOpeners.get(dialog.id);
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    });
  });
  window.addEventListener('beforeunload', (event) => {
    if (!dirty || accountReloading) return;
    event.preventDefault();
    event.returnValue = '';
  });
  let resizeFrame;
  window.addEventListener('resize', () => {
    window.cancelAnimationFrame(resizeFrame);
    resizeFrame = window.requestAnimationFrame(fitJournalWidth);
  });
  document.fonts?.ready.then(fitJournalWidth);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && dirty) flushAutosave().catch(() => {});
    if (document.visibilityState === 'visible') {
      if (state && state.date !== window.StudyStore.studyDate()) queueCloudRefresh();
      syncCloud();
    }
  });
  window.addEventListener('online', () => {
    if (!cloudAccount?.user) return;
    if (dirty) flushAutosave().catch(() => {});
    syncCloud();
  });
  window.addEventListener('study-cloud-status', event => {
    $('cloud-status').textContent = event.detail;
    $('cloud-button').title = event.detail;
    $('cloud-use-remote').hidden = !event.detail.startsWith('同步冲突');
  });
  window.setInterval(() => {
    if (state && state.date !== window.StudyStore.studyDate()) queueCloudRefresh();
  }, 1000);
  if ('serviceWorker' in navigator && window.isSecureContext) {
    window.addEventListener('load', async () => {
      try {
        await navigator.serviceWorker.register(new URL('./sw.js', document.baseURI), { scope: './' });
        await navigator.serviceWorker.ready;
        if (!cloudAccount?.user) $('offline-status').textContent = '本机记录支持离线使用。可以收藏这个网址，或通过浏览器菜单安装到桌面。';
      } catch {
        if (!cloudAccount?.user) $('offline-status').textContent = '把这个网址收藏起来，之后联网打开就能继续打卡。';
      }
    });
  }
  start();
})();
