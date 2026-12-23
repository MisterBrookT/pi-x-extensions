// @area account @speed commit
import assert from 'node:assert/strict';
import test from 'node:test';
import account from '../../plugins/account/index.ts';
import codex from '../../plugins/phi-codex/index.ts';
import anthropic from '../../plugins/phi-anthropic/index.ts';

test('no opt-in means no provider, lifecycle or account command registration', async () => {
  const calls = [];
  const pi = new Proxy({ events: { emit() {}, on(...args) { calls.push(["event",args[0]]); } } }, { get(target, key) {
    return key in target ? target[key] : (...args) => { calls.push([key, ...args.slice(0, 1)]); };
  }});
  account(pi); await codex(pi); await anthropic(pi);
  assert.equal(calls.length, 0);
});

function mock(activation) {
  const calls = [], providers = [], handlers = [], commands = [];
  const pi = {
    events: { emit(name, bag) {
      if (name === 'pi-extensions:account-activation:query' && activation !== undefined) bag.activation = activation;
      if (name === 'phi:host:account') bag.accounts = () => assert.fail('login inventory must not be read');
    }, on() {} },
    registerProvider: p => providers.push(p), registerVirtualModel: m => calls.push(m),
    registerCommand: (name, spec) => commands.push({ name, spec }), on: name => handlers.push(name),
    setModel: () => assert.fail('startup must not change the selected model'),
    sendMessage: () => {},
  };
  return { pi, providers, handlers, commands, calls };
}

test('single provider opt-in leaves account hooks and sibling probes disabled', async () => {
  const t = mock({ account: true, codex: true, anthropic: false, google: false });
  let catalogReads = 0;
  account(t.pi, { cached: () => assert.fail('no cached login reads'), refresh: () => assert.fail('no refresh') });
  await anthropic(t.pi);
  await codex(t.pi, { loadModels: async () => { catalogReads++; return [{ id: 'fixture', name: 'Test model' }]; } });
  assert.equal(catalogReads, 1);
  assert.deepEqual(t.providers.map(p => p.id), ['phi-codex']);
  assert.deepEqual(t.handlers, ['session_shutdown']);
  assert.deepEqual(t.commands, []);
  assert.deepEqual(t.calls, []);
});

test('full host opt-in registers account hooks and providers without invoking auth', async () => {
  const t = mock({ account: true, codex: true, anthropic: true, google: true });
  let cached = 0, refreshed = 0;
  account(t.pi, { cached: () => { cached++; return 'fixture'; }, refresh: async () => { refreshed++; return 'fixture'; } });
  await anthropic(t.pi);
  await codex(t.pi, { loadModels: async () => [] });
  assert.deepEqual(t.providers.map(p => p.id), ['phi-anthropic', 'phi-codex']);
  assert.ok(t.handlers.includes('session_start'));
  assert.deepEqual(t.commands.map(x => x.name), ['account']);
  assert.equal(t.calls.length, 0, 'enabling account management alone does not turn on Auto');
  assert.equal(cached + refreshed, 0);
  await t.commands[0].spec.handler();
  await Promise.resolve();
  assert.equal(cached, 1);
  assert.equal(refreshed, 1);
});

test('only the activated Pi instance offers role eligibility', async t => {
  const previous = process.env.PHI_ROLE_MODELS_ENABLE;
  t.after(() => { if(previous === undefined) delete process.env.PHI_ROLE_MODELS_ENABLE; else process.env.PHI_ROLE_MODELS_ENABLE = previous; });
  process.env.PHI_ROLE_MODELS_ENABLE = "1";
  const { EventEmitter } = await import('node:events');
  const local = mock(), other = mock();
  local.pi.events = new EventEmitter();
  other.pi.events = new EventEmitter();
  account(local.pi, { activation: {account:true, anthropic:true, codex:true, google:true} });
  account(other.pi, { activation: {} });
  const key = 'pi-x:role-eligibility';
  const a={}, b={};
  other.pi.events.emit(key,b);
  local.pi.events.emit(key,a);
  assert.equal(local.calls.length,1);
  assert.equal(b.available,undefined);
  assert.equal(typeof a.available,'function');
  assert.equal(a.available({provider:'fixture', id:'offline'}),true);
});

test('native file flags are independent and strict booleans', async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'provider-activation-'));
  const previous = process.env.PI_CODING_AGENT_DIR;
  process.env.PI_CODING_AGENT_DIR = dir;
  try {
    const path = join(dir, 'extensions', 'account');
    mkdirSync(path, { recursive: true });
    writeFileSync(join(path, 'activation.json'), '{"anthropic":true,"codex":"true","account":true}');
    const t = mock();
    account(t.pi);
    await codex(t.pi, { loadModels: async () => assert.fail('disabled provider must not load catalogue') });
    await anthropic(t.pi);
    assert.deepEqual(t.providers.map(p => p.id), ['phi-anthropic']);
    assert.deepEqual(t.commands, []);
    assert.deepEqual(t.calls, []);
  } finally {
    if (previous === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previous;
    rmSync(dir, { force: true, recursive: true });
  }
});
