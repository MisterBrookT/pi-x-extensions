// @area 4u @speed commit
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { paths, actPrompt } from '../../plugins/foryou/proactive.ts';
import { memoryHome } from '../../plugins/foryou/proactive-memory.ts';
import { chatRoot } from '../../plugins/chat/chat.ts';

test('isolated agent dir owns defaults; explicit storage overrides remain exact', t => {
 const dir = mkdtempSync(join(tmpdir(), 'agent-data-'));
 const keys = ['PI_CODING_AGENT_DIR','PHI_CHAT_DIR','PHI_PROACTIVE_DIR','FORYOU_MEMORY_DIR'];
 const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
 t.after(() => { for (const k of keys) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } rmSync(dir, {recursive:true,force:true}); });
 for (const k of keys) delete process.env[k];
 process.env.PI_CODING_AGENT_DIR = join(dir,'agent');
 assert.equal(chatRoot(), join(dir,'agent','chat'));
 assert.equal(paths().dir, join(dir,'agent','foryou'));
 assert.equal(memoryHome(paths().dir).writable, false);
 assert.equal(existsSync(process.env.PI_CODING_AGENT_DIR), false);
 process.env.PHI_CHAT_DIR = join(dir,'chosen-chat');
 process.env.PHI_PROACTIVE_DIR = join(dir,'chosen-foryou');
 process.env.FORYOU_MEMORY_DIR = join(dir,'chosen-memory');
 assert.equal(chatRoot(), process.env.PHI_CHAT_DIR);
 assert.equal(paths().dir, process.env.PHI_PROACTIVE_DIR);
 assert.equal(memoryHome(paths().dir).root, process.env.FORYOU_MEMORY_DIR);
});

test('standalone loop prompt does not name an absent daemon', () => {
 const item = { id: 'synthetic', title: 'Task', source: 'manual', why: '', action: 'Review', howToRead: '' };
 assert.doesNotMatch(actPrompt(item), /daemon\.ts|\bnode\s/);
 assert.match(actPrompt(item, { command: 'configured-loop-command' }), /configured-loop-command note synthetic/);
});

test('selecting storage is not chat enrollment; legacy off overrides explicit enablement', async t => {
 const { chatBoardEnabled } = await import('../../plugins/chat/index.ts');
 const keys = ['PHI_CHAT_OFF','PI_CHAT_BOARD','PHI_CHAT_DIR'];
 const old = Object.fromEntries(keys.map(k => [k, process.env[k]]));
 t.after(() => { for (const k of keys) { if (old[k] === undefined) delete process.env[k]; else process.env[k] = old[k]; } });
 for (const k of keys) delete process.env[k];
 assert.equal(chatBoardEnabled(), false);
 process.env.PHI_CHAT_DIR = '/synthetic/board';
 assert.equal(chatBoardEnabled(), false);
 assert.equal(chatBoardEnabled({boardEnabled: () => true}), true);
 process.env.PI_CHAT_BOARD = '1';
 assert.equal(chatBoardEnabled(), true);
 process.env.PHI_CHAT_OFF = '1';
 assert.equal(chatBoardEnabled({boardEnabled: () => true}), false);
});

test('fresh local DB never seeds work lines or legacy migration markers', async t => {
 const { db } = await import('../../plugins/foryou/db.ts');
 const dir = mkdtempSync(join(tmpdir(), 'foryou-db-policy-'));
 t.after(() => rmSync(dir, {recursive:true,force:true}));
 const store = db(dir);
 assert.deepEqual(store.prepare('SELECT id FROM lines').all(), []);
 assert.deepEqual(store.prepare('SELECT k FROM meta').all(), []);
});

test('saved card text and approval-like flags do not authorize any action', () => {
 const item = { id: 'synthetic', title: 'Task', source: 'manual', action: 'Send the draft', approved: 'Send', prepared: 'Synthetic draft' };
 const text = actPrompt(item);
 assert.match(text, /explicitly authorized it in this run/);
 assert.match(text, /Item data:.*"draft":"Synthetic draft"/);
 assert.doesNotMatch(text, /confirmation: do it now|"approved"|daemon\.ts/);
});
