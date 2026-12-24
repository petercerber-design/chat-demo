import { translate } from '../../i18n/index.js'
import { getAbortReason } from '../../utils/abort.js'
import { fetchWeb, searchWeb, type WebSearchApiResult } from '../api/search.js'
import type { ClientToolDefinition } from '../api/types.js'
import type { KimiFunctionTool } from '../api/kimi.js'
import type { ZhipuFunctionTool } from '../api/zhipu.js'
import type { ClientSearchResult, ClientToolResultPart, ClientToolUsePart } from './types.js'

/**
 * 客户端搜索 / 抓取工具：模型通过工具调用请求，应用执行后把结果作为工具结果回传。
 * 执行体固定为 DeepSeek Search / Fetch API（固定使用 DeepSeek API Key），
 * deepseek-flash 仍使用服务端联网工具，不走这里。
 */

/** 工具名称；Anthropic 与 OpenAI 兼容接口共用 */
export const SEARCH_TOOL_NAME = 'web_search'
export const FETCH_TOOL_NAME = 'fetch'

const SEARCH_DESCRIPTION =
  'Search the web and return ranked results (title, URL, snippet, summary and optional page content). Use it when the answer needs current or external information.'

const FETCH_DESCRIPTION =
  'Fetch one web page by URL and return its title and Markdown content. Use it to read a link from the user or a page found by web_search.'

const SEARCH_PARAMETERS: ClientToolDefinition['input_schema'] = {
  type: 'object',
  properties: {
    query: {
      type: 'string',
      description: 'Search query, in the language that will find the best results.',
    },
  },
  required: ['query'],
}

const FETCH_PARAMETERS: ClientToolDefinition['input_schema'] = {
  type: 'object',
  properties: {
    url: {
      type: 'string',
      description: 'HTTP or HTTPS URL of the page to read.',
    },
  },
  required: ['url'],
}

/** Anthropic 兼容接口的函数工具定义 */
const SEARCH_TOOL: ClientToolDefinition = {
  name: SEARCH_TOOL_NAME,
  description: SEARCH_DESCRIPTION,
  input_schema: SEARCH_PARAMETERS,
}

const FETCH_TOOL: ClientToolDefinition = {
  name: FETCH_TOOL_NAME,
  description: FETCH_DESCRIPTION,
  input_schema: FETCH_PARAMETERS,
}

/**
 * 与 deepseek-flash 的 `deepseek_read_url` 一致：抓取工具始终声明，
 * 搜索工具只在开启智能搜索时声明。
 */
export const getClientTools = (search: boolean): ClientToolDefinition[] =>
  search ? [SEARCH_TOOL, FETCH_TOOL] : [FETCH_TOOL]

const ZHIPU_SEARCH_TOOL: ZhipuFunctionTool = {
  type: 'function',
  function: {
    name: SEARCH_TOOL_NAME,
    description: SEARCH_DESCRIPTION,
    parameters: SEARCH_PARAMETERS,
  },
}

const ZHIPU_FETCH_TOOL: ZhipuFunctionTool = {
  type: 'function',
  function: {
    name: FETCH_TOOL_NAME,
    description: FETCH_DESCRIPTION,
    parameters: FETCH_PARAMETERS,
  },
}

/** 智谱 OpenAI 兼容接口的工具定义，声明规则与 Anthropic 一致 */
export const getZhipuTools = (search: boolean): ZhipuFunctionTool[] =>
  search ? [ZHIPU_SEARCH_TOOL, ZHIPU_FETCH_TOOL] : [ZHIPU_FETCH_TOOL]

const KIMI_SEARCH_TOOL: KimiFunctionTool = {
  type: 'function',
  function: {
    name: SEARCH_TOOL_NAME,
    description: SEARCH_DESCRIPTION,
    parameters: SEARCH_PARAMETERS,
  },
}

const KIMI_FETCH_TOOL: KimiFunctionTool = {
  type: 'function',
  function: {
    name: FETCH_TOOL_NAME,
    description: FETCH_DESCRIPTION,
    parameters: FETCH_PARAMETERS,
  },
}

/**
 * Kimi OpenAI 兼容接口的工具定义，与智谱一致；
 * strict 用服务端默认值（实测本应用的参数 schema 可以正常工作）。
 */
