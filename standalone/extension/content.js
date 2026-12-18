/* Runs in the extension isolated world, never in Bilibili's JavaScript world. */
(() => {
  'use strict';
  const api = globalThis.browser;
  const C = globalThis.ListenTutorCore;
  const study = globalThis.ListenTutorStudy;
  const session = C.createSession();
  let course = null, video = null, source = '', confirmed = false, lastIndex = -2;
  let host, root, ui;
  let evidenceVersion = 0, markedAt = null, excerpt = null, preferredWidth = 410;
  function placePanel() {
    if (!host?.style) return;
    const frame = video?.getBoundingClientRect?.();
    const space = frame?.width > 0 && frame.bottom > 0 && frame.top < window.innerHeight
      ? window.innerWidth - frame.right - 16 : window.innerWidth - 24;
    const below = space < 320;
    host.classList.toggle('below', below);
    host.style.setProperty('--panel-width', Math.min(preferredWidth, Math.max(320, space)) + 'px');
    if (below) host.style.setProperty('--below-height', Math.max(140, window.innerHeight - frame.bottom - 20) + 'px');
  }
  function grip() {
    const bar = el('div', undefined, 'grip');
    bar.tabIndex = 0; bar.setAttribute('role','separator'); bar.setAttribute('aria-orientation','vertical');
    bar.setAttribute('aria-label','调整助手宽度');
    function resize(px) {
      preferredWidth = Math.round(Math.min(580, Math.max(320, px)));
      bar.setAttribute('aria-valuenow', String(preferredWidth)); placePanel();
    }
    bar.setAttribute('aria-valuemin','320'); bar.setAttribute('aria-valuemax','580');
    bar.setAttribute('aria-valuenow', String(preferredWidth));
    bar.addEventListener('pointerdown', e => { if (e.isTrusted) bar.setPointerCapture(e.pointerId); });
    bar.addEventListener('pointermove', e => { if (bar.hasPointerCapture(e.pointerId)) resize(window.innerWidth - e.clientX - 12); });
    bar.addEventListener('keydown', e => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); resize(preferredWidth + (e.key === 'ArrowLeft' ? 20 : -20)); }
    });
    return bar;
  }
  function clearExcerpt() {
    evidenceVersion++; excerpt = null; markedAt = null;
    if (!ui?.mark) return;
    ui.mark.textContent = '标记起点'; ui.diagram.textContent = '查看讲解图';
    ui.excerptLabel.textContent = ''; ui.diagramBox.hidden = true; ui.diagramBox.replaceChildren();
    ui.answer.textContent = ''; ui.result.replaceChildren(); ui.question.value = '';
  }
  const fmt = value => { const s = Math.max(0, Math.floor(value || 0)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
  const el = (tag, value, className) => { const n = document.createElement(tag); if (value !== undefined) n.textContent = value; if (className) n.className = className; return n; };
  function status(value) { ui.status.textContent = value; }
  function error(e) { status(e instanceof C.SafeError ? e.message : '操作失败，请重试（未显示原始错误）'); }
  function button(label, action, parent) {
    const b = el('button', label); b.type = 'button';
    b.addEventListener('click', event => { if (!event.isTrusted) return; Promise.resolve().then(action).catch(error); });
    parent.append(b); return b;
  }
  function field(label, node, parent) { const wrap = el('label'); wrap.append(el('span', label), node); parent.append(wrap); return node; }
  function mount() {
    host = document.createElement('listen-tutor-panel');
    root = host.attachShadow({ mode: 'closed' });
    const css = el('link'); css.rel = 'stylesheet'; css.href = api.runtime.getURL('panel.css'); root.append(css);
    const card = el('section', undefined, 'card'); card.setAttribute('aria-label', 'Listen Tutor 听课助手');
    const head = el('header'); head.append(el('span', undefined, 'brand'), el('strong', '听课助手'));
    const body = el('div', undefined, 'body');
    const badge = el('span', '未跟听', 'badge'); head.append(badge);
    const fold = button('收起', () => { body.hidden = !body.hidden; fold.textContent = body.hidden ? '展开' : '收起'; host.classList.toggle('folded', body.hidden); }, head);
    card.append(head, body); root.append(grip(), card); document.documentElement.append(host);
    ui = {};
    ui.course = el('p', '', 'course'); ui.time = el('p', '', 'muted');
    ui.identity = el('div', undefined, 'row identity'); body.append(ui.identity); ui.identity.append(ui.course, ui.time);
    ui.confirm = button('确认当前分P，加载讲稿', async () => {
      tick(); if (!course || !video || !C.finite(video.duration, 1, 86400)) C.fail('请等待视频元数据加载');
      confirmed = true; await load(); updateControls();
    }, body);
    ui.status = el('p', '等待视频', 'status'); ui.status.setAttribute('role', 'status'); body.append(ui.status);
    const voice = el('div', undefined, 'voice');
    ui.voice = globalThis.ListenTutorVoicePanel.createPanel({ parent: voice, el, button, ready: ensureReady,
      download, onClear: () => { ui.rejectReview?.(); clearExcerpt(); }, onState: state => {
        badge.textContent = ({ idle: '未跟听', stopped: '已停止', waiting: '准备中', recording: '正在跟听', paused: '已暂停', error: '请检查助手' })[state] || '未连接';
        badge.classList.toggle('live', state === 'recording');
      },
      context: () => ({ ...session.get(), video, confirmed }), send: m => api.runtime.sendMessage(m), fmt });
    const studyArea = el('div', undefined, 'study'); body.append(studyArea);
    const scopeRow = el('div', undefined, 'row scope-row'); studyArea.append(scopeRow);
    ui.range = el('select'); ui.range.setAttribute('aria-label', '回顾时长');
    for (const minutes of [1,3,5,10]) {
      const option = el('option', '最近 ' + minutes + ' 分钟');
      option.value = String(minutes * 60); ui.range.append(option);
    }
    ui.range.value = '180';
    scopeRow.append(ui.range);
    ui.mark = button('标记起点', () => {
      ensureReady();
      markedAt = markedAt === null ? video.currentTime : null;
      ui.mark.textContent = markedAt === null ? '标记起点' : fmt(markedAt) + ' 起 ×';
      updateControls();
    }, scopeRow);
    ui.recent = button('讲讲这段', () => runAI('ai.recent'), scopeRow);
    ui.recent.className = 'primary';
    ui.excerptLabel = el('div', '', 'excerpt-label');
    ui.answer = el('div', undefined, 'answer'); ui.answer.setAttribute('role','status');
    ui.result = el('div', undefined, 'result');
    ui.diagramBox = el('div', undefined, 'result diagram-box'); ui.diagramBox.hidden = true;
    studyArea.append(ui.excerptLabel, ui.answer, ui.result);
    const quick = el('div', undefined, 'row quick'); studyArea.append(quick);
    ui.diagram = button('查看讲解图', () => {
      if (!ui.diagramBox.children.length) return runAI('ai.diagram');
      ui.diagramBox.hidden = !ui.diagramBox.hidden;
      ui.diagram.textContent = ui.diagramBox.hidden ? '查看讲解图' : '收起讲解图';
      if (!ui.diagramBox.hidden) ui.diagramBox.scrollIntoView?.({ block: 'nearest' });
    }, quick);
    ui.summary = button('总结本课', () => runAI('ai.summary'), quick);
    studyArea.append(ui.diagramBox);
    const compose = el('div', undefined, 'compose');
    ui.question = el('textarea'); ui.question.maxLength = 4000; ui.question.rows = 2;
    ui.question.placeholder = '还有哪里没听懂？';
    ui.question.setAttribute('aria-label', '向助教提问'); compose.append(ui.question);
    ui.ask = button('追问', () => runAI('ai.ask'), compose);
    ui.review = el('div', undefined, 'notice review'); ui.review.hidden = true;
    studyArea.append(compose, ui.review);
    body.append(voice);
    const more = el('details'); more.append(el('summary', '更多学习工具')); body.append(more);
    const art = el('details'); art.append(el('summary', '生成教学插画 · 需绘图模型'));
    ui.prompt = field('只发送下方说明，可从机制图填入后修改', el('textarea'), art);
    ui.prompt.maxLength = 3000; ui.prompt.rows = 4;
    ui.image = button('生成插画', () => runAI('ai.image'), art);
    ui.art = art;
    const scripts = el('details');
    scripts.append(el('summary', '分段讲稿 · 跟播与导入导出'));
    ui.timing = el('p', '', 'notice'); scripts.append(ui.timing);
    ui.lesson = el('div', '', 'lesson'); scripts.append(ui.lesson);
    const nav = el('div', undefined, 'row'); scripts.append(nav);
    ui.prev = button('上一段', () => seek(-1), nav); ui.next = button('下一段', () => seek(1), nav);
    ui.reload = button('重新加载', load, nav);
    const files = el('div', undefined, 'row'); scripts.append(files);
    ui.file = el('input'); ui.file.type = 'file'; ui.file.accept = '.json,application/json'; ui.file.setAttribute('aria-label', '导入讲稿JSON');
    ui.file.addEventListener('change', event => {
      if (!event.isTrusted) return;
      const file = ui.file.files?.[0]; ui.file.value = '';
      if (file) importLesson(file).catch(error);
    });
    files.append(ui.file);
    ui.export = button('导出讲稿', exportLesson, files);
    ui.clear = button('删除本课讲稿', async () => {
      ensureReady(); if (!confirm('删除本课程本地讲稿？')) return;
      await task(async ticket => { await request('course.clear', {}, ticket); if (session.accepts(ticket)) { session.get().lesson = null; renderLesson(); status('本课讲稿已删除'); } });
    }, files);
    const materials = el('details'); materials.open = false; materials.append(el('summary', '素材与手动截图（不会自动上传）')); more.append(materials);
    ui.notes = field('粘贴字幕或课程笔记（最多60000字）', el('textarea'), materials); ui.notes.maxLength = 60000; ui.notes.rows = 5;
    ui.scope = field('材料范围（选填，如前 5 分钟）', el('textarea'), materials); ui.scope.maxLength = 2000; ui.scope.rows = 2;
    const shotsRow = el('div', undefined, 'row'); materials.append(shotsRow);
    ui.capture = button('采集当前课件图', capture, shotsRow);
    ui.removeShots = button('清空截图', () => { ensureReady(); session.get().shots = []; renderShots(); }, shotsRow);
    ui.shots = el('div', undefined, 'shots'); materials.append(ui.shots);
    materials.append(el('p', '截图只保存于此标签页内存，最多6张。切课、视频源变化或刷新会清空素材。受CORS/受保护视频限制可能无法采集；不绕过限制。', 'muted'));
    ui.generate = button('发送材料，生成8–20段讲稿', () => runAI('ai.generate'), scripts);
    const search = el('details'); search.append(el('summary', '查资料 · PubMed'));
    ui.keywords = field('仅填写要检索的医学关键词（建议英文）', el('textarea'), search); ui.keywords.maxLength = 160; ui.keywords.rows = 2;
    const link = el('a', '在 PubMed 检索 ↗'); link.target = '_blank'; link.rel = 'noopener noreferrer'; link.hidden = true;
    ui.keywords.addEventListener('input', () => {
      const q = ui.keywords.value.trim();
      link.hidden = !q;
      if (q) link.href = 'https://pubmed.ncbi.nlm.nih.gov/?term=' + encodeURIComponent(q);
    });
    ui.searchLink = link;
    search.append(link,el('p','点链接才会将关键词交给 PubMed。不会自动上传转写，也不会把未读论文当成依据。', 'muted'));
    more.append(art, search, scripts);
    more.append(el('p', '转写仅保存在当前页面内存。确认发送才调用 API。总结仅覆盖已有材料。模型设置在 Safari 工具栏。', 'muted'));
  }
  function download(name, value, mime) {
    const url = URL.createObjectURL(new Blob([value], { type: mime }));
    const a = el('a'); a.href = url; a.download = name; root.append(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  }
  function review(description) {
    // Blocking browser dialogs can stall voice heartbeats.
    return new Promise(resolve => {
      const finish = yes => {
        ui.review.hidden = true; ui.review.replaceChildren(); ui.rejectReview = null; resolve(yes);
      };
      ui.rejectReview = () => finish(false);
      ui.review.replaceChildren(el('p', description + ' 本次可能计费，请勿发送患者隐私。'));
      button('确认发送', () => finish(true), ui.review).className = 'primary';
      button('取消', () => finish(false), ui.review);
      ui.review.hidden = false;
      ui.review.scrollIntoView?.({ block: 'nearest' });
    });
  }
  function showResult(result, id, time) {
    const name = id.courseKey.replace(':', '-') + '-' + Math.floor(time);
    if (result.diagram) {
      ui.diagramBox.replaceChildren(); ui.diagramBox.hidden = false;
      ui.diagram.textContent = '收起讲解图';
      const d = result.diagram, svg = study.diagramSVG(d);
      const img = el('img'); img.alt = [d.title,...d.steps,d.note].join(' → ');
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      ui.diagramBox.append(img);
      button('下载机制图', () => download(name + '.svg', svg, 'image/svg+xml'), ui.diagramBox);
      button('用这张图准备插画', () => {
        ui.prompt.value = [d.title, d.steps.join(' → '), d.note].join('\n');
        ui.art.parentElement.open = true; ui.art.open = true; ui.prompt.focus();
      }, ui.diagramBox);
    } else if (result.image) {
      ui.result.replaceChildren();
      const image = result.image;
      if (image.src) {
        const img = el('img'); img.src = image.src; img.alt = 'AI 教学插图'; ui.result.append(img);
        const a = el('a', '下载插画'); a.href = image.src; a.download = name + '.' + image.format; ui.result.append(a);
      } else {
        const a = el('a', '前往 ' + new URL(image.url).hostname + ' 查看插画');
        a.href = image.url; a.target = '_blank'; a.rel = 'noopener noreferrer'; ui.result.append(a);
      }
      ui.result.append(el('p', 'AI 示意图，请核对标注与结构。', 'muted'));
    } else {
      ui.result.replaceChildren();
      if (excerpt) {
        button('退出片段', () => {
          ensureReady(); clearExcerpt(); updateControls();
        }, ui.result);
      }
      session.get().answer = result.answer;
      ui.answer.textContent = result.answer;
      button('导出讲解', () => download(name + '.txt', result.answer, 'text/plain;charset=utf-8'), ui.result);
    }
    (result.diagram ? ui.diagramBox : result.answer ? ui.answer : ui.result).scrollIntoView?.({ block: 'nearest' });
  }
  function ticket() { const s = session.get(); return { courseKey: s.courseKey, generation: s.generation, requestId: crypto.randomUUID() }; }
  async function request(type, fields, id = ticket()) {
    let timer;
    try {
      const response = await Promise.race([
        api.runtime.sendMessage({ type, ...fields, ...id }),
        new Promise((_, reject) => { timer = setTimeout(() => reject(new C.SafeError('扩展响应超时；请求可能仍在处理，请勿连续重试')), type === 'ai.image' ? 190000 : 100000); })
      ]);
      // Recheck current URL/video before accepting any asynchronous result.
      tick();
      if (!session.accepts(id)) throw new C.SafeError('课程已切换，旧请求结果已丢弃');
      if (!C.sameRequest(id, response)) throw new C.SafeError('响应标识不匹配，请重试');
      if (!response.ok) throw new C.SafeError(response.error || '请求失败');
      return response;
    } finally { clearTimeout(timer); }
  }
  function ensureReady() {
    tick();
    if (!course || !confirmed || !video || !C.finite(video.duration, 1, 86400)) C.fail('请先确认当前课程并等待视频时长加载');
    if (session.get().busy) C.fail('请求正在处理，请稍候');
  }
  async function task(fn) {
    ensureReady(); const id = ticket(); session.get().busy = true; updateControls();
    try { await fn(id); }
    catch (e) { if (session.accepts(id)) error(e); }
    finally { if (session.accepts(id)) { session.get().busy = false; updateControls(); } }
  }
  async function load() {
    await task(async id => {
      session.get().load = 'loading'; status('正在加载本地讲稿…');
      try {
        const result = await request('course.load', {}, id);
        session.get().lesson = result.lesson ? C.validateLesson(result.lesson, id.courseKey, video.duration) : null;
        session.get().load = 'loaded'; renderLesson(); status(result.lesson ? '已加载本地讲稿' : '课程已确认 · 可以绑定跟听');
      } catch (e) { if (session.accepts(id)) session.get().load = 'failed'; throw e; }
    });
  }
  function renderLesson() {
    ui.lesson.replaceChildren(); lastIndex = -2;
    const lesson = session.get().lesson;
    ui.timing.textContent = lesson ? `${({ estimated: '时间估算（非逐秒对齐）', 'visual-anchors': '画面采集锚点（非逐秒对齐）', subtitle: '导入稿声明使用字幕时间，请自行核验' })[lesson.timing]}。素材范围：${lesson.sourceScope}` : '';
    if (lesson) lesson.segments.forEach((s, i) => {
      const b = button(`${fmt(s.t0)}–${fmt(s.t1)}  ${s.title}`, () => { ensureReady(); video.currentTime = s.t0; }, ui.lesson);
      b.dataset.index = String(i);
      const p = el('p', s.body); p.dataset.index = String(i); ui.lesson.append(p);
    });
    renderTime();
  }
  function renderTime() {
    if (!video) return;
    ui.time.textContent = `${fmt(video.currentTime)} / ${fmt(video.duration)}${video.paused ? ' · 暂停' : ''}`;
    const index = C.segmentAt(session.get().lesson, video.currentTime);
    if (index !== lastIndex) {
      lastIndex = index;
      for (const n of ui.lesson.children) n.classList.toggle('active', n.dataset.index === String(index));
      const active = ui.lesson.querySelector('button.active');
      if (active) ui.lesson.scrollTop = Math.max(0, active.offsetTop - ui.lesson.offsetTop - 12);
    }
  }
  function seek(delta) {
    ensureReady(); const lesson = session.get().lesson; if (!lesson) return;
    const index = Math.max(0, Math.min(lesson.segments.length - 1, C.segmentAt(lesson, video.currentTime) + delta)); video.currentTime = lesson.segments[index].t0;
  }
  function capture() {
    ensureReady(); const s = session.get();
    if (s.shots.length >= 6) C.fail('最多6张，请先清空或移除不需要的截图');
    if (video.readyState < 2 || !video.videoWidth || video.seeking) C.fail('画面尚未解码或正在跳转，请播放/暂停后再试');
    const canvas = document.createElement('canvas');
    canvas.width = Math.min(video.videoWidth, 1280); canvas.height = Math.round(video.videoHeight * canvas.width / video.videoWidth);
    const context = canvas.getContext('2d'); if (!context) C.fail('当前浏览器无法创建截图画布');
    let dataURL;
    try { context.drawImage(video, 0, 0, canvas.width, canvas.height); dataURL = canvas.toDataURL('image/jpeg', 0.72); }
    catch { C.fail('截图被浏览器CORS或受保护视频限制，无法读取当前画面；请改用粘贴字幕/笔记'); }
    if (dataURL.length > 700000) C.fail('当前截图过大，请使用文字材料');
    s.shots.push({ courseKey: s.courseKey, time: video.currentTime, capturedAt: new Date().toISOString(), dataURL });
    renderShots(); status('已采集到本地内存，请检查缩略图是否清晰；尚未上传');
  }
  function renderShots() {
    ui.shots.replaceChildren();
    session.get().shots.forEach((shot, index) => {
      const figure = el('figure'); const img = el('img'); img.src = shot.dataURL; img.alt = `课件采集 ${fmt(shot.time)}`;
      figure.append(img, el('figcaption', `${fmt(shot.time)} · ${shot.courseKey}`));
      button('移除', () => { ensureReady(); session.get().shots.splice(index, 1); renderShots(); }, figure); ui.shots.append(figure);
    });
  }
  async function runAI(type) {
    await task(async id => {
      const version = evidenceVersion;
      const pinned = (type === 'ai.diagram' || type === 'ai.ask') && excerpt;
      const duration = video.duration, time = pinned ? pinned.time : video.currentTime;
      const from = markedAt ?? Math.max(0, time - Number(ui.range.value));
      const payload = { duration, time };
      let description;
      if (type === 'ai.image') {
        payload.prompt = C.text(ui.prompt.value, 3000, '插图说明');
        description = '仅向独立绘图服务发送 ' + payload.prompt.length + ' 字绘图说明，不上传原始转写或截图。';
      } else {
        const m = pinned ? excerpt.materials : study.select(type, time, duration, id.courseKey, ui.voice.materials(), session.get().shots, ui.notes.value, ui.scope.value, from);
        payload.materials = m;
        if (type === 'ai.ask') payload.question = C.text(ui.question.value, 4000, '问题');
        const chars = m.transcript.reduce((n, s) => n + s.text.length, 0);
        description = (type === 'ai.recent' ? fmt(from) + '–' + fmt(time) : pinned ? ui.excerptLabel.textContent : '本次材料') + ' · ' + chars + ' 字口述、' + m.notes.length + ' 字笔记、' + m.shots.length + ' 张截图' + (payload.question ? '及问题' : '') + '，发送至已配置的文字模型。' + (!chars ? '未包含老师语音。' : '');
      }
      if (!await review(description)) return;
      tick();
      if (!session.accepts(id) || version !== evidenceVersion) return;
      status('模型处理中…');
      const result = await request(type, payload, id);
      if (version !== evidenceVersion) { status('口述材料已清空，未显示旧回答'); return; }
      if (type !== 'ai.generate') {
        if (type === 'ai.recent' || type === 'ai.summary' || (type === 'ai.ask' && !pinned)) {
          ui.diagramBox.hidden = true; ui.diagramBox.replaceChildren(); ui.diagram.textContent = '查看讲解图';
          excerpt = type === 'ai.recent' ? { time, materials: payload.materials } : null;
          ui.excerptLabel.textContent = excerpt ? '这段的意思  ·  ' + fmt(from) + ' – ' + fmt(time) : type === 'ai.summary' ? '本课总结' : '';
          if (excerpt) { markedAt = null; ui.mark.textContent = '标记起点'; }
        }
        showResult(result, id, time); status('');
      }
      else {
        session.get().lesson = C.validateLesson(result.lesson, id.courseKey, duration); renderLesson();
        try { await request('course.save', { lesson: result.lesson, duration }, ticket()); status('讲稿已生成并保存，请核对估算时间与内容'); }
        catch (e) { if (session.accepts(id)) status('讲稿已生成但本地保存失败，请先导出备份再重试'); }
      }
    });
  }
  async function importLesson(file) {
    await task(async id => {
      if (file.size > 250000) C.fail('讲稿文件不能超过250KB');
      const raw = await file.text(); tick(); if (!session.accepts(id)) return;
      const lesson = C.validateLesson(raw, id.courseKey, video.duration);
      const result = await request('course.save', { lesson, duration: video.duration }, id);
      session.get().lesson = result.lesson; renderLesson(); status('讲稿已校验并导入');
    });
  }
  function exportLesson() {
    ensureReady(); const s = session.get(); if (!s.lesson) C.fail('没有可导出的讲稿');
    const clean = C.validateLesson(s.lesson, s.courseKey);
    const url = URL.createObjectURL(new Blob([JSON.stringify(clean, null, 2)], { type: 'application/json' }));
    const a = el('a'); a.href = url; a.download = `${s.courseKey.replace(':', '-')}.json`; root.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 10000);
    status('已发起JSON下载；仅含讲稿，不含密钥或原始截图');
  }
  function updateControls() {
    const s = session.get();
    const disabled = !confirmed || s.busy || !video;
    for (const name of ['recent','summary','diagram','image','prev', 'next', 'reload', 'file', 'export', 'clear', 'capture', 'removeShots', 'generate', 'ask']) ui[name].disabled = disabled;
    ui.identity.hidden = confirmed;
    ui.ask.textContent = excerpt ? '追问' : '提问';
    ui.range.disabled = disabled || markedAt !== null; ui.mark.disabled = disabled;
    ui.confirm.hidden = confirmed; ui.confirm.disabled = s.busy || !video;
    ui.prompt.disabled = ui.notes.disabled = ui.scope.disabled = ui.question.disabled = disabled;
  }
  function tick() {
    const next = C.courseFromURL(location.href);
    const nextVideo = document.querySelector('.bpx-player-video-wrap video') || document.querySelector('video');
    const nextSource = nextVideo?.currentSrc || nextVideo?.src || '';
    if (!host) { if (!next) return; mount(); }
    host.hidden = !next;
    const changed = next?.key !== course?.key || (video && nextVideo !== video) || (source && nextSource && nextSource !== source);
    if (changed) {
      ui.rejectReview?.(); ui.voice.reset(); ui.prompt.value = ui.keywords.value = ''; ui.searchLink.hidden = true; ui.searchLink.href = ''; ui.result.replaceChildren();
      course = next; video = nextVideo; source = nextSource; confirmed = false;
      session.switchCourse(next?.key || null);
      ui.notes.value = ui.scope.value = ui.question.value = ''; ui.answer.textContent = '';
      ui.course.textContent = next ? `${next.bvid} · P${next.p}` : '非视频页面';
      renderLesson(); renderShots(); status(session.get().generation === 1 ? '请核对视频和分 P，确认后开始跟听。' : '已切换视频，旧素材已清空。请核对分 P。'); updateControls();
    } else { video = nextVideo; if (nextSource) source = nextSource; }
    ui.voice.observe(); renderTime(); updateControls(); placePanel();
  }
  window.addEventListener('resize', placePanel);
  tick();
  const timer = setInterval(tick, 750);
  window.addEventListener('pagehide', event => {
    ui?.rejectReview?.();
    if (!event.persisted) clearInterval(timer);
  });
})();
