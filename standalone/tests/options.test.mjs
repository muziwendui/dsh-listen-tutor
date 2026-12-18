import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { readFile } from 'node:fs/promises';
const sources = await Promise.all(['core.js', 'presets.js', 'options.js'].map(name => readFile(new URL(`../extension/${name}`, import.meta.url), 'utf8')));
const flush = () => new Promise(resolve => setImmediate(resolve));
// Fictional test configuration only. Never reads browser storage or uses a network.
const original = { baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'test-only-placeholder', vision: true };
async function setup(provider = original, grant = true, catalogReply = async () => ({ ok: true, models: ['model-b', 'model-a'], partial: false })) {
  const ids = ['settings', 'baseURL', 'model', 'apiKey', 'vision', 'preset', 'workspace', 'workspaceRow', 'presetHint', 'applyPreset', 'save', 'reload', 'clear', 'status', 'fetchModels', 'modelList', 'modelListRow'];
  const nodes = Object.fromEntries(ids.map(id => [id, { value: '', checked: false, disabled: false, hidden: false, textContent: '', children: [], events: {}, addEventListener(type, fn) { this.events[type] = fn; }, replaceChildren() { this.children = []; }, append(node) { this.children.push(node); if (!this.value) this.value = node.value; } }]));
  nodes.settings.elements = ids.filter(id => !['settings', 'status', 'presetHint', 'workspaceRow'].includes(id)).map(id => nodes[id]);
  nodes.settings.reset = () => { for (const n of nodes.settings.elements) { n.value = ''; n.checked = false; } nodes.preset.value = 'custom'; };
  let saved = provider ? { ...provider } : null;
  const calls = []; const permissions = [];
  const context = vm.createContext({ URL, setTimeout, clearTimeout, confirm: () => true,
    document: { getElementById: id => nodes[id], createElement: () => ({}) },
    browser: { runtime: { async sendMessage(message) { calls.push(message); if (message.type === 'provider.models') return catalogReply(message); if (message.type === 'provider.get') return { ok: true, provider: saved }; if (message.type === 'provider.save') saved = message.provider; if (message.type === 'provider.clear') saved = null; return { ok: true }; } }, permissions: { request(p) { permissions.push(p); return Promise.resolve(grant); } } },
  });
  for (const source of sources) vm.runInContext(source, context);
  await flush();
  async function event(id, type = 'click', trusted = true) { await nodes[id].events[type]({ isTrusted: trusted, preventDefault() {} }); await flush(); }
  return { nodes, calls, permissions, context, event, saved: () => saved };
}
test('preset list is public-only; loading leaves saved provider unchanged', async () => {
  const h = await setup();
  assert.equal(h.nodes.preset.children.length, 6);
  assert.equal(h.nodes.preset.value, 'custom');
  assert.deepEqual(h.saved(), original);
  assert.equal(h.calls.length, 1); assert.equal(h.permissions.length, 0);
});
test('switching presets clears only form key and vision, never persists or requests permission', async () => {
  const h = await setup(); h.nodes.preset.value = 'openai';
  await h.event('preset', 'change'); await h.event('applyPreset');
  assert.equal(h.nodes.baseURL.value, 'https://api.openai.com/v1');
  assert.equal(h.nodes.model.value, ''); assert.equal(h.nodes.apiKey.value, ''); assert.equal(h.nodes.vision.checked, false);
  assert.deepEqual(h.saved(), original); assert.equal(h.calls.length, 1); assert.equal(h.permissions.length, 0);
});
test('same endpoint preset preserves form key; custom preserves all inputs', async () => {
  const h = await setup(); h.nodes.preset.value = 'deepseek'; await h.event('applyPreset');
  assert.equal(h.nodes.apiKey.value, original.apiKey); assert.equal(h.nodes.vision.checked, false);
  h.nodes.preset.value = 'custom'; await h.event('applyPreset'); assert.equal(h.nodes.baseURL.value, original.baseURL);
});
test('Qwen requires valid real workspace and builds region-specific host', async () => {
  const h = await setup(); h.nodes.preset.value = 'qwen-beijing'; await h.event('preset', 'change');
  assert.equal(h.nodes.workspaceRow.hidden, false);
  for (const value of ['', '{WorkspaceId}', '../evil', 'abc.evil.com', '-abc', 'abc-']) {
    h.nodes.workspace.value = value; await h.event('applyPreset'); assert.equal(h.nodes.baseURL.value, original.baseURL);
  }
  h.nodes.workspace.value = 'ws-example123'; await h.event('applyPreset');
  assert.equal(h.nodes.baseURL.value, 'https://ws-example123.cn-beijing.maas.aliyuncs.com/compatible-mode/v1');
  assert.equal(h.nodes.model.value, ''); assert.equal(h.nodes.apiKey.value, '');
  h.nodes.preset.value = 'qwen-singapore'; await h.event('applyPreset');
  assert.match(h.nodes.baseURL.value, /ap-southeast-1\.maas\.aliyuncs\.com/);
});
test('manual endpoint changes clear a loaded key; equivalent URL does not', async () => {
  const h = await setup(); h.nodes.baseURL.value += '/chat/completions'; await h.event('baseURL', 'input');
  assert.equal(h.nodes.apiKey.value, original.apiKey);
  h.nodes.baseURL.value = 'https://other.example/v1'; await h.event('baseURL', 'input');
  assert.equal(h.nodes.apiKey.value, ''); assert.deepEqual(h.saved(), original);
});
test('submit rejects stale key even if endpoint input event was skipped', async () => {
  const h = await setup(); h.nodes.baseURL.value = 'https://other.example/v1';
  await h.event('settings', 'submit'); assert.equal(h.nodes.apiKey.value, ''); assert.equal(h.permissions.length, 0); assert.equal(h.calls.length, 1);
});
test('trusted explicit save requests exact origin and never calls a model', async () => {
  const h = await setup(null); h.nodes.preset.value = 'deepseek'; await h.event('applyPreset');
  h.nodes.apiKey.value = 'fresh-test-only'; await h.event('apiKey', 'input');
  await h.event('settings', 'submit');
  assert.equal(h.permissions[0].origins.join(), 'https://api.deepseek.com/*');
  assert.equal(h.saved().apiKey, 'fresh-test-only');
  assert.deepEqual(h.calls.map(x => x.type), ['provider.get', 'provider.save']);
  assert.match(h.nodes.status.textContent, /没有发送模型请求/);
  await h.event('settings', 'submit'); assert.equal(h.saved().apiKey, 'fresh-test-only');
});
test('permission denial does not overwrite saved provider', async () => {
  const h = await setup(original, false); await h.event('settings', 'submit');
  assert.deepEqual(h.saved(), original); assert.equal(h.calls.length, 1); assert.equal(h.nodes.save.disabled, false);
});
test('synthetic apply, save, reload and clear events have no effects', async () => {
  const h = await setup(); h.nodes.preset.value = 'claude';
  await h.event('applyPreset', 'click', false); await h.event('settings', 'submit', false); await h.event('reload', 'click', false); await h.event('clear', 'click', false);
  assert.deepEqual(h.saved(), original); assert.equal(h.nodes.baseURL.value, original.baseURL); assert.equal(h.calls.length, 1); assert.equal(h.permissions.length, 0);
});
test('catalog can be fetched without a model, fills selector but does not save or auto-select', async () => {
  const h = await setup(); h.nodes.model.value = '';
  await h.event('fetchModels');
  assert.deepEqual(h.calls.map(x => x.type), ['provider.get', 'provider.models']);
  assert.equal(h.permissions[0].origins.join(), 'https://api.deepseek.com/*');
  assert.equal(h.nodes.model.value, ''); assert.deepEqual(h.saved(), original);
  assert.equal(h.nodes.modelListRow.hidden, false); assert.equal(h.nodes.modelList.children.length, 3);
  assert.equal(h.nodes.modelList.value, '');
  h.nodes.modelList.value = 'model-a'; await h.event('modelList', 'change');
  assert.equal(h.nodes.model.value, 'model-a'); assert.equal(h.nodes.vision.checked, false); assert.deepEqual(h.saved(), original);
});
test('catalog errors and denied permission preserve manual model and saved provider', async () => {
  for (const [grant, reply] of [[false, async () => ({ ok: true, models: ['a'] })], [true, async () => ({ ok: false, error: '获取失败' })], [true, async () => ({ ok: true, models: [] })]]) {
    const h = await setup(original, grant, reply); await h.event('fetchModels');
    assert.equal(h.nodes.model.value, original.model); assert.deepEqual(h.saved(), original); assert.equal(h.nodes.fetchModels.disabled, false); assert.equal(h.nodes.modelListRow.hidden, true);
    if (!grant) assert.equal(h.calls.length, 1);
  }
});
test('synthetic catalog fetch and selection have no effect', async () => {
  const h = await setup(); await h.event('fetchModels', 'click', false);
  assert.equal(h.calls.length, 1); assert.equal(h.permissions.length, 0);
  await h.event('fetchModels'); h.nodes.modelList.value = 'model-a'; await h.event('modelList', 'change', false);
  assert.equal(h.nodes.model.value, original.model);
});
test('editing address or key invalidates catalog and forged selection cannot set a model', async () => {
  for (const field of ['baseURL', 'apiKey']) {
    const h = await setup(); await h.event('fetchModels');
    h.nodes[field].value = field === 'baseURL' ? 'https://api.other.example/v1' : 'NEW-TEST-KEY'; await h.event(field, 'input');
    assert.equal(h.nodes.modelListRow.hidden, true);
    h.nodes.modelList.value = 'model-a'; await h.event('modelList', 'change'); assert.equal(h.nodes.model.value, original.model);
  }
});
test('late catalog is discarded if form changes even without input event', async () => {
  let resolve; const h = await setup(original, true, () => new Promise(r => { resolve = r; }));
  const pending = h.event('fetchModels'); await flush();
  h.nodes.baseURL.value = 'https://api.other.example/v1'; resolve({ ok: true, models: ['late-model'] }); await pending;
  assert.equal(h.nodes.modelListRow.hidden, true); assert.equal(h.nodes.model.value, original.model); assert.equal(h.nodes.fetchModels.disabled, false);
});
test('catalog concurrent clicks issue only one request and preserve busy state', async () => {
  let resolve; const h = await setup(original, true, () => new Promise(r => { resolve = r; }));
  const pending = h.event('fetchModels'); await flush(); await h.event('fetchModels');
  assert.equal(h.calls.filter(x => x.type === 'provider.models').length, 1); assert.equal(h.nodes.save.disabled, true);
  resolve({ ok: true, models: ['a'], partial: true }); await pending; assert.match(h.nodes.status.textContent, /不完整/);
});
test('catalog cannot reuse old key after a silent address change', async () => {
  const h = await setup(); h.nodes.baseURL.value = 'https://api.other.example/v1'; await h.event('fetchModels');
  assert.equal(h.nodes.apiKey.value, ''); assert.equal(h.calls.length, 1); assert.equal(h.permissions.length, 0); assert.deepEqual(h.saved(), original);
});
test('reload restores unsaved form and model changes require renewed visual confirmation', async () => {
  const h = await setup(); await h.event('model', 'input'); assert.equal(h.nodes.vision.checked, false);
  h.nodes.preset.value = 'openai'; await h.event('applyPreset'); await h.event('reload');
  assert.equal(h.nodes.baseURL.value, original.baseURL); assert.equal(h.nodes.apiKey.value, original.apiKey); assert.equal(h.nodes.preset.value, 'custom');
});