export const getKimiTools = (search: boolean): KimiFunctionTool[] =>
  search ? [KIMI_SEARCH_TOOL, KIMI_FETCH_TOOL] : [KIMI_FETCH_TOOL]

/** 执行工具所需参数：搜索条数、need_content 与提问文本都来自当前设置与本轮提问 */
export type ClientToolContext = {
  /** DeepSeek API Key：Search / Fetch API 固定使用它 */
  apiKey: string
  searchCount: number
  searchNeedContent: boolean
  /** 用户原始问题，作为 ori_question 帮助理解查询 */
  question: string
}

/** 单次工具结果的文本上限，避免一次搜索把上下文占满 */
const MAX_TOOL_TEXT_CHARS = 24_000

const capText = (text: string) => {
  const chars = Array.from(text)
  return chars.length > MAX_TOOL_TEXT_CHARS
    ? `${chars.slice(0, MAX_TOOL_TEXT_CHARS).join('')}\n…(truncated)`
    : text
}

const toClientResult = (result: WebSearchApiResult): ClientSearchResult => ({
  title: result.title,
  url: result.url,
  snippet: result.snippet,
  summary: result.summary,
  content: result.content,
  siteName: result.siteName,
  siteIcon: result.siteIcon,
  publishedAt: result.publishedAt,
})

const readInput = (use: ClientToolUsePart, key: 'query' | 'url') => {
  const value = use.input[key]
  return typeof value === 'string' ? value.trim() : ''
}

/**
 * 执行一次客户端工具调用。
 * 失败时返回 isError 的结果而不是抛出：模型可以看到错误说明并改用其他方式回答；
 * 用户停止生成时仍然抛出中止原因，由调用方按已停止收尾。
 */
export const executeClientTool = async (
  use: ClientToolUsePart,
  context: ClientToolContext,
  signal: AbortSignal
): Promise<ClientToolResultPart> => {
  const base = { type: 'tool_result' as const, tool_use_id: use.id, name: use.name }
  if (!context.apiKey.trim()) {
    return { ...base, isError: true, message: translate('searchMissingApiKey') }
  }
  try {
    if (use.name === SEARCH_TOOL_NAME) {
      const results = await searchWeb(
        context.apiKey,
        {
          query: readInput(use, 'query'),
          count: context.searchCount,
          needContent: context.searchNeedContent,
          oriQuestion: context.question,
        },
        signal
      )
      return { ...base, isError: false, results: results.map(toClientResult) }
    }
    if (use.name === FETCH_TOOL_NAME) {
      const page = await fetchWeb(context.apiKey, readInput(use, 'url'), signal)
      return { ...base, isError: false, page }
    }
    return { ...base, isError: true, message: `Unknown tool: ${use.name}` }
  } catch (error) {
    if (signal.aborted) {
      throw getAbortReason(signal)
    }
    return {
      ...base,
      isError: true,
      message: error instanceof Error ? error.message : String(error),
    }
  }
}

/** 搜索结果拼成回传模型的文本：标题、链接、站点、日期、摘要、概要，need_content 时附正文 */
const searchResultText = (results: ClientSearchResult[]) => {
  if (results.length === 0) {
    return 'No results found.'
  }
  return results
    .map((result, index) => {
      const lines = [`[${index + 1}] ${result.title}`, `URL: ${result.url}`]
      if (result.siteName) {
        lines.push(`Site: ${result.siteName}`)
      }
      if (result.publishedAt) {
        lines.push(`Published: ${result.publishedAt}`)
      }
      if (result.snippet) {
        lines.push(`Snippet: ${result.snippet}`)
      }
      if (result.summary) {
        lines.push(`Summary: ${result.summary}`)
      }
      if (result.content) {
        lines.push(`Content:\n${result.content}`)
      }
      return lines.join('\n')
    })
    .join('\n\n')
}

/** 工具结果回传给模型的文本；结果块按这个文本序列化 */
export const toToolResultText = (result: ClientToolResultPart): string => {
  if (result.isError) {
    return `Tool error: ${result.message ?? ''}`
  }
  if (result.name === FETCH_TOOL_NAME && result.page) {
    return capText(`[Page: ${result.page.title}] ${result.page.url}\n${result.page.content}`)
  }
  return capText(searchResultText(result.results ?? []))
}
