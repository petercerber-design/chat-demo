import type {
  AssistantBlockParam,
  ChatModel,
  FileBlockParam,
  MessageParam,
  MessageStreamEvent,
  OutputBlockStart,
  TextBlockParam,
  ToolResultBlockParam,
} from '../api/types.js'
import type {
  AssistantMessage,
  ClientToolUsePart,
  FileAttachment,
  Message,
  ReplyBlock,
  ReplyStatus,
  UserMessage,
} from './types.js'
import { getModelInfo, isOutputTruncated } from './tokens.js'
import { toToolResultText } from './tools.js'

/**
 * 文件按 Files API 的 file_id（附件的 serverId）引用：图片用 image 块，其余用 document 块。
 * 发送前 streamReply 会先补齐 serverId；仍为 null 的是本地没有原件的附件，不进入请求。
 */
const toFileBlocks = (files: FileAttachment[]): FileBlockParam[] =>
  files.flatMap(({ serverId, isImage }) =>
    serverId
      ? [
          {
            type: isImage ? 'image' : 'document',
            source: { type: 'file', file_id: serverId },
          },
        ]
      : []
  )

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

/** 工具调用参数只取应用认识的字段，其余丢弃 */
const toToolInput = (value: unknown) => {
  const record = isRecord(value) ? value : {}
  return {
    ...(typeof record.query === 'string' ? { query: record.query } : {}),
    ...(typeof record.url === 'string' ? { url: record.url } : {}),
  }
}

const toReplyBlock = (block: OutputBlockStart, now: number): ReplyBlock | null => {
  switch (block.type) {
    case 'text':
      return { type: 'text', text: block.text, citations: block.citations ?? [] }
    case 'thinking':
      return {
        type: 'thinking',
        thinking: block.thinking,
        signature: block.signature,
        startedAt: now,
      }
    case 'server_tool_use':
    case 'web_search_tool_result':
    case 'web_fetch_tool_result':
      return block
    case 'tool_use':
      return { type: 'tool_use', id: block.id, name: block.name, input: toToolInput(block.input) }
    default:
      return null
  }
}

const updateBlock = (
  reply: AssistantMessage,
  index: number,
  update: (block: ReplyBlock) => ReplyBlock
): AssistantMessage => {
  const block = reply.blocks[index]
  if (!block) {
    return reply
  }
  const blocks = [...reply.blocks]
  blocks[index] = update(block)
  return { ...reply, blocks }
}

/**
 * 把一个流式事件合并进回复：只追加可识别的内容块，用本次请求的临时索引映射处理增量。
 * 跳过的块不占位；续写直接追加到已有内容之后，message_delta 更新结束原因与累计用量。
 */
export const applyEvent = (
  reply: AssistantMessage,
  event: MessageStreamEvent,
  now: number,
  blockIndexes: Map<number, number>
): AssistantMessage => {
  const next: AssistantMessage =
    reply.status === 'streaming' ? reply : { ...reply, status: 'streaming' }
  switch (event.type) {
    case 'message_start':
      return { ...next, usage: event.message.usage ?? next.usage }
    case 'content_block_start': {
      blockIndexes.delete(event.index)
      const block = toReplyBlock(event.content_block, now)
      if (!block) {
        // 未识别的块不保存；未完成的工具往返也不能作为续写前缀。
        return event.content_block.type === 'tool_use' ? { ...next, prefix: false } : next
      }
      blockIndexes.set(event.index, next.blocks.length)
      return {
        ...next,
        // 含客户端工具往返的回答不能简单拼前缀；续写时改为重发整条往返。
        prefix: block.type === 'tool_use' ? false : next.prefix,
        blocks: [...next.blocks, block],
      }
    }
    case 'content_block_delta': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      const { delta } = event
      return updateBlock(next, index, (block) => {
        if (block.type === 'text' && delta.type === 'text_delta') {
          return { ...block, text: block.text + delta.text }
        }
        if (block.type === 'thinking' && delta.type === 'thinking_delta') {
          return { ...block, thinking: block.thinking + delta.thinking }
        }
        if (block.type === 'thinking' && delta.type === 'signature_delta') {
          return { ...block, signature: (block.signature ?? '') + delta.signature }
        }
        if (block.type === 'text' && delta.type === 'citations_delta') {
          return { ...block, citations: [...(block.citations ?? []), delta.citation] }
        }
        if (block.type === 'tool_use' && delta.type === 'input_json_delta') {
          return { ...block, partialJson: (block.partialJson ?? '') + delta.partial_json }
        }
        return block
      })
    }
    case 'content_block_stop': {
      const index = blockIndexes.get(event.index)
      if (index === undefined) {
        return next
      }
      blockIndexes.delete(event.index)
      return updateBlock(next, index, (block) => {
        if (
          block.type === 'thinking' &&
          block.startedAt !== undefined &&
          block.endedAt === undefined
        ) {
          return { ...block, endedAt: now }
        }
        if (block.type === 'tool_use' && block.partialJson !== undefined) {
          // 参数 JSON 拼完后解析；不完整时保留空参数，执行阶段会返回失败结果。
          let input = block.input
          try {
            input = toToolInput(JSON.parse(block.partialJson))
          } catch {
            input = {}
          }
          return { type: 'tool_use', id: block.id, name: block.name, input }
        }
        return block
      })
    }
    case 'message_delta':
      return {
        ...next,
        stopReason: event.delta.stop_reason,
        stopDetails: event.delta.stop_details,
        usage: event.usage ?? next.usage,
        // 百炼 PDF 解析页数：每次请求结束累加（工具往返与续写各自计一次）
        ...(event.pdfPages ? { pdfPages: (next.pdfPages ?? 0) + event.pdfPages } : {}),
      }
    default:
      return next
  }
}

