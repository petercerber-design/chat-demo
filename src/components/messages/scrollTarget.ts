import { create } from 'zustand'

/** 完成通知点击后要跳转的位置：会话内的一条提问或回答 */
export type ScrollTarget = {
  sessionId: string
  messageId: string
  /** question 定位到提问顶部，reply 定位到回答顶部 */
  kind: 'question' | 'reply'
}

type ScrollTargetState = { target: ScrollTarget | null }

export const useScrollTarget = create<ScrollTargetState>(() => ({ target: null }))

/** 等待消息列表消费的上限；会话加载失败时不至于一直保留跳转目标 */
const EXPIRE = 10000
let timer = 0

/** 记录跳转目标；消息列表渲染后消费并清除 */
export const requestScrollTo = (target: ScrollTarget) => {
  window.clearTimeout(timer)
  useScrollTarget.setState({ target })
  timer = window.setTimeout(clearScrollTarget, EXPIRE)
}

export const clearScrollTarget = () => {
  window.clearTimeout(timer)
  useScrollTarget.setState({ target: null })
}
