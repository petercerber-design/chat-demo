import type { ChatModel } from '../api/types.js'
import { isBailianModel, isKimiModel, isZhipuModel, KIMI_MODEL, ZHIPU_MODEL } from '../api/types.js'

/** 模型服务商：DeepSeek 与百炼（Anthropic 兼容接口）、智谱与 Kimi（OpenAI 兼容接口）。 */
export type ModelProvider = 'deepseek' | 'zhipu' | 'bailian' | 'kimi'

/** 没有记录模型的旧会话按 DeepSeek V4 Pro 处理。 */
export const DEFAULT_MODEL: ChatModel = 'deepseek-v4-pro'
export const DEFAULT_MODEL_PROVIDER: ModelProvider = 'deepseek'

export type ModelOption = {
  provider: ModelProvider
  providerName: string
  model: ChatModel
}

/**
 * 可选模型及所属服务商，顺序即模型切换菜单的顺序。
 * 智谱接入 GLM-5.4 / GLM-5.3 / GLM-5.3-Flash；GLM-5.3-FlashX 已下线，旧会话仍按原模型继续请求。
 * 百炼接入 Qwen4-Max / Qwen3.8-Max / Qwen3.8-Flash（华北2·北京，Anthropic 兼容接口）。
 * Kimi 接入 Kimi K3.1 Pro 与 Kimi K3.2 Flash（OpenAI 兼容的 Chat Completions 接口，始终开启思考）。
 */
export const MODEL_OPTIONS: readonly ModelOption[] = [
  { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-flash' },
  { provider: 'deepseek', providerName: 'DeepSeek', model: 'deepseek-v4-pro' },
  { provider: 'zhipu', providerName: '智谱', model: ZHIPU_MODEL },
  { provider: 'zhipu', providerName: '智谱', model: 'glm-5.3' },
  { provider: 'zhipu', providerName: '智谱', model: 'glm-5.3-flash' },
  { provider: 'bailian', providerName: '百炼', model: 'qwen4-max' },
  { provider: 'bailian', providerName: '百炼', model: 'qwen3.8-max' },
  { provider: 'bailian', providerName: '百炼', model: 'qwen3.8-flash' },
  { provider: 'kimi', providerName: 'Kimi', model: KIMI_MODEL },
  { provider: 'kimi', providerName: 'Kimi', model: 'kimi-k3.2-flash' },
]

const CHAT_MODELS: readonly string[] = MODEL_OPTIONS.map((option) => option.model)

export const MODEL_PROVIDER_NAMES: Record<ModelProvider, string> = {
  deepseek: 'DeepSeek',
  zhipu: '智谱',
  bailian: '百炼',
  kimi: 'Kimi',
}

export const isChatModel = (value: unknown): value is ChatModel =>
  typeof value === 'string' && CHAT_MODELS.includes(value)

/**
 * 模型所属服务商；按模型查找，便于以后接入其他服务商。
 * 已从菜单下线但仍保留在类型里的智谱模型（如 GLM-5.3-FlashX）按智谱处理。
 */
export const providerOf = (model: ChatModel): ModelProvider =>
  MODEL_OPTIONS.find((option) => option.model === model)?.provider ??
  (isZhipuModel(model)
    ? 'zhipu'
    : isBailianModel(model)
      ? 'bailian'
      : isKimiModel(model)
        ? 'kimi'
        : DEFAULT_MODEL_PROVIDER)

/** 旧会话缺省按 DeepSeek V4 Pro 处理。 */
export const getSessionModel = (session: { model?: ChatModel }): ChatModel =>
  session.model ?? DEFAULT_MODEL

export const getSessionProvider = (session: {
  provider?: ModelProvider
  model?: ChatModel
}): ModelProvider => session.provider ?? providerOf(getSessionModel(session))

export const getProviderName = (provider: ModelProvider): string => MODEL_PROVIDER_NAMES[provider]
