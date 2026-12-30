import { create } from 'zustand'
import { showToast } from '../../components/base/toastState.js'
import { getAbortReason, throwIfAborted } from '../../utils/abort.js'
import { createId } from '../../utils/id.js'
import { resizeUploadImage } from '../../utils/resizeUploadImage.js'
import { ApiError, streamMessage } from '../api/client.js'
import {
  isBailianModel,
  isKimiModel,
  isZhipuModel,
  BAILIAN_MODEL,
  KIMI_MODEL,
  ZHIPU_MODEL,
  type ChatModel,
  type CreateMessageRequest,
  type MessageParam,
  type MessageUsage,
} from '../api/types.js'
import { streamBailianMessage, type BailianMediaBlock } from '../api/bailian.js'
import { streamKimiMessage } from '../api/kimi.js'
import { streamZhipuMessage, type ReasoningEffort, type ZhipuMessage } from '../api/zhipu.js'
import { extractFileIds, getFileErrorCode, isRetryableApiError } from '../api/errors.js'
import {
  blobToBase64,
  cancelUpload,
  checkImageFileIds,
  describeUploadError,
  isPdfFile,
  uploadAttachment,
  useUploads,
  type UploadedFile,
} from '../attachments.js'
import { getProviderApiKey, useSettings } from '../settings.js'
import { appendBranch, getVisibleMessages, normalizeSession, selectVersion } from './branches.js'
import { getModelConfig, setModel, setValidationModeId, useModelConfig } from './config.js'
import * as db from './db.js'
import { getSessionModel, getSessionProvider, providerOf, type ModelProvider } from './models.js'
import { executeClientTool, getClientTools, getKimiTools, getZhipuTools } from './tools.js'
import {
  clearAllDrafts,
  clearDraft,
  clearSentDraft,
  getDraft,
  prepareDraftMessage,
  reuploadDraftAttachments,
} from './drafts.js'
import { createFlushScheduler } from './flushScheduler.js'
import { createLatestReminder } from './latestReminder.js'
import { showCompletionNotice } from './notifications.js'
import { addUsage, getModelInfo } from './tokens.js'
import {
  applyEvent,
  appendClientToolMessages,
  canContinueReply,
  FINAL_CONTINUE_INSTRUCTION,
  getAutoContinueRounds,
  getContextRounds,
  getPendingToolUses,
  getReplyAnswerText,
  getReplyGeneratedLength,
  getReplyText,
  settleReply,
  shouldAutoContinue,
  toRequestMessages,
} from './reply.js'
import {
  acquireStreamLock,
  getHeldStreamIds,
  postChatSync,
  subscribeChatSync,
} from './sync.js'
import {
  appendZhipuToolMessages,
  createZhipuRequest,
  getReplyReasoning,
  toZhipuMessages,
} from './zhipu.js'
import {
  appendBailianToolMessages,
  clampBailianMaxTokens,
  createBailianRequest,
  needsBailianMedia,
  toBailianMessages,
  toBailianTranscript,
} from './bailian.js'
import {
  appendKimiToolMessages,
  clampKimiMaxTokens,
  createKimiRequest,
  toKimiMessages,
  toKimiTranscript,
} from './kimi.js'
import { buildReplyView } from './view.js'
import {
  buildRevisionInstruction,
  buildRevisionSystemPrompt,
  buildValidationRequest,
  buildValidationSystemPrompt,
  findValidationMode,
  getValidationReasoningEffort,
  parseValidationVerdict,
  VALIDATION_MODE_LIMITS,
  type ValidationMode,
} from './validation.js'
import {
  toSessionSummary,
  type AssistantMessage,
  type FileAttachment,
  type Message,
  type Session,
  type SessionMeta,
  type SessionSummary,
  type UserMessage,
  type ValidationTurn,
} from './types.js'

/** 阅读链接始终开启，智能搜索开关控制是否另行声明搜索工具（含边想边搜）。 */
const serverTools = (search: boolean): CreateMessageRequest['tools'] => {
  const tools: CreateMessageRequest['tools'] = [
    { type: 'deepseek_read_url', name: 'deepseek_read_url' },
  ]
  if (search) {
    tools.push({ type: 'deepseek_web_search', name: 'deepseek_web_search' })
  }
  return tools
}

/**
 * DeepSeek 的问答扩展（服务端联网工具、会话标题 `title`、`latest_reminder`）只由 deepseek-flash 提供：
 * deepseek-v4-pro 声明联网工具、传 `title` 或 `latest_reminder` 都会报错，因此 flash 才用服务端扩展
 * （联网工具 + 首轮请求标题 + 用户元信息标记），其余模型改用客户端工具、本地标题且不传 `latest_reminder`。
 */
const supportsServerExtensions = (model: ChatModel) => model === 'deepseek-flash'

/** 允许自动补标题的请求；手动重命名后取消本轮标题写入，包含主动清空标题的情况。 */
const titleRequests = new Set<AbortController>()

/**
 * 服务端不返回标题时的兜底：首轮用提问文本（或首个附件名）截断作为会话标题。
 * 智谱、百炼与 Kimi 请求前直接使用；DeepSeek 在 flash 未返回标题时于收尾补齐。
 */
const createLocalTitle = ({ content, files }: UserMessage, limit = 40) => {
  const source = (content.trim() || files[0]?.name || '').replace(/\s+/g, ' ')
  return Array.from(source).slice(0, limit).join('')
}

/** 完成通知里展示的提问摘要：合并空白后截断；没有文字时退回附件名 */
const toNoticePreview = ({ content, files }: UserMessage, limit = 80) => {
  const text = (content || files.map((file) => file.name).join(', ')).replace(/\s+/g, ' ').trim()
  const chars = Array.from(text)
  return chars.length > limit ? `${chars.slice(0, limit).join('')}…` : text
}

type ChatState = {
  ready: boolean
  initError: boolean
  /** 历史导入或全部删除期间锁定交互，提交成功前仍展示原有记录。 */
  importingHistory: boolean
  /** 仅列表元数据，按 updatedAt 降序；流式消息更新不会改变此数组。 */
  sessions: SessionSummary[]
  sessionCache: Record<string, Session>
  sessionLoadErrors: Record<string, boolean>
  sessionSaveErrors: Record<string, boolean>
  /** null 表示新对话（欢迎页） */
  activeId: string | null
  /** 正在生成回复的会话 */
  streaming: Record<string, AbortController>
}

export const useChatStore = create<ChatState>(() => ({
  ready: false,
  initError: false,
  importingHistory: false,
  sessions: [],
  sessionCache: {},
  sessionLoadErrors: {},
  sessionSaveErrors: {},
  activeId: null,
  streaming: {},
}))

const { getState: get, setState: set } = useChatStore

const sortSessions = (sessions: SessionSummary[]) =>
  [...sessions].sort((a, b) => b.updatedAt - a.updatedAt)

const getSession = (id: string) => {
  const cache = get().sessionCache
  return Object.hasOwn(cache, id) ? cache[id] : undefined
}

const getStreamController = (id: string) => {
  const streams = get().streaming
  return Object.hasOwn(streams, id) ? streams[id] : undefined
}

/** 另一个窗口正在为该校验/会话生成回答 */
const isStreamedElsewhere = (sessionId: string) => remoteStreams.has(sessionId)

/** 生成期间拒绝写入并提示原因，避免两个窗口互相覆盖 */
const warnStreamedElsewhere = () => {
  showToast({ key: 'sessionBusyElsewhere' })
}

/** 标记 / 续期其他窗口的生成状态；本窗口自己正在生成该会话时以本窗口为准 */
const markRemoteStream = (id: string) => {
  if (getStreamController(id)) {
    return
  }
  const previous = remoteStreams.get(id)
  if (previous !== undefined) {
    window.clearTimeout(previous)
  }
  remoteStreams.set(
    id,
    window.setTimeout(() => remoteStreams.delete(id), REMOTE_STREAM_TTL)
  )
}

const clearRemoteStream = (id: string) => {
  const timer = remoteStreams.get(id)
  if (timer !== undefined) {
    window.clearTimeout(timer)
    remoteStreams.delete(id)
  }
}

/** 会话或新对话当前使用的校验模式；只有两个及以上模型时生效。 */
const getTargetValidationMode = (sessionId: string | null): ValidationMode | undefined => {
  if (sessionId === null) {
    return findValidationMode(
      useModelConfig.getState().validationModes,
      useModelConfig.getState().validationModeId
    )
  }
  const session = getSession(sessionId)
  const modeId = session
    ? session.validationModeId
    : get().sessions.find((item) => item.id === sessionId)?.validationModeId
  return findValidationMode(useModelConfig.getState().validationModes, modeId)
}

/** 会话或新对话当前使用的模型；选择校验模式时由列表第一个模型作答。 */
const getTargetModel = (sessionId: string | null): ChatModel => {
  const mode = getTargetValidationMode(sessionId)
  if (mode) {
    return mode.models[0]
  }
  if (sessionId === null) {
    return getModelConfig().model
  }
  const session = getSession(sessionId)
  if (session) {
    return getSessionModel(session)
  }
  return get().sessions.find((item) => item.id === sessionId)?.model ?? getModelConfig().model
}

const sameSummary = (a: SessionMeta, b: SessionMeta) =>
  a.title === b.title &&
  a.createdAt === b.createdAt &&
  a.updatedAt === b.updatedAt &&
  getSessionProvider(a) === getSessionProvider(b) &&
  getSessionModel(a) === getSessionModel(b) &&
  (a.validationModeId ?? null) === (b.validationModeId ?? null)

const sessionAccess = new Map<string, number>()
const unsavedSessions = new Set<string>()
/** 保存失败时保留原件，重试成功后才释放。 */
const pendingFiles = new Map<string, db.StoredFile[]>()
const deletingSessions = new Set<string>()
const deletionTasks = new Set<Promise<boolean>>()
const streamFlushes = new Map<string, () => void>()
let accessSequence = 0
let historyEpoch = 0
let initTask: Promise<void> | undefined
const sessionLoads = new Map<string, { promise: Promise<void> }>()
/**
 * 其他窗口正在生成的会话：会话 id → 过期定时器。
 * 收到 stream-start / stream-alive 时加入并续期，stream-end、生成锁已释放或超时后移除；
 * 期间本窗口不写入该会话，避免用过期的内存副本覆盖对方正在生成的内容。
 */
const remoteStreams = new Map<string, number>()
/** 广播丢失时的兜底：隐藏标签页里的心跳会被浏览器节流，给足余量 */
const REMOTE_STREAM_TTL = 150_000
/** 生成期间的心跳间隔：其他窗口据此确认本窗口仍在生成 */
const REMOTE_STREAM_ALIVE_INTERVAL = 20_000

const touchSession = (id: string) => sessionAccess.set(id, ++accessSequence)

/** 保留最近打开的详情；当前会话、生成中及尚未成功保存的会话不淘汰。 */
const trimSessionCache = () => {
  const state = get()
  const limit = getModelConfig().sessionCacheLimit
  const ids = Object.keys(state.sessionCache)
  if (ids.length <= limit) {
    return
  }
  const removable = ids
    .filter(
      (id) =>
        id !== state.activeId &&
        !Object.hasOwn(state.streaming, id) &&
        !unsavedSessions.has(id) &&
        !deletingSessions.has(id)
    )
    .sort((a, b) => (sessionAccess.get(a) ?? 0) - (sessionAccess.get(b) ?? 0))
  const evicted = new Set(removable.slice(0, ids.length - limit))
  for (const id of evicted) {
    sessionAccess.delete(id)
  }
  if (evicted.size > 0) {
    set({
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([id]) => !evicted.has(id))
      ),
    })
  }
}

// 缓存上限调整后按新上限立即淘汰，不必等下一次加载会话
useModelConfig.subscribe((config, previous) => {
  if (config.sessionCacheLimit !== previous.sessionCacheLimit) {
    trimSessionCache()
  }
})

const updateSession = (id: string, update: (session: Session) => Session) =>
  set((state) => {
    const previous = Object.hasOwn(state.sessionCache, id) ? state.sessionCache[id] : undefined
    if (!previous) {
      return state
    }
    const session = update(previous)
    if (session === previous) {
      return state
    }
    return {
      sessionCache: { ...state.sessionCache, [id]: session },
      sessions: sameSummary(previous, session)
        ? state.sessions
        : sortSessions(
            state.sessions.map((summary) =>
              summary.id === id ? toSessionSummary(session) : summary
            )
          ),
    }
  })

