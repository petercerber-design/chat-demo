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
- 校验模式：在「设置 → 校验模式」中配置作答与校验模型、最大校验轮数，以及一份所有校验模式与校验模型共用的校验提示词，并在输入框的模型菜单中选择。校验提示词追加在系统提示词之后，只扩展系统提示词、不引入新身份。默认校验提示词要求在发现决定性错误时立即给出 VERDICT: FAIL 并停止（不必穷尽），只报告最严重的 3 条问题，且不重复检查已核查过的部分与之前已报告的问题。第一个模型作答，其余模型依次校验。每一轮校验收到一条 user 校验包（之前已校验通过的历史对话 + 当前问题 + 另一个模型的回答），只审查当前问题的回答；每个校验模型各一条线程，后续轮次保留它自己的历史意见（assistant 消息），只把新的回答作为 user 消息传入，因此校验模型不会把别的模型的回答误认成自己的上一轮回答。回答模型的思考与工具细节始终不进入校验请求；同一个模型自己此前的回答按保留式思考带上完整思考作为 `reasoning_content` 回传（校验模型回传自己的历史意见，作答模型修改回答时回传自己的历史回答），其他模型的消息不带思考。不通过时由作答模型修改回答后交给下一个模型，最后一个模型仍不通过时回到第一个校验模型继续校验，达到轮数上限即输出当前回答。作答模型的修改对话始终带上之前的对话、自己的历次回答和每轮不通过原因。修改回答时作答模型会先判断校验意见是否成立，只修改确实有问题的地方，不盲从错误的意见。校验模型的思考开关、搜索与工具配置跟作答模型保持一致，每个模型的推理程度在「设置 → 校验模式」的模型行内单独设置（默认 max）；每一轮的思考与回答会记录在可折叠的「校验过程」中（默认收起，流式输出思考时自动展开，开始输出正文或步骤完成后收起），会话左上角显示当前校验模式名称。展开校验过程时保持当前阅读位置，右上角显示悬浮的竖向步骤导航与关闭按钮：按执行顺序竖向列出每一步作答 / 校验的轮次与结论（当前阅读的步骤高亮，步骤多时在导航面板内滚动），点击可直接跳到该步，也可用上一步 / 下一步逐级切换；关闭后滚动到该回答底部。每一步作答 / 校验 / 修改回答与普通回答走同一套逻辑：分模型的输出上限、保留式思考，以及按完成度自动续写（最后一次续写催促收尾），被截断时不会把半截校验意见或半截回答交给下一步；正文只取最后一个工具块之后的文本，工具调用前的说明文字与中间步骤不作为正文。
- 附件上传、粘贴与拖拽，语音输入和回复朗读；移动端录音时输入框首行显示实时频谱。
- Markdown、代码高亮、KaTeX 公式和 Mermaid 图表。
- 简体中文与英文、浅色与深色主题、移动端布局、位置设置、历史导入导出。

## 数据

API Key 和设置保存在浏览器 localStorage，会话及附件原件保存在 IndexedDB，本地数据按浏览器用户配置和站点源（origin）隔离。发送对话、上传附件和使用语音功能时，相应内容会提交给配置的 API 服务。

标签页切到后台时回答继续生成，但页面不会在后台重绘 Markdown：只按较低频率刷新，回到前台后立即补上最新内容。同一站点的多个窗口共享本地数据：某个窗口保存或删除会话后会通知其他窗口，让它们重新读取而不是把过期副本写回去；同一会话同一时间只允许一个窗口生成回答，生成期间从其他窗口对该会话的操作会被拒绝并提示等待结束。

设置中的历史导入导出使用 ZIP 格式。导入会在确认并校验成功后替换全部本地会话和附件；导出包含会话与本地可用的图片原件，不包含 API Key、设置或非图片附件原件。格式与保留范围见[历史导入导出](src/services/chat/history/README.md)。

设置 → 数据管理 → 删除所有对话，会在确认后清空全部本地会话、附件原件和未发送的草稿，停止正在生成的回复并回到新对话。API Key 和其他设置保留，已上传到 API 服务的文件不受影响。

设置 → 数据管理 → 本地文件夹备份（Chrome / Edge 桌面版）会把对话镜像到你选定的本地文件夹：`sessions/` 下按会话增量写入 JSON，`files/` 下保存附件原件；它们不在浏览器的站点数据里，清除浏览器数据不会清掉备份。删除对话会把会话文件移入 `deleted/` 归档（摘要记在 `deleted_index.json`）：从备份恢复时不会还原已删除的对话，但它们的原始 JSON 与引用的附件仍留在文件夹里可查。重新选择或重新连接该文件夹后，可以用本地数据覆盖备份，或从备份恢复全部对话；文件夹里已有备份时不会自动覆盖，必须由你确认。备份连接断开时（浏览器重启后写入权限失效，或文件夹被移动 / 删除）会在打开页面或下一次写入备份时弹出重连弹窗，点一次即可恢复自动备份；点「稍后处理」后本次页面不再弹出，下次打开会继续提示。应用还会申请持久化存储，降低磁盘紧张时被浏览器回收的概率。备份不包含 API Key 与设置；请把备份文件夹放在仓库之外，或仓库中已被忽略的目录（如 `tmp/`）。

## 开发

| 命令          | 用途                |
| ------------- | ------------------- |
| `pnpm dev`    | 启动开发服务器      |
| `pnpm build`  | 构建到 `dist/`      |
| `pnpm type`   | TypeScript 类型检查 |
| `pnpm lint`   | oxlint 检查         |
| `pnpm format` | oxfmt 格式化        |

