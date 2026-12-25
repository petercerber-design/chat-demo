import type { SessionSummary } from './types.js'

/**
 * 多窗口协作：同源的多个窗口共享同一份 IndexedDB，各自在内存里保留会话副本。
 * - 某个窗口保存或删除会话后广播出去，其他窗口据此更新列表并重新读取（或丢弃）过期副本，
 *   避免旧副本写回覆盖新内容造成对话丢失；
 * - 生成回答期间广播 stream 状态，其他窗口不再对同一会话发起写入；
 * - 生成中的窗口同时持有一个 Web Lock，窗口崩溃或被浏览器丢弃时锁自动释放，
 *   其他窗口据此判断「对方仍在生成」是否还有效。
 * 环境不支持 BroadcastChannel 时退化为单窗口：只靠 IndexedDB 读写，不影响正常使用。
 */

export type ChatSyncMessage =
  | { type: 'saved'; id: string; summary: SessionSummary }
  | { type: 'removed'; id: string }
  | { type: 'stream-start'; id: string }
  | { type: 'stream-alive'; id: string }
  | { type: 'stream-end'; id: string }

const CHANNEL_NAME = 'chat-demo:chat'
const STREAM_LOCK_PREFIX = 'chat-demo:stream:'

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object'

const isSummary = (value: unknown): value is SessionSummary =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.title === 'string' &&
  typeof value.createdAt === 'number' &&
  typeof value.updatedAt === 'number'

/** 只接受本应用发出的消息形状；其他同源页面写入的内容直接忽略 */
const isSyncMessage = (value: unknown): value is ChatSyncMessage => {
  if (!isRecord(value) || typeof value.type !== 'string') {
    return false
  }
  switch (value.type) {
    case 'saved':
      return typeof value.id === 'string' && isSummary(value.summary)
    case 'removed':
    case 'stream-start':
    case 'stream-alive':
    case 'stream-end':
      return typeof value.id === 'string'
    default:
      return false
  }
}

let channel: BroadcastChannel | null | undefined

const getChannel = (): BroadcastChannel | null => {
  if (channel !== undefined) {
    return channel
  }
  try {
    channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL_NAME)
  } catch {
    // file:// 等环境下无法创建通道：退化为单窗口
    channel = null
  }
  return channel
}

/** 通知其他窗口（不会发给本窗口）；无法广播时静默忽略 */
export const postChatSync = (message: ChatSyncMessage) => {
  try {
    getChannel()?.postMessage(message)
  } catch {
    // 通道已关闭等异常不影响本窗口
  }
}

/** 监听其他窗口的会话变化；返回取消监听的函数 */
export const subscribeChatSync = (listener: (message: ChatSyncMessage) => void): (() => void) => {
  const current = getChannel()
  if (!current) {
    return () => {}
  }
  const onMessage = (event: MessageEvent<unknown>) => {
    if (isSyncMessage(event.data)) {
      listener(event.data)
    }
  }
  current.addEventListener('message', onMessage)
  return () => current.removeEventListener('message', onMessage)
}

/** 生成锁的释放函数；释放后其他窗口可以确认本窗口已不再生成 */
export type StreamLock = { release: () => void }

/**
 * 持有会话的生成锁。窗口关闭、崩溃或被浏览器丢弃时浏览器自动释放锁，
 * 所以其他窗口可以用它确认「仍在生成」是否真实有效。
 * 不支持 Web Locks 时返回空的释放函数，仅依赖广播。
 */
export const acquireStreamLock = (sessionId: string): StreamLock => {
  let resolveLock: (() => void) | null = null
  let released = false
  const release = () => {
    released = true
    resolveLock?.()
    resolveLock = null
  }
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks) {
    return { release }
  }
  try {
    void locks
      .request(`${STREAM_LOCK_PREFIX}${sessionId}`, { ifAvailable: true }, (lock) => {
        // 申请到达前流已结束，或锁被别的窗口占用：不持有
        if (!lock || released) {
          return undefined
        }
        return new Promise<void>((resolve) => {
          resolveLock = resolve
        })
      })
      .catch(() => {})
  } catch {
    // 非安全上下文等场景没有 Web Locks
  }
  return { release }
}

/** 当前仍被持有的生成锁对应会话；环境不支持查询时返回 null（保留广播状态） */
export const getHeldStreamIds = async (): Promise<Set<string> | null> => {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks
  if (!locks || typeof locks.query !== 'function') {
    return null
  }
  try {
    const { held } = await locks.query()
    return new Set(
      (held ?? [])
        .map((lock) => lock.name)
        .filter(
          (name): name is string => typeof name === 'string' && name.startsWith(STREAM_LOCK_PREFIX)
        )
        .map((name) => name.slice(STREAM_LOCK_PREFIX.length))
    )
  } catch {
    return null
  }
}
