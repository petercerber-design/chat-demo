import { create } from 'zustand'
import { normalizeSession } from './branches.js'
import * as db from './db.js'
import { getSessionModel, getSessionProvider } from './models.js'
import { replaceHistory, useChatStore } from './store.js'
import { toSessionSummary, type Session, type SessionSummary } from './types.js'

/**
 * 本地文件夹备份（Chromium 桌面版的 File System Access API）：
 * 用户选定一个本地文件夹后，应用把会话与附件原件按可读的文件结构镜像进去；
 * 之后每次会话保存完成时只重写改动的那一条会话，附件原件只在缺失时写入。
 * 备份文件夹独立于浏览器的站点数据，清除浏览器数据后仍可用「从备份恢复」重建本地记录。
 * 与导出 ZIP 一致，备份不包含 API Key 与设置（它们在 localStorage）。
 *
 * 文件夹结构：
 *   manifest.json               格式标识、最近更新时间与会话数
 *   sessions/{session_id}.json  本地完整会话（含全部分支、校验过程与附件元数据）
 *   sessions_index.json         会话摘要与内容签名（便于查看与全量对账；恢复以 sessions 目录为准）
 *   deleted/{session_id}.json   本地已删除会话的归档：恢复时不还原，原始 JSON 仍保留可查
 *   deleted_index.json          已删除会话的摘要与删除时间，便于在归档里查找
 *   files/{file_id}             附件原件（图片等，按需写入）
 *   files_index.json            原件清单：id、MIME、大小
 */

const MANIFEST_FILE = 'manifest.json'
const SESSIONS_DIR = 'sessions'
const DELETED_DIR = 'deleted'
const FILES_DIR = 'files'
const SESSIONS_INDEX_FILE = 'sessions_index.json'
const DELETED_INDEX_FILE = 'deleted_index.json'
const FILES_INDEX_FILE = 'files_index.json'
const MANIFEST_APP = 'chat-demo-local-backup'
const MANIFEST_VERSION = 1
/** 会话保存后等这么久再写，合并短时间内的多次落盘 */
const BACKUP_DEBOUNCE = 2000

type BackupManifest = {
  app: typeof MANIFEST_APP
  version: number
  updatedAt: number
  /** 最近一次写入时的会话数（sessions 目录） */
  sessions: number
  /** 归档的已删除会话数（deleted 目录） */
  deleted: number
}

type BackupSessionEntry = {
  id: string
  summary: SessionSummary
  /** 写入时的内容签名，全量对账时用来跳过未变化的会话 */
  signature: string
}

type BackupSessionsIndex = { sessions: BackupSessionEntry[] }

type BackupDeletedEntry = {
  id: string
  title: string
  updatedAt: number
  /** 归档时间：首次删除时记录，重复归档保持不变 */
  deletedAt: number
}

type BackupDeletedIndex = { sessions: BackupDeletedEntry[] }

type BackupFileEntry = {
  id: string
  mimeType: string
  size: number
}

type BackupFilesIndex = { files: BackupFileEntry[] }

export type LocalBackupStatus =
  /** 浏览器不支持 File System Access API */
  | 'unsupported'
  /** 未选择备份文件夹 */
  | 'idle'
  /** 已连接：会话保存后自动增量写入 */
  | 'connected'
  /** 已连接但需要用户重新授予写入权限（浏览器重启后常见），恢复后自动补一次全量对账 */
  | 'needs-permission'
  /** 备份文件夹已无法访问（被移动、删除或授权被拒绝），需要重新选择文件夹 */
  | 'needs-folder'
  /** 文件夹里已有一份备份，等待用户选择「用本地数据覆盖」或「从备份恢复」 */
  | 'existing'

/** 断线重连弹窗处理的情况：permission 只需重新授权；folder 需要重新选择文件夹 */
export type LocalBackupPrompt = { reason: 'permission' | 'folder' }

type LocalBackupTask = 'none' | 'backing-up' | 'restoring'

type LocalBackupState = {
  status: LocalBackupStatus
  /** 已连接的备份文件夹名称；未连接为 null */
  folderName: string | null
  /** 文件夹里已有备份的会话数（等待决定时展示） */
  existingCount: number
  /** 最近一次成功写入的时间 */
  lastBackupAt: number | null
  task: LocalBackupTask
  progress: { done: number; total: number } | null
  errorMessage: string | null
  /** 断线重连弹窗：启动或写入时发现与备份文件夹失去连接时弹出 */
  prompt: LocalBackupPrompt | null
}

export const useLocalBackup = create<LocalBackupState>(() => ({
  status: 'idle',
  folderName: null,
  existingCount: 0,
  lastBackupAt: null,
  task: 'none',
  progress: null,
  errorMessage: null,
  prompt: null,
}))

type PermissionMode = 'readwrite'

type PermissionHandle = FileSystemDirectoryHandle & {
  queryPermission?: (descriptor: { mode: PermissionMode }) => Promise<PermissionState>
  requestPermission?: (descriptor: { mode: PermissionMode }) => Promise<PermissionState>
}

type DirectoryPicker = (options?: {
  id?: string
  mode?: PermissionMode
}) => Promise<FileSystemDirectoryHandle>

type PickerWindow = Window & { showDirectoryPicker?: DirectoryPicker }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const errorName = (error: unknown): string => (error as { name?: string } | null)?.name ?? ''

const isNotFound = (error: unknown) => errorName(error) === 'NotFoundError'

const getDirectoryPicker = (): DirectoryPicker | null => {
  if (typeof window === 'undefined') {
    return null
  }
  const picker = (window as PickerWindow).showDirectoryPicker
  return typeof picker === 'function' ? picker : null
}

