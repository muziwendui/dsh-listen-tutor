// Minimal DOM/runtime simulation; not a replacement for real Safari integration testing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { randomUUID } from 'node:crypto';
const core = await readFile(new URL('../extension/core.js', import.meta.url), 'utf8');
const voice = await readFile(new URL('../extension/voice-panel.js', import.meta.url), 'utf8');
const study = await readFile(new URL('../extension/study.js', import.meta.url), 'utf8');
const content = await readFile(new URL('../extension/content.js', import.meta.url), 'utf8');
const flush = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
class Element {
  constructor(tag) { this.tagName = tag; this.children = []; this.textContent = ''; this.value = ''; this.dataset = {}; this.listeners = {}; this.disabled = false; this.classes = new Set(); this.classList = { toggle: (name, state) => state ? this.classes.add(name) : this.classes.delete(name) }; }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  setAttribute(name, value) { this[name] = value; }
  addEventListener(name, fn) { this.listeners[name] = fn; }
  attachShadow() { this.shadow = new Element('shadow'); return this.shadow; }
  querySelector() { return this.children.find(n => n.tagName === 'button' && n.classes.has('active')); }
  remove() {}
}
async function setup(handler) {
  const nodes = [], calls = []; let tick;
  const events = {}, timers = {};
  const video = { addEventListener(k,cb){ events[k]=cb; }, removeEventListener(k){ delete events[k]; }, playbackRate:1, seeking:false, currentTime: 10, duration: 80, paused: true, currentSrc: 'blob:course1', readyState: 3, videoWidth: 1280, videoHeight: 720 };
  const location = { href: 'https://www.bilibili.com/video/BV1234567890?p=1' };
  const document = { documentElement: new Element('html'), querySelector: () => video, createElement: tag => { const n = new Element(tag); if (tag === 'canvas') { n.getContext = () => ({ drawImage() {} }); n.toDataURL = () => 'data:image/jpeg;base64,YQ=='; } nodes.push(n); return n; } };
  const context = vm.createContext({ document, location, URL, Blob, crypto: { randomUUID }, confirm: () => true, setTimeout, clearTimeout, setInterval: (fn, ms) => { timers[ms] = fn; if(ms === 750) tick = fn; return 1; }, clearInterval() {}, window: { addEventListener() {} }, browser: { runtime: { getURL: name => `safari-web-extension://test/${name}`, sendMessage: async m => { calls.push(m); return handler(m); } } } });
  vm.runInContext(core, context); vm.runInContext(voice, context); vm.runInContext(study, context); vm.runInContext(content, context);
  const button = label => nodes.findLast(n => n.tagName === 'button' && n.textContent === label);
  const click = async label => { button(label).listeners.click({ isTrusted: true }); await flush(); };
  return { nodes, calls, video, events, timers, location, button, click, tick: () => tick(), text: () => nodes.map(n => n.textContent).join('\n') };
}
const reply = (m, extra = {}) => ({ ok: true, requestId: m.requestId, courseKey: m.courseKey, generation: m.generation, ...extra });
test('UI failed load restores buttons and explicit retry succeeds', async () => {
  let failed = false;
  const ui = await setup(m => { if (!failed) { failed = true; return { ...reply(m), ok: false, error: '本地暂时失败' }; } return reply(m, { lesson: null }); });
  await ui.click('确认当前分P，加载讲稿');
  assert.match(ui.text(), /本地暂时失败/); assert.equal(ui.button('重新加载').disabled, false);
  await ui.click('重新加载'); assert.equal(ui.calls.length, 2); assert.match(ui.text(), /课程已确认/);
});
test('UI discards an old answer after URL part switch and resets busy/materials', async () => {
  let release;
  const ui = await setup(m => m.type === 'ai.ask' ? new Promise(resolve => { release = () => resolve(reply(m, { answer: 'OLD-COURSE-ANSWER' })); }) : reply(m, { lesson: null }));
  await ui.click('确认当前分P，加载讲稿');
  const fields = ui.nodes.filter(n => n.tagName === 'textarea' && n['aria-label'] !== '校正转写'); fields[0].value = '解释'; fields[2].value = '笔记'; fields[3].value = '仅10秒';
  await ui.click('提问'); await ui.click('确认发送'); assert.equal(ui.button('提问').disabled, true);
  ui.location.href = 'https://www.bilibili.com/video/BV1234567890?p=2'; ui.tick();
  release(); await flush();
  assert.ok(!ui.text().includes('OLD-COURSE-ANSWER')); assert.equal(fields[0].value, ''); assert.equal(ui.button('确认当前分P，加载讲稿').disabled, false);
  await ui.click('确认当前分P，加载讲稿'); assert.equal(ui.button('提问').disabled, false);
});
test('same URL video-source change clears materials and requires reconfirmation', async () => {
  const ui = await setup(m => reply(m, { lesson: null })); await ui.click('确认当前分P，加载讲稿');
  const field = ui.nodes.find(n => n['aria-label'] === '向助教提问'); field.value = 'old';
  ui.video.currentSrc = 'blob:course2'; ui.tick();
  assert.equal(field.value, ''); assert.equal(ui.button('提问').disabled, true); assert.equal(ui.button('确认当前分P，加载讲稿').disabled, false);
});
test('synthetic page clicks do not issue requests', async () => {
  const ui = await setup(m => reply(m)); ui.button('确认当前分P，加载讲稿').listeners.click({ isTrusted: false }); await flush(); assert.equal(ui.calls.length, 0);
});
test('speech drives the panel and summary without screenshots, drafts or a manual scope', async () => {
  const ui = await setup(m => {
    if (m.type === 'voice.bind') return reply(m, { sessionId:'test', state:'waiting', message:'等待' });
    if (m.type === 'voice.sync') return reply(m, { sessionId:'test', state:'recording', message:'跟听', draft:'临时识别', segments:[
      { id:1, t0:1, t1:8, text:'老师额外举了一个例子', courseKey:m.courseKey, uncertain:true }
    ] });
    return reply(m, { answer:'已完成课堂总结' });
  });
  await ui.click('确认当前分P，加载讲稿'); await ui.click('绑定当前课，准备跟听');
  await ui.timers[1000](); await flush();
  assert.match(ui.text(),/临时识别/); assert.match(ui.text(),/老师额外/);
  await ui.click('校正');
  ui.nodes.find(n=>n['aria-label']==='校正转写').value='老师补充的例子（已核对）';
  await ui.click('保存校正');
  await ui.click('讲讲这段'); assert.equal(ui.calls.at(-1).type,'voice.sync');
  await ui.click('确认发送');
  const req=ui.calls.at(-1);
  assert.equal(req.type,'ai.recent');
  assert.equal(req.materials.transcript[0].text,'老师补充的例子（已核对）'); assert.equal(req.materials.transcript[0].corrected,true);
  assert.ok(!JSON.stringify(req).includes('临时识别'));
  await ui.click('停止跟听');
  assert.equal(ui.calls.at(-1).type,'voice.stop');
  assert.equal(ui.button('导出转写').disabled,false);
  ui.location.href='https://www.bilibili.com/video/BV1234567890?p=2'; ui.tick();
  assert.equal(ui.button('导出转写').disabled,true);
});
test('a seek is synchronized immediately; cancelling review never sends AI calls',async()=>{
  const ui=await setup(m=>reply(m,{sessionId:'abc',state:'waiting',message:'准备'}));
  await ui.click('确认当前分P，加载讲稿'); await ui.click('绑定当前课，准备跟听');
  ui.events.seeking({type:'seeking'}); await flush();
  assert.equal(ui.calls.at(-1).seekSerial,1);
  ui.nodes.filter(n=>n.tagName==='textarea')[3].value='笔记';
  await ui.click('总结本课'); await ui.click('取消');
  assert.equal(ui.calls.at(-1).type,'voice.sync');
});
test('marked explanation pins signed-off speech across playback, with optional reusable diagram', async () => {
  let sent = false;
  const ui = await setup(m => {
    if (m.type === 'voice.bind') return reply(m, {sessionId:'demo', state:'waiting'});
    if (m.type === 'voice.sync') {
      const segments = sent ? [] : [1,12,45].map(t0=>({t0,t1:t0+4,text:'原话'+t0,courseKey:m.courseKey,uncertain:true}));
      sent=true;
      return reply(m, {segments,state:'recording'});
    }
    if (m.type === 'ai.diagram') return reply(m, {diagram:{title:'原理',steps:['一','二'],note:'示例'}});
    return reply(m, {answer:'讲清推理'});
  });
  await ui.click('确认当前分P，加载讲稿'); await ui.click('绑定当前课，准备跟听');
  await ui.timers[1000](); await flush();
  const words=ui.nodes.find(n=>n.className==='words');
  assert.ok(!words.open);
  await ui.click('标记起点');
  ui.video.currentTime=32;
  await ui.click('讲讲这段'); await ui.click('确认发送');
  const recent=ui.calls.at(-1);
  assert.equal(recent.type,'ai.recent');
  assert.deepEqual(Array.from(recent.materials.transcript,t=>t.text),['原话12']);
  assert.equal(ui.calls.some(m=>m.type==='ai.diagram'),false);
  ui.video.currentTime=65;
  await ui.click('查看讲解图'); await ui.click('确认发送');
  const diagram=ui.calls.at(-1);
  assert.equal(diagram.type,'ai.diagram'); assert.equal(diagram.time,32);
  assert.deepEqual(diagram.materials,recent.materials);
  await ui.click('收起讲解图'); await ui.click('查看讲解图');
  assert.equal(ui.calls.filter(m=>m.type==='ai.diagram').length,1);
  ui.nodes.find(n=>n['aria-label']==='向助教提问').value='为什么？';
  await ui.click('追问'); await ui.click('确认发送');
  assert.equal(ui.calls.at(-1).time,32); assert.deepEqual(ui.calls.at(-1).materials,recent.materials);
  await ui.click('退出片段'); assert.ok(ui.button('提问'));
});
