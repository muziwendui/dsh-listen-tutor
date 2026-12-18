import test from 'node:test';
import assert from 'node:assert/strict';
import * as C from '../extension/core.mjs';
export const key = 'BV1234567890:p1';
export function lesson() { return { schemaVersion: 1, courseKey: key, duration: 80, timing: 'estimated', sourceScope: '仅前10秒笔记；其余未知', segments: Array.from({ length: 8 }, (_, i) => ({ t0: i * 10, t1: (i + 1) * 10, title: `段${i}`, body: i ? '未提供该时段材料' : '测试笔记' })) }; }
test('BV+p keys isolate parts and reject other origins/invalid paths', () => {
  assert.equal(C.courseFromURL('https://www.bilibili.com/video/BV1234567890/?p=2').key, 'BV1234567890:p2');
  assert.equal(C.courseFromURL('https://www.bilibili.com/video/BV1234567890').key, key);
  for (const u of ['http://www.bilibili.com/video/BV1234567890', 'https://evil.com/video/BV1234567890', 'https://www.bilibili.com.evil.com/video/BV1234567890', 'https://www.bilibili.com/video/BV1234567890?p=0', 'https://www.bilibili.com/video/BV1234567890?p=-1', 'https://www.bilibili.com/video/BV1234567890?p=1.2', 'https://www.bilibili.com/video/av123', 'https://user@www.bilibili.com/video/BV1234567890']) assert.equal(C.courseFromURL(u), null);
});
test('safe API endpoint normalizes suffix and rejects credential/redirect vectors', () => {
  assert.deepEqual(C.providerURL('https://api.example.com/v1/'), { endpoint: 'https://api.example.com/v1/chat/completions', origin: 'https://api.example.com/*' });
  assert.equal(C.providerURL('https://api.example.com/v1/chat/completions').endpoint, 'https://api.example.com/v1/chat/completions');
  for (const u of ['http://api.example.com', 'https://u:p@api.example.com', 'https://api.example.com?token=a', 'https://api.example.com#x', 'https://api.example.com?', 'https://localhost/v1', 'https://localhost./v1', 'https://api.local./v1', 'https://api.example.com:8443/v1', 'https://api.local/v1', 'https://127.0.0.1', 'https://[::1]', 'file:///tmp/test', 'javascript:alert(1)']) assert.throws(() => C.providerURL(u), C.SafeError);
  assert.throws(() => C.validateProvider({ baseURL: 'https://api.example.com', model: 'm', apiKey: 'a\nb' }), C.SafeError);
});
test('import whitelist, exact course, 8–20 coverage and duration validation', () => {
  const source = lesson(); source.apiKey = 'not-a-real-secret'; source.segments[0].html = '<script>bad</script>';
  const clean = C.validateLesson(JSON.stringify(source), key, 80);
  assert.equal(clean.apiKey, undefined); assert.equal(clean.segments[0].html, undefined);
  const mutations = [x => x.courseKey = 'BV1234567890:p2', x => x.schemaVersion = 2, x => x.segments.pop(), x => x.segments[1].t0 = 11, x => x.segments[1].t0 = 9, x => x.segments[7].t1 = 79, x => x.segments[0].t0 = 1, x => x.timing = 'exact', x => x.sourceScope = '', x => x.segments[0].body = '', x => x.duration = Infinity];
  for (const mutate of mutations) { const value = lesson(); mutate(value); assert.throws(() => C.validateLesson(value, key, 80), C.SafeError); }
  assert.throws(() => C.validateLesson(lesson(), key, 100), C.SafeError);
  assert.throws(() => C.validateLesson('{', key), C.SafeError);
});
test('segment lookup has explicit boundaries including video end', () => {
  const value = lesson();
  assert.equal(C.segmentAt(value, 0), 0); assert.equal(C.segmentAt(value, 9.99), 0); assert.equal(C.segmentAt(value, 10), 1); assert.equal(C.segmentAt(value, 80), 7);
  for (const t of [-1, 81, NaN]) assert.equal(C.segmentAt(value, t), -1);
});
test('materials require evidence and bounds, never just title', () => {
  const base = { notes: '', sourceScope: '一张画面', shots: [] };
  assert.throws(() => C.validateMaterials({ ...base, title: '课程标题' }, key, 80), /不能只靠标题/);
  const shot = { courseKey: key, time: 10, capturedAt: '2026-11-20T12:00:00Z', dataURL: 'data:image/jpeg;base64,YQ==' };
  assert.equal(C.validateMaterials({ ...base, shots: [shot] }, key, 80).shots.length, 1);
  for (const patch of [{ courseKey: 'BV1234567890:p2' }, { time: 90 }, { capturedAt: 'invalid' }, { dataURL: 'https://image.example.com/a.jpg' }]) assert.throws(() => C.validateMaterials({ ...base, shots: [{ ...shot, ...patch }] }, key, 80), C.SafeError);
  assert.throws(() => C.validateMaterials({ ...base, notes: 'x'.repeat(60001) }, key, 80), C.SafeError);
  assert.throws(() => C.validateMaterials({ ...base, shots: Array(7).fill(shot) }, key, 80), C.SafeError);
  assert.equal(C.validateMaterials({ ...base, notes: '课堂笔记' }, key, 80).notes, '课堂笔记');
});
test('request correlation and generation reject old same-course responses', () => {
  const session = C.createSession(); session.switchCourse(key);
  const id = { courseKey: key, generation: session.get().generation, requestId: 'request-1234' };
  assert.deepEqual(C.requestEnvelope(id), id); assert.equal(C.sameRequest(id, { ...id }), true); assert.equal(C.sameRequest({}, {}), false);
  for (const patch of [{ requestId: 'request-5678' }, { courseKey: 'BV1234567890:p2' }, { generation: 9 }]) assert.equal(C.sameRequest(id, { ...id, ...patch }), false);
  Object.assign(session.get(), { notes: 'old', shots: [1], lesson: lesson(), answer: 'old', busy: true, load: 'failed' });
  session.switchCourse(key);
  assert.equal(session.accepts(id), false); assert.equal(session.get().busy, false); assert.equal(session.get().load, 'idle'); assert.equal(session.get().answer, ''); assert.deepEqual(session.get().shots, []); assert.equal(session.get().lesson, null);
  assert.throws(() => C.requestEnvelope({ ...id, generation: -1 }), C.SafeError);
});