const updateReply = (sessionId: string, reply: AssistantMessage) =>
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.id === reply.id
        ? { ...reply, parentId: message.parentId, selectedChildId: message.selectedChildId }
        : message
    ),
  }))

const persist = (sessionId: string) => {
  if (isStreamedElsewhere(sessionId)) {
    // 另一个窗口正在生成该会话：不写入，避免用过期的内存副本覆盖对方的内容
    return
  }
  const session = getSession(sessionId)
  if (session) {
    unsavedSessions.add(sessionId)
    if (deletingSessions.has(sessionId)) {
      return
    }
    const epoch = historyEpoch
    const files = pendingFiles.get(sessionId)
    void db
      .saveSession(session, files)
      .then(() => {
        if (epoch !== historyEpoch || !getSession(sessionId)) {
          return
        }
        if (pendingFiles.get(sessionId) === files) {
          pendingFiles.delete(sessionId)
        }
        if (getSession(sessionId) === session) {
          unsavedSessions.delete(sessionId)
          set((state) => ({
            sessionSaveErrors: Object.fromEntries(
              Object.entries(state.sessionSaveErrors).filter(([id]) => id !== sessionId)
            ),
          }))
          trimSessionCache()
          // 通知其他窗口：列表摘要与详情缓存需要按这份最新数据更新
          postChatSync({ type: 'saved', id: sessionId, summary: toSessionSummary(session) })
        }
      })
      .catch((error: unknown) => {
        db.reportStorageError('save session')(error)
        if (epoch === historyEpoch && getSession(sessionId)) {
          set((state) => ({
            sessionSaveErrors: { ...state.sessionSaveErrors, [sessionId]: true },
          }))
        }
      })
  }
}

export const retrySaveSessions = () => {
  if (!get().importingHistory) {
    unsavedSessions.forEach(persist)
  }
}

/** 离开前先合并尚未绘制的增量；隐藏期间浏览器可能暂停动画帧。 */
export const bindChatPersistence = () => {
  const save = () => {
    if (get().importingHistory) {
      return
    }
    for (const [id, flush] of streamFlushes) {
      flush()
      persist(id)
    }
    for (const id of unsavedSessions) {
      if (!streamFlushes.has(id)) {
        persist(id)
      }
    }
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      save()
    }
  }
  const onPageHide = () => {
    save()
    // 页面关闭 / 刷新后被浏览器丢弃：告诉其他窗口本窗口的生成已经结束
    for (const id of Object.keys(get().streaming)) {
      postChatSync({ type: 'stream-end', id })
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.addEventListener('pagehide', onPageHide)
  return () => {
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.removeEventListener('pagehide', onPageHide)
  }
}

/** 按当前开关创建回复：深度思考对应 thinking，智能搜索控制 deepseek_web_search。 */
const createReply = (model: ChatModel = getModelConfig().model): AssistantMessage => {
  const { thinking, search } = useSettings.getState()
  return {
    id: createId(),
    role: 'assistant',
    createdAt: Date.now(),
    model,
    // 智谱 GLM 与 Kimi K3 系列（K3.1 Pro / K3.2 Flash）始终开启思考（模型不接受关闭），回复始终带思考过程。
    thinking: FORCED_THINKING_PROVIDERS.has(providerOf(model)) ? true : thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
}

/** 仍在生成中的回复（页面关闭或导出时未结束）按「已停止」处理 */
const settleInterrupted = (session: Session): Session => {
  if (
    !session.messages.some(
      (m) => m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
    )
  ) {
    return session
  }
  return {
    ...session,
    messages: session.messages.map((m) =>
      m.role === 'assistant' && (m.status === 'pending' || m.status === 'streaming')
        ? settleReply(
            {
              ...m,
              // 中断时正在输出的步骤不再处于流式状态
              validationTurns: m.validationTurns?.map((turn) =>
                turn.streaming || turn.thinkingStreaming
                  ? { ...turn, streaming: false, thinkingStreaming: false }
                  : turn
              ),
            },
            'stopped',
            session.updatedAt
          )
        : m
    ),
  }
}

export const initChat = (): Promise<void> => {
  if (get().ready) {
    return Promise.resolve()
  }
  if (initTask) {
    return initTask
  }
  const epoch = historyEpoch
  set({ initError: false })
  initTask = (async () => {
    try {
      const summaries = await db.loadSessionSummaries()
      if (epoch === historyEpoch) {
        set({ ready: true, sessions: sortSessions(summaries) })
      }
    } catch (error) {
      if (epoch === historyEpoch) {
        set({ initError: true })
        db.reportStorageError('read local sessions')(error)
      }
    } finally {
      if (epoch === historyEpoch) {
        initTask = undefined
      }
    }
  })()
  return initTask
}

/** 同一会话合并并发读取；切换只改变 activeId，旧请求不会把界面切回去。 */
const ensureSessionLoaded = (id: string): Promise<void> => {
  if (getSession(id)) {
    return Promise.resolve()
  }
  const pending = sessionLoads.get(id)
  if (pending) {
    return pending.promise
  }
  const epoch = historyEpoch
  set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: false } }))
  const load = { promise: Promise.resolve() }
  sessionLoads.set(id, load)
  load.promise = (async () => {
    try {
      const stored = await db.loadSession(id)
      if (epoch !== historyEpoch || sessionLoads.get(id) !== load) {
        return
      }
      const summary = get().sessions.find((session) => session.id === id)
      if (!summary) {
        return
      }
      if (!stored) {
        throw new Error(`Session ${id} is missing from local storage`)
      }
      const normalized = normalizeSession(stored)
      const settled = settleInterrupted(
        normalized.provider === undefined || normalized.model === undefined
          ? {
              ...normalized,
              // 旧记录没有模型字段：打开时补成 DeepSeek V4 Pro，并随下一次保存落盘。
              provider: getSessionProvider(normalized),
              model: getSessionModel(normalized),
            }
          : normalized
      )
      // 读取期间可能已在列表重命名，保留最新元数据，不能让旧读取覆盖它。
      const session = sameSummary(settled, summary) ? settled : { ...settled, ...summary }
      touchSession(id)
      set((state) => ({ sessionCache: { ...state.sessionCache, [id]: session } }))
      if (session !== stored) {
        persist(id)
      }
      trimSessionCache()
    } catch (error) {
      if (epoch === historyEpoch && sessionLoads.get(id) === load) {
        set((state) => ({ sessionLoadErrors: { ...state.sessionLoadErrors, [id]: true } }))
        db.reportStorageError('read session')(error)
      }
    } finally {
      if (sessionLoads.get(id) === load) {
        sessionLoads.delete(id)
      }
    }
  })()
  return load.promise
}

/**
 * 重新读取已缓存的会话详情（其他窗口保存后调用）。
 * 本窗口有未保存的修改或正在生成时跳过，避免用磁盘上的旧内容覆盖本窗口的进度。
 */
const reloadSession = async (id: string) => {
  if (
    !getSession(id) ||
    getStreamController(id) ||
    deletingSessions.has(id) ||
    unsavedSessions.has(id)
  ) {
    return
  }
  const epoch = historyEpoch
  try {
    const stored = await db.loadSession(id)
    if (
      !stored ||
      epoch !== historyEpoch ||
      !getSession(id) ||
      getStreamController(id) ||
      unsavedSessions.has(id)
    ) {
      return
    }
    const normalized = normalizeSession(stored)
    const settled = settleInterrupted(
      normalized.provider === undefined || normalized.model === undefined
        ? {
            ...normalized,
            provider: getSessionProvider(normalized),
            model: getSessionModel(normalized),
          }
        : normalized
    )
    touchSession(id)
    set((state) => ({ sessionCache: { ...state.sessionCache, [id]: settled } }))
  } catch (error) {
    db.reportStorageError('read session')(error)
  }
}

/** 其他窗口保存了会话：更新列表摘要，并刷新本窗口缓存的详情副本 */
const applyRemoteSave = (id: string, summary: SessionSummary) => {
  if (deletingSessions.has(id) || getStreamController(id)) {
    return
  }
  set((state) => {
    const current = state.sessions.find((item) => item.id === id)
    if (!current) {
      // 其他窗口新建的会话：加入列表，详情在选中时按需读取
      return { sessions: sortSessions([summary, ...state.sessions]) }
    }
    if (summary.updatedAt < current.updatedAt) {
      // 乱序到达的旧广播：保留更新的摘要
      return state
    }
    return {
      sessions: sortSessions(
        state.sessions.map((item) => (item.id === id ? { ...item, ...summary } : item))
      ),
    }
  })
  if (isStreamedElsewhere(id)) {
    // 对方仍在生成：中间的持久化快照还不是最终内容，详情等它收尾后再读取
    return
  }
  void reloadSession(id)
}

/** 其他窗口删除了会话：只清理本窗口的内存状态；IndexedDB 已由对方删除 */
const applyRemoteRemoval = (id: string) => {
  clearRemoteStream(id)
  if (getStreamController(id) || deletingSessions.has(id)) {
    // 本窗口仍在生成或删除该会话：不在这里打断，收尾时以本窗口为准
    return
  }
  sessionLoads.delete(id)
  sessionAccess.delete(id)
  unsavedSessions.delete(id)
  pendingFiles.delete(id)
  set((state) => ({
    sessions: state.sessions.filter((session) => session.id !== id),
    sessionCache: Object.fromEntries(
      Object.entries(state.sessionCache).filter(([key]) => key !== id)
    ),
    sessionLoadErrors: Object.fromEntries(
      Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
    ),
    sessionSaveErrors: Object.fromEntries(
      Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
    ),
    activeId: state.activeId === id ? null : state.activeId,
  }))
}

let verifyingRemoteStreams = false

/**
 * 用生成锁校正其他窗口的生成状态，以锁为准：
 * - 窗口冻结时广播心跳会停（隐藏标签页的定时器会被浏览器节流甚至暂停），但锁仍然被它持有，
 *   这里把仍持锁的会话重新标记为「其他窗口正在生成」，不会因为心跳超时误判成已结束；
 * - 对方窗口崩溃或被浏览器丢弃时锁被自动释放，这里据此解除「对方仍在生成」的标记。
 */
const verifyRemoteStreams = () => {
  if (verifyingRemoteStreams) {
    return
  }
  verifyingRemoteStreams = true
  void getHeldStreamIds()
    .then((held) => {
      if (!held) {
        return
      }
      for (const id of held) {
        // 本窗口自己持有生成锁：以本窗口为准，不标记为其他窗口在生成
        if (!getStreamController(id)) {
          markRemoteStream(id)
        }
      }
      for (const id of [...remoteStreams.keys()]) {
        if (!held.has(id) || getStreamController(id)) {
          clearRemoteStream(id)
        }
      }
    })
    .finally(() => {
      verifyingRemoteStreams = false
    })
}

/** 定时校正其他窗口生成状态的间隔 */
const REMOTE_STREAM_VERIFY_INTERVAL = 15_000

/**
 * 绑定跨窗口同步：其他窗口保存 / 删除会话、开始 / 结束生成时更新本窗口状态。
 * 与 bindChatPersistence 一样在界面挂载时调用，返回解绑函数。
 */
export const bindChatSync = () => {
  const unsubscribe = subscribeChatSync((message) => {
    switch (message.type) {
      case 'saved':
        applyRemoteSave(message.id, message.summary)
        break
      case 'stream-start':
      case 'stream-alive':
        markRemoteStream(message.id)
        break
      case 'stream-end':
        clearRemoteStream(message.id)
        // 对方收尾时已写入最新内容，这里再读一次，避免停留在生成中的样子
        void reloadSession(message.id)
        break
      case 'removed':
        applyRemoteRemoval(message.id)
        break
      default:
        break
    }
  })
  const verifyTimer = window.setInterval(verifyRemoteStreams, REMOTE_STREAM_VERIFY_INTERVAL)
  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      verifyRemoteStreams()
    }
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  return () => {
    unsubscribe()
    window.clearInterval(verifyTimer)
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }
}

/** 等所有回复的收尾（落盘）完成 */
const waitForIdle = (sessionId?: string) =>
  new Promise<void>((resolve) => {
    const isIdle = (state: ChatState) =>
      sessionId === undefined
        ? Object.keys(state.streaming).length === 0
        : !Object.hasOwn(state.streaming, sessionId)
    if (isIdle(get())) {
      resolve()
      return
    }
    const unsubscribe = useChatStore.subscribe((state) => {
      if (isIdle(state)) {
        unsubscribe()
        resolve()
      }
    })
  })

