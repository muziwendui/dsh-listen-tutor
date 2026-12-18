/* Background-only loopback bridge. No network command can authorize capture. */
(() => {
  'use strict';
  const C = globalThis.ListenTutorCore;
  const ORIGIN = 'http://127.0.0.1/*'; // WebExtension host patterns cannot constrain a port.
  const ENDPOINT = 'http://127.0.0.1:43187/v1/command';
  const STATES = ['idle', 'waiting', 'recording', 'paused', 'stopped', 'error'];
  const MESSAGES = { idle: '助手空闲', waiting: '已绑定；请在Mac助手确认其它Safari页面静音，再点开始', recording: '本地转写中（Safari应用音频）', paused: '视频暂停或定位中', stopped: '转写已停止；重新绑定后需在Mac助手开始', error: '助手不可用，请查看Mac助手窗口说明' };
  function createBridge(deps) {
    let active = null, tail = Promise.resolve();
    const optionsSender = s => s?.id === deps.extensionId && s.url === deps.optionsURL && (s.frameId === undefined || s.frameId === 0);
    const now = () => (deps.now || Date.now)();
    const tokenOK = t => typeof t === 'string' && /^[a-f0-9]{64}$/.test(t);
    async function command(token, fields) {
      if (!tokenOK(token)) C.fail('请先在设置页配对Mac语音助手');
      if (!await deps.hasPermission(ORIGIN)) C.fail('本机助手尚未授权，请在设置页配对');
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), deps.timeoutMs || 4000);
      try {
        const r = await deps.fetch(ENDPOINT, { method: 'POST', redirect: 'error', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(fields) });
        if (!r.ok) C.fail('Mac助手连接或配对失败；请检查助手窗口并重新配对');
        let raw = '', bytes = 0;
        if (r.body?.getReader) {
          const reader = r.body.getReader(), decoder = new TextDecoder();
          while (true) {
            const part = await reader.read(); if (part.done) break;
            bytes += part.value.byteLength;
            if (bytes > 512000) { await reader.cancel(); C.fail('助手响应过大，已停止跟听'); }
            raw += decoder.decode(part.value, { stream: true });
          }
          raw += decoder.decode();
        } else { raw = await r.text(); if (new TextEncoder().encode(raw).byteLength > 512000) C.fail('助手响应过大，已停止跟听'); }
        if (raw.includes(token)) C.fail('助手响应异常，已停止跟听');
        let data; try { data = JSON.parse(raw); } catch { C.fail('助手响应格式错误'); }
        if (data?.ok !== true) C.fail('助手拒绝操作；请在Mac助手查看状态，必要时重新绑定');
        return data;
      } catch (e) {
        if (e instanceof C.SafeError) throw e;
        C.fail('无法连接Mac助手或请求超时；跟听已断开，请检查助手后重新绑定');
      } finally { clearTimeout(timer); }
    }
    function clock(m) {
      if (!C.finite(m.duration, 1, 86400) || !C.finite(m.time, 0, m.duration) || !C.finite(m.rate, 0.25, 4) || typeof m.paused !== 'boolean' || typeof m.seeking !== 'boolean' || !Number.isSafeInteger(m.seekSerial) || m.seekSerial < 0) C.fail('视频时间或播放状态无效');
      return { time: m.time, duration: m.duration, rate: m.rate, paused: m.paused, seeking: m.seeking, seekSerial: m.seekSerial };
    }
    function snapshot(data, binding) {
      if (data.version !== 1 || data.sessionId !== binding.sessionId || data.courseKey !== binding.courseKey || !STATES.includes(data.state) || !Array.isArray(data.segments) || data.segments.length > 200) C.fail('助手会话或课程不匹配');
      let cursor = binding.cursor;
      const segments = data.segments.map(s => {
        if (!Number.isSafeInteger(s.id) || s.id <= cursor || !C.finite(s.t0, 0, binding.duration) || !C.finite(s.t1, s.t0, binding.duration) || s.uncertain !== true) C.fail('助手转写时间或编号无效');
        cursor = s.id;
        return { id: s.id, t0: s.t0, t1: s.t1, text: C.text(s.text, 4000, '转写内容'), uncertain: true, courseKey: binding.courseKey };
      });
      if (data.cursor !== cursor) C.fail('助手转写游标无效');
      binding.cursor = cursor;
      const draft = C.text(data.draft ?? '', 2000, '实时预览', true);
      const message = data.finishing ? '已暂停 · 正在收尾最后一句' :
        data.state === 'waiting' && data.authorized ? '正在启动本机识别…' : MESSAGES[data.state];
      return { sessionId: binding.sessionId, state: data.state, message, draft, segments, cursor };
    }
    async function stop(binding, token) {
      if (binding) try { await command(token, { op: 'stop', sessionId: binding.sessionId, courseKey: binding.courseKey }); } catch { /* Native heartbeat expiry is the final fail-closed guard. */ }
    }
    async function run(m, sender) {
      let envelope = {};
      try {
        if (['voice.pair', 'voice.status', 'voice.unpair'].includes(m?.type)) {
          if (!optionsSender(sender)) C.fail('只有扩展设置页可以配对助手');
          if (m.type === 'voice.unpair') {
            const old = active; active = null; await stop(old, await deps.getToken()); await deps.setToken(null); return { ok: true };
          }
          const token = m.type === 'voice.pair' ? m.token : await deps.getToken();
          const data = await command(token, { op: 'status' });
          if (data.version !== 1 || !STATES.includes(data.state)) C.fail('助手版本不兼容');
          if (m.type === 'voice.pair') { const old = active; active = null; await stop(old, await deps.getToken()); await deps.setToken(token); }
          return { ok: true, state: data.state, message: MESSAGES[data.state] };
        }
        envelope = C.requestEnvelope(m);
        if (sender?.id !== deps.extensionId || sender.frameId !== 0 || !Number.isInteger(sender.tab?.id) || C.courseFromURL(sender.url)?.key !== envelope.courseKey || C.courseFromURL(await deps.tabURL(sender.tab.id))?.key !== envelope.courseKey) C.fail('只允许当前课程的顶层页面跟听');
        if (['token', 'endpoint', 'baseURL', 'apiKey'].some(k => Object.hasOwn(m, k))) C.fail('页面不能指定助手凭据或地址');
        const token = await deps.getToken();
        if (m.type === 'voice.bind') {
          const playback = clock(m);
          const old = active; active = null; await stop(old, token);
          const binding = { ...playback, tabId: sender.tab.id, generation: envelope.generation, courseKey: envelope.courseKey, sessionId: (deps.uuid || (() => crypto.randomUUID()))(), cursor: 0, last: now() };
          active = binding;
          try {
            const data = await command(token, { op: 'bind', sessionId: binding.sessionId, courseKey: binding.courseKey, ...playback });
            const result = snapshot(data, binding); binding.last = now();
            return { ok: true, ...envelope, ...result };
          } catch (e) { active = null; await stop(binding, token); throw e; }
        }
        const binding = active;
        if (!binding || binding.tabId !== sender.tab.id || binding.courseKey !== envelope.courseKey || binding.generation !== envelope.generation || binding.sessionId !== m.sessionId) C.fail('跟听会话已失效，请重新绑定并在Mac助手开始');
        if (m.type === 'voice.stop') { active = null; await stop(binding, token); return { ok: true, ...envelope }; }
        if (m.type !== 'voice.sync') C.fail('不支持的跟听操作');
        try {
          if (now() - binding.last > 8000) C.fail('跟听心跳已超时，请重新绑定');
          const playback = clock(m);
          if (Math.abs(playback.duration - binding.duration) > 2) C.fail('视频时长已变化，请重新绑定');
          const data = await command(token, { op: 'sync', sessionId: binding.sessionId, courseKey: binding.courseKey, ...playback, after: binding.cursor });
          const result = snapshot(data, binding); binding.last = now();
          if (['stopped', 'error', 'idle'].includes(data.state)) active = null;
          return { ok: true, ...envelope, ...result };
        } catch (e) { active = null; await stop(binding, token); throw e; }
      } catch (e) { return { ok: false, ...envelope, error: e instanceof C.SafeError ? e.message : '语音助手操作失败，请重新配对或绑定' }; }
    }
    // Serialize binds/syncs/stops so an old stop can never race a new bind.
    function handle(m, s) { const next = tail.then(() => run(m, s)); tail = next.catch(() => {}); return next; }
    return { handle };
  }
  globalThis.ListenTutorVoice = Object.freeze({ createBridge });
})();
