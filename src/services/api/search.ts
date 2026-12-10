import { getAbortReason } from '../../utils/abort.js'
import { isWebUrl } from '../../utils/url.js'
import { API_ORIGIN, ApiError, request } from './client.js'

/**
 * DeepSeek 搜索 / 抓取接口（工具 API），供客户端工具调用使用：
 * - 搜索：POST {API_ORIGIN}/v1/tools/search
 * - 抓取：POST {API_ORIGIN}/v1/tools/fetch
 * 鉴权与对话接口相同（Authorization: Bearer {DeepSeek API Key}），按成功请求计费。
 * 文档：https://api-docs.deepseek.com/zh-cn/guides/search
 */

/** 搜索接口支持的返回条数 */
export const SEARCH_COUNT_LIMITS = { min: 1, max: 50 } as const

/** 搜索关键词与原始问题的最大字符数 */
const MAX_QUERY_CHARS = 128

/** 单条搜索结果正文最多保留的字符数，避免上下文被正文占满 */
const MAX_RESULT_CONTENT_CHARS = 2_000

/** 抓取网页正文最多保留的字符数，与智谱阅读接口保持一致 */
export const MAX_FETCH_CONTENT_CHARS = 12_000

/** 408 / 429 / 5xx 时等待后重试一次 */
const RETRY_LIMIT = 1
const RETRY_DELAY_MS = 1_000

/** 搜索接口返回的一条结果（字段已转成驼峰） */
export type WebSearchApiResult = {
  title: string
  url: string
  /** 适合界面展示的短摘要（约 100–200 字） */
  snippet: string
  /** 适合模型阅读的长摘要（约 600–800 字） */
  summary: string
  /** 网页正文；need_content 为 false 或抓不到正文时为空串 */
  content: string
  siteName: string | null
  siteIcon: string | null
  /** RFC 3339 的发布时间，未知时为 null */
  publishedAt: string | null
  /** 0–3 的相关性分数，1.5 及以上为高质量结果 */
  rerankScore: number
  /** -1–4 的权威度，3 及以上为高权威来源 */
  authority: number
}

/** 抓取接口返回的网页 */
export type FetchedWebPage = {
  url: string
  title: string
  content: string
}

export type SearchWebOptions = {
  query: string
  count: number
  needContent: boolean
  /** 触发本次搜索的用户原始问题，可提升查询理解 */
  oriQuestion?: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const isString = (value: unknown): value is string => typeof value === 'string'

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value)

/** 按字符（而非 UTF-16 单元）截断，避免把代理对切成两半 */
const truncate = (text: string, limit: number) => {
  const chars = Array.from(text)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : text
}

/** 硬截断到 API 限制的字符数，不追加省略号（如 ori_question 必须为 1–128 字符） */
const limitChars = (text: string, limit: number) => Array.from(text).slice(0, limit).join('')

/** 读取 JSON 响应体；非 JSON 或非对象按协议错误处理 */
const readJsonBody = async (response: Response) => {
  const raw = await response.text()
  let body: unknown
  try {
    body = JSON.parse(raw)
  } catch {
    throw new ApiError('protocol', raw)
  }
  if (!isRecord(body)) {
    throw new ApiError('protocol', raw)
  }
  return body
}

/** 接口建议对 408、429、5xx 等待后重试；其他 4xx 不改请求重试无意义 */
const isRetryableStatus = (status: number | undefined) =>
  status === 408 || status === 429 || (status ?? 0) >= 500

/** 等待重试间隔；中止时立即抛出 signal 的原因 */
const waitRetry = (signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(getAbortReason(signal))
      return
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, RETRY_DELAY_MS)
    function onAbort() {
      clearTimeout(timer)
      reject(getAbortReason(signal))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })

/** 调用工具 API：带上 DeepSeek 鉴权头，可重试的错误等待后重试一次 */
const postTool = async (
  apiKey: string,
  path: string,
  body: unknown,
  signal: AbortSignal
): Promise<Record<string, unknown>> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const response = await request(`${API_ORIGIN}/v1/tools/${path}`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal,
      })
      return await readJsonBody(response)
    } catch (error) {
      if (
        attempt >= RETRY_LIMIT ||
        signal.aborted ||
        !(error instanceof ApiError) ||
        !isRetryableStatus(error.status)
      ) {
        throw error
      }
      await waitRetry(signal)
    }
  }
}

/** 搜索接口返回的一条结果转成内部结构；必要字段缺失时丢弃该条 */
const toResult = (value: unknown): WebSearchApiResult | null => {
  if (
    !isRecord(value) ||
    !isString(value.title) ||
    !isString(value.url) ||
    !isWebUrl(value.url)
  ) {
    return null
  }
  return {
    title: value.title,
    url: value.url,
    snippet: isString(value.snippet) ? value.snippet : '',
    summary: isString(value.summary) ? value.summary : '',
    content: isString(value.content)
      ? truncate(value.content.trim(), MAX_RESULT_CONTENT_CHARS)
      : '',
    siteName: typeof value.site_name === 'string' ? value.site_name : null,
    siteIcon: typeof value.site_icon === 'string' ? value.site_icon : null,
    publishedAt: typeof value.date === 'string' ? value.date : null,
    rerankScore: isFiniteNumber(value.rerank_score) ? value.rerank_score : 0,
    authority: isFiniteNumber(value.authority) ? value.authority : -1,
  }
}

/**
 * POST /v1/tools/search：搜索网页并返回结构化结果。
 * count 超出 1–50 时夹取；need_content 决定是否返回正文。
 */
export const searchWeb = async (
  apiKey: string,
  { query, count, needContent, oriQuestion }: SearchWebOptions,
  signal: AbortSignal
): Promise<WebSearchApiResult[]> => {
  const trimmed = query.trim()
  if (!trimmed) {
    throw new ApiError('http', 'search query is empty')
  }
  const body: Record<string, unknown> = {
    query: limitChars(trimmed, MAX_QUERY_CHARS),
    count: Number.isFinite(count)
      ? Math.min(Math.max(Math.round(count), SEARCH_COUNT_LIMITS.min), SEARCH_COUNT_LIMITS.max)
      : 10,
    need_content: needContent,
  }
  const original = oriQuestion?.trim()
  if (original) {
    body.ori_question = limitChars(original, MAX_QUERY_CHARS)
  }
  const response = await postTool(apiKey, 'search', body, signal)
  if (!Array.isArray(response.results)) {
    throw new ApiError('protocol', JSON.stringify(response))
  }
  return response.results.flatMap((item) => {
    const result = toResult(item)
    return result ? [result] : []
  })
}

/**
 * POST /v1/tools/fetch：抓取单个网页并返回 Markdown 正文。
 * 抓取失败由接口按 403 / 404 等状态返回，这里统一转成 ApiError。
 */
export const fetchWeb = async (
  apiKey: string,
  url: string,
  signal: AbortSignal
): Promise<FetchedWebPage> => {
  if (!isWebUrl(url)) {
    throw new ApiError('http', `url is not an HTTP or HTTPS URL: ${url}`)
  }
  const response = await postTool(apiKey, 'fetch', { url }, signal)
  const title = isString(response.title) ? response.title.trim() : ''
  const content = isString(response.content) ? response.content.trim() : ''
  if (!content) {
    throw new ApiError('protocol', JSON.stringify(response))
  }
  return {
    url,
    title: title || url,
    content: truncate(content, MAX_FETCH_CONTENT_CHARS),
  }
}