/**
 * 替换历史对话：先写入暂存，成功后原子替换旧记录；写入为空即删除全部会话与附件。
 * 期间停止生成并禁止修改会话；失败时清除暂存，保留原有记录。
 */
export const replaceHistory = async (write: () => Promise<void>): Promise<number> => {
  if (get().importingHistory) {
    throw new Error('History replacement is already in progress')
  }
  set({ importingHistory: true })
  try {
    for (const controller of Object.values(get().streaming)) {
      controller.abort()
    }
    // 已开始的单条删除先同步到内存，避免本次替换失败后列表残留已被删除的记录。
    await Promise.all(deletionTasks)
    historyEpoch += 1
    initTask = undefined
    sessionLoads.clear()
    await waitForIdle()
    await db.clearStaging()
    let summaries: SessionSummary[]
    try {
      await write()
      summaries = await db.commitStaging()
    } catch (error) {
      await db.clearStaging().catch(db.reportStorageError('clear unfinished history replacement'))
      throw error
    }
    sessionAccess.clear()
    unsavedSessions.clear()
    pendingFiles.clear()
    clearAllDrafts()
    set({
      ready: true,
      initError: false,
      sessions: sortSessions(summaries),
      sessionCache: {},
      sessionLoadErrors: {},
      sessionSaveErrors: {},
      activeId: null,
    })
    return summaries.length
  } finally {
    set({ importingHistory: false })
    retrySaveSessions()
    const { activeId, ready } = get()
    // 替换失败时恢复被取消的详情读取，原有记录继续可用。
    if (activeId !== null) {
      void ensureSessionLoaded(activeId)
    } else if (!ready) {
      void initChat()
    }
  }
}

export const newChat = () => {
  if (!get().importingHistory) {
    set({ activeId: null })
    trimSessionCache()
  }
}

/**
 * 切换当前会话的模型，并同时作为新会话的默认模型。
 * 旧会话没有模型字段时，这里首次切换会补上服务商与模型并落盘。
 * 服务商变化时，草稿附件按新服务商重新上传（DeepSeek 与智谱的附件格式互不通用）。
 */
export const setSessionModel = (sessionId: string | null, model: ChatModel) => {
  if (get().importingHistory) {
    return
  }
  if (sessionId !== null && isStreamedElsewhere(sessionId)) {
    // 另一个窗口正在生成该会话：这里写入会覆盖对方的内容
    warnStreamedElsewhere()
    return
  }
  const provider = providerOf(model)
  const providerChanged = providerOf(getTargetModel(sessionId)) !== provider
  setModel(model)
  if (providerChanged) {
    reuploadDraftAttachments(
      sessionId,
      getProviderApiKey(useSettings.getState(), provider) ?? '',
      provider
    )
  }
  if (sessionId === null || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  if (session.model === model && session.provider === provider) {
    return
  }
  updateSession(sessionId, (current) => ({ ...current, provider, model }))
  persist(sessionId)
}

export const selectSession = (id: string) => {
  if (!get().importingHistory && get().sessions.some((session) => session.id === id)) {
    touchSession(id)
    set({ activeId: id })
    void ensureSessionLoaded(id)
    trimSessionCache()
  }
}

/**
 * 切换会话使用的校验模式（null 表示退回普通模型）。
 * 作答模型取校验模型列表的第一个模型；服务商变化时草稿附件按新服务商重新上传。
 */
export const setSessionValidationMode = (sessionId: string | null, modeId: string | null) => {
  if (get().importingHistory) {
    return
  }
  if (sessionId !== null && isStreamedElsewhere(sessionId)) {
    warnStreamedElsewhere()
    return
  }
  const mode =
    modeId === null
      ? undefined
      : useModelConfig.getState().validationModes.find((item) => item.id === modeId)
  if (modeId !== null && !mode) {
    return
  }
  const answerer = mode?.models[0]
  if (answerer) {
    const provider = providerOf(answerer)
    if (provider !== providerOf(getTargetModel(sessionId))) {
      reuploadDraftAttachments(
        sessionId,
        getProviderApiKey(useSettings.getState(), provider) ?? '',
        provider
      )
    }
  }
  setValidationModeId(mode?.id ?? null)
  if (answerer) {
    setModel(answerer)
  }
  if (sessionId === null || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session) {
    return
  }
  const model = answerer ?? getSessionModel(session)
  const nextProvider = providerOf(model)
  const nextModeId = mode?.id ?? null
  if (
    (session.validationModeId ?? null) === nextModeId &&
    session.model === model &&
    session.provider === nextProvider
  ) {
    return
  }
  updateSession(sessionId, (current) => ({
    ...current,
    validationModeId: nextModeId,
    model,
    provider: nextProvider,
  }))
  persist(sessionId)
}

/** 选择普通模型并退出校验模式 */
export const selectSessionModel = (sessionId: string | null, model: ChatModel) => {
  if (get().importingHistory) {
    return
  }
  setSessionModel(sessionId, model)
  if (getTargetValidationMode(sessionId)) {
    setSessionValidationMode(sessionId, null)
  }
}

export const renameSession = (id: string, title: string) => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return
  }
  if (isStreamedElsewhere(id)) {
    // 另一个窗口正在生成该会话：这里写入会覆盖对方的内容
    warnStreamedElsewhere()
    return
  }
  const controller = getStreamController(id)
  if (controller) {
    titleRequests.delete(controller)
  }
  if (getSession(id)) {
    updateSession(id, (session) => ({ ...session, title }))
    persist(id)
  } else {
    set((state) => ({
      sessions: state.sessions.map((session) =>
        session.id === id ? { ...session, title } : session
      ),
    }))
    void db.renameSession(id, title).catch(db.reportStorageError('rename session'))
  }
}

/**
 * 删除会话；本地原件仅在没有其他会话引用时清理。远端文件不删：导入、编辑、重新生成都会复用同一个附件，
 * 同一服务端文件可能被多个会话引用，不维护引用计数。
 */
export const removeSession = (id: string): Promise<boolean> => {
  const task = removeSessionData(id).finally(() => deletionTasks.delete(task))
  deletionTasks.add(task)
  return task
}

const removeSessionData = async (id: string): Promise<boolean> => {
  if (get().importingHistory || deletingSessions.has(id)) {
    return false
  }
  if (isStreamedElsewhere(id)) {
    // 另一个窗口正在生成该会话：等它收尾再删除，否则对方会把内容写回来
    warnStreamedElsewhere()
    return false
  }
  const epoch = historyEpoch
  deletingSessions.add(id)
  try {
    getStreamController(id)?.abort()
    // 等本会话的流收尾，避免删除之后又被收尾保存写回来。
    await waitForIdle(id)
    if (epoch !== historyEpoch) {
      return false
    }
    await db.deleteSession(id)
    if (epoch !== historyEpoch) {
      return true
    }
    sessionLoads.delete(id)
    sessionAccess.delete(id)
    unsavedSessions.delete(id)
    pendingFiles.delete(id)
    clearDraft(id)
    set((state) => ({
      sessions: state.sessions.filter((session) => session.id !== id),
      sessionCache: Object.fromEntries(
        Object.entries(state.sessionCache).filter(([key]) => key !== id)
      ),
      sessionLoadErrors: Object.fromEntries(
        Object.entries(state.sessionLoadErrors).filter(([key]) => key !== id)
      ),
      sessionSaveErrors: Object.fromEntries(
        Object.entries(state.sessionSaveErrors).filter(([key]) => key !== id)
      ),
      activeId: state.activeId === id ? null : state.activeId,
    }))
    // 其他窗口据此从列表与缓存中移除该会话
    postChatSync({ type: 'removed', id })
    return true
  } catch (error) {
    db.reportStorageError('delete session')(error)
    return false
  } finally {
    deletingSessions.delete(id)
    // 删除失败时保留会话，并保存停止生成后的最新状态。
    if (getSession(id)) {
      if (get().importingHistory) {
        unsavedSessions.add(id)
      } else {
        persist(id)
      }
    }
  }
}

export const stopReply = (sessionId: string) => getStreamController(sessionId)?.abort()

/**
 * 提交指定会话的最新草稿；null 表示新建会话。
 * 同步接收成功才清空草稿，附件原件由会话接管；保存失败仍通过保存入口重试。
 */
export const sendMessage = (targetSessionId: string | null) => {
  if (get().importingHistory || !get().ready) {
    return false
  }
  if (targetSessionId !== null && isStreamedElsewhere(targetSessionId)) {
    // 另一个窗口正在生成该会话：等它收尾再发送，避免两份内容互相覆盖
    warnStreamedElsewhere()
    return false
  }
  const validationMode = getTargetValidationMode(targetSessionId)
  const targetModel = getTargetModel(targetSessionId)
  const prepared = prepareDraftMessage(
    getDraft(targetSessionId),
    useUploads.getState().tasks,
    providerOf(targetModel)
  )
  if (!prepared) {
    return false
  }
  const { text, files } = prepared
  const now = Date.now()
  let sessionId = targetSessionId
  if (
    sessionId !== null &&
    (deletingSessions.has(sessionId) || getStreamController(sessionId) || !getSession(sessionId))
  ) {
    return false
  }
  if (sessionId === null) {
    const model = targetModel
    const session: Session = {
      id: createId(),
      title: '',
      provider: providerOf(model),
      model,
      validationModeId: validationMode?.id ?? null,
      createdAt: now,
      updatedAt: now,
      messages: [],
      rootMessageId: null,
    }
    sessionId = session.id
    touchSession(session.id)
    set((state) => ({
      sessions: [toSessionSummary(session), ...state.sessions],
      sessionCache: { ...state.sessionCache, [session.id]: session },
      activeId: session.id,
    }))
  }
  const current = getSession(sessionId)
  if (!current) {
    return false
  }
  const history = getVisibleMessages(current)
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: files.map(({ id, serverId, parsedText, name, size, isImage, mimeType }) => ({
      id,
      serverId,
      // 智谱附件以解析文本进入请求；DeepSeek 附件没有该字段
      parsedText,
      // 草稿附件已上传成功，每张图片都在上传前检查过长边，超限的已缩小。
      imageSizeChecked: isImage,
      name,
      size,
      isImage,
      mimeType,
    })),
    createdAt: now,
  }
  const reply = createReply(targetModel)
  updateSession(sessionId, (session) => ({
    ...appendBranch(session, history.at(-1)?.id ?? null, [question, reply]),
    // 旧会话首次继续对话时补上默认模型，导出和后续请求都按会话自己的模型。
    provider: providerOf(targetModel),
    model: targetModel,
    validationModeId: validationMode?.id ?? null,
    updatedAt: now,
  }))
  if (files.length > 0) {
    pendingFiles.set(sessionId, [
      ...(pendingFiles.get(sessionId) ?? []),
      ...files.map(({ id, blob }) => ({ id, blob })),
    ])
  }
  persist(sessionId)
  clearSentDraft(targetSessionId)
  void streamReply(sessionId, reply, { history, question, validationMode })
  return true
}

/** 重新生成当前路径上的回答：在原问题下新增版本，不覆盖旧回答和后续对话。 */
export const regenerateReply = (sessionId: string, messageId?: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  if (isStreamedElsewhere(sessionId)) {
    warnStreamedElsewhere()
    return
  }
  const path = getVisibleMessages(session)
  const index =
    messageId === undefined ? path.length - 1 : path.findIndex((m) => m.id === messageId)
  const question = path[index - 1]
  if (question?.role !== 'user' || path[index]?.role !== 'assistant') {
    return
  }
  const history = path.slice(0, index - 1)
  const validationMode = getTargetValidationMode(sessionId)
  const reply = createReply(validationMode?.models[0] ?? getSessionModel(session))
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, question.id, [reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history, question, validationMode })
}

/** 编辑提问后新增同父版本，保留原文件；旧问题的所有回答与后续对话仍可切回。 */
export const editMessage = (sessionId: string, messageId: string, content: string): boolean => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return false
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return false
  }
  if (isStreamedElsewhere(sessionId)) {
    warnStreamedElsewhere()
    return false
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const previous = path[index]
  const text = content.trim()
  if (previous?.role !== 'user' || (!text && previous.files.length === 0)) {
    return false
  }
  const question: UserMessage = {
    id: createId(),
    role: 'user',
    content: text,
    files: previous.files,
    createdAt: Date.now(),
  }
  const validationMode = getTargetValidationMode(sessionId)
  const reply = createReply(validationMode?.models[0] ?? getSessionModel(session))
  updateSession(sessionId, (s) => ({
    ...appendBranch(s, path[index - 1]?.id ?? null, [question, reply]),
    updatedAt: Date.now(),
  }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, index), question, validationMode })
  return true
}

