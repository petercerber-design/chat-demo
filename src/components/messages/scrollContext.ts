import { createContext, useContext } from 'react'

/** 渲染更新后请求滚到底部；用户上滑离开底部时由列表忽略 */
export const ScrollToBottomContext = createContext<() => void>(() => {})

export const useScrollToBottom = () => useContext(ScrollToBottomContext)

/** 消息列表的滚动状态与控制：输入框据此显示「回到底部」按钮 */
export type MessageScrollControls = {
  /** 是否已在底部 */
  atBottom: boolean
  /** 强制滚到底部并恢复跟随 */
  scrollToBottom: () => void
  /** 暂停跟随底部（展开校验过程时保持当前阅读位置） */
  holdScroll: () => void
  /** 恢复跟随策略（不主动滚动） */
  releaseScroll: () => void
  /** 把指定回答的底部滚动到可视区域底部 */
  scrollToReplyBottom: (replyId: string) => void
}

export const MessageScrollContext = createContext<MessageScrollControls>({
  atBottom: true,
  scrollToBottom: () => {},
  holdScroll: () => {},
  releaseScroll: () => {},
  scrollToReplyBottom: () => {},
})

export const useMessageScroll = () => useContext(MessageScrollContext)
