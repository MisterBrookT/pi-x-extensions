import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { readAccounts } from '../../plugins/account/store.ts';
import chain from '../../plugins/account/chain.ts';
import { familyOf } from '../../plugins/account/route-decide.ts';
import agents from '../../plugins/agents/index.ts';

test('workflow credentials never persist to session entries or replay on resume', async t => {
 const { registerRun } = await import('../../plugins/agents/run.ts');
 const previous = process.env.PHI_RUN;
 t.after(()=>{ if(previous===undefined) delete process.env.PHI_RUN; else process.env.PHI_RUN=previous; });
 for(const allowed of [false, true]){
  process.env.PHI_RUN = 'example:work:fixture';
  const tools={}, handlers={}, saved=[];
  registerRun({on(k,v){handlers[k]=v;},registerCommand(){},registerTool(tool){tools[tool.name]=tool;},appendEntry(...r){saved.push(r);}},async()=>assert.fail(),()=>allowed);
  const ctx={sessionManager:{getEntries:()=>[], getSessionId:()=>'first'}};
  await handlers.session_start?.({},ctx);
  assert.equal(!!tools.finish,allowed);
  assert.deepEqual(saved,[]);
  if(allowed){
    await handlers.session_start?.({}, {sessionManager:{getEntries:()=>[],getSessionId:()=>'next'}});
    assert.equal((await tools.finish.execute('id',{})).isError,true);
  }
 }
});

test('an old host cannot inject an account inventory into another Pi', () => {
 const key = Symbol.for('pi-extensions.account-host');
 const old = globalThis[key];
 try {
  globalThis[key] = {accounts:()=>assert.fail('foreign host')};
  assert.deepEqual(readAccounts(),[]);
 } finally { if(old)globalThis[key]=old; else delete globalThis[key]; }
});

test('Auto does not claim a context policy or manage unrelated providers', () => {
 let model; const events = new EventEmitter(), reply = {};
 chain({on(){}, events, registerVirtualModel(m){model=m;}});
 events.emit('pi-extensions:context-cap:query',reply);
 assert.deepEqual(reply,{});
 assert.equal(model.contextWindow,undefined);
 for(const id of ['anthropic','other-anthropic','phi-anthropic','openai-codex','test-codex','test-antigravity']) assert.equal(familyOf(id+'/fixture'),undefined);
 assert.equal(familyOf('phi-codex/example'),'codex');
 assert.equal(familyOf('antigravity-acp/example'),'google');
});

test('an agent allowlist may narrow active tools, never add inactive tools', async () => {
 let tools=['read','write']; const commands={};
 agents({ events:new EventEmitter(), on(){}, registerCommand(k,v){commands[k]=v;}, registerTool(){}, appendEntry(){},
  getActiveTools:()=>tools, setActiveTools:v=>{tools=v;} }, async()=>({pi:{}, reviewer:{tools:['read','bash']}}));
 const ctx={ui:{notify(_m,k){assert.notEqual(k,'error');}},sessionManager:{getSessionId:()=>''}};
 await commands.agent.handler('reviewer',ctx);
 assert.deepEqual(tools,['read']);
 await commands.agent.handler('pi',ctx);
 assert.deepEqual(tools,['read','write']);
});
