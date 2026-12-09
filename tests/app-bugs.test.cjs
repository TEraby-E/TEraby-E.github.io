'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const models = require('../study/learning-model.js');
const storage = require('../study/storage.js');
const time = require('../study/study-time.js');
const source = fs.readFileSync(path.join(__dirname, '../study/app.js'), 'utf8');
const prefix = source.slice(0, source.indexOf("\n  $('daily-tbody').addEventListener"));
const raw = { version: 3, subjects: [{id:'ds',name:'DS',chapters:[{id:'ds-chapter',title:'第一章',phase:'基础',tasks:Array.from({length:101},(_,i)=>({id:`ds-${i}`,title:`任务${i}`,detail:'内容',remarks:'任务备注',difficulty:'☆',estimated_minutes:10}))}]}] };

function fixture({ assignments = [], failBackup = false, remoteTask = false } = {}) {
  const remoteCatalogue = structuredClone(raw);
  const archivedTask = {task_id:'custom-remote',subject_id:'ds',chapter_id:'ds-remote',title:'其他窗口新任务',done:true,actual_minutes:3};
  if (remoteTask) remoteCatalogue.subjects[0].chapters.push({id:'ds-remote',title:'其他窗口新章节',phase:'基础',tasks:[{id:archivedTask.task_id,title:archivedTask.title}]});
  const nodes = new Map();
  const element = id => {
    if (!nodes.has(id)) nodes.set(id, {dataset:{},style:{},hidden:true,open:false,value:'',innerHTML:'',textContent:'',
      setAttribute(){},contains(){return false;},append(){},close(){this.open=false;},classList:{toggle(){}},querySelectorAll(){return [];},querySelector(){return null;}});
    return nodes.get(id);
  };
  let downloaded;
  const context = vm.createContext({ raw, initial:assignments, structuredClone, document:{getElementById:element,querySelectorAll:()=>[],querySelector:()=>null,activeElement:null,body:{append(){}}}, window:{StudyModels:models,StudyTime:time,clearTimeout(){},setTimeout(){return 0;},StudyStore:{...storage,
    request:async()=>({library:remoteCatalogue,state:{date:'2026-12-09',revision:2,assignments:[]}}),
    exportBackup:async()=>{if(failBackup)throw new Error('backup unavailable');return {format:'sjtu-study-checkin-backup',version:2,plan_library:remoteCatalogue,plan_customized:false,current:{date:'2026-12-09',assignments:[]},archives:remoteTask?[{date:'2026-12-08',assignments:[archivedTask]}]:[],plan_tasks:[]};},
  }}, capture: backup => {downloaded = JSON.parse(JSON.stringify(backup));} });
  vm.runInContext(prefix + `
    applyCatalogue(raw);
    state = normaliseState({date:'2026-12-09',revision:1,assignments:initial});
    downloadBackup = value => capture(value);
    globalThis.fixtureApp = {
      select: count => {subjectDraft={subject:library[0],selected:new Set(library[0].chapters[0].tasks.slice(0,count).map(task=>task.id)),chapterId:'ds-chapter'};applyLibrary();},
      snapshot:()=>JSON.stringify(state),dirty:()=>dirty,
      conflict:()=>{dirty=true;return recoverConflict();}
    };
  })();`, context);
  return {app:context.fixtureApp,element,downloaded:()=>downloaded,snapshot:()=>JSON.parse(context.fixtureApp.snapshot())};
}

test('task picker rejects overflow atomically, keeping the existing checklist and selection dialog', () => {
  const existing = {task_id:'ds-0',subject_id:'ds',chapter_id:'ds-chapter',title:'任务0',done:true,actual_minutes:3};
  const f = fixture({assignments:[existing]});
  f.element('library-dialog').open = true;
  f.app.select(101);
  assert.deepEqual(f.snapshot().assignments, [existing]);
  assert.equal(f.app.dirty(),false);
  assert.equal(f.element('library-dialog').open,true);
  assert.match(f.element('toast-message').textContent,/100/);
});

test('new selections contain full notes and learning metadata before autosave completes', () => {
  const f = fixture();
  f.app.select(1);
  const task = f.snapshot().assignments[0];
  assert.equal(task.remarks,'任务备注');
  assert.equal(task.difficulty,'☆');
  assert.equal(task.estimated_minutes,10);
  assert.equal(task.detail,'内容');
  assert.equal(f.app.dirty(),true);
});

test('conflict recovery exports valid unsaved work before adopting the latest record', async () => {
  const f = fixture();
  f.app.select(1);
  await f.app.conflict();
  const backup = f.downloaded();
  assert.equal(backup.current.assignments[0].task_id,'ds-0');
  assert.doesNotThrow(()=>storage.helpers.validateBackup(backup));
  assert.equal(f.snapshot().revision,2);
  assert.equal(f.snapshot().assignments.length,0);
  assert.match(f.element('error-text').textContent,/备份已开始下载/);
});

test('conflict backup also retains new remote tasks needed by archived snapshots', async () => {
  const f = fixture({remoteTask:true});
  f.app.select(1);
  await f.app.conflict();
  const restored = storage.helpers.validateBackup(f.downloaded());
  assert.equal(restored.current.assignments[0].task_id,'ds-0');
  assert.equal(restored.archives[0].assignments[0].task_id,'custom-remote');
});

test('a failed conflict backup never discards the unsaved task', async () => {
  const f = fixture({failBackup:true});
  f.app.select(1);
  await assert.rejects(f.app.conflict(),/backup unavailable/);
  assert.equal(f.snapshot().assignments[0].task_id,'ds-0');
  assert.equal(f.app.dirty(),true);
  assert.equal(f.downloaded(),undefined);
});
