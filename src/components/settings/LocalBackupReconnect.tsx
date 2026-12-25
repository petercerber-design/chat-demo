import clsx from 'clsx'
import { useState } from 'react'
import { useTranslate, type TranslationMessage } from '../../i18n/index.js'
import {
  dismissBackupPrompt,
  grantBackupPermission,
  reconnectBackupFolder,
  useLocalBackup,
} from '../../services/chat/localBackup.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { describeLocalBackupError } from './localBackupFeedback.js'
import styles from './Settings.module.css'

/**
 * 备份断线重连弹窗：打开页面时或写入备份时发现与备份文件夹失去连接
 * （写入权限失效、文件夹被移动或删除），直接弹出让用户点一次完成重连。
 * 点「稍后处理」后本次页面不再自动弹出，可在设置 → 数据管理里重新连接；下次打开页面继续提示。
 */
export const LocalBackupReconnect = () => {
  const t = useTranslate()
  const prompt = useLocalBackup((state) => state.prompt)
  const folderName = useLocalBackup((state) => state.folderName)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<TranslationMessage | null>(null)

  if (!prompt) {
    return null
  }

  const run = async (action: () => Promise<void>) => {
    if (busy) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (failure) {
      setError(describeLocalBackupError(failure))
    } finally {
      setBusy(false)
    }
  }

  const reconnect = () =>
    void run(async () => {
      const granted = await grantBackupPermission()
      if (!granted) {
        setError({ key: 'localBackupErrorPermission' })
      }
    })

  const pick = () =>
    void run(async () => {
      await reconnectBackupFolder()
    })

  const needsPick = prompt.reason === 'folder'
  const folder = folderName ?? ''
  return (
    <Modal
      title={t('localBackupReconnectTitle')}
      className={styles.importConfirm}
      onClose={dismissBackupPrompt}
      footer={
        <>
          <Button variant="outlined" size="m" onClick={dismissBackupPrompt}>
            {t('localBackupReconnectLater')}
          </Button>
          {needsPick ? (
            <Button variant="primary" size="m" disabled={busy} onClick={pick}>
              {t('localBackupReconnectPick')}
            </Button>
          ) : (
            <>
              <Button variant="outlined" size="m" disabled={busy} onClick={pick}>
                {t('localBackupReconnectPick')}
              </Button>
              <Button variant="primary" size="m" disabled={busy} onClick={reconnect}>
                {t('localBackupReconnectAction')}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className={styles.importConfirmText}>
        {t(needsPick ? 'localBackupReconnectFolder' : 'localBackupReconnectPermission', { folder })}
      </div>
      {error ? (
        <div className={clsx(styles.description, styles.error)}>{t(error.key, error.params)}</div>
      ) : null}
    </Modal>
  )
}
