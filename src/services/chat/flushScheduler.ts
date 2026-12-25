/**
 * 界面刷新调度：流式增量不再逐条提交到状态，而是先合并。
 * - 前台按动画帧合并，与「每帧一次重渲染」一致；
 * - 隐藏标签页里动画帧会暂停，这时改为按固定间隔合并，避免每个增量都同步重渲染
 *   （后台标签页里做大量渲染会占满主线程，回到前台时还要一次性补上全部工作，
 *   表现为长时间白屏 / 无响应，也会拖慢流读取甚至让连接被服务端断开）；
 * - 回到前台时立即把攒下的内容补绘一次，不等下一个间隔。
 */

/** 隐藏标签页的合并间隔（毫秒） */
const HIDDEN_FLUSH_INTERVAL = 1000

export type FlushScheduler = {
  /** 请求刷新：同一帧 / 同一间隔内的多次请求合并为一次 */
  schedule: () => void
  /** 立即执行尚未进行的刷新并取消已排队的帧 / 定时器 */
  flush: () => void
  /** 取消已排队的刷新并停止响应可见性变化（流结束、组件卸载时调用） */
  dispose: () => void
}

export const createFlushScheduler = (run: () => void): FlushScheduler => {
  let frame = 0
  let timer = 0
  let disposed = false

  const cancel = () => {
    if (frame !== 0) {
      cancelAnimationFrame(frame)
      frame = 0
    }
    if (timer !== 0) {
      window.clearTimeout(timer)
      timer = 0
    }
  }

  const fire = () => {
    frame = 0
    timer = 0
    if (!disposed) {
      run()
    }
  }

  const schedule = () => {
    if (disposed || frame !== 0 || timer !== 0) {
      return
    }
    if (document.visibilityState === 'hidden') {
      timer = window.setTimeout(fire, HIDDEN_FLUSH_INTERVAL)
    } else {
      frame = requestAnimationFrame(fire)
    }
  }

  const onVisibilityChange = () => {
    if (document.visibilityState === 'visible') {
      // 回到前台：立即补绘攒下的内容
      if (timer !== 0) {
        cancel()
        fire()
      }
      return
    }
    // 切到后台：已经排队的动画帧不会执行，改为定时合并，既不堆积也不阻塞流读取
    if (frame !== 0) {
      cancelAnimationFrame(frame)
      frame = 0
      timer = window.setTimeout(fire, HIDDEN_FLUSH_INTERVAL)
    }
  }

  document.addEventListener('visibilitychange', onVisibilityChange)

  const flush = () => {
    cancel()
    if (!disposed) {
      run()
    }
  }

  const dispose = () => {
    disposed = true
    cancel()
    document.removeEventListener('visibilitychange', onVisibilityChange)
  }

  return { schedule, flush, dispose }
}
