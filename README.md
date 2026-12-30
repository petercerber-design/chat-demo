# chat-demo

English | [简体中文](README.zh-CN.md)

A static chat demo powered by the DeepSeek API. No application backend is required: the browser connects directly to the configured API service.

You can [try the app online](https://deepseek-ai.github.io/chat-demo/) or download the archive from [Releases](https://github.com/deepseek-ai/deepseek-chat-demo/releases), extract it, and double-click `index.html` to use it locally without installation or a build. Enter your API key in Settings before your first chat.

## Getting started

Install Node.js 22.12+ and pnpm, then run:

```sh
git clone https://github.com/deepseek-ai/chat-demo.git
cd chat-demo
pnpm install
pnpm dev
```

Open http://localhost:8090.

To build the static site:

```sh
pnpm build
```

The output is written to `dist/`. Deploy it to a static web server or open `dist/index.html` directly. Opening the file directly requires browser support for storage on `file://` pages and an API service that permits their cross-origin requests.

## Features

- Multiple conversations with automatic titles, renaming, and deletion; edit prompts, regenerate replies, and switch between message branches.
- Streaming replies, deep thinking, smart search, link reading, and source citations; stop generation or continue eligible replies.
- Token statistics: under every answer the context usage and a single total cost in CNY are shown (DeepSeek's USD prices are converted at about 7.2, with peak / off-peak rates applied); hover for the input / output tokens and context of the latest request, plus the accumulated tokens and cost of the answer (tool rounds and continuations included) and of every check-mode round. The chat header totals the whole conversation; the button to its right opens on hover to copy the conversation text or export the current context as a Markdown file for use with other models (check modes include only the final answer, not the check process).
- Auto-continue: when an answer stops at the output limit (including the Zhipu GLM early stop at roughly 24.8K output tokens), the request is resent with the text generated so far, as if clicking "Continue". It also kicks in when the model is cut off during thinking (no answer text yet), so it keeps thinking instead of leaving a "Continue" button. Answers that used smart search / link reading can be continued too: the full tool rounds are resent, then the text and thinking so far follow as the prefix. How many times it continues is decided by completion: until the answer is no longer truncated, a continuation adds no real content, or the accumulated output fills the context window; the round budget is the context window divided by the per-request limit (1M context with 65536 output means 16 rounds, at most 16). The final continuation adds a stop instruction and drops the tools, asking the model to summarize the conclusions and reasoning it already has — even if the problem is still unsolved. Toggle it in Settings → Model.
- Output limits and defaults: max output tokens are stored per model (one row per provider, defaulting to the model output ceiling: 131072 for GLM-5.4 / GLM-5.3, 393216 for DeepSeek). At the bottom of Settings → Model you can save the current settings as defaults; "Restore defaults" and the next page load then use them (check modes are not affected).
- Preserved thinking: Zhipu GLM requests always send `thinking.clear_thinking: false` and pass the complete, unmodified thinking of previous answers and of the current prefix back as `reasoning_content`. Continuing works like DeepSeek's prefix continuation: the text so far plus its thinking is sent as the trailing assistant message, so the model resumes its own reasoning instead of starting over (a thinking-only prefix is sent too, letting it keep thinking), and context cache hits improve.
- Check modes: configure the answering and checking models, the maximum number of check rounds, and one shared check prompt (used by every check mode and check model) in Settings → Check modes, then pick a mode from the model menu of the input box. The check prompt is appended to the system prompt and only extends it; it does not define a new identity. The default check prompt tells the checker to output VERDICT: FAIL and stop as soon as it finds a decisive error (no need to be exhaustive), to report at most the 3 most serious problems, and not to re-check parts already checked or repeat problems already reported. The first model answers and the remaining models check in order. Each check receives a single user packet containing the earlier conversation (already checked and passed) as context, the current question, and another model's answer; it checks only the current question's answer. Each checking model keeps its own thread: later checks keep that checker's own earlier opinions as assistant messages and receive the new answer, so the checker never mistakes another model's answer for its own turn. The answering model's thinking and tool details are never included in check requests; like a normal reply's preserved thinking, a model's own earlier answers are sent back with their complete thinking as `reasoning_content` (a checker passes back its own earlier opinions, and the answering model passes back its own earlier answers when revising), while other models' messages carry no thinking. On failure the answering model revises the answer before the next check, and after the last check the first checking model starts again until the round limit is reached. The answering model's revision conversation always includes the earlier conversation, its own earlier answers, and the failure reason for each round. When revising, the answering model first judges each point of feedback on its merits and only changes what is really wrong instead of following wrong advice. Checking models keep the answering model's thinking switch, search and tool settings, and each model's reasoning effort is set on its own row in Settings → Check modes (default max), every round's thinking and answer are recorded in a collapsible process panel (collapsed by default; the thinking part expands while it streams and collapses when the answer text starts or the step finishes), and the session header shows the selected mode. Expanding the process panel holds the current scroll position and shows a narrow vertical step bar with a close button in the top-right corner: it lists every answering / checking step in order with its round and verdict (the step being read is highlighted, and the list scrolls inside the bar when there are many steps), clicking a step jumps straight to it, and the previous / next buttons move through the steps one at a time; closing it scrolls back to the bottom of that answer. Every answering / checking / revision step shares the logic of a normal answer: per-model output limits, preserved thinking, and completion-based auto-continue (with the stop instruction on the last round), so a half-written verdict or answer is never passed to the next step; the answer text is only the text after the last tool block, so pre-tool explanations and intermediate steps never count as the answer.
- Upload, paste, or drag and drop attachments; use voice input and read replies aloud. A live audio spectrum appears in the first row of the input area while recording on mobile.
- Markdown, syntax highlighting, KaTeX math, and Mermaid diagrams.
- Simplified Chinese and English, light and dark themes, mobile layouts, location settings, and chat history import and export.

## Data and storage

Your API key and settings are stored in the browser's localStorage. Conversations and original attachments are stored in IndexedDB. Local data is isolated by browser profile and site origin. Sending messages, uploading attachments, and using speech features sends the relevant content to the configured API service.

Replies keep streaming while the tab is in the background, but the page does not re-parse Markdown there; it redraws at a low rate and catches up as soon as you return to the tab. Windows of the same site share the same local data: a window that saves or deletes a conversation notifies the others so they reload instead of writing back a stale copy, and only one window generates a reply for a conversation at a time — actions on that conversation from another window are refused with a notice until the generation finishes.

History import and export in Settings use ZIP archives. After confirmation and successful validation, importing replaces all local conversations and attachments. Exports include conversations and locally available original images, but exclude API keys, settings, and original non-image attachments. See the [history import/export documentation (Chinese)](src/services/chat/history/README.md) for the archive format and preservation details.

Settings → Data → Delete all chats clears all local conversations, original attachments, and unsent drafts after confirmation. It stops ongoing replies and returns to a new chat. Your API key and settings are preserved; files already uploaded to the API service are not deleted.

Settings → Data → Local folder backup (Chrome / Edge desktop) mirrors chats into a local folder you choose once: incremental per-chat JSON files plus attachment originals under `sessions/` and `files/`, outside the browser's site data, so clearing browser data does not wipe the backup. Chat deletion moves the chat file to the `deleted/` archive (listed in `deleted_index.json`) instead of deleting it: restoring from the backup does not bring deleted chats back, but their original JSON and referenced attachments remain in the folder for lookup. After re-selecting the folder (or reconnecting), you can overwrite the backup with local data or restore local chats from it; a folder that already holds a backup is never overwritten until you confirm. When the connection is lost (write access expires after a browser restart, or the folder is moved or deleted), a reconnect dialog pops up on startup or on the next backup attempt; one click resumes automatic backup, and choosing "Later" stops the prompt for this page only — it appears again next time you open the app. The app also requests persistent storage so the browser is less likely to evict local data when disk space runs low. Folder backup does not include API keys or settings; keep the folder outside the repository or in an ignored directory such as `tmp/`.

## Development

| Command       | Description                  |
| ------------- | ---------------------------- |
| `pnpm dev`    | Start the development server |
| `pnpm build`  | Build into `dist/`           |
| `pnpm type`   | Run TypeScript type checks   |
| `pnpm lint`   | Lint with oxlint             |
| `pnpm format` | Format with oxfmt            |

[rspack.config.ts](rspack.config.ts) uses `https://api.deepseek.com` by default and proxies Zhipu's OpenAI-compatible API through `/zhipu-api`, Bailian's Anthropic-compatible API through `/bailian-api` and Kimi's OpenAI-compatible API through `/kimi-api` in development. Use `createConfig({ apiOrigin, zhipuApiOrigin, bailianApiOrigin, kimiApiOrigin, devServer })` to customize the API origins and development server proxy. `open.bigmodel.cn` does not return CORS headers for `/chat/completions`, so a production deployment must point `zhipuApiOrigin` at a same-origin proxy; the same applies to Bailian, whose `bailianApiOrigin` defaults to the Beijing workspace domain (`https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/apps/anthropic`), and to Kimi, whose preflight returns 404 and whose `kimiApiOrigin` defaults to `https://api.moonshot.cn/v1`.

Chat supports DeepSeek (`deepseek-flash` / `deepseek-v4-pro`, Anthropic-compatible Messages / Files APIs), Zhipu (`glm-5.4` / `glm-5.3` / `glm-5.3-flash`, OpenAI-compatible chat completions with `thinking` / `reasoning_effort`, plus the asynchronous file parser for attachments (`Prime` / `Expert` / `Lite`, default `Lite`)), and Bailian (`qwen4-max` / `qwen3.8-max` / `qwen3.8-flash` via the Anthropic-compatible `/apps/anthropic` endpoint: `thinking` switch plus `output_config.effort` (`max` → `xhigh`), history thinking and continuation prefixes sent back as thinking blocks, images and PDFs inlined as base64, PDFs parsed server-side and billed at CNY 0.02 per page, `max_tokens` clamped per model: 262,144 for `qwen4-max` in thinking mode and 131,072 otherwise), and Kimi (`kimi-k3.1-pro` / `kimi-k3.2-flash`, OpenAI-compatible chat completions: `reasoning_effort`; the K3 models always think and do not accept a `thinking` parameter, preserved thinking is always on so history replies and continuation prefixes echo `reasoning_content` verbatim; continuation uses a trailing assistant message with `partial: true`, which also continues from existing thinking when there is no answer text yet; `max_completion_tokens` is clamped to the server ceiling of 1,048,576 and defaults to 131,072; images are inlined as base64 data URIs, PDF / Office / ebook attachments are converted to Markdown by `/v1/files` `file-extract` and inlined as text, everything else is read locally as text; context caching is priced at the 5-minute tier and cache writes are billed at the input price in cost estimates; K3.2 Flash is priced at CNY 2 input / 0.04 cached input / 8 output per MTok, and its API accepts `reasoning_effort` low / medium / high / xhigh / max while the app offers max and high). The reasoning-effort setting drives `output_config` for DeepSeek and Bailian and `reasoning_effort` for Zhipu and Kimi; other DeepSeek request extensions are unchanged. Speech features use the ASR / TTS endpoints and always use the DeepSeek API key. DeepSeek requests include extensions for search, link reading, titles, and `latest_reminder`, so the configured DeepSeek service must support the corresponding capabilities. Supported attachment formats are determined by server-side validation; Bailian accepts text, images and PDFs, not Office documents or ebooks; Kimi accepts text, images (jpg / jpeg / png / gif / webp / bmp) and documents (PDF / Office / ebooks, text extracted through `file-extract`).

## Web search and fetching

- `deepseek-flash` keeps the server-side web tools: it declares `deepseek_web_search` when smart search is on and `deepseek_read_url` always. The service performs the search and page reading; the client executes nothing.
- Every other model (`deepseek-v4-pro`, all Zhipu GLM models, all Bailian Qwen models and Kimi models) uses client tool calling instead. The request always declares the `fetch` function tool (the counterpart of `deepseek_read_url`) and adds `web_search` when smart search is on; the model calls them with `tool_use` (Anthropic) or `tool_calls` (OpenAI-compatible), the app executes the call, and the result is sent back as a `tool_result` block or a `role: tool` message. One reply may execute up to the configured number of tool rounds.
- Search and fetch always call the DeepSeek Search API (`POST /v1/tools/search`) and Fetch API (`POST /v1/tools/fetch`) with the DeepSeek API key, including chats that use a Zhipu model. Both are billed per successful request; `count` does not change the price.
- Settings → Model → Search configures the result count (`count`, 1–50, default 10), `need_content` (whether page content is returned to the model, off by default) and the tool-round limit (1–100, default 10). Zhipu's built-in `web_search` and reader API are no longer used for search; Bailian Qwen also uses client tools and does not declare the server-side `web_search` (replies that used server tools cannot be continued, so client tools are kept to preserve continuation); Kimi models likewise use the client tools.
- Search steps, sources and citations in the timeline are rendered from both server tool blocks and client tool results.
- Conversation titles: `deepseek-flash` sends the `title` extension on the first request of a conversation and receives the title in `message_delta.delta.title` when the answer ends (not billed), then stops sending it. `deepseek-v4-pro`, Zhipu, Bailian and Kimi do not send it and use a truncated excerpt of the question (or the first attachment name) as the title. A local excerpt is also used when the server returns no title, and if the server rejects `title` with `400` / `422` the request is retried without it instead of failing. `latest_reminder` is likewise accepted only by `deepseek-flash` and is not sent for `deepseek-v4-pro`.

```text
src/
  app/                 Application layout, themes, and global styles
  components/          Chat, settings, Markdown, and other UI components
  i18n/                English and Chinese translations
  services/
    api/               API requests, SSE, and protocol types
    chat/              Conversations, message branches, storage, and history import/export
    markdown/          Markdown parsing, syntax highlighting, and diagrams
    speech/            Audio recording and read-aloud playback
  utils/               Shared utilities
```

## License

[MIT](LICENSE). The build copies the license to `dist/LICENSE`; include it when distributing the app. Third-party dependencies are subject to their own licenses.
