import test from 'node:test';
import assert from 'node:assert/strict';
import { modelCatalogRequest, parseModelCatalog, validateConnection } from '../extension/core.mjs';
import { createEngine } from '../extension/engine.mjs';
const connection = { baseURL: 'https://api.example.com/v1', apiKey: 'TEST-ONLY-KEY' };
const options = { id: 'test-extension', frameId: 0, url: 'safari-web-extension://test/options.html' };
function setup(overrides = {}) {
  const calls = []; const writes = [];
  const deps = { extensionId: options.id, optionsURL: options.url, hasPermission: async () => true,
    getProvider: async () => { throw new Error('must not load saved credentials'); }, setProvider: async x => writes.push(x),
    fetch: async (...args) => { calls.push(args); return new Response(JSON.stringify({ data: [{ id: 'z' }, { id: 'a' }, { id: 'z' }] })); }, ...overrides };
  return { engine: createEngine(deps), calls, writes };
}
const message = (c = connection) => ({ type: 'provider.models', connection: c });
test('catalog needs only connection, normalizes endpoint, never infers arbitrary host', () => {
  assert.equal(validateConnection(connection).model, undefined);
  for (const baseURL of ['https://api.example.com/v1', 'https://api.example.com/v1/', 'https://api.example.com/v1/chat/completions']) {
    const r = modelCatalogRequest({ ...connection, baseURL }); assert.equal(r.url, 'https://api.example.com/v1/models'); assert.equal(r.headers.Authorization, 'Bearer TEST-ONLY-KEY');
  }
  for (const baseURL of ['http://example.com', 'https://user:pass@example.com', 'https://localhost', 'https://127.0.0.1', 'https://example.com?next=evil', 'https://example.com:9000']) assert.throws(() => modelCatalogRequest({ ...connection, baseURL }));
});
test('native Claude list headers only on exact official endpoint', () => {
  const r = modelCatalogRequest({ ...connection, baseURL: 'https://api.anthropic.com/v1' });
  assert.equal(r.url, 'https://api.anthropic.com/v1/models?limit=1000');
  assert.equal(r.headers['anthropic-version'], '2023-06-01'); assert.equal(r.headers['x-api-key'], connection.apiKey); assert.equal(r.headers.Authorization, undefined);
  const other = modelCatalogRequest({ ...connection, baseURL: 'https://api.anthropic.com.evil.example/v1' });
  assert.equal(other.headers['x-api-key'], undefined); assert.equal(other.headers.Authorization, 'Bearer TEST-ONLY-KEY');
});
test('catalog parser bounds, deduplicates, sorts and strips metadata or reflected key', () => {
  const data = { has_more: true, next: 'https://evil.example', data: [{ id: 'b', secret: connection.apiKey }, { id: 'a' }, { id: 'a' }, { id: connection.apiKey }, { id: 'x\n' }, { id: '' }, { id: 'x'.repeat(161) }] };
  assert.deepEqual(parseModelCatalog(data, connection.apiKey), { models: ['a', 'b'], partial: true });
  assert.equal(parseModelCatalog({ data: Array.from({ length: 1001 }, (_, i) => ({ id: `m${i}` })) }, connection.apiKey).models.length, 1000);
  for (const invalid of [{}, { data: [] }, { data: [{ id: connection.apiKey }] }]) assert.throws(() => parseModelCatalog(invalid, connection.apiKey));
});
test('only exact options sender can fetch catalog; rejected callers cause no network', async () => {
  const h = setup();
  for (const sender of [{ ...options, id: 'evil' }, { ...options, frameId: 1 }, { ...options, url: options.url + '?x' }, { ...options, url: 'https://www.bilibili.com/video/BV1234567890' }]) assert.equal((await h.engine.handle(message(), sender)).ok, false);
  assert.equal(h.calls.length, 0);
});
test('list uses safe GET only and returns ids without saving or fetching provider', async () => {
  const h = setup(); const result = await h.engine.handle(message(), options);
  assert.deepEqual(result, { ok: true, models: ['a', 'z'], partial: false }); assert.equal(h.writes.length, 0);
  const [url, init] = h.calls[0]; assert.equal(url, 'https://api.example.com/v1/models'); assert.equal(init.method, 'GET'); assert.equal(init.body, undefined);
  assert.equal(init.redirect, 'error'); assert.equal(init.credentials, 'omit'); assert.equal(init.referrerPolicy, 'no-referrer');
});
test('missing host permission prevents network access', async () => {
  const h = setup({ hasPermission: async () => false }); assert.equal((await h.engine.handle(message(), options)).ok, false); assert.equal(h.calls.length, 0);
});
test('HTTP, malformed, oversized and network errors are safe and retryable', async () => {
  for (const fetch of [async () => new Response(connection.apiKey, { status: 401 }), async () => new Response('not-json' + connection.apiKey), async () => new Response('x'.repeat(512001)), async () => { throw new Error(connection.apiKey); }]) {
    const h = setup({ fetch }); const r = await h.engine.handle(message(), options); assert.equal(r.ok, false); assert.ok(!JSON.stringify(r).includes(connection.apiKey)); assert.equal(h.writes.length, 0);
  }
});
test('catalog timeout releases lock and fails safely on repeat', async () => {
  const h = setup({ catalogTimeoutMs: 5, fetch: async (_url, init) => new Promise((_, reject) => init.signal.addEventListener('abort', () => reject(new Error('aborted')))) });
  for (let i = 0; i < 2; i++) assert.match((await h.engine.handle(message(), options)).error, /超时/);
});
test('only one catalog request can be in flight, lock is acquired before permission await', async () => {
  let release; const h = setup({ hasPermission: () => new Promise(resolve => { release = resolve; }) });
  const first = h.engine.handle(message(), options);
  assert.match((await h.engine.handle(message(), options)).error, /正在获取/); release(true); assert.equal((await first).ok, true);
});
