import type { ChatModel, MessageUsage, StopReason } from '../api/types.js'
import { DEFAULT_MODEL } from './models.js'
import type { AssistantMessage, Message } from './types.js'

/**
 * 模型的上下文 / 输出上限与计费信息，以及回答的 token 用量统计。
 *
 * 上限与单价按两家服务商的官方文档录入（价格调整时同步这里）：
 * - DeepSeek「Models & Pricing」：deepseek-flash 与 deepseek-v4-pro 均为 1M 上下文、
 *   最高 384K 输出；deepseek-flash 每百万 tokens 为 缓存命中 $0.006 / 未命中 $0.3 / 输出 $1.2，
 *   deepseek-v4-pro 为 $0.044 / $1.32 / $3.96（均为高峰价），空闲时段按高峰价的 50% 计费。
 * - 智谱「API 定价」：GLM-5.4 与 GLM-5.3 均为 1M 上下文、128K 输出，
 *   每百万 tokens 为 缓存命中 ¥2 / 输入 ¥8 / 输出 ¥28；
 *   GLM-5.3-Flash 为 ¥0.23 / ¥0.8 / ¥2.8，GLM-5.3-FlashX 为 ¥0.57 / ¥2 / ¥7。
 *
 * 统计时所有费用统一折算成人民币：DeepSeek 的美元单价按固定近似汇率换算，只用于估算。
 *
 * 用量全部取自接口返回的 usage，不做本地字面估算：
 * - usage：最近一次请求的用量（输入 + 输出 = 当前上下文），上下文占比与历史导出用它；
 * - usageTotal：同一条回答每一次请求（首轮、每次工具往返、自动续写 / 手动继续生成）之和，费用用它；
 * - 校验模式每一步单独记录 usage，按该步所用模型的单价计入费用，最后汇总成一个合计。
 */

/** DeepSeek 官方按美元计价，统一按该汇率折算成人民币展示（近似值，仅用于估算） */
export const USD_TO_CNY = 7.2

/** 百炼 PDF 文档解析费（元/页，华北2·北京）：解析出的文字与图片另按输入 Token 计费 */
export const PDF_PARSE_PER_PAGE_CNY = 0.02

/** 模型上下文窗口与单次输出上限（tokens） */
export type ModelLimits = {
  /** 上下文窗口：输入与输出合计的最大长度 */
  contextWindow: number
  /** 单次请求允许生成的最大输出 tokens */
  maxOutputTokens: number
}

export type ModelInfo = ModelLimits & {
  /** 官方文档的计价币种：DeepSeek 为美元、智谱为人民币；统计时统一折算成人民币 */
  priceCurrency: 'USD' | 'CNY'
  /** 未命中缓存的输入单价（每百万 tokens，官方币种） */
  inputPerMillion: number
  /** 缓存命中的输入单价（每百万 tokens，官方币种） */
  cachedInputPerMillion: number
  /** 输出单价（每百万 tokens，官方币种） */
  outputPerMillion: number
  /** 空闲时段的费用系数；未设置表示全天同价 */
  offPeakDiscount?: number
  /**
   * 服务端会提前结束输出的位置（tokens）：智谱 GLM 实测在约 2.48 万 tokens 处
   * 以正常的 stop 结束（远小于模型的 128K 输出上限），需要靠续写把回答补完。
   * 判断阈值取 24K，略低于实测值，避免输出停在 2.4 万余 tokens 时漏判。
   */
  earlyStopOutputTokens?: number
  /** 百炼（阿里云）：思考模式下的单次输出上限（含思考 + 回答）；未设置表示与非思考相同 */
  maxThinkingOutputTokens?: number
}

/** 1M / 384K / 128K 等上限按 1024 进制换算，与智谱请求里的 max_tokens 上限保持一致 */
const K = 1024
const M = 1024 * K