/** 检查写入权限；request 为 true 时在用户手势里申请（浏览器重启后权限会退回 prompt） */
const checkWritePermission = async (
  dir: FileSystemDirectoryHandle,
  request: boolean
): Promise<boolean> => {
  const handle = dir as PermissionHandle
  if (typeof handle.queryPermission !== 'function') {
    // 没有权限查询接口的实现：交给实际写入判断
    return true
  }
  try {
    if ((await handle.queryPermission({ mode: 'readwrite' })) === 'granted') {
      return true
    }
    if (!request || typeof handle.requestPermission !== 'function') {
      return false
    }
    return (await handle.requestPermission({ mode: 'readwrite' })) === 'granted'
  } catch {
    return false
  }
}

/** 备份沿用会话 / 附件 id 作为文件名，按 URL 规则编码避免特殊字符在本地文件系统上非法 */
const encodeName = (id: string) => encodeURIComponent(id)

const decodeName = (name: string): string | null => {
  try {
    return decodeURIComponent(name)
  } catch {
    return null
  }
}

/** 轻量内容签名：长度 + FNV-1a 哈希，用于全量对账时跳过未变化的会话 */
const signatureOf = (text: string) => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `${text.length.toString(36)}-${(hash >>> 0).toString(16)}`
}

const ensureDirectory = (dir: FileSystemDirectoryHandle, name: string) =>
  dir.getDirectoryHandle(name, { create: true })

const writeFile = async (
  dir: FileSystemDirectoryHandle,
  name: string,
  data: string | Blob
): Promise<void> => {
  const file = await dir.getFileHandle(name, { create: true })
  const stream = await file.createWritable()
  try {
    await stream.write(data)
  } catch (error) {
    await stream.close().catch(() => {})
    throw error
  }
  await stream.close()
}

const writeJson = (dir: FileSystemDirectoryHandle, name: string, value: unknown) =>
  writeFile(dir, name, JSON.stringify(value))

const readFile = async (dir: FileSystemDirectoryHandle, name: string): Promise<File | null> => {
  try {
    return await (await dir.getFileHandle(name)).getFile()
  } catch (error) {
    if (isNotFound(error)) {
      return null
    }
    throw error
  }
}

const readTextFile = async (
  dir: FileSystemDirectoryHandle,
  name: string
): Promise<string | null> => {
  const file = await readFile(dir, name)
  return file ? file.text() : null
}

