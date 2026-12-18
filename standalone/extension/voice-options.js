/* Separate voice pairing form: no saved token is returned or filled back in. */
(() => {
  'use strict';
  const api = globalThis.browser, $ = id => document.getElementById(id);
  const controls = ['pairVoice', 'voiceStatus', 'unpairVoice'];
  let busy = false;
  async function send(type, extra = {}) {
    let timer;
    try {
      const r = await Promise.race([api.runtime.sendMessage({ type, ...extra }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error()), 15000); })]);
      if (!r?.ok) throw new Error(r?.error || '助手操作失败');
      return r;
    } finally { clearTimeout(timer); }
  }
  function action(id, fn) {
    $(id).addEventListener('click', event => {
      if (!event.isTrusted || busy) return;
      busy = true; controls.forEach(k => { $(k).disabled = true; });
      // fn executes synchronously through permissions.request, preserving the user gesture.
      fn().then(r => { $('voiceStatusText').textContent = r.message || '配对信息已删除；不会自动撤销网站权限'; })
        .catch(e => { $('voiceStatusText').textContent = e.message || '无法连接助手，请检查Mac窗口'; })
        .finally(() => { busy = false; controls.forEach(k => { $(k).disabled = false; }); $('voiceToken').value = ''; });
    });
  }
  action('pairVoice', async () => {
    const token = $('voiceToken').value.trim();
    if (!/^[a-f0-9]{64}$/.test(token)) throw new Error('请粘贴Mac助手本次启动显示的64位配对码');
    const permission = api.permissions.request({ origins: ['http://127.0.0.1/*'] });
    if (!await permission) throw new Error('未授权本机连接，配对未保存');
    return send('voice.pair', { token });
  });
  action('voiceStatus', () => send('voice.status'));
  action('unpairVoice', () => send('voice.unpair'));
})();
