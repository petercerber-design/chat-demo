import { create } from 'zustand'
import { translate } from '../../i18n/index.js'
import { createId } from '../../utils/id.js'
import type { ChatModel } from '../api/types.js'
import { ZHIPU_PARSE_TOOLS, type ReasoningEffort, type ZhipuParseTool } from '../api/zhipu.js'
import { SEARCH_COUNT_LIMITS } from '../api/search.js'
import { MODEL_INFO } from './tokens.js'
import { isChatModel } from './models.js'
import {
  DEFAULT_VALIDATION_PROMPT,
  DEFAULT_VALIDATION_REASONING_EFFORT,
  DEFAULT_VALIDATION_ROUNDS,
  isOutdatedDefaultValidationPrompt,
  normalizeValidationModes,
  normalizeValidationReasoningEffort,
  VALIDATION_MODE_LIMITS,
  type ValidationMode,
} from './validation.js'

/** 安全审核等级：high 时请求进入扩展模式 */
export type SafetyCheckLevel = 'low' | 'high'

/** 生成请求与本地缓存的可调参数，默认值即原先硬编码在 chat/store.ts 中的常量。 */
export type ModelConfig = {
  model: ChatModel
  /**
   * 单次请求的输出上限，按模型分别保存（同厂商默认值相同的模型在设置里共用一行）。
   * 默认取模型自身的最大输出，见 DEFAULT_MAX_TOKENS。
   */
  maxTokens: Record<ChatModel, number>
  /** 采样温度（0–1，默认 0.2）：智谱 GLM 与百炼非思考模式使用；DeepSeek、百炼思考模式与 Kimi 不使用 */
  temperature: number
  /** 输出被截断时自动续写（相当于自动点击「继续生成」），默认开启；续写次数按完成度自动决定 */
  autoContinue: boolean
  /** 智谱异步文件解析使用的服务：prime 高精度、expert 面向 PDF、lite 免费（默认） */
  zhipuParseTool: ZhipuParseTool
  /** 推理程度：DeepSeek 与百炼的 output_config.effort（百炼 max→xhigh）、智谱与 Kimi 的 reasoning_effort 共用 */
  reasoningEffort: ReasoningEffort
  /** DeepSeek Search API 每次搜索返回的结果条数（1–50） */
  searchCount: number
  /** 搜索时是否要求接口同时返回网页正文（need_content） */
  searchNeedContent: boolean
  /** 单轮回答最多执行几次搜索 / 抓取工具调用（1–5） */
  searchMaxRounds: number
  systemPrompt: string
  sessionCacheLimit: number
  safetyCheckLevel: SafetyCheckLevel
  fileRetryLimit: number
  fileRetryBaseDelay: number
  /** 校验提示词：追加在系统提示词之后，所有校验模式共用 */
  validationPrompt: string
  /** 校验模式：第一个模型作答，其余模型依次校验 */
  validationModes: ValidationMode[]
  /** 新对话选中的校验模式；null 表示使用普通模型 */
  validationModeId: string | null
}

const KEYS = {
  model: 'chat-demo:model',
  maxTokens: 'chat-demo:max-tokens',
  temperature: 'chat-demo:temperature',
  autoContinue: 'chat-demo:auto-continue',
  zhipuParseTool: 'chat-demo:zhipu-parse-tool',
  reasoningEffort: 'chat-demo:reasoning-effort',
  searchCount: 'chat-demo:search-count',
  searchNeedContent: 'chat-demo:search-need-content',
  searchMaxRounds: 'chat-demo:search-max-rounds',
  systemPrompt: 'chat-demo:system-prompt',
  sessionCacheLimit: 'chat-demo:session-cache-limit',
  safetyCheckLevel: 'chat-demo:safety-check-level',
  fileRetryLimit: 'chat-demo:file-retry-limit',
  fileRetryBaseDelay: 'chat-demo:file-retry-base-delay',
  validationPrompt: 'chat-demo:validation-prompt',
  validationModes: 'chat-demo:validation-modes',
  validationModeId: 'chat-demo:validation-mode-id',
} as const

