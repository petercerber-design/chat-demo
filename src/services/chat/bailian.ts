import type {
  BailianAssistantBlock,
  BailianChatRequest,
  BailianMediaBlock,
  BailianMessage,
  BailianUserBlock,
} from '../api/bailian.js'
import type { BailianModel, ChatModel, ClientToolDefinition, TextBlockParam } from '../api/types.js'
import type { ReasoningEffort } from '../api/zhipu.js'
import { getContextRounds } from './reply.js'
import { MODEL_INFO } from './tokens.js'
import { toToolResultText } from './tools.js'
import type { AssistantMessage, FileAttachment, Message, ReplyBlock, UserMessage } from './types.js'

/**
 * 百炼 Anthropic 兼容请求的消息构造：
 * - 附件：图片与 PDF 由 store 预解析成 base64 内联块（params 传入），其余附件按解析文本拼进提问；
 * - 历史回答回传完整思考与签名（保留式思考）：signature 在未开启思维链摘要时为空串，
 *   实测空签名也能被服务端接受；当前请求关闭思考时不回传思考块；
 * - 续写前缀：末尾 assistant 即 Anthropic 的 prefill，只返回续写部分。
 */

/** PDF 附件按扩展名识别（图片由 isImage 标记） */
export const isPdfAttachment = (file: FileAttachment) => /\.pdf$/i.test(file.name)

/** 需要以 base64 内联进请求的附件：图片与 PDF */
export const needsBailianMedia = (file: FileAttachment) => file.isImage || isPdfAttachment(file)

/** 文本附件的段落：解析文本缺失（图片 / PDF 或尚未解析）时为空 */
const textSection = (file: FileAttachment) =>
  file.parsedText ? `[${file.name}]\n${file.parsedText}` : ''

/** 用户消息：图片 / PDF 内联块在前，文本段落与提问拼成一段文本 */
const toUserMessage = (
  user: UserMessage,
  media?: ReadonlyMap<string, BailianMediaBlock>
): BailianMessage | null => {
  const blocks: BailianUserBlock[] = []
  const sections: string[] = []
  for (const file of user.files) {
    const block = media?.get(file.id)
    if (block) {
      blocks.push(block)
      continue
    }
    const section = textSection(file)
    if (section) {
      sections.push(section)
    }
  }
  if (user.content) {
    sections.push(user.content)
  }
  const text = sections.join('\n\n')
  if (!text && blocks.length === 0) {
    return null
  }
  if (blocks.length === 0) {
    return { role: 'user', content: text }
  }
  return {
    role: 'user',
    content: [...blocks, ...(text ? [{ type: 'text' as const, text }] : [])],
  }
}

/**
 * 回答内容块：只保留思考（开启思考时，带签名原样回传）与正文（跳过服务端模板提示）。
 * 客户端工具调用与结果由 appendBailianToolMessages 处理，历史轮的服务端工具块不回传。
 */
const toAssistantContent = (blocks: ReplyBlock[], thinking: boolean): BailianAssistantBlock[] => {
  const content: BailianAssistantBlock[] = []
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    if (block.type === 'text') {
      if (block.isTemplate) {
        text = null
        continue
      }
      if (text) {
        text.text += block.text
      } else {
        text = { type: 'text', text: block.text }
        content.push(text)
      }
      continue
    }
    text = null
    if (thinking && block.type === 'thinking' && block.thinking.trim()) {
      content.push({ type: 'thinking', thinking: block.thinking, signature: block.signature ?? '' })
    }
  }
  return content.filter((block) => block.type !== 'text' || block.text !== '')
}

/** 历史回答：只保留有内容（正文或思考）的轮次 */
const toAssistantMessage = (reply: AssistantMessage, thinking: boolean): BailianMessage | null => {
  const content = toAssistantContent(reply.blocks, thinking)
  return content.length > 0 ? { role: 'assistant', content } : null
}

/**
 * 续写前缀：末尾 assistant 消息（正文 + 本轮思考与签名）。
 * 正文与思考都为空时返回 null，避免发出空的 prefill。
 */
const toAssistantPrefix = (reply: AssistantMessage, thinking: boolean): BailianMessage | null => {
  const content = toAssistantContent(reply.blocks, thinking)
  const usable = content.some(
    (block) =>
      (block.type === 'text' && block.text.trim()) ||
      (block.type === 'thinking' && block.thinking.trim())
  )
  return usable ? { role: 'assistant', content } : null
}

/**
 * 把会话转成百炼请求消息：只保留成对的「提问 + 有回答的回复」，最后接上本轮提问；
 * 续写时末尾带上本轮已有回答作为 assistant 前缀（Anthropic prefill，模型接着原思路继续）。
 */
export const toBailianMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  media?: ReadonlyMap<string, BailianMediaBlock>
): BailianMessage[] => {
  const messages: BailianMessage[] = []
  for (const [user, reply] of getContextRounds(history)) {
    const userMessage = toUserMessage(user, media)
    const assistantMessage = toAssistantMessage(reply, thinking)
    if (userMessage && assistantMessage) {
      messages.push(userMessage, assistantMessage)
    }
  }
  const current = toUserMessage(question, media)
  if (current) {
    messages.push(current)
  }
  if (prefix?.prefix) {
    const assistant = toAssistantPrefix(prefix, thinking)
    if (assistant) {
      messages.push(assistant)
    }
  }
  return messages
}

/**
 * 把本轮已完成的客户端工具往返拼进请求：
 * assistant（思考 / 正文 / tool_use）→ user（tool_result）→ …；
 * 末尾尚未产生结果的 assistant 内容默认不发送，交回模型继续生成；
 * 续写含工具往返的回答时传 trailing，把末尾已生成的正文 / 思考作为 assistant 前缀发出。
 * 同一条 assistant 消息里的并行工具调用，结果全部放在紧随其后的同一条 user 消息里。
 */