[rspack.config.ts](rspack.config.ts) 默认连接 `https://api.deepseek.com`，开发时把智谱的 OpenAI 兼容接口代理到 `/zhipu-api`、把百炼的 Anthropic 兼容接口代理到 `/bailian-api`、把 Kimi 的 OpenAI 兼容接口代理到 `/kimi-api`。`createConfig({ apiOrigin, zhipuApiOrigin, bailianApiOrigin, kimiApiOrigin, devServer })` 支持自定义 API 地址和开发服务器代理。`open.bigmodel.cn` 的 `/chat/completions` 不返回 CORS 头，生产部署需把 `zhipuApiOrigin` 指向同源的转发服务；百炼同理，`bailianApiOrigin` 默认指向华北2（北京）的业务空间专属域名（`https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/apps/anthropic`）；Kimi 同样不返回 CORS 头（预检返回 404），`kimiApiOrigin` 默认指向 `https://api.moonshot.cn/v1`。

聊天支持 DeepSeek（`deepseek-flash` / `deepseek-v4-pro`，Anthropic 兼容的 Messages / Files API）和智谱（`glm-5.4` / `glm-5.3` / `glm-5.3-flash`，OpenAI 兼容的对话补全，带 `thinking` / `reasoning_effort`，附件走异步文件解析接口（`Prime` / `Expert` / `Lite` 可选，默认 `Lite`）），以及百炼（`qwen4-max` / `qwen3.8-max` / `qwen3.8-flash`，Anthropic 兼容的 `/apps/anthropic` 接口，`thinking` 开关 + `output_config.effort`（`max` → `xhigh`），历史思考与续写前缀以 thinking 块回传；图片与 PDF 以 base64 内联，PDF 由百炼服务端解析并按 0.02 元/页计入费用；`max_tokens` 按模型夹取：qwen4-max 思考模式 262,144，其余 131,072），以及 Kimi（`kimi-k3.1-pro` / `kimi-k3.2-flash`，OpenAI 兼容的对话补全：`reasoning_effort`，K3 系列始终思考、不支持 `thinking` 开关，保留式思考始终开启，历史回答与续写前缀原样回传 `reasoning_content`；续写用 `partial: true` 的末尾 assistant 前缀，正文为空、只有思考时也能接着想；`max_completion_tokens` 按服务端上限 1,048,576 夹取，默认 131,072；图片以 base64 data URI 内联，PDF / Office / 电子书经 `/v1/files` 的 `file-extract` 抽取成 Markdown 文本后拼进提问，其余按本地文本读取；上下文缓存按 5 分钟档计价，成本估算把缓存写入按输入价计入；K3.2 Flash 输入 ¥2、缓存命中 ¥0.04、输出 ¥8（每百万 tokens），接口支持 low / medium / high / xhigh / max 五档推理强度，本应用提供其中 max 与 high 两档）。模型设置中的「推理程度」同时用于 DeepSeek 与百炼的 `output_config` 和智谱与 Kimi 的 `reasoning_effort`，DeepSeek 的其他请求扩展保持不变。语音使用 ASR / TTS 接口，固定使用 DeepSeek 的 API Key。DeepSeek 请求使用搜索、链接阅读、标题和 `latest_reminder` 等扩展，接入服务需支持相应能力。附件实际支持的格式以服务端校验为准；百炼支持文本、图片与 PDF，不支持 Office 文档与电子书；Kimi 支持文本、图片（jpg / jpeg / png / gif / webp / bmp）与文档类（PDF / Office / 电子书，经 file-extract 抽取文本）。

## 网络搜索与抓取

- `deepseek-flash` 保留服务端联网工具：开启智能搜索时声明 `deepseek_web_search`，并始终声明 `deepseek_read_url`；搜索与网页读取由服务端执行，客户端不执行任何工具。
- 其余模型（`deepseek-v4-pro`、全部智谱 GLM 模型、全部百炼 Qwen 模型与 Kimi 模型）改用客户端工具调用：始终声明 `fetch` 函数工具（对应 `deepseek_read_url`），开启智能搜索时再声明 `web_search`；模型通过 `tool_use`（Anthropic）或 `tool_calls`（OpenAI 兼容）请求调用，应用执行后以 `tool_result` 或 `role: tool` 回传结果。单轮回答最多执行「工具调用轮数」次工具调用。
- 搜索与抓取固定调用 DeepSeek Search API（`POST /v1/tools/search`）和 Fetch API（`POST /v1/tools/fetch`），固定使用 DeepSeek API Key，智谱模型也不例外；两者按成功请求计费，`count` 不影响单价。
- 设置 → 模型设置 → 搜索设置 可配置返回条数（`count`，1–50，默认 10）、是否返回网页正文（`need_content`，默认关闭）以及工具调用轮数（1–100，默认 10）。智谱内置 `web_search` 与网页阅读接口不再用于搜索；百炼 Qwen 同样使用客户端工具，不声明服务端 `web_search`（使用服务端工具的回答不能继续生成，保留客户端工具以保障续写）；Kimi 模型同样使用客户端工具。
- 时间线中的搜索步骤、来源与正文引用同时支持服务端工具块和客户端工具结果。
- 会话标题：`deepseek-flash` 在会话第一次请求声明 `title` 扩展，标题随流式响应在回答结束时经 `message_delta.delta.title` 返回（不计费），拿到后不再传；`deepseek-v4-pro`、智谱、百炼与 Kimi 不发送该扩展，首轮用提问文本（或首个附件名）截断作为标题。服务端没有返回标题时同样用本地文本兜底；若服务端以 `400` / `422` 拒绝 `title`，会自动去掉该项重发，不向用户报错。`latest_reminder`（用户元信息标记）同样只有 `deepseek-flash` 接受，`deepseek-v4-pro` 不发送。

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
