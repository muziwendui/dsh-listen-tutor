import test from 'node:test';
import assert from 'node:assert/strict';
import '../extension/core.js';
import '../extension/voice-engine.js';
import '../extension/study.js';

const url = 'https://www.bilibili.com/video/BV1234567890?p=1';
const sender = { id:'lesson', frameId:0, tab:{id:1}, url };
const options = { id:sender.id, frameId:0, url:'safari-web-extension://mock/options.html' };
const token = 'd'.repeat(64);
const key = 'BV1234567890:p1';
const clock = { generation:1, requestId:'request-001', courseKey:key, time:0, duration:400, rate:1, paused:false, seeking:false, seekSerial:0 };
function setup() {
  let now = 0, saved = token;
  const requests = [];
  const bridge = globalThis.ListenTutorVoice.createBridge({
    extensionId:sender.id, optionsURL:options.url, hasPermission: async () => true, tabURL:async () => url,
    now:()=>now, getToken: async () => saved, setToken: async t => saved=t, uuid:()=>crypto.randomUUID(),
    fetch:async (endpoint, opts) => {
      assert.equal(endpoint,'http://127.0.0.1:43187/v1/command');
      assert.equal(opts.headers.Authorization,'Bearer '+token);
      assert.equal(opts.credentials,'omit');
      const body = JSON.parse(opts.body); requests.push(body);
      const segments = body.after === 0 ? [{ id:1, t0:0, t1:2, text:'老师补充的例子', uncertain:true }] : [];
      return Response.json({ ok:true, version:1, ...body, segments, state:body.op==='sync'?'recording':'waiting',
        draft:'尚未定稿', cursor:segments.length ? 1 : (body.after||0) });
    }
  });
  return { requests, handle:(type,fields={},s=sender)=>bridge.handle({type,...clock,...fields},s), advance:n=>now+=n };
}
test('binding cannot start recording or leak the pairing code',async()=>{
  const h=setup();
  assert.equal((await h.handle('voice.pair',{token})).ok,false);
  assert.equal((await h.handle('voice.pair',{token},options)).ok,true);
  const result=await h.handle('voice.bind');
  assert.equal(result.state,'waiting');
  assert.ok(!JSON.stringify(result).includes(token));
  assert.deepEqual(h.requests.map(x=>x.op),['status','bind']);
  assert.equal((await h.handle('voice.bind',{token})).ok,false);
});
test('bridge isolates tab, page, seek state, draft and cursor',async()=>{
  const h=setup(), {sessionId}=await h.handle('voice.bind');
  assert.equal((await h.handle('voice.sync',{sessionId},{...sender,tab:{id:2}})).ok,false);
  assert.equal((await h.handle('voice.sync',{sessionId,generation:2})).ok,false);
  const s=await h.handle('voice.sync',{sessionId,rate:1.5,seekSerial:1});
  assert.equal(s.draft,'尚未定稿'); assert.equal(s.segments.length,1);
  assert.equal(s.segments[0].courseKey,key);
  assert.equal(h.requests.at(-1).seekSerial,1);
  const next=await h.handle('voice.sync',{sessionId});
  assert.equal(h.requests.at(-1).after,1); assert.deepEqual(next.segments,[]);
});
test('bridge heartbeat or new bind invalidates the earlier session',async()=>{
  const h=setup(), old=await h.handle('voice.bind'), fresh=await h.handle('voice.bind');
  assert.equal((await h.handle('voice.stop',{sessionId:old.sessionId})).ok,false);
  h.advance(8100);
  assert.equal((await h.handle('voice.sync',{sessionId:fresh.sessionId})).ok,false);
  assert.equal(h.requests.at(-1).op,'stop');
});
test('recent summary uses speech only, excludes other times and refuses empty input',()=>{
  const data=[2,200,305].map(t0=>({courseKey:key, t0, t1:t0+2, text:String(t0), uncertain:true}));
  const recent=globalThis.ListenTutorStudy.select('ai.recent',250,400,key,data,[{}],'个人资料','');
  assert.equal(recent.notes,''); assert.equal(recent.shots.length,0);
  assert.deepEqual(recent.transcript.map(t=>t.text),['200']);
  assert.throws(()=>globalThis.ListenTutorStudy.select('ai.recent',120,400,key,data,[],'笔记',''));
});
test('diagrams accept only bounded strings and escape XML',()=>{
  const d={title:'课堂 <文字>',steps:['<script>','a & b'],note:'测试'};
  const svg=globalThis.ListenTutorStudy.diagramSVG(globalThis.ListenTutorCore.diagram(JSON.stringify(d)));
  assert.ok(!svg.includes('<script>')); assert.ok(svg.includes('a &amp; b'));
  assert.throws(()=>globalThis.ListenTutorCore.diagram('{"steps":[]}'));
});
