/* Shared pure functions. Classic script for Safari; core.mjs exposes the same implementation to tests. */
(() => {
  'use strict';
  class SafeError extends Error {}
  const fail = (message) => { throw new SafeError(message); };
  const text = (value, max, label, empty = false) => {
    if (typeof value !== 'string' || value.length > max || (!empty && !value.trim())) fail(`${label}无效或过长`);
    return value.trim();
  };
  const finite = (value, min, max) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
  function courseFromURL(raw) {
    try {
      const u = new URL(raw);
      if (u.protocol !== 'https:' || u.hostname !== 'www.bilibili.com' || u.port || u.username || u.password) return null;
      const match = u.pathname.match(/^\/video\/(BV[0-9A-Za-z]{10})\/?$/);
      const p = u.searchParams.get('p') || '1';
      if (!match || !/^[1-9]\d{0,3}$/.test(p)) return null;
      return { bvid: match[1], p: Number(p), key: `${match[1]}:p${Number(p)}` };
    } catch { return null; }
  }
  function validKey(key) { return typeof key === 'string' && /^BV[0-9A-Za-z]{10}:p[1-9]\d{0,3}$/.test(key); }
  function providerURL(raw) {
    text(raw, 500, 'API地址');
    let u;
    try { u = new URL(raw); } catch { fail('API地址无效'); }
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || /[?#]/.test(raw)) fail('API只允许无用户名、密码、查询和片段的HTTPS地址');
    const hostname = u.hostname.replace(/\.$/, '');
    if (u.port || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || !hostname.includes('.') || /^[\d.]+$/.test(hostname) || hostname.includes(':')) fail('请使用标准443端口的公开HTTPS API域名，不支持本机或IP地址');
    u.hostname = hostname;
    const path = u.pathname.replace(/\/+$/, '');
    u.pathname = path.endsWith('/chat/completions') ? path : `${path}/chat/completions`;
    return { endpoint: u.href, origin: `${u.origin}/*` };
  }
  function validateConnection(input) {
    if (!input || typeof input !== 'object') fail('请配置API');
    const url = providerURL(input.baseURL);
    const apiKey = text(input.apiKey, 4096, 'API密钥');
    if (/[\r\n]/.test(apiKey)) fail('API密钥无效');
    return { baseURL: input.baseURL.trim(), apiKey, ...url };
  }
  function validateProvider(input) {
    const connection = validateConnection(input);
    return { ...connection, model: text(input.model, 160, '模型'), vision: input.vision === true };
  }
  function imageProvider(input) {
    if (!input) fail('请先在扩展设置里配置插图模型，或使用文字模型画机制图');
    const baseURL = text(input.baseURL, 500, '绘图地址').replace(/\/+$/, '').replace(/\/images\/generations$/, '');
    const provider = validateProvider({ ...input, baseURL });
    return { ...provider, endpoint: provider.endpoint.replace(/\/chat\/completions$/, '/images/generations') };
  }
  function diagram(raw) {
    let d;
    try { d = JSON.parse(raw.trim().replace(/^\x60{3}(?:json)?\s*/i, '').replace(/\s*\x60{3}$/, '')); }
    catch { fail('未获得有效机制图，请核对材料或改用总结'); }
    if (!Array.isArray(d?.steps) || d.steps.length < 2 || d.steps.length > 6) fail('无法从材料生成可靠的机制图，请补充转写或笔记');
    const line = (v, n) => text(v, n, '图中文字').replace(/\s+/g, ' ');
    return { title: line(d.title, 40), steps: d.steps.map(v => line(v, 72)), note: line(d.note, 120) };
  }
  function modelCatalogRequest(input) {
    const connection = validateConnection(input);
    const url = new URL(connection.endpoint.replace(/\/chat\/completions$/, '/models'));
    const headers = { Accept: 'application/json', Authorization: `Bearer ${connection.apiKey}` };
    // Native Claude list endpoint; never send these headers to an inferred third-party host.
    if (url.origin === 'https://api.anthropic.com' && url.pathname === '/v1/models') {
      delete headers.Authorization;
      headers['x-api-key'] = connection.apiKey;
      headers['anthropic-version'] = '2023-06-01';
      url.searchParams.set('limit', '1000');
    }
    return { ...connection, url: url.href, headers };
  }
  function parseModelCatalog(data, apiKey) {
    if (!Array.isArray(data?.data)) fail('服务商未返回兼容的模型列表；仍可手动填写模型ID');
    const ids = new Set();
    let partial = data.has_more === true || data.data.length > 1000;
    for (const item of data.data.slice(0, 1000)) {
      const id = item?.id;
      if (typeof id !== 'string' || !id.trim() || id !== id.trim() || id.length > 160 || /[\x00-\x1f\x7f]/.test(id) || id.includes(apiKey)) { partial = true; continue; }
      ids.add(id);
    }
    if (!ids.size) fail('服务商未返回可用模型ID；请检查权限或手动填写');
    return { models: [...ids].sort(), partial };
  }
  function validateLesson(input, key, expectedDuration) {
    if (typeof input === 'string') {
      text(input, 250000, '讲稿JSON');
      try { input = JSON.parse(input); } catch { fail('讲稿不是有效JSON'); }
    }
    if (!input || input.schemaVersion !== 1 || input.courseKey !== key || !validKey(key)) fail('讲稿版本或课程key不匹配');
    if (!finite(input.duration, 1, 86400)) fail('讲稿时长无效');
    if (expectedDuration && Math.abs(input.duration - expectedDuration) > 2) fail('讲稿时长与当前视频不匹配');
    if (!['estimated', 'visual-anchors', 'subtitle'].includes(input.timing)) fail('必须声明时间依据');
    if (!Array.isArray(input.segments) || input.segments.length < 8 || input.segments.length > 20) fail('讲稿必须为8–20段');
    let cursor = 0;
    const segments = input.segments.map(s => {
      if (!s || !finite(s.t0, 0, input.duration) || !finite(s.t1, 0, input.duration) || s.t1 <= s.t0 || Math.abs(s.t0 - cursor) > 0.05) fail('各段必须按顺序无缝覆盖整个视频');
      cursor = s.t1;
      return { t0: s.t0, t1: s.t1, title: text(s.title, 200, '段标题'), body: text(s.body, 10000, '段正文') };
    });
    if (Math.abs(cursor - input.duration) > 0.05) fail('讲稿未覆盖视频结尾');
    return { schemaVersion: 1, courseKey: key, duration: input.duration, timing: input.timing, sourceScope: text(input.sourceScope, 2000, '素材范围'), segments };
  }
  function segmentAt(lesson, time) {
    if (!lesson || !finite(time, 0, lesson.duration)) return -1;
    if (time === lesson.duration) return lesson.segments.length - 1;
    return lesson.segments.findIndex(s => time >= s.t0 && time < s.t1);
  }
  function validateMaterials(input, key, duration) {
    if (!input || !finite(duration, 1, 86400)) fail('等待视频时长加载');
    const notes = text(input.notes, 60000, '字幕或笔记', true);
    const sourceScope = text(input.sourceScope, 2000, '素材覆盖范围');
    if (!Array.isArray(input.shots) || input.shots.length > 6) fail('最多发送6张课件图');
    let bytes = 0;
    const shots = input.shots.map(s => {
      if (!s || s.courseKey !== key || !finite(s.time, 0, duration) || typeof s.capturedAt !== 'string' || !Number.isFinite(Date.parse(s.capturedAt))) fail('截图与当前课程不匹配');
      if (typeof s.dataURL !== 'string' || s.dataURL.length > 700000 || !/^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(s.dataURL)) fail('截图格式或大小无效');
      bytes += s.dataURL.length;
      return { courseKey: key, time: s.time, capturedAt: s.capturedAt, dataURL: s.dataURL };
    });
    if (bytes > 3000000) fail('截图总量过大，请减少图片');
    const inputTranscript = input.transcript === undefined ? [] : input.transcript;
    if (!Array.isArray(inputTranscript) || inputTranscript.length > 2000) fail('转写段数无效');
    let transcriptLength = 0;
    const transcript = inputTranscript.map(s => {
      if (!s || s.courseKey !== key || s.uncertain !== true || !finite(s.t0, 0, duration) || !finite(s.t1, s.t0, duration)) fail('转写课程或时间无效');
      const body = text(s.text, 4000, '转写内容'); transcriptLength += body.length;
      return { courseKey: key, t0: s.t0, t1: s.t1, text: body, uncertain: true, corrected: s.corrected === true };
    });
    if (transcriptLength > 60000) fail('转写内容最多60000字');
    if (!notes && !shots.length && !transcript.length) fail('请先获得语音转写、粘贴字幕/课程笔记或采集课件图，不能只靠标题生成');
    return { notes, sourceScope, shots, transcript };
  }
  function sameRequest(a, b) {
    return !!a && !!b && typeof a.requestId === 'string' && a.requestId.length >= 8 && validKey(a.courseKey) && Number.isSafeInteger(a.generation) && a.generation >= 0 && a.requestId === b.requestId && a.courseKey === b.courseKey && a.generation === b.generation;
  }
  function createSession() {
    let state = { courseKey: null, generation: 0, lesson: null, shots: [], notes: '', answer: '', busy: false, load: 'idle' };
    return { get: () => state, switchCourse(courseKey) { state = { courseKey, generation: state.generation + 1, lesson: null, shots: [], notes: '', answer: '', busy: false, load: 'idle' }; return state; }, accepts(ticket) { return state.courseKey === ticket.courseKey && state.generation === ticket.generation; } };
  }
  function requestEnvelope(message) {
    if (!message || !validKey(message.courseKey) || !Number.isSafeInteger(message.generation) || message.generation < 0 || typeof message.requestId !== 'string' || !/^[a-zA-Z0-9-]{8,80}$/.test(message.requestId)) fail('请求标识无效');
    return { requestId: message.requestId, courseKey: message.courseKey, generation: message.generation };
  }
  globalThis.ListenTutorCore = Object.freeze({ SafeError, fail, text, finite, courseFromURL, validKey, providerURL, validateConnection, modelCatalogRequest, parseModelCatalog, validateProvider, imageProvider, diagram, validateLesson, segmentAt, validateMaterials, sameRequest, createSession, requestEnvelope });
})();
