'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const models = require('../study/learning-model.js');
const storage = require('../study/storage.js');
const time = require('../study/study-time.js');
const app = fs.readFileSync(require('node:path').join(__dirname, '../study/app.js'), 'utf8');
const prefix = app.slice(0, app.indexOf("\n  $('daily-tbody').addEventListener"));

function subject(id) {
  return { id, name: id.toUpperCase(), sections: {
    '1.1 第一节': { difficulty: '☆', remarks: ['第一节备注', '任务甲备注'], learning_tasks: [`${id}-a`] },
    '1.2 第二节': { difficulty: '☆☆', remarks: '第二节备注', learning_tasks: [`${id}-b`] },
  }, chapters: [{ id: `${id}-chapter`, title: '第一章', phase: '基础', remarks: '章节通用备注', tasks: [
    { id: `${id}-a`, title: '任务甲', remarks: '任务甲备注\n任务甲备注\n小题考频：3；大题考频：0', estimated_minutes: 10 },
    { id: `${id}-b`, title: '任务乙', remarks: '任务乙备注', estimated_minutes: 20 },
  ] }] };
}

for (const id of ['ds', 'co', 'os', 'cn']) {
  test(`${id.toUpperCase()} notes belong to the matching task card in daily, picker and plan views`, () => {
    const raw = { subjects: [subject(id)] };
    const context = vm.createContext({ raw, window: { StudyModels: models, StudyTime: time, StudyStore: storage } });
    vm.runInContext(prefix + `
      applyCatalogue(raw);
      const subject = library[0], chapter = subject.chapters[0];
      state = normaliseState({date:'2026-12-09', revision:1, assignments:chapter.tasks.map(task => ({...task, task_id:task.id, subject_id:subject.id, chapter_id:chapter.id, chapter_title:chapter.title, done:false}))});
      expandedDailyChapters.add(studyPhaseKey(subject.id, chapter.id));
      planFoldState.set(studyPhaseKey(subject.id, chapter.id), true);
      for (const name of subject.chapterSections(chapter)) {
        expandedDailySections.add(studyPhaseKey(subject.id, chapter.id + '::' + (name || '未分小节')));
        planSectionFolds.set(studyPhaseKey(studyPhaseKey(subject.id, chapter.id), name), true);
      }
      globalThis.result = {
        daily: dailyPhasesMarkup(subject, state.assignments),
        picker: chapter.tasks.map(task => new LibraryTaskCardView(task, {compact:true,grouped:true}).render()),
        plan: renderPlanChapter({chapter, tasks:window.StudyStore.plan.entries(raw)}, {subject,locked:false,planned:new Set()}),
        history: new HistoryTaskCardView({...state.assignments[0],remarks:'归档时的备注'}, {compact:true}).render(),
        locked: renderPlanChapter({chapter,tasks:window.StudyStore.plan.entries(raw)}, {subject,locked:true,planned:new Set()})
      };
    })();`, context);
    const { result } = context;
    const daily = [...result.daily.matchAll(/<li\b[\s\S]*?<\/li>/g)].map(match => match[0]);
    const plan = [...result.plan.matchAll(/<article\b[\s\S]*?<\/article>/g)].map(match => match[0]);
    for (const cards of [daily, result.picker, plan]) {
      assert.equal(cards.length, 2);
      assert.match(cards[0], /class="card-notes"/);
      assert.match(cards[0], /第一节备注/);
      assert.match(cards[0], /章节通用备注/);
      assert.equal((cards[0].match(/任务甲备注/g) || []).length, 1);
      assert.doesNotMatch(cards[0], /第二节备注|任务乙备注|小题考频：3；/);
      assert.match(cards[1], /第二节备注/);
      assert.doesNotMatch(cards[1], /第一节备注|任务甲备注/);
    }
    assert.doesNotMatch(result.daily, /daily-learning-notes|study-chapter-notes/);
    assert.doesNotMatch(result.plan, /plan-chapter-notes/);
    assert.match(result.history, /归档时的备注/);
    assert.doesNotMatch(result.history, /章节通用备注|第一节备注/);
    for (const match of result.locked.matchAll(/<button\b[^>]*data-plan-action[^>]*>/g)) assert.match(match[0], /disabled/);
  });
}

test('note merging retains multiline text and removes duplicate metrics', () => {
  const data = subject('ds');
  const model = models.createSubject(data);
  const task = {...data.chapters[0].tasks[0], remarks:'<script>学习</script>\n任务甲备注\n任务甲备注'};
  assert.deepEqual(model.taskNotes(task, data.chapters[0]), ['<script>学习</script>', '任务甲备注', '章节通用备注', '第一节备注']);
  assert.deepEqual(model.taskNotes({...task, detail:'<script>学习</script>\n任务甲备注'}, null), ['第一节备注']);
});
