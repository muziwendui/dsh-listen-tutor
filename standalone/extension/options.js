(() => {
  'use strict';
  const api = globalThis.browser;
  const C = globalThis.ListenTutorCore;
  const P = globalThis.ListenTutorPresets;
  const $ = id => document.getElementById(id);
  let busy = false;
  let keyEndpoint = '';
  let catalogEpoch = 0;
  let catalog = null;
  function invalidateCatalog() {
    catalogEpoch++; catalog = null;
    $('modelList').replaceChildren(); $('modelList').value = '';
    $('modelListRow').hidden = true;
  }
  for (const [id, preset] of Object.entries(P.presets)) {
    const option = document.createElement('option'); option.value = id; option.textContent = preset.label;
    $('preset').append(option);
  }
  function describePreset() {
    const preset = P.presets[$('preset').value] || P.presets.custom;
    $('presetHint').textContent = preset.hint;
    $('workspaceRow').hidden = !preset.region;
  }
  function clearMismatchedKey() {
    if ($('apiKey').value && (!keyEndpoint || keyEndpoint !== P.endpoint($('baseURL').value))) {
      $('apiKey').value = ''; keyEndpoint = ''; $('vision').checked = false; invalidateCatalog();
      status('API地址已改变，表单旧密钥已清空；已保存的配置不变。请填写目标服务商密钥。');
      return true;
    }
    return false;
  }
  $('preset').addEventListener('change', event => { if (event.isTrusted && !busy) { invalidateCatalog(); describePreset(); } });
  $('applyPreset').addEventListener('click', event => {
    if (!event.isTrusted || busy) return;
    try {
      const fields = P.resolve($('preset').value, $('workspace').value);
      invalidateCatalog();
      if (!fields) { status('保留当前表单，可手动修改；未保存。'); return; }
      $('baseURL').value = fields.baseURL; $('model').value = fields.model; $('vision').checked = false;
      const cleared = clearMismatchedKey();
      status(`已填入预设，未保存、未授权、未调用模型。${cleared ? '表单旧密钥已清空，已保存配置不变。' : ''}请填写对应密钥，可获取模型列表或手动输入模型ID。`);
    } catch (e) { error(e); }
  });
  $('baseURL').addEventListener('input', event => { if (event.isTrusted) { invalidateCatalog(); clearMismatchedKey(); $('vision').checked = false; } });
  $('apiKey').addEventListener('input', event => { if (event.isTrusted) { invalidateCatalog(); keyEndpoint = P.endpoint($('baseURL').value); } });
  $('model').addEventListener('input', event => { if (event.isTrusted && !busy) { $('vision').checked = false; $('modelList').value = ''; } });
  describePreset();
  function status(text) { $('status').textContent = text; }
  function setBusy(value) { busy = value; for (const node of $('settings').elements) node.disabled = value; }
  function error(e) { status(e instanceof C.SafeError ? e.message : '设置操作失败，请重试；未显示原始错误或凭据'); }
  async function send(message) {
    let timer;
    try {
      const response = await Promise.race([api.runtime.sendMessage(message), new Promise((_, reject) => { timer = setTimeout(() => reject(new C.SafeError('设置操作超时，请重试；若正在保存，请重新加载确认保存结果')), 15000); })]);
      if (!response?.ok) throw new C.SafeError(response?.error || '设置操作失败');
      return response;
    } finally { clearTimeout(timer); }
  }
  $('fetchModels').addEventListener('click', async event => {
    if (!event.isTrusted || busy) return;
    try {
      if (clearMismatchedKey()) return;
      const connection = C.validateConnection({ baseURL: $('baseURL').value, apiKey: $('apiKey').value });
      invalidateCatalog();
      const epoch = catalogEpoch;
      const snapshot = { baseURL: $('baseURL').value, apiKey: $('apiKey').value };
      const stillCurrent = () => epoch === catalogEpoch && snapshot.baseURL === $('baseURL').value && snapshot.apiKey === $('apiKey').value;
      // Keep the permission request inside the original trusted user gesture.
      const permission = api.permissions.request({ origins: [connection.origin] });
      setBusy(true); status('等待域名授权，然后获取模型列表；不会发送课程材料或调用生成接口…');
      if (!await permission) C.fail('未获得API域名权限；模型ID和已保存配置未更改');
      if (!stillCurrent()) { status('表单已变化，请重新获取模型列表'); return; }
      const response = await send({ type: 'provider.models', connection: snapshot });
      if (!stillCurrent()) { status('表单已变化，旧模型列表已丢弃'); return; }
      const parsed = C.parseModelCatalog({ data: response.models?.map(id => ({ id })), has_more: response.partial }, connection.apiKey);
      catalog = { ...snapshot, ids: parsed.models };
      const placeholder = document.createElement('option'); placeholder.value = ''; placeholder.textContent = '请选择模型（不会自动保存）';
      $('modelList').append(placeholder);
      for (const id of parsed.models) {
        const option = document.createElement('option'); option.value = id; option.textContent = id; $('modelList').append(option);
      }
      $('modelList').value = ''; $('modelListRow').hidden = false;
      status(`已获取 ${parsed.models.length} 个模型ID${parsed.partial ? '（列表不完整：分页、数量上限或无效条目被略过）' : ''}。选择后仍需保存；列表不证明聊天、视觉或语音能力。`);
    } catch (e) { error(e); } finally { setBusy(false); }
  });
  $('modelList').addEventListener('change', event => {
    if (!event.isTrusted || busy || !catalog) return;
    if (catalog.baseURL !== $('baseURL').value || catalog.apiKey !== $('apiKey').value) { invalidateCatalog(); status('连接已改变，请重新获取模型列表'); return; }
    if (!catalog.ids.includes($('modelList').value)) return;
    $('model').value = $('modelList').value; $('vision').checked = false;
    status('已填入所选模型ID，尚未保存；请自行确认模型能力后保存。');
  });
  async function load() {
    if (busy) return;
    setBusy(true); invalidateCatalog();
    try {
      const { provider } = await send({ type: 'provider.get' });
      $('baseURL').value = provider?.baseURL || '';
      $('model').value = provider?.model || '';
      $('apiKey').value = provider?.apiKey || '';
      $('vision').checked = provider?.vision === true;
      keyEndpoint = P.endpoint(provider?.baseURL || '');
      $('preset').value = 'custom'; $('workspace').value = ''; describePreset();
      status(provider ? '已加载本机设置。密钥只在此扩展设置页显示为密码框。' : '尚未配置，请填写API地址与密钥，再获取模型列表或手动输入模型ID。');
    } catch (e) { error(e); } finally { setBusy(false); }
  }
  $('settings').addEventListener('submit', async event => {
    event.preventDefault();
    if (!event.isTrusted || busy) return;
    try {
      if (clearMismatchedKey()) return;
      const provider = C.validateProvider({ baseURL: $('baseURL').value, model: $('model').value, apiKey: $('apiKey').value, vision: $('vision').checked });
      // This API must be invoked directly in the user gesture, before any await.
      const permission = api.permissions.request({ origins: [provider.origin] });
      setBusy(true); status('等待API域名权限…');
      if (!await permission) C.fail('未获得API域名权限；设置未保存');
      await send({ type: 'provider.save', provider });
      keyEndpoint = provider.endpoint;
      status('设置已保存，没有发送模型请求。回到视频页后由你点击发送。');
    } catch (e) { error(e); } finally { setBusy(false); }
  });
  $('reload').addEventListener('click', event => { if (event.isTrusted) void load(); });
  $('clear').addEventListener('click', async event => {
    if (!event.isTrusted || busy || !confirm('删除本机保存的模型配置和API密钥？已有讲稿不受影响。')) return;
    setBusy(true); invalidateCatalog();
    try {
      await send({ type: 'provider.clear' });
      $('settings').reset(); keyEndpoint = ''; describePreset();
      status('模型设置已删除。已授予的域名权限可在Safari设置中另行撤销。');
    } catch (e) { error(e); } finally { setBusy(false); }
  });
  void load();
})();
