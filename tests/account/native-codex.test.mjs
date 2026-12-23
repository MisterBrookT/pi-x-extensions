import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import register, { createPhiCodexStream } from '../../plugins/phi-codex/index.ts';
import { codexToken } from '../../plugins/phi-codex/codex-auth.ts';

const mount = async (activation, loadModels) => {
  const rows = [];
  await register({registerProvider: p => rows.push(p), on() {}, events: {emit() {assert.fail('unexpected host query');}}}, {activation, loadModels});
  assert.equal(rows.length,1);
  return rows[0];
};

test('native Codex-only exposes only the remapped ChatGPT catalog and OAuth', async () => {
  const p = await mount({codex:true,account:true});
  assert.equal(p.id,'phi-codex');
  assert.match(p.baseUrl,/^https:\/\/chatgpt\.com\//);
  assert.ok(p.getModels().length > 0);
  for (const m of p.getModels()) {
    assert.equal(m.provider,'phi-codex');
    assert.equal(m.api,'openai-codex-responses');
  }
  assert.deepEqual(p.getModels(),p.getAllModels());
  assert.equal(p.auth.oauth.isSubscription,true);
  assert.equal(p.auth.apiKey,undefined);
});

test('only full activation exposes aggregate request auth, not native OAuth', async () => {
  const p = await mount({codex:true,account:true,anthropic:true,google:true},async()=>[{id:'synthetic',name:'Synthetic'}]);
  assert.equal(p.auth.oauth,undefined);
  assert.equal(typeof p.auth.apiKey.check,'function');
  assert.equal(p.getModels()[0].id,'synthetic');
});

test('aggregate passes pinned identity to token resolution and cannot use an unknown account or caller key', async () => {
 const used = [];
 const stream = createPhiCodexStream({
   accounts: () => [{id:'allowed',dir:'/synthetic/allowed',email:'pinned@example.test'}],
   order: () => ['not-allowed','allowed'],
   report() {},
   token: async (home,_signal,email) => { used.push([home,email]); throw new Error('synthetic mismatch'); },
   inner: () => assert.fail('disallowed or caller auth reached the provider'),
 });
 const events = [];
 for await (const e of stream({id:'fixture',provider:'phi-codex'}, {}, {apiKey:'caller-key'})) events.push(e);
 assert.deepEqual(used,[['/synthetic/allowed','pinned@example.test']]);
 assert.match(events[0].error.errorMessage,/synthetic mismatch/);
});

test('mismatched or non-subscription credentials are refused before refresh and left unchanged', async t => {
 const dir = mkdtempSync(join(tmpdir(),'fixture-codex-'));
 t.after(() => rmSync(dir,{recursive:true,force:true}));
 const file = join(dir,'auth.json');
 const syntheticClaims = claims => `synthetic.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
 for (const auth_mode of ['chatgpt','apikey']) {
   const raw = JSON.stringify({auth_mode,tokens:{id_token:syntheticClaims({email:'fake@example.test'}),refresh_token:'fixture'}});
   writeFileSync(file,raw);
   await assert.rejects(codexToken(dir,{expect:{email:auth_mode==='chatgpt'?'pinned@example.test':'fake@example.test'},fetch:async()=>assert.fail('unexpected network')}), /not renewed|not a ChatGPT login/);
   assert.equal(readFileSync(file,'utf8'),raw);
 }
});

test('native auth check uses only phi-codex storage and never refreshes expired OAuth', async () => {
 const { createModels, InMemoryCredentialStore } = await import('@earendil-works/pi-ai');
 const p = await mount({codex:true});
 const credentials = new InMemoryCredentialStore();
 const synthetic = {type:'oauth',access:'fixture',refresh:'fixture',expires:0};
 await credentials.modify('openai-codex',async () => synthetic);
 const reads = [];
 const models = createModels({credentials:{
   read: async id => { reads.push(id); return credentials.read(id); },
   modify: async () => assert.fail('auth check rewrote credentials'),
   list: async () => assert.fail('auth check listed providers'),
 },authContext:{env:async () => assert.fail('auth check read ambient credentials')}});
 models.setProvider({...p,auth:{oauth:{...p.auth.oauth,refresh:async () => assert.fail('auth check refreshed OAuth')}}});
 assert.equal(await models.checkAuth('phi-codex'),undefined);
 await credentials.modify('phi-codex',async () => synthetic);
 assert.equal((await models.checkAuth('phi-codex')).type,'oauth');
 assert.deepEqual(reads,['phi-codex','phi-codex']);
});