/**
 * 回复结束：未结束的思考块以当前时间收尾。
 * 安全拒绝（stop_reason: refusal）时已下发的思考与正文不能撤回，按协议要求由客户端丢弃，只保留工具块。
 */
export const settleReply = (
  reply: AssistantMessage,
  status: Extract<ReplyStatus, 'done' | 'stopped' | 'error'>,
  now: number,
  error?: AssistantMessage['error']
): AssistantMessage => ({
  ...reply,
  status,
  error,
  blocks: reply.blocks.flatMap((block): ReplyBlock[] => {
    if (reply.stopReason === 'refusal' && (block.type === 'thinking' || block.type === 'text')) {
      return []
    }
    return block.type === 'thinking' && block.startedAt !== undefined && block.endedAt === undefined
      ? [{ ...block, endedAt: now }]
      : [block]
  }),
})

/** 回复里所有文本块拼起来，用于复制与判断是否有回答 */
export const getReplyText = (reply: AssistantMessage) =>
  reply.blocks.map((block) => (block.type === 'text' ? block.text : '')).join('')

/**
 * 一条回复已生成的内容长度：正文与思考都算。
 * 自动续写用它判断本次请求有没有产生新内容——思考被截断时还没有正文，
 * 只看正文会误判成「没有进展」，从而不自动续写。
 */
export const getReplyGeneratedLength = (reply: AssistantMessage) =>
  reply.blocks.reduce(
    (total, block) =>
      block.type === 'text'
        ? total + block.text.length
        : block.type === 'thinking'
          ? total + block.thinking.length
          : total,
    0
  )

/**
 * 只有正常达到输出上限或被停止的回复可续写，报错回复不能续写。
 * 末条限制由调用方判断，安全拒绝不能续写。
 * 本轮含服务端工具调用或结果（含 READ_LINK 和孤立结果块）的回复不能续写——
 * 这类块无法重新发给服务端；客户端工具往返（tool_use / tool_result）可以续写，
 * 续写时重发整条往返，再把末尾已生成的内容作为前缀。
 * 还有没拿到结果的工具调用时不能续写：请求里无法组成完整的工具往返。
 * 服务端模板提示不能作为续写前缀。
 */
export const canContinueReply = (reply: AssistantMessage): boolean => {
  if (
    reply.stopReason === 'refusal' ||
    reply.stopReason === 'tool_use' ||
    reply.blocks.some(
      (block) =>
        block.type === 'server_tool_use' ||
        block.type === 'web_search_tool_result' ||
        block.type === 'web_fetch_tool_result' ||
        (block.type === 'text' && block.isTemplate)
    ) ||
    getPendingToolUses(reply.blocks).length > 0
  ) {
    return false
  }
  return (
    reply.status === 'stopped' || (reply.status === 'done' && reply.stopReason === 'max_tokens')
  )
}

/**
 * 一条回复的最终正文：最后一个工具块之后的文本块拼接（工具调用前的说明文字不算回答）。
 * 与 buildReplyView 的 answer 不同，这里不会因为中间插入思考块而丢掉前半段——
 * 续写产生的多段正文、以及思考与正文交错的情况都能完整取到。
 */