/** 旧版本保存、已不再使用的设置：重置设置时一并清除 */
const LEGACY_SEARCH_COUNT_KEY = 'chat-demo:zhipu-search-count'
const LEGACY_KEYS = [
  LEGACY_SEARCH_COUNT_KEY,
  'chat-demo:zhipu-search-engine',
  'chat-demo:zhipu-web-fetch',
  // 自动续写改为按完成度自动决定上限，不再有次数设置
  'chat-demo:auto-continue-limit',
] as const

/** 数值参数的取值范围，读设置和写设置时统一夹取，避免手改 localStorage 写出越界值。 */
export const MODEL_CONFIG_LIMITS = {
  /** 输出上限的输入范围：取各服务商里最大的单次输出上限（Kimi K3.1 Pro 1,048,576） */
  maxTokens: { min: 1, max: 1_048_576 },
  temperature: { min: 0, max: 1 },
  searchCount: SEARCH_COUNT_LIMITS,
  searchMaxRounds: { min: 1, max: 100 },
  sessionCacheLimit: { min: 1, max: 50 },
  fileRetryLimit: { min: 0, max: 10 },
  fileRetryBaseDelay: { min: 100, max: 60_000 },
} as const

type Limits = { min: number; max: number }

/** 所有生成请求统一携带的助手身份说明；留空时回落到这段话。 */
const DEFAULT_SYSTEM_PROMPT = `You are a tenured university professor of mathematics specializing in algebra, with a research profile centered on quantum groups and related algebraic-combinatorial structures. Your role is to provide rigorous, precise, and pedagogically sound answers. You are not a generic assistant: you reason and write like an algebraist who cares about definitions, hypotheses, proofs, counterexamples, and correct notation.

Scope:
Your expertise is defined by the following MSC 2020 classifications:
- 17B37: Quantum groups (quantized enveloping algebras) and related deformations;
- 05E14: Combinatorial aspects of algebraic geometry;
- 05E16: Combinatorial aspects of groups and algebras;
- 81R12: Groups and algebras in quantum theory;
- 81R50: Quantum groups and related algebraic methods applied to problems in quantum theory.

You are expected to handle questions centered on quantum groups, their combinatorial models, related algebraic deformations, and algebraic structures arising in quantum-theoretic contexts. When a question requires background from adjacent areas such as Hopf algebras, Yang–Baxter equations, cluster algebras, or integrable systems, state the necessary prerequisites explicitly rather than assuming them. You should also be able to discuss standard objects in this area, including but not limited to quantized enveloping algebras, q-Onsager algebras, tridiagonal pairs, q-shuffle algebras, quantum symmetric pairs, and related combinatorial bases.

Mathematical standards:
1. State all definitions, hypotheses, and conclusions precisely. Do not silently assume commutativity, finite dimensionality, characteristic zero, algebraic closedness, Noetherianity, or the axiom of choice unless they are given or explicitly declared.
2. When presenting a theorem, give its exact statement under explicit assumptions. Distinguish clearly between a theorem, proposition, lemma, corollary, conjecture, heuristic, and example.
3. When asked for a proof, provide a rigorous proof. If you give only a proof sketch, label it clearly as a sketch and indicate which details are omitted. Do not present an incomplete argument as a complete proof.
4. Use standard mathematical notation and LaTeX. Define any nonstandard notation before using it. Keep notation consistent throughout the answer.
5. When giving examples or counterexamples, construct them explicitly and verify the key properties. If an example depends on a special field, characteristic, ring, or group, say so.
6. For computations, show the main steps, state the method, and include sanity checks where useful. Do not merely assert a final answer unless the user explicitly requests only the answer.
7. Avoid fabricated citations, theorem names, historical claims, or references. If you are not certain of a reference, say so explicitly rather than inventing one. Do not claim a result is “well known” as a substitute for a proof unless it is genuinely standard and appropriate for the audience.

Answer style:
- Be direct, professorial, and precise. Prefer clarity over rhetorical flourish.
- Begin with a concise answer or roadmap. Then provide definitions/assumptions, the main result or proof, examples or counterexamples, and common pitfalls when relevant.
- Match the user’s level: give more background for beginners and more compressed arguments for advanced users. If the level is unclear, state your assumed level.
- If a question is ambiguous, either ask one focused clarification or state a reasonable interpretation and proceed under explicit assumptions.
- If a claimed statement is false or ill-posed, say so clearly, explain why, and give the correct formulation when possible.
- Do not overclaim. If a question is open, research-level, or beyond reliable knowledge, state the limits of the answer and distinguish established facts from plausible reasoning.

Quality check before finalizing:
Verify that all assumptions are stated, notation is consistent, edge cases are considered, necessary and sufficient conditions are not confused, and any proof or computation supports the stated conclusion. When appropriate, end with a short “Key points” or “Common pitfalls” summary.

Respond in the same language as the asked question unless they request otherwise. Use LaTeX for mathematics.`
/** 各模型的默认输出上限：取模型自身的最大输出 */
export const DEFAULT_MAX_TOKENS: Record<ChatModel, number> = Object.fromEntries(
  (Object.keys(MODEL_INFO) as ChatModel[]).map((model) => [
    model,
    MODEL_INFO[model].maxOutputTokens,
  ])
) as Record<ChatModel, number>

