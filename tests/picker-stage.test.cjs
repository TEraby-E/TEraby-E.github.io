'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const models = require('../study/learning-model.js');
const time = require('../study/study-time.js');
const store = require('../study/storage.js');
const source = fs.readFileSync(path.join(__dirname,'../study/app.js'),'utf8');
const prefix = source.slice(0,source.indexOf("\n  $('daily-tbody').addEventListener"));
const raw={version:3,subjects:[{id:'ds',name:'数据结构',study_stage:'基础一轮',chapters:[
  {id:'round1',title:'第一轮章节',phase:'基础一轮',tasks:[{id:'old',title:'原有任务',estimated_minutes:10}]},
  {id:'round2-done',title:'完成章节',phase:'第二轮',tasks:[{id:'done-only',title:'已完成章节任务',estimated_minutes:10}]},
  {id:'round2',title:'第二轮章节',phase:'第二轮',tasks:[
    {id:'done',title:'已完成任务',section_name:'完成小节',estimated_minutes:10},
    {id:'pending',title:'未完成任务',section_name:'学习小节',estimated_minutes:30},
    {id:'done-mixed',title:'混合小节已完成',section_name:'学习小节',estimated_minutes:10},
    {id:'pending-last',title:'第二个未完成任务',section_name:'学习小节',estimated_minutes:40},
  ]},
  {id:'unphased',title:'未分阶段章节',phase:'',tasks:[{id:'unphased-task',title:'未分阶段任务',estimated_minutes:20}]},
]}]};

function fixture({assignments=[],completed=['done-only','done','done-mixed'],stage='基础一轮'}={}) {
  const nodes=new Map();
  const element=id=>{
    if(!nodes.has(id))nodes.set(id,{id,innerHTML:'',textContent:'',value:'',hidden:false,open:false,dataset:{},style:{},
      setAttribute(){},querySelectorAll:()=>[],querySelector:()=>null,contains:()=>false,append(){},focus(){},close(){this.open=false;},showModal(){this.open=true;},classList:{toggle(){}}});
    return nodes.get(id);
  };
  const context=vm.createContext({raw,assignments,completed,stage,document:{getElementById:element,activeElement:null,querySelector:()=>null,querySelectorAll:()=>[],body:{append(){}}},window:{StudyModels:models,StudyTime:time,StudyStore:store,clearTimeout(){},setTimeout(){return 0;}}});
  vm.runInContext(prefix+`
    applyCatalogue(raw);
    state=normaliseState({date:'2026-12-12',revision:1,assignments,completed_ids:completed,subject_phases:{ds:stage}});
    globalThis.f={
      open:()=>chooseSubject('ds'),
      stage:value=>changeLibraryStage(value),
      show:()=>{subjectDraft.chapterId='round2';subjectDraft.chapterFolds.set('round2',true);for(const name of library[0].chapterSections(library[0].chapters[2]))subjectDraft.sectionFolds.set(studyPhaseKey('round2',name),true);renderLibrary();},
      apply:()=>applyLibrary(),
      select:id=>subjectDraft.selected.add(id),
      snapshot:()=>JSON.stringify(state),
      day:()=>subjectGroupsMarkup(state.assignments),
      progress:()=>subjectProgress(library[0]),
      tags:(id,task)=>learningTagsMarkup(window.StudyModels.createSubject({id,chapters:[]}),[task]),
      search:value=>{subjectDraft.query=value;renderLibrary();},
      finish:()=>{state.completed_ids=[...new Set([...state.completed_ids,'pending','pending-last'])];changeVersion++;renderDay();renderLibrary();},
    };
  })();`,context);
  return {f:context.f,element,snapshot:()=>JSON.parse(context.f.snapshot())};
}

test('picker opens at the saved stage and has no all-stage option',()=>{
  const f=fixture({stage:'第二轮'});f.f.open();
  assert.equal(f.element('library-phase').value,'第二轮');
  assert.doesNotMatch(f.element('library-phase').innerHTML,/全部任务来源|全部阶段/);
  assert.match(f.element('chapter-list').innerHTML,/第二轮章节/);
  assert.doesNotMatch(f.element('chapter-list').innerHTML,/第一轮章节|未分阶段章节/);
  assert.match(f.f.day(),/class="subject-property">第二轮/);
  assert.equal(f.f.progress().phase,'第二轮');
  assert.equal(f.f.progress().percent,30);
});