/** 各模型的上下文、输出上限与单价；顺序与模型菜单无关，只用于查询 */
export const MODEL_INFO: Record<ChatModel, ModelInfo> = {
  'deepseek-flash': {
    contextWindow: M,
    maxOutputTokens: 384 * K,
    priceCurrency: 'USD',
    inputPerMillion: 0.3,
    cachedInputPerMillion: 0.006,
    outputPerMillion: 1.2,
    offPeakDiscount: 0.5,
  },
  'deepseek-v4-pro': {
    contextWindow: M,
    maxOutputTokens: 384 * K,
    priceCurrency: 'USD',
    inputPerMillion: 1.32,
    cachedInputPerMillion: 0.044,
    outputPerMillion: 3.96,
    offPeakDiscount: 0.5,
  },
  'glm-5.4': {
    contextWindow: M,
    maxOutputTokens: 128 * K,
    priceCurrency: 'CNY',
    inputPerMillion: 8,
    cachedInputPerMillion: 2,
    outputPerMillion: 28,
    earlyStopOutputTokens: 24_000,
  },
  'glm-5.3': {
    contextWindow: M,
    maxOutputTokens: 128 * K,
    priceCurrency: 'CNY',
    inputPerMillion: 8,
    cachedInputPerMillion: 2,
    outputPerMillion: 28,
    earlyStopOutputTokens: 24_000,
  },
  'glm-5.3-flash': {
    contextWindow: M,
    maxOutputTokens: 128 * K,
    priceCurrency: 'CNY',
    inputPerMillion: 0.8,
    cachedInputPerMillion: 0.23,
    outputPerMillion: 2.8,
    earlyStopOutputTokens: 24_000,
  },
  'glm-5.3-flashx': {
    contextWindow: M,
    maxOutputTokens: 128 * K,
    priceCurrency: 'CNY',
    inputPerMillion: 2,
    cachedInputPerMillion: 0.57,
    outputPerMillion: 7,
    earlyStopOutputTokens: 24_000,
  },
  /**
   * 百炼（阿里云）华北2（北京）价格，按官方文档录入：
   * - qwen4-max：输入 ¥10、输出 ¥30；缓存命中按上下文缓存文档的「通常为输入单价 10%」计 ¥1；
   *   思考模式最大输出 262,144（含思考 + 回答）。
   * - qwen3.8-max：输入 ¥12、输出 ¥36、缓存命中 ¥1.5。
   * - qwen3.8-flash：输入 ¥0.8、输出 ¥2.7、缓存命中 ¥0.1。
   * 三个模型上下文均为 1,000,000（按文档原始数值，不用 1024 进制换算），非思考最大输出 131,072。
   */
  'qwen4-max': {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    maxThinkingOutputTokens: 262_144,
    priceCurrency: 'CNY',
    inputPerMillion: 10,
    cachedInputPerMillion: 1,
    outputPerMillion: 30,
  },
  'qwen3.8-max': {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    maxThinkingOutputTokens: 131_072,
    priceCurrency: 'CNY',
    inputPerMillion: 12,
    cachedInputPerMillion: 1.5,
    outputPerMillion: 36,
  },
  'qwen3.8-flash': {
    contextWindow: 1_000_000,
    maxOutputTokens: 131_072,
    maxThinkingOutputTokens: 131_072,
    priceCurrency: 'CNY',
    inputPerMillion: 0.8,
    cachedInputPerMillion: 0.1,
    outputPerMillion: 2.7,
  },
  /**
   * Kimi（月之暗面）K3.1 Pro 价格（Kimi API 开放平台，人民币 / 每百万 tokens）：
   * 输入（缓存未命中）¥13、缓存命中 ¥1.3、输出 ¥68（含思考 tokens）；
   * 上下文缓存写入 5 分钟档 ¥13（与输入同价，与内部「未命中输入 + 缓存写入」的拆法一致）、
   * 1 小时档 ¥26（本应用不启用 1h 档，成本按 5m 估算）。
   * 上下文 1,048,576；单次输出默认 131,072、最大 1,048,576（思考与正文共用，见 clampKimiMaxTokens）。
   */
  'kimi-k3.1-pro': {
    contextWindow: M,
    maxOutputTokens: 128 * K,
    priceCurrency: 'CNY',
    inputPerMillion: 13,
    cachedInputPerMillion: 1.3,
    outputPerMillion: 68,
  },
  /**
   * Kimi K3.2 Flash 价格（Kimi API 开放平台，人民币 / 每百万 tokens）：
   * 输入（缓存未命中）¥2、缓存命中 ¥0.04、输出 ¥8（含思考 tokens）；
   * 缓存写入 5 分钟档 ¥2（与输入同价，本应用不启用 1 小时档 ¥4，成本按 5m 估算）。
   * 上下文 1,048,576；单次输出默认 131,072、最大 1,048,576（思考与正文共用，见 clampKimiMaxTokens）。
   */
  'kimi-k3.2-flash': {
    contextWindow: M,
    maxOutputTokens: 128 * K,
    priceCurrency: 'CNY',
    inputPerMillion: 2,
    cachedInputPerMillion: 0.04,
    outputPerMillion: 8,
  },
}