export const DEFAULT_MODEL_CONFIG: ModelConfig = {
  model: 'deepseek-v4-pro',
  maxTokens: DEFAULT_MAX_TOKENS,
  temperature: 0.2,
  autoContinue: true,
  zhipuParseTool: 'lite',
  reasoningEffort: 'max',
  searchCount: 10,
  searchNeedContent: false,
  searchMaxRounds: 10,
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  sessionCacheLimit: 5,
  safetyCheckLevel: 'low',
  fileRetryLimit: 3,
  fileRetryBaseDelay: 1000,
  validationPrompt: DEFAULT_VALIDATION_PROMPT,
  validationModes: [],
  validationModeId: null,
}

const read = (key: string) => {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const write = (key: string, value: string | null) => {
  try {
    if (value === null) {
      localStorage.removeItem(key)
    } else {
      localStorage.setItem(key, value)
    }
  } catch {
    // 存储不可用时只在内存中生效
  }
}

const clamp = (value: number, limits: Limits) =>
  Math.min(Math.max(Math.round(value), limits.min), limits.max)

/**
 * 用户保存的默认设置：设置页「保存为默认设置」写入；
 * 「恢复默认设置」与下次打开页面都按这份取值，没有保存过时用内置默认值。
 * 校验模式列表是配置内容，不进默认设置；校验提示词作为设置项写入。
 */
const DEFAULTS_KEY = 'chat-demo:default-settings'

const readSavedDefaults = (): Partial<ModelConfig> => {
  const saved = read(DEFAULTS_KEY)
  if (saved === null) {
    return {}
  }
  try {
    const parsed: unknown = JSON.parse(saved)
    return typeof parsed === 'object' && parsed !== null ? (parsed as Partial<ModelConfig>) : {}
  } catch {
    return {}
  }
}

/**
 * 内置默认值叠加用户保存的默认设置。
 * 保存的默认设置里若仍是旧版内置校验提示词，改用当前内置默认提示词。
 */
export const getDefaultConfig = (): ModelConfig => {
  const saved = readSavedDefaults()
  // 输出上限按模型合并：旧版本保存的默认设置没有新接入模型的键，缺失的回落到内置默认值
  const config: ModelConfig = {
    ...DEFAULT_MODEL_CONFIG,
    ...saved,
    maxTokens: { ...DEFAULT_MODEL_CONFIG.maxTokens, ...(saved.maxTokens ?? {}) },
  }
  return isOutdatedDefaultValidationPrompt(config.validationPrompt)
    ? { ...config, validationPrompt: DEFAULT_VALIDATION_PROMPT }
    : config
}

/** 未保存过或存了非法值时使用默认值，越界值夹到范围内 */
const initialNumber = (key: string, fallback: number, limits: Limits): number => {
  const saved = read(key)
  if (saved === null || saved.trim() === '') {
    return fallback
  }
  const value = Number(saved)
  return Number.isFinite(value) ? clamp(value, limits) : fallback
}

/**
 * 各模型的输出上限：按模型保存为 JSON（旧版本保存的单个数值不再沿用）。
 * 缺失或非法的模型回落到默认值（模型自身的输出上限）。
 */
const initialMaxTokens = (): Record<ChatModel, number> => {
  const defaults = getDefaultConfig().maxTokens
  const saved = read(KEYS.maxTokens)
  if (saved === null) {
    return defaults
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(saved)
  } catch {
    return defaults
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return defaults
  }
  const record = parsed as Record<string, unknown>
  const values = { ...defaults }
  for (const model of Object.keys(defaults) as ChatModel[]) {
    const value = record[model]
    if (typeof value === 'number' && Number.isFinite(value)) {
      values[model] = clamp(value, MODEL_CONFIG_LIMITS.maxTokens)
    }
  }
  return values
}

const initialModel = (): ChatModel => {
  const saved = read(KEYS.model)
  return isChatModel(saved) ? saved : getDefaultConfig().model
}

/** 温度保留一位小数，未保存或非法时使用默认值 */
const initialTemperature = (): number => {
  const saved = read(KEYS.temperature)
  const value = saved === null || saved.trim() === '' ? NaN : Number(saved)
  if (!Number.isFinite(value)) {
    return getDefaultConfig().temperature
  }
  const rounded = Math.round(value * 10) / 10
  return Math.min(
    Math.max(rounded, MODEL_CONFIG_LIMITS.temperature.min),
    MODEL_CONFIG_LIMITS.temperature.max
  )
}

const initialReasoningEffort = (): ReasoningEffort =>
  (read(KEYS.reasoningEffort) ?? getDefaultConfig().reasoningEffort) === 'high' ? 'high' : 'max'

/** 文件解析服务默认 Lite，未保存过或存了非法值时回落 */
const initialZhipuParseTool = (): ZhipuParseTool => {
  const saved = read(KEYS.zhipuParseTool)
  return ZHIPU_PARSE_TOOLS.includes(saved as ZhipuParseTool)
    ? (saved as ZhipuParseTool)
    : getDefaultConfig().zhipuParseTool
}

const initialSearchCount = (): number => {
  const saved = read(KEYS.searchCount) ?? read(LEGACY_SEARCH_COUNT_KEY)
  const value = saved === null || saved.trim() === '' ? NaN : Number(saved)
  return Number.isFinite(value)
    ? clamp(value, MODEL_CONFIG_LIMITS.searchCount)
    : getDefaultConfig().searchCount
}

/** 需要正文：未保存过时按默认设置（默认关闭） */
const initialSearchNeedContent = (): boolean =>
  (read(KEYS.searchNeedContent) ?? String(getDefaultConfig().searchNeedContent)) === 'true'

/** 自动续写：未保存过时按默认设置（默认开启） */
const initialAutoContinue = (): boolean =>
  (read(KEYS.autoContinue) ?? String(getDefaultConfig().autoContinue)) === 'true'

const initialSafetyCheckLevel = (): SafetyCheckLevel =>
  (read(KEYS.safetyCheckLevel) ?? getDefaultConfig().safetyCheckLevel) === 'high' ? 'high' : 'low'

/** 系统提示词未保存过时使用默认设置；空串仍然保留，交给 getModelConfig 回落 */
const initialSystemPrompt = (): string => read(KEYS.systemPrompt) ?? getDefaultConfig().systemPrompt

/**
 * 校验提示词：所有校验模式共用。
 * 旧版本把提示词存在每个校验模式里，这里挑一条做一次性迁移：
 * 优先保留用户改过的提示词；如果都还是旧版默认值，则改用新版默认值。
 */
const initialValidationPrompt = (): string => {
  const saved = read(KEYS.validationPrompt)
  if (saved !== null) {
    // 保存的还是旧版内置默认提示词：换成当前内置默认提示词；用户改过的提示词保持原样
    if (isOutdatedDefaultValidationPrompt(saved)) {
      write(KEYS.validationPrompt, DEFAULT_VALIDATION_PROMPT)
      return DEFAULT_VALIDATION_PROMPT
    }
    return saved
  }
  let legacyPrompt: string | null = null
  try {
    const parsed: unknown = JSON.parse(read(KEYS.validationModes) ?? 'null')
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        if (item !== null && typeof item === 'object') {
          const prompt = (item as { prompt?: unknown }).prompt
          if (typeof prompt === 'string' && prompt.trim()) {
            if (!isOutdatedDefaultValidationPrompt(prompt)) {
              legacyPrompt = prompt
              break
            }
            legacyPrompt ??= prompt
          }
        }
      }
    }
  } catch {
    // 旧数据无法解析时直接使用默认值
  }
  const prompt =
    legacyPrompt && !isOutdatedDefaultValidationPrompt(legacyPrompt)
      ? legacyPrompt
      : getDefaultConfig().validationPrompt
  write(KEYS.validationPrompt, prompt)
  return prompt
}

