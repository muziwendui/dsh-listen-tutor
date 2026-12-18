/* Public endpoint suggestions only: no credentials, storage, permissions or network. */
(() => {
  'use strict';
  const C = globalThis.ListenTutorCore;
  const presets = Object.freeze({
    custom: Object.freeze({ label: '自定义 / 保持当前设置', hint: '手动填写公开 HTTPS Chat Completions 地址。预设只填表，不保存、不授权、不试连。' }),
    deepseek: Object.freeze({ label: 'DeepSeek', baseURL: 'https://api.deepseek.com', model: 'deepseek-flash', hint: '建议先用 deepseek-flash 做文字问答。截图需你确认模型支持 image_url 后手动勾选视觉。未用你的 API 实测。' }),
    'qwen-beijing': Object.freeze({ label: '通义千问 · 百炼（北京）', region: 'cn-beijing', hint: '填写百炼控制台的 Workspace ID；地址与密钥须属于同一地域/工作空间。模型 ID 请从控制台复制，不自动猜测。' }),
    'qwen-singapore': Object.freeze({ label: '通义千问 · 百炼（新加坡）', region: 'ap-southeast-1', hint: '填写百炼控制台的 Workspace ID；地址与密钥须属于同一地域/工作空间。模型 ID 请从控制台复制，不自动猜测。' }),
    openai: Object.freeze({ label: 'OpenAI（需核对模型兼容性）', baseURL: 'https://api.openai.com/v1', model: '', hint: '本版使用 Chat Completions、temperature=0.3、max_tokens=6000。部分 GPT-5 / 推理模型不接受这些参数；仅提供地址，不保证所有模型可用。请填写兼容模型 ID。' }),
    claude: Object.freeze({ label: 'Claude（兼容层，评估用途）', baseURL: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6', hint: '使用 Anthropic 的 OpenAI 兼容层，官方定位评估用途；不是原生 Messages API。本版不支持额外自定义请求头，实际可用性以你的账号与接口要求为准。' }),
  });
  function resolve(id, workspace = '') {
    const p = Object.hasOwn(presets, id) ? presets[id] : null;
    if (!p) C.fail('未知服务商预设');
    if (id === 'custom') return null;
    if (p.region) {
      const value = workspace.trim();
      if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(value)) C.fail('请填写真实的 Workspace ID（字母、数字或中划线），不能使用占位符或完整网址');
      return { baseURL: `https://${value}.${p.region}.maas.aliyuncs.com/compatible-mode/v1`, model: '' };
    }
    return { baseURL: p.baseURL, model: p.model };
  }
  function endpoint(value) { try { return C.providerURL(value).endpoint; } catch { return ''; } }
  globalThis.ListenTutorPresets = Object.freeze({ presets, resolve, endpoint });
})();