const readJsonFile = async (dir: FileSystemDirectoryHandle, name: string): Promise<unknown> => {
  const text = await readTextFile(dir, name)
  if (text === null) {
    return null
  }
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

const fileExists = async (dir: FileSystemDirectoryHandle, name: string) => {
  try {
    await dir.getFileHandle(name)
    return true
  } catch (error) {
    if (isNotFound(error)) {
      return false
    }
    throw error
  }
}

const readManifest = async (dir: FileSystemDirectoryHandle): Promise<BackupManifest | null> => {
  const parsed = await readJsonFile(dir, MANIFEST_FILE)
  if (
    isRecord(parsed) &&
    parsed.app === MANIFEST_APP &&
    typeof parsed.version === 'number' &&
    typeof parsed.updatedAt === 'number'
  ) {
    return {
      app: MANIFEST_APP,
      version: parsed.version,
      updatedAt: parsed.updatedAt,
      sessions: typeof parsed.sessions === 'number' ? parsed.sessions : 0,
      deleted: typeof parsed.deleted === 'number' ? parsed.deleted : 0,
    }
  }
  return null
}

const isSummary = (value: unknown): value is SessionSummary =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  typeof value.title === 'string' &&
  typeof value.createdAt === 'number' &&
  typeof value.updatedAt === 'number'

const parseSessionsIndex = (value: unknown): BackupSessionEntry[] => {
  if (!isRecord(value) || !Array.isArray(value.sessions)) {
    return []
  }
  const entries: BackupSessionEntry[] = []
  for (const item of value.sessions) {
    if (isRecord(item) && typeof item.id === 'string' && typeof item.signature === 'string') {
      entries.push({
        id: item.id,
        signature: item.signature,
        summary: isSummary(item.summary)
          ? item.summary
          : {
              id: item.id,
              title: '',
              createdAt: 0,
              updatedAt: 0,
              provider: 'deepseek',
              model: 'deepseek-v4-pro',
              validationModeId: null,
            },
      })
    }
  }
  return entries
}

const parseFilesIndex = (value: unknown): BackupFileEntry[] => {
  if (!isRecord(value) || !Array.isArray(value.files)) {
    return []
  }
  const entries: BackupFileEntry[] = []
  for (const item of value.files) {
    if (isRecord(item) && typeof item.id === 'string') {
      entries.push({
        id: item.id,
        mimeType: typeof item.mimeType === 'string' ? item.mimeType : '',
        size: typeof item.size === 'number' ? item.size : 0,
      })
    }
  }
  return entries
}

const parseDeletedIndex = (value: unknown): BackupDeletedEntry[] => {
  if (!isRecord(value) || !Array.isArray(value.sessions)) {
    return []
  }
  const entries: BackupDeletedEntry[] = []
  for (const item of value.sessions) {
    if (isRecord(item) && typeof item.id === 'string') {
      entries.push({
        id: item.id,
        title: typeof item.title === 'string' ? item.title : '',
        updatedAt: typeof item.updatedAt === 'number' ? item.updatedAt : 0,
        deletedAt: typeof item.deletedAt === 'number' ? item.deletedAt : 0,
      })
    }
  }
  return entries
}

let dirHandle: FileSystemDirectoryHandle | null = null
/** 是否已确认把这个文件夹作为备份目标；false 表示文件夹里已有别的备份，等待用户决定 */
let adopted = false
/** 全量对账是否完成；未完成时启动或重新授权后补一次 */
let synced = false
let sessionsIndex = new Map<string, BackupSessionEntry>()
let filesIndex = new Map<string, BackupFileEntry>()
/** 已删除会话的归档索引：deleted/{id}.json 的摘要与删除时间 */
let deletedIndex = new Map<string, BackupDeletedEntry>()
let listenersBound = false
/** 用户关掉本次重连弹窗后不再自动弹出（重新打开页面或重连成功会复位） */
let promptDismissed = false

/**
 * 请求弹出重连弹窗：同一个页面生命周期里只在断开时自动弹一次，
 * 点「稍后处理」后本次不再打扰（设置里仍可重新连接），下次打开页面会再次提示。
 */
const requestPrompt = (reason: LocalBackupPrompt['reason']) => {
  if (promptDismissed) {
    return
  }
  useLocalBackup.setState({ prompt: { reason } })
}

/** 关闭重连弹窗；本次页面不再自动弹出，下次打开页面继续提示 */
export const dismissBackupPrompt = () => {
  promptDismissed = true
  useLocalBackup.setState({ prompt: null })
}

/** 重连成功或用户主动操作后收起弹窗，并允许下次断开时再次自动弹出 */
const clearPrompt = () => {
  promptDismissed = false
  useLocalBackup.setState({ prompt: null })
}

/** 检查文件夹当前是否还能访问（被移动、删除或无权访问时返回 false） */
const isFolderAccessible = async (dir: FileSystemDirectoryHandle): Promise<boolean> => {
  try {
    await dir.entries().next()
    return true
  } catch {
    return false
  }
}

/** 写入串行队列：增量、删除与全量对账依次执行，不会同时写同一个文件 */
let writeQueue: Promise<unknown> = Promise.resolve()
const enqueueWrite = <T>(run: () => Promise<T>): Promise<T> => {
  const task = writeQueue.then(run)
  writeQueue = task.catch(() => {})
  return task
}

const persistLink = () => {
  db.saveBackupDir(dirHandle ? { handle: dirHandle, adopted, synced } : null).catch(
    db.reportStorageError('save backup folder')
  )
}

const loadIndexes = async (dir: FileSystemDirectoryHandle) => {
  sessionsIndex = new Map()
  filesIndex = new Map()
  deletedIndex = new Map()
  try {
    const sessionsValue = await readJsonFile(dir, SESSIONS_INDEX_FILE)
    for (const entry of parseSessionsIndex(sessionsValue)) {
      sessionsIndex.set(entry.id, entry)
    }
    const filesValue = await readJsonFile(dir, FILES_INDEX_FILE)
    for (const entry of parseFilesIndex(filesValue)) {
      filesIndex.set(entry.id, entry)
    }
    const deletedValue = await readJsonFile(dir, DELETED_INDEX_FILE)
    for (const entry of parseDeletedIndex(deletedValue)) {
      deletedIndex.set(entry.id, entry)
    }
  } catch (error) {
    db.reportStorageError('read local backup index')(error)
  }
}

const writeSessionsIndexFile = (dir: FileSystemDirectoryHandle) => {
  const index: BackupSessionsIndex = {
    sessions: [...sessionsIndex.values()].sort((a, b) => b.summary.updatedAt - a.summary.updatedAt),
  }
  return writeJson(dir, SESSIONS_INDEX_FILE, index)
}

const writeDeletedIndexFile = (dir: FileSystemDirectoryHandle) => {
  const index: BackupDeletedIndex = {
    sessions: [...deletedIndex.values()].sort((a, b) => b.deletedAt - a.deletedAt),
  }
  return writeJson(dir, DELETED_INDEX_FILE, index)
}

const writeFilesIndexFile = (dir: FileSystemDirectoryHandle) => {
  const index: BackupFilesIndex = { files: [...filesIndex.values()] }
  return writeJson(dir, FILES_INDEX_FILE, index)
}

const writeManifestFile = async (dir: FileSystemDirectoryHandle) => {
  const manifest: BackupManifest = {
    app: MANIFEST_APP,
    version: MANIFEST_VERSION,
    updatedAt: Date.now(),
    sessions: sessionsIndex.size,
    deleted: deletedIndex.size,
  }
  await writeJson(dir, MANIFEST_FILE, manifest)
  useLocalBackup.setState({ lastBackupAt: manifest.updatedAt })
}

const reportBackupError = (error: unknown) => {
  db.reportStorageError('local backup')(error)
  if (error instanceof LocalBackupError) {
    // ensureWritable 已切到对应状态并弹出重连弹窗：不再用错误文案覆盖状态行
    return
  }
  const name = errorName(error)
  if (name === 'NotFoundError') {
    // 文件夹被移动 / 删除：切到需要重新选择，并弹出重连弹窗
    useLocalBackup.setState({ status: 'needs-folder', errorMessage: null })
    requestPrompt('folder')
    return
  }
  if (name === 'NotAllowedError') {
    // 写入权限失效：切到需要重新授权，并弹出重连弹窗
    useLocalBackup.setState({ status: 'needs-permission', errorMessage: null })
    requestPrompt('permission')
    return
  }
  useLocalBackup.setState({
    errorMessage: error instanceof Error ? error.message : String(error),
  })
}

/** 会话引用的附件：附件 id → MIME（同一附件只记一次） */
const collectAttachments = (session: Session): Map<string, string> => {
  const attachments = new Map<string, string>()
  for (const message of session.messages) {
    if (message.role !== 'user' || !Array.isArray(message.files)) {
      continue
    }
    for (const file of message.files) {
      if (typeof file?.id === 'string' && !attachments.has(file.id)) {
        attachments.set(file.id, typeof file.mimeType === 'string' ? file.mimeType : '')
      }
    }
  }
  return attachments
}

/** 附件原件只在备份文件夹里缺失时读取并写入；返回索引是否有变化 */
const ensureBackupFile = async (
  filesDir: FileSystemDirectoryHandle,
  id: string,
  mimeType: string
): Promise<boolean> => {
  const name = encodeName(id)
  const existing = filesIndex.get(id)
  if (existing && (await fileExists(filesDir, name))) {
    if (!existing.mimeType && mimeType) {
      filesIndex.set(id, { ...existing, mimeType })
      return true
    }
    return false
  }
  let blob: Blob | undefined
  try {
    blob = await db.loadFile(id)
  } catch {
    blob = undefined
  }
  if (blob) {
    await writeFile(filesDir, name, blob)
    filesIndex.set(id, { id, mimeType: mimeType || blob.type || '', size: blob.size })
    return true
  }
  const onDisk = await readFile(filesDir, name)
  if (onDisk) {
    // 索引丢失但原件已在文件夹里：补回索引
    filesIndex.set(id, { id, mimeType: mimeType || '', size: onDisk.size })
    return true
  }
  // 本地没有原件（导入的文档附件只有元数据）：备份只保留会话里的文件信息
  return false
}

/** 写入一条会话的快照并补齐它引用的附件原件；返回附件索引是否有变化 */
const writeSessionSnapshot = async (
  dir: FileSystemDirectoryHandle,
  session: Session,
  text: string
): Promise<boolean> => {
  const sessionsDir = await ensureDirectory(dir, SESSIONS_DIR)
  await writeFile(sessionsDir, `${encodeName(session.id)}.json`, text)
  const filesDir = await ensureDirectory(dir, FILES_DIR)
  let filesChanged = false
  for (const [id, mimeType] of collectAttachments(session)) {
    if (await ensureBackupFile(filesDir, id, mimeType)) {
      filesChanged = true
    }
  }
  return filesChanged
}

/** 写操作前的权限检查；没有权限时切到 needs-permission 并弹出重连弹窗 */
const ensureWritable = async (
  dir: FileSystemDirectoryHandle,
  request = false
): Promise<boolean> => {
  if (await checkWritePermission(dir, request)) {
    return true
  }
  useLocalBackup.setState({ status: 'needs-permission', folderName: dir.name })
  requestPrompt('permission')
  return false
}

/** 增量写入一条会话：内容未变且文件存在时跳过 */
const writeSessionIncremental = async (
  dir: FileSystemDirectoryHandle,
  sessionId: string
): Promise<void> => {
  const cache = useChatStore.getState().sessionCache
  const session =
    (Object.hasOwn(cache, sessionId) ? cache[sessionId] : undefined) ??
    (await db.loadSession(sessionId))
  if (!session) {
    return
  }
  const text = JSON.stringify(session)
  const signature = signatureOf(text)
  const sessionsDir = await ensureDirectory(dir, SESSIONS_DIR)
  const name = `${encodeName(session.id)}.json`
  const previous = sessionsIndex.get(session.id)
  if (previous?.signature === signature && (await fileExists(sessionsDir, name))) {
    return
  }
  const filesChanged = await writeSessionSnapshot(dir, session, text)
  sessionsIndex.set(session.id, { id: session.id, signature, summary: toSessionSummary(session) })
  if (filesChanged) {
    await writeFilesIndexFile(dir)
  }
  await writeSessionsIndexFile(dir)
  await writeManifestFile(dir)
  useLocalBackup.setState({ errorMessage: null })
}

/** 从会话 JSON 里读标题与更新时间；解析失败时只保留归档文件，不影响后续流程 */
const readSessionMeta = (text: string): { title: string; updatedAt: number } | null => {
  try {
    const parsed: unknown = JSON.parse(text)
    if (isRecord(parsed)) {
      return {
        title: typeof parsed.title === 'string' ? parsed.title : '',
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
      }
    }
  } catch {
    // 非 JSON 内容：原样归档，不记录摘要
  }
  return null
}

/**
 * 把会话移入 deleted/ 归档：恢复时不再还原它，但原始 JSON 仍留在文件夹里可查。
 * 备份里还没有该会话时从内存缓存补写，避免删除时正好落在防抖等待期内而丢失归档。
 */
const archiveSessionFile = async (
  dir: FileSystemDirectoryHandle,
  sessionId: string,
  loadedText?: string
): Promise<void> => {
  const name = `${encodeName(sessionId)}.json`
  const sessionsDir = await ensureDirectory(dir, SESSIONS_DIR)
  let text = loadedText ?? (await readTextFile(sessionsDir, name))
  if (text === null) {
    const cache = useChatStore.getState().sessionCache
    const fallback = Object.hasOwn(cache, sessionId) ? cache[sessionId] : undefined
    text = fallback ? JSON.stringify(fallback) : null
  }
  if (text === null) {
    // 从未进入备份、本机也已没有内容：只清理索引
    sessionsIndex.delete(sessionId)
    return
  }
  const deletedDir = await ensureDirectory(dir, DELETED_DIR)
  await writeFile(deletedDir, name, text)
  try {
    await sessionsDir.removeEntry(name)
  } catch (error) {
    if (!isNotFound(error)) {
      throw error
    }
  }
  const summary = sessionsIndex.get(sessionId)?.summary
  const meta = readSessionMeta(text)
  deletedIndex.set(sessionId, {
    id: sessionId,
    title: summary?.title ?? meta?.title ?? '',
    updatedAt: summary?.updatedAt ?? meta?.updatedAt ?? 0,
    deletedAt: deletedIndex.get(sessionId)?.deletedAt ?? Date.now(),
  })
  sessionsIndex.delete(sessionId)
}

/** 会话重新回到本机（例如导入归档）：移除它的删除归档，避免同一会话同时出现在两个目录 */
const unarchiveSessionFile = async (dir: FileSystemDirectoryHandle, sessionId: string) => {
  if (!deletedIndex.has(sessionId)) {
    return
  }
  const deletedDir = await ensureDirectory(dir, DELETED_DIR)
  try {
    await deletedDir.removeEntry(`${encodeName(sessionId)}.json`)
  } catch (error) {
    if (!isNotFound(error)) {
      throw error
    }
  }
  deletedIndex.delete(sessionId)
}

/** 会话从本地删除后移入归档；附件原件可能仍被其他会话引用，留给全量对账清理 */
const archiveSessionFromBackup = async (
  dir: FileSystemDirectoryHandle,
  sessionId: string
): Promise<void> => {
  await archiveSessionFile(dir, sessionId)
  await writeSessionsIndexFile(dir)
  await writeDeletedIndexFile(dir)
  await writeManifestFile(dir)
}

/** 归档的已删除会话引用的附件：全量对账时保留这些原件，保证归档 JSON 里的附件仍可查 */
const collectArchivedAttachments = async (
  dir: FileSystemDirectoryHandle
): Promise<Map<string, string>> => {
  const attachments = new Map<string, string>()
  let deletedDir: FileSystemDirectoryHandle
  try {
    deletedDir = await dir.getDirectoryHandle(DELETED_DIR)
  } catch (error) {
    if (isNotFound(error)) {
      return attachments
    }
    throw error
  }
  for await (const [name, handle] of deletedDir.entries()) {
    if (handle.kind !== 'file' || !name.endsWith('.json')) {
      continue
    }
    const text = await (handle as FileSystemFileHandle).getFile().then((file) => file.text())
    const session = parseBackupSession(text, name)
    if (!session) {
      continue
    }
    for (const [id, mimeType] of collectAttachments(session)) {
      if (!attachments.has(id)) {
        attachments.set(id, mimeType)
      }
    }
  }
  return attachments
}

/**
 * 全量对账：写入本地所有会话（内容未变的跳过），删除备份里已不存在的会话，
 * 补齐缺失的附件原件并清理不再被任何会话引用的原件。返回本地会话数。
 * 只能在本模块的写入队列里调用（见 syncLocalBackup）。
 */
const syncLocalBackupInternal = async (): Promise<number> => {
  const dir = dirHandle
  if (!dir) {
    throw new LocalBackupError('no-folder')
  }
  if (!(await ensureWritable(dir, true))) {
    throw new LocalBackupError('permission')
  }
  const summaries = await db.loadSessionSummaries()
  const total = summaries.length
  useLocalBackup.setState({ task: 'backing-up', progress: { done: 0, total }, errorMessage: null })
  try {
    const sessionsDir = await ensureDirectory(dir, SESSIONS_DIR)
    const filesDir = await ensureDirectory(dir, FILES_DIR)
    const localIds = new Set<string>()
    const referencedFiles = new Map<string, string>()
    const cache = useChatStore.getState().sessionCache
    for (let index = 0; index < summaries.length; index += 1) {
      const summary = summaries[index]
      const session =
        (Object.hasOwn(cache, summary.id) ? cache[summary.id] : undefined) ??
        (await db.loadSession(summary.id))
      if (!session) {
        continue
      }
      localIds.add(summary.id)
      if (deletedIndex.has(summary.id)) {
        // 会话重新出现在本机：移除它的删除归档，避免同一会话同时出现在两个目录
        await unarchiveSessionFile(dir, summary.id)
      }
      for (const [id, mimeType] of collectAttachments(session)) {
        if (!referencedFiles.has(id)) {
          referencedFiles.set(id, mimeType)
        }
      }
      const text = JSON.stringify(session)
      const signature = signatureOf(text)
      const name = `${encodeName(summary.id)}.json`
      const previous = sessionsIndex.get(summary.id)
      if (!(previous?.signature === signature && (await fileExists(sessionsDir, name)))) {
        await writeSessionSnapshot(dir, session, text)
      }
      sessionsIndex.set(summary.id, {
        id: summary.id,
        signature,
        summary: toSessionSummary(session),
      })
      useLocalBackup.setState({ progress: { done: index + 1, total } })
    }
    for (const id of [...sessionsIndex.keys()]) {
      if (!localIds.has(id)) {
        sessionsIndex.delete(id)
      }
    }
    for await (const [name, handle] of sessionsDir.entries()) {
      if (handle.kind !== 'file' || !name.endsWith('.json')) {
        continue
      }
      const id = decodeName(name.slice(0, -'.json'.length))
      if (id === null) {
        continue
      }
      if (!localIds.has(id)) {
        // 本机已删除：移入 deleted/ 归档，恢复时不再还原，原始数据仍可在文件夹里查看
        const text = await readTextFile(sessionsDir, name)
        await archiveSessionFile(dir, id, text ?? undefined)
      }
    }
    // 归档的已删除会话引用的附件也保留，方便在 deleted/ 里查看原始数据
    for (const [id, mimeType] of await collectArchivedAttachments(dir)) {
      if (!referencedFiles.has(id)) {
        referencedFiles.set(id, mimeType)
      }
    }
    for (const [id, mimeType] of referencedFiles) {
      await ensureBackupFile(filesDir, id, mimeType)
    }
    for (const id of [...filesIndex.keys()]) {
      if (!referencedFiles.has(id)) {
        filesIndex.delete(id)
      }
    }
    for await (const [name, handle] of filesDir.entries()) {
      if (handle.kind !== 'file') {
        continue
      }
      const id = decodeName(name)
      if (id === null || !referencedFiles.has(id)) {
        await filesDir.removeEntry(name)
      }
    }
    await writeFilesIndexFile(dir)
    await writeSessionsIndexFile(dir)
    await writeDeletedIndexFile(dir)
    await writeManifestFile(dir)
    synced = true
    persistLink()
    useLocalBackup.setState({ errorMessage: null })
    return total
  } finally {
    useLocalBackup.setState({ task: 'none', progress: null })
  }
}

/** 全量对账（进入写入队列，供设置里的「立即备份」调用） */
export const syncLocalBackup = (): Promise<number> => enqueueWrite(() => syncLocalBackupInternal())

export type LocalBackupErrorReason = 'permission' | 'no-folder' | 'invalid-backup' | 'empty-backup'

/** 备份操作的可预期失败：界面按 reason 显示对应提示 */
export class LocalBackupError extends Error {
  constructor(readonly reason: LocalBackupErrorReason) {
    super(reason)
    this.name = 'LocalBackupError'
  }
}

const isBackupMessage = (value: unknown): boolean =>
  isRecord(value) &&
  typeof value.id === 'string' &&
  (value.role === 'user' || value.role === 'assistant')

/** 读取并校验备份里的单条会话文件；文件名必须与内容里的 id 对应 */
const parseBackupSession = (text: string, fileName: string): Session | null => {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    return null
  }
  if (!isRecord(parsed)) {
    return null
  }
  const id = parsed.id
  if (typeof id !== 'string' || `${encodeName(id)}.json` !== fileName) {
    return null
  }
  if (!Array.isArray(parsed.messages) || !parsed.messages.every(isBackupMessage)) {
    return null
  }
  if (typeof parsed.createdAt !== 'number' || typeof parsed.updatedAt !== 'number') {
    return null
  }
  const session: Session = {
    ...(parsed as unknown as Session),
    title: typeof parsed.title === 'string' ? parsed.title : '',
  }
  const normalized = normalizeSession(session)
  // 与打开本地会话一致：旧记录缺少服务商与模型时补默认值
  return normalized.provider === undefined || normalized.model === undefined
    ? {
        ...normalized,
        provider: getSessionProvider(normalized),
        model: getSessionModel(normalized),
      }
    : normalized
}