export const appendBailianToolMessages = (
  messages: BailianMessage[],
  blocks: ReplyBlock[],
  thinking: boolean,
  /** 续写：末尾已生成的正文 / 思考作为 assistant 前缀一并发出 */
  trailing = false
) => {
  let assistant: BailianAssistantBlock[] = []
  let text: TextBlockParam | null = null
  let toolResults: BailianUserBlock[] | null = null
  /** 落盘已累积的 assistant 消息，返回是否真的新增了一条 */
  const flushAssistant = () => {
    text = null
    if (assistant.length === 0) {
      return false
    }
    messages.push({ role: 'assistant', content: assistant })
    assistant = []
    return true
  }
  const pushText = (value: string) => {
    if (!value) {
      return
    }
    if (text) {
      text.text += value
      return
    }
    text = { type: 'text', text: value }
    assistant.push(text)
  }
  for (const block of blocks) {
    if (block.type === 'text') {
      if (block.isTemplate) {
        text = null
      } else {
        pushText(block.text)
      }
      continue
    }
    text = null
    if (block.type === 'thinking') {
      if (thinking && block.thinking.trim()) {
        assistant.push({
          type: 'thinking',
          thinking: block.thinking,
          signature: block.signature ?? '',
        })
      }
    } else if (block.type === 'tool_use') {
      assistant.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
    } else if (block.type === 'tool_result') {
      // 同一条 assistant 消息的多个结果属于同一条 user 消息：只有中途真的产生了新的
      // assistant 内容（另一个工具往返轮次）才另起一条。
      if (flushAssistant()) {
        toolResults = null
      }
      const result: BailianUserBlock = {
        type: 'tool_result',
        tool_use_id: block.tool_use_id,
        content: toToolResultText(block),
        ...(block.isError ? { is_error: true } : {}),
      }
      if (toolResults) {
        toolResults.push(result)
      } else {
        toolResults = [result]
        messages.push({ role: 'user', content: toolResults })
      }
    }
  }
  // 续写：末尾的正文 / 思考作为 assistant 前缀，模型从这段内容接着写。
  if (trailing) {
    flushAssistant()
  }
}

/** 校验 / 修改回答线程的纯文本消息（与 store.ts 的 PlainMessage 同形） */
export type BailianTranscriptMessage = {
  role: 'user' | 'assistant'
  content: string
  /** 生成该 assistant 消息的模型；只有回传给同一个模型时才回传思考 */
  model?: ChatModel
  /** 该条 assistant 消息的完整思考（按块顺序拼接） */
  reasoning?: string
}

/**
 * 把纯文本对话转成百炼请求消息：与普通回答的保留式思考一致，
 * 同一个模型自己此前的 assistant 消息带上完整思考（signature 为空串，未开启思维链加密）；
 * 其他模型的回答与校验意见不带思考块。
 */
export const toBailianTranscript = (
  transcript: BailianTranscriptMessage[],
  model: ChatModel
): BailianMessage[] =>
  transcript.map((message): BailianMessage => {
    if (message.role === 'user') {
      return { role: 'user', content: message.content }
    }
    const reasoning = message.model === model ? message.reasoning : undefined
    return {
      role: 'assistant',
      content: [
        ...(reasoning && reasoning.trim()
          ? [{ type: 'thinking' as const, thinking: reasoning, signature: '' }]
          : []),
        { type: 'text' as const, text: message.content },
      ],
    }
  })

/**
 * 百炼模型的单次输出上限：qwen4-max 思考模式 262,144，其余 131,072。
 * 服务端不会拒绝超过上限的 max_tokens，必须在客户端按模型夹取。
 */
export const clampBailianMaxTokens = (
  model: BailianModel,
  maxTokens: number,
  thinking: boolean
) => {
  const info = MODEL_INFO[model]
  const cap =
    thinking && info.maxThinkingOutputTokens ? info.maxThinkingOutputTokens : info.maxOutputTokens
  return Math.max(1, Math.min(Math.round(maxTokens), cap))
}

/**
 * 组装百炼 Anthropic 兼容请求：
 * - thinking 开关显式传入（三个模型默认开启思考）；力度用 output_config.effort
 *   （max→xhigh，high→high），不再传已标记废弃的 thinking.budget_tokens；
 * - 思考模式不传 temperature（用模型默认采样），非思考模式传设置里的温度；
 * - 客户端工具（web_search / fetch）声明后由应用执行，以 tool_result 回传结果。
 */
export const createBailianRequest = ({
  model,
  system,
  messages,
  thinking,
  reasoningEffort,
  maxTokens,
  temperature,
  tools,
}: {
  model: BailianModel
  system: string
  messages: BailianMessage[]
  thinking: boolean
  reasoningEffort: ReasoningEffort
  maxTokens: number
  temperature: number
  /** 客户端搜索 / 抓取工具；未开启智能搜索时只声明 fetch */
  tools?: ClientToolDefinition[]
}): BailianChatRequest => ({
  model,
  max_tokens: clampBailianMaxTokens(model, maxTokens, thinking),
  ...(system.trim() ? { system: [{ type: 'text' as const, text: system }] } : {}),
  messages,
  thinking: thinking ? { type: 'enabled' } : { type: 'disabled' },
  ...(thinking
    ? { output_config: { effort: reasoningEffort === 'max' ? 'xhigh' : 'high' } }
    : { temperature }),
  ...(tools && tools.length > 0 ? { tools } : {}),
  stream: true,
})
