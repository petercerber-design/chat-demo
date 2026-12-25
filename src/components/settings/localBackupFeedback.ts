import type { TranslationKey, TranslationMessage } from '../../i18n/index.js'
import { LocalBackupError, type LocalBackupErrorReason } from '../../services/chat/localBackup.js'

/** 本地备份操作的可预期失败对应的提示文案 */
const LOCAL_BACKUP_ERROR_KEYS: Record<LocalBackupErrorReason, TranslationKey> = {
  permission: 'localBackupErrorPermission',
  'no-folder': 'localBackupErrorNoFolder',
  'invalid-backup': 'localBackupErrorInvalidBackup',
  'empty-backup': 'localBackupErrorEmptyBackup',
}

/** 把本地备份的错误转换为界面提示：设置页状态行与断线重连弹窗共用 */
export const describeLocalBackupError = (error: unknown): TranslationMessage & { error: true } =>
  error instanceof LocalBackupError
    ? { key: LOCAL_BACKUP_ERROR_KEYS[error.reason], error: true }
    : {
        key: 'localBackupFailed',
        params: { message: error instanceof Error ? error.message : String(error) },
        error: true,
      }
