# 听课助手 · Safari 独立版

当前版本 **0.2.0**。实时跟听为主，手动课件图和笔记补充。没有 DSH、Node 服务或 Apple 事件依赖。语音助手只在手动绑定和本机授权之后取音。独立模式不自动扫全课、不自动后台调用模型。

- [上手说明](USER-GUIDE.md) · [验证记录](VALIDATION.md) · [语音协议](VOICE-PROTOCOL.md)
- 本地构建产物在 dist/listen-tutor-0.2.0-mac.zip。含临时扩展 ZIP、使用说明和 Mac 语音助手。仅用扩展时可使用笔记、截图与 API。
- Apple 芯片、macOS 27 和 Xcode 27 环境下，仓库根运行 bash standalone/package.sh 可离线测试并重新打包。脚本需要 Node 20+，不会启动 App 或录音。语音助手仅本机临时签名，未公证。

## 听到一段没听懂的内容时

跟听期间，点「讲讲这段」可以回顾最近 1、3、5 或 10 分钟。老师开始讲长例子时，也可以先点「标记起点」，等讲完后再点「讲讲这段」。核对发送范围并确认后，模型会用日常语言解释核心意思，补充中间推理，说明例子和知识点的关系。

原话默认折叠。讲解完成后，追问和「查看讲解图」继续使用该片段，视频可以继续播放。点「退出片段」回到整课。时间为估算值，未定稿的转写不会进入请求。

在仓库根目录用 Node.js 20 或更高版本运行 `node standalone/preview/build.mjs`，然后用浏览器打开生成的 `standalone/dist/listen-tutor-preview.html`。交互样稿使用预写示例，不会录音或调用模型。

## 快速安装：Safari 临时扩展

较新的 macOS Safari 可以直接加载 WebExtension 文件夹或 ZIP，无须先构建 Xcode 工程：

1. Safari → 设置 → 高级，启用「显示网页开发者功能」。
2. Safari → 设置 → 开发者 →「添加临时扩展」（Add Temporary Extension）。若提示未签名扩展，核对本项目来源后由你确认。
3. 选择本目录内的 `extension` 文件夹，或交付的扩展 ZIP（根目录必须含 `manifest.json`）。
4. 到「扩展」页启用听课助手，允许访问 `www.bilibili.com`。刷新已打开的视频页。
5. 初次使用先打开扩展的模型设置页，填写 API 配置。

Apple 说明：临时扩展会在退出 Safari 或 24 小时后移除。重要讲稿请导出备份；不要依赖临时扩展保存长期资料。如果你的 Safari 没有「添加临时扩展」，使用下面的 Xcode 方式。

## Xcode 开发构建

需要 macOS 和完整 Xcode。编译时不读取任何 API key，不会自动安装或启用扩展：

```bash
bash standalone/build-safari.sh
```

上面的命令在仓库根目录运行；也可以从任意目录传入脚本的绝对路径。脚本将生成 Xcode 工程并执行无签名 Debug 编译。首次生成后引用原扩展源码，后续执行会重新构建，不覆盖已有工程。脚本会在首次生成时修正 Xcode 27.2 转换器的主应用 bundle ID 前缀不匹配问题。Xcode 编译可能向 Launch Services 登记产物，但脚本不会打开应用或启用 Safari 扩展。

输出位置：

```text
standalone/safari/Listen Tutor/Listen Tutor.xcodeproj
standalone/build/Build/Products/Debug/Listen Tutor.app
```

本地长期开发时，在 Xcode 打开工程，选择主应用 target 与 My Mac；按你的开发者账户设置 Signing & Capabilities，然后 Run。未签名开发方式须由你在 Safari 的开发者设置中允许未签名扩展，再在扩展设置中启用。此选项退出 Safari 后会重置。

无签名 Debug 构建不等于可分发的安装包。正式分发还需要你的 Apple 开发者身份、正式签名和相应分发流程；项目不会读取或替你选择证书、签名账户。

## 模型配置与数据边界

- 总结、问答和机制图使用 OpenAI-compatible Chat Completions。可另配 Images API。按设置页提示填写 HTTPS 接口地址、模型 ID 和 API key。
- 看截图需要模型支持 `image_url` 图像输入；纯文本模型只能处理粘贴的字幕/笔记。
- 生成/问答只发往已保存并授权的 API 地址。获取模型列表使用设置页当前表单中的地址和密钥，需要单独点击并授权域名，但无需先保存或填写模型 ID；不会上传课程材料或调用生成接口。
- 列表通过 `GET …/models` 获取；官方 Claude 地址使用其原生模型目录鉴权。部分服务商不提供兼容目录接口，失败时保留手动填写。只读取一页、最多1000项，分页或截断会提示列表不完整，不跟随服务返回的任意下一页 URL。
- 列表不证明 Chat Completions、视觉或语音识别能力，也不保证列出的模型可用。选择后仍需保存，视觉确认不自动勾选。换地址或密钥使旧列表失效；跨地址清空表单旧密钥，已保存配置不变。
- API key 保存在扩展后台自己的 IndexedDB；不会注入 B 站网页，不放入讲解稿导出内容。这不是操作系统钥匙串，也不承诺抵抗本机恶意软件或有权限的调试工具。
- 课程截图、字幕/笔记、问题及课程信息会在你点击生成/提问时发给所选模型供应商。不要放入私人资料或没有权利转发的内容。
- 扩展不读取 DSH 的凭据、配置或讲课目录，不会自动迁移这些数据。
- 页面文字与模型输出只作为内容显示，不执行其中的代码或指令。

