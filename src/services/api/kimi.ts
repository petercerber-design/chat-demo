import { getAbortReason } from '../../utils/abort.js'
import { ApiError, readErrorResponse, request } from './client.js'
import { isRetryableApiError } from './errors.js'
import { readServerSentEvents } from './sse.js'
import type { KimiModel, MessageStreamEvent, MessageUsage, StopReason } from './types.js'
import type { ReasoningEffort } from './zhipu.js'

/**
 * Kimi（月之暗面）OpenAI 兼容接口（Kimi API 开放平台）：
 * - 对话：POST /v1/chat/completions（SSE，以 `data: [DONE]` 结束）
 * - 文件抽取：POST /v1/files（purpose=file-extract）→ GET /v1/files/{id}/content
 * - 鉴权：Authorization: Bearer {API Key}
 * - 模型列表：GET /v1/models（用于校验 API Key，不产生费用）
 * 默认 https://api.moonshot.cn/v1；服务端不返回 CORS 头（预检 404），本地开发用开发服务器代理覆盖。
 */
export const KIMI_API_ORIGIN = __KIMI_API_ORIGIN__

/** Kimi K3 系列单次输出上限（思考与正文共用）：服务端默认 131,072、最大 1,048,576 */
export const KIMI_MAX_OUTPUT_TOKENS = 1_048_576

/** OpenAI 兼容的函数工具定义：搜索 / 抓取工具由应用执行（strict 用默认值，实测可用） */
export type KimiFunctionTool = {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: {
      type: 'object'
      properties: Record<string, unknown>
      required?: string[]
    }
  }
}

/** 流式分片（按 index 拼参数）得到的工具调用 */
export type KimiToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/** 用户消息内容块：图片以 base64 data URI 内联（服务端不支持公网图片 URL） */
export type KimiUserPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } }

/**
 * Kimi K3 系列（K3.1 Pro / K3.2 Flash）的请求消息：
 * - 保留式思考始终开启：历史 assistant 消息必须原样回传 reasoning_content（含 tool_calls）；
 * - 续写：末尾 assistant 消息带 partial: true 时作为前缀，模型从该内容之后继续生成；
 *   实测 content 为空、只回传 reasoning_content 时也能从已有的思考接着想。
 */
