import { useTranslate } from '../../i18n/index.js'
import { dismissCompletionNotice, useCompletionNotice } from '../../services/chat/notifications.js'
import { selectSession, useChatStore } from '../../services/chat/store.js'
import { IconButton } from '../base/IconButton.js'
import { IconCheckOutline16, IconCloseOutline16 } from '../base/icons.js'
import { requestScrollTo } from './scrollTarget.js'
import styles from './CompletionNotice.module.css'

/** 回答生成完成的右上角通知：点击后跳到对应会话的提问或回答 */
export const CompletionNotice = () => {
  const t = useTranslate()
  const notice = useCompletionNotice((state) => state.notice)
  if (!notice) {
    return null
  }
  const open = () => {
    dismissCompletionNotice()
    // 不在该会话时先切过去并定位到提问；已在回答页则直接滚到这条回答顶部。
    const sameSession = useChatStore.getState().activeId === notice.sessionId
    requestScrollTo({
      sessionId: notice.sessionId,
      messageId: sameSession ? notice.replyId : notice.questionId,
      kind: sameSession ? 'reply' : 'question',
    })
    if (!sameSession) {
      selectSession(notice.sessionId)
    }
  }
  return (
    <div className={styles.notice} role="status">
      <button type="button" className={styles.main} onClick={open}>
        <span className={styles.icon}>
          <IconCheckOutline16 />
        </span>
        <span className={styles.body}>
          <span className={styles.title}>{t('replyCompleted')}</span>
          {notice.preview ? <span className={styles.preview}>{notice.preview}</span> : null}
        </span>
      </button>
      <IconButton
        className={styles.close}
        icon={<IconCloseOutline16 />}
        tooltip={t('close')}
        onClick={dismissCompletionNotice}
      />
    </div>
  )
}