/** 未记录模型的历史回复按默认 DeepSeek V4 Pro 的规格统计 */
export const getModelInfo = (model: ChatModel | null | undefined): ModelInfo =>
  MODEL_INFO[model ?? DEFAULT_MODEL] ?? MODEL_INFO[DEFAULT_MODEL]

/**
 * DeepSeek 的高峰时段：UTC 周一至周五 01:00–04:00 与 06:00–10:00，
 * 其余时间（含周末）按半价计费。中国法定节假日同样不计高峰，但本地无法判断，这里按 UTC 时间估算。
 */
export const isPeakHour = (at: number): boolean => {
  const date = new Date(at)
  const day = date.getUTCDay()
  if (day === 0 || day === 6) {
    return false
  }
  const minutes = date.getUTCHours() * 60 + date.getUTCMinutes()
  return (minutes >= 60 && minutes < 240) || (minutes >= 360 && minutes < 600)
}

/** 一条用量中可直接展示的分项；total 即这次请求结束时的上下文长度 */
export type UsageTotals = {
  /** 未命中缓存的输入（含缓存写入，DeepSeek 的 Anthropic 接口不单独计费缓存写入） */
  input: number
  /** 缓存命中的输入 */
  cached: number
  output: number
  total: number
}

const EMPTY_TOTALS: UsageTotals = { input: 0, cached: 0, output: 0, total: 0 }

export const getUsageTotals = (usage?: MessageUsage): UsageTotals => {
  if (!usage) {
    return EMPTY_TOTALS
  }
  const input = usage.input_tokens + usage.cache_creation_input_tokens
  const cached = usage.cache_read_input_tokens
  const output = usage.output_tokens
  return { input, cached, output, total: input + cached + output }
}

/** 累加多次请求的用量；自动续写后用于统计整条回答的总消耗 */
export const addUsage = (
  a: MessageUsage | undefined,
  b: MessageUsage | undefined
): MessageUsage | undefined => {
  if (!a) {
    return b
  }
  if (!b) {
    return a
  }
  return {
    input_tokens: a.input_tokens + b.input_tokens,
    cache_creation_input_tokens: a.cache_creation_input_tokens + b.cache_creation_input_tokens,
    cache_read_input_tokens: a.cache_read_input_tokens + b.cache_read_input_tokens,
    output_tokens: a.output_tokens + b.output_tokens,
    ...(a.server_tool_use || b.server_tool_use
      ? {
          server_tool_use: {
            web_search_requests:
              (a.server_tool_use?.web_search_requests ?? 0) +
              (b.server_tool_use?.web_search_requests ?? 0),
            tool_search:
              (a.server_tool_use?.tool_search ?? 0) + (b.server_tool_use?.tool_search ?? 0),
          },
        }
      : {}),
  }
}

/** 一次请求的估算费用（人民币），按分项拆开 */
export type UsageCost = {
  input: number
  cached: number
  output: number
  total: number
}

/**
 * 按模型的官方单价估算一次请求的费用，统一折算成人民币。
 * 空闲时段按 50% 计费适用于 DeepSeek；智谱全天同价。结果只是估算，以服务商账单为准。
 */
export const estimateUsageCost = (
  model: ChatModel | null | undefined,
  usage: MessageUsage | undefined,
  at = Date.now()
): UsageCost | null => {
  if (!usage) {
    return null
  }
  const info = getModelInfo(model)
  const discount = info.offPeakDiscount !== undefined && !isPeakHour(at) ? info.offPeakDiscount : 1
  const rate = info.priceCurrency === 'USD' ? USD_TO_CNY : 1
  const { input, cached, output } = getUsageTotals(usage)
  const price = (tokens: number, perMillion: number) =>
    (tokens * perMillion * discount * rate) / 1_000_000
  const costInput = price(input, info.inputPerMillion)
  const costCached = price(cached, info.cachedInputPerMillion)
  const costOutput = price(output, info.outputPerMillion)
  return {
    input: costInput,
    cached: costCached,
    output: costOutput,
    total: costInput + costCached + costOutput,
  }
}

/** 上下文占用百分比（0–100） */
export const getContextShare = (
  usage: MessageUsage | undefined,
  model: ChatModel | null | undefined
): number => {
  const { contextWindow } = getModelInfo(model)
  if (contextWindow <= 0) {
    return 0
  }
  return Math.min(100, (getUsageTotals(usage).total / contextWindow) * 100)
}

const trimDecimal = (value: number): string => {
  const rounded = Math.round(value * 10) / 10
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1)
}

