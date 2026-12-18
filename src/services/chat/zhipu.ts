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

/**
 * 一条回答里模型生成的完整思考：按块顺序拼接，不裁剪、不改写。
 * 保留式思考要求 reasoning_content 与模型原始生成序列完全一致，
 * 缺失、裁剪、改写或重排都会降低效果并影响缓存命中。
 * 校验 / 修改回答的线程里，同一个模型自己此前的回答也按同样方式回传思考。
 */
export const getReplyReasoning = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'thinking' ? block.thinking : '')).join('')

/**
 * 历史回答回传正文与完整思考（reasoning_content）；工具块不属于普通 assistant 消息。
 * 没有正文的轮次不进上下文。
 */
const toAssistantMessage = (reply: AssistantMessage): ZhipuMessage | null => {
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
 * 续写前缀：与 DeepSeek 的前缀续写一致，把本轮已有的正文与完整思考作为末尾的
 * assistant 消息回传，模型从自己的推理处接着往下写，而不是从头重新思考。
 * 只有思考、还没有正文时也照样回传（content 为空串），让模型接着想；
 * 正文与思考都为空时返回 null，避免发出空的 Prefill。
 */
const toAssistantPrefixMessage = (reply: AssistantMessage): ZhipuMessage | null => {
  const content = getReplyText(reply)
  const reasoning = getReplyReasoning(reply)
  if (!content.trim() && !reasoning.trim()) {
    return null
  }
  return {
    role: 'assistant',
    content,
    ...(reasoning ? { reasoning_content: reasoning } : {}),
  }
}

/**
 * 把会话转成 OpenAI 兼容的 messages：系统提示词由调用方单独传入，
 * 这里只保留成对的「提问 + 有回答的回复」，最后接上本轮提问。
 * 历史回答带上完整思考（保留式思考需要跨轮透传 reasoning_content）。
 * 续写时末尾带上本轮已有回答（思考 + 正文）作为 assistant 前缀，模型接着原思路继续；
 * 只有思考、还没有正文时也带上前缀，让模型接着思考。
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
    const assistant = toAssistantPrefixMessage(prefix)
    if (assistant) {
      messages.push(assistant)
    }
  }
  return messages
}

/**
 * 把本轮已经完成的客户端工具往返拼成 OpenAI 兼容消息：
 * assistant（思考 + 正文 + tool_calls）→ tool（每个调用的结果一条）→ …；
 * 思考按生成顺序拼进同一条 assistant 的 reasoning_content（交错式思考要求原样回传）。
 * 末尾尚未产生结果的 assistant 内容默认不发送，交回模型继续生成；
 * 续写含工具往返的回答时传 trailing，把末尾已生成的正文 / 思考作为 assistant 前缀发出。
 */
export const appendZhipuToolMessages = (
  messages: ZhipuMessage[],
  blocks: ReplyBlock[],
  /** 续写：末尾已生成的正文 / 思考作为 assistant 前缀一并发出 */
  trailing = false
) => {
  let content = ''
  let reasoning = ''
  let toolCalls: ZhipuToolCall[] = []
  /** 落盘已累积的 assistant 消息；只有思考、没有正文与工具调用时默认不落盘 */
  const flushAssistant = (reasoningOnly = false) => {
    if (content || toolCalls.length > 0 || (reasoningOnly && reasoning.trim())) {
      messages.push({
        role: 'assistant',
        content,
        ...(reasoning ? { reasoning_content: reasoning } : {}),
        ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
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
  // 续写：末尾已生成的正文 / 思考作为 assistant 前缀，模型从这段内容接着写。
  if (trailing) {
    flushAssistant(true)
  }
}

/**
 * 组装智谱 OpenAI 兼容请求：
 * 智谱 GLM 模型强制开启思考（thinking.type 只能传 enabled），
 * 推理程度由 reasoning_effort 控制；
 * clear_thinking 固定为 false（保留式思考）：服务端保留历史轮次的 reasoning_content，
 * 配合 toZhipuMessages 回传的完整思考，续写时模型接着原来的推理继续，而不是从头重新思考；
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
  // GLM-5.4 及以上默认 false，GLM-5.3 / GLM-5.3-Flash 等旧模型默认 true，必须显式关闭清除。
  thinking: { type: 'enabled', clear_thinking: false },
  reasoning_effort: reasoningEffort,
  temperature,
  max_tokens: Math.min(maxTokens, ZHIPU_MAX_OUTPUT_TOKENS),
  tools,
  stream_options: { chunk_include_usage: true },
})