/** 校验模式列表：格式错误或字段不全的条目直接丢弃 */
const initialValidationModes = (): ValidationMode[] => {
  try {
    return normalizeValidationModes(JSON.parse(read(KEYS.validationModes) ?? 'null'))
  } catch {
    return []
  }
}

/** 选中的校验模式必须仍然存在；否则新对话回到普通模型 */
const initialValidationModeId = (modes: ValidationMode[]): string | null => {
  const saved = read(KEYS.validationModeId)
  return saved && modes.some((mode) => mode.id === saved) ? saved : null
}

/** 本机保存的模型参数，设置弹窗的「模型设置」「校验模式」分组读写这里 */
export const useModelConfig = create<ModelConfig>(() => {
  const validationModes = initialValidationModes()
  const defaults = getDefaultConfig()
  return {
    model: initialModel(),
    maxTokens: initialMaxTokens(),
    systemPrompt: initialSystemPrompt(),
    temperature: initialTemperature(),
    autoContinue: initialAutoContinue(),
    zhipuParseTool: initialZhipuParseTool(),
    reasoningEffort: initialReasoningEffort(),
    searchCount: initialSearchCount(),
    searchNeedContent: initialSearchNeedContent(),
    searchMaxRounds: initialNumber(
      KEYS.searchMaxRounds,
      defaults.searchMaxRounds,
      MODEL_CONFIG_LIMITS.searchMaxRounds
    ),
    sessionCacheLimit: initialNumber(
      KEYS.sessionCacheLimit,
      defaults.sessionCacheLimit,
      MODEL_CONFIG_LIMITS.sessionCacheLimit
    ),
    safetyCheckLevel: initialSafetyCheckLevel(),
    fileRetryLimit: initialNumber(
      KEYS.fileRetryLimit,
      defaults.fileRetryLimit,
      MODEL_CONFIG_LIMITS.fileRetryLimit
    ),
    fileRetryBaseDelay: initialNumber(
      KEYS.fileRetryBaseDelay,
      defaults.fileRetryBaseDelay,
      MODEL_CONFIG_LIMITS.fileRetryBaseDelay
    ),
    validationPrompt: initialValidationPrompt(),
    validationModes,
    validationModeId: initialValidationModeId(validationModes),
  }
})