export const getReplyAnswerText = (blocks: ReplyBlock[]) => {
  const lastTool = blocks.reduce(
    (last, block, index) =>
      block.type === 'tool_use' || block.type === 'tool_result' ? index : last,
    -1
  )
  return blocks
    .slice(lastTool + 1)
    .map((block) => (block.type === 'text' && !block.isTemplate ? block.text : ''))
    .join('')
}

/**
 * 停滞判定阈值：一次续写带来的新内容（字符）少于该值视为停滞。
 * 按单次请求的输出上限缩放，上限很小时不会把正常续写误判成停滞。
 */
const minContinueGain = (maxTokens: number) => Math.max(1, Math.min(16, Math.floor(maxTokens / 8)))

/** 自动续写的轮数上限，避免输出上限设得很小时无休止地请求 */
const AUTO_CONTINUE_MAX_ROUNDS = 16

/**
 * 自动续写的轮数：每次续写都是独立请求，输出上限按请求重新计算，
 * 真正会先耗尽的是上下文窗口（已生成的内容与下一次输出都要放得下），
 * 所以按「上下文窗口 ÷ 单次输出上限」换算（1M 上下文、65536 输出 → 16 轮），
 * 再夹到 16 轮以内，保证输出上限很小时也能在有限次数内收尾。
 */
export const getAutoContinueRounds = (
  model: ChatModel | null | undefined,
  maxTokens: number
): number =>
  Math.min(
    AUTO_CONTINUE_MAX_ROUNDS,
    Math.max(1, Math.ceil(getModelInfo(model).contextWindow / Math.max(1, maxTokens)))
  )

/**
 * 最后一次自动续写前追加的催促说明：
 * 模型反复思考 / 续写却不给结论时，要求它停下来，直接把已有的结论与推理过程总结成最终回答。
 */
export const FINAL_CONTINUE_INSTRUCTION = `Stop now. The output budget for this answer is used up, so do not keep reasoning, do not search, and do not call any tool.

Write the final answer immediately, in the same language as the question:
1. Summarize the conclusions you have already reached, with the key reasoning behind them.
2. State clearly which parts are unfinished, uncertain, or unsolved — an incomplete but clear answer is expected here.
3. Do not repeat or rewrite text you already produced above, do not start new analysis, and do not mention this instruction.`

/**
 * 是否自动续写（相当于自动点击「继续生成」）：按完成度判断，没有固定的次数上限。
 * - 开关打开、请求没有中止、本轮正常结束，且回复可以作为续写前缀
 *   （纯正文 / 思考拼前缀，含客户端工具往返的回复重发整条往返）；
 * - 输出被截断（max_tokens 或智谱 GLM 的提前结束），
 *   或者正常结束却还没有任何正文（思考阶段被打断，接着想）；
 * - 本次请求带来了实质新内容，否则视为停滞；
 * - 本条回答累计输出还没占满上下文窗口。
 * 轮数按「上下文窗口 ÷ 单次输出上限」换算，最后一次续写会催促模型收尾。
 */
export const shouldAutoContinue = ({
  reply,
  enabled,
  aborted,
  continuations,
  generatedBefore,
  outputTokensSpent,
  maxTokens,
  model,
}: {
  reply: AssistantMessage
  enabled: boolean
  aborted: boolean
  /** 本条回答已经自动续写的次数 */
  continuations: number
  /** 本次请求开始前已生成的内容长度（正文 + 思考） */
  generatedBefore: number
  /** 本条回答累计输出 tokens：含工具往返与之前的每一次续写 */
  outputTokensSpent: number
  /** 单次请求的输出上限（设置里的最大输出 Token） */
  maxTokens: number
  model: ChatModel | null | undefined
}) => {
  if (!enabled || aborted || reply.status !== 'done') {
    return false
  }
  if (!canContinueReply({ ...reply, status: 'stopped' })) {
    return false
  }
  const truncated =
    isOutputTruncated(model, reply.stopReason, reply.usage) ||
    // 正常结束却没有任何正文：思考被打断，接着想
    (reply.stopReason === 'end_turn' && getReplyText(reply).trim() === '')
  if (!truncated) {
    return false
  }
  // 完成度：本次续写没有带来实质新内容就停下，避免原样重发
  if (getReplyGeneratedLength(reply) - generatedBefore < minContinueGain(maxTokens)) {
    return false
  }
  // 输出预算：本条回答的累计输出要能放进上下文窗口
  const { contextWindow } = getModelInfo(model)
  if (outputTokensSpent >= contextWindow) {
    return false
  }
  return continuations < getAutoContinueRounds(model, maxTokens)
}

/**
 * 已结束或停止且有回答文本的回复才放进上下文；被安全拒绝的轮次不回传。
 * 服务端模板提示不进入上下文。
 */
