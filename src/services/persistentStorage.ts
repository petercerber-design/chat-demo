const ASKED_KEY = 'chat-demo:persist-requested'

/**
 * 申请持久化存储：浏览器在磁盘空间紧张时不会自动驱逐本站点的 IndexedDB。
 * 对用户主动「清除网站数据」无效；Firefox 会弹一次授权，所以每个浏览器只申请一次。
 */
export const requestPersistentStorage = async (): Promise<void> => {
  try {
    const storage = navigator.storage
    if (typeof storage?.persist !== 'function' || typeof storage.persisted !== 'function') {
      return
    }
    if (await storage.persisted()) {
      return
    }
    if (localStorage.getItem(ASKED_KEY) === '1') {
      return
    }
    localStorage.setItem(ASKED_KEY, '1')
    await storage.persist()
  } catch {
    // 无存储权限或非安全上下文：忽略，不影响正常使用
  }
}
