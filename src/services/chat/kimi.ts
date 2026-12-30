import type {
  KimiChatRequest,
  KimiFunctionTool,
  KimiMessage,
  KimiToolCall,
  KimiUserPart,
} from '../api/kimi.js'
import { KIMI_MAX_OUTPUT_TOKENS } from '../api/kimi.js'
import type { ChatModel, KimiModel } from '../api/types.js'
import type { ReasoningEffort } from '../api/zhipu.js'
import { getContextRounds, getReplyText } from './reply.js'
import { toToolResultText } from './tools.js'
import type { AssistantMessage, FileAttachment, Message, ReplyBlock, UserMessage } from './types.js'
import { getReplyReasoning } from './zhipu.js'

/**
 * Kimi（OpenAI 兼容接口）的请求消息构造：
 * - 附件：图片由 store 预解析成 base64 data URI（images 传入），文档类由 file-extract 抽取成
 *   parsedText 拼进提问，纯文本按本地读取；服务端不接受公网图片 URL；
 * - 保留式思考始终开启：历史回答回传完整思考（reasoning_content）与工具调用；
 * - 续写：末尾 assistant 消息带 partial: true，模型从该内容之后继续生成；
 *   正文为空、只有思考时同样带 partial 前缀，模型从已有的思考接着想。
 */

/** 文本附件段落：解析文本缺失（图片或抽取失败）时为空 */
const textSection = (file: FileAttachment) => (file.parsedText ? `[${file.name}]\n${file.parsedText}` : '')

/** 用户消息：图片块在前，文本段落与提问拼成一段文本（没有图片时 content 用纯字符串） */
const toUserMessage = (
  user: UserMessage,
  images?: ReadonlyMap<string, string>
): KimiMessage | null => {
  const parts: KimiUserPart[] = []
  for (const file of user.files) {
    const url = images?.get(file.id)
    if (url) {
      parts.push({ type: 'image_url', image_url: { url } })
    }
  }
  const sections = user.files.map(textSection).filter((text) => text !== '')
  if (user.content) {
    sections.push(user.content)
  }
  const text = sections.join('\n\n')
  if (!text && parts.length === 0) {
    return null
  }
  if (parts.length === 0) {
    return { role: 'user', content: text }
  }
  return {
    role: 'user',
    content: [...parts, ...(text ? [{ type: 'text' as const, text }] : [])],
  }
}

/**
 * 历史回答：正文 + 完整思考（reasoning_content，保留式思考要求原样回传）。
 * 没有正文的轮次不进上下文（与智谱的规则一致）。
 */
const toAssistantMessage = (reply: AssistantMessage): KimiMessage | null => {
  const content = getReplyText(reply)
  if (!content) {
    return null
  }
  const reasoning = getReplyReasoning(reply)
  return {
    role: 'assistant',
    content,
    ...(reasoning ? { reasoning_content: reasoning } : {}),
  }
}

/**
 * 续写前缀：末尾 assistant 消息（正文 + 本轮完整思考）带 partial: true。
 * 只有思考、还没有正文时也照样回传（content 为空串），实测模型会从这段思考接着想；
 * 正文与思考都为空时返回 null，避免发出空的前缀。
 */
const toAssistantPrefixMessage = (reply: AssistantMessage): KimiMessage | null => {
  const content = getReplyText(reply)
  const reasoning = getReplyReasoning(reply)
  if (!content.trim() && !reasoning.trim()) {
    return null
  }
  return {
    role: 'assistant',
    content,
    partial: true,
    ...(reasoning ? { reasoning_content: reasoning } : {}),
  }
}

/**
 * 把会话转成 Kimi 请求消息：只保留成对的「提问 + 有回答的回复」，最后接上本轮提问；
 * 续写时末尾带上本轮已有回答作为 partial 前缀，模型接着原来的思路继续。
 */
export const toKimiMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  images?: ReadonlyMap<string, string>
): KimiMessage[] => {
  const messages: KimiMessage[] = []
  for (const [user, reply] of getContextRounds(history)) {
    const userMessage = toUserMessage(user, images)
    const assistantMessage = toAssistantMessage(reply)
    if (userMessage && assistantMessage) {
      messages.push(userMessage, assistantMessage)
    }
  }
  const current = toUserMessage(question, images)
  if (current) {
    messages.push(current)
  }
  if (prefix?.prefix) {
    const assistant = toAssistantPrefixMessage(prefix)
    if (assistant) {
      messages.push(assistant)
    }
  }
  return messages
}