const readBackupSessions = async (dir: FileSystemDirectoryHandle): Promise<Session[]> => {
  let sessionsDir: FileSystemDirectoryHandle
  try {
    sessionsDir = await dir.getDirectoryHandle(SESSIONS_DIR)
  } catch (error) {
    if (isNotFound(error)) {
      return []
    }
    throw error
  }
  const sessions: Session[] = []
  for await (const [name, handle] of sessionsDir.entries()) {
    if (handle.kind !== 'file' || !name.endsWith('.json')) {
      continue
    }
    const text = await (handle as FileSystemFileHandle).getFile().then((file) => file.text())
    const session = parseBackupSession(text, name)
    if (session) {
      sessions.push(session)
    }
  }
  return sessions
}

/** 读取会话引用到的附件原件；MIME 优先取会话里的附件信息，其次取文件索引 */
const readBackupFiles = async (
  dir: FileSystemDirectoryHandle,
  sessions: Session[]
): Promise<db.StoredFile[]> => {
  const referenced = new Map<string, string>()
  for (const session of sessions) {
    for (const [id, mimeType] of collectAttachments(session)) {
      if (!referenced.has(id)) {
        referenced.set(id, mimeType)
      }
    }
  }
  if (referenced.size === 0) {
    return []
  }
  try {
    const indexValue = await readJsonFile(dir, FILES_INDEX_FILE)
    for (const entry of parseFilesIndex(indexValue)) {
      if (referenced.has(entry.id) && entry.mimeType && !referenced.get(entry.id)) {
        referenced.set(entry.id, entry.mimeType)
      }
    }
  } catch {
    // 索引缺失不影响恢复：没有 MIME 时按文件字节处理
  }
  let filesDir: FileSystemDirectoryHandle
  try {
    filesDir = await dir.getDirectoryHandle(FILES_DIR)
  } catch (error) {
    if (isNotFound(error)) {
      return []
    }
    throw error
  }
  const files: db.StoredFile[] = []
  for await (const [name, handle] of filesDir.entries()) {
    if (handle.kind !== 'file') {
      continue
    }
    const id = decodeName(name)
    if (id === null || !referenced.has(id)) {
      continue
    }
    const file = await (handle as FileSystemFileHandle).getFile()
    files.push({
      id,
      blob: new Blob([await file.arrayBuffer()], {
        type: referenced.get(id) || file.type || '',
      }),
    })
  }
  return files
}