export const selectMessageVersion = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  if (getStreamController(sessionId)) {
    return
  }
  if (isStreamedElsewhere(sessionId)) {
    warnStreamedElsewhere()
    return
  }
  updateSession(sessionId, (session) => selectVersion(session, messageId))
  persist(sessionId)
}

/** 继续最后一条未完成的回答：保留原消息与开关，仅将新流的内容追加到原块之后。 */
export const continueReply = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  if (isStreamedElsewhere(sessionId)) {
    warnStreamedElsewhere()
    return
  }
  const path = getVisibleMessages(session)
  const question = path.at(-2)
  const previous = path.at(-1)
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.id !== messageId ||
    !canContinueReply(previous)
  ) {
    return
  }
  const { thinking, search } = useSettings.getState()
  const reply: AssistantMessage = {
    ...previous,
    // 未记录请求配置的回复，续写时使用会话模型和当前开关。
    model: previous.model ?? getSessionModel(session),
    thinking: previous.thinking ?? thinking,
    search: previous.search ?? search,
    status: 'pending',
    stopReason: undefined,
    stopDetails: undefined,
    error: undefined,
  }
  updateReply(sessionId, reply)
  updateSession(sessionId, (s) => ({ ...s, updatedAt: Date.now() }))
  persist(sessionId)
  void streamReply(sessionId, reply, { history: path.slice(0, -2), question, prefix: previous })
}

/** 附件补传失败后重试：保留原回答位置，重新补传并请求 */
export const retryUpload = (sessionId: string, messageId: string) => {
  if (get().importingHistory || deletingSessions.has(sessionId)) {
    return
  }
  const session = getSession(sessionId)
  if (!session || getStreamController(sessionId)) {
    return
  }
  if (isStreamedElsewhere(sessionId)) {
    warnStreamedElsewhere()
    return
  }
  const path = getVisibleMessages(session)
  const index = path.findIndex((message) => message.id === messageId)
  const question = path[index - 1]
  const previous = path[index]
  if (
    question?.role !== 'user' ||
    previous?.role !== 'assistant' ||
    previous.error?.kind !== 'upload'
  ) {
    return
  }
  const reply: AssistantMessage = { ...previous, status: 'pending', error: undefined }
  updateReply(sessionId, reply)
  persist(sessionId)
  void streamReply(sessionId, reply, {
    history: path.slice(0, index - 1),
    question,
    validationMode: getTargetValidationMode(sessionId),
  })
}

type Request = {
  history: Message[]
  question: UserMessage
  prefix?: AssistantMessage
  /** 本轮使用校验模式：作答完成后由其余模型依次校验 */
  validationMode?: ValidationMode
}

type ResolvedAttachment = {
  provider: ModelProvider
  serverId: string | null
  text?: string
}

/**
 * 附件是否已经按当前服务商准备好：DeepSeek 看 file_id；
 * 智谱与百炼看解析文本（百炼的图片 / PDF 以空串标记已就绪，由请求内联 base64）。
 */
const hasAttachmentUpload = (provider: ModelProvider, file: FileAttachment) =>
  provider === 'deepseek' ? Boolean(file.serverId) : file.parsedText !== undefined

/**
 * 将上传结果写回所有引用同一附件的消息。
 * - DeepSeek：写入 file_id；serverId 为 null 表示清除超限旧图，触发缩小后补传。
 * - 智谱：只写入解析文本，不动 serverId，DeepSeek 的 file_id 在切回时仍可复用。
 * 两种结果各自保留，切换服务商时互不覆盖。
 * 尺寸标记随有效 ID 保存，因为本地保留的是原图，刷新后可以直接复用已检查的上传副本。
 */
const saveAttachmentUploads = (
  sessionId: string,
  updates: ReadonlyMap<string, ResolvedAttachment>
) => {
  if (updates.size === 0) {
    return
  }
  updateSession(sessionId, (session) => ({
    ...session,
    messages: session.messages.map((message) =>
      message.role === 'user' && message.files.some((file) => updates.has(file.id))
        ? {
            ...message,
            files: message.files.map((file) => {
              const update = updates.get(file.id)
              if (update === undefined) {
                return file
              }
              if (update.provider !== 'deepseek') {
                return update.text === undefined ? file : { ...file, parsedText: update.text }
              }
              return {
                ...file,
                serverId: update.serverId,
                ...(update.text === undefined ? {} : { parsedText: update.text }),
                imageSizeChecked: file.isImage && update.serverId !== null,
              }
            }),
          }
        : message
    ),
  }))
  persist(sessionId)
}

/**
 * 附件按当前服务商准备好的结果：智谱需要解析文本，DeepSeek 需要 Files API 的 file_id。
 * 已有可用结果直接用；正在上传的等待同一任务；否则读取本地原件补传。
 * 本地也没有原件（导入的文档附件只有元数据）时返回 null，该附件只展示、不进入请求。
 */
const ensureServerId = async (
  provider: ModelProvider,
  apiKey: string,
  file: FileAttachment
): Promise<UploadedFile | null> => {
  if (hasAttachmentUpload(provider, file)) {
    return { serverId: file.serverId, text: file.parsedText }
  }
  const task = useUploads.getState().tasks[file.id]
  if (task?.status === 'done' && task.provider === provider) {
    return { serverId: task.serverId, text: task.text }
  }
  const blob = await db.loadFile(file.id)
  if (!blob) {
    return null
  }
  return uploadAttachment(apiKey, file.id, blob, file.name, file.isImage, provider)
}

/** 用会话里的最新消息替换请求快照：重传前会重置附件的 serverId，快照必须跟着更新 */
const refreshRequest = (sessionId: string, request: Request): Request => {
  const session = getSession(sessionId)
  if (!session) {
    return request
  }
  const byId = new Map(session.messages.map((message) => [message.id, message]))
  const pick = <T extends Message>(message: T): T =>
    (byId.get(message.id) as T | undefined) ?? message
  return {
    history: request.history.map(pick),
    question: pick(request.question),
    prefix: request.prefix,
    validationMode: request.validationMode,
  }
}

/**
 * 发送前按服务商补齐附件。
 * - 本轮提问的附件并行补齐，任一失败则整体失败，已成功的照常写回，重试时复用成功结果；
 * - 历史轮次（仅进入上下文的）中没有结果的附件，多为导入的图片：从最新的消息往前逐张补传，
 *   失败静默跳过，该附件不进入本次请求，下次发送时再试；
 * - DeepSeek 另需检查旧图片长边，超限时清除 ID 触发缩小后补传；智谱上传原件交给解析接口，无需检查。
 */
const prepareFiles = async (
  sessionId: string,
  request: Request,
  signal: AbortSignal,
  provider: ModelProvider
) => {
  const epoch = historyEpoch
  // 服务端判定 file_id 失效时会清掉会话里的 serverId，先用最新消息替换请求快照，
  // 否则快照里仍是旧 id，补传会直接复用它。
  request = refreshRequest(sessionId, request)
  const apiKey = getProviderApiKey(useSettings.getState(), provider) ?? ''
  const uploadsDone = new Map<string, ResolvedAttachment>()
  // 停止生成立即生效；上传本身不取消（输入框与其他消息可能共用同一任务），完成后照常写回结果
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(getAbortReason(signal)), { once: true })
  })
  if (provider === 'deepseek') {
    // 旧图片超限时先清除 ID，交给下方已有的附件补传流程。
    const files = [
      ...request.question.files,
      ...getContextRounds(request.history).flatMap(([user]) => user.files),
    ]
    const checked = await Promise.race([checkImageFileIds(files, signal), aborted])
    if (checked.size > 0) {
      saveAttachmentUploads(
        sessionId,
        new Map<string, ResolvedAttachment>(
          [...checked].map(([id, serverId]) => [id, { provider: 'deepseek', serverId }])
        )
      )
      request = refreshRequest(sessionId, request)
    }
  }
  const uploads = Promise.allSettled(
    request.question.files.map(async (file) => {
      const uploaded = await ensureServerId(provider, apiKey, file)
      if (
        uploaded &&
        (uploaded.serverId !== file.serverId ||
          (uploaded.text !== undefined && uploaded.text !== file.parsedText))
      ) {
        uploadsDone.set(file.id, {
          provider,
          serverId: uploaded.serverId,
          text: uploaded.text,
        })
      }
    })
  )
  void uploads.then(() => {
    if (epoch === historyEpoch) {
      saveAttachmentUploads(sessionId, uploadsDone)
    }
  })
  const results = await Promise.race([uploads, aborted])
  const failed = results.find((result) => result.status === 'rejected')
  if (failed) {
    throw failed.reason
  }

  const pending = new Map<string, FileAttachment>()
  for (const [user] of getContextRounds(request.history).reverse()) {
    for (const file of user.files) {
      if (
        !hasAttachmentUpload(provider, file) &&
        !uploadsDone.has(file.id) &&
        !pending.has(file.id)
      ) {
        pending.set(file.id, file)
      }
    }
  }
  for (const file of pending.values()) {
    throwIfAborted(signal)
    try {
      const uploaded = await Promise.race([ensureServerId(provider, apiKey, file), aborted])
      if (uploaded) {
        const update: ResolvedAttachment = {
          provider,
          serverId: uploaded.serverId,
          text: uploaded.text,
        }
        uploadsDone.set(file.id, update)
        saveAttachmentUploads(sessionId, new Map([[file.id, update]]))
      }
    } catch {
      throwIfAborted(signal)
    }
  }

  // 用补齐后的会话重新取历史与提问，保证请求里都是当前服务商可用的附件结果
  const session = getSession(sessionId)
  const resolve = <T extends Message>(message: T): T =>
    (session?.messages.find((m) => m.id === message.id) as T | undefined) ?? message
  return {
    history: request.history.map(resolve),
    question: resolve(request.question),
    prefix: request.prefix,
    validationMode: request.validationMode,
  }
}

/** 始终开启思考、不能关闭的服务商：智谱 GLM 与 Kimi（K3 系列均始终思考） */
const FORCED_THINKING_PROVIDERS: ReadonlySet<ModelProvider> = new Set<ModelProvider>(['zhipu', 'kimi'])

/**
 * Kimi 的图片附件以 base64 data URI 内联进请求：
 * 读取本轮提问与进入上下文的历史轮次的本地原件，先按长边上限缩放再编码；
 * 读不到原件（导入的历史只有元数据）或读取失败时跳过，该附件不进入本次请求。
 */
const collectKimiImages = async (
  request: Request,
  signal: AbortSignal
): Promise<Map<string, string>> => {
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ]
  const images = new Map<string, string>()
  for (const file of files) {
    if (!file.isImage || images.has(file.id)) {
      continue
    }
    throwIfAborted(signal)
    try {
      const blob = await db.loadFile(file.id)
      if (!blob) {
        continue
      }
      const source = new File([blob], file.name, { type: blob.type || file.mimeType })
      const image = await resizeUploadImage(source, signal)
      const data = await blobToBase64(image)
      if (data) {
        const type = image.type || file.mimeType || 'image/png'
        images.set(file.id, `data:${type};base64,${data}`)
      }
    } catch {
      if (signal.aborted) {
        throw getAbortReason(signal)
      }
      // 单个附件读取失败不影响其余附件与提问；该附件不进入本次请求
    }
  }
  return images
}

/**
 * 百炼的图片 / PDF 附件以 base64 内联进请求：
 * 读取本轮提问与进入上下文的历史轮次的本地原件；图片先按长边上限缩放，PDF 原样 base64。
 * 读不到原件（导入的历史只有元数据）或读取失败时跳过，该附件不进入本次请求。
 */