/**
 * 把本轮已经完成的客户端工具往返拼成 Kimi 消息：
 * assistant（思考 + 正文 + tool_calls）→ tool（每个调用一条结果）→ …；
 * 末尾尚未产生结果的 assistant 内容默认不发送，交回模型继续生成；
 * 续写含工具往返的回答时传 trailing，把末尾已生成的正文 / 思考作为 partial 前缀发出。
 */
export const appendKimiToolMessages = (
  messages: KimiMessage[],
  blocks: ReplyBlock[],
  /** 续写：末尾已生成的正文 / 思考作为 partial 前缀一并发出 */
  trailing = false
) => {
  let content = ''
  let reasoning = ''
  let toolCalls: KimiToolCall[] = []
  /** 落盘已累积的 assistant 消息；只有思考、没有正文与工具调用时默认不落盘 */
  const flushAssistant = (reasoningOnly = false, partial = false) => {
    if (content || toolCalls.length > 0 || (reasoningOnly && reasoning.trim())) {
      messages.push({
        role: 'assistant',
        content,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        ...(partial ? { partial: true } : {}),
      })
    }
    content = ''
    reasoning = ''
    toolCalls = []
  }
  for (const block of blocks) {
    if (block.type === 'text') {
      if (!block.isTemplate) {
        content += block.text
      }
      continue
    }
    if (block.type === 'thinking') {
      reasoning += block.thinking
      continue
    }
    if (block.type === 'tool_use') {
      toolCalls.push({
        id: block.id,
        type: 'function',
        function: { name: block.name, arguments: JSON.stringify(block.input) },
      })
    } else if (block.type === 'tool_result') {
      flushAssistant()
      messages.push({
        role: 'tool',
        tool_call_id: block.tool_use_id,
        content: toToolResultText(block),
      })
    }
  }
  // 续写：末尾已生成的正文 / 思考作为 partial 前缀，模型从这段内容接着写
  if (trailing) {
    flushAssistant(true, true)
  }
}

/** 校验 / 修改回答线程的纯文本消息（与 store.ts 的 PlainMessage 同形） */
export type KimiTranscriptMessage = {
  role: 'user' | 'assistant'
  content: string
  /** 生成该 assistant 消息的模型；只有回传给同一个模型时才回传思考 */
  model?: ChatModel
  /** 该条 assistant 消息的完整思考（按块顺序拼接） */
  reasoning?: string
}

/**
 * 把纯文本对话转成 Kimi 请求消息：与普通回答的保留式思考一致，
 * 同一个模型自己此前的 assistant 消息带上完整思考（reasoning_content）；
 * 其他模型的回答与校验意见没有可回传的思考，不带 reasoning_content。
 */
export const toKimiTranscript = (
  transcript: KimiTranscriptMessage[],
  model: ChatModel
): KimiMessage[] =>
  transcript.map((message): KimiMessage => {
    if (message.role === 'user') {
      return { role: 'user', content: message.content }
    }
    const reasoning = message.model === model ? message.reasoning : undefined
    return {
      role: 'assistant',
      content: message.content,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
    }
  })

/** Kimi 的单次输出上限：思考与正文共用，服务端最大 1,048,576 */
export const clampKimiMaxTokens = (maxTokens: number) =>
  Math.max(1, Math.min(Math.round(maxTokens), KIMI_MAX_OUTPUT_TOKENS))

/**
 * 组装 Kimi 请求：
 * - K3 系列（K3.1 Pro / K3.2 Flash）始终思考、保留式思考始终开启：不传 thinking，采样参数固定也不传 temperature；
 * - 推理强度用顶层 reasoning_effort（应用提供 max / high，默认 max，Kimi K3 系列均支持）；
 * - max_tokens 已弃用，统一用 max_completion_tokens（思考与正文共用）；
 * - 客户端工具（web_search / fetch）声明后由应用执行，以 role: tool 回传结果；
 * - 用量在最后一个数据块（choices 为空数组）的顶层 usage 里，需开启 include_usage。
 */
export const createKimiRequest = ({
  model,
  system,
  messages,
  reasoningEffort,
  maxTokens,
  tools,
}: {
  model: KimiModel
  system: string
  messages: KimiMessage[]
  reasoningEffort: ReasoningEffort
  maxTokens: number
  /** 客户端搜索 / 抓取工具；未开启智能搜索或达到调用轮数上限时不传 */
  tools?: KimiFunctionTool[]
}): KimiChatRequest => ({
  model,
  messages: system.trim() ? [{ role: 'system', content: system }, ...messages] : messages,
  stream: true,
  reasoning_effort: reasoningEffort,
  max_completion_tokens: clampKimiMaxTokens(maxTokens),
  tools,
  stream_options: { include_usage: true },
})