const pendingTimers = new Map<string, number>()

/** 会话保存后安排一次增量写入；短时间内对同一会话的多次保存合并为一次 */
const scheduleBackup = (sessionId: string) => {
  if (useLocalBackup.getState().status !== 'connected' || !adopted || !dirHandle) {
    return
  }
  const previous = pendingTimers.get(sessionId)
  if (previous !== undefined) {
    window.clearTimeout(previous)
  }
  pendingTimers.set(
    sessionId,
    window.setTimeout(() => {
      pendingTimers.delete(sessionId)
      void enqueueWrite(async () => {
        const dir = dirHandle
        if (!dir || !adopted || useLocalBackup.getState().status !== 'connected') {
          return
        }
        if (!(await ensureWritable(dir))) {
          return
        }
        try {
          await writeSessionIncremental(dir, sessionId)
        } catch (error) {
          reportBackupError(error)
        }
      })
    }, BACKUP_DEBOUNCE)
  )
}

/** 会话删除后同步删除备份里的会话文件（先取消排队中的增量写入） */
const scheduleRemoval = (sessionId: string) => {
  if (useLocalBackup.getState().status !== 'connected' || !adopted || !dirHandle) {
    return
  }
  const pending = pendingTimers.get(sessionId)
  if (pending !== undefined) {
    window.clearTimeout(pending)
    pendingTimers.delete(sessionId)
  }
  void enqueueWrite(async () => {
    const dir = dirHandle
    if (!dir || !adopted) {
      return
    }
    if (!(await ensureWritable(dir))) {
      return
    }
    try {
      await archiveSessionFromBackup(dir, sessionId)
    } catch (error) {
      reportBackupError(error)
    }
  })
}

