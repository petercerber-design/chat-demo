import clsx from 'clsx'
import { useTranslate } from '../../i18n/index.js'
import { useModelConfig } from '../../services/chat/config.js'
import { MODEL_OPTIONS, providerOf } from '../../services/chat/models.js'
import { formatTokenLimit, getModelInfo } from '../../services/chat/tokens.js'
import { selectSessionModel, setSessionValidationMode } from '../../services/chat/store.js'
import type { ChatModel } from '../../services/api/types.js'
import { IconChevronDownOutline14, IconValidationOutline16 } from '../base/icons.js'
import { Menu, type MenuOption } from '../base/Menu.js'
import { ProviderIcon } from '../base/ProviderIcon.js'
import styles from './ModelPicker.module.css'

/**
 * 输入框右下角的模型切换：显示服务商图标与当前模型，选择后同时更新会话与新对话默认值。
 * 菜单同时列出校验模式；选中后由校验模型列表的第一个模型作答，其余模型依次校验。
 */
export const ModelPicker = ({
  sessionId,
  model,
  validationModeId,
  disabled = false,
}: {
  sessionId: string | null
  model: ChatModel
  validationModeId: string | null
  disabled?: boolean
}) => {
  const t = useTranslate()
  const validationModes = useModelConfig((state) => state.validationModes)
  const mode = validationModes.find((item) => item.id === validationModeId)
  const shownModel = mode?.models[0] ?? model
  const options: MenuOption[] = [
    ...MODEL_OPTIONS.map((option) => ({
      key: option.model,
      // 一并标出上下文上限：当前模型的规格见 services/chat/tokens.ts
      label: `${option.providerName} · ${option.model} · ${t('modelContextBadge', {
        limit: formatTokenLimit(getModelInfo(option.model).contextWindow),
      })}`,
      icon: <ProviderIcon provider={option.provider} size={14} />,
      onSelect: () => selectSessionModel(sessionId, option.model),
    })),
    ...validationModes.map((item) => ({
      key: `validation:${item.id}`,
      label: `${t('validationMode')} · ${item.name || t('validationMode')}`,
      icon: <IconValidationOutline16 />,
      onSelect: () => setSessionValidationMode(sessionId, item.id),
    })),
  ]
  const label = mode ? mode.name || t('validationMode') : model
  const title = mode
    ? `${t('validationMode')}: ${label} (${mode.models.join(' → ')})`
    : `${t('settingsModelName')}: ${model}`
  return (
    <Menu options={options}>
      {({ open, toggle }) => (
        <button
          type="button"
          className={clsx(styles.trigger, open && styles.open)}
          title={title}
          aria-label={title}
          aria-haspopup="menu"
          aria-expanded={open}
          disabled={disabled}
          onClick={toggle}
        >
          {mode ? (
            <IconValidationOutline16 />
          ) : (
            <ProviderIcon provider={providerOf(shownModel)} size={14} />
          )}
          <span className={styles.label}>{label}</span>
          <span className={styles.chevron}>
            <IconChevronDownOutline14 />
          </span>
        </button>
      )}
    </Menu>
  )
}
