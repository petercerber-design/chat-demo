import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { ApiError, request } from './client.js'
import { readServerSentEvents } from './sse.js'
import {
  ZHIPU_MODEL,
  type MessageStreamEvent,
  type MessageUsage,
  type StopReason,
  type ZhipuModel,
} from './types.js'

/**
 * 智谱 OpenAI 兼容接口：
 * - 对话：POST /chat/completions（流式，SSE 以 `data: [DONE]` 结束）
 * - 文件解析：POST /files/parser/create 创建异步解析任务，GET /files/parser/result 轮询结果
 * - 鉴权：Authorization: Bearer {API Key}
 * 默认 https://open.bigmodel.cn/api/paas/v4；本地开发可用开发服务器代理覆盖。
 */
export const ZHIPU_API_ORIGIN = __ZHIPU_API_ORIGIN__

/** 智谱 GLM 模型的最大输出 Token 数：GLM-5.4 与 GLM-5.3 系列均为 128K */
export const ZHIPU_MAX_OUTPUT_TOKENS = 131_072

/** 智谱 GLM 模型的推理程度：max 深度推理（默认）、high 增强推理 */
export type ReasoningEffort = 'max' | 'high'

/** 智谱 OpenAI 兼容接口的一条工具调用（流式分片拼成完整参数后回传） */
export type ZhipuToolCall = {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}

/**
 * 智谱 GLM 模型只接收文本消息；文件在发送前已由文件解析接口转成文本。
 * 搜索 / 抓取改为客户端工具调用：assistant 带回 tool_calls，随后用 role: tool 回传执行结果。
 * reasoning_content 是模型生成的思考（OpenAI 兼容字段）：保留式思考与交错式思考都要求
 * 把完整、未修改的思考原样传回，模型才能接着原来的思路继续。
 */
export type ZhipuMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string }
  | {
      role: 'assistant'
      content: string
      /** 该轮（或该次请求）模型生成的完整思考；缺失时服务端按没有思考处理 */
      reasoning_content?: string
      tool_calls?: ZhipuToolCall[]
    }
  | { role: 'tool'; tool_call_id: string; content: string }