const collectBailianMedia = async (
  request: Request,
  signal: AbortSignal
): Promise<Map<string, BailianMediaBlock>> => {
  const files = [
    ...request.question.files,
    ...getContextRounds(request.history).flatMap(([user]) => user.files),
  ]
  const media = new Map<string, BailianMediaBlock>()
  for (const file of files) {
    if (!needsBailianMedia(file) || media.has(file.id)) {
      continue
    }
    throwIfAborted(signal)
    try {
      const blob = await db.loadFile(file.id)
      if (!blob) {
        continue
      }
      if (file.isImage) {
        const source = new File([blob], file.name, { type: blob.type || file.mimeType })
        const image = await resizeUploadImage(source, signal)
        const data = await blobToBase64(image)
        if (data) {
          media.set(file.id, {
            type: 'image',
            source: {
              type: 'base64',
              media_type: image.type || file.mimeType || 'image/png',
              data,
            },
          })
        }
        continue
      }
      // PDF：数据不含 Data URI 前缀，媒体类型固定 application/pdf
      if (isPdfFile(file.name)) {
        const data = await blobToBase64(blob)
        if (data) {
          media.set(file.id, {
            type: 'document',
            source: { type: 'base64', media_type: 'application/pdf', data },
          })
        }
      }
    } catch {
      if (signal.aborted) {
        throw getAbortReason(signal)
      }
      // 单个附件读取失败不影响其余附件与提问；该附件不进入本次请求
    }
  }
  return media
}

/** 本次请求实际会用到的服务端 file_id */
const collectServerFileIds = (request: Request): Set<string> => {
  const ids = new Set<string>()
  const add = (files: FileAttachment[]) => {
    for (const file of files) {
      if (file.serverId) {
        ids.add(file.serverId)
      }
    }
  }
  add(request.question.files)
  for (const [user] of getContextRounds(request.history)) {
    add(user.files)
  }
  return ids
}

/**
 * 服务端判定 file_id 失效时，清掉对应附件的 serverId 并丢弃旧的上传任务，
 * 下一次补齐会重新读取本地原件上传。报错里点名了 file_id 就只重置这些，
 * 没点名（如 invalid file_id）则重置本次请求用到的全部附件。
 */
const reuploadInvalidatedFiles = (sessionId: string, request: Request, error: unknown): boolean => {
  if (!(error instanceof ApiError) || !getFileErrorCode(error)) {
    return false
  }
  const mentioned = extractFileIds(error.message)
  // 重试时原始快照里还是上一轮已被清掉的 serverId，先换成会话里的最新消息
  const targets =
    mentioned.length > 0
      ? new Set(mentioned)
      : collectServerFileIds(refreshRequest(sessionId, request))
  const session = getSession(sessionId)
  if (targets.size === 0 || !session) {
    return false
  }
  const localIds: string[] = []
  const messages = session.messages.map((message) => {
    if (message.role !== 'user') {
      return message
    }
    let changed = false
    const files = message.files.map((file) => {
      if (!file.serverId || !targets.has(file.serverId)) {
        return file
      }
      localIds.push(file.id)
      changed = true
      return { ...file, serverId: null }
    })
    return changed ? { ...message, files } : message
  })
  if (localIds.length === 0) {
    return false
  }
  updateSession(sessionId, (current) => ({ ...current, messages }))
  // 上传任务里可能还留着同一个失效的 serverId，清掉后 ensureServerId 才会重新上传
  localIds.forEach(cancelUpload)
  persist(sessionId)
  return true
}

/** 重传前的退避等待；停止生成时立即返回，由调用方按已停止收尾 */
const waitForRetry = (attempt: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    function onAbort() {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(
      () => {
        signal.removeEventListener('abort', onAbort)
        resolve()
      },
      getModelConfig().fileRetryBaseDelay * 2 ** attempt
    )
    signal.addEventListener('abort', onAbort, { once: true })
  })

/**
 * 校验与修改回答的纯文本消息：只保留问题、回答正文与校验意见，不含工具细节。
 * assistant 消息记录生成它的模型与完整思考：回传给同一个模型时按保留式思考把思考原样作为
 * reasoning_content 传回（与普通回答的历史回答一致），不同模型之间不会带上对方的思考。
 */
type PlainMessage = {
  role: 'user' | 'assistant'
  content: string
  /** 生成这条 assistant 消息的模型；只有回传给同一个模型时才回传思考 */
  model?: ChatModel
  /** 该条 assistant 消息的完整思考（按块顺序直接拼接），作为 reasoning_content 回传 */
  reasoning?: string
}

/**
 * 交给校验模型的提问文本：提问正文 + 附件（有解析文本时一并附上）。
 * 校验与修改线程只保留问题、回答正文和校验意见，思考与工具细节不进入请求。
 */
const toValidationQuestion = ({ content, files }: UserMessage) => {
  const attachments = files
    .map((file) => (file.parsedText ? `[${file.name}]\n${file.parsedText}` : `[${file.name}]`))
    .join('\n\n')
  return [content.trim(), attachments].filter((text) => text !== '').join('\n\n')
}

/**
 * 历史对话转成纯文本消息：只保留之前轮次的最终回答，不带工具细节。
 * 回答的生成模型与完整思考一并带上：修改回答时回传给同一个模型作为 reasoning_content
 * （保留式思考与普通回答一致），校验包只取文字，不会把回答模型的思考带进校验请求。
 */
const toValidationHistory = (history: Message[]): PlainMessage[] =>
  getContextRounds(history).flatMap(([user, reply]) => {
    const question = toValidationQuestion(user)
    const answer = (buildReplyView(reply, false).answer?.text ?? getReplyText(reply)).trim()
    if (!question || !answer) {
      return []
    }
    const reasoning = getReplyReasoning(reply)
    return [
      { role: 'user', content: question },
      {
        role: 'assistant',
        content: answer,
        ...(reply.model ? { model: reply.model } : {}),
        ...(reasoning ? { reasoning } : {}),
      },
    ] as PlainMessage[]
  })

/** 把纯文本对话转成 DeepSeek 请求消息：校验与修改都不回传思考与工具细节 */
const toDeepseekTranscript = (transcript: PlainMessage[]): MessageParam[] =>
  transcript.map(
    (message): MessageParam =>
      message.role === 'assistant'
        ? { role: 'assistant', content: [{ type: 'text', text: message.content }] }
        : { role: 'user', content: message.content }
  )

/**
 * 把纯文本对话转成智谱请求消息：与普通回答的保留式思考一致，
 * 同一个模型自己此前的 assistant 消息带上完整思考（reasoning_content）；
 * 其他模型的回答与校验意见没有可回传的思考，不带 reasoning_content。
 */
const toZhipuTranscript = (transcript: PlainMessage[], model: ChatModel): ZhipuMessage[] =>
  transcript.map((message): ZhipuMessage => {
    if (message.role === 'user') {
      return { role: 'user', content: message.content }
    }
    const reasoning = message.model === model ? message.reasoning : undefined
    return {
      role: 'assistant',
      content: message.content,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
    }
  })

type ValidationTurnResult = {
  /** 最终正文 */
  text: string
  /** 思考过程（多个思考块拼接），只用于展示，不进入校验请求 */
  thinking: string
  /** 完整、未修改的思考（按块顺序直接拼接），按保留式思考原样回传为 reasoning_content */
  reasoning: string
  /** 该步骤的累计用量：工具往返每轮都是一次请求，按轮累加 */
  usage?: MessageUsage
}

/**
 * 执行校验 / 修改回答的一次完整请求：
 * 思考、搜索工具与轮数上限跟作答模型保持一致；客户端工具由应用执行后继续请求。
 * 与普通回答同一套完成度判定：被输出上限截断时自动续写，最后一次续写催促模型直接给出结论。
 * 返回该步骤的正文与思考过程；onText 用于把正文实时写回界面。
 */
const streamValidationTurn = async ({
  model,
  system,
  transcript,
  question,
  thinking,
  search,
  reasoningEffort,
  signal,
  onText,
  onThinking,
}: {
  model: ChatModel
  system: string
  /** 纯文本对话；问题、回答正文与校验意见，不含思考与工具细节 */
  transcript: PlainMessage[]
  /** 原始提问，作为客户端搜索的 ori_question */
  question?: string
  /** 与作答模型一致的深度思考开关 */
  thinking: boolean
  /** 与作答模型一致的智能搜索开关 */
  search: boolean
  /** 该模型本步骤使用的推理程度：校验模式下按模型单独设置，缺省用全局设置 */
  reasoningEffort: ReasoningEffort
  signal: AbortSignal
  /** 正文增量（已累计的正文），用于过程记录与回答的流式展示 */
  onText?: (text: string) => void
  /** 思考增量（已累计的思考），默认折叠展示 */
  onThinking?: (thinking: string) => void
}): Promise<ValidationTurnResult> => {
  const config = getModelConfig()
  const provider = providerOf(model)
  const apiKey = getProviderApiKey(useSettings.getState(), provider) ?? ''
  const toolApiKey = getProviderApiKey(useSettings.getState(), 'deepseek') ?? ''
  /** 该模型的输出上限：按模型分别设置，缺省回落到模型自身的输出上限；百炼再按思考模式上限夹取，Kimi 按服务端上限夹取 */
  const configuredMaxTokens = config.maxTokens[model] ?? getModelInfo(model).maxOutputTokens
  const maxTokens = isBailianModel(model)
    ? clampBailianMaxTokens(model, configuredMaxTokens, thinking)
    : isKimiModel(model)
      ? clampKimiMaxTokens(configuredMaxTokens)
      : configuredMaxTokens
  // deepseek-flash 使用服务端联网工具；其余模型改为客户端工具调用
  const useClientTools = !supportsServerExtensions(model)
  const maxToolRounds = useClientTools ? config.searchMaxRounds : 0
  const toolQuestion =
    question ?? transcript.find((message) => message.role === 'user')?.content ?? ''
  let streamedText = ''
  let streamedThinking = ''
  /** 本步骤的累计用量与已经并入的请求用量，按对象引用判断避免重复累加 */
  let turnUsage: MessageUsage | undefined
  let countedUsage: MessageUsage | undefined
  const countUsage = () => {
    if (reply.usage && reply.usage !== countedUsage) {
      turnUsage = addUsage(turnUsage, reply.usage)
      countedUsage = reply.usage
    }
  }
  let reply: AssistantMessage = {
    id: 'validation-turn',
    role: 'assistant',
    createdAt: Date.now(),
    model,
    thinking,
    search,
    prefix: true,
    status: 'pending',
    blocks: [],
  }
  /**
   * 与普通回答同一套完成度判定：本步骤被输出上限截断时自动续写，
   * 最后一次续写不再声明工具并催促模型直接给出结论。
   */
  let continuations = 0
  for (;;) {
    /** 本次请求开始前已生成的内容长度（正文 + 思考） */
    const generatedBefore = getReplyGeneratedLength(reply)
    const finalContinue =
      config.autoContinue && continuations + 1 >= getAutoContinueRounds(model, maxTokens)
    for (let round = 0; ; round += 1) {
      // 最后一次续写不再声明工具：催促模型直接给出结论，避免又去检索
      const allowTools = round < maxToolRounds && !finalContinue
      const offset = reply.blocks.length
      const events =
        provider === 'kimi'
          ? // Kimi：OpenAI 兼容接口，校验线程只回传纯文本与同一模型自己的历史思考
            (() => {
              const messages = toKimiTranscript(transcript, model)
              appendKimiToolMessages(messages, reply.blocks, continuations > 0)
              if (finalContinue) {
                messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
              }
              return streamKimiMessage(
                apiKey,
                createKimiRequest({
                  model: isKimiModel(model) ? model : KIMI_MODEL,
                  system,
                  messages,
                  reasoningEffort,
                  maxTokens,
                  tools: allowTools ? getKimiTools(search) : undefined,
                }),
                signal
              )
            })()
          : provider === 'bailian'
          ? // 百炼：Anthropic 兼容接口，校验线程只回传纯文本与同一模型自己的历史思考
            (() => {
              const messages = toBailianTranscript(transcript, model)
              appendBailianToolMessages(messages, reply.blocks, thinking, continuations > 0)
              if (finalContinue) {
                messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
              }
              return streamBailianMessage(
                apiKey,
                createBailianRequest({
                  model: isBailianModel(model) ? model : BAILIAN_MODEL,
                  system,
                  messages,
                  thinking,
                  reasoningEffort,
                  maxTokens,
                  temperature: config.temperature,
                  tools: allowTools ? getClientTools(search) : undefined,
                }),
                signal
              )
            })()
          : provider === 'zhipu'
            ? (() => {
                const messages = toZhipuTranscript(transcript, model)
                // 续写时重发工具往返，并把已生成的正文 / 思考作为 assistant 前缀
                appendZhipuToolMessages(messages, reply.blocks, continuations > 0)
                if (finalContinue) {
                  messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
                }
                return streamZhipuMessage(
                  apiKey,
                  createZhipuRequest({
                    model: isZhipuModel(model) ? model : ZHIPU_MODEL,
                    system,
                    messages,
                    temperature: config.temperature,
                    reasoningEffort,
                    maxTokens,
                    tools: allowTools ? getZhipuTools(search) : undefined,
                  }),
                  signal
                )
              })()
            : (() => {
                const messages = toDeepseekTranscript(transcript)
                appendClientToolMessages(messages, reply.blocks, thinking, continuations > 0)
                if (finalContinue) {
                  messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
                }
                return streamMessage(
                  apiKey,
                  {
                    model,
                    system,
                    max_tokens: maxTokens,
                    messages,
                    thinking: { type: thinking ? 'enabled' : 'disabled' },
                    safety_check: { level: config.safetyCheckLevel },
                    output_config: { effort: reasoningEffort },
                    tools:
                      supportsServerExtensions(model)
                        ? serverTools(search)
                        : allowTools
                          ? getClientTools(search)
                          : [],
                  },
                  signal
                )
              })()
      const blockIndexes = new Map<number, number>()
      /**
       * 正文只取最后一个工具块之后的文本：工具调用前的说明文字不作为正文，
       * 与普通回答一致（普通回答里它只是步骤说明，不是正文）。
       */
      const publishText = () => {
        const text = getReplyAnswerText(reply.blocks)
        if (text !== streamedText) {
          streamedText = text
          onText?.(streamedText)
        }
      }
      for await (const event of events) {
        reply = applyEvent(reply, event, Date.now(), blockIndexes)
        if (event.type === 'content_block_start' && event.content_block.type === 'text') {
          publishText()
        } else if (
          event.type === 'content_block_start' &&
          event.content_block.type === 'thinking' &&
          event.content_block.thinking
        ) {
          streamedThinking += event.content_block.thinking
          onThinking?.(streamedThinking)
        } else if (
          event.type === 'content_block_start' &&
          event.content_block.type === 'tool_use'
        ) {
          // 工具调用块到达：此前的说明文字不再属于正文
          publishText()
        } else if (event.type === 'content_block_delta') {
          if (event.delta.type === 'text_delta') {
            publishText()
          } else if (event.delta.type === 'thinking_delta') {
            streamedThinking += event.delta.thinking
            onThinking?.(streamedThinking)
          }
        }
      }
      // 每轮请求结束的用量计入本步骤；工具往返会带来新的 usage 对象
      countUsage()
      const pending = useClientTools ? getPendingToolUses(reply.blocks.slice(offset)) : []
      if (pending.length === 0 || !allowTools) {
        break
      }
      const results = await Promise.all(
        pending.map((use) =>
          executeClientTool(
            use,
            {
              apiKey: toolApiKey,
              searchCount: config.searchCount,
              searchNeedContent: config.searchNeedContent,
              question: toolQuestion,
            },
            signal
          )
        )
      )
      reply = { ...reply, blocks: [...reply.blocks, ...results] }
    }
    // 本步骤请求结束：按完成度判断是否续写（与普通回答同一套规则）
    reply = { ...reply, status: 'done' }
    if (
      !shouldAutoContinue({
        reply,
        enabled: config.autoContinue,
        aborted: signal.aborted,
        continuations,
        generatedBefore,
        outputTokensSpent: turnUsage?.output_tokens ?? 0,
        maxTokens,
        model,
      })
    ) {
      break
    }
    continuations += 1
    // 保留已生成的内容与用量，只清掉结束状态，下一步带上前缀 / 催促重新请求
    reply = { ...reply, status: 'pending', stopReason: undefined, stopDetails: undefined }
  }
  return {
    // 只取最后一个工具块之后的正文：工具调用前的说明文字不进入校验，续写产生的多段正文完整保留
    text: getReplyAnswerText(reply.blocks).trim(),
    thinking: reply.blocks
      .flatMap((block) => (block.type === 'thinking' ? [block.thinking] : []))
      .join('\n\n')
      .trim(),
    // 保留式思考要求原样回传：与普通回答一样按块顺序直接拼接，不做插入或裁剪
    reasoning: getReplyReasoning(reply),
    usage: turnUsage,
  }
}

