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
}

export const MessageScrollContext = createContext<MessageScrollControls>({
  atBottom: true,
  scrollToBottom: () => {},
})

export const useMessageScroll = () => useContext(MessageScrollContext)
