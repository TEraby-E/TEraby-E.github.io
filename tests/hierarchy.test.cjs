'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const models = require('../study/learning-model.js');
const store = require('../study/storage.js');
const time = require('../study/study-time.js');
const library = require('../study/data/library.json');
const source = fs.readFileSync(path.join(__dirname,'../study/app.js'),'utf8');
const prefix = source.slice(0,source.indexOf("\n  $('daily-tbody').addEventListener"));
const raw = {version:3,subjects:[{id:'ds',name:'数据结构',study_stage:'基础一轮',sections:{
  '1.1 概念':{difficulty:'☆☆',exam_frequency:{small:8,large:0},remarks:['小节备注'],learning_tasks:['a','b']},
},chapters:[{id:'chapter-a',title:'第一章 绪论',phase:'基础一轮',tasks:[
  {id:'a',title:'概念学习',estimated_minutes:20,remarks:'任务备注',estimate_group:'shared'},
  {id:'b',title:'共享练习',estimated_minutes:20,estimate_group:'shared'},
]},{id:'chapter-b',title:'第二章 练习',phase:'第二轮',tasks:[{id:'c',title:'第二轮任务',estimated_minutes:0}]}]}]};

function appFixture({pending = false} = {}) {
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id,{id,innerHTML:'',value:'',hidden:true,open:false,dataset:{},style:{},
      querySelectorAll:()=>[],querySelector:()=>null,contains:()=>false,setAttribute(){},classList:{toggle(){}},append(){}});
    return nodes.get(id);
  };
  const context = vm.createContext({raw,pending,document:{getElementById:element,querySelectorAll:()=>[],querySelector:()=>null,activeElement:null,body:{append(){}}},window:{StudyModels:models,StudyTime:time,StudyStore:store,clearTimeout(){},setTimeout(){return 0;}}});
  vm.runInContext(prefix+`
    applyCatalogue(raw);
    state=normaliseState({date:'2026-12-10',revision:1,assignments:library[0].chapters.flatMap(chapter=>chapter.tasks.map(task=>({...task,task_id:task.id,subject_id:'ds',chapter_id:chapter.id,chapter_title:chapter.title,done:!pending&&task.id!=='c',actual_minutes:!pending&&task.id!=='c'?7:null})))});
    globalThis.render={
      day:()=>subjectGroupsMarkup(state.assignments),
      expandSubject:()=>expandedSubjects.add('ds'),
      expandChapter:()=>expandedDailyChapters.add(studyPhaseKey('ds','chapter-a')),
      expandSection:()=>expandedDailySections.add(studyPhaseKey('ds','chapter-a::1.1 概念')),
      export:()=>subjectGroupsMarkup(state.assignments,{exporting:true}),
      tags:()=>learningTagsMarkup(library[0],state.assignments.slice(0,2)),
      plan:()=>renderPlanChapter({chapter:library[0].chapters[0],tasks:window.StudyStore.plan.entries(raw).slice(0,2)},{subject:library[0],locked:false,planned:new Set()}),
      picker:()=>{subjectDraft={subject:library[0],selected:new Set(),chapterId:'chapter-a',query:'',phase:'基础一轮',chapterFolds:new Map(),sectionFolds:new Map(),openNotes:new Set()};renderLibrary();},
      searchPlan:()=>{$('plan-search').value='概念';renderPlans();},
      history:()=>renderHistoryRecord({date:'2026-12-09',assignments:state.assignments})
    };
  })();`,context);
  return {render:context.render,element};
}

test('subject stages are editable properties, preserving every existing chapter and task',()=>{
  const ds = library.subjects.find(subject=>subject.id==='ds');
  const changed = store.plan.updateSubject(library,{id:'ds',name:ds.name,study_stage:'第二轮'});
  assert.equal(changed.subjects.find(subject=>subject.id==='ds').study_stage,'第二轮');
  assert.deepEqual(changed.subjects.find(subject=>subject.id==='ds').chapters,ds.chapters);
  assert.deepEqual(changed.subjects.find(subject=>subject.id==='ds').sections,ds.sections);
  assert.equal(ds.study_stage,undefined,'the original catalogue must not be mutated');
  const custom = store.plan.updateSubject(changed,{id:'custom-subject-test',name:'测试学科',study_stage:'强化'});
  assert.equal(models.createSubject(custom.subjects.at(-1)).studyStage,'强化');
  for(const study_stage of [[],{},1,'x'.repeat(201)]) assert.throws(()=>store.plan.updateSubject(changed,{id:'ds',name:ds.name,study_stage}),/学科性质/);
});