/**
 * 启动时恢复上次选定的备份文件夹：已授权则继续自动备份；
 * 权限退回 prompt 时提示重新授权；上次未完成的全量对账在后台补一次。
 */
export const initLocalBackup = async (): Promise<void> => {
  if (!getDirectoryPicker()) {
    useLocalBackup.setState({ status: 'unsupported' })
    return
  }
  if (!listenersBound) {
    listenersBound = true
    db.onSessionSaved((session) => scheduleBackup(session.id))
    db.onSessionRemoved((sessionId) => scheduleRemoval(sessionId))
  }
  let link: Awaited<ReturnType<typeof db.loadBackupDir>>
  try {
    link = await db.loadBackupDir()
  } catch (error) {
    db.reportStorageError('read backup folder')(error)
    return
  }
  if (!link) {
    return
  }
  dirHandle = link.handle
  adopted = link.adopted
  synced = link.synced
  if (!(await checkWritePermission(link.handle, false))) {
    useLocalBackup.setState({ status: 'needs-permission', folderName: link.handle.name })
    // 已启用过备份：启动后直接弹出重连弹窗让用户点一次重新授权
    if (adopted) {
      requestPrompt('permission')
    }
    return
  }
  if (!adopted) {
    // 上次选中的文件夹里已有备份但还没决定：等用户选择覆盖或恢复
    const manifest = await readManifest(link.handle).catch(() => null)
    useLocalBackup.setState({
      status: 'existing',
      folderName: link.handle.name,
      existingCount: manifest?.sessions ?? 0,
    })
    return
  }
  if (!(await isFolderAccessible(link.handle))) {
    // 文件夹被移动、删除或无权访问：弹窗让用户重新选择文件夹
    useLocalBackup.setState({ status: 'needs-folder', folderName: link.handle.name })
    requestPrompt('folder')
    return
  }
  await loadIndexes(link.handle)
  useLocalBackup.setState({ status: 'connected', folderName: link.handle.name })
  if (!synced) {
    void enqueueWrite(async () => {
      const dir = dirHandle
      if (!dir) {
        return
      }
      if (!(await ensureWritable(dir))) {
        return
      }
      try {
        await syncLocalBackupInternal()
      } catch (error) {
        reportBackupError(error)
      }
    })
  }
}