export type KimiMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | KimiUserPart[] }
  | {
      role: 'assistant'
      content: string
      reasoning_content?: string
      tool_calls?: KimiToolCall[]
      /** 仅最后一条 assistant 消息使用：为 true 时启用 Partial Mode 续写 */
      partial?: boolean
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export type KimiChatRequest = {
  model: KimiModel
  messages: KimiMessage[]
  stream: true
  /** 推理强度。K3 系列始终思考、不支持 thinking 参数；采样参数固定，不传 temperature */
  reasoning_effort: ReasoningEffort
  /** max_tokens 已弃用；K3 系列默认 131,072、最大 1,048,576，思考与正文共用同一上限 */
  max_completion_tokens: number
  /** 客户端搜索 / 抓取工具 */
  tools?: KimiFunctionTool[]
  /** 用量在最后一个数据块（choices 为空数组）的顶层 usage 里 */
  stream_options: { include_usage: true }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 非 2xx 响应体与流中的错误帧：{ error: { message } } */
const isErrorBody = (value: unknown): value is { error: { message: string } } =>
  isRecord(value) &&
  isRecord(value.error) &&
  typeof (value.error as { message?: unknown }).message === 'string'

/** 用 GET /v1/models 校验 API Key（不产生费用） */
export const verifyKimiApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${KIMI_API_ORIGIN}/models`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
}

/**
 * POST /v1/files（purpose=file-extract）上传文档，返回文件 id。
 * 支持 pdf / doc / docx / ppt / pptx / xls / xlsx / epub / mobi 等，单文件上限 100 MiB。
 */
const uploadKimiFile = async (
  apiKey: string,
  file: File,
  signal: AbortSignal
): Promise<string> => {
  const form = new FormData()
  // purpose 必须排在 file 之前
  form.append('purpose', 'file-extract')
  form.append('file', file)
  const response = await request(`${KIMI_API_ORIGIN}/files`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  })
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  const id = isRecord(body) && typeof body.id === 'string' ? body.id : ''
  if (!id) {
    throw new ApiError('protocol', raw)
  }
  return id
}

/**
 * GET /v1/files/{id}/content 读取抽取结果。
 * 文档写的是 text/plain，实测返回 application/json 的 `{ content, file_type, filename }`：
 * 优先取 `content` 字段，解析失败时把整段正文按纯文本返回。
 */
export const getKimiFileContent = async (
  apiKey: string,
  fileId: string,
  signal: AbortSignal
): Promise<string> => {
  const response = await request(`${KIMI_API_ORIGIN}/files/${encodeURIComponent(fileId)}/content`, {
    method: 'GET',
    headers: { Authorization: `Bearer ${apiKey}` },
    signal,
  })
  const raw = await response.text()
  try {
    const body: unknown = JSON.parse(raw)
    if (isRecord(body) && typeof body.content === 'string') {
      return body.content
    }
  } catch {
    // 非 JSON 响应按纯文本处理
  }
  return raw
}

/** 上传文档并取回抽取文本（Markdown）；抽取结果为空按解析失败处理 */
export const extractKimiFile = async (
  apiKey: string,
  file: File,
  signal: AbortSignal
): Promise<string> => {
  const id = await uploadKimiFile(apiKey, file, signal)
  const content = await getKimiFileContent(apiKey, id, signal)
  const text = content.trim()
  if (!text) {
    throw new ApiError('protocol', 'Empty file content')
  }
  return text
}

/**
 * OpenAI 形态的 usage → 内部用量结构。
 * `prompt_tokens` 是总输入（未命中 + 缓存命中 + 缓存写入），三段互斥；
 * 缓存写入按 5 分钟档计费且与输入同价（¥13/MTok），与内部「未命中输入 + 缓存写入」的拆法一致。
 * 缓存为 0 时 `cached_tokens` / `cache_write_tokens` 字段可能缺席，缺失按 0 处理。
 */
const toUsage = (value: unknown): MessageUsage | undefined => {
  if (!isRecord(value)) {
    return undefined
  }
  const prompt = typeof value.prompt_tokens === 'number' ? value.prompt_tokens : undefined
  const completion = typeof value.completion_tokens === 'number' ? value.completion_tokens : undefined
  if (prompt === undefined || completion === undefined) {
    return undefined
  }
  const details = isRecord(value.prompt_tokens_details) ? value.prompt_tokens_details : undefined
  const count = (field: unknown) =>
    typeof field === 'number' && Number.isFinite(field) && field > 0 ? field : 0
  const cached = count(details?.cached_tokens)
  const written = count(details?.cache_write_tokens)
  return {
    input_tokens: Math.max(0, prompt - cached - written),
    cache_creation_input_tokens: written,
    cache_read_input_tokens: cached,
    output_tokens: completion,
  }
}

/** OpenAI 兼容的 finish_reason → 内部停止原因（Kimi 没有 sensitive / refusal 取值） */
const toStopReason = (value: unknown): StopReason | undefined => {
  switch (value) {
    case 'stop':
      return 'end_turn'
    case 'length':
      return 'max_tokens'
    case 'tool_calls':
      return 'tool_use'
    default:
      return undefined
  }
}

/** 未交付前的网络错误 / 限流 / 服务端繁忙重试：最多 3 次重试（共 4 次请求） */
const RETRY_LIMIT = 3
const RETRY_BASE_DELAY_MS = 1_000
/**
 * Retry-After 的上限：Kimi 的限流窗口是 60 秒，按它等一轮才可能重试成功；
 * 服务端要求等更久（或格式无法解析）时不再自动重试，直接把限流错误交给用户。
 */
const MAX_RETRY_AFTER_MS = 65_000

/** 读取 Retry-After（秒）：没有或不合法返回 null；超过上限返回 'too-long'（不重试） */
const readRetryAfterMs = (response: Response): number | null | 'too-long' => {
  const raw = response.headers.get('Retry-After')
  if (!raw) {
    return null
  }
  const seconds = Number(raw)
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return null
  }
  return seconds * 1000 > MAX_RETRY_AFTER_MS ? 'too-long' : seconds * 1000
}

/** 重试前等待：优先用服务端给的 Retry-After，否则按指数退避；中止时抛出 signal 的原因 */
const waitRetry = (attempt: number, retryAfterMs: number | null, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(getAbortReason(signal))
      return
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      retryAfterMs ?? RETRY_BASE_DELAY_MS * 2 ** attempt
    )
    function onAbort() {
      clearTimeout(timer)
      reject(getAbortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 发起流式请求，在**尚未产出任何事件**时对网络错误、限流（429）与服务端繁忙（5xx）退避重试，最多 3 次：
 * - 网络错误与 429 / 5xx 都没有被服务端交付，重试不会重复计费；
 * - 429 带 Retry-After 时按其等待（超过上限则不重试，直接报错）；
 * - 拿到 2xx 响应后不再整条重试：读流中断由调用方按「已停止 / 可继续」处理。
 */
const openStream = async (
  apiKey: string,
  body: KimiChatRequest,
  signal: AbortSignal
): Promise<Response> => {
  for (let attempt = 0; ; attempt += 1) {
    let error: ApiError
    let retryAfter: number | null | 'too-long' = null
    try {
      const response = await fetch(`${KIMI_API_ORIGIN}/chat/completions`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(body),
        signal,
      })
      if (response.ok) {
        return response
      }
      retryAfter = readRetryAfterMs(response)
      error = await readErrorResponse(response)
    } catch (caught) {
      if (signal.aborted) {
        throw caught
      }
      // fetch 抛出的网络错误（断网、连接被重置等）：按网络问题统一重试
      error = new ApiError('network', caught instanceof Error ? caught.message : String(caught))
    }
    if (
      signal.aborted ||
      attempt >= RETRY_LIMIT ||
      retryAfter === 'too-long' ||
      !isRetryableApiError(error)
    ) {
      throw error
    }
    await waitRetry(attempt, typeof retryAfter === 'number' ? retryAfter : null, signal)
  }
}

/**
 * POST /v1/chat/completions（stream: true），把 Kimi 的 OpenAI 兼容增量帧转换成内部流式事件：
 * reasoning_content → thinking 块，content → text 块，tool_calls 分片拼好后按原子块下发，
 * finish_reason 与累计 usage 收尾。用量在最后一个数据块（`choices` 为空数组）的顶层 usage，
 * 收到 `[DONE]` 结束；结束帧与用量都到齐后不再等待。
 */
export async function* streamKimiMessage(
  apiKey: string,
  body: KimiChatRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await openStream(apiKey, body, signal)
  const contentType = response.headers.get('Content-Type') ?? ''
  if (!response.body || !contentType.includes('text/event-stream')) {
    throw new ApiError('protocol', await response.text().catch(() => ''))
  }

  let started = false
  /** 当前打开的思考块；关块后置空，之后再来的思考另起一块（交错式思考不丢内容） */
  let thinkingIndex: number | null = null
  let textIndex: number | null = null
  let nextIndex = 0
  let stopReason: StopReason | undefined
  let usage: MessageUsage | undefined
  let done = false
  /** 工具调用的分片：index → 已拼好的 id、函数名与参数 JSON */
  const toolCalls = new Map<number, { id: string; name: string; args: string }>()

  for await (const { data } of readServerSentEvents(response.body, signal)) {
    if (data.trim() === '[DONE]') {
      done = true
      break
    }
    let payload: unknown
    try {
      payload = JSON.parse(data)
    } catch {
      continue
    }
    if (isErrorBody(payload)) {
      throw new ApiError('stream', payload.error.message)
    }
    if (!isRecord(payload)) {
      continue
    }
    if (!started) {
      started = true
      yield {
        type: 'message_start',
        message: {
          id: typeof payload.id === 'string' ? payload.id : '',
          model: body.model,
        },
      }
    }
    // usage 只在最后一个数据块出现，且该块的 choices 为空数组；先记录再处理内容
    usage = toUsage(payload.usage) ?? usage
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined
    if (isRecord(choice)) {
      const delta = isRecord(choice.delta) ? choice.delta : {}
      const reasoning = typeof delta.reasoning_content === 'string' ? delta.reasoning_content : ''
      if (reasoning) {
        if (thinkingIndex === null) {
          thinkingIndex = nextIndex++
          yield {
            type: 'content_block_start',
            index: thinkingIndex,
            content_block: { type: 'thinking', thinking: '', signature: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          index: thinkingIndex,
          delta: { type: 'thinking_delta', thinking: reasoning },
        }
      }
      const content = typeof delta.content === 'string' ? delta.content : ''
      if (content) {
        if (thinkingIndex !== null) {
          yield { type: 'content_block_stop', index: thinkingIndex }
          thinkingIndex = null
        }
        if (textIndex === null) {
          textIndex = nextIndex++
          yield {
            type: 'content_block_start',
            index: textIndex,
            content_block: { type: 'text', text: '' },
          }
        }
        yield {
          type: 'content_block_delta',
          index: textIndex,
          delta: { type: 'text_delta', text: content },
        }
      }
      // OpenAI 的工具调用分片：id 与函数名只在首个分片出现，arguments 逐片拼接
      if (Array.isArray(delta.tool_calls)) {
        for (const item of delta.tool_calls) {
          if (!isRecord(item) || !Number.isSafeInteger(item.index)) {
            continue
          }
          const index = item.index as number
          const call = toolCalls.get(index) ?? { id: '', name: '', args: '' }
          const fn = isRecord(item.function) ? item.function : {}
          if (typeof item.id === 'string' && item.id) {
            call.id = item.id
          }
          if (typeof fn.name === 'string' && fn.name) {
            call.name = fn.name
          }
          if (typeof fn.arguments === 'string') {
            call.args += fn.arguments
          }
          toolCalls.set(index, call)
        }
      }
      stopReason = toStopReason(choice.finish_reason) ?? stopReason
    }
    // 结束帧与用量都到齐后不必再等 [DONE]：服务端可能在发送结束后保持连接不关闭
    if (stopReason && usage) {
      break
    }
  }

  // 没有 [DONE] 也没有结束原因：按断流处理，已收到的内容由调用方决定是否保留
  if (!done && !stopReason) {
    throw new ApiError('interrupted', '')
  }
  if (textIndex !== null) {
    yield { type: 'content_block_stop', index: textIndex }
  }
  if (thinkingIndex !== null) {
    yield { type: 'content_block_stop', index: thinkingIndex }
  }
  // 工具调用不展示流式参数：拼好后作为一个完整块下发，与 Anthropic 的服务端工具块一致
  for (const [index, call] of [...toolCalls].sort(([a], [b]) => a - b)) {
    const id = call.id || `call_${index}`
    let input: unknown = {}
    try {
      input = call.args ? JSON.parse(call.args) : {}
    } catch {
      input = {}
    }
    yield {
      type: 'content_block_start',
      index: nextIndex,
      content_block: { type: 'tool_use', id, name: call.name, input },
    }
    yield { type: 'content_block_stop', index: nextIndex }
    nextIndex += 1
  }
  yield {
    type: 'message_delta',
    delta: { stop_reason: stopReason ?? 'end_turn', stop_sequence: null },
    usage,
  }
  yield { type: 'message_stop' }
}
