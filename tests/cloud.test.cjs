'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../study/cloud.js'),'utf8');
const user = {id:'11111111-2222-3333-4444-555555555555',email:'test@example.invalid'};

function fixture({ sessionUser = user, error = null, localStorage } = {}) {
  let listener;
  const context = vm.createContext({
    STUDY_CLOUD_CONFIG:{url:'https://example.invalid',publishableKey:'sb_publishable_test'},
    URL, document:{baseURI:'https://example.invalid/study/',createElement:()=>({remove(){}}),head:{append(script){script.onload();}}},
    supabase:{createClient:()=>({auth:{getSession:async()=>({data:{session:sessionUser?{user:sessionUser}:null},error}),onAuthStateChange:callback=>{listener=callback;}}})},
    StudyStore:{StoreError:class extends Error{},createStore:()=>({}),helpers:{initialRecord:()=>({})}},
    localStorage, setTimeout:callback=>callback(),
  });
  vm.runInContext(source,context);
  return {connect:()=>context.StudyCloud.connect(),event:(...args)=>listener(...args)};
}

test('blocked optional localStorage does not prevent authenticated or guest startup', async () => {
  const localStorage = {getItem(){throw new Error('blocked');},setItem(){throw new Error('blocked');},removeItem(){throw new Error('blocked');}};
  for (const sessionUser of [user,null]) {
    const f = fixture({sessionUser,localStorage});
    const account = await f.connect();
    assert.equal(account.user?.id||null,sessionUser?.id||null);
    let reloaded = false;
    account.onAccountChange(()=>{reloaded=true;});
    assert.doesNotThrow(()=>f.event('SIGNED_OUT',null));
    assert.equal(reloaded,Boolean(sessionUser));
  }
});

test('corrupt or malformed offline account cache produces a useful login error', async () => {
  for (const value of ['not JSON','null','{"id":123}','{"id":"invalid"}']) {
    const f = fixture({sessionUser:null,error:{name:'AuthRetryableFetchError'},localStorage:{getItem:()=>value}});
    await assert.rejects(f.connect(),/首次登录需要联网/);
  }
});

test('a valid offline account cache retains access to the account journal', async () => {
  const f = fixture({sessionUser:null,error:{name:'AuthRetryableFetchError'},localStorage:{getItem:()=>JSON.stringify(user)}});
  assert.equal((await f.connect()).user.id,user.id);
});