/**
 * 校验模式：第一个模型作答，其余模型依次校验。
 * - 校验前只保留问答正文，回答模型的思考与工具细节不进入校验请求；
 * - 每个模型各一条线程：同一模型自己此前的回答回传完整思考（保留式思考与普通回答一致）；
 * - 校验通过直接结束；不通过时由作答模型按意见修改，再交给下一个校验模型；
 * - 最后一个校验模型仍不通过时回到作答模型重新作答，最多执行「最大校验轮数」轮。
 */
const runValidation = async ({
  mode,
  reply,
  history,
  question,
  signal,
  onUpdate,
}: {
  mode: ValidationMode
  reply: AssistantMessage
  /** 已经进入上下文的对话历史；作答与校验都要作为上下文带上 */
  history: Message[]
  question: UserMessage
  signal: AbortSignal
  onUpdate: (reply: AssistantMessage) => void
}): Promise<AssistantMessage> => {
  const config = getModelConfig()
  const settings = useSettings.getState()
  const answerer = reply.model ?? mode.models[0]
  // 校验与修改沿用作答时的深度思考、智能搜索开关
  const thinking = reply.thinking ?? settings.thinking
  const search = reply.search ?? settings.search
  // 没有 API Key 的校验模型跳过，避免整轮校验因缺少 Key 失败
  const validators = mode.models
    .map((model, index) => ({ model, reasoningEffort: getValidationReasoningEffort(mode, index) }))
    .slice(1)
    .filter(({ model }) => Boolean(getProviderApiKey(settings, providerOf(model))))
  /** 作答模型的推理程度：取它在模式模型列表中所在一行的设置 */
  const answererIndex = mode.models.indexOf(answerer)
  const answererReasoningEffort = getValidationReasoningEffort(
    mode,
    answererIndex >= 0 ? answererIndex : 0
  )
  let answer = (buildReplyView(reply, false).answer?.text ?? getReplyText(reply)).trim()
  if (!answer || validators.length === 0) {
    return reply
  }
  const questionText = toValidationQuestion(question)
  /** 之前已通过的对话：只带最终问答正文，作为后续修改与校验的上下文 */
  const historyMessages = toValidationHistory(history)
  const historyText = historyMessages
    .map(
      (message) =>
        `${message.role === 'user' ? 'Earlier question' : 'Earlier answer'}: ${message.content}`
    )
    .join('\n\n')
  /**
   * 回答模型的对话：历史对话 → 问题 → 回答1 → 不通过原因 → 回答2 → …
   * 每条不通过原因就是当轮修改指令，按原样保留，后续轮次能看到完整的修改历史；
   * 回答都是作答模型自己生成的，回传时带上完整思考（与普通回答一致）。
   */
  const answerReasoning = getReplyReasoning(reply)
  const answerMessages: PlainMessage[] = [
    ...historyMessages,
    { role: 'user', content: questionText },
    {
      role: 'assistant',
      content: answer,
      model: answerer,
      ...(answerReasoning ? { reasoning: answerReasoning } : {}),
    },
  ]
  /**
   * 校验模型的对话，每个校验模型各一条线程：
   * user 校验包（历史 + 问题 + 另一个模型的回答）→ assistant 校验意见 → user 新回答 → …
   * 历史与问题只在它自己的第一条校验包里出现；后续轮次只给新的回答。
   * 线程里只有该模型自己的输出，它的历史意见连同完整思考作为 reasoning_content 回传，
   * 不同校验模型之间不混用对方的意见与思考。
   */
  const checkThreads = new Map<ChatModel, PlainMessage[]>()
  const getCheckThread = (model: ChatModel) => {
    const thread = checkThreads.get(model)
    if (thread) {
      return thread
    }
    const created: PlainMessage[] = []
    checkThreads.set(model, created)
    return created
  }
  /** 所有失败的校验意见，供最后一个校验模型失败时合并最近几条 */
  const failedFeedbacks: string[] = []
  const system = buildValidationSystemPrompt(config.systemPrompt, config.validationPrompt)
  const maxRounds = Math.min(
    Math.max(mode.maxRounds, VALIDATION_MODE_LIMITS.maxRounds.min),
    VALIDATION_MODE_LIMITS.maxRounds.max
  )
  // 记录每一步的完整输出供界面展示；思考只在展示时折叠，只在同一条线程里回传给同一个模型
  const turns: ValidationTurn[] = [
    {
      round: 1,
      model: answerer,
      kind: 'answer',
      thinking: reply.blocks
        .flatMap((block) => (block.type === 'thinking' ? [block.thinking] : []))
        .join('\n\n')
        .trim(),
      text: answer,
      createdAt: reply.createdAt,
    },
  ]
  let revised = false
  let pendingText: string | null = null
  let pendingThinking: string | null = null
  /** 正在流式输出的过程步骤；为空表示没有进行中的步骤 */
  let liveTurn: number | null = null
  /** 修改回答时同时把正文写回主回答 */
  let liveReplaceAnswer = false
  let current: NonNullable<AssistantMessage['validation']> = {
    round: 1,
    maxRounds,
    model: answerer,
    passed: false,
  }
  /** 同步校验进度与过程记录到回复 */
  const publish = () => {
    reply = { ...reply, validation: current, validationTurns: [...turns] }
    onUpdate(reply)
  }
  /** 修改后的正文实时写回回复；保留已有的思考与工具步骤，只替换正文块 */
  const replaceAnswer = (text: string) => {
    revised = true
    reply = {
      ...reply,
      prefix: false,
      status: 'streaming',
      blocks: [...reply.blocks.filter((block) => block.type !== 'text'), { type: 'text', text }],
    }
    publish()
  }
  const flush = () => {
    const text = pendingText
    const thinking = pendingThinking
    pendingText = null
    pendingThinking = null
    if (liveTurn !== null) {
      const turn = turns[liveTurn]
      if (turn) {
        const next = { ...turn }
        if (thinking !== null) {
          next.thinking = thinking
        }
        if (text !== null) {
          next.text = text
        }
        // 有正文增量即认为思考结束；只有思考增量时展开思考
        if (text !== null) {
          next.thinkingStreaming = false
        } else if (thinking !== null) {
          next.thinkingStreaming = true
        }
        turns[liveTurn] = next
      }
    }
    if (text !== null && liveReplaceAnswer) {
      replaceAnswer(text)
    } else if (text !== null || thinking !== null) {
      publish()
    }
  }
  // 前后台统一由调度器合并刷新：前台按帧、后台按秒，避免隐藏标签页里逐条事件重渲染
  const commits = createFlushScheduler(flush)
  const schedule = () => commits.schedule()
  const scheduleText = (text: string) => {
    pendingText = text
    schedule()
  }
  const scheduleThinking = (thinking: string) => {
    pendingThinking = thinking
    schedule()
  }
  const mark = (update: NonNullable<AssistantMessage['validation']>) => {
    current = update
    publish()
  }
  /** 执行一个过程步骤：先加入空记录，正文与思考随流式增量实时更新 */
  const runTurn = async (
    turn: Omit<ValidationTurn, 'createdAt'>,
    request: {
      model: ChatModel
      /** 该模型本步骤使用的推理程度：校验模式下按模型单独设置 */
      reasoningEffort: ReasoningEffort
      system: string
      transcript: PlainMessage[]
      /** 修改回答时同时更新主回答的正文 */
      updateAnswer: boolean
    }
  ): Promise<{ result: ValidationTurnResult; index: number }> => {
    const index = turns.push({ ...turn, streaming: true, createdAt: Date.now() }) - 1
    liveTurn = index
    liveReplaceAnswer = request.updateAnswer
    publish()
    try {
      const result = await streamValidationTurn({
        model: request.model,
        system: request.system,
        transcript: request.transcript,
        question: questionText,
        thinking,
        search,
        reasoningEffort: request.reasoningEffort,
        signal,
        onText: scheduleText,
        onThinking: scheduleThinking,
      })
      // 把尚未绘制的最后一段增量写入过程记录与主回答
      commits.flush()
      // 记录本步骤的用量：首轮作答（index 0）已计入回答本身，不重复记录
      if (result.usage && index > 0) {
        const turn = turns[index]
        if (turn) {
          turns[index] = { ...turn, usage: result.usage }
        }
      }
      return { result, index }
    } finally {
      commits.flush()
      // 步骤结束：收起思考并结束进行中标记
      if (liveTurn !== null) {
        const turn = turns[liveTurn]
        if (turn) {
          turns[liveTurn] = { ...turn, streaming: false, thinkingStreaming: false }
        }
      }
      publish()
      liveTurn = null
      liveReplaceAnswer = false
    }
  }
  /** 让作答模型按校验意见辩证地修改完整回答 */
  const revise = async (round: number, feedback: string) => {
    mark({ round, maxRounds, model: answerer, passed: false, revising: true })
    const instruction = buildRevisionInstruction(feedback)
    const { result, index } = await runTurn(
      { round, model: answerer, kind: 'answer', thinking: '', text: '' },
      {
        model: answerer,
        reasoningEffort: answererReasoningEffort,
        system: buildRevisionSystemPrompt(config.systemPrompt),
        transcript: [...answerMessages, { role: 'user', content: instruction }],
        updateAnswer: true,
      }
    )
    const next = result.text || answer
    // 把这一轮的问题 / 不通过原因 / 新回答按原样留在回答模型的对话里
    if (result.text) {
      answerMessages.push(
        { role: 'user', content: instruction },
        {
          role: 'assistant',
          content: next,
          model: answerer,
          ...(result.reasoning ? { reasoning: result.reasoning } : {}),
        }
      )
    }
    const turn = turns[index]
    if (turn) {
      turns[index] = { ...turn, thinking: result.thinking, text: next }
    }
    replaceAnswer(next)
    return next
  }

  try {
    // 每一轮由作答模型给出一次回答；每次修改回答进入下一轮
    let round = 1
    let validatorIndex = 0
    while (round <= maxRounds) {
      const validator = validators[validatorIndex]
      throwIfAborted(signal)
      mark({ round, maxRounds, model: validator.model, passed: false })
      const thread = getCheckThread(validator.model)
      const packet = buildValidationRequest(questionText, answer, thread.length === 0, historyText)
      const { result, index } = await runTurn(
        { round, model: validator.model, kind: 'check', thinking: '', text: '' },
        {
          model: validator.model,
          reasoningEffort: validator.reasoningEffort,
          system,
          transcript: [...thread, { role: 'user', content: packet }],
          updateAnswer: false,
        }
      )
      const verdict = parseValidationVerdict(result.text)
      const turn = turns[index]
      if (turn) {
        turns[index] = {
          ...turn,
          thinking: result.thinking,
          text: result.text,
          passed: verdict.passed,
        }
      }
      publish()
      if (verdict.passed) {
        return settleReply(
          { ...reply, validation: { round, maxRounds, model: validator.model, passed: true } },
          'done',
          Date.now()
        )
      }
      // 保留本轮校验包与校验意见（连同该模型自己的完整思考），下次轮到它时能看到自己的历史意见
      thread.push(
        { role: 'user', content: packet },
        {
          role: 'assistant',
          content: result.text.trim() || 'VERDICT: FAIL',
          model: validator.model,
          ...(result.reasoning ? { reasoning: result.reasoning } : {}),
        }
      )
      failedFeedbacks.push(verdict.feedback)
      // 已达到轮数上限：不再修改回答，输出当前回答
      if (round >= maxRounds) {
        break
      }
      // 不通过则修改回答进入下一轮；后面还有校验模型时交给下一个，最后一位则回到第一位
      round += 1
      answer = await revise(
        round,
        validatorIndex < validators.length - 1
          ? verdict.feedback
          : failedFeedbacks.slice(-3).join('\n\n---\n\n')
      )
      validatorIndex = validatorIndex < validators.length - 1 ? validatorIndex + 1 : 0
    }
  } catch (error) {
    // 停止生成继续交给外层收尾；校验请求失败时保留最新回答，不再继续校验
    if (signal.aborted) {
      throw error
    }
  } finally {
    commits.dispose()
  }
  if (revised) {
    replaceAnswer(answer)
  }
  return settleReply(
    {
      ...reply,
      validation: { round: maxRounds, maxRounds, model: current.model, passed: false },
    },
    'done',
    Date.now()
  )
}