test('stage changes immediately update the subject property, picker filter and progress without deleting check-ins',()=>{
  const assignment={task_id:'old',subject_id:'ds',chapter_id:'round1',title:'原有任务',done:true,actual_minutes:8};
  const f=fixture({assignments:[assignment],completed:['old','done-only','done','done-mixed']});
  f.f.open();assert.equal(f.f.progress().percent,100);
  f.f.stage('第二轮');
  assert.equal(f.snapshot().subject_phases.ds,'第二轮');
  assert.deepEqual(f.snapshot().assignments,[assignment]);
  assert.match(f.f.day(),/class="subject-property">第二轮/);
  assert.match(f.element('library-title').textContent,/第二轮/);
  assert.doesNotMatch(f.element('chapter-list').innerHTML,/第一轮章节/);
  assert.equal(f.f.progress().percent,30);
  assert.match(f.element('library-stage-summary').innerHTML,/subject-stage-value">30%/);
  assert.doesNotMatch(f.element('library-stage-summary').innerHTML,/第二轮|基础一轮|class="subject-phase"/);
  f.f.select('pending');f.f.apply();
  assert.equal(f.snapshot().assignments.find(task=>task.task_id==='old').actual_minutes,8);
  assert.ok(f.snapshot().assignments.some(task=>task.task_id==='pending'));
});

test('completed chapters, subsections and task cards are stably sorted last and flagged gray',()=>{
  const f=fixture({stage:'第二轮'});f.f.open();f.f.show();
  const navigation=f.element('chapter-list').innerHTML;
  assert.ok(navigation.indexOf('data-library-chapter-key="round2"')<navigation.indexOf('data-library-chapter-key="round2-done"'));
  assert.match(navigation,/<details class="library-chapter-panel is-finished"[^>]*data-library-chapter-key="round2-done"/);
  const html=f.element('chapter-content').innerHTML;
  assert.ok(html.indexOf('学习小节')<html.indexOf('完成小节'));
  const ids=[...html.matchAll(/data-card-key="library:([^"]+)"/g)].map(match=>match[1]);
  assert.deepEqual(ids,['pending','pending-last','done-mixed','done']);
  assert.match(html,/library-card[^\"]*is-finished/);
  assert.match(html,/<details class="library-section-panel is-finished"/);
  assert.doesNotMatch(html,/completed-group/);
  const css=fs.readFileSync(path.join(__dirname,'../study/cards.css'),'utf8');
  assert.match(css,/\.library-card\.is-finished\{[^}]*background:#eeedeb/);
});

test('progress tracks full stage rather than searches and refreshes after completion',()=>{
  const f=fixture({stage:'第二轮'});f.f.open();
  const initial=f.element('library-stage-summary').innerHTML;
  f.f.search('不存在的任务');
  assert.equal(f.element('library-stage-summary').innerHTML,initial);
  f.f.finish();assert.equal(f.f.progress().percent,100);
  assert.match(f.element('library-stage-summary').innerHTML,/subject-stage-value">100%/);
  const day=f.f.day();
  assert.match(day,/subject-stage-value">100%/);
  assert.doesNotMatch(day,/<div class="subject-stage-summary"[^>]*hidden/);
});

test('unphased selection shows only unphased chapters rather than all stages',()=>{
  const f=fixture({stage:''});f.f.open();
  assert.equal(f.element('library-phase').value,'');
  assert.match(f.element('chapter-list').innerHTML,/未分阶段章节/);
  assert.doesNotMatch(f.element('chapter-list').innerHTML,/第一轮章节|第二轮章节/);
  assert.equal(f.f.progress().totalMinutes,20);
});

test('unknown difficulty and frequency labels are hidden outside 408, but known zero remains',()=>{
  const f=fixture();
  for(const id of ['english','calculus','linear','probability','custom-subject-test']){
    const tags=f.f.tags(id,{id:'x',estimated_minutes:0});
    assert.doesNotMatch(tags,/难度|小题考频|大题考频/);
    assert.match(tags,/任务时间：0分钟/);
    assert.match(f.f.tags(id,{id:'x',difficulty:'☆☆',exam_frequency:{small:0,large:null}}),/难度：☆☆.*小题考频：0/);
    assert.doesNotMatch(f.f.tags(id,{id:'x',exam_frequency:{small:0,large:null}}),/大题考频/);
  }
  for(const id of ['ds','co','os','cn']){
    const tags=f.f.tags(id,{id:'x'});
    assert.match(tags,/难度：未提供/);assert.match(tags,/小题考频：未提供/);assert.match(tags,/大题考频：未提供/);
  }
});

test('stage preference survives a save and full backup restore without changing task times',async()=>{
  let record=store.helpers.initialRecord('2026-12-12');record.plan_library=structuredClone(raw);record.plan_customized=true;
  const api=store.createStore({now:()=>new Date('2026-12-12T04:00:00Z')},async operation=>{const result=operation(structuredClone(record));if(result.record)record=result.record;return result.result;});
  const day=await api.request('/api/state');
  const saved=await api.request('/api/state',{method:'PUT',body:JSON.stringify({...day,subject_phases:{ds:'第二轮'},assignments:[{task_id:'old',done:true,actual_minutes:8}]})});
  assert.equal(saved.subject_phases.ds,'第二轮');
  const restored=store.helpers.validateBackup(await api.exportBackup());
  assert.equal(restored.subject_phases.ds,'第二轮');assert.equal(restored.current.assignments[0].actual_minutes,8);
});