/** Token 数量的紧凑写法：1234 → 1.2K，1048576 → 1M */
export const formatTokens = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) {
    return '0'
  }
  if (value >= 1_000_000) {
    return `${trimDecimal(value / 1_000_000)}M`
  }
  if (value >= 1_000) {
    return `${trimDecimal(value / 1_000)}K`
  }
  return String(Math.round(value))
}

/**
 * 上下文 / 输出上限按 1024 进制显示（128K、384K、1M），与服务商文档的写法一致；
 * 百炼的 1M 上下文按文档原值为 1,000,000（略小于 1024 进制的 M），同样按 M 显示。
 */
export const formatTokenLimit = (value: number): string => {
  if (!Number.isFinite(value) || value <= 0) {
    return '0'
  }
  if (value >= 1_000_000) {
    return `${trimDecimal(value / M)}M`
  }
  if (value >= K) {
    return `${trimDecimal(value / K)}K`
  }
  return String(Math.round(value))
}

/** 费用（人民币）：满 1 保留 2 位小数，不足 1 保留 4 位；四舍五入为 0 时显示「<¥0.0001」 */
export const formatCost = (amount: number): string => {
  if (!Number.isFinite(amount) || amount <= 0) {
    return '¥0'
  }
  const digits = amount >= 1 ? 2 : 4
  const fixed = amount.toFixed(digits)
  return Number(fixed) === 0 ? '<¥0.0001' : `¥${fixed}`
}

/** 上下文占比：不足 0.1% 时显示「<0.1%」 */
export const formatPercent = (share: number): string => {
  if (!Number.isFinite(share) || share <= 0) {
    return '0%'
  }
  return share < 0.1 ? '<0.1%' : `${trimDecimal(share)}%`
}

/** 最近一次请求的用量：输入 + 输出即当前上下文长度，上下文占比与导出都用这一份 */
export const getLastRequestUsage = (reply: AssistantMessage): MessageUsage | undefined =>
  reply.usage

/**
 * 整条回答的累计用量：同一条回答发出的每一次请求之和
 * （首轮 + 每次工具往返 + 自动续写 / 手动「继续生成」）；旧数据没有 usageTotal 时回落到最近一次。
 */
export const getReplyUsageTotal = (reply: AssistantMessage): MessageUsage | undefined =>
  reply.usageTotal ?? reply.usage

/**
 * 校验模式的一个步骤（第几轮的作答 / 校验、所用模型、该步的用量与费用），供悬浮明细逐轮展示。
 * 首轮作答的用量已计入回答本身，不出现在这里，避免重复统计。
 */
export type ValidationStepUsage = {
  round: number
  kind: 'answer' | 'check'
  model: ChatModel
  totals: UsageTotals
  cost: number
}

const addTotals = (a: UsageTotals, b: UsageTotals): UsageTotals => ({
  input: a.input + b.input,
  cached: a.cached + b.cached,
  output: a.output + b.output,
  total: a.total + b.total,
})

/** 一条回答的统计：回答本身、校验模式各步骤的用量与费用，以及上下文占用 */
export type ReplyUsageSummary = {
  /** 回答本身的累计用量（每次请求之和）；没有用量时各项为 0 */
  totals: UsageTotals
  /** 最近一次请求的用量：它才是当前上下文，用于展示输入 / 输出与上下文占比 */
  lastRequest: UsageTotals
  /** 校验模式各步骤的累计用量 */
  validation: UsageTotals
  /** 回答本身的估算费用（人民币，按累计用量计算） */
  answerCost: number
  /** 校验模式各步骤的估算费用（人民币） */
  validationCost: number
  /** 本条回答累计的百炼 PDF 解析页数（每次请求之和） */
  pdfPages: number
  /** PDF 文档解析费（人民币，页数 × 0.02 元/页） */
  pdfCost: number
  /** 合计费用（人民币，回答 + 校验 + PDF 解析） */
  cost: number
  /** 校验模式各步骤明细，按执行顺序排列 */
  steps: ValidationStepUsage[]
  /** 上下文占用只算回答本身最近一次请求：校验请求不进当前对话上下文 */
  context: { model: ChatModel; tokens: number; limit: number; share: number } | null
}

/**
 * 统计一条回答：回答本身（含工具往返与自动续写的每一次请求）与其后的校验过程；
 * 费用按累计用量计算，上下文占用与输入 / 输出取最近一次请求。
 */
