import { getAbortReason } from '../../utils/abort.js'
import { ApiError, request } from './client.js'
import { isRetryableApiError } from './errors.js'
import { readServerSentEvents } from './sse.js'
import type {
  BailianModel,
  ClientToolDefinition,
  ContentBlockDelta,
  MessageStreamEvent,
  MessageUsage,
  OutputBlockStart,
  StopReason,
  TextBlockParam,
  ThinkingBlock,
  ToolResultBlockParam,
  ToolUseBlockParam,
} from './types.js'

/**
 * 阿里云百炼 Anthropic 兼容接口（华北2·北京）：
 * - 对话：POST /apps/anthropic/v1/messages（Anthropic SSE 事件流，以 message_stop 结束）
 * - 鉴权：x-api-key 或 Authorization: Bearer，二者选其一
 * - 没有 /v1/models，API Key 校验用一次最小 messages 请求
 * 默认地址为业务空间专属域名；本地开发用开发服务器代理覆盖。
 */
export const BAILIAN_API_ORIGIN = __BAILIAN_API_ORIGIN__

/** 百炼思考力度：项目的 reasoningEffort（max / high）映射为 xhigh / high */
export type BailianEffort = 'low' | 'high' | 'xhigh'

/** 图片 / PDF 文档内容块：base64 内联（PDF 的 data 不含 Data URI 前缀） */
export type BailianMediaBlock =
  | { type: 'image'; source: { type: 'base64'; media_type: string; data: string } }
  | { type: 'document'; source: { type: 'base64'; media_type: 'application/pdf'; data: string } }

export type BailianUserBlock = TextBlockParam | BailianMediaBlock | ToolResultBlockParam

export type BailianAssistantBlock = TextBlockParam | ThinkingBlock | ToolUseBlockParam

export type BailianMessage =
  | { role: 'user'; content: string | BailianUserBlock[] }
  | { role: 'assistant'; content: BailianAssistantBlock[] }

export type BailianChatRequest = {
  model: BailianModel
  max_tokens: number
  /** 系统提示词以内容块数组传入（与 Anthropic 协议一致） */
  system?: { type: 'text'; text: string }[]
  messages: BailianMessage[]
  /** 思考开关：三个模型默认开启，需显式 disabled 才能关闭 */
  thinking: { type: 'enabled' } | { type: 'disabled' }
  /** 推理力度；budget_tokens 已标记即将废弃，改用 effort 控制 */
  output_config?: { effort: BailianEffort }
  /** 思考模式不传（用模型默认采样）；非思考模式传设置里的温度 */
  temperature?: number
  /** 客户端工具（web_search / fetch 函数工具），由应用执行后以 tool_result 回传 */
  tools?: ClientToolDefinition[]
  stream: true
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 非 2xx 响应体与流中的错误帧：{ error: { message } } */
const isErrorBody = (value: unknown): value is { error: { message: string } } =>
  isRecord(value) && isRecord(value.error) && typeof value.error.message === 'string'

const toNumber = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined

/**
 * Anthropic 形态的 usage → 内部用量结构。
 * message_start 带缓存字段；message_delta 只带最终的 input / output，
 * 缺失的缓存字段沿用 message_start 的值，保证四个字段始终是数字。
 */
const toUsage = (value: unknown, base?: MessageUsage): MessageUsage | undefined => {
  if (!isRecord(value)) {
    return base
  }
  const input = toNumber(value.input_tokens)
  const output = toNumber(value.output_tokens)
  if (input === undefined && output === undefined && !base) {
    return undefined
  }
  return {
    input_tokens: input ?? base?.input_tokens ?? 0,
    output_tokens: output ?? base?.output_tokens ?? 0,
    cache_creation_input_tokens:
      toNumber(value.cache_creation_input_tokens) ?? base?.cache_creation_input_tokens ?? 0,
    cache_read_input_tokens:
      toNumber(value.cache_read_input_tokens) ?? base?.cache_read_input_tokens ?? 0,
  }
}

const toStopReason = (value: unknown): StopReason => {
  switch (value) {
    case 'max_tokens':
      return 'max_tokens'
    case 'tool_use':
      return 'tool_use'
    case 'refusal':
      return 'refusal'
    default:
      return 'end_turn'
  }
}

/** content_block_start 的初始块；只消费正文、思考与客户端工具，其余块忽略 */
const toStartBlock = (value: unknown, index: number): OutputBlockStart | null => {
  if (!isRecord(value)) {
    return null
  }
  switch (value.type) {
    case 'text':
      return { type: 'text', text: typeof value.text === 'string' ? value.text : '' }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: typeof value.thinking === 'string' ? value.thinking : '',
        signature: typeof value.signature === 'string' ? value.signature : '',
      }
    case 'tool_use':
      return {
        type: 'tool_use',
        id: typeof value.id === 'string' && value.id ? value.id : `toolu_${index}`,
        name: typeof value.name === 'string' ? value.name : '',
        input: isRecord(value.input) ? value.input : {},
      }
    default:
      return null
  }
}