export type ChooseBackupResult = 'new' | 'existing' | 'cancelled' | 'unsupported'

/** 在设置里选择备份文件夹；新文件夹立即全量写入，已有备份的文件夹等用户决定覆盖或恢复 */
export const chooseBackupFolder = async (): Promise<ChooseBackupResult> => {
  const picker = getDirectoryPicker()
  if (!picker) {
    useLocalBackup.setState({ status: 'unsupported' })
    return 'unsupported'
  }
  let handle: FileSystemDirectoryHandle
  try {
    handle = await picker({ id: 'chat-demo-backup', mode: 'readwrite' })
  } catch (error) {
    if (errorName(error) === 'AbortError') {
      return 'cancelled'
    }
    throw error
  }
  if (!(await checkWritePermission(handle, true))) {
    throw new LocalBackupError('permission')
  }
  clearPrompt()
  dirHandle = handle
  await loadIndexes(handle)
  const manifest = await readManifest(handle)
  if (manifest) {
    adopted = false
    synced = false
    persistLink()
    useLocalBackup.setState({
      status: 'existing',
      folderName: handle.name,
      existingCount: manifest.sessions,
      lastBackupAt: null,
      errorMessage: null,
    })
    return 'existing'
  }
  adopted = true
  synced = false
  persistLink()
  useLocalBackup.setState({
    status: 'connected',
    folderName: handle.name,
    existingCount: 0,
    lastBackupAt: null,
    errorMessage: null,
  })
  try {
    await enqueueWrite(() => syncLocalBackupInternal())
  } catch (error) {
    reportBackupError(error)
  }
  return 'new'
}

export type ReconnectResult = 'connected' | 'cancelled' | 'unsupported'

/**
 * 断线重连弹窗里的「重新选择文件夹」：此前已启用备份，重新选到文件夹后直接接管并补一次全量对账。
 * 选到原来的备份文件夹会沿用其中的数据；选到别的已有备份时，那边多出来的会话会移入 deleted/ 归档。
 */
