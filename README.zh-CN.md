# chat-demo

[English](README.md) | 简体中文

基于 DeepSeek API 的静态聊天示例。无需应用后端，浏览器直接请求配置的 API 服务。

点击 [在线体验](https://deepseek-ai.github.io/chat-demo/) 即可使用，也可以前往 [Releases](https://github.com/deepseek-ai/deepseek-chat-demo/releases) 下载压缩包，解压后双击 `index.html` 在本地使用，无需安装或构建。首次使用时，请在设置中填写 API Key。

## 运行

准备 Node.js 22.12+ 和 pnpm：

```sh
git clone https://github.com/deepseek-ai/chat-demo.git
cd chat-demo
pnpm install
pnpm dev
```

打开 http://localhost:8090 。

生成静态产物：

```sh
pnpm build
```

产物位于 `dist/`，可部署到静态服务器，也可直接打开 `dist/index.html`。直接打开时，浏览器和 API 服务需允许 `file://` 页面的存储与跨域请求。

## 功能

- 多会话、自动标题、重命名与删除；编辑提问、重新生成和切换消息分支。
- 流式回答、深度思考、智能搜索、链接阅读与来源引用；支持停止和符合条件的继续生成。
- Token 统计：每条回答下方只显示上下文占用与人民币合计费用（DeepSeek 的美元单价按约 7.2 折算，区分高峰 / 空闲时段）；悬停查看最近一次请求的输入 / 输出与上下文，以及回答（含工具往返与续写）与校验各轮的累计 tokens 和费用。会话头部汇总整个对话的用量，右侧按钮悬停可一键复制当前对话正文，或将当前上下文导出为 Markdown 文件供其他大模型使用（校验模式只包含最终回答正文，不含校验过程）。
- 自动续写：回答在输出上限处停止时（含智谱 GLM 约 2.48 万 tokens 的提前结束），自动带上已生成的内容重新请求，相当于自动点击「继续生成」；只在思考阶段就被打断（还没有正文）时也同样自动续写，让模型接着思考。用了智能搜索 / 链接阅读的回答也能续写：续写时重发完整的工具往返，再把末尾已生成的正文与思考作为前缀。续写次数按完成度自动决定：一直续写到不再被截断、某次续写没有实质新内容、或累计输出占满上下文窗口为止，轮数按「上下文窗口 ÷ 单次输出上限」换算（1M 上下文、65536 输出为 16 轮，最多 16 轮）；最后一次续写会追加催促说明并停用工具，要求模型停止推理、直接总结当前结论与思考过程（哪怕问题仍未解决）。可在「设置 → 模型」中开关。
- 输出上限与默认设置：最大输出 Token 按模型分别保存（同厂商共用一行，默认取模型自身的输出上限：GLM-5.4 / GLM-5.3 为 131072，DeepSeek 为 393216）；「设置 → 模型」底部可把当前设置保存为默认设置，之后的「恢复默认参数」与重新打开页面都按它取值（校验模式不随之改变）。
- 保留式思考：智谱 GLM 的请求固定传 `thinking.clear_thinking: false`，并把历史回答与本轮前缀的完整、未修改的思考原样作为 `reasoning_content` 回传；继续生成与 DeepSeek 的前缀续写一致——把已有正文与思考作为末尾 assistant 消息再请求，模型接着原来的推理继续，而不是从头重新思考（只有思考、还没有正文时同样带上前缀，让它接着想），同时提高上下文缓存命中。
- 校验模式：在「设置 → 校验模式」中配置作答与校验模型、最大校验轮数，以及一份所有校验模式与校验模型共用的校验提示词，并在输入框的模型菜单中选择。校验提示词追加在系统提示词之后，只扩展系统提示词、不引入新身份。第一个模型作答，其余模型依次校验。每一轮校验收到一条 user 校验包（之前已校验通过的历史对话 + 当前问题 + 另一个模型的回答），只审查当前问题的回答；后续轮次保留校验模型自己的历史意见（assistant 消息），只把新的回答作为 user 消息传入，因此校验模型不会把别的模型的回答误认成自己的上一轮回答。回答模型的思考与工具细节始终不进入校验请求。不通过时由作答模型修改回答后交给下一个模型，最后一个模型仍不通过时回到第一个校验模型继续校验，达到轮数上限即输出当前回答。作答模型的修改对话始终带上之前的对话、自己的历次回答和每轮不通过原因。修改回答时作答模型会先判断校验意见是否成立，只修改确实有问题的地方，不盲从错误的意见。校验模型的思考、搜索与工具配置跟作答模型保持一致；每一轮的思考与回答会记录在可折叠的「校验过程」中（默认收起，流式输出思考时自动展开，开始输出正文或步骤完成后收起），会话左上角显示当前校验模式名称。展开校验过程时保持当前阅读位置并显示悬浮关闭按钮，关闭后滚动到该回答底部。每一步作答 / 校验 / 修改回答与普通回答走同一套逻辑：分模型的输出上限、保留式思考，以及按完成度自动续写（最后一次续写催促收尾），被截断时不会把半截校验意见或半截回答交给下一步。
- 附件上传、粘贴与拖拽，语音输入和回复朗读；移动端录音时输入框首行显示实时频谱。
- Markdown、代码高亮、KaTeX 公式和 Mermaid 图表。
- 简体中文与英文、浅色与深色主题、移动端布局、位置设置、历史导入导出。

## 数据

API Key 和设置保存在浏览器 localStorage，会话及附件原件保存在 IndexedDB，本地数据按浏览器用户配置和站点源（origin）隔离。发送对话、上传附件和使用语音功能时，相应内容会提交给配置的 API 服务。

设置中的历史导入导出使用 ZIP 格式。导入会在确认并校验成功后替换全部本地会话和附件；导出包含会话与本地可用的图片原件，不包含 API Key、设置或非图片附件原件。格式与保留范围见[历史导入导出](src/services/chat/history/README.md)。

设置 → 数据管理 → 删除所有对话，会在确认后清空全部本地会话、附件原件和未发送的草稿，停止正在生成的回复并回到新对话。API Key 和其他设置保留，已上传到 API 服务的文件不受影响。

## 开发

| 命令          | 用途                |
| ------------- | ------------------- |
| `pnpm dev`    | 启动开发服务器      |
| `pnpm build`  | 构建到 `dist/`      |
| `pnpm type`   | TypeScript 类型检查 |
| `pnpm lint`   | oxlint 检查         |
| `pnpm format` | oxfmt 格式化        |

[rspack.config.ts](rspack.config.ts) 默认连接 `https://api.deepseek.com`，开发时把智谱的 OpenAI 兼容接口代理到 `/zhipu-api`。`createConfig({ apiOrigin, zhipuApiOrigin, devServer })` 支持自定义 API 地址和开发服务器代理。`open.bigmodel.cn` 的 `/chat/completions` 不返回 CORS 头，生产部署需把 `zhipuApiOrigin` 指向同源的转发服务。

聊天支持 DeepSeek（`deepseek-flash` / `deepseek-v4-pro`，Anthropic 兼容的 Messages / Files API）和智谱（`glm-5.4` / `glm-5.3` / `glm-5.3-flash`，OpenAI 兼容的对话补全，带 `thinking` / `reasoning_effort`，附件走异步文件解析接口（`Prime` / `Expert` / `Lite` 可选，默认 `Lite`））。模型设置中的「推理程度」同时用于 DeepSeek 的 `output_config` 和智谱的 `reasoning_effort`，DeepSeek 的其他请求扩展保持不变。语音使用 ASR / TTS 接口，固定使用 DeepSeek 的 API Key。DeepSeek 请求使用搜索、链接阅读、标题和 `latest_reminder` 等扩展，接入服务需支持相应能力。附件实际支持的格式以服务端校验为准。

## 网络搜索与抓取

- `deepseek-flash` 保留服务端联网工具：开启智能搜索时声明 `deepseek_web_search`，并始终声明 `deepseek_read_url`；搜索与网页读取由服务端执行，客户端不执行任何工具。
- 其余模型（`deepseek-v4-pro` 和全部智谱 GLM 模型）改用客户端工具调用：始终声明 `fetch` 函数工具（对应 `deepseek_read_url`），开启智能搜索时再声明 `web_search`；模型通过 `tool_use`（Anthropic）或 `tool_calls`（OpenAI 兼容）请求调用，应用执行后以 `tool_result` 或 `role: tool` 回传结果。单轮回答最多执行「工具调用轮数」次工具调用。
- 搜索与抓取固定调用 DeepSeek Search API（`POST /v1/tools/search`）和 Fetch API（`POST /v1/tools/fetch`），固定使用 DeepSeek API Key，智谱模型也不例外；两者按成功请求计费，`count` 不影响单价。
- 设置 → 模型设置 → 搜索设置 可配置返回条数（`count`，1–50，默认 10）、是否返回网页正文（`need_content`，默认关闭）以及工具调用轮数（1–100，默认 10）。智谱内置 `web_search` 与网页阅读接口不再用于搜索。
- 时间线中的搜索步骤、来源与正文引用同时支持服务端工具块和客户端工具结果。

```text
src/
  app/                 应用布局、主题与全局样式
  components/          聊天、设置、Markdown 等界面组件
  i18n/                中英文文案
  services/
    api/               API 请求、SSE 与协议类型
    chat/              会话、消息分支、本地存储与历史导入导出
    markdown/          Markdown 解析、代码高亮与图表
    speech/            录音与朗读
  utils/               通用工具
```

## 许可证

[MIT](LICENSE)。构建会将许可证复制到 `dist/LICENSE`，分发时请一并保留；第三方依赖遵循各自的许可证。