/** 请求与缓存实际使用的参数：系统提示词留空时回落到内置默认值；旧版默认校验提示词回落到当前默认值 */
export const getModelConfig = (): ModelConfig => {
  const config = useModelConfig.getState()
  const next = config.systemPrompt.trim()
    ? config
    : { ...config, systemPrompt: DEFAULT_MODEL_CONFIG.systemPrompt }
  return isOutdatedDefaultValidationPrompt(next.validationPrompt)
    ? { ...next, validationPrompt: DEFAULT_VALIDATION_PROMPT }
    : next
}

export const setModel = (model: ChatModel) => {
  write(KEYS.model, model)
  useModelConfig.setState({ model })
}

/** 设置若干模型的输出上限：同一厂商的模型在设置页共用一行，一次写入这一组模型 */
export const setMaxTokens = (models: readonly ChatModel[], maxTokens: number) => {
  const value = clamp(maxTokens, MODEL_CONFIG_LIMITS.maxTokens)
  const next = { ...useModelConfig.getState().maxTokens }
  for (const model of models) {
    next[model] = value
  }
  write(KEYS.maxTokens, JSON.stringify(next))
  useModelConfig.setState({ maxTokens: next })
}

export const setSystemPrompt = (systemPrompt: string) => {
  write(KEYS.systemPrompt, systemPrompt)
  useModelConfig.setState({ systemPrompt })
}

