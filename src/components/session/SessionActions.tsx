import { useTranslate } from '../../i18n/index.js'
import { buildContextExport, getSessionTranscript } from '../../services/chat/transcript.js'
import type { Session } from '../../services/chat/types.js'
import { copyText } from '../../utils/clipboard.js'
import { IconButton } from '../base/IconButton.js'
import { HoverMenu, type HoverMenuOption } from '../base/HoverMenu.js'
import { IconCopyOutline16, IconDownloadOutline16 } from '../base/icons.js'
import { showToast } from '../base/toastState.js'
import styles from './SessionActions.module.css'

/**
 * 会话头部的复制 / 导出按钮：悬停展开菜单，
 * 可一键复制当前对话正文，或把当前上下文导出为 Markdown 文件给其他大模型使用。
 * 校验模式只导出最终回答正文，不含校验过程。
 */
export const SessionActions = ({ session }: { session: Session }) => {
  const t = useTranslate()

  const copyTranscript = async () => {
    const text = getSessionTranscript(session)
    if (!text) {
      showToast({ key: 'sessionTranscriptEmpty' })
      return
    }
    if (!(await copyText(text))) {
      showToast({ key: 'copyFailed' })
      return
    }
    showToast({ key: 'sessionTranscriptCopied' })
  }

  const exportContext = () => {
    const file = buildContextExport(session)
    if (!file) {
      showToast({ key: 'sessionTranscriptEmpty' })
      return
    }
    const url = URL.createObjectURL(file.blob)
    const link = document.createElement('a')
    link.href = url
    link.download = file.name
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }

  const options: HoverMenuOption[] = [
    {
      key: 'copy',
      label: t('sessionTranscriptCopyAction'),
      icon: <IconCopyOutline16 />,
      onSelect: () => void copyTranscript(),
    },
    {
      key: 'export',
      label: t('sessionTranscriptExportAction'),
      icon: <IconDownloadOutline16 />,
      onSelect: exportContext,
    },
  ]

  return (
    <HoverMenu options={options}>
      {({ open, show }) => (
        <IconButton
          className={styles.trigger}
          icon={<IconCopyOutline16 />}
          aria-label={t('sessionTranscriptMenuLabel')}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={show}
        />
      )}
    </HoverMenu>
  )
}
