import clsx from 'clsx'
import { memo, useState } from 'react'
import { useTranslate } from '../../i18n/index.js'
import {
  IconEditOutline16,
  IconEllipsisOutline16,
  IconTrashOutline16,
  IconValidationOutline16,
} from '../base/icons.js'
import { useModelConfig } from '../../services/chat/config.js'
import { getProviderName } from '../../services/chat/models.js'
import { renameSession, selectSession } from '../../services/chat/store.js'
import type { SessionSummary } from '../../services/chat/types.js'
import { IconButton } from '../base/IconButton.js'
import { Menu } from '../base/Menu.js'
import { ProviderIcon } from '../base/ProviderIcon.js'
import { closeMobileSider } from './mobileSiderState.js'
import styles from './SessionItem.module.css'

export const SessionItem = memo(function SessionItem({
  session,
  active,
  onDelete,
}: {
  session: SessionSummary
  active: boolean
  onDelete: () => void
}) {
  const t = useTranslate()
  const [editing, setEditing] = useState(false)
  const validationModes = useModelConfig((state) => state.validationModes)
  const validationMode = session.validationModeId
    ? validationModes.find((mode) => mode.id === session.validationModeId)
    : undefined
  const displayTitle = session.title || t('untitledChat')

  if (editing) {
    const finish = (title: string) => {
      setEditing(false)
      if (title.trim() && title.trim() !== displayTitle) {
        renameSession(session.id, title.trim())
      }
    }
    return (
      <input
        className={styles.renameInput}
        defaultValue={displayTitle}
        autoFocus
        onFocus={(event) => event.target.select()}
        onBlur={(event) => finish(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            finish(event.currentTarget.value)
          } else if (event.key === 'Escape') {
            setEditing(false)
          }
        }}
      />
    )
  }

  return (
    <div
      className={clsx(styles.item, active && styles.active)}
      onClick={() => {
        selectSession(session.id)
        closeMobileSider()
      }}
    >
      <div className={styles.titleRow}>
        <span
          className={styles.provider}
          title={
            validationMode
              ? `${t('validationMode')}: ${validationMode.name || t('validationMode')}`
              : getProviderName(session.provider)
          }
        >
          {validationMode ? (
            <IconValidationOutline16 />
          ) : (
            <ProviderIcon provider={session.provider} size={14} />
          )}
        </span>
        <span className={styles.title}>{displayTitle}</span>
      </div>
      <Menu
        options={[
          {
            key: 'rename',
            label: t('sessionItemMenuRenameOption'),
            icon: <IconEditOutline16 />,
            onSelect: () => setEditing(true),
          },
          {
            key: 'delete',
            label: t('delete'),
            icon: <IconTrashOutline16 />,
            danger: true,
            onSelect: onDelete,
          },
        ]}
      >
        {({ open, toggle }) => (
          // 菜单挂在 body 上，指针移入菜单时列表项失去 hover。打开期间常显按钮，
          // 否则触发元素高度塌陷为 0，菜单会失去锚点被摆到视口左上角。
          <div
            className={clsx(styles.action, open && styles.actionOpen)}
            onClick={(event) => event.stopPropagation()}
          >
            <IconButton icon={<IconEllipsisOutline16 />} aria-label={t('more')} onClick={toggle} />
          </div>
        )}
      </Menu>
    </div>
  )
})
