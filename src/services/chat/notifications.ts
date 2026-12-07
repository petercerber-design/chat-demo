import { create } from 'zustand'
import { playNoticeSound } from '../../utils/noticeSound.js'

/** 回答生成完成的通知：点击后定位到对应的提问或回答 */
export type CompletionNotice = {
  id: number
  sessionId: string
  /** 提问消息 id：从其他会话跳转时定位到它 */
  questionId: string
  /** 回答消息 id：在当前会话时直接滚到回答顶部 */
  replyId: string
  /** 提问摘要，显示在通知里 */
  preview: string
}

type CompletionNoticeState = { notice: CompletionNotice | null }

export const useCompletionNotice = create<CompletionNoticeState>(() => ({ notice: null }))

/** 停留时间：足够点开通知，又不会长期挡住页面；切到其他标签页时留得更久 */
const DURATION = 8000
const HIDDEN_DURATION = 30000
let timer = 0
let sequence = 0

export const dismissCompletionNotice = () => {
  window.clearTimeout(timer)
  useCompletionNotice.setState({ notice: null })
}

/** 展示回答完成通知并播放提示音；同一时间只保留最新一条 */
export const showCompletionNotice = (notice: Omit<CompletionNotice, 'id'>) => {
  window.clearTimeout(timer)
  sequence += 1
  useCompletionNotice.setState({ notice: { ...notice, id: sequence } })
  timer = window.setTimeout(
    () => useCompletionNotice.setState({ notice: null }),
    document.visibilityState === 'hidden' ? HIDDEN_DURATION : DURATION
  )
  playNoticeSound()
}