test('custom subject properties remain visible even when tasks have no phase',()=>{
  const context=vm.createContext({window:{StudyModels:models,StudyTime:time}});
  vm.runInContext(prefix+`
    library=[window.StudyModels.createSubject({id:'custom-subject-test',name:'测试学科',study_stage:'强化',chapters:[{id:'custom-chapter-test',title:'第一章',phase:'',tasks:[{id:'custom-task',title:'任务',estimated_minutes:10}]}]})];
    state=normaliseState({date:'2026-12-12',revision:1,assignments:[]});
    globalThis.label=subjectGroupsMarkup([]);
    state.subject_phases['custom-subject-test']='';
    globalThis.changedLabel=subjectGroupsMarkup([]);
  })();`,context);
  assert.match(context.label,/class="subject-property">强化/);
  assert.doesNotMatch(context.changedLabel,/class="subject-property">强化/);
});

test('subject properties survive plan export and conservative merging',()=>{
  const changed = store.plan.updateSubject(raw,{id:'ds',name:'数据结构',study_stage:'强化'});
  const restored = store.plan.unpack(store.plan.pack(changed));
  assert.equal(restored.subjects[0].study_stage,'强化');
  const legacy = structuredClone(raw); delete legacy.subjects[0].study_stage;
  assert.equal(store.plan.merge(legacy,restored).subjects[0].study_stage,'强化');
  assert.equal(store.plan.merge(raw,restored).subjects[0].study_stage,'基础一轮','merging must preserve an existing explicit property');
});

test('new empty subsections persist through templates, merging, and task creation',()=>{
  const changed = store.plan.updateSection(raw,{subject_id:'ds',chapter_id:'chapter-a',name:'1.2 算法'});
  assert.ok(changed.subjects[0].chapters[0].sections.includes('1.2 算法'));
  assert.deepEqual(changed.subjects[0].chapters[0].tasks,raw.subjects[0].chapters[0].tasks);
  assert.ok(store.plan.unpack(store.plan.pack(changed)).subjects[0].chapters[0].sections.includes('1.2 算法'));
  assert.ok(store.plan.merge(raw,changed).subjects[0].chapters[0].sections.includes('1.2 算法'));
  const withTask = store.plan.update(changed,{task_id:'custom-test',subject_id:'ds',chapter_id:'chapter-a',section_name:'1.2 算法',title:'新任务',detail:'',estimated_minutes:0});
  const task = store.plan.entries(withTask).find(task=>task.task_id==='custom-test');
  assert.equal(task.section_name,'1.2 算法');
  assert.equal(task.estimated_minutes,0);
  assert.throws(()=>store.plan.updateSection(changed,{subject_id:'ds',chapter_id:'chapter-a',name:'1.2 算法'}),/同名/);
});

test('renaming a subsection keeps task IDs, original durations, difficulty and frequency',()=>{
  const changed = store.plan.updateSection(raw,{subject_id:'ds',chapter_id:'chapter-a',original_name:'1.1 概念',name:'1.1 基本概念'});
  const model = models.createSubject(changed.subjects[0]);
  for(const task of changed.subjects[0].chapters[0].tasks){
    assert.equal(task.section_name,'1.1 基本概念');
    assert.equal(task.estimated_minutes,20);
    assert.equal(model.learningInfo(task).difficulty,'☆☆');
    assert.deepEqual(model.learningInfo(task).exam_frequency,{small:8,large:0});
  }
  assert.deepEqual(changed.subjects[0].chapters[0].tasks.map(task=>task.id),['a','b']);
});

test('renaming into an existing section name retains the old task metrics',()=>{
  const source=structuredClone(raw);
  source.subjects[0].sections['1.2 其他章节']={difficulty:'☆☆☆☆☆',exam_frequency:{small:99,large:99},learning_tasks:[]};
  const changed=store.plan.updateSection(source,{subject_id:'ds',chapter_id:'chapter-a',original_name:'1.1 概念',name:'1.2 其他章节'});
  const model=models.createSubject(changed.subjects[0]);
  for(const task of changed.subjects[0].chapters[0].tasks){
    assert.equal(model.learningInfo(task).difficulty,'☆☆');
    assert.deepEqual(model.learningInfo(task).exam_frequency,{small:8,large:0});
    assert.equal(task.estimated_minutes,20);
  }
});

test('history uses the same collapsed chapter hierarchy without changing recorded time',()=>{
  const f=appFixture();
  f.render.history();
  const html=f.element('history-content').innerHTML;
  assert.match(html,/daily-chapter-group/);
  assert.match(html,/实际用时：7分钟/);
  assert.doesNotMatch(html,/<details[^>]*\bopen\b|daily-phase-panel|data-card-key/);
});