export const summarizeReplyUsage = (
  reply: AssistantMessage,
  at = Date.now()
): ReplyUsageSummary | null => {
  const answerUsage = getReplyUsageTotal(reply)
  const lastUsage = getLastRequestUsage(reply)
  const steps: ValidationStepUsage[] = []
  let validation: UsageTotals = EMPTY_TOTALS
  let validationCost = 0
  for (const turn of reply.validationTurns ?? []) {
    if (!turn.usage) {
      continue
    }
    const totals = getUsageTotals(turn.usage)
    const cost = estimateUsageCost(turn.model, turn.usage, at)?.total ?? 0
    validation = addTotals(validation, totals)
    validationCost += cost
    steps.push({ round: turn.round, kind: turn.kind, model: turn.model, totals, cost })
  }
  const pdfPages = reply.pdfPages ?? 0
  if (!answerUsage && steps.length === 0 && pdfPages === 0) {
    return null
  }
  const model = reply.model ?? DEFAULT_MODEL
  const totals = getUsageTotals(answerUsage)
  const lastRequest = getUsageTotals(lastUsage)
  const answerCost = estimateUsageCost(model, answerUsage, at)?.total ?? 0
  const pdfCost = pdfPages * PDF_PARSE_PER_PAGE_CNY
  return {
    totals,
    lastRequest,
    validation,
    answerCost,
    validationCost,
    pdfPages,
    pdfCost,
    cost: answerCost + validationCost + pdfCost,
    steps,
    context: lastUsage
      ? {
          model,
          tokens: lastRequest.total,
          limit: getModelInfo(model).contextWindow,
          share: getContextShare(lastUsage, model),
        }
      : null,
  }
}

export type UsageSummary = {
  /** 回答本身的累计用量 */
  totals: UsageTotals
  /** 校验模式的累计用量 */
  validation: UsageTotals
  /** 回答本身的估算费用（人民币） */
  answerCost: number
  /** 校验模式的估算费用（人民币） */
  validationCost: number
  /** 会话累计的百炼 PDF 解析页数 */
  pdfPages: number
  /** PDF 文档解析费（人民币） */
  pdfCost: number
  /** 合计费用（人民币） */
  cost: number
  /** 最近一条有回答用量的回复：当前的上下文占用与对应的模型规格 */
  context: { model: ChatModel; tokens: number; limit: number; share: number } | null
}

/**
 * 会话或消息列表的 token 统计：按回答累加用量，取最后一条回答的上下文占用。
 * 校验模式各步骤的用量单独累计到 validation / validationCost，同样计入合计费用；
 * PDF 解析费按解析页数累计，也计入合计费用。
 */
export const summarizeUsage = (messages: Message[], at = Date.now()): UsageSummary | null => {
  let totals: UsageTotals = EMPTY_TOTALS
  let validation: UsageTotals = EMPTY_TOTALS
  let answerCost = 0
  let validationCost = 0
  let pdfPages = 0
  let pdfCost = 0
  let context: UsageSummary['context'] = null
  let found = false
  for (const message of messages) {
    if (message.role !== 'assistant') {
      continue
    }
    const summary = summarizeReplyUsage(message, at)
    if (!summary) {
      continue
    }
    found = true
    totals = addTotals(totals, summary.totals)
    validation = addTotals(validation, summary.validation)
    answerCost += summary.answerCost
    validationCost += summary.validationCost
    pdfPages += summary.pdfPages
    pdfCost += summary.pdfCost
    context = summary.context ?? context
  }
  if (!found) {
    return null
  }
  return {
    totals,
    validation,
    answerCost,
    validationCost,
    pdfPages,
    pdfCost,
    cost: answerCost + validationCost + pdfCost,
    context,
  }
}

/**
 * 输出是否被服务端截断：
 * - 结束原因是 max_tokens：达到请求的 max_tokens 或模型单次输出上限；
 * - 智谱 GLM 在输出约 2.48 万 tokens 时会以正常的 stop 结束（实测），按该位置的实测值兜底判断。
 * 拒绝（refusal）与工具调用（tool_use）不属于截断，由调用方另行处理。
 */
export const isOutputTruncated = (
  model: ChatModel | null | undefined,
  stopReason: StopReason | undefined,
  usage: MessageUsage | undefined
): boolean => {
  if (stopReason === 'max_tokens') {
    return true
  }
  const { earlyStopOutputTokens } = getModelInfo(model)
  return earlyStopOutputTokens !== undefined && (usage?.output_tokens ?? 0) >= earlyStopOutputTokens
}