const isUsableReply = (message: Message): message is AssistantMessage =>
  message.role === 'assistant' &&
  (message.status === 'done' || message.status === 'stopped') &&
  message.stopReason !== 'refusal' &&
  !message.blocks.some((block) => block.type === 'text' && block.isTemplate) &&
  getReplyText(message) !== ''

/** 有文件时用内容块数组：先文件后文本，文件按 Files API 的 file_id 引用 */
const toUserParam = ({ content, files }: UserMessage): MessageParam => {
  const blocks = toFileBlocks(files)
  return blocks.length === 0
    ? { role: 'user', content }
    : {
        role: 'user',
        content: [...blocks, ...(content ? [{ type: 'text' as const, text: content }] : [])],
      }
}

/**
 * assistant 的内容块按历史与续写场景转换：
 * - 历史思考及其签名不回传；开启思考时续写只保留本轮非空白思考及其签名；
 * - 文本块去掉 citations（服务端忽略）。相邻文本直接拼接，被思考或工具隔开的文本用空行连接；
 *   省略历史思考后仍保留其前后正文的空行；
 * - 工具调用和结果只保留 kind 为 read_link 的块，其他历史工具块不回传；
 * - 阅读链接结果原样回传，保留 signature：服务端解密后将页面拼回该轮提问末尾；
 */
const toAssistantParam = (
  { blocks }: AssistantMessage,
  prefix = false,
  thinking = false
): Extract<MessageParam, { role: 'assistant' }> => {
  const content: AssistantBlockParam[] = []
  // 成功阅读的网页靠签名恢复正文；缺少有效签名时，调用与结果都不回传。
  const unsignedReadLinks = new Set(
    blocks.flatMap((block) =>
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      block.content.type === 'web_fetch_result' &&
      !block.signature?.trim()
        ? [block.tool_use_id]
        : []
    )
  )
  /** 正在拼接的文本块；遇到任何非文本块（含不回传的思考块）就结束 */
  let text: TextBlockParam | null = null
  for (const block of blocks) {
    // 空思考不改变续写位置，也不应把两段正文隔开，导致后端额外插入空行。
    if (prefix && block.type === 'thinking' && !block.thinking.trim()) {
      continue
    }
    if (block.type === 'text') {
      if (text) {
        text.text += block.text
      } else {
        const previous = content.at(-1)
        text = {
          type: 'text',
          text: `${previous?.type === 'text' ? '\n\n' : ''}${block.text}`,
        }
        content.push(text)
      }
      continue
    }
    text = null
    if (prefix && thinking && block.type === 'thinking') {
      // 续写保留本轮思考，历史轮次的思考省略。
      const { type, thinking, signature } = block
      content.push({ type, thinking, signature: signature ?? '' })
    } else if (
      block.type === 'server_tool_use' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.id)
    ) {
      const { type, id, name, input, kind } = block
      content.push({ type, id, name, input, kind })
    } else if (
      block.type === 'web_fetch_tool_result' &&
      block.kind === 'read_link' &&
      !unsignedReadLinks.has(block.tool_use_id)
    ) {
      content.push(block)
    }
  }
  return {
    role: 'assistant',
    content: content.filter((block) => block.type !== 'text' || block.text !== ''),
  }
}

/** 尚未拿到结果的客户端工具调用：用于执行工具并继续下一轮请求 */
export const getPendingToolUses = (blocks: ReplyBlock[]): ClientToolUsePart[] => {
  const answered = new Set(
    blocks.flatMap((block) => (block.type === 'tool_result' ? [block.tool_use_id] : []))
  )
  return blocks.filter(
    (block): block is ClientToolUsePart => block.type === 'tool_use' && !answered.has(block.id)
  )
}

/**
 * 把本轮已经完成的客户端工具往返拼进请求：
 * assistant（思考 / 正文 / tool_use）→ user（tool_result）→ …，
 * 末尾尚未产生结果的 assistant 内容默认不发送，交回模型继续生成；
 * 续写含工具往返的回答时传 trailing，把末尾已生成的内容作为一个 assistant 前缀发出。
 * 同一条 assistant 消息里的并行工具调用，其结果必须全部放在紧随其后的同一条 user 消息里。
 */
