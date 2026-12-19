## Chrome 和 Safari 私有版

### 在桌面版 Chrome 上安装和更新

1. 从 [GitHub Releases](https://github.com/gaojunbin/read-frog-private/releases) 下载文件名以 **Chrome-MV3.zip** 结尾的压缩包，解压到一个固定目录，例如 `ReadFrog-Chrome`。
2. 打开 `chrome://extensions`，开启「开发者模式」，点「加载已解压的扩展程序」，选择直接包含 `manifest.json` 的目录。可在扩展程序菜单中将陪读蛙固定到工具栏。
3. 首次安装会打开「账号与用量」。填写[私有网关](../../gateway/README.md)的 HTTPS 根地址，例如 `https://frog.example.com`。已有 Safari 账号时，先在 Safari 点「立即同步」，再用同一账号登录 Chrome。网关已启用 Google 登录时，也可使用已绑定的 Google 账号。
4. 同步完成后，在「API 提供商」按功能选择模型。刷新已打开的网页，点击工具栏的「文/A」图标开始翻译。完整弹窗和超简洁模式的选择由各浏览器单独保存。

**手动更新**时，先点「立即同步」并确认完成。用新包的内容替换原目录内的文件，保持目录路径相同。在 `chrome://extensions` 中点击陪读蛙卡片的重新加载按钮，再刷新网页。卸载扩展会删除本机数据。

**自行构建**需要 Node.js 24 和 pnpm。在仓库的 `safari` 目录运行 `pnpm install --frozen-lockfile` 和 `pnpm package:chrome`，ZIP 和可直接加载的 `chrome-mv3` 目录都在 `.output`。可选用 `WXT_GATEWAY_URL=https://frog.example.com pnpm package:chrome` 预填地址。服务商密钥只填写在网关端。

### 在 Mac 上安装和更新

从 [GitHub Releases](https://github.com/gaojunbin/read-frog-private/releases) 下载文件名以 **macOS-universal-beta.zip** 结尾的应用压缩包。支持 Apple 芯片和 Intel，要求 macOS 15.4 和 Safari 18.4 或更高版本。Safari 扩展随 ReadFrog 一起安装。

1. Safari 通常会自动解压 ZIP。如果仍显示压缩包，双击解压。打开解压后的文件夹，将 ReadFrog 拖到「应用程序」，从「应用程序」打开。
2. 测试版采用临时签名，尚未经过 Apple 公证。如果 Apple 提示无法验证应用，确认下载来源可信且文件完整后，可在「系统设置 → 隐私与安全性」中为 ReadFrog 选择「仍要打开」。如果提示已损坏或有恶意软件，请停止安装。[Apple 的应用打开说明](https://support.apple.com/zh-cn/guide/mac-help/mh40616/mac)
3. 在 Safari「设置 → 高级」中显示网页开发者功能，再在「开发者」中勾选「允许未签名的扩展」。完全退出 Safari 后需重新允许。[Safari 测试说明](https://developer.apple.com/documentation/safariservices/running-your-safari-web-extension)
4. 在 ReadFrog 中点「打开 Safari 设置」，在「扩展」中勾选 ReadFrog，允许访问网关和需要翻译的网站。如果用了多个 Safari 浏览器个人资料，在相应个人资料里启用扩展。

**手动更新**时，在 ReadFrog 窗口核对版本，点「查看发布版本」下载新版。记好原网关地址，先在扩展里点「立即同步」并确认完成，再退出 Safari 和 ReadFrog。将解压后的新版应用拖到同一个「应用程序」文件夹，选择「替换」。打开 ReadFrog，核对版本和 Safari 授权，重新载入网页。如果提示登录，使用原网关和账号恢复已同步的数据。

**如果重新授权后扩展列表仍为空**，从「应用程序」打开 ReadFrog，点「打开 Safari 设置」。如果仍找不到扩展，且已将应用安装到系统的「应用程序」目录，可在「终端」运行以下命令，重新登记已安装的扩展并核对版本和路径。然后回到 Safari「设置 → 扩展」，检查当前个人资料的开关。重新登记后可能需要再次填写网关地址并登录。

```sh
pluginkit -a "/Applications/ReadFrog.app/Contents/PlugIns/ReadFrog Extension.appex"
pluginkit -m -A -D -v -i com.gaojunbin.readfrog.Extension
```

### 网关与移动端

根据发布说明按需[部署或更新私有网关](../../gateway/README.md)。iPhone 和 iPad 需安装单独签名的 iOS 应用。

iPhone 和 iPad 在「设置 → App → Safari 浏览器 → 扩展」中启用。进入「账号与用量」填写网关地址。已有账号先用密码登录，再点「绑定 Google 账号」。新账号可直接选择「使用 Google 登录」，注册权限由网关管理。

### 账号与翻译

- **修改密码**。先升级网关和各台设备的扩展，完成同步。在「账号与用量」输入当前密码并确认新密码。当前浏览器继续登录，其他浏览器需用新版扩展重新登录。原来的加密数据和 Google 绑定继续有效。仅用 Google 注册的账号通过 Google 管理登录凭据。
- **更换头像**。在同一页选择最大 5 MB 的 JPEG、PNG 或 WebP 图片。插件会居中裁剪并加密，其他设备重新读取账号资料时可见。点「移除头像」恢复默认显示。
- **选择模型**。网关在 `AI_MODELS` 中配置多个模型 ID，英文逗号分隔。高级账号专用模型填入 `AI_ADVANCED_MODELS`。网关重启后点「立即同步」，在「API 提供商」为不同功能选模型。整页翻译一次使用一个模型，要比较同一段文字的多份译文，可打开「翻译中心」。
- **超简洁模式**。点完整弹窗底栏的收起图标，保留语言、网页翻译模型、双语或仅译文切换和翻译按钮。点模型旁的展开图标返回完整版。每台设备分别记住选择。如果「简洁模式」里关掉了网页翻译，请先将它打开。
- **AI 翻译风格**。在「设置 → 网页 → 自定义网页提示词 → 管理 Prompt」中选择「通用」「精翻重写」或自定义提示词。完整弹窗和超简洁模式共用此选择。

### 供发布者使用

要替换品牌图标，请将 1024 × 1024 的正方形 PNG 放在 `assets/read-frog-original.png`，在 `safari` 目录执行 `xcrun swift scripts/safari/icons.swift assets/read-frog-original.png`，再重新打包。扩展、网页浮钮、模型角标和 Apple 应用共用这份源图。

在安装了 Xcode、Node.js 24 和 pnpm 的 Mac 上，进入 `safari` 目录，运行 `pnpm install --frozen-lockfile`。发布新版前递增 `package.json` 的版本号，并沿用原应用标识符和签名团队。运行 `pnpm package:macos`，将 `.output` 下生成的安装包上传至对应源码版本的 GitHub Release，并通过 Safari 下载、用 Finder 验证安装。

默认生成临时签名的通用测试版 ZIP。正式分发时，将 `READFROG_DEVELOPER_ID` 设为钥匙串中的完整 Developer ID Application 身份名称，将 `READFROG_NOTARY_PROFILE` 设为 notarytool 钥匙串配置名称。脚本将生成签名的 DMG，提交公证，附加和验证公证凭据。单独生成 Xcode 工程使用 `pnpm package:safari`，打开 `.output/apple/ReadFrog/ReadFrog.xcodeproj`，选择 macOS 或 iOS 方案，配置应用与扩展的签名后运行。

<div align="center"><a name="readme-top"></a>

[![Read Frog banner][image-banner]][website]

<p align="center">
  <a href="https://trendshift.io/repositories/22377" target="_blank"><img src="https://trendshift.io/api/badge/repositories/22377" alt="mengxi-ream%2Fread-frog | Trendshift" width="250" height="55" /></a>
  <a href="https://www.star-history.com/mengxi-ream/read-frog">
    <picture>
      <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/badge?repo=mengxi-ream/read-frog&theme=dark" />
      <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/badge?repo=mengxi-ream/read-frog" />
      <img alt="Star History Rank" src="https://api.star-history.com/badge?repo=mengxi-ream/read-frog" width="260" height="55" />
    </picture>
  </a>
</p>

一款用 AI 学语言的浏览器扩展，也是沉浸式翻译的开源替代品。<br/>
翻译网页、选中的句子，以及 YouTube、X 和 Netflix 上的视频字幕，再把遇到的生词存下来，按 FSRS 记忆算法做成闪卡复习。<br/>
在浏览器中利用 AI 轻松深入地掌握语言。

[![English][english-shield]](../README.md) [![简体中文][chinese-shield]](./README.zh-CN.md) [![繁體中文][traditional-chinese-shield]](./README.zh-TW.md) [![日本語][japanese-shield]](./README.ja.md) [![한국어][korean-shield]](./README.ko.md) [![Español][spanish-shield]](./README.es.md) [![Русский][russian-shield]](./README.ru.md) [![Türkçe][turkish-shield]](./README.tr.md) [![Tiếng Việt][vietnamese-shield]](./README.vi.md)

[官方网站](https://www.readfrog.app/zh?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN) · [全部功能](https://www.readfrog.app/zh/features?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN) · [教程](https://www.readfrog.app/zh/docs?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN) · [更新日志][github-release-link] · [博客](https://www.readfrog.app/zh/blog?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN) · [vs 沉浸式翻译](https://www.readfrog.app/zh/compare/immersive-translate?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN)

<!-- SHIELD GROUP -->

[![Release version badge][extension-release-shield]][github-release-link]
[![Chrome version badge][chrome-version-shield]][chrome-store-link]
[![Edge version badge][edge-version-shield]][edge-store-link]
[![Firefox version badge][firefox-version-shield]][firefox-store-link]<br/>
[![Discord badge][discord-shield]][discord-link]
[![Chrome users badge][chrome-users-shield]][chrome-store-link]
[![Edge users badge][edge-users-shield]][edge-store-link]
[![Firefox users badge][firefox-users-shield]][firefox-store-link]<br/>
[![Stars badge][star-history-shield]][star-history-link]
[![Contributors badge][contributors-shield]][contributors-link]
![Last commit badge][last-commit-shield]
[![Issues badge][issues-shield]][issues-link]<br/>
[![Sponsor badge][sponsor-shield]][sponsor-link]

</div>

<details>
<summary><kbd>目录</kbd></summary>

#### 目录

- [📺 演示](#-演示)
- [👋🏻 快速开始 \& 加入我们的社区](#-快速开始--加入我们的社区)
  - [下载](#下载)
  - [社区](#社区)
- [✨ 功能](#-功能)
  - [🪄 自定义 AI 指令](#-自定义-ai-指令)
  - [🧠 闪卡与间隔重复](#-闪卡与间隔重复)
  - [🔄 双语 / 仅译文](#-双语--仅译文)
  - [✨ 划词翻译](#-划词翻译)
  - [📝 划词标注](#-划词标注)
  - [🧠 上下文感知翻译](#-上下文感知翻译)
  - [🎬 字幕翻译](#-字幕翻译)
  - [📄 PDF 翻译](#-pdf-翻译)
  - [📚 EPUB 翻译](#-epub-翻译)
  - [🔊 文字转语音 (TTS)](#-文字转语音-tts)
  - [🤖 20+ AI 服务商](#-20-ai-服务商)
- [🤝 贡献](#-贡献)
  - [贡献代码](#贡献代码)
- [📜 商业授权](#-商业授权)
- [❤️ 赞助者](#️-赞助者)

<br/>

</details>

## 📺 演示

🔊 播放器默认静音，记得打开声音。

https://github.com/user-attachments/assets/2556f7bb-f6d4-45ac-845b-975be8572d68

## 👋🏻 快速开始 & 加入我们的社区

Read Frog 的愿景是为各个级别的语言学习者提供易于使用、智能化和个性化的语言学习体验。这在 AI 时代已成为可能，但市场上很少有产品满足这一需求。因此，我们决定自己动手，最终让世界不再依赖人类语言教师。

无论您是用户还是开发者，Read Frog 都将是您实现这一愿景的方式。请注意，Read Frog 目前正在积极开发中，欢迎对遇到的任何[问题][issues-link]提供反馈。

### 下载

| 浏览器  | 版本                                                                   | 下载                                                             |
| ------- | ---------------------------------------------------------------------- | ---------------------------------------------------------------- |
| Chrome  | [![Chrome version badge][chrome-version-shield]][chrome-store-link]    | [Chrome 应用商店][chrome-store-link] 或 [中国镜像][crxsoso-link] |
| Edge    | [![Edge version badge][edge-version-shield]][edge-store-link]          | [Microsoft Edge 插件商店][edge-store-link]                       |
| Firefox | [![Firefox version badge][firefox-version-shield]][firefox-store-link] | [Firefox 附加组件][firefox-store-link]                           |

### 社区

| [![Discord badge][discord-shield-badge]][discord-link] | 在 Discord 中提问，与开发者交流。              |
| :----------------------------------------------------- | :--------------------------------------------- |
| [![WeChat badge][wechat-shield-badge]][wechat-link]    | 如果您在中国大陆，可以添加微信账号加入微信群。 |

> \[!IMPORTANT]
>
> **⭐️ 给我们点星**, 您将及时收到来自 GitHub 的所有发布通知 \~

[![Star this repo][image-star]][github-star-link]

<details>
<summary>
  <kbd>Star 历史</kbd>
</summary>

<a href="https://www.star-history.com/?type=timeline&repos=mengxi-ream%2Fread-frog">
 <picture>
   <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=mengxi-ream/read-frog&type=timeline&theme=dark&legend=top-left&sealed_token=vUW24BwE2sgnq-CzlWEAT6gnzZqNrXl9ai4A05Pc3CQcPGdBqbts3tq5VRWEerfrqVdonsJasb04WcKd5AKSSCjlsdj_TwyI3j9xytMG4FQNw7yXDe9IUA" />
   <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=mengxi-ream/read-frog&type=timeline&legend=top-left&sealed_token=vUW24BwE2sgnq-CzlWEAT6gnzZqNrXl9ai4A05Pc3CQcPGdBqbts3tq5VRWEerfrqVdonsJasb04WcKd5AKSSCjlsdj_TwyI3j9xytMG4FQNw7yXDe9IUA" />
   <img alt="Star History Chart" src="https://api.star-history.com/chart?repos=mengxi-ream/read-frog&type=timeline&legend=top-left&sealed_token=vUW24BwE2sgnq-CzlWEAT6gnzZqNrXl9ai4A05Pc3CQcPGdBqbts3tq5VRWEerfrqVdonsJasb04WcKd5AKSSCjlsdj_TwyI3j9xytMG4FQNw7yXDe9IUA" />
 </picture>
</a>

</details>

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

## ✨ 功能

借助 Read Frog 的强大功能，将您的日常网页阅读转变为沉浸式语言学习之旅。

[![自定义 AI 指令][image-feat-custom-actions]][docs-custom-actions]

### 🪄 [自定义 AI 指令][docs-custom-actions]

把选中的文字变成符合你阅读和学习习惯的可复用 AI 工具。你可以自定义提示词和结构化输出字段，选择提供商、模型与图标，然后直接从划词工具栏运行，用于查词、改写、总结、解释或任何自定义工作流。

可以从内置的**词典**和**改进写作**模板开始，也可以从零创建。结构化结果还可以映射并保存到 Notebase，方便之后学习。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![闪卡与间隔重复][image-feat-flashcards]][docs-learning]

### 🧠 [闪卡与间隔重复][docs-learning]

将阅读中遇到的词汇、释义、例句、翻译和笔记保存到 Notebase，再通过可自定义的卡片模板生成闪卡。阅读时发现的内容可以自然地变成学习材料，不会打断阅读流程。

在线复习到期卡片，并选择**重来**、**困难**、**良好**或**简单**。Read Frog 的间隔重复调度器会根据你的反馈安排下一次复习，让卡片在你即将遗忘之前再次出现。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![双语 / 仅译文][image-feat-bilingual]][docs-page-translation]

### 🔄 [双语 / 仅译文][docs-page-translation]

在两种翻译显示模式之间无缝切换。**双语模式**将原文与译文并排显示，非常适合学习和对比。**仅译文模式**完全替换原文，提供更简洁的阅读体验。

当翻译处于激活状态时切换模式，扩展会自动重新翻译所有可见内容，确保平滑过渡，无需刷新页面。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![划词翻译][image-feat-selection]][docs-selection-translation]

### ✨ [划词翻译][docs-selection-translation]

在网页上选择任何文本即可显示智能工具栏。**翻译**实时流式输出翻译结果。**解释**根据您的语言水平提供详细解释。**朗读**使用文字转语音功能朗读文本。

工具栏会智能定位以保持在视口内，支持拖拽交互，并可在所有网站上使用。非常适合阅读时快速查词。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![划词标注][image-feat-annotation]][docs-annotation]

### 📝 [划词标注][docs-annotation]

选中一个词或短语，点划词工具栏里的笔：Read Frog 会在它下面画线，把意思写在行间、紧贴着这个词，页面照样好读。按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>P</kbd> 打开**标注模式**后，选中的每个词都会自动标注，边读边把整篇文章标完。标注使用划词翻译的服务商。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![上下文感知翻译][image-feat-context]][docs-context-translation]

### 🧠 [上下文感知翻译][docs-context-translation]

让 AI 理解您正在阅读内容的完整上下文。启用后，Read Frog 会提取页面标题和简洁的 Markdown 页面内容，将此上下文提供给 AI，以获得更准确、更符合语境的翻译。

这意味着技术术语会在其领域内被正确翻译，文学表达会保持其韵味，歧义短语会根据周围内容而非孤立地进行解释。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![字幕翻译][image-feat-subtitles]][video-subtitles]

### 🎬 [字幕翻译][video-subtitles]

直接在播放器里翻译 YouTube、Netflix、X、哔哩哔哩、Prime Video、Udemy 和 edX 的视频字幕，译文与原文字幕一起显示，跟视频同步。没有字幕的 YouTube 视频，也可以让 AI 转写音频，生成同样的双语字幕（Pro 和 Ultra 套餐包含）。在字幕里选中任意单词，就能查词并存下来复习。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![PDF 翻译][image-feat-pdf]][web-pdf-translation]

### 📄 [PDF 翻译][web-pdf-translation]

在 Read Frog 网站上传 PDF，整份文档都会被翻译，标题、分栏、公式、表格和图片留在原位。可以在线左右对照阅读，再下载双语对照或仅译文的 PDF。免费账号可以翻译一份 PDF；下载和翻译更多需要 Pro 或 Ultra。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![EPUB 翻译][image-feat-epub]][web-epub-reader]

### 📚 [EPUB 翻译][web-epub-reader]

在在线阅读器里打开 EPUB，无需安装任何软件。装上 Read Frog 扩展后打开网页翻译，每段下方都会显示译文；也可以选中单词查词，并存下来复习。阅读进度会保存，换台设备也能从上次的位置接着读。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![文字转语音 (TTS)][image-feat-tts]][docs-tts]

### 🔊 [文字转语音 (TTS)][docs-tts]

使用高质量 AI 语音朗读任何选中的文本。完全免费，提供 300+ 种语音，覆盖 70+ 种语言，包括中文、英文、日文、韩文等。可自由调节语速、音调和音量。

自动语言检测（基础模式或 LLM 驱动）与按语言映射语音，确保每种语言使用最合适的语音。智能的句子感知分块功能处理长文本时会在自然边界处分割，并预取下一个片段以实现无缝播放。非常适合发音练习和听力学习。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

[![20+ AI 服务商][image-feat-providers]][docs-providers]

### 🤖 [20+ AI 服务商][docs-providers]

通过 Vercel AI SDK 连接 20+ AI 服务商：OpenAI、DeepSeek、Anthropic Claude、Google Gemini、xAI Grok、Groq、Mistral、Ollama 等。为每个服务商配置自定义端点、API 密钥和模型设置。

此外还有免费翻译选项：Google 翻译、微软翻译和 DeepLX，提供零成本的基础翻译。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

## 🤝 贡献

我们欢迎各种类型的贡献。

1. 向您的朋友和家人推广 Read Frog。
2. 报告[问题][issues-link]和反馈。
3. 贡献代码。

### 贡献代码

通过 AI 了解项目：[DeepWiki](https://deepwiki.com/mengxi-ream/read-frog)

查看[贡献指南](https://www.readfrog.app/zh/docs/contributing?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN)了解更多详情。

ReadFrog 采用 GPLv3 和商业许可双重授权。

贡献者许可条款请参阅 [CONTRIBUTING.md](../CONTRIBUTING.md)。

<a href="https://github.com/mengxi-ream/read-frog/graphs/contributors">
  <img src="https://contrib.rocks/image?repo=mengxi-ream/read-frog" alt="Contributors" />
</a>

Made with [contrib.rocks](https://contrib.rocks).

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

## 📜 商业授权

<img src="../assets/tabbit.avif" alt="Tabbit" height="20" /> **美团 Tabbit 浏览器团队**：**免费**授权闭源商业使用，授权范围限于 v1.21.3 及之前的版本（commit [`724863f`](https://github.com/mengxi-ream/read-frog/commit/724863fdbc2d777766cada6c111235534ee03ca0)）。授权日期：2026 年 3 月 3 日上午 9:00（温哥华时间，UTC-8）。

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

## ❤️ 赞助者

每一笔捐赠都帮助我们构建更好的语言学习体验。感谢您支持我们的使命！

[![Sponsors][sponsor-image]][sponsor-link]

<a href="https://ifapi.org/?aff=readfrog&utm_source=readfrog&utm_medium=readme">
  <img src="../assets/promotion/ifapi-zh.png" alt="IF API：一个 Key，用上主流大模型。陪读蛙用户首充加赠 10%，优惠码 READFROG">
</a>

<div align="right">

[![Back to top][back-to-top]](#readme-top)

</div>

<!-- LINK GROUP -->

[back-to-top]: https://img.shields.io/badge/-回到顶部-151515?style=flat-square
[chrome-store-link]: https://chromewebstore.google.com/detail/read-frog-open-source-ai/modkelfkcfjpgbfmnbnllalkiogfofhb
[chrome-users-shield]: https://img.shields.io/chrome-web-store/users/modkelfkcfjpgbfmnbnllalkiogfofhb?style=flat-square&label=Chrome%20用户&color=yellow&labelColor=black
[chrome-version-shield]: https://img.shields.io/chrome-web-store/v/modkelfkcfjpgbfmnbnllalkiogfofhb?style=flat-square&label=Chrome%20版本&labelColor=black&color=yellow
[contributors-link]: https://github.com/mengxi-ream/read-frog/graphs/contributors
[contributors-shield]: https://img.shields.io/github/contributors/mengxi-ream/read-frog?style=flat-square&labelColor=black
[crxsoso-link]: https://www.crxsoso.com/webstore/detail/modkelfkcfjpgbfmnbnllalkiogfofhb
[chinese-shield]: https://img.shields.io/badge/%E7%AE%80%E4%BD%93%E4%B8%AD%E6%96%87-gray?style=flat-square
[discord-link]: https://discord.gg/ej45e3PezJ
[discord-shield]: https://img.shields.io/discord/1371229720942874646?style=flat-square&label=Discord&logo=discord&logoColor=white&color=5865F2&labelColor=black
[discord-shield-badge]: https://img.shields.io/badge/聊天-Discord-5865F2?style=for-the-badge&logo=discord&logoColor=white&labelColor=black
[edge-store-link]: https://microsoftedge.microsoft.com/addons/detail/read-frog-open-source-a/cbcbomlgikfbdnoaohcjfledcoklcjbo
[english-shield]: https://img.shields.io/badge/English-gray?style=flat-square
[firefox-store-link]: https://addons.mozilla.org/firefox/addon/read-frog-open-ai-translator/
[firefox-version-shield]: https://img.shields.io/amo/v/read-frog-open-ai-translator?style=flat-square&label=Firefox%20版本&labelColor=black&color=orange
[firefox-users-shield]: https://img.shields.io/amo/users/read-frog-open-ai-translator?style=flat-square&label=Firefox%20用户&color=orange&labelColor=black
[edge-users-shield]: https://img.shields.io/badge/dynamic/json?style=flat-square&logo=microsoft-edge&label=Edge%20用户&query=%24.activeInstallCount&url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fcbcbomlgikfbdnoaohcjfledcoklcjbo&labelColor=black
[edge-version-shield]: https://img.shields.io/badge/dynamic/json?style=flat-square&logo=microsoft-edge&label=Edge%20版本&query=%24.version&url=https%3A%2F%2Fmicrosoftedge.microsoft.com%2Faddons%2Fgetproductdetailsbycrxid%2Fcbcbomlgikfbdnoaohcjfledcoklcjbo&labelColor=black&prefix=v
[extension-release-shield]: https://img.shields.io/github/package-json/v/mengxi-ream/read-frog?filename=package.json&style=flat-square&label=最新版本&color=brightgreen&labelColor=black
[github-release-link]: https://github.com/mengxi-ream/read-frog/releases
[github-star-link]: https://github.com/mengxi-ream/read-frog/stargazers
[image-banner]: ../assets/banner-zh.webp
[sponsor-image]: https://cdn.jsdelivr.net/gh/mengxi-ream/static/sponsorkit/sponsors.svg
[image-star]: ../assets/star.png
[issues-link]: https://github.com/mengxi-ream/read-frog/issues
[issues-shield]: https://img.shields.io/github/issues/mengxi-ream/read-frog?style=flat-square&labelColor=black
[japanese-shield]: https://img.shields.io/badge/%E6%97%A5%E6%9C%AC%E8%AA%9E-gray?style=flat-square
[korean-shield]: https://img.shields.io/badge/%ED%95%9C%EA%B5%AD%EC%96%B4-gray?style=flat-square
[last-commit-shield]: https://img.shields.io/github/last-commit/mengxi-ream/read-frog?style=flat-square&label=commit&labelColor=black
[russian-shield]: https://img.shields.io/badge/%D0%A0%D1%83%D1%81%D1%81%D0%BA%D0%B8%D0%B9-gray?style=flat-square
[sponsor-link]: https://github.com/sponsors/mengxi-ream
[sponsor-shield]: https://img.shields.io/github/sponsors/mengxi-ream?style=flat-square&label=赞助&color=EA4AAA&labelColor=black
[spanish-shield]: https://img.shields.io/badge/Espa%C3%B1ol-gray?style=flat-square
[star-history-link]: https://www.star-history.com/#mengxi-ream/read-frog&Timeline
[star-history-shield]: https://img.shields.io/github/stars/mengxi-ream/read-frog?style=flat-square&label=stars&color=yellow&labelColor=black
[traditional-chinese-shield]: https://img.shields.io/badge/%E7%B9%81%E9%AB%94%E4%B8%AD%E6%96%87-gray?style=flat-square
[turkish-shield]: https://img.shields.io/badge/T%C3%BCrk%C3%A7e-gray?style=flat-square
[vietnamese-shield]: https://img.shields.io/badge/Ti%E1%BA%BFng%20Vi%E1%BB%87t-gray?style=flat-square
[website]: https://www.readfrog.app/zh?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[wechat-link]: ../assets/wechat-account.jpg
[wechat-shield-badge]: https://img.shields.io/badge/聊天-微信-07C160?style=for-the-badge&logo=wechat&logoColor=white&labelColor=black

<!-- Feature links -->

[docs-annotation]: https://www.readfrog.app/zh/docs/entry-points?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN#%E9%80%89%E6%8B%A9%E5%B7%A5%E5%85%B7%E6%A0%8F
[docs-context-translation]: https://www.readfrog.app/zh/docs/page-translation?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN#ai-%E6%99%BA%E8%83%BD%E4%B8%8A%E4%B8%8B%E6%96%87
[docs-custom-actions]: https://www.readfrog.app/zh/docs/custom-actions?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[docs-learning]: https://www.readfrog.app/zh/docs/learning?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[docs-page-translation]: https://www.readfrog.app/zh/docs/page-translation?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[docs-providers]: https://www.readfrog.app/zh/docs/providers/overview?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[docs-selection-translation]: https://www.readfrog.app/zh/docs/selection-translation?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[docs-tts]: https://www.readfrog.app/zh/docs/tts?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[video-subtitles]: https://www.readfrog.app/zh/features/youtube-subtitles?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[web-epub-reader]: https://www.readfrog.app/zh/epub-reader?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN
[web-pdf-translation]: https://www.readfrog.app/zh/pdf-translation?utm_source=github&utm_medium=readme&utm_campaign=read-frog&utm_content=zh-CN

<!-- Feature images -->

[image-feat-custom-actions]: ../assets/readme/zh-CN/custom-actions.webp
[image-feat-flashcards]: ../assets/readme/zh-CN/flashcards.webp
[image-feat-bilingual]: ../assets/readme/zh-CN/bilingual.webp
[image-feat-selection]: ../assets/readme/zh-CN/selection.webp
[image-feat-annotation]: ../assets/readme/zh-CN/annotation.webp
[image-feat-context]: ../assets/readme/zh-CN/context.webp
[image-feat-subtitles]: ../assets/readme/zh-CN/subtitles.webp
[image-feat-pdf]: ../assets/readme/zh-CN/pdf.webp
[image-feat-epub]: ../assets/readme/zh-CN/epub.webp
[image-feat-tts]: ../assets/readme/zh-CN/tts.webp
[image-feat-providers]: ../assets/readme/zh-CN/providers.webp
