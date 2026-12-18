import clsx from 'clsx'
import { useIsMobile } from '../../app/viewport.js'
import { useTranslate } from '../../i18n/index.js'
import { useModelConfig } from '../../services/chat/config.js'
import { getProviderName, getSessionModel, getSessionProvider } from '../../services/chat/models.js'
import type { Session } from '../../services/chat/types.js'
import { IconValidationOutline16 } from '../base/icons.js'
import { ProviderIcon } from '../base/ProviderIcon.js'
import { ChatInput } from '../chatInput/ChatInput.js'
import { MessageList } from '../messages/MessageList.js'
import { MobileHeader } from './MobileHeader.js'
import { SessionActions } from './SessionActions.js'
import { SessionUsage } from './SessionUsage.js'
import styles from './SessionView.module.css'

/** 会话页：标题栏（移动端为顶栏）+ 消息列表，输入框吸底 */
export const SessionView = ({
  session,
  streaming,
  siderCollapsed,
}: {
  session: Session
  streaming: boolean
  siderCollapsed: boolean
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  const validationModes = useModelConfig((state) => state.validationModes)
  const title = session.title || t('untitledChat')
  const model = getSessionModel(session)
  const provider = getSessionProvider(session)
  // 会话选择的校验模式：左上角优先显示模式名称
  const validationMode = session.validationModeId
    ? validationModes.find((item) => item.id === session.validationModeId)
    : undefined
  const validationModeName = validationMode
    ? validationMode.name || t('validationMode')
    : undefined
  return (
    <div className={styles.view}>
      {isMobile ? (
        <MobileHeader
          title={title}
          model={model}
          provider={provider}
          validationModeName={validationModeName}
          validationModeModels={validationMode?.models}
        />
      ) : (
        <div className={styles.header}>
          <div className={clsx(styles.title, siderCollapsed && styles.withCollapsedSider)}>
            {title}
          </div>
          {validationMode && validationModeName ? (
            <div
              className={styles.model}
              title={`${t('validationMode')}: ${validationModeName} (${validationMode.models.join(' → ')})`}
            >
              <IconValidationOutline16 />
              <span className={styles.modelName}>{validationModeName}</span>
            </div>
          ) : (
            <div
              className={styles.model}
              title={`${t('settingsModelName')}: ${getProviderName(provider)} · ${model}`}
            >
              <ProviderIcon provider={provider} size={14} />
              <span className={styles.providerName}>{getProviderName(provider)}</span>
              <span className={styles.divider}>·</span>
              <span className={styles.modelName}>{model}</span>
            </div>
          )}
          {/* 会话累计 token 用量与费用：悬停查看输入 / 输出与上下文占用 */}
          <SessionUsage session={session} />
          {/* 累计 token 右侧：悬停选择复制对话正文或把当前上下文导出为文件 */}
          <SessionActions session={session} />
        </div>
      )}
      <MessageList
        session={session}
        streaming={streaming}
        footer={
          <div className={styles.inputContainer} data-message-footer>
            <ChatInput sessionId={session.id} />
            <div className={styles.caveat}>{t('contentCaveat')}</div>
          </div>
        }
      />
    </div>
  )
}