export const reconnectBackupFolder = async (): Promise<ReconnectResult> => {
  const picker = getDirectoryPicker()
  if (!picker) {
    useLocalBackup.setState({ status: 'unsupported', prompt: null })
    return 'unsupported'
  }
  let handle: FileSystemDirectoryHandle
  try {
    handle = await picker({ id: 'chat-demo-backup', mode: 'readwrite' })
  } catch (error) {
    if (errorName(error) === 'AbortError') {
      return 'cancelled'
    }
    throw error
  }
  if (!(await checkWritePermission(handle, true))) {
    throw new LocalBackupError('permission')
  }
  dirHandle = handle
  adopted = true
  synced = false
  await loadIndexes(handle)
  persistLink()
  clearPrompt()
  useLocalBackup.setState({
    status: 'connected',
    folderName: handle.name,
    existingCount: 0,
    lastBackupAt: null,
    errorMessage: null,
  })
  try {
    await enqueueWrite(() => syncLocalBackupInternal())
  } catch (error) {
    reportBackupError(error)
  }
  return 'connected'
}

/** 用本地数据覆盖备份文件夹（已有备份时需用户确认后调用） */
export const adoptBackupFolder = async (): Promise<number> => {
  const dir = dirHandle
  if (!dir) {
    throw new LocalBackupError('no-folder')
  }
  if (!(await ensureWritable(dir, true))) {
    throw new LocalBackupError('permission')
  }
  adopted = true
  clearPrompt()
  persistLink()
  useLocalBackup.setState({ status: 'connected', existingCount: 0, errorMessage: null })
  return enqueueWrite(() => syncLocalBackupInternal())
}

/** 从已连接的备份文件夹恢复：用备份替换本机全部会话与附件，返回恢复的会话数 */
export const restoreBackupFolder = (): Promise<number> =>
  enqueueWrite(async () => {
    const dir = dirHandle
    if (!dir) {
      throw new LocalBackupError('no-folder')
    }
    if (!(await ensureWritable(dir, true))) {
      throw new LocalBackupError('permission')
    }
    const manifest = await readManifest(dir)
    if (!manifest) {
      throw new LocalBackupError('invalid-backup')
    }
    useLocalBackup.setState({
      task: 'restoring',
      progress: { done: 0, total: manifest.sessions },
      errorMessage: null,
    })
    try {
      const sessions = await readBackupSessions(dir)
      const files = await readBackupFiles(dir, sessions)
      if (sessions.length === 0) {
        // 备份文件夹里没有可恢复的会话：不覆盖本机数据
        throw new LocalBackupError(manifest.sessions > 0 ? 'invalid-backup' : 'empty-backup')
      }
      const total = sessions.length
      useLocalBackup.setState({ progress: { done: 0, total } })
      const count = await replaceHistory(async () => {
        const sessionBatch = 16
        for (let index = 0; index < sessions.length; index += sessionBatch) {
          await db.addStagingSessions(sessions.slice(index, index + sessionBatch))
          useLocalBackup.setState({
            progress: { done: Math.min(index + sessionBatch, total), total },
          })
        }
        const fileBatch = 8
        for (let index = 0; index < files.length; index += fileBatch) {
          await db.saveStagingFiles(files.slice(index, index + fileBatch))
        }
      })
      adopted = true
      synced = true
      clearPrompt()
      persistLink()
      useLocalBackup.setState({
        status: 'connected',
        existingCount: 0,
        lastBackupAt: Date.now(),
        errorMessage: null,
      })
      return count
    } finally {
      useLocalBackup.setState({ task: 'none', progress: null })
    }
  })

/** 浏览器重启后重新授予写入权限；授权成功后补一次全量对账，期间漏掉的改动会被写入 */
export const grantBackupPermission = async (): Promise<boolean> => {
  const dir = dirHandle
  if (!dir) {
    return false
  }
  if (!(await checkWritePermission(dir, true))) {
    return false
  }
  await loadIndexes(dir)
  clearPrompt()
  if (!adopted) {
    const manifest = await readManifest(dir).catch(() => null)
    useLocalBackup.setState({
      status: 'existing',
      folderName: dir.name,
      existingCount: manifest?.sessions ?? 0,
      errorMessage: null,
    })
    return true
  }
  useLocalBackup.setState({ status: 'connected', existingCount: 0, errorMessage: null })
  void enqueueWrite(async () => {
    const current = dirHandle
    if (!current) {
      return
    }
    try {
      await syncLocalBackupInternal()
    } catch (error) {
      reportBackupError(error)
    }
  })
  return true
}

/** 断开备份文件夹（只删除连接信息，不删除文件夹里的备份数据） */
export const disconnectBackupFolder = async (): Promise<void> => {
  for (const timer of pendingTimers.values()) {
    window.clearTimeout(timer)
  }
  pendingTimers.clear()
  dirHandle = null
  adopted = false
  synced = false
  sessionsIndex = new Map()
  filesIndex = new Map()
  deletedIndex = new Map()
  clearPrompt()
  await db.saveBackupDir(null).catch(db.reportStorageError('clear backup folder'))
  useLocalBackup.setState({
    status: getDirectoryPicker() ? 'idle' : 'unsupported',
    folderName: null,
    existingCount: 0,
    lastBackupAt: null,
    errorMessage: null,
  })
}

/** 导入、清空或恢复后用本地数据与备份做一次全量对账 */
export const syncLocalBackupIfConnected = (): void => {
  if (!dirHandle || !adopted || useLocalBackup.getState().status !== 'connected') {
    return
  }
  void enqueueWrite(async () => {
    const dir = dirHandle
    if (!dir) {
      return
    }
    if (!(await ensureWritable(dir))) {
      return
    }
    try {
      await syncLocalBackupInternal()
    } catch (error) {
      reportBackupError(error)
    }
  })
}
