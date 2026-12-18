(() => {
  const C = globalThis.ListenTutorCore, api = globalThis.browser;
  const $ = id => document.getElementById(id);
  const form = $('artForm'), state = $('artState');
  function lock(b) { for (const n of form.elements) n.disabled = b; }
  async function command(type, provider) {
    const r = await api.runtime.sendMessage({ type: 'provider.image.' + type, provider });
    if (!r?.ok) C.fail(r?.error || '操作失败');
    return r;
  }
  async function update(action) {
    lock(true);
    try { await action(); }
    catch (e) { state.textContent = e instanceof C.SafeError ? e.message : '无法访问扩展后台，请重试'; }
    finally { lock(false); }
  }
  void update(async () => {
    const { provider } = await command('get');
    if (!provider) return;
    $('artURL').value = provider.baseURL;
    $('artModel').value = provider.model;
    state.textContent = '已保存绘图设置，修改时请重新填写绘图密钥。';
  });
  $('artURL').addEventListener('input', () => { $('artKey').value = ''; });
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!event.isTrusted) return;
    void update(async () => {
      const p = C.imageProvider({ baseURL: $('artURL').value, apiKey: $('artKey').value, model: $('artModel').value });
      if (!await api.permissions.request({ origins: [p.origin] })) C.fail('未授权绘图域名');
      await command('save', p);
      $('artKey').value = '';
      state.textContent = '已保存插图模型。未发起绘图请求。';
    });
  });
  $('artClear').addEventListener('click', event => {
    if (event.isTrusted && confirm('删除单独保存的绘图配置和密钥？')) void update(async () => {
      await command('clear'); form.reset(); state.textContent = '绘图设置已删除。';
    });
  });
})();
