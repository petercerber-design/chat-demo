import { create } from 'zustand'
import type { TtsVoice } from './api/speech.js'
import type { ModelProvider } from './chat/models.js'
import { normalizeLocation, type UserLocation } from './location.js'

export type Locale = 'zh-CN' | 'en-US'

/** 主题偏好；默认跟随系统 */
export type ThemePreference = 'light' | 'dark' | 'system'

/** 本机设置，存 localStorage：四家服务商的 API Key、语言、主题、位置、朗读音色、深度思考与智能搜索开关、侧边栏收起状态 */
type Settings = {
  /** DeepSeek API Key，语音功能也使用它 */
  apiKey: string | null
  /** 智谱 API Key */
  zhipuApiKey: string | null
  /** 百炼（阿里云）API Key：需为华北2（北京）地域创建 */
  bailianApiKey: string | null
  /** Kimi（月之暗面）API Key：需在国内站 platform.kimi.com 创建 */
  kimiApiKey: string | null
  locale: Locale
  themePreference: ThemePreference
  location: UserLocation | null
  ttsVoice: TtsVoice
  thinking: boolean
  search: boolean
  siderCollapsed: boolean
}

const KEYS = {
  apiKey: 'chat-demo:api-key',
  zhipuApiKey: 'chat-demo:zhipu-api-key',
  bailianApiKey: 'chat-demo:bailian-api-key',
  kimiApiKey: 'chat-demo:kimi-api-key',
  locale: 'chat-demo:locale',
  location: 'chat-demo:location',
  themePreference: 'chat-demo:theme-preference',
  ttsVoice: 'chat-demo:tts-voice',
  thinking: 'chat-demo:thinking',
  search: 'chat-demo:search',
  siderCollapsed: 'chat-demo:sider-collapsed',
} as const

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

/** 位置选择模式跟随浏览器语言，与应用内选择的界面语言无关。 */
export const isChineseBrowser = (): boolean =>
  (typeof navigator === 'undefined' ? 'zh' : navigator.language).toLowerCase().startsWith('zh')

const initialLocale = (): Locale => {
  const saved = read(KEYS.locale)
  if (saved === 'zh-CN' || saved === 'en-US') {
    return saved
  }
  return isChineseBrowser() ? 'zh-CN' : 'en-US'
}

const initialLocation = (): UserLocation | null => {
  try {
    const location = normalizeLocation(JSON.parse(read(KEYS.location) ?? 'null'))
    if (!location) {
      return null
    }
    return isChineseBrowser()
      ? location.region === 'CN' && location.province
        ? location
        : null
      : { region: location.region }
  } catch {
    return null
  }
}

/** 未保存过时跟随系统 */
const initialThemePreference = (): ThemePreference => {
  const saved = read(KEYS.themePreference)
  return saved === 'light' || saved === 'dark' ? saved : 'system'
}

/** 未保存过时使用服务端默认音色 stella（海星） */
const initialTtsVoice = (): TtsVoice => (read(KEYS.ttsVoice) === 'tide' ? 'tide' : 'stella')

export const useSettings = create<Settings>(() => ({
  apiKey: read(KEYS.apiKey),
  zhipuApiKey: read(KEYS.zhipuApiKey),
  bailianApiKey: read(KEYS.bailianApiKey),
  kimiApiKey: read(KEYS.kimiApiKey),
  locale: initialLocale(),
  location: initialLocation(),
  themePreference: initialThemePreference(),
  ttsVoice: initialTtsVoice(),
  thinking: read(KEYS.thinking) === 'true',
  search: read(KEYS.search) === 'true',
  siderCollapsed: read(KEYS.siderCollapsed) === 'true',
}))

export const setLocale = (locale: Locale) => {
  write(KEYS.locale, locale)
  useSettings.setState({ locale })
}

export const setLocation = (value: UserLocation | null) => {
  const location = normalizeLocation(value)
  write(KEYS.location, location ? JSON.stringify(location) : null)
  useSettings.setState({ location })
}

export const setThemePreference = (themePreference: ThemePreference) => {
  write(KEYS.themePreference, themePreference)
  useSettings.setState({ themePreference })
}

export const setTtsVoice = (ttsVoice: TtsVoice) => {
  write(KEYS.ttsVoice, ttsVoice)
  useSettings.setState({ ttsVoice })
}

/** 各服务商的 API Key 在设置里的字段名：查表避免新增服务商时静默回落到 DeepSeek Key */
const API_KEY_FIELDS: Record<
  ModelProvider,
  'apiKey' | 'zhipuApiKey' | 'bailianApiKey' | 'kimiApiKey'
> = {
  deepseek: 'apiKey',
  zhipu: 'zhipuApiKey',
  bailian: 'bailianApiKey',
  kimi: 'kimiApiKey',
}

/** 按服务商读取 API Key；语音等 DeepSeek 专有能力固定使用 DeepSeek Key。 */
export const getProviderApiKey = (
  state: Pick<Settings, 'apiKey' | 'zhipuApiKey' | 'bailianApiKey' | 'kimiApiKey'>,
  provider: ModelProvider
): string | null => state[API_KEY_FIELDS[provider]]

export const setApiKey = (provider: ModelProvider, apiKey: string | null) => {
  const field = API_KEY_FIELDS[provider]
  write(KEYS[field], apiKey)
  useSettings.setState({ [field]: apiKey } as Pick<Settings, typeof field>)
}

export const setThinking = (thinking: boolean) => {
  write(KEYS.thinking, String(thinking))
  useSettings.setState({ thinking })
}

export const setSearch = (search: boolean) => {
  write(KEYS.search, String(search))
  useSettings.setState({ search })
}

export const setSiderCollapsed = (siderCollapsed: boolean) => {
  write(KEYS.siderCollapsed, String(siderCollapsed))
  useSettings.setState({ siderCollapsed })
}
