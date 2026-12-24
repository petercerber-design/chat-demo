import type { TranslationMessage } from '../../i18n/index.js'
import type { ApiErrorKind } from '../api/client.js'
import { getSessionModel, getSessionProvider, type ModelProvider } from './models.js'
import type {
  ChatModel,
  MessageUsage,
  ServerToolBlock,
  StopDetails,
  StopReason,
  TextCitation,
} from '../api/types.js'

/**
 * 消息附件。id 是本地标识（IndexedDB files 表的主键，原件按它存储，所有引用同一 id 的消息共用一份），
 * 导入的附件沿用导出产物里的文件 ID；本地没有原件的附件只展示文件名，不进入请求。
 * serverId 是 Files API 返回的 file_id，导入的数据或尚未上传成功的文件为 null，发送前补传。
 */
export type FileAttachment = {
  id: string
  serverId: string | null
  /**
   * 智谱文件解析接口返回的纯文本：智谱 GLM 模型只接收文本，发送时把解析结果拼进提问。
   * 用 DeepSeek 上传的附件没有该字段。
   */
  parsedText?: string
  /** 当前 serverId 对应的上传图片已确认符合长边限制。旧记录缺少此字段。 */
  imageSizeChecked?: boolean
  name: string
  size: number
  /** 附件类别；导入时沿用归档的 is_image，不由 MIME 识别结果决定。 */
  isImage: boolean
  /** 具体 MIME；导入时没有原件或无法识别的为空字符串，不影响图片身份。 */
  mimeType: string
}

/** 本地消息的分支关系；字段缺省时按线性消息列表处理。 */
type MessageBranch = {
  parentId?: string | null
  /** 当前选中的下一条消息；切换版本时保留每条分支原有的选择。 */
  selectedChildId?: string
}

/** 智谱 web_fetch 读取的网页正文；DeepSeek 由服务端 read_url 工具处理，不使用该字段。 */
export type WebFetchPage = {
  url: string
  title: string
  content: string
}

export type UserMessage = MessageBranch & {
  id: string
  role: 'user'
  content: string
  files: FileAttachment[]
  /** 提问中链接的网页读取结果，历史请求沿用；字段缺省的旧消息表示未读取过链接。 */
  webFetches?: WebFetchPage[]
  createdAt: number
}

/**
 * 思考块：thinking_delta 累积，签名随 signature_delta 到达。
 * DeepSeek 会丢弃历史轮次的思考，只回传续写前缀里带签名的思考；
 * 智谱 GLM 的保留式思考要求把完整思考原样回传（见 services/chat/zhipu.ts）。
 */
export type ThinkingPart = {
  type: 'thinking'
  thinking: string
  signature?: string
  /** content_block_start 的时间；没有事件时间的历史块缺省 */
  startedAt?: number
  /** content_block_stop（或回复结束）的时间 */
  endedAt?: number
  /** 仅有耗时、没有事件时间时保存秒数。 */
  elapsedSeconds?: number
}

/** 文本块：text_delta 累积，citations_delta 追加引用 */
export type TextPart = {
  type: 'text'
  text: string
  citations?: TextCitation[]
  /** 服务端提示文案，仅用于展示，不作为模型回答参与上下文或续写。 */
  isTemplate?: boolean
}

/** 服务端工具调用与结果块按协议原样保存；历史请求只回传 read_link 调用与结果 */
export type ServerToolPart = ServerToolBlock

/** 客户端搜索 / 抓取工具：由应用调用 DeepSeek Search / Fetch API 执行 */
export type ClientToolName = 'web_search' | 'fetch'

/** 客户端工具调用块：id 与工具结果的 tool_use_id 对应 */
export type ClientToolUsePart = {
  type: 'tool_use'
  id: string
  /** web_search 或 fetch；未知名称按执行失败处理 */
  name: string
  input: { query?: string; url?: string }
  /** Anthropic 流式参数片段，content_block_stop 时解析成 input */
  partialJson?: string
}

/** 搜索结果里需要展示与回传模型的字段；正文只保留截断后的内容 */
export type ClientSearchResult = {
  title: string
  url: string
  snippet: string
  /** 供模型阅读的长摘要 */
  summary: string
  /** 网页正文；need_content 为 false 时为空串 */
  content: string
  siteName: string | null
  siteIcon: string | null
  publishedAt: string | null
}

/** 客户端工具结果块：内容回传给模型，results / page 供界面展示 */
export type ClientToolResultPart = {
  type: 'tool_result'
  tool_use_id: string
  name: string
  /** 执行失败时结果为错误说明，模型可据此改用其他方式回答 */
  isError: boolean
  /** 错误说明（isError 为 true 时） */
  message?: string
  /** web_search 的结果列表 */
  results?: ClientSearchResult[]
  /** fetch 抓取到的网页正文 */
  page?: { url: string; title: string; content: string }
}

export type ReplyBlock =
  | ThinkingPart
  | TextPart
  | ServerToolPart
  | ClientToolUsePart
  | ClientToolResultPart

/**
 * pending：已发出请求，还没收到事件；streaming：正在接收；
 * done：收到 message_stop；stopped：用户停止或页面关闭；error：请求或流出错
 */
export type ReplyStatus = 'pending' | 'streaming' | 'done' | 'stopped' | 'error'