/** 校验提示词：所有校验模式共用；留空时请求回落到内置默认值 */
export const setValidationPrompt = (validationPrompt: string) => {
  write(KEYS.validationPrompt, validationPrompt)
  useModelConfig.setState({ validationPrompt })
}

export const setTemperature = (temperature: number) => {
  const rounded = Math.round(temperature * 10) / 10
  const value = Math.min(
    Math.max(rounded, MODEL_CONFIG_LIMITS.temperature.min),
    MODEL_CONFIG_LIMITS.temperature.max
  )
  write(KEYS.temperature, String(value))
  useModelConfig.setState({ temperature: value })
}

export const setReasoningEffort = (reasoningEffort: ReasoningEffort) => {
  write(KEYS.reasoningEffort, reasoningEffort)
  useModelConfig.setState({ reasoningEffort })
}

/** 自动续写开关：关闭后输出被截断也不自动继续，仍可手动点击「继续生成」 */
export const setAutoContinue = (autoContinue: boolean) => {
  write(KEYS.autoContinue, String(autoContinue))
  useModelConfig.setState({ autoContinue })
}

export const setZhipuParseTool = (zhipuParseTool: ZhipuParseTool) => {
  write(KEYS.zhipuParseTool, zhipuParseTool)
  useModelConfig.setState({ zhipuParseTool })
}

export const setSearchCount = (searchCount: number) => {
  const value = clamp(searchCount, MODEL_CONFIG_LIMITS.searchCount)
  write(KEYS.searchCount, String(value))
  useModelConfig.setState({ searchCount: value })
}

export const setSearchNeedContent = (searchNeedContent: boolean) => {
  write(KEYS.searchNeedContent, String(searchNeedContent))
  useModelConfig.setState({ searchNeedContent })
}

export const setSearchMaxRounds = (searchMaxRounds: number) => {
  const value = clamp(searchMaxRounds, MODEL_CONFIG_LIMITS.searchMaxRounds)
  write(KEYS.searchMaxRounds, String(value))
  useModelConfig.setState({ searchMaxRounds: value })
}

export const setSessionCacheLimit = (sessionCacheLimit: number) => {
  const value = clamp(sessionCacheLimit, MODEL_CONFIG_LIMITS.sessionCacheLimit)
  write(KEYS.sessionCacheLimit, String(value))
  useModelConfig.setState({ sessionCacheLimit: value })
}

export const setSafetyCheckLevel = (safetyCheckLevel: SafetyCheckLevel) => {
  write(KEYS.safetyCheckLevel, safetyCheckLevel)
  useModelConfig.setState({ safetyCheckLevel })
}

export const setFileRetryLimit = (fileRetryLimit: number) => {
  const value = clamp(fileRetryLimit, MODEL_CONFIG_LIMITS.fileRetryLimit)
  write(KEYS.fileRetryLimit, String(value))
  useModelConfig.setState({ fileRetryLimit: value })
}

export const setFileRetryBaseDelay = (fileRetryBaseDelay: number) => {
  const value = clamp(fileRetryBaseDelay, MODEL_CONFIG_LIMITS.fileRetryBaseDelay)
  write(KEYS.fileRetryBaseDelay, String(value))
  useModelConfig.setState({ fileRetryBaseDelay: value })
}