const toDelta = (value: unknown): ContentBlockDelta | null => {
  if (!isRecord(value)) {
    return null
  }
  switch (value.type) {
    case 'text_delta':
      return typeof value.text === 'string' ? { type: 'text_delta', text: value.text } : null
    case 'thinking_delta':
      return typeof value.thinking === 'string'
        ? { type: 'thinking_delta', thinking: value.thinking }
        : null
    case 'signature_delta':
      return typeof value.signature === 'string'
        ? { type: 'signature_delta', signature: value.signature }
        : null
    case 'input_json_delta':
      return typeof value.partial_json === 'string'
        ? { type: 'input_json_delta', partial_json: value.partial_json }
        : null
    default:
      return null
  }
}

/** PDF 解析页数：优先取响应顶层 x_tools，退回 usage.plugins */
const countPdfPages = (value: unknown): number | undefined => {
  if (!isRecord(value) || !isRecord(value.pdf_page_parser)) {
    return undefined
  }
  const count = toNumber(value.pdf_page_parser.count)
  return count !== undefined && count > 0 ? count : undefined
}

const readPdfPages = (payload: Record<string, unknown>): number | undefined =>
  countPdfPages(payload.x_tools) ??
  countPdfPages(isRecord(payload.usage) ? payload.usage.plugins : undefined)

/**
 * 用一次最小 messages 请求校验百炼 API Key（Anthropic 端点没有模型列表接口）。
 * 关闭思考、只生成极少 tokens，费用可忽略。
 */
export const verifyBailianApiKey = async (apiKey: string, signal?: AbortSignal): Promise<void> => {
  await request(`${BAILIAN_API_ORIGIN}/v1/messages`, {
    method: 'POST',
    headers: {
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'qwen3.8-flash',
      max_tokens: 16,
      thinking: { type: 'disabled' },
      messages: [{ role: 'user', content: 'ping' }],
      stream: false,
    }),
    signal,
  })
}

/** 未交付前的限流 / 服务端繁忙重试：最多 3 次，1s → 2s → 4s */
const RETRY_LIMIT = 3
const RETRY_BASE_DELAY_MS = 1_000

/** 重试前等待；中止时抛出 signal 的原因 */
const waitRetry = (attempt: number, signal: AbortSignal) =>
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
      RETRY_BASE_DELAY_MS * 2 ** attempt
    )
    function onAbort() {
      clearTimeout(timer)
      reject(getAbortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * POST /v1/messages（stream: true），把百炼 Anthropic SSE 事件转成内部流式事件：
 * 正文 / 思考（带 signature）/ 客户端工具块按原样转出，usage 归一化，message_delta 附上 PDF 解析页数。
 * 限流（429）与服务端繁忙（5xx）在**尚未产出任何事件**时退避重试，最多 3 次：
 * 被拒的请求未交付、不计费，重试不会重复计费；已产出事件后不整条重试。收到 message_stop 结束。
 */
export async function* streamBailianMessage(
  apiKey: string,
  body: BailianChatRequest,
  signal: AbortSignal
): AsyncGenerator<MessageStreamEvent> {
  for (let attempt = 0; ; attempt += 1) {
    /** 已经向下游产出过事件：之后出错不能再整条重试 */
    let started = false
    try {
      const response = await request(`${BAILIAN_API_ORIGIN}/v1/messages`, {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'anthropic-version': '2023-06-01',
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
      let baseUsage: MessageUsage | undefined
      for await (const { event: eventName, data } of readServerSentEvents(response.body, signal)) {
        if (eventName === 'ping') {
          continue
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
        const type = payload.type
        if (type === 'message_start') {
          const message = isRecord(payload.message) ? payload.message : {}
          baseUsage = toUsage(message.usage)
          started = true
          yield {
            type: 'message_start',
            message: {
              id: typeof message.id === 'string' ? message.id : '',
              model: typeof message.model === 'string' ? message.model : body.model,
              usage: baseUsage,
            },
          }
        } else if (type === 'content_block_start') {
          if (!Number.isSafeInteger(payload.index)) {
            continue
          }
          const index = payload.index as number
          const block = toStartBlock(payload.content_block, index)
          if (!block) {
            continue
          }
          started = true
          yield { type: 'content_block_start', index, content_block: block }
        } else if (type === 'content_block_delta') {
          if (!Number.isSafeInteger(payload.index)) {
            continue
          }
          const delta = toDelta(payload.delta)
          if (!delta) {
            continue
          }
          started = true
          yield { type: 'content_block_delta', index: payload.index as number, delta }
        } else if (type === 'content_block_stop') {
          if (!Number.isSafeInteger(payload.index)) {
            continue
          }
          started = true
          yield { type: 'content_block_stop', index: payload.index as number }
        } else if (type === 'message_delta') {
          const delta = isRecord(payload.delta) ? payload.delta : {}
          const usage = toUsage(payload.usage, baseUsage)
          const pdfPages = readPdfPages(payload)
          started = true
          yield {
            type: 'message_delta',
            delta: { stop_reason: toStopReason(delta.stop_reason), stop_sequence: null },
            ...(usage ? { usage } : {}),
            ...(pdfPages !== undefined ? { pdfPages } : {}),
          }
        } else if (type === 'message_stop') {
          started = true
          yield { type: 'message_stop' }
          return
        }
      }
      throw new ApiError('interrupted', '')
    } catch (error) {
      if (started || signal.aborted || attempt >= RETRY_LIMIT) {
        throw error
      }
      if (!(error instanceof ApiError) || !isRetryableApiError(error)) {
        throw error
      }
      await waitRetry(attempt, signal)
    }
  }
}
