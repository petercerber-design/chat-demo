/** 提示音共用的音频上下文；浏览器限制自动播放时静默失败 */
let context: AudioContext | null = null

const getContext = () => {
  try {
    context ??= new AudioContext()
    if (context.state === 'suspended') {
      context.resume().catch(() => {})
    }
    return context
  } catch {
    return null
  }
}

/** 用户点击发送时预热音频上下文，避免完成提示音被自动播放策略拦截 */
export const primeNoticeSound = () => {
  getContext()
}

/** 用两声短促的合成音提示回答已生成，不依赖音频文件 */
export const playNoticeSound = () => {
  const audio = getContext()
  if (!audio) {
    return
  }
  try {
    const start = audio.currentTime
    const gain = audio.createGain()
    gain.connect(audio.destination)
    gain.gain.setValueAtTime(0.0001, start)
    gain.gain.exponentialRampToValueAtTime(0.12, start + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.45)
    // A5 与 D6 两声，轻声提示，避免打扰
    ;[880, 1174.66].forEach((frequency, index) => {
      const oscillator = audio.createOscillator()
      oscillator.type = 'sine'
      oscillator.frequency.value = frequency
      oscillator.connect(gain)
      oscillator.start(start + index * 0.12)
      oscillator.stop(start + 0.5)
    })
  } catch {
    // 不支持 Web Audio 时忽略
  }
}
