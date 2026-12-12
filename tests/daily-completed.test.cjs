'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const models = require('../study/learning-model.js');
const time = require('../study/study-time.js');
const source = fs.readFileSync(require('node:path').join(__dirname, '../study/app.js'), 'utf8');
const prefix = source.slice(0, source.indexOf("\n  $('daily-tbody').addEventListener"));
const raw = {subjects:[{id:'ds',name:'数据结构',chapters:[{id:'ch',title:'第一章',phase:'基础',tasks:[
  {id:'a',title:'任务甲',section_name:'第一节',estimated_minutes:10},
  {id:'b',title:'任务乙',section_name:'第一节',estimated_minutes:20},
  {id:'c',title:'多日任务',section_name:'第二节',estimated_minutes:30,task_mode:'multi-day',remarks:'多日备注'},
  {id:'d',title:'未安排任务',section_name:'第二节',estimated_minutes:40},
]}]}]};
function fixture() {
  const context = vm.createContext({raw,window:{StudyModels:models,StudyTime:time}});
  vm.runInContext(prefix + `
    library=raw.subjects.map(window.StudyModels.createSubject);
    state=normaliseState({date:'2026-12-12',revision:1,assignments:library[0].chapters[0].tasks.slice(0,3).map(task=>({...task,task_id:task.id,subject_id:'ds',chapter_id:'ch',chapter_title:'第一章',done:task.id!=='a',actual_minutes:task.id!=='a'?7:null}))});
    expandedSubjects.add('ds');
    globalThis.f={
      html:()=>subjectGroupsMarkup(state.assignments),
      export:()=>subjectGroupsMarkup(state.assignments,{exporting:true}),
      open:()=>expandedDailyCompleted.add(studyPhaseKey(state.date,'ds')),
      chapter:()=>expandedDailyChapters.add(studyPhaseKey('ds','ch')),
      section:()=>expandedDailySections.add(studyPhaseKey('ds','ch::第一节')),
      undo:()=>{state.assignments[1].done=false;state.assignments[1].actual_minutes=null;changeVersion++;},
      finishAll:()=>{state.assignments[0].done=true;changeVersion++;},
      snapshot:()=>JSON.stringify(state),
      multiCompleted:()=>new LearningTask(state.assignments[2]).completed
    };
  })();`, context);
  return context.f;
}
test('daily checked-in cards share one counted fold, including ongoing multi-day tasks',()=>{
  const f=fixture(); const before=f.snapshot(); const html=f.html();
  assert.equal((html.match(/data-completed-group=/g)||[]).length,1);
  assert.match(html,/completed-group-count">2<\/span>/);
  assert.doesNotMatch(html,/<details[^>]*\bopen\b|data-card-key/);
  assert.equal(f.multiCompleted(),false,'today checked-in is not overall multi-day completion');
  assert.equal(f.snapshot(),before,'rendering must not change snapshots');
  f.open(); const opened=f.html();
  assert.match(opened,/<details class="completed-group"[^>]*\bopen\b/);
  assert.match(opened,/data-card-key="daily:b"/);
  assert.match(opened,/data-card-key="daily:c"/);
  assert.match(opened,/多日备注/);
  assert.match(opened,/第一章 · 第二节/,'completed cards retain both chapter and subsection context');
  assert.doesNotMatch(opened,/<details class="card-notes"[^>]*\bopen\b/);
  f.undo(); const undone=f.html();
  assert.match(undone,/completed-group-count">1<\/span>/);
  assert.doesNotMatch(undone,/data-card-key="daily:b"/);
  assert.match(undone,/<details class="completed-group"[^>]*\bopen\b/,'open state survives undo/rerender');
});
test('batch actions remain on closed chapter and subsection headings and exclude checked-in or unassigned tasks',()=>{
  const f=fixture(); const closed=f.html();
  assert.match(closed,/<summary class="daily-chapter-summary">[\s\S]*data-action="checkin-group"/);
  assert.match(closed,/data-task-ids="\[&quot;a&quot;\]"/);
  assert.doesNotMatch(closed,/&quot;b&quot;|&quot;c&quot;|&quot;d&quot;|data-card-key/);
  f.chapter(); const section=f.html();
  assert.match(section,/<summary class="daily-subsection-summary">[\s\S]*data-action="checkin-group"/);
  assert.doesNotMatch(section,/<details class="daily-subsection-group"[^>]*\bopen\b|data-card-key/);
  f.section(); assert.match(f.html(),/data-card-key="daily:a"/);
  f.finishAll(); const done=f.html();
  assert.doesNotMatch(done,/daily-chapter-group|data-action="checkin-group"/);
  assert.match(done,/completed-group-count">3<\/span>/);
});
test('export expands the completed fold and preserves all tasks, remarks, times and chapter context',()=>{
  const f=fixture(); const html=f.export();
  assert.equal((html.match(/data-card-key=/g)||[]).length,3);
  assert.match(html,/<details class="completed-group"[^>]*\bopen\b/);
  assert.match(html,/<details class="card-notes" open/);
  assert.match(html,/多日备注|第一章/);
  assert.match(html,/实际用时：7分钟/);
  assert.doesNotMatch(html,/data-action="checkin-group"/);
});
test('chapter click handlers prioritize batch buttons and daily fold state over native summary toggles',()=>{
  const handler=source.slice(source.indexOf("\n  $('daily-tbody').addEventListener('click'"),source.indexOf("\n  $('daily-tbody').addEventListener('change'"));
  assert.ok(handler.indexOf('button[data-action="checkin-group"]')<handler.indexOf('.daily-subsection-group >'));
  assert.match(handler,/openCompletion\(JSON.parse\(batch.dataset.taskIds\), 'batch'\)/);
  assert.match(source,/body.innerHTML = dailySubjectTasksMarkup\(subject, tasks\)/);
});