## 素材和时间轴

进入课程后核对 BV 号和分 P。B 站可能在同一页面中切换视频而延迟更新 URL；独立版遇到视频节点/源变化会清空当前会话并要求重新确认，避免把旧集素材当成新集。

先点击面板中的课程确认按钮，才会加载本集讲稿和允许采集素材。你可以在关键 PPT 页暂停并手动截图（最多6张），或粘贴确认属于本集的字幕、笔记（最多60000字符），并说明素材覆盖范围。已有转写时无需再填截图或笔记。没有素材时不会仅靠标题生成一份“完整课堂实录”。输出为8–20段连续时间轴；没有材料的区间必须标为未知，不能补写课堂内容。估算时间轴、额外补充知识与原始材料要区分；模型输出仍需人工核对，医学内容尤其如此。

播放位置与时间轴为估算。Mac 语音助手使用本地语音识别，扩展只接收文字。模型请求以定稿转写为主，图片与笔记用于核对。仅在点确认后才向服务商发送。未开启自动字幕提取。

## 与 DSH 版共存和迁移

- 不建议同时开两套面板。试用独立版时，可自行退出 DSH 或关闭原听课助手插件；不需要卸载 DSH。
- 旧版按「BV + 标题哈希」存稿，独立版按「BV + 分 P」隔离。不能仅改文件名就假定对应正确。
- 独立版只接受 `schemaVersion: 1` 格式，旧 DSH JSON 不能直接导入。迁移时须人工核对 BV、分 P、时长和段落内容，再转换为下方结构；旧稿超过20段时需先合并。不要将旧讲稿当作已验证的课堂实录。
- 所有导入的文字是数据，不能携带或覆盖模型服务配置。

### 导入稿字段

- `schemaVersion`：固定为 `1`。
- `courseKey`：例如 `BV1va4y1J72r:p27`，必须与当前确认的课程一致。
- `duration`：视频总秒数，须与播放器时长相差不超过2秒。
- `timing`：`estimated`（估算）、`visual-anchors`（图片采集锚点）或 `subtitle`（人工核实的字幕时间）。
- `sourceScope`：材料覆盖范围和缺失范围的文字说明。
- `segments`：8–20个对象，每个包含数值 `t0`、`t1` 和非空字符串 `title`、`body`。从0开始连续覆盖到总时长；未知部分明确写“未提供该时段材料”。

只导入这些字段，不导入 API 设置、截图或旧版专属字段。导出文件同样只含上述讲稿数据。

## 开发与验证

源码在 `extension`，隔离测试在 `tests`。构建目录 `safari`、`build` 和交付目录 `dist` 均不纳入 Git。

```bash
# 仓库根目录；不需要 npm install
node --test standalone/tests/*.test.mjs
node standalone/tests/check.mjs
bash -n standalone/build-safari.sh
bash standalone/build-safari.sh
```

隔离测试及 Xcode 编译不替代 Safari 实机联调。交付时需分别说明：单测是否通过、原生构建是否成功、是否真正加载过扩展、是否用真实 API 验证过。未配置你的 API 时，不会代发真实计费请求。

## 手动验收清单

- 关闭 DSH 后仍能在 B 站视频页看到独立面板。
- 设置保存、域名授权成功；重开设置时，密钥仅在扩展设置页的密码框中加载，不出现在视频面板或讲稿导出里。
- 分 P 切换/页面重用/视频源变化时，旧问题的迟到答案不会出现在新课。
- 手动截图受 CORS 或视频保护限制时显示错误。发送前人工检查缩略图，移除黑图或不清晰截图；首版没有自动黑帧识别。
- 无素材不能生成整课；取消操作不发 API 请求。
- 模型超时或拒绝请求后可再次操作；错误信息不包含密钥。
- 导出后重新导入，BV、分 P、时长、时间轴及文字一致，且文件没有 API 配置。
- Safari 重启、扩展重新加载后核对课程数据是否还在；重要稿件使用导出备份。

## 官方参考

- [Apple：运行、临时安装和启用 Safari Web Extension](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)
- [Apple：打包为 Xcode 工程](https://developer.apple.com/documentation/safariservices/packaging-a-web-extension-for-safari)
- [MDN：background 脚本与 Safari/Chrome 差异](https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/manifest.json/background)

当前构建目标是 macOS Safari。不要直接把此 manifest 宣称为已验证的 Chrome 或 iOS 扩展。
