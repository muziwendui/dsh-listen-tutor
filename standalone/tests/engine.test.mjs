import test from 'node:test';
import assert from 'node:assert/strict';
import { createEngine } from '../extension/engine.mjs';
const key = 'BV1234567890:p1';
const url = 'https://www.bilibili.com/video/BV1234567890?p=1';
const sender = { id: 'extension-test', frameId: 0, url, tab: { id: 1 } };
const options = { id: 'extension-test', frameId: 0, url: 'safari-web-extension://test/options.html' };
const provider = { baseURL: 'https://api.example.com/v1', model: 'mock', apiKey: 'DUMMY-TEST-KEY', vision: false };
let serial = 0;
function message(type = 'ai.ask', extra = {}) { return { type, courseKey: key, generation: 1, requestId: `request-${++serial}`, duration: 80, time: 10, question: '解释笔记', materials: { notes: '测试课堂笔记', sourceScope: '仅前10秒', shots: [] }, ...extra }; }
function lesson() { return { schemaVersion: 1, courseKey: key, duration: 80, timing: 'subtitle', sourceScope: '仅前10秒笔记', segments: Array.from({ length: 8 }, (_, i) => ({ t0: i * 10, t1: (i + 1) * 10, title: `段${i}`, body: '未提供该时段材料' })) }; }
const response = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
function setup(overrides = {}) {
  const calls = [], saved = new Map(); let current = { ...provider };
  const deps = { extensionId: sender.id, optionsURL: options.url, tabURL: async () => url, getProvider: async () => current, setProvider: async p => { current = p; }, hasPermission: async () => true, getLesson: async k => saved.get(k), setLesson: async (k, l) => saved.set(k, l), deleteLesson: async k => saved.delete(k), fetch: async (...args) => { calls.push(args); return response('仅能根据所提供笔记回答。'); }, ...overrides };
  return { engine: createEngine(deps), calls, saved, deps };
}
test('provider operations require the exact extension options sender', async () => {
  const { engine } = setup();
  for (const s of [sender, { ...options, id: 'other' }, { ...options, frameId: 2 }, { ...options, url: options.url + '?fake=1' }]) {
    for (const type of ['provider.get', 'provider.save', 'provider.clear']) { const result = await engine.handle({ type, provider }, s); assert.equal(result.ok, false); assert.ok(!JSON.stringify(result).includes(provider.apiKey)); }
  }
  assert.equal((await engine.handle({ type: 'provider.get' }, options)).provider.apiKey, provider.apiKey);
  assert.equal((await engine.handle({ type: 'provider.save', provider }, options)).ok, true);
  assert.equal((await engine.handle({ type: 'provider.clear' }, options)).ok, true);
  assert.equal((await engine.handle({ type: 'provider.get' }, options)).provider, null);
});
test('page cannot supply endpoints, read foreign course, or use subframes', async () => {
  const { engine, calls } = setup();
  for (const field of ['endpoint', 'baseURL', 'provider', 'apiKey', 'model']) assert.equal((await engine.handle(message('ai.ask', { [field]: 'bad' }), sender)).ok, false);
  for (const s of [{ ...sender, id: 'other' }, { ...sender, frameId: 1 }, { ...sender, url: 'https://evil.example.com' }]) assert.equal((await engine.handle(message(), s)).ok, false);
  assert.equal((await engine.handle(message('course.load', { courseKey: 'BV1234567890:p2' }), sender)).ok, false);
  assert.equal((await setup({ tabURL: async () => 'https://www.bilibili.com/video/BV1234567890?p=2' }).engine.handle(message(), sender)).ok, false);
  assert.equal(calls.length, 0);
});
test('mock API uses configured HTTPS endpoint, no redirects/cookies, correlation, and no secret return', async () => {
  const { engine, calls } = setup(); const input = message(); const result = await engine.handle(input, sender);
  assert.equal(result.ok, true); for (const k of ['requestId', 'courseKey', 'generation']) assert.equal(result[k], input[k]);
  assert.equal(calls[0][0], 'https://api.example.com/v1/chat/completions');
  assert.equal(calls[0][1].redirect, 'error'); assert.equal(calls[0][1].credentials, 'omit'); assert.equal(calls[0][1].referrerPolicy, 'no-referrer');
  assert.equal(calls[0][1].headers.Authorization, `Bearer ${provider.apiKey}`);
  const body = JSON.parse(calls[0][1].body); assert.match(body.messages[0].content, /未直接听取音频/); assert.match(body.messages[1].content[0].text, /测试课堂笔记/);
  assert.ok(!JSON.stringify(result).includes(provider.apiKey));
});
test('empty evidence, oversized inputs, missing permission and no vision never call API', async () => {
  const { engine, calls } = setup();
  const shot = { courseKey: key, time: 10, capturedAt: new Date().toISOString(), dataURL: 'data:image/jpeg;base64,YQ==' };
  for (const extra of [{ materials: { notes: '', sourceScope: '标题', shots: [] } }, { question: 'x'.repeat(4001) }, { materials: { notes: '', sourceScope: '画面', shots: [shot] } }]) assert.equal((await engine.handle(message('ai.ask', extra), sender)).ok, false);
  assert.equal(calls.length, 0);
  const blocked = setup({ hasPermission: async () => false }); assert.equal((await blocked.engine.handle(message(), sender)).ok, false); assert.equal(blocked.calls.length, 0);
});
test('vision opt-in sends current captured image, generation never claims exact subtitle timing', async () => {
  const calls = []; const { engine, saved } = setup({ getProvider: async () => ({ ...provider, vision: true }), fetch: async (...args) => { calls.push(args); return response(JSON.stringify(lesson())); } });
  const shot = { courseKey: key, time: 10, capturedAt: new Date().toISOString(), dataURL: 'data:image/jpeg;base64,YQ==' };
  const result = await engine.handle(message('ai.generate', { materials: { notes: '', sourceScope: '仅10秒画面', shots: [shot] } }), sender);
  assert.equal(result.ok, true); assert.equal(result.lesson.timing, 'visual-anchors'); assert.equal(saved.size, 0);
  assert.equal(JSON.parse(calls[0][1].body).messages[1].content[1].image_url.url, shot.dataURL);
  assert.equal((await engine.handle(message('course.save', { lesson: result.lesson }), sender)).ok, true); assert.equal(saved.size, 1);
});
test('duplicate concurrent requests are blocked and busy state is released on failure', async () => {
  let unblock; const gate = new Promise(resolve => { unblock = resolve; }); let started; const ready = new Promise(resolve => { started = resolve; });
  const { engine } = setup({ fetch: async () => { started(); await gate; throw new Error('DUMMY-TEST-KEY raw server details'); } });
  const first = message(); const pending = engine.handle(first, sender); await ready;
  assert.equal((await engine.handle(message(), sender)).ok, false);
  unblock(); const failure = await pending; assert.equal(failure.ok, false); assert.ok(!failure.error.includes('DUMMY'));
  assert.match((await engine.handle(first, sender)).error, /重复/);
  assert.match((await engine.handle(message(), sender)).error, /无法连接/);
});
test('request completion after tab switches is discarded', async () => {
  let current = url;
  const { engine } = setup({ tabURL: async () => current, fetch: async () => { current = 'https://www.bilibili.com/video/BV1234567890?p=2'; return response('旧课结果'); } });
  const result = await engine.handle(message(), sender); assert.equal(result.ok, false); assert.equal(result.answer, undefined);
});
test('HTTP failure and invalid upstream JSON do not expose raw response', async () => {
  for (const mock of [async () => new Response('DUMMY-TEST-KEY PRIVATE', { status: 401 }), async () => new Response('DUMMY-TEST-KEY NOT JSON'), async () => response('x'.repeat(240001))]) {
    const result = await setup({ fetch: mock }).engine.handle(message(), sender); assert.equal(result.ok, false); assert.ok(!JSON.stringify(result).includes('DUMMY'));
  }
});
test('abort timeout is safe and permits a subsequent request', async () => {
  const { engine } = setup({ timeoutMs: 5, fetch: async (_url, opts) => new Promise((_, reject) => opts.signal.addEventListener('abort', () => reject(new Error('abort')), { once: true })) });
  assert.match((await engine.handle(message(), sender)).error, /超时/);
  assert.match((await engine.handle(message(), sender)).error, /超时/);
});
test('course storage retries after transient load failure and clears only current key', async () => {
  let failed = false; const saved = new Map([[key, lesson()], ['BV1234567890:p2', { other: true }]]);
  const { engine } = setup({ getLesson: async k => { if (!failed) { failed = true; throw new Error('disk'); } return saved.get(k); }, deleteLesson: async k => saved.delete(k) });
  assert.equal((await engine.handle(message('course.load'), sender)).ok, false);
  assert.equal((await engine.handle(message('course.load'), sender)).ok, true);
  assert.equal((await engine.handle(message('course.clear'), sender)).ok, true);
  assert.ok(saved.has('BV1234567890:p2')); assert.ok(!saved.has(key));
});
test('speech-only summary and chart use a single text model key', async () => {
  const doc={title:'课堂',steps:['甲','乙'],note:'待核对'};
  const payloads=[];
  const h=setup({fetch:async (_,o)=>{ payloads.push(o); return response(JSON.stringify(doc)); }});
  const materials={sourceScope:'仅语音',notes:'',shots:[],transcript:[{t0:0,t1:10,courseKey:key,uncertain:true,text:'课件之外的知识'}]};
  for (const type of ['ai.summary','ai.recent','ai.diagram']) {
    const r=await h.engine.handle(message(type,{materials}),sender);
    assert.equal(r.ok,true); assert.ok(payloads.at(-1).body.includes('课件之外的知识'));
    if (type==='ai.recent') {
      assert.match(payloads.at(-1).body,/补出最容易跟丢的推理/);
      assert.match(payloads.at(-1).body,/类比的限度/);
    }
    if (type==='ai.diagram') assert.deepEqual(r.diagram,doc);
  }
  assert.equal(payloads.length,3);
});
test('image service is separately authorized and receives no materials, lecture ID, or text provider key', async()=>{
  let art;
  const h=setup({getImage:async()=>art, setImage:async p=>art=p, fetch:async(...args)=>{
    h.calls.push(args); return Response.json({data:[{b64_json:'iVBORw0KGgo='}]});
  }});
  const conf={type:'provider.image.save',provider:{baseURL:'https://image.example.com/v1',apiKey:'art-test-key',model:'image1'}};
  assert.equal((await h.engine.handle(conf,sender)).ok,false);
  assert.equal((await h.engine.handle(conf,options)).ok,true);
  assert.equal((await h.engine.handle({type:'provider.image.get'},options)).provider.apiKey,undefined);
  const reply=await h.engine.handle(message('ai.image',{prompt:'画图'}),sender);
  assert.equal(reply.image.format,'png');
  const [endpoint,req]=h.calls[0]; assert.equal(endpoint,'https://image.example.com/v1/images/generations');
  assert.equal(req.headers.Authorization,'Bearer art-test-key');
  for (const secret of [key,provider.apiKey,'测试课堂笔记']) assert.ok(!req.body.includes(secret));
});