export const appendClientToolMessages = (
  messages: MessageParam[],
  blocks: ReplyBlock[],
  thinking: boolean,
  /** 续写：末尾已生成的正文 / 思考作为 assistant 前缀一并发出 */
  trailing = false
) => {
  let assistant: AssistantBlockParam[] = []
  /** 正在拼接的文本块；遇到非文本块就结束 */
  let text: TextBlockParam | null = null
  /** 当前工具结果消息；同一轮的多个结果放在同一条 user 消息里 */
  let toolResults: (FileBlockParam | TextBlockParam | ToolResultBlockParam)[] | null = null
  /** 落盘已累积的 assistant 块，返回是否真的新增了一条 assistant 消息 */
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
    if (text) {
      text.text += value
      return
    }
    text = { type: 'text', text: value }
    assistant.push(text)
  }
  const pushToolResult = (result: ToolResultBlockParam) => {
    if (toolResults) {
      toolResults.push(result)
      return
    }
    toolResults = [result]
    messages.push({ role: 'user', content: toolResults })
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
      // 缺少签名的思考不能回传；服务端可依据工具调用 ID 恢复。
      if (thinking && block.thinking.trim() && block.signature?.trim()) {
        assistant.push({
          type: 'thinking',
          thinking: block.thinking,
          signature: block.signature,
        })
      }
    } else if (block.type === 'tool_use') {
      assistant.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
    } else if (block.type === 'tool_result') {
      // 同一条 assistant 消息的多个结果属于同一条 user 消息：只有中途真的产生了新的
      // assistant 内容（另一个工具往返轮次）才另起一条，否则并行调用的第二个结果会单独
      // 成为一条 user 消息，服务端会以「tool_use 缺少紧随其后的 tool_result」拒绝请求。
      if (flushAssistant()) {
        toolResults = null
      }
      pushToolResult({
        type: 'tool_result',
        tool_use_id: block.tool_use_id,
        content: toToolResultText(block),
        ...(block.isError ? { is_error: true } : {}),
      })
    }
  }
  // 续写：末尾的正文 / 思考作为 assistant 前缀，模型从这段内容接着写。
  if (trailing) {
    flushAssistant()
  }
}

/** 历史中会进入请求上下文的轮次：提问后紧跟可用回答的才保留 */
export const getContextRounds = (history: Message[]): [UserMessage, AssistantMessage][] => {
  const rounds: [UserMessage, AssistantMessage][] = []
  for (let i = 0; i + 1 < history.length; i++) {
    const [user, reply] = [history[i], history[i + 1]]
    if (user.role === 'user' && isUsableReply(reply)) {
      rounds.push([user, reply])
      i++
    }
  }
  return rounds
}

/**
 * 把会话转成请求的 messages：只保留「提问 + 有回答的回复」成对的轮次，最后接上本轮提问。
 * 失败或没有回答的轮次不进上下文。续写时末尾再带上本轮 assistant。
 * includeReminder 控制是否回传 `latest_reminder`（DeepSeek 扩展角色，当前提问与历史轮次的快照都算）：
 * 该角色只有 `deepseek-flash` 接受，`deepseek-v4-pro` 会返回 400，由调用方按模型关闭。
 */
export const toRequestMessages = (
  history: Message[],
  question: UserMessage,
  prefix?: AssistantMessage,
  thinking = prefix?.thinking ?? false,
  latestReminder?: string,
  includeReminder = true
): MessageParam[] => {
  const messages: MessageParam[] = []
  let previousReminder: string | undefined
  const appendReminder = (reminder: string | undefined) => {
    // 仅在当前分支首次出现或内容变化时插入快照；缺少快照的消息保持原有内容。
    if (includeReminder && reminder && reminder !== previousReminder) {
      messages.push({ role: 'latest_reminder', content: reminder })
      previousReminder = reminder
    }
  }
  for (const [user, reply] of getContextRounds(history)) {
    // 历史提问没有文字、附件也都没有 serverId 时，提问为空，连同回答一起省略。
    if (!user.content && toFileBlocks(user.files).length === 0) {
      continue
    }
    appendReminder(reply.latestReminder)
    messages.push(toUserParam(user), toAssistantParam(reply))
  }
  appendReminder(latestReminder)
  messages.push(toUserParam(question))
  if (prefix?.prefix) {
    const assistant = toAssistantParam(prefix, true, thinking)
    // 没有非空白正文或有效思考时直接重发原问题，避免服务端拒绝空 Prefill。
    if (
      assistant.content.some(
        (block) =>
          (block.type === 'text' && block.text.trim()) ||
          (block.type === 'thinking' && block.thinking.trim())
      )
    ) {
      messages.push(assistant)
    }
  }
  return messages
}

/** 思考用时（秒），至少 1 秒 */
export const getThinkingSeconds = (startedAt: number, endedAt: number) =>
  Math.max(1, Math.round((endedAt - startedAt) / 1000))
