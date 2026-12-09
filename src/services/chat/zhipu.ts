import type { ZhipuModel } from '../api/types.js'
import {
  ZHIPU_MAX_OUTPUT_TOKENS,
  type ReasoningEffort,
  type ZhipuChatRequest,
  type ZhipuFunctionTool,
  type ZhipuMessage,
  type ZhipuToolCall,
} from '../api/zhipu.js'
import { getContextRounds, getReplyText } from './reply.js'
import { toToolResultText } from './tools.js'
import type {
  AssistantMessage,
  FileAttachment,
  Message,
  ReplyBlock,
  UserMessage,
  WebFetchPage,
} from './types.js'

/** 文件解析结果拼成一段文本；未解析成功的附件（本地无原件）不进入请求。 */
const fileSection = (file: FileAttachment) =>
  file.parsedText === undefined ? '' : `[${file.name}]\n${file.parsedText}`

/** 旧会话中由智谱阅读接口预读取的网页正文拼成一段文本，随历史消息保留 */
const webFetchSection = (page: WebFetchPage) =>
  `[网页：${page.title}] ${page.url}\n${page.content}`

/**
 * 智谱 GLM 模型只接收文本：附件解析文本与 web_fetch 网页正文作为提问的一部分放在正文之前，
 * 与 DeepSeek 用 file_id 引用附件的请求结构完全不同。
 */
const toUserMessage = (user: UserMessage): ZhipuMessage | null => {
  const sections = [
    ...user.files.map(fileSection).filter((text) => text !== ''),
    ...(user.webFetches ?? []).map(webFetchSection),
  ]
  if (user.content) {
    sections.push(user.content)
  }
  return sections.length > 0 ? { role: 'user', content: sections.join('\n\n') } : null
}

/** 历史回答只回传正文；思考与工具块不属于 OpenAI 兼容格式的上下文。 */
const toAssistantMessage = (reply: AssistantMessage): ZhipuMessage | null => {
  const content = getReplyText(reply)
  return content ? { role: 'assistant', content } : null
}

/**
 * 把会话转成 OpenAI 兼容的 messages：系统提示词由调用方单独传入，
 * 这里只保留成对的「提问 + 有回答的回复」，最后接上本轮提问。
 * 续写时末尾带上本轮已有回答作为 assistant 前缀。
 */
export const toZhipuMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage
): ZhipuMessage[] => {
  const messages: ZhipuMessage[] = []
  for (const [user, reply] of getContextRounds(history)) {
    const userMessage = toUserMessage(user)
    const assistantMessage = toAssistantMessage(reply)
    if (userMessage && assistantMessage) {
      messages.push(userMessage, assistantMessage)
    }
  }
  const current = toUserMessage(question)
  if (current) {
    messages.push(current)
  }
  if (prefix?.prefix) {
    const assistant = toAssistantMessage(prefix)
    if (assistant) {
      messages.push(assistant)
    }
  }
  return messages
}

/**
 * 把本轮已经完成的客户端工具往返拼成 OpenAI 兼容消息：
 * assistant（正文 + tool_calls）→ tool（每个调用的结果一条）→ …；
 * 末尾尚未产生结果的 assistant 内容不发送，交回模型继续生成。
 */
export const appendZhipuToolMessages = (messages: ZhipuMessage[], blocks: ReplyBlock[]) => {
  let content = ''
  let toolCalls: ZhipuToolCall[] = []
  const flushAssistant = () => {
    if (content || toolCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content,
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
      })
    }
    content = ''
    toolCalls = []
  }
  for (const block of blocks) {
    if (block.type === 'text') {
      if (!block.isTemplate) {
        content += block.text
      }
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
}

/**
 * 组装智谱 OpenAI 兼容请求：
 * GLM-5.4 / GLM-5.3 / GLM-5.3-Flash / GLM-5.3-FlashX 强制开启思考（thinking.type 只能传 enabled），
 * 推理程度由 reasoning_effort 控制；
 * 智能搜索改为客户端工具调用（DeepSeek Search / Fetch API），工具定义由调用方传入。
 */
export const createZhipuRequest = ({
  model,
  system,
  messages,
  temperature,
  reasoningEffort,
  maxTokens,
  tools,
}: {
  model: ZhipuModel
  system: string
  messages: ZhipuMessage[]
  temperature: number
  reasoningEffort: ReasoningEffort
  maxTokens: number
  /** 客户端搜索 / 抓取工具；未开启智能搜索或达到调用轮数上限时不传 */
  tools?: ZhipuFunctionTool[]
}): ZhipuChatRequest => ({
  model,
  messages: system.trim() ? [{ role: 'system', content: system }, ...messages] : messages,
  stream: true,
  thinking: { type: 'enabled' },
  reasoning_effort: reasoningEffort,
  temperature,
  max_tokens: Math.min(maxTokens, ZHIPU_MAX_OUTPUT_TOKENS),
  tools,
  stream_options: { chunk_include_usage: true },
})