/** OpenAI 兼容的函数工具定义：搜索 / 抓取工具由应用执行 */
export type ZhipuFunctionTool = {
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

export type ZhipuChatRequest = {
  model: ZhipuModel
  messages: ZhipuMessage[]
  /** 与 OpenAI 一致，固定开启流式 */
  stream: true
  /**
   * 智谱 GLM 模型不支持关闭思考。
   * clear_thinking 决定是否清除历史轮次的 reasoning_content：false 为保留式思考，
   * 服务端保留历史思考，续写时模型能接着原来的推理继续；true 则丢弃历史思考、从头重新推理。
   * 默认值随模型版本变化（GLM-5.4 及以上 false，其余模型 true），因此这里要求显式指定。
   */
  thinking: { type: 'enabled'; clear_thinking: boolean }
  reasoning_effort: ReasoningEffort
  temperature: number
  max_tokens?: number
  /** 客户端搜索 / 抓取工具；未开启智能搜索时不声明 */
  tools?: ZhipuFunctionTool[]
  /** 逐块返回累计用量，回复结束时取最后一个值 */
  stream_options?: { chunk_include_usage: true }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 非 2xx 响应体与流中的错误帧：{ error: { code, message } } */
const isErrorBody = (value: unknown): value is { error: { message: string } } =>
  isRecord(value) &&
  isRecord(value.error) &&
  typeof (value.error as { message?: unknown }).message === 'string'

/**
 * 智谱不提供模型列表接口：先用不产生费用的文件列表校验 API Key。
 * 受限 Key（如 GLM Coding Plan）只能调用对话接口，文件接口返回 401/403 时改用一次最小对话请求校验。
 */
export const verifyZhipuApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  try {
    await request(`${ZHIPU_API_ORIGIN}/files?purpose=batch&limit=1`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    })
  } catch (error) {
    if (!(error instanceof ApiError) || (error.status !== 401 && error.status !== 403)) {
      throw error
    }
    await request(`${ZHIPU_API_ORIGIN}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: ZHIPU_MODEL,
        messages: [{ role: 'user', content: 'ping' }],
        max_tokens: 64,
        stream: false,
      }),
      signal,
    })
  }
}

/** 智谱文件解析服务（异步解析的 tool_type）：prime 高精度、expert 面向 PDF、lite 免费 */
export const ZHIPU_PARSE_TOOLS = ['prime', 'expert', 'lite'] as const

export type ZhipuParseTool = (typeof ZHIPU_PARSE_TOOLS)[number]

/** 异步解析的轮询间隔与最长等待时间；超过后按上传失败处理 */
const PARSE_POLL_INTERVAL_MS = 2_000
const PARSE_POLL_TIMEOUT_MS = 10 * 60_000

export type ParsedZhipuFile = {
  /** 文件解析任务 id */
  taskId: string
  /** 解析出的纯文本 */
  text: string
}

/** 文件扩展名（大写）；智谱的 file_type 参数按扩展名给出，如 PDF、DOCX、PNG。 */
const fileType = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toUpperCase() : 'TXT'
}

/** 读取 JSON 响应体；非 JSON 或非对象按协议错误处理 */
const readJsonBody = async (response: Response) => {
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  if (!isRecord(body)) {
    throw new ApiError('protocol', raw)
  }
  return { body, raw }
}

/** 等待一个轮询间隔；中止时立即抛出 signal 的原因 */
const waitPollInterval = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(getAbortReason(signal))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, PARSE_POLL_INTERVAL_MS)
    function onAbort() {
      clearTimeout(timer)
      reject(getAbortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * POST /files/parser/create（异步解析）：上传文件并创建解析任务，返回 task_id。
 * tool 选择解析服务：prime 精度最高、expert 面向 PDF、lite 免费；解析失败按上传失败处理。
 */
export const createZhipuParseTask = async (
  apiKey: string,
  file: File,
  tool: ZhipuParseTool,
  signal: AbortSignal
): Promise<string> => {
  const form = new FormData()
  form.append('file', file)
  form.append('tool_type', tool)
  form.append('file_type', fileType(file.name))
  const response = await request(`${ZHIPU_API_ORIGIN}/files/parser/create`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal,
  })
  const { body, raw } = await readJsonBody(response)
  const taskId = typeof body.task_id === 'string' ? body.task_id : ''
  if (!taskId) {
    throw new ApiError('http', typeof body.message === 'string' ? body.message : raw, response.status)
  }
  return taskId
}

/**
 * GET /files/parser/result/{task_id}/text（异步解析）：轮询任务直到解析完成，返回纯文本。
 * processing 时按间隔重试；failed、超时或结果为空按上传失败处理，中止时抛出 signal 的原因。
 * 只取 text 格式：智谱 GLM 模型只接收文本，下载链接格式的图片结果用不到。
 */
export const waitZhipuParseResult = async (
  apiKey: string,
  taskId: string,
  signal: AbortSignal
): Promise<ParsedZhipuFile> => {
  const url = `${ZHIPU_API_ORIGIN}/files/parser/result/${encodeURIComponent(taskId)}/text`
  const deadline = Date.now() + PARSE_POLL_TIMEOUT_MS
  for (;;) {
    throwIfAborted(signal)
    const response = await request(url, {
      method: 'GET',
      headers: { Authorization: `Bearer ${apiKey}` },
      signal,
    })
    const { body, raw } = await readJsonBody(response)
    const message = typeof body.message === 'string' ? body.message : raw
    if (body.status === 'succeeded') {
      const content = typeof body.content === 'string' ? body.content.trim() : ''
      if (!content) {
        throw new ApiError('http', message || raw, response.status)
      }
      return { taskId, text: content }
    }
    // 只有 processing 继续轮询；failed 与其他未知状态都按失败处理。
    if (body.status !== 'processing') {
      throw new ApiError('http', message || raw, response.status)
    }
    if (Date.now() >= deadline) {
      throw new ApiError('interrupted', '')
    }
    await waitPollInterval(signal)
  }
}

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
  const cached =
    details && typeof details.cached_tokens === 'number' && details.cached_tokens > 0
      ? details.cached_tokens
      : 0
  return {
    // 与内部用量结构对齐：未命中缓存的输入、缓存读取、缓存写入与输出
    input_tokens: Math.max(0, prompt - cached),
    cache_creation_input_tokens: 0,
    cache_read_input_tokens: cached,
    output_tokens: completion,
  }
}

const toStopReason = (value: unknown): StopReason | undefined => {
  switch (value) {
    case 'stop':
      return 'end_turn'
    case 'length':
      return 'max_tokens'
    case 'tool_calls':
      return 'tool_use'
    case 'sensitive':
      return 'refusal'
    default:
      return undefined
  }
}

/**
 * POST /chat/completions（stream: true），把 OpenAI 兼容的增量帧转换成内部流式事件：
 * reasoning_content → thinking 块，content → text 块，工具调用分片拼好后按原子块下发，
 * finish_reason 与累计 usage 收尾。收到 `[DONE]` 结束；中止请求时抛出 signal 的 AbortError。
 */
export async function* streamZhipuMessage(
  apiKey: string,
  body: ZhipuChatRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  const response = await request(`${ZHIPU_API_ORIGIN}/chat/completions`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
    },
    body: JSON.stringify(body),
    signal,
  })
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
    // usage 是累计值，先记录再处理内容；最后一个数据块里是最终值。
    usage = toUsage(payload.usage) ?? usage
    const choice = Array.isArray(payload.choices) ? payload.choices[0] : undefined
    if (!isRecord(choice)) {
      continue
    }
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
    // OpenAI 的工具调用分片：id 与函数名只在首个分片出现，arguments 逐片拼接。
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
    // 结束帧与用量都到齐后不必再等 [DONE]：服务端可能在发送结束后保持连接不关闭，
    // 继续等待会让回答一直停在流式状态，拿不到「继续生成」等结束态操作。
    if (stopReason && usage) {
      break
    }
  }

  // 没有 [DONE] 也没有结束原因：按断流处理，已收到的内容由调用方决定是否保留。
  if (!done && !stopReason) {
    throw new ApiError('interrupted', '')
  }
  if (textIndex !== null) {
    yield { type: 'content_block_stop', index: textIndex }
  }
  if (thinkingIndex !== null) {
    yield { type: 'content_block_stop', index: thinkingIndex }
  }
  // 工具调用不展示流式参数：拼好后作为一个完整块下发，与 Anthropic 的服务端工具块一致。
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
