/* Isolated-world view/controller. Only text + playback state cross to the background. */
(() => {
  'use strict';
  const C = globalThis.ListenTutorCore;
  function createPanel({ parent, el, button, ready, context, send, fmt, onState, onClear, download }) {
    let bound = null, epoch = 0, busy = false, pending = false, parts = [], chars = 0, trimmed = false;
    let observed = null, seekSerial = 0, silentSince = 0;
    const box = el('details'); box.className = 'words'; box.append(el('summary', '查看老师原话'));
    const info = el('p', '', 'voice-status'); info.setAttribute('role', 'status'); parent.append(info);
    const row = el('div', undefined, 'row voice-row'); parent.append(row);
    const start = button('绑定当前课，准备跟听', begin, row);
    start.className = 'primary';
    const halt = button('停止跟听', () => { reset(false); report('已断开，已收文字保留在此页。若未收到停止信号，助手将在心跳超时后停止。'); }, row);
    const output = el('div', undefined, 'transcript'); output.setAttribute('aria-label', '转写记录，点击时间回看'); box.append(output);
    const draft = el('p', '', 'partial'); box.append(draft);
    box.addEventListener('toggle', () => { if (box.open) output.scrollTop = output.scrollHeight; });
    let editing = null;
    const editor = el('div', undefined, 'correction');
    editor.hidden = true;
    const editText = el('textarea'); editText.maxLength = 4000;
    editText.setAttribute('aria-label', '校正转写');
    editor.append(editText); box.append(editor);
    function closeEdit() { editing = null; editor.hidden = true; editText.value = ''; }
    button('保存校正', () => {
      const s = editing;
      if (!s || !parts.includes(s)) { closeEdit(); return; }
      const value = C.text(editText.value, 4000, '校正文字');
      if (chars - s.text.length + value.length > 60000) C.fail('已达到六万字，请导出后再修改');
      chars += value.length - s.text.length;
      s.text = value; s.corrected = true; closeEdit(); render();
    }, editor);
    button('不修改', closeEdit, editor);
    const status = el('div', undefined, 'row'); box.append(status);
    const counter = el('span', '', 'muted'); status.append(counter);
    const save = button('导出转写', () => {
      const c = context();
      if (!parts.length || parts[0].courseKey !== c.courseKey) return;
      const lines = parts.map(s => '[约' + fmt(s.t0) + '–' + fmt(s.t1) + '] ' + (s.corrected ? '［已手动校正］' : '') + s.text);
      download('转写-' + c.courseKey.replace(':', '-') + '.txt', [
        c.courseKey + ' · 按收听顺序 · 自动转写未经校对 · 时间为估算',
        trimmed ? '仅保留最近的转写，前文已截断。' : '', ...lines
      ].join('\n'), 'text/plain;charset=utf-8');
    }, status);
    const clear = button('清空转写并停止', () => {
      if (!parts.length || clear.textContent === '确认清空') { reset(true); return; }
      clear.textContent = '确认清空';
      setTimeout(() => { clear.textContent = '清空转写并停止'; }, 3500);
    }, status);
    const help = el('details'); help.append(el('summary', '取音范围和保存说明'),
      el('p', '先打开 Mac 语音助手并在设置页配对。采集整个 Safari 的声音，不使用麦克风。仅保留本页最近 6 万字或 2000 段，切课或刷新前请导出。暂停后请等最后一句定稿再停止。医学术语需回听核对。', 'muted'));
    box.append(help); parent.append(box);
    function report(text, state = 'idle') {
      info.textContent = text;
      start.hidden = !!bound;
      halt.hidden = !bound && !busy;
      info.hidden = state === 'recording' && !!parts.length && (!silentSince || Date.now() - silentSince <= 16000);
      start.disabled = busy || !!bound;
      halt.disabled = !bound && !busy;
      clear.disabled = !parts.length && !bound && !busy;
      onState(state);
    }
    function display(s) {
      const line = el('div', undefined, 'utterance');
      const jump = button(fmt(s.t0), () => {
        const c = context();
        if (c.confirmed && c.courseKey === s.courseKey && c.video) c.video.currentTime = s.t0;
      }, line);
      jump.title = '回放这句话（时间为估算）';
      line.append(el('span', s.text));
      const edit = button(s.corrected ? '已校' : '校正', () => {
        editing = s; editText.value = s.text; editor.hidden = false; editText.focus?.();
      }, line);
      edit.setAttribute('aria-label', '校正 ' + fmt(s.t0) + ' 的转写');
      output.append(line);
    }
    function playback() {
      const c = context(), v = c.video;
      if (C.courseFromURL(location.href)?.key !== c.courseKey) C.fail('课程已切换，跟听已断开');
      if (!c.confirmed || !v || !C.finite(v.duration, 1, 86400)) C.fail('请先确认当前课程并等待视频加载');
      return { time: Math.min(v.duration, Math.max(0, v.currentTime)), duration: v.duration, rate: v.playbackRate, paused: v.paused || v.ended || v.readyState < 3, seeking: !!v.seeking, seekSerial };
    }
    function envelope(c) { return { courseKey: c.courseKey, generation: c.generation, requestId: crypto.randomUUID() }; }
    async function call(type, fields, c) {
      const id = envelope(c); let timer;
      try {
        const r = await Promise.race([send({ type, ...fields, ...id }), new Promise((_, reject) => { timer = setTimeout(() => reject(new C.SafeError('语音助手超时，已断开跟听')), 12000); })]);
        if (!r?.ok || !C.sameRequest(r, id)) throw new C.SafeError(r?.error || '语音助手响应不匹配');
        return r;
      } finally { clearTimeout(timer); }
    }
    function render() {
      output.replaceChildren();
      for (const s of parts.slice(-80)) display(s);
      output.hidden = !parts.length;
      output.scrollTop = output.scrollHeight;
      save.disabled = !parts.length;
      counter.textContent = (trimmed ? '前文已截断 · ' : '') + parts.length + ' 段 / ' + chars + ' 字' + (parts.length > 80 ? ' · 显示末 80 段' : '');
    }
    function accept(r) {
      draft.textContent = r.draft ? '识别中 · ' + r.draft : '';
      const follow = !parts.length || output.scrollHeight - output.scrollTop - output.clientHeight < 40;
      for (const s of r.segments || []) { parts.push(s); chars += s.text.length; }
      while (chars > 60000 || parts.length > 2000) { chars -= parts.shift().text.length; trimmed = true; }
      if (r.segments?.length) {
        const y = output.scrollTop;
        render();
        if (!follow) output.scrollTop = y;
      }
      if (['stopped', 'error', 'idle'].includes(r.state)) { bound = null; draft.textContent = ''; }
      if (r.state !== 'recording' || r.segments?.length || r.draft) silentSince = 0;
      else if (!silentSince) silentSince = Date.now();
      report(silentSince && Date.now() - silentSince > 16000 ?
        '暂未识别到讲话。请检查视频是否有声、识别语言与系统录音权限。' : r.message, r.state);
    }
    async function begin() {
      if (busy || bound) return;
      ready();
      if (!confirm('跟听会采集Safari应用的声音（不是单独标签页）。请暂停或静音其它Safari窗口和标签页。绑定后仍需在Mac助手点击开始。继续？')) return;
      reset(false); busy = true; report('正在绑定课程…');
      const e = epoch, c = context();
      try {
        const r = await call('voice.bind', playback(), c);
        const binding = { ...c, sessionId: r.sessionId };
        if (e !== epoch || !matches(c)) { call('voice.stop', { sessionId: r.sessionId }, c).catch(() => {}); return; }
        bound = binding; accept(r);
      } catch (err) { if (e === epoch) info.textContent = err.message; }
      finally { busy = false; start.disabled = !!bound; halt.disabled = !bound; clear.disabled = !bound && !parts.length; }
    }
    function matches(c) { const n = context(); return n.courseKey === c.courseKey && n.generation === c.generation && n.video === c.video; }
    function reset(discard = true) {
      epoch++; silentSince = 0; clear.textContent = '清空转写并停止'; const old = bound; bound = null;
      if (old) call('voice.stop', { sessionId: old.sessionId }, old).catch(() => {});
      if (discard) { onClear(); closeEdit(); parts = []; chars = 0; trimmed = false; render(); }
      draft.textContent = '';
      box.open = false;
      report('未跟听 · 绑定后请在 Mac 助手开始');
    }
    // A change event should not wait for the next heartbeat, especially on pause.
    let again = false;
    const events = ['seeking', 'seeked', 'playing', 'pause', 'ratechange', 'waiting', 'ended'];
    function changed(event) {
      if (event.type === 'seeking') seekSerial++;
      if (!bound) return;
      if (pending) again = true;
      else void poll();
    }
    function detach() { for (const name of events) observed?.removeEventListener(name, changed); }
    function observe() {
      const v = context().video;
      if (observed !== v) {
        detach();
        observed = v; seekSerial = 0; for (const name of events) observed?.addEventListener(name, changed);
      }
    }
    async function poll() {
      observe(); if (!bound || pending) return;
      const b = bound, e = epoch;
      if (!matches(b)) { reset(true); return; }
      pending = true;
      try {
        const r = await call('voice.sync', { sessionId: b.sessionId, ...playback() }, b);
        if (epoch === e && bound === b && matches(b)) accept(r);
      } catch (err) { if (epoch === e) { reset(false); info.textContent = err.message; } }
      finally { pending = false; if (again) { again = false; void poll(); } }
    }
    reset();
    const timer = setInterval(poll, 1000);
    window.addEventListener('pagehide', event => { reset(true); if (!event.persisted) { clearInterval(timer); detach(); } });
    return { reset, observe, active: () => !!bound, materials: () => parts.map(s => ({ ...s })) };
  }
  globalThis.ListenTutorVoicePanel = Object.freeze({ createPanel });
})();