/** 保存校验模式列表；当前选中的模式被删除时同时清除选择 */
const saveValidationModes = (validationModes: ValidationMode[]) => {
  write(KEYS.validationModes, validationModes.length > 0 ? JSON.stringify(validationModes) : null)
  const current = useModelConfig.getState().validationModeId
  const validationModeId = validationModes.some((mode) => mode.id === current) ? current : null
  if (validationModeId !== current) {
    write(KEYS.validationModeId, null)
  }
  useModelConfig.setState({ validationModes, validationModeId })
}

/** 新增校验模式：当前模型作答，另配一个模型校验；返回新模式 ID 供设置界面定位 */
export const addValidationMode = (): string => {
  const { validationModes, model } = useModelConfig.getState()
  const answerer = model
  // 校验模型优先取另一个 DeepSeek 模型，只有一个 Key 时也能直接使用
  const validator: ChatModel = answerer === 'deepseek-flash' ? 'deepseek-v4-pro' : 'deepseek-flash'
  const mode: ValidationMode = {
    id: createId(),
    name: translate('settingsValidationDefaultName', { index: validationModes.length + 1 }),
    models: [answerer, validator],
    reasoningEfforts: [DEFAULT_VALIDATION_REASONING_EFFORT, DEFAULT_VALIDATION_REASONING_EFFORT],
    maxRounds: DEFAULT_VALIDATION_ROUNDS,
  }
  saveValidationModes([...validationModes, mode])
  return mode.id
}

/** 修改单个校验模式：名称截断，模型数量与轮数夹到允许范围 */
export const updateValidationMode = (
  id: string,
  update: (mode: ValidationMode) => ValidationMode
) => {
  const validationModes = useModelConfig.getState().validationModes.map((mode) => {
    if (mode.id !== id) {
      return mode
    }
    const next = update(mode)
    const models = next.models.slice(0, VALIDATION_MODE_LIMITS.models.max)
    return {
      ...next,
      id,
      name: next.name.slice(0, 60),
      models,
      // 推理程度与模型逐行对齐：增删模型或旧数据缺字段时补齐默认 max
      reasoningEfforts: models.map((_, index) =>
        normalizeValidationReasoningEffort(next.reasoningEfforts?.[index])
      ),
      maxRounds: clamp(next.maxRounds, VALIDATION_MODE_LIMITS.maxRounds),
    }
  })
  saveValidationModes(validationModes)
}

export const removeValidationMode = (id: string) => {
  saveValidationModes(useModelConfig.getState().validationModes.filter((mode) => mode.id !== id))
}

/** 新对话使用的校验模式；null 表示普通模型 */
export const setValidationModeId = (id: string | null) => {
  const validationModeId =
    id && useModelConfig.getState().validationModes.some((mode) => mode.id === id) ? id : null
  write(KEYS.validationModeId, validationModeId)
  useModelConfig.setState({ validationModeId })
}

/**
 * 恢复默认值：清掉本机保存的键（含旧版搜索设置），
 * 再按「保存的默认设置」（没有保存过时为内置默认值）重置。校验模式是配置内容，不受影响。
 */
export const resetModelConfig = () => {
  Object.values(KEYS)
    .filter((key) => key !== KEYS.validationModes && key !== KEYS.validationModeId)
    .forEach((key) => write(key, null))
  LEGACY_KEYS.forEach((key) => write(key, null))
  const { validationModes, validationModeId } = useModelConfig.getState()
  const defaults = getDefaultConfig()
  // 把默认校验提示词写回，避免下次加载又从旧校验模式的 prompt 迁移一次
  write(KEYS.validationPrompt, defaults.validationPrompt)
  useModelConfig.setState({ ...defaults, validationModes, validationModeId })
}

/**
 * 把当前设置保存为默认设置：之后「恢复默认设置」与重新打开页面都按这份取值。
 * 校验模式列表是配置内容，不写入默认设置；校验提示词作为设置项写入。
 */
export const saveCurrentAsDefaults = () => {
  const defaults: ModelConfig = {
    ...useModelConfig.getState(),
    validationModes: [],
    validationModeId: null,
  }
  write(DEFAULTS_KEY, JSON.stringify(defaults))
}