/**
 * 请求并消费流：先补齐附件的 serverId，再发请求；流式增量在前台按动画帧、隐藏标签页按固定间隔
 * 合并刷新内存，完成、失败或停止后落盘。生成期间向其他窗口广播占用状态，同一会话不会被两个窗口同时写入。
 * 补传失败时回复记为 upload 错误，可重试。
 * 服务端判定 file_id 失效时重新补传后重发，退避重试且次数有上限，超过则按原始报错收尾。
 * 回答因输出上限被截断时自动续写（相当于自动点击「继续生成」），整条回答的用量合并到 usageTotal。
 */
const streamReply = async (sessionId: string, initial: AssistantMessage, request: Request) => {
  const controller = new AbortController()
  if (!getSession(sessionId)?.title) {
    titleRequests.add(controller)
  }
  set((state) => ({ streaming: { ...state.streaming, [sessionId]: controller } }))
  let reply = initial
  /**
   * 整条回答的累计用量：usage 只保留最近一次请求（它的输入即当前上下文长度，导出也用这份），
   * 工具往返、自动续写与手动「继续生成」产生的每一次请求都在这里累加。
   */
  let totalUsage: MessageUsage | undefined = initial.usageTotal ?? initial.usage
  /** 已经并入 totalUsage 的那次请求用量，按对象引用判断，避免重复累加 */
  let countedUsage: MessageUsage | undefined = initial.usage
  const countUsage = () => {
    if (reply.usage && reply.usage !== countedUsage) {
      totalUsage = addUsage(totalUsage, reply.usage)
      countedUsage = reply.usage
    }
  }
  /** 界面刷新：前台按帧合并，隐藏标签页按秒合并，避免逐条事件重渲染 */
  const commits = createFlushScheduler(() => updateReply(sessionId, reply))
  const flush = () => commits.flush()
  streamFlushes.set(sessionId, flush)
  // 本窗口开始生成：接管会话（清除其他窗口残留的生成标记），并广播给其他窗口
  clearRemoteStream(sessionId)
  postChatSync({ type: 'stream-start', id: sessionId })
  // 生成期间持有 Web Lock：窗口崩溃或被丢弃时锁由浏览器释放，其他窗口据此解除占用
  const streamLock = acquireStreamLock(sessionId)
  const heartbeat = window.setInterval(
    () => postChatSync({ type: 'stream-alive', id: sessionId }),
    REMOTE_STREAM_ALIVE_INTERVAL
  )

  try {
    /** 文件失效的重发次数，与自动续写次数分开计数 */
    let fileRetries = 0
    /** 已经自动续写的次数 */
    let continuations = 0
    /**
     * DeepSeek 扩展参数的兼容降级：服务端不接受 `title` 或 `latest_reminder` 时（400 / 422）
     * 去掉该项后重发，不向用户报错；降级结果在本次生成内保持，重新发送时恢复尝试。
     */
    let acceptTitle = true
    let acceptReminder = true
    for (;;) {
      // 会话可能在使用另一家服务商；附件补齐、API Key 与请求格式都按会话自己的模型选择
      const provider = providerOf(initial.model ?? getTargetModel(sessionId))
      const apiKey = getProviderApiKey(useSettings.getState(), provider) ?? ''
      /** 附件补齐前出错属于上传失败，请求还没有发出 */
      let preparing = true
      let receivedContent = false
      /** 本次请求是否带上了 title / latest_reminder，供 400、422 时逐项回退判断 */
      let titleRequested = false
      let reminderIncluded = false
      try {
        const prepared = await prepareFiles(sessionId, request, controller.signal, provider)
        preparing = false
        // 百炼的图片 / PDF 附件以 base64 内联：读取本地原件（文本附件的就绪标记已由 prepareFiles 写入）
        const bailianMedia =
          provider === 'bailian'
            ? await collectBailianMedia(prepared, controller.signal)
            : undefined
        // Kimi 的图片附件以 data URI 内联：同样读取本地原件，先按长边上限缩放
        const kimiImages =
          provider === 'kimi' ? await collectKimiImages(prepared, controller.signal) : undefined
        // 附件就绪后获取本轮信息；续写沿用原回答快照，重新生成的快照独立保存。
        const latestReminder = prepared.prefix
          ? prepared.prefix.latestReminder
          : createLatestReminder(useSettings.getState())
        reply = { ...reply, latestReminder }
        updateReply(sessionId, reply)
        persist(sessionId)

        const {
          model,
          maxTokens: maxTokensByModel,
          systemPrompt,
          safetyCheckLevel,
          temperature,
          reasoningEffort,
          searchCount,
          searchNeedContent,
          searchMaxRounds,
          autoContinue,
        } = getModelConfig()
        const curModel = initial.model ?? model
        /** DeepSeek 的联网工具、标题与 latest_reminder 扩展只由 deepseek-flash 提供（其余模型改用客户端工具） */
        const serverExtensions = provider === 'deepseek' && supportsServerExtensions(curModel)
        /**
         * `latest_reminder` 同样只有 deepseek-flash 可用：deepseek-v4-pro 会返回
         * “The latest_reminder message is unavailable for model deepseek-v4-pro. Please use deepseek-flash instead.”
         * 服务端仍拒绝时（400 / 422）由下方降级逻辑去掉后重发。
         */
        const includeReminder = acceptReminder && serverExtensions
        /** 本次请求的 messages 是否带上 latest_reminder：当前提问与历史轮次的快照都算 */
        reminderIncluded =
          includeReminder &&
          (Boolean(latestReminder) ||
            getContextRounds(prepared.history).some(([, round]) => Boolean(round.latestReminder)))

        // 服务端不返回标题的模型（非 DeepSeek 与 deepseek-v4-pro）：首轮用本地截取的提问文本填充会话列表。
        if (!serverExtensions && titleRequests.has(controller) && !controller.signal.aborted) {
          const title = createLocalTitle(prepared.question)
          if (title) {
            updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
          }
          titleRequests.delete(controller)
        }

        /**
         * 推理程度：校验模式下作答用模式模型列表里该模型一行的设置（默认 max），
         * 其余情况用「设置 → 模型」里的全局推理程度。
         */
        const answererIndex = request.validationMode?.models.indexOf(curModel) ?? -1
        const answerReasoningEffort = request.validationMode
          ? getValidationReasoningEffort(
              request.validationMode,
              answererIndex >= 0 ? answererIndex : 0
            )
          : reasoningEffort
        /** 本次请求的输出上限：按模型分别设置，缺省回落到模型自身的输出上限；百炼再按思考模式上限夹取，Kimi 按服务端上限夹取 */
        const configuredMaxTokens =
          maxTokensByModel[curModel] ?? getModelInfo(curModel).maxOutputTokens
        const maxTokens = isBailianModel(curModel)
          ? clampBailianMaxTokens(curModel, configuredMaxTokens, initial.thinking ?? false)
          : isKimiModel(curModel)
            ? clampKimiMaxTokens(configuredMaxTokens)
            : configuredMaxTokens
        // deepseek-flash 仍用服务端联网工具；其他模型改成客户端工具调用：
        // 抓取工具始终声明，搜索工具按智能搜索开关声明，执行体是 DeepSeek Search / Fetch API。
        const useClientTools = !serverExtensions
        const maxToolRounds = useClientTools ? searchMaxRounds : 0
        /**
         * 最后一次允许的自动续写：不再声明工具，并在末尾追加催促说明，
         * 要求模型停止推理、直接总结当前结论（哪怕问题没解决），避免反复思考不给结果。
         */
        const finalContinue =
          autoContinue && continuations + 1 >= getAutoContinueRounds(curModel, maxTokens)
        /** 本次请求开始前已生成的内容长度（正文 + 思考）：自动续写没有产生新内容时不再重复请求 */
        const generatedLength = getReplyGeneratedLength(reply)
        // 续写时 reply.blocks 已包含原回答；工具往返只拼本轮新产生的块，避免重复发送。
        const replyBlocksOffset = reply.blocks.length
        /**
         * 续写前缀不能简单拼接（含工具往返，或回答被校验修改过）：
         * 重发整条往返，再把末尾已生成的正文 / 思考作为 assistant 前缀。
         */
        const resendPrefix = Boolean(prepared.prefix && !prepared.prefix.prefix)
        for (let round = 0; ; round += 1) {
          // 最后一次续写不再声明工具：催促模型直接给出结论，避免又去检索
          const allowTools = round < maxToolRounds && !finalContinue
          const events =
            provider === 'kimi'
              ? // Kimi：OpenAI 兼容接口，图片以 base64 data URI 内联，文档类用 file-extract 抽取的文本
                (() => {
                  const messages = toKimiMessages(
                    prepared.history,
                    prepared.question,
                    prepared.prefix,
                    kimiImages
                  )
                  appendKimiToolMessages(
                    messages,
                    resendPrefix ? reply.blocks : reply.blocks.slice(replyBlocksOffset),
                    resendPrefix
                  )
                  if (finalContinue) {
                    // 催促收尾：停止继续思考 / 检索，直接把已得到的结论总结成最终回答
                    messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
                  }
                  return streamKimiMessage(
                    apiKey,
                    createKimiRequest({
                      // 会话模型属于 Kimi 时按其发送；旧数据异常时回落到默认 Kimi 模型
                      model: isKimiModel(curModel) ? curModel : KIMI_MODEL,
                      system: systemPrompt,
                      messages,
                      reasoningEffort: answerReasoningEffort,
                      maxTokens,
                      tools: allowTools ? getKimiTools(initial.search ?? false) : undefined,
                    }),
                    controller.signal
                  )
                })()
              : provider === 'bailian'
              ? // 百炼：Anthropic 兼容接口，图片 / PDF 以 base64 内联，其余附件用解析文本
                (() => {
                  const messages = toBailianMessages(
                    prepared.history,
                    prepared.question,
                    prepared.prefix,
                    initial.thinking ?? false,
                    bailianMedia
                  )
                  appendBailianToolMessages(
                    messages,
                    resendPrefix ? reply.blocks : reply.blocks.slice(replyBlocksOffset),
                    initial.thinking ?? false,
                    resendPrefix
                  )
                  if (finalContinue) {
                    // 催促收尾：停止继续思考 / 检索，直接把已得到的结论总结成最终回答
                    messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
                  }
                  return streamBailianMessage(
                    apiKey,
                    createBailianRequest({
                      // 会话模型属于百炼时按其发送；旧数据异常时回落到默认百炼模型
                      model: isBailianModel(curModel) ? curModel : BAILIAN_MODEL,
                      system: systemPrompt,
                      messages,
                      thinking: initial.thinking ?? false,
                      reasoningEffort: answerReasoningEffort,
                      maxTokens,
                      temperature,
                      tools: allowTools ? getClientTools(initial.search ?? false) : undefined,
                    }),
                    controller.signal
                  )
                })()
              : provider === 'zhipu'
                ? // 智谱：OpenAI 兼容接口，GLM 模型只接收文本，附件使用解析出的文本
                  (() => {
                    const messages = toZhipuMessages(
                      prepared.history,
                      prepared.question,
                      prepared.prefix
                    )
                    appendZhipuToolMessages(
                      messages,
                      resendPrefix ? reply.blocks : reply.blocks.slice(replyBlocksOffset),
                      resendPrefix
                    )
                    if (finalContinue) {
                      // 催促收尾：停止继续思考 / 检索，直接把已得到的结论总结成最终回答
                      messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
                    }
                    return streamZhipuMessage(
                      apiKey,
                      createZhipuRequest({
                        // 会话模型属于智谱时按其发送；旧数据异常时回落到默认智谱模型
                        model: isZhipuModel(curModel) ? curModel : ZHIPU_MODEL,
                        system: systemPrompt,
                        messages,
                        temperature,
                        reasoningEffort: answerReasoningEffort,
                        maxTokens,
                        tools: allowTools ? getZhipuTools(initial.search ?? false) : undefined,
                      }),
                      controller.signal
                    )
                  })()
                : // DeepSeek：Anthropic 兼容接口，保持原有请求结构
                  (() => {
                    const messages = toRequestMessages(
                      prepared.history,
                      prepared.question,
                      prepared.prefix,
                      initial.thinking ?? false,
                      latestReminder,
                      includeReminder
                    )
                    appendClientToolMessages(
                      messages,
                      resendPrefix ? reply.blocks : reply.blocks.slice(replyBlocksOffset),
                      initial.thinking ?? false,
                      resendPrefix
                    )
                    if (finalContinue) {
                      // 催促收尾：停止继续思考 / 检索，直接把已得到的结论总结成最终回答
                      messages.push({ role: 'user', content: FINAL_CONTINUE_INSTRUCTION })
                    }
                    // 标题只在 deepseek-flash 的会话首轮请求里声明，拿到标题或续写时不再传；
                    // 服务端不接受时本轮降级关闭，标题改用本地截取的提问文本
                    titleRequested =
                      serverExtensions &&
                      acceptTitle &&
                      titleRequests.has(controller) &&
                      !prepared.prefix &&
                      round === 0 &&
                      continuations === 0
                    return streamMessage(
                      apiKey,
                      {
                        model: curModel,
                        system: systemPrompt,
                        max_tokens: maxTokens,
                        messages,
                        thinking: { type: initial.thinking ? 'enabled' : 'disabled' },
                        safety_check: { level: safetyCheckLevel },
                        output_config: { effort: answerReasoningEffort },
                        // deepseek-flash 声明服务端联网工具；其余模型按开关声明客户端工具
                        tools: serverExtensions
                          ? serverTools(initial.search ?? false)
                          : allowTools
                            ? getClientTools(initial.search ?? false)
                            : [],
                        // 会话标题：回答结束时经 message_delta.delta.title 返回，不计费
                        ...(titleRequested ? { title: { enabled: true } } : {}),
                      },
                      controller.signal
                    )
                  })()
          const blockIndexes = new Map<number, number>()
          for await (const event of events) {
            receivedContent ||= event.type === 'content_block_start'
            // 标题可能随任一 message_delta 下发（拒答、出错时通常没有），拿到后不再请求
            if (
              event.type === 'message_delta' &&
              event.delta.title?.trim() &&
              titleRequests.has(controller) &&
              !controller.signal.aborted &&
              !get().importingHistory
            ) {
              const title = event.delta.title.trim()
              updateSession(sessionId, (session) =>
                session.title ? session : { ...session, title }
              )
              titleRequests.delete(controller)
            }
            reply = applyEvent(reply, event, Date.now(), blockIndexes)
            commits.schedule()
          }
          // 每次请求（首轮与每次工具往返）结束都把它自己的 usage 并入整条回答的累计值
          countUsage()

          const pending = useClientTools
            ? getPendingToolUses(reply.blocks.slice(replyBlocksOffset))
            : []
          if (pending.length === 0 || !allowTools) {
            // 没有待执行的工具调用，或已达到轮数上限（本轮未声明工具）时结束。
            reply = settleReply(reply, 'done', Date.now())
            break
          }
          // 工具固定使用 DeepSeek API Key 调用 Search / Fetch 接口；失败结果也回传模型。
          const toolApiKey = getProviderApiKey(useSettings.getState(), 'deepseek') ?? ''
          const results = await Promise.all(
            pending.map((use) =>
              executeClientTool(
                use,
                {
                  apiKey: toolApiKey,
                  searchCount,
                  searchNeedContent,
                  question: prepared.question.content,
                },
                controller.signal
              )
            )
          )
          reply = { ...reply, blocks: [...reply.blocks, ...results] }
          updateReply(sessionId, reply)
          persist(sessionId)
        }
        // 本次请求结束：先把用量并入整条回答的累计值，再判断是否需要自动续写。
        countUsage()
        // 自动续写：输出被截断（含思考阶段被打断、含工具往返的回答）时，
        // 自动把已生成的内容作为 assistant 前缀再请求一次，不需要用户点「继续生成」。
        if (
          shouldAutoContinue({
            reply,
            enabled: autoContinue,
            aborted: controller.signal.aborted,
            continuations,
            generatedBefore: generatedLength,
            // 本条回答累计输出（含工具往返与之前的每次续写），用于判断是否已到模型输出上限
            outputTokensSpent: totalUsage?.output_tokens ?? reply.usage?.output_tokens ?? 0,
            maxTokens,
            model: curModel,
          })
        ) {
          continuations += 1
          // 保留已生成的内容与用量，只清掉本次请求的结束状态
          reply = { ...reply, status: 'pending', stopReason: undefined, stopDetails: undefined }
          // 本轮回答成为下一次请求末尾的 assistant 前缀
          request.prefix = reply
          flush()
          persist(sessionId)
          continue
        }
        // 作答完成后按校验模式依次校验；不通过时由作答模型修改后继续
        if (reply.status === 'done' && request.validationMode && !controller.signal.aborted) {
          flush()
          reply = await runValidation({
            mode: request.validationMode,
            reply,
            history: prepared.history,
            question: prepared.question,
            signal: controller.signal,
            onUpdate: (next) => {
              reply = next
              updateReply(sessionId, next)
            },
          })
          updateReply(sessionId, reply)
          persist(sessionId)
        }
        break
      } catch (error) {
        if (controller.signal.aborted) {
          reply = settleReply(reply, 'stopped', Date.now())
          break
        }
        if (preparing) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'upload',
            message: '',
            localMessage: describeUploadError(error),
            retryable: isRetryableApiError(error),
          })
          break
        }
        // 附件失效：重新补传后重发。收到过内容块（含丢弃的客户端工具）后不自动重发。
        // 只有 DeepSeek 的 file_id 失效可以这样自愈；智谱的解析结果按文本保存，无需重发。
        if (
          provider === 'deepseek' &&
          fileRetries < getModelConfig().fileRetryLimit &&
          !receivedContent &&
          reuploadInvalidatedFiles(sessionId, request, error)
        ) {
          await waitForRetry(fileRetries, controller.signal)
          fileRetries += 1
          if (controller.signal.aborted) {
            reply = settleReply(reply, 'stopped', Date.now())
            break
          }
          continue
        }
        // DeepSeek 扩展参数不被服务端接受（400 / 422）：先去掉 title、再去掉 latest_reminder 后重发，
        // 不向用户报错；会话标题由本地截取的提问文本兜底。只在还没有任何内容时重发。
        if (
          provider === 'deepseek' &&
          !receivedContent &&
          reply.blocks.length === 0 &&
          error instanceof ApiError &&
          error.kind === 'http' &&
          (error.status === 400 || error.status === 422)
        ) {
          if (titleRequested && acceptTitle) {
            acceptTitle = false
            continue
          }
          if (reminderIncluded && acceptReminder) {
            acceptReminder = false
            continue
          }
        }
        if (error instanceof ApiError && error.kind === 'interrupted' && reply.stopReason) {
          // 已收到 message_delta 的结束原因，只是缺了结尾的 message_stop
          reply = settleReply(reply, 'done', Date.now())
        } else if (
          error instanceof ApiError &&
          error.kind === 'interrupted' &&
          getReplyGeneratedLength(reply) > 0
        ) {
          // 断流且没收到结束原因：已生成的正文 / 思考按「已停止」保留，可以继续生成，
          // 不要按报错收尾——报错回复既不能续写，也没有可展示的原因。
          reply = settleReply(reply, 'stopped', Date.now())
        } else if (error instanceof ApiError) {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: error.kind,
            message: error.message,
            status: error.status,
            localMessage: error.localMessage,
          })
        } else {
          reply = settleReply(reply, 'error', Date.now(), {
            kind: 'protocol',
            message: error instanceof Error ? error.message : String(error),
          })
        }
        break
      }
    }
  } finally {
    // 服务端没有返回标题（未开启、被拒答或请求出错）时，用本轮提问补一个本地标题。
    if (titleRequests.has(controller) && !controller.signal.aborted && !get().importingHistory) {
      const title = createLocalTitle(request.question)
      if (title) {
        updateSession(sessionId, (session) => (session.title ? session : { ...session, title }))
      }
    }
    titleRequests.delete(controller)
    streamFlushes.delete(sessionId)
    commits.dispose()
    window.clearInterval(heartbeat)
    postChatSync({ type: 'stream-end', id: sessionId })
    streamLock.release()
    // 收尾时补齐最后一次请求的用量：请求失败或中途停止也照常计费
    countUsage()
    if (totalUsage) {
      reply = { ...reply, usageTotal: totalUsage }
    }
    updateReply(sessionId, reply)
    set((state) => ({
      streaming: Object.fromEntries(
        Object.entries(state.streaming).filter(([id]) => id !== sessionId)
      ),
    }))
    persist(sessionId)
    // 回答正常生成完成时弹出通知并提示音；停止或失败不打扰。
    if (reply.status === 'done' && !get().importingHistory) {
      showCompletionNotice({
        sessionId,
        questionId: request.question.id,
        replyId: reply.id,
        preview: toNoticePreview(request.question),
      })
    }
  }
}
