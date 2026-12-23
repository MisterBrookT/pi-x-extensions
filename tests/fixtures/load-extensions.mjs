import assert from 'node:assert/strict';
import {readFileSync as readManifest} from 'node:fs';
import subprocess from 'node:child_process';
import {syncBuiltinESMExports} from 'node:module';
import {resolve} from 'node:path';
import {Socket} from 'node:net';
let connects=0;
const blocked=()=>{connects++;throw Error('No external connections allowed');};
Socket.prototype.connect=blocked;
globalThis.fetch=blocked;
import {ModelRuntime,createAgentSession,DefaultResourceLoader,SessionManager,SettingsManager} from '@earendil-works/pi-coding-agent';
const cwd=process.env.HOME, agentDir=process.env.PI_CODING_AGENT_DIR;
assert.equal(process.env.PI_OFFLINE,'1');assert.ok(agentDir.startsWith(cwd+'/'));
const attempts=[];
const original={};
for(const key of ['spawn','spawnSync','exec','execSync','execFile','execFileSync','fork']){
 original[key]=subprocess[key];
 subprocess[key]=(cmd,args,...rest)=>{
 if(key==='execFile' && cmd==='git' && Array.isArray(args) && JSON.stringify(args)===JSON.stringify(['-C',cwd,'rev-parse','--show-toplevel','HEAD'])){
   const callback=rest.at(-1);
   queueMicrotask(()=>callback(new Error('not a git repository'),'',''));
   return;
 }
 const origin=(new Error().stack.split('\n').slice(2).find(l=>l.includes('/plugins/')||l.includes('node_modules'))||'unknown').split('/src/').at(-1).slice(-102);attempts.push([key,String(cmd).split('/').at(-1).split(' ')[0].slice(0,30),origin]);throw new Error('No child process allowed during startup: '+key);};
}
syncBuiltinESMExports();
const aliases=process.env.TEST_ALIASES==='1';
if(aliases){
 const {mkdirSync,writeFileSync}=await import('node:fs');
 const dir=resolve(agentDir,'extensions/account');
 mkdirSync(dir,{recursive:true});
 writeFileSync(resolve(dir,'activation.json'),JSON.stringify({anthropic:true,codex:true}));
}
const paths=JSON.parse(readManifest('extensions.json')).map(path=>resolve(path));
const settingsManager=SettingsManager.inMemory(),sessionManager=SessionManager.inMemory(cwd);
const resourceLoader=new DefaultResourceLoader({cwd,agentDir,settingsManager,noExtensions:true,noSkills:true,noPromptTemplates:true,noThemes:true,noContextFiles:true,additionalExtensionPaths:paths});
await resourceLoader.reload();
const {extensions,errors}=resourceLoader.getExtensions();
assert.deepEqual(errors,[]);
assert.equal(extensions.length,26);
const modelRuntime=await ModelRuntime.create({authPath:resolve(agentDir,'auth.json'),modelsPath:null,modelsStorePath:resolve(agentDir,'catalog'),refreshOnCreate:false,allowModelNetwork:false});
const {session}=await createAgentSession({cwd,agentDir,resourceLoader,sessionManager,settingsManager,modelRuntime,noTools:true});
const failures=[], widgets=new Map(), info=[], replies=[1,0,0];
await session.bindExtensions({mode:'tui',onError:e=>failures.push(e),uiContext:{setEditorComponent(){},setFooter(){},setHeader(){},setTitle(){},setWidget:(k,v)=>widgets.set(k,v),setStatus(){},notify:s=>info.push(s),select:async(_,opts)=>opts[replies.shift()],input:async()=> 'custom reply'}});
for(const id of ['phi-anthropic','phi-codex']){
 const all=modelRuntime.getModels(id);
 assert.equal(all.length>0,aliases,id);
}
console.log('Native alias catalogs match opt-in:',aliases);
const registered=extensions.flatMap(e=>[...e.tools.keys()]).sort();
assert(registered.includes('run'));
const expected=registered.filter(name=>name!=='run');
console.log('blocked startup processes',JSON.stringify(attempts));
assert.deepEqual(attempts,[]);
assert.deepEqual(failures,[]);
for(const tool of ['job','question','subagent','update_plan','session','web_search','fetch_content','foryou','check'])assert(expected.includes(tool),tool);
console.log('Loaded tools:',expected.join(', '));
assert.deepEqual(session.getActiveToolNames().sort(),expected);
const tools=new Map(extensions.flatMap(e=>[...e.tools]));
assert.deepEqual([...tools.keys()].sort(),registered);
assert.equal(extensions.flatMap(e=>[...e.tools]).length,registered.length);
const ctx={cwd,mode:'rpc',hasUI:false,sessionManager,ui:{notify(){},setStatus(){},setWidget(){},theme:{fg:(_,s)=>s,bold:s=>s}},getSystemPrompt:()=>''};
const commands = new Map(extensions.flatMap(e=>[...e.commands]));
for(const key of ['todo','context','model-roles','use-model-role','follow-model-role']) assert.ok(commands.has(key),key);
const notices=[];
await commands.get('context').handler('',{...ctx, getContextUsage:()=>undefined, ui:{...ctx.ui,notify:(text)=>notices.push(text)}});
assert.match(notices[0],/Context: unknown/);
const {readFileSync,existsSync}=await import('node:fs');
const table=resolve(agentDir,'models.yaml');
assert.ok(!existsSync(table));
const choices=['Add','fixture/alpha','Save'];
const available=[{provider:'fixture',id:'alpha'},{provider:'fixture',id:'outside'}];
await commands.get('model-roles').handler('reviewer',{...ctx,hasUI:true,isIdle:()=>true,modelRegistry:{getAvailable:()=>available},scopedModels:[{model:available[0]}],ui:{...ctx.ui,notify:(text)=>notices.push(text),select:async (_,rows)=>{assert.ok(!rows.includes('fixture/outside'));return choices.shift()}}});
assert.ok(existsSync(table),JSON.stringify(notices));
assert.match(readFileSync(table,'utf8'),/fixture\/alpha/);
assert.equal(notices.length,1);
console.log('Offline SDK load: /context and /model-roles save using isolated scoped catalog passed');
const runTool=(name,args)=>tools.get(name).definition.execute(name,args,undefined,undefined,session.extensionRunner.createToolContext(name,undefined));
const plan=await runTool('update_plan',{plan:[{step:'Select mode',status:'in_progress',job:'1'}]});
assert.match(plan.content[0].text,/Select mode/);
assert.match(widgets.get('update_plan').join(' '),/Select mode/);
const q=await runTool('question',{questions:[{header:'Mode',question:'Which mode?',options:[{label:'Normal'}]},{header:'Save',question:'Save output?',options:[{label:'Yes'}]}]});
assert.deepEqual(q.details.answers.map(a=>a.answer),['custom reply','Yes']);
assert.equal(replies.length,0);
await session.prompt('/todo off');
assert.deepEqual(session.getActiveToolNames().sort(),expected.filter(x=>x!=='update_plan'));
await session.prompt('/todo on');
assert.deepEqual(session.getActiveToolNames().sort(),expected);
await session.prompt('/todo');
assert.match(info.at(-1),/Select mode/);
await session.prompt('/fast');
assert.match(info.at(-1),/needs the Phi app/);
await session.prompt('/health-runner');
assert.match(info.at(-1),/off/);
const missing=await runTool('fetch_content',{url:''});
assert.equal(missing.details.error,'no url');
assert.deepEqual(attempts,[]);
Object.assign(subprocess,original);
syncBuiltinESMExports();
const run=(name,args)=>tools.get(name).definition.execute('test',args,undefined,undefined,ctx);
await run('job',{action:'start',command:'printf %s ok'});
let result;
for(let n=0;n<100;n++){
 result=await run('job',{action:'output',id:'1'});
 if(result.details?.state==='completed')break;
 await new Promise(r=>setTimeout(r,50));
}
assert.match(result.content[0].text,/completed[\s\S]*\nok$/);
const status=await run('subagent',{action:'status'});
assert.ok(!status.isError && status.content?.length,JSON.stringify(status.content));
console.log('Clean SDK load passed: job output and upstream subagent status, no child started');
assert.equal(connects,0);
assert.deepEqual(failures,[]);
console.log('26 modules bound together, plan widget, command toggling and grouped freeform answers passed. No network calls.');
session.dispose();
process.exit(0);