/** 校验过程的一步：作答 / 修改回答，或某个校验模型给出的评审 */
export type ValidationTurn = {
  /** 轮次，从 1 开始 */
  round: number
  /** 该步骤使用的模型 */
  model: ChatModel
  /** answer：作答或修改回答；check：校验模型的评审 */
  kind: 'answer' | 'check'
  /**
   * 该步骤的思考过程，展示时默认折叠。
   * 思考只在同一条线程里回传给生成它的同一个模型（保留式思考，与普通回答一致），
   * 不会进入别的模型或校验包。
   */
  thinking: string
  /** 回答正文（answer）或评审意见（check） */
  text: string
  /** 校验结论；仅 check 步骤有 */
  passed?: boolean
  /** 该步骤正在生成（只有进行中的最后一步为 true） */
  streaming?: boolean
  /** 正在输出思考、还没有正文：流式期间展开思考，开始正文或步骤结束后收起 */
  thinkingStreaming?: boolean
  /**
   * 该步骤的累计用量（含工具往返的多次请求）。
   * 首轮作答的用量已计入回答本身，这里留空，避免重复统计。
   */
  usage?: MessageUsage
  createdAt: number
}

export type AssistantMessage = MessageBranch & {
  id: string
  role: 'assistant'
  createdAt: number
  /** 未记录模型时为 null，续写使用所在会话的模型。 */
  model: ChatModel | null
  /** 请求时是否开启深度思考 */
  thinking?: boolean
  /** 请求时是否声明 deepseek_web_search；关闭时仍声明 deepseek_read_url */
  search?: boolean
  /** 本轮请求的系统信息快照；各回答版本独立保存，续写沿用。历史消息中缺省的快照保持为空。 */
  latestReminder?: string
  /** 校验模式的执行进度：重新生成后重新记录 */
  validation?: {
    /** 当前轮次，从 1 开始 */
    round: number
    maxRounds: number
    /** 正在校验的模型；修改回答时为作答模型 */
    model: ChatModel
    /** 已通过校验 */
    passed: boolean
    /** 正在按校验意见修改回答 */
    revising?: boolean
  }
  /** 校验过程记录：每一轮作答 / 校验的思考与正文，按执行顺序排列 */
  validationTurns?: ValidationTurn[]
  /**
   * 是否可以作为「简单」续写前缀（纯思考 + 正文）。
   * 含客户端工具往返或被校验修改过的回复为 false：续写时改为重发整条往返，
   * 再把末尾已生成的内容作为 assistant 前缀（见 services/chat/reply.ts 的 canContinueReply）。
   */
  prefix: boolean
  status: ReplyStatus
  /** 可识别的内容块按接收顺序排列；续写产生的块追加在已有块之后 */
  blocks: ReplyBlock[]
  stopReason?: StopReason
  stopDetails?: StopDetails
  /**
   * 最近一次请求的用量（服务端返回）：输入 + 输出即当前上下文长度，
   * 上下文占比与历史导出的 accumulated_token_usage 都用这一份。
   */
  usage?: MessageUsage
  /**
   * 同一条回答所有请求的累计用量：首轮、每次工具往返、自动续写与手动「继续生成」之和，
   * 用于 token 统计与费用估算；归档导入的历史没有该字段，统计时回落到 usage。
   */
  usageTotal?: MessageUsage
  /**
   * 百炼 PDF 文档解析页数累计：每条包含 PDF 的请求按响应顶层 x_tools.pdf_page_parser.count 相加，
   * 用于把解析费（0.02 元/页）计入成本；其他服务商不产生该字段。
   */
  pdfPages?: number
  error?: {
    /** upload：发送前补传附件失败，请求没有发出 */
    kind: ApiErrorKind | 'upload'
    message: string
    status?: number
    localMessage?: TranslationMessage
    /** 仅 upload：重新上传是否可能成功（网络、限流、服务端繁忙）；过大、格式不支持为 false */
    retryable?: boolean
  }
}

export type Message = UserMessage | AssistantMessage

export type Session = {
  id: string
  title: string
  /** 会话使用的服务商；旧数据缺省时按 deepseek 处理。 */
  provider?: ModelProvider
  /** 会话使用的模型；旧数据缺省时按 deepseek-v4-pro 处理。 */
  model?: ChatModel
  /** 会话使用的校验模式；null 或未记录表示使用普通模型。 */
  validationModeId?: string | null
  createdAt: number
  updatedAt: number
  /** 包含所有分支的消息，按创建顺序存储。 */
  messages: Message[]
  /** undefined 表示线性消息列表；null 表示空会话。 */
  rootMessageId?: string | null
}

/** 会话列表元数据；消息只在打开会话时加载。模型字段保证有值，旧记录读取时补默认值。 */
export type SessionSummary = Pick<Session, 'id' | 'title' | 'createdAt' | 'updatedAt'> & {
  provider: ModelProvider
  model: ChatModel
  validationModeId: string | null
}

export type SessionMeta = Pick<Session, 'id' | 'title' | 'createdAt' | 'updatedAt'> & {
  provider?: ModelProvider
  model?: ChatModel
  validationModeId?: string | null
}

/** 显式提取字段，避免将完整会话的消息带进列表。旧记录没有模型字段时按 DeepSeek V4 Pro 处理。 */
export const toSessionSummary = (session: SessionMeta): SessionSummary => ({
  id: session.id,
  title: session.title,
  createdAt: session.createdAt,
  updatedAt: session.updatedAt,
  provider: getSessionProvider(session),
  model: getSessionModel(session),
  validationModeId: session.validationModeId ?? null,
})