test('daily hierarchy is subject → large chapter → small chapter; every level defaults closed',()=>{
  const f=appFixture({pending:true});
  const closed=f.render.day();
  assert.match(closed,/class="subject-property">基础一轮/);
  assert.match(closed,/aria-expanded="false"/);
  assert.doesNotMatch(closed,/daily-phase-panel|data-study-phase|data-card-key/);
  f.render.expandSubject();
  const chapters=f.render.day();
  assert.match(chapters,/第一章 绪论/);
  assert.match(chapters,/第二章 练习/,'work from other old stages must remain visible');
  assert.doesNotMatch(chapters,/<details[^>]*\bopen\b|data-card-key/);
  f.render.expandChapter();
  const sections=f.render.day();
  assert.match(sections,/daily-subsection-group/);
  assert.doesNotMatch(sections,/<details class="daily-subsection-group"[^>]*\bopen\b|data-card-key/);
  f.render.expandSection();
  const cards=f.render.day();
  assert.equal((cards.match(/data-card-key/g)||[]).length,2);
  assert.doesNotMatch(cards,/<details class="card-notes"[^>]*\bopen\b/);
  assert.match(cards,/任务备注/);
  assert.match(cards,/任务时间：20分钟/);
  assert.match(cards,/难度：☆☆/);
  assert.match(cards,/小题考频：8/);
  assert.match(cards,/大题考频：0/);
  assert.doesNotMatch(cards,/实际用时：/);
});

test('chapter tags count shared source time only once and retain zero frequency',()=>{
  const tags=appFixture().render.tags();
  assert.match(tags,/任务时间：20分钟/);
  assert.doesNotMatch(tags,/任务时间：40分钟/);
  assert.match(tags,/实际用时：7分钟/);
  assert.match(tags,/大题考频：0/);
});

test('plan and picker chapters default closed even while searching',()=>{
  const f=appFixture();
  assert.doesNotMatch(f.render.plan(),/<details[^>]*\bopen\b|data-plan-task/);
  f.render.picker();
  assert.match(f.element('chapter-list').innerHTML,/library-chapter-panel/);
  assert.doesNotMatch(f.element('chapter-list').innerHTML,/<details[^>]*\bopen\b|library-phase-panel/);
  assert.doesNotMatch(f.element('chapter-content').innerHTML,/data-card-key/);
  f.render.searchPlan();
  assert.doesNotMatch(f.element('plan-list').innerHTML,/<details[^>]*\bopen\b|plan-phase-panel|data-plan-task/);
  assert.match(f.element('plan-list').innerHTML,/plan-chapter-panel/);
});

test('image exports fully expand chapters, subsections and remarks without the old stage fold',()=>{
  const html=appFixture().render.export();
  assert.equal((html.match(/data-card-key/g)||[]).length,3);
  assert.doesNotMatch(html,/daily-phase-panel/);
  assert.match(html,/<details class="card-notes" open/);
  assert.match(html,/任务时间：0分钟/);
  assert.match(html,/任务备注/);
});

test('saving a subject property and adding subsections never changes existing check-ins or archives',async()=>{
  const index=store.helpers.libraryIndex(raw);
  let record=store.helpers.saveRecord(store.helpers.initialRecord('2026-12-10'),{date:'2026-12-10',revision:1,assignments:[{task_id:'a',done:true,actual_minutes:7}]},index);
  record.plan_library=structuredClone(raw);record.plan_customized=true;
  record.archives=[{date:'2026-12-09',assignments:structuredClone(record.current.assignments)}];
  const snapshots=JSON.stringify({current:record.current,archives:record.archives});
  const api=store.createStore({now:()=>new Date('2026-12-10T04:00:00Z'),fetch:()=>{throw new Error('offline');}},async operation=>{const result=operation(structuredClone(record));if(result.record)record=result.record;return result.result;});
  let changed=store.plan.updateSubject(raw,{id:'ds',name:'数据结构',study_stage:'第二轮'});
  changed=store.plan.updateSection(changed,{subject_id:'ds',chapter_id:'chapter-a',name:'新增小节'});
  const current=await api.request('/api/state');
  await api.request('/api/plan',{method:'PUT',body:JSON.stringify({date:current.date,revision:current.revision,catalogue:changed})});
  assert.equal(JSON.stringify({current:record.current,archives:record.archives}),snapshots);
  assert.equal(record.subject_phases.ds,'第二轮');
  const backup=await api.exportBackup();
  const restored=store.helpers.validateBackup(backup);
  assert.equal(restored.plan_library.subjects[0].study_stage,'第二轮');
  assert.equal(restored.current.assignments[0].actual_minutes,7);
  assert.equal(restored.archives[0].assignments[0].actual_minutes,7);
});
