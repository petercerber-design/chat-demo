import clsx from 'clsx'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  IconDarkOutline16,
  IconDataOutline16,
  IconDownloadOutline16,
  IconFollowsystemOutline16,
  IconLightOutline16,
  IconLoadingOutline16,
  IconModelOutline16,
  IconSettingsOutline16,
  IconTrashOutline16,
  IconUploadOutline14,
  IconValidationOutline16,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import {
  adoptBackupFolder,
  chooseBackupFolder,
  disconnectBackupFolder,
  grantBackupPermission,
  reconnectBackupFolder,
  restoreBackupFolder,
  syncLocalBackup,
  useLocalBackup,
  type LocalBackupStatus,
} from '../../services/chat/localBackup.js'
import { describeLocalBackupError } from './localBackupFeedback.js'
import {
  addValidationMode,
  MODEL_CONFIG_LIMITS,
  removeValidationMode,
  resetModelConfig,
  saveCurrentAsDefaults,
  setAutoContinue,
  setFileRetryBaseDelay,
  setFileRetryLimit,
  setMaxTokens,
  setReasoningEffort,
  setSafetyCheckLevel,
  setSearchCount,
  setSearchMaxRounds,
  setSearchNeedContent,
  setSessionCacheLimit,
  setSystemPrompt,
  setTemperature,
  setValidationPrompt,
  setZhipuParseTool,
  updateValidationMode,
  useModelConfig,
  type SafetyCheckLevel,
} from '../../services/chat/config.js'
import {
  DEFAULT_VALIDATION_PROMPT,
  DEFAULT_VALIDATION_REASONING_EFFORT,
  getValidationReasoningEffort,
  VALIDATION_MODE_LIMITS,
  type ValidationMode,
} from '../../services/chat/validation.js'
import { MODEL_OPTIONS, type ModelProvider } from '../../services/chat/models.js'
import { MODEL_INFO } from '../../services/chat/tokens.js'
import type { ChatModel } from '../../services/api/types.js'
import { IconButton } from '../base/IconButton.js'
import type { ReasoningEffort, ZhipuParseTool } from '../../services/api/zhipu.js'
import { useIsMobile } from '../../app/viewport.js'
import { useChatStore } from '../../services/chat/store.js'
import { regionCodes, getRegionName, provinces } from '../../services/location.js'
import {
  isChineseBrowser,
  setLocale,
  setLocation,
  setThemePreference,
  setTtsVoice,
  useSettings,
  type ThemePreference,
} from '../../services/settings.js'
import { useTranslate, type TranslationKey, type TranslationMessage } from '../../i18n/index.js'
import { Button } from '../base/Button.js'
import { Modal } from '../base/Modal.js'
import { Select } from '../base/Select.js'
import { showToast } from '../base/toastState.js'
import { ApiKeyConfirm, ApiKeyField, useApiKeyEditor } from './ApiKeyField.js'
import { closeSettings, useSettingsDialog, type SettingsSection } from './settingsDialogState.js'
import styles from './Settings.module.css'

/**
 * 设置弹窗：分「模型设置」（请求参数与缓存 / 重试策略）、「通用设置」（主题、语言、朗读音色、位置）
 * 与「数据管理」（API Key、导入、导出、删除）。
 * 桌面端为居中弹窗、左侧导航；移动端为底部弹层、导航横排在内容上方
 */
export const SettingsDialog = () => {
  const open = useSettingsDialog((state) => state.open)
  const historyImport = useHistoryImport()
  return open ? <SettingsContent historyImport={historyImport} /> : null
}

const sections: { value: SettingsSection; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'model',
    label: 'settingDialogAsideModelOptionLabel',
    icon: <IconModelOutline16 />,
  },
  {
    value: 'validation',
    label: 'settingDialogAsideValidationOptionLabel',
    icon: <IconValidationOutline16 />,
  },
  {
    value: 'general',
    label: 'settingDialogAsideGeneralOptionLabel',
    icon: <IconSettingsOutline16 />,
  },
  { value: 'data', label: 'settingDialogAsideDataOptionLabel', icon: <IconDataOutline16 /> },
]

const SettingsContent = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  const isMobile = useIsMobile()
  // 打开时按调用方指定的分组选中，之后在弹窗内切换
  const [section, setSection] = useState(() => useSettingsDialog.getState().section)
  // 切换分组不丢失正在输入的 API Key
  const deepseekKeyEditor = useApiKeyEditor('deepseek')
  const zhipuKeyEditor = useApiKeyEditor('zhipu')
  const bailianKeyEditor = useApiKeyEditor('bailian')
  const kimiKeyEditor = useApiKeyEditor('kimi')
  const historyDelete = useHistoryDelete()
  const replacingHistory = useChatStore((state) => state.importingHistory)
  const historyBusy = historyImport.busy || historyDelete.busy || replacingHistory
  return (
    <>
      <Modal
        title={t('settings')}
        closable
        className={styles.dialog}
        mainClassName={styles.dialogMain}
        onClose={() => {
          if (!historyDelete.busy) {
            historyImport.dismiss()
            closeSettings()
          }
        }}
      >
        <div role="tablist" className={styles.navigation}>
          {sections.map((item) => (
            <button
              key={item.value}
              type="button"
              role="tab"
              aria-selected={section === item.value}
              className={clsx(styles.navItem, section === item.value && styles.navItemActive)}
              onClick={() => setSection(item.value)}
            >
              {item.icon}
              {t(item.label)}
            </button>
          ))}
        </div>
        <div role="tabpanel" className={styles.content}>
          {section === 'general' ? (
            <>
              <ThemeSetting />
              <LocaleSetting />
              <TtsVoiceSetting />
              <LocationSetting />
            </>
          ) : section === 'validation' ? (
            <ValidationSettings />
          ) : section === 'model' ? (
            <>
              <SettingGroup title={t('settingsModelGroupCommon')} />
              <MaxTokensSetting />
              <AutoContinueSetting />
              <ReasoningEffortSetting />
              <SystemPromptSetting />
              <SessionCacheLimitSetting />

              <SettingGroup title={t('settingsModelGroupSearch')} />
              <SearchCountSetting />
              <SearchNeedContentSetting />
              <SearchMaxRoundsSetting />

              <SettingGroup title={t('settingsModelGroupDeepseek')} />
              <SafetyCheckSetting />
              <FileRetryLimitSetting />
              <FileRetryBaseDelaySetting />

              <SettingGroup title={t('settingsModelGroupZhipu')} />
              <TemperatureSetting />
              <ZhipuParseToolSetting />

              <SettingGroup title={t('settingsModelGroupReset')} />
              <SaveDefaultsSetting />
              <ResetModelSetting />
            </>
          ) : (
            <>
              <ApiKeyField
                editor={deepseekKeyEditor}
                label={t('apiKeyStart')}
                placeholder={t('apiKeyPlaceholder')}
              />
              <ApiKeyField
                editor={zhipuKeyEditor}
                label={t('apiKeyZhipuStart')}
                placeholder={t('apiKeyZhipuPlaceholder')}
              />
              <ApiKeyField
                editor={bailianKeyEditor}
                label={t('apiKeyBailianStart')}
                placeholder={t('apiKeyBailianPlaceholder')}
              />
              <ApiKeyField
                editor={kimiKeyEditor}
                label={t('apiKeyKimiStart')}
                placeholder={t('apiKeyKimiPlaceholder')}
              />
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
              <LocalBackupSetting disabled={historyBusy} />
              <SettingCell
                label={t('deleteAllSessions')}
                status={null}
                action={
                  <Button
                    variant="dangerOutlined"
                    size="m"
                    className={styles.cellButton}
                    disabled={historyBusy}
                    onClick={historyDelete.open}
                  >
                    {t('delete')}
                  </Button>
                }
              />
              {isMobile ? (
                <ApiKeyConfirm editors={[deepseekKeyEditor, zhipuKeyEditor, bailianKeyEditor, kimiKeyEditor]} />
              ) : null}
            </>
          )}
        </div>
      </Modal>
      {historyImport.file ? <ImportConfirm historyImport={historyImport} /> : null}
      {historyDelete.opened ? <DeleteAllConfirm historyDelete={historyDelete} /> : null}
    </>
  )
}

/** 删除确认保留在设置之上；失败可重试，成功只关闭确认弹窗。 */
const DeleteAllConfirm = ({
  historyDelete,
}: {
  historyDelete: ReturnType<typeof useHistoryDelete>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('deleteAllSessionsModalTitle')}
      className={styles.deleteConfirm}
      onClose={historyDelete.cancel}
      footer={
        <div className={styles.deleteActions} aria-busy={historyDelete.busy}>
          <Button
            variant="outlined"
            autoFocus
            disabled={historyDelete.busy}
            onClick={historyDelete.cancel}
          >
            {t('cancel')}
          </Button>
          <Button
            variant="danger"
            disabled={historyDelete.busy}
            onClick={() => void historyDelete.confirm()}
          >
            {t(historyDelete.busy ? 'historyDeleting' : 'deleteAllSessions')}
          </Button>
        </div>
      }
    >
      {t('deleteAllSessionsModalDescription')}
    </Modal>
  )
}

const useHistoryDelete = () => {
  const [opened, setOpened] = useState(false)
  const [busy, setBusy] = useState(false)
  const deleting = useRef(false)

  const confirm = async () => {
    if (deleting.current) {
      return
    }
    deleting.current = true
    setBusy(true)
    try {
      await clearHistory()
      setOpened(false)
      showToast({ key: 'historyDeleted' })
    } catch {
      showToast({ key: 'historyDeleteFailed', type: 'error' })
    } finally {
      deleting.current = false
      setBusy(false)
    }
  }

  return {
    opened,
    busy,
    open: () => setOpened(true),
    cancel: () => {
      if (!deleting.current) {
        setOpened(false)
      }
    },
    confirm,
  }
}

const LocationSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  const location = useSettings((state) => state.location)
  const province =
    location?.region === 'CN'
      ? provinces.find((item) => item.code === location.province)
      : undefined

  return (
    <SettingCell
      label={t('settingsLocation')}
      status={null}
      className={styles.locationCell}
      action={
        <div className={styles.locationSelectors}>
          {isChineseBrowser() ? (
            <>
              <Select
                ariaLabel={t('settingsLocationProvince')}
                className={styles.provinceSelect}
                value={province?.code ?? ''}
                placeholder={t('settingsLocationProvince')}
                options={provinces.map((item) => ({ value: item.code, label: item.name }))}
                onChange={(value) => {
                  if (value !== province?.code) {
                    setLocation({ region: 'CN', province: value })
                  }
                }}
              />
              <Select
                ariaLabel={t('settingsLocationCity')}
                className={styles.citySelect}
                value={province ? (location?.city ?? '') : ''}
                disabled={!province?.cities.length}
                placeholder={t('settingsLocationCity')}
                options={
                  province?.cities.map((item) => ({ value: item.code, label: item.name })) ?? []
                }
                onChange={(value) => {
                  if (province) {
                    setLocation({ region: 'CN', province: province.code, city: value })
                  }
                }}
              />
            </>
          ) : (
            <Select
              ariaLabel={t('settingsLocationRegion')}
              className={styles.regionSelect}
              value={location?.region ?? ''}
              placeholder={t('settingsLocationRegion')}
              options={regionCodes
                .map((code) => ({ value: code, label: getRegionName(code, locale) }))
                .sort((a, b) => a.label.localeCompare(b.label, locale))}
              onChange={(value) => setLocation({ region: value })}
            />
          )}
        </div>
      }
    />
  )
}

const LocaleSetting = () => {
  const t = useTranslate()
  const locale = useSettings((state) => state.locale)
  return (
    <SettingCell
      label={t('settingsLocalePreference')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsLocalePreference')}
          value={locale}
          options={[
            { value: 'zh-CN', label: t('settingsLocaleZhCN'), lang: 'zh-CN' },
            { value: 'en-US', label: t('settingsLocaleEnUS'), lang: 'en' },
          ]}
          onChange={setLocale}
        />
      }
    />
  )
}

/** 朗读音色：stella（海星，女声）/ tide（暗潮，男声） */
const TtsVoiceSetting = () => {
  const t = useTranslate()
  const ttsVoice = useSettings((state) => state.ttsVoice)
  return (
    <SettingCell
      label={t('settingsTtsVoice')}
      status={null}
      action={
        <Select
          ariaLabel={t('settingsTtsVoice')}
          value={ttsVoice}
          options={[
            { value: 'stella', label: t('settingsTtsVoiceStella') },
            { value: 'tide', label: t('settingsTtsVoiceTide') },
          ]}
          onChange={setTtsVoice}
        />
      }
    />
  )
}

/** 数值项：输入过程中允许暂时为空，只有合法数字才写入设置 */
const NumberSetting = ({
  label,
  description,
  value,
  min,
  max,
  step = 1,
  onChange,
}: {
  label: string
  description: string
  value: number
  min: number
  max: number
  step?: number
  onChange: (value: number) => void
}) => {
  const [draft, setDraft] = useState(String(value))
  // 恢复默认等外部修改同步回输入框
  useEffect(() => setDraft(String(value)), [value])
  return (
    <SettingCell
      label={label}
      description={description}
      status={null}
      action={
        <input
          type="number"
          className={styles.numberInput}
          aria-label={label}
          value={draft}
          min={min}
          max={max}
          step={step}
          onChange={(event) => {
            const next = event.target.value
            setDraft(next)
            const parsed = Number(next)
            if (next.trim() !== '' && Number.isFinite(parsed)) {
              // 按步长的小数位取整，温度等小数参数不会被四舍五入成整数
              const factor = 10 ** (String(step).split('.')[1] ?? '').length
              const rounded = Math.round(parsed * factor) / factor
              onChange(Math.min(Math.max(rounded, min), max))
            }
          }}
          onBlur={() => setDraft(String(value))}
        />
      }
    />
  )
}

/**
 * 同一厂商的模型共用一行输出上限设置：默认值相同（取模型自身的最大输出），
 * 一组模型写入同一个值，避免同厂商重复设置。
 */
const MAX_TOKEN_GROUPS = MODEL_OPTIONS.reduce<
  { provider: ModelProvider; providerName: string; models: ChatModel[] }[]
>((groups, option) => {
  const group = groups.find((item) => item.provider === option.provider)
  if (group) {
    group.models.push(option.model)
    return groups
  }
  groups.push({
    provider: option.provider,
    providerName: option.providerName,
    models: [option.model],
  })
  return groups
}, [])

const MaxTokensSetting = () => {
  const t = useTranslate()
  const maxTokens = useModelConfig((state) => state.maxTokens)
  return (
    <>
      {MAX_TOKEN_GROUPS.map((group) => {
        const [first] = group.models
        return (
          <NumberSetting
            key={group.provider}
            label={`${t('settingsModelMaxTokens')} · ${group.providerName}`}
            description={t('settingsModelMaxTokensDescription', {
              models: group.models.join(' / '),
              max: MODEL_INFO[first].maxOutputTokens,
            })}
            value={maxTokens[first]}
            {...MODEL_CONFIG_LIMITS.maxTokens}
            onChange={(value) => setMaxTokens(group.models, value)}
          />
        )
      })}
    </>
  )
}

/** 输出被截断时自动续写：默认开启，相当于自动点击「继续生成」；续写次数按完成度自动决定 */
const AutoContinueSetting = () => {
  const t = useTranslate()
  const autoContinue = useModelConfig((state) => state.autoContinue)
  return (
    <SettingCell
      label={t('settingsModelAutoContinue')}
      description={t('settingsModelAutoContinueDescription')}
      status={null}
      action={
        <Select<'on' | 'off'>
          ariaLabel={t('settingsModelAutoContinue')}
          value={autoContinue ? 'on' : 'off'}
          options={[
            { value: 'on', label: t('settingsModelAutoContinueOn') },
            { value: 'off', label: t('settingsModelAutoContinueOff') },
          ]}
          onChange={(value) => setAutoContinue(value === 'on')}
        />
      }
    />
  )
}

/** 智谱 GLM 模型的采样温度；DeepSeek 请求不使用该设置 */
const TemperatureSetting = () => {
  const t = useTranslate()
  const temperature = useModelConfig((state) => state.temperature)
  return (
    <NumberSetting
      label={t('settingsModelTemperature')}
      description={t('settingsModelTemperatureDescription')}
      value={temperature}
      {...MODEL_CONFIG_LIMITS.temperature}
      step={0.1}
      onChange={setTemperature}
    />
  )
}

/** 智谱文件解析服务：异步解析的 tool_type；Prime 精度最高、Expert 面向 PDF、Lite 免费 */
const ZhipuParseToolSetting = () => {
  const t = useTranslate()
  const zhipuParseTool = useModelConfig((state) => state.zhipuParseTool)
  return (
    <SettingCell
      label={t('settingsModelZhipuParseTool')}
      description={t('settingsModelZhipuParseToolDescription')}
      status={null}
      action={
        <Select<ZhipuParseTool>
          ariaLabel={t('settingsModelZhipuParseTool')}
          value={zhipuParseTool}
          options={[
            { value: 'prime', label: t('settingsModelZhipuParseToolPrime') },
            { value: 'expert', label: t('settingsModelZhipuParseToolExpert') },
            { value: 'lite', label: t('settingsModelZhipuParseToolLite') },
          ]}
          onChange={setZhipuParseTool}
        />
      }
    />
  )
}

/** 搜索接口每次返回的网页条数（1–50），与 DeepSeek Search API 的 count 对应 */
const SearchCountSetting = () => {
  const t = useTranslate()
  const searchCount = useModelConfig((state) => state.searchCount)
  return (
    <NumberSetting
      label={t('settingsModelSearchCount')}
      description={t('settingsModelSearchCountDescription')}
      value={searchCount}
      {...MODEL_CONFIG_LIMITS.searchCount}
      onChange={setSearchCount}
    />
  )
}

/** 是否要求搜索接口同时返回网页正文（need_content） */
const SearchNeedContentSetting = () => {
  const t = useTranslate()
  const searchNeedContent = useModelConfig((state) => state.searchNeedContent)
  return (
    <SettingCell
      label={t('settingsModelSearchNeedContent')}
      description={t('settingsModelSearchNeedContentDescription')}
      status={null}
      action={
        <Select<'on' | 'off'>
          ariaLabel={t('settingsModelSearchNeedContent')}
          value={searchNeedContent ? 'on' : 'off'}
          options={[
            { value: 'on', label: t('settingsModelSearchNeedContentOn') },
            { value: 'off', label: t('settingsModelSearchNeedContentOff') },
          ]}
          onChange={(value) => setSearchNeedContent(value === 'on')}
        />
      }
    />
  )
}

/** 单轮回答最多执行几次搜索 / 抓取工具调用 */
const SearchMaxRoundsSetting = () => {
  const t = useTranslate()
  const searchMaxRounds = useModelConfig((state) => state.searchMaxRounds)
  return (
    <NumberSetting
      label={t('settingsModelSearchMaxRounds')}
      description={t('settingsModelSearchMaxRoundsDescription')}
      value={searchMaxRounds}
      {...MODEL_CONFIG_LIMITS.searchMaxRounds}
      onChange={setSearchMaxRounds}
    />
  )
}

/** 推理程度：DeepSeek 的 output_config.effort 与智谱的 reasoning_effort 共用 */
const ReasoningEffortSetting = () => {
  const t = useTranslate()
  const reasoningEffort = useModelConfig((state) => state.reasoningEffort)
  return (
    <SettingCell
      label={t('settingsModelReasoningEffort')}
      description={t('settingsModelReasoningEffortDescription')}
      status={null}
      action={
        <Select<ReasoningEffort>
          ariaLabel={t('settingsModelReasoningEffort')}
          value={reasoningEffort}
          options={[
            { value: 'max', label: t('settingsModelReasoningEffortMax') },
            { value: 'high', label: t('settingsModelReasoningEffortHigh') },
          ]}
          onChange={setReasoningEffort}
        />
      }
    />
  )
}

/** 系统提示词：输入时只改本地草稿，失焦后写入设置，避免每个键都写一遍 localStorage */
const SystemPromptSetting = () => {
  const t = useTranslate()
  const systemPrompt = useModelConfig((state) => state.systemPrompt)
  const [draft, setDraft] = useState(systemPrompt)
  useEffect(() => setDraft(systemPrompt), [systemPrompt])
  return (
    <div className={clsx(styles.cell, styles.promptCell)}>
      <div className={styles.label}>{t('settingsModelSystemPrompt')}</div>
      <div className={styles.description}>{t('settingsModelSystemPromptDescription')}</div>
      <textarea
        className={styles.promptInput}
        aria-label={t('settingsModelSystemPrompt')}
        value={draft}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== systemPrompt) {
            setSystemPrompt(draft)
          }
        }}
      />
    </div>
  )
}

const SessionCacheLimitSetting = () => {
  const t = useTranslate()
  const sessionCacheLimit = useModelConfig((state) => state.sessionCacheLimit)
  return (
    <NumberSetting
      label={t('settingsModelSessionCacheLimit')}
      description={t('settingsModelSessionCacheLimitDescription')}
      value={sessionCacheLimit}
      {...MODEL_CONFIG_LIMITS.sessionCacheLimit}
      onChange={setSessionCacheLimit}
    />
  )
}

const SafetyCheckSetting = () => {
  const t = useTranslate()
  const safetyCheckLevel = useModelConfig((state) => state.safetyCheckLevel)
  return (
    <SettingCell
      label={t('settingsModelSafetyCheck')}
      description={t('settingsModelSafetyCheckDescription')}
      status={null}
      action={
        <Select<SafetyCheckLevel>
          ariaLabel={t('settingsModelSafetyCheck')}
          value={safetyCheckLevel}
          options={[
            { value: 'low', label: t('settingsModelSafetyCheckLow') },
            { value: 'high', label: t('settingsModelSafetyCheckHigh') },
          ]}
          onChange={setSafetyCheckLevel}
        />
      }
    />
  )
}

const FileRetryLimitSetting = () => {
  const t = useTranslate()
  const fileRetryLimit = useModelConfig((state) => state.fileRetryLimit)
  return (
    <NumberSetting
      label={t('settingsModelFileRetryLimit')}
      description={t('settingsModelFileRetryLimitDescription')}
      value={fileRetryLimit}
      {...MODEL_CONFIG_LIMITS.fileRetryLimit}
      onChange={setFileRetryLimit}
    />
  )
}

const FileRetryBaseDelaySetting = () => {
  const t = useTranslate()
  const fileRetryBaseDelay = useModelConfig((state) => state.fileRetryBaseDelay)
  return (
    <NumberSetting
      label={t('settingsModelFileRetryBaseDelay')}
      description={t('settingsModelFileRetryBaseDelayDescription')}
      value={fileRetryBaseDelay}
      {...MODEL_CONFIG_LIMITS.fileRetryBaseDelay}
      onChange={setFileRetryBaseDelay}
    />
  )
}

/** 把当前设置保存为默认设置：之后的「恢复默认设置」与下次打开页面都按它取值 */
const SaveDefaultsSetting = () => {
  const t = useTranslate()
  return (
    <SettingCell
      label={t('settingsModelSaveDefault')}
      description={t('settingsModelSaveDefaultDescription')}
      status={null}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          onClick={() => {
            saveCurrentAsDefaults()
            showToast({ key: 'settingsModelSaveDefaultDone' })
          }}
        >
          {t('settingsModelSaveDefaultAction')}
        </Button>
      }
    />
  )
}

const ResetModelSetting = () => {
  const t = useTranslate()
  return (
    <SettingCell
      label={t('settingsModelReset')}
      description={t('settingsModelResetDescription')}
      status={null}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          onClick={resetModelConfig}
        >
          {t('settingsModelResetAction')}
        </Button>
      }
    />
  )
}

/** 校验模式设置：可新增多个模式，每个模式包含模型列表与最大校验轮数；校验提示词由所有模式共用 */
const ValidationSettings = () => {
  const t = useTranslate()
  const validationModes = useModelConfig((state) => state.validationModes)
  const selectedModeId = useModelConfig((state) => state.validationModeId)
  return (
    <>
      <SettingGroup title={t('settingsValidationPrompt')} />
      <ValidationPromptSetting />
      <SettingGroup title={t('settingsValidationGroupModes')} />
      <div className={styles.validationIntro}>{t('settingsValidationDescription')}</div>
      {validationModes.length === 0 ? (
        <div className={styles.validationEmpty}>{t('settingsValidationEmpty')}</div>
      ) : (
        validationModes.map((mode) => (
          <ValidationModeEditor key={mode.id} mode={mode} selected={mode.id === selectedModeId} />
        ))
      )}
      <div className={styles.validationActions}>
        <Button variant="outlined" size="m" onClick={() => addValidationMode()}>
          {t('settingsValidationAddAction')}
        </Button>
      </div>
      <SettingGroup title={t('settingsValidationGroupFlow')} />
      <div className={styles.validationIntro}>{t('settingsValidationFlow')}</div>
    </>
  )
}

/**
 * 单个校验模式：第一个模型作答，其余模型依次校验。
 * 至少保留一个作答模型和一个校验模型；名称在失焦后写入设置。
 */
const ValidationModeEditor = ({ mode, selected }: { mode: ValidationMode; selected: boolean }) => {
  const t = useTranslate()
  const modelOptions = MODEL_OPTIONS.map((option) => ({
    value: option.model,
    label: `${option.model} · ${option.providerName}`,
  }))
  const setModelAt = (index: number, model: ValidationMode['models'][number]) =>
    updateValidationMode(mode.id, (current) => ({
      ...current,
      models: current.models.map((item, itemIndex) => (itemIndex === index ? model : item)),
    }))
  const setEffortAt = (index: number, effort: ReasoningEffort) =>
    updateValidationMode(mode.id, (current) => ({
      ...current,
      reasoningEfforts: current.models.map((_, itemIndex) =>
        itemIndex === index ? effort : getValidationReasoningEffort(current, itemIndex)
      ),
    }))
  const addModel = () =>
    updateValidationMode(mode.id, (current) => ({
      ...current,
      models: [...current.models, current.models.at(-1) ?? current.models[0]],
      reasoningEfforts: [
        ...current.models.map((_, index) => getValidationReasoningEffort(current, index)),
        DEFAULT_VALIDATION_REASONING_EFFORT,
      ],
    }))
  const removeModel = (index: number) =>
    updateValidationMode(mode.id, (current) => ({
      ...current,
      models: current.models.filter((_, itemIndex) => itemIndex !== index),
      reasoningEfforts: current.models
        .map((_, itemIndex) => getValidationReasoningEffort(current, itemIndex))
        .filter((_, itemIndex) => itemIndex !== index),
    }))
  return (
    <div className={clsx(styles.validationCard, selected && styles.validationCardSelected)}>
      <div className={styles.validationCardHead}>
        <ValidationNameInput mode={mode} />
        <Button
          variant="dangerOutlined"
          size="s"
          className={styles.validationDelete}
          onClick={() => removeValidationMode(mode.id)}
        >
          {t('delete')}
        </Button>
      </div>
      <div className={styles.validationField}>
        <div className={styles.label}>{t('settingsValidationModels')}</div>
        <div className={styles.description}>{t('settingsValidationModelsDescription')}</div>
        <div className={styles.validationModels}>
          {mode.models.map((model, index) => (
            <div key={`${mode.id}-${index}`} className={styles.validationModelRow}>
              <span className={styles.validationRole}>
                {index === 0
                  ? t('settingsValidationAnswerModel')
                  : t('settingsValidationCheckModel', { index })}
              </span>
              <Select
                ariaLabel={t(
                  index === 0 ? 'settingsValidationAnswerModel' : 'settingsValidationCheckModel',
                  { index }
                )}
                className={styles.validationModelSelect}
                value={model}
                options={modelOptions}
                onChange={(value) => setModelAt(index, value)}
              />
              <Select<ReasoningEffort>
                ariaLabel={`${t('settingsValidationReasoningEffort')} · ${
                  index === 0
                    ? t('settingsValidationAnswerModel')
                    : t('settingsValidationCheckModel', { index })
                }`}
                className={styles.validationEffortSelect}
                value={getValidationReasoningEffort(mode, index)}
                options={[
                  { value: 'max', label: 'max' },
                  { value: 'high', label: 'high' },
                ]}
                onChange={(value) => setEffortAt(index, value)}
              />
              <IconButton
                icon={<IconTrashOutline16 />}
                tooltip={t('settingsValidationRemoveModel')}
                disabled={mode.models.length <= VALIDATION_MODE_LIMITS.models.min}
                onClick={() => removeModel(index)}
              />
            </div>
          ))}
          <Button
            variant="outlined"
            size="s"
            disabled={mode.models.length >= VALIDATION_MODE_LIMITS.models.max}
            onClick={addModel}
          >
            {t('settingsValidationAddModel')}
          </Button>
        </div>
      </div>
      <ValidationRoundsInput mode={mode} />
    </div>
  )
}

/** 校验模式名称：输入时只改本地草稿，失焦或回车后写入设置；空名称保留原名 */
const ValidationNameInput = ({ mode }: { mode: ValidationMode }) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(mode.name)
  useEffect(() => setDraft(mode.name), [mode.name])
  const commit = () => {
    const name = draft.trim()
    if (!name) {
      setDraft(mode.name)
      return
    }
    if (name !== mode.name) {
      updateValidationMode(mode.id, (current) => ({ ...current, name }))
    }
  }
  return (
    <input
      type="text"
      className={styles.nameInput}
      aria-label={t('settingsValidationName')}
      placeholder={t('settingsValidationNamePlaceholder')}
      value={draft}
      maxLength={60}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.currentTarget.blur()
        }
      }}
    />
  )
}

/**
 * 校验提示词：所有校验模式共用，追加在系统提示词之后。
 * 输入时只改本地草稿，失焦后写入设置；留空时请求回落到内置默认提示词。
 */
const ValidationPromptSetting = () => {
  const t = useTranslate()
  const validationPrompt = useModelConfig((state) => state.validationPrompt)
  const [draft, setDraft] = useState(validationPrompt)
  useEffect(() => setDraft(validationPrompt), [validationPrompt])
  return (
    <div className={styles.validationField}>
      <div className={styles.description}>{t('settingsValidationPromptDescription')}</div>
      <textarea
        className={styles.promptInput}
        aria-label={t('settingsValidationPrompt')}
        value={draft}
        placeholder={DEFAULT_VALIDATION_PROMPT}
        spellCheck={false}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => {
          if (draft !== validationPrompt) {
            setValidationPrompt(draft)
          }
        }}
      />
      <div className={styles.validationPromptActions}>
        <span className={styles.validationPromptHint}>{t('settingsValidationPromptShared')}</span>
        <Button
          variant="outlined"
          size="s"
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            setDraft(DEFAULT_VALIDATION_PROMPT)
            setValidationPrompt(DEFAULT_VALIDATION_PROMPT)
          }}
        >
          {t('settingsValidationPromptReset')}
        </Button>
      </div>
    </div>
  )
}

/** 最大校验轮数：一轮包含全部校验模型依次校验 */
const ValidationRoundsInput = ({ mode }: { mode: ValidationMode }) => {
  const t = useTranslate()
  const [draft, setDraft] = useState(String(mode.maxRounds))
  useEffect(() => setDraft(String(mode.maxRounds)), [mode.maxRounds])
  const { min, max } = VALIDATION_MODE_LIMITS.maxRounds
  return (
    <div className={styles.validationField}>
      <div className={styles.label}>{t('settingsValidationMaxRounds')}</div>
      <div className={styles.description}>{t('settingsValidationMaxRoundsDescription')}</div>
      <input
        type="number"
        className={styles.numberInput}
        aria-label={t('settingsValidationMaxRounds')}
        value={draft}
        min={min}
        max={max}
        step={1}
        onChange={(event) => {
          const next = event.target.value
          setDraft(next)
          const parsed = Number(next)
          if (next.trim() !== '' && Number.isFinite(parsed)) {
            const value = Math.min(Math.max(Math.round(parsed), min), max)
            if (value !== mode.maxRounds) {
              updateValidationMode(mode.id, (current) => ({ ...current, maxRounds: value }))
            }
          }
        }}
        onBlur={() => setDraft(String(mode.maxRounds))}
      />
    </div>
  )
}

/** 覆盖导入的二次确认，叠在设置弹窗上 */
const ImportConfirm = ({
  historyImport,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
}) => {
  const t = useTranslate()
  return (
    <Modal
      title={t('historyImportConfirmTitle')}
      className={styles.importConfirm}
      onClose={historyImport.cancel}
      footer={
        <>
          <Button variant="outlined" size="m" autoFocus onClick={historyImport.cancel}>
            {t('cancel')}
          </Button>
          <Button variant="dangerOutlined" size="m" onClick={() => void historyImport.confirm()}>
            {t('historyImportConfirm')}
          </Button>
        </>
      }
    >
      <div className={styles.importConfirmText}>{t('historyImportConfirmDescription')}</div>
    </Modal>
  )
}

const themeOptions: { value: ThemePreference; label: TranslationKey; icon: ReactNode }[] = [
  {
    value: 'light',
    label: 'avatarMenuSettingsDialogThemeSelectLightOption',
    icon: <IconLightOutline16 />,
  },
  {
    value: 'dark',
    label: 'avatarMenuSettingsDialogThemeSelectDarkOption',
    icon: <IconDarkOutline16 />,
  },
  {
    value: 'system',
    label: 'avatarMenuSettingsDialogThemeSelectSystemOption',
    icon: <IconFollowsystemOutline16 />,
  },
]

/**
 * 主题项：标题下方浅色 / 深色 / 跟随系统三个选块。
 * 与下方语言选项连续排列。
 */
const ThemeSetting = () => {
  const t = useTranslate()
  const themePreference = useSettings((state) => state.themePreference)
  const label = t('avatarMenuSettingsDialogThemeItemLabel')
  return (
    <div className={styles.theme}>
      {label}
      <div role="radiogroup" aria-label={label} className={styles.themeOptions}>
        {themeOptions.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={themePreference === option.value}
            className={clsx(
              styles.themeOption,
              themePreference === option.value && styles.themeOptionSelected
            )}
            onClick={() => setThemePreference(option.value)}
          >
            {option.icon}
            {t(option.label)}
          </button>
        ))}
      </div>
    </div>
  )
}

/** `reason` 为失败原因的文案 key，展示时按当前语言翻译后填入 `message` 参数。 */
type Status = (TranslationMessage & { error?: boolean; reason?: TranslationKey }) | null

/** 导出失败附带原因：预期的错误用对应文案作原因，其他错误用错误信息。 */
const errorStatus = (key: TranslationKey, error: unknown): Status => ({
  key,
  ...(error instanceof BackupError
    ? { reason: error.key }
    : { params: { message: error instanceof Error ? error.message : String(error) } }),
  error: true,
})

/** 分组标题：模型设置里按通用、DeepSeek 专属与智谱专属分组 */
const SettingGroup = ({ title }: { title: string }) => (
  <div className={styles.groupTitle} role="presentation">
    {title}
  </div>
)

const SettingCell = ({
  label,
  description,
  status,
  action,
  className,
}: {
  label: string
  description?: string
  status: Status
  action: ReactNode
  className?: string
}) => {
  const t = useTranslate()
  return (
    <div className={clsx(styles.cell, styles.row, className)}>
      <div className={styles.text}>
        <div className={styles.label}>{label}</div>
        {status || description ? (
          <div className={clsx(styles.description, status?.error && styles.error)}>
            {status
              ? t(status.key, status.reason ? { message: t(status.reason) } : status.params)
              : description}
          </div>
        ) : null}
      </div>
      {action}
    </div>
  )
}

/** 选文件后先提示覆盖；确认后才检查文件并执行导入，任何错误都提示导入失败。 */
const useHistoryImport = () => {
  const [file, setFile] = useState<File | null>(null)
  const [progress, setProgress] = useState<{ processed: number; total?: number } | null>(null)
  const [status, setStatus] = useState<Status>(null)
  const importing = useRef(false)

  const confirm = async () => {
    if (!file || importing.current) {
      return
    }
    importing.current = true
    setFile(null)
    setProgress({ processed: 0 })
    setStatus(null)
    try {
      const count = await importHistory(file, (processed, total) =>
        setProgress({ processed, total })
      )
      setStatus({ key: count === 1 ? 'historyImportedOne' : 'historyImported', params: { count } })
    } catch {
      setStatus({ key: 'historyImportFailed', error: true })
    } finally {
      importing.current = false
      setProgress(null)
    }
  }

  return {
    file,
    busy: progress !== null,
    progress,
    status,
    select: setFile,
    cancel: () => setFile(null),
    dismiss: () => {
      setFile(null)
      setStatus(null)
    },
    confirm,
  }
}

/** 导入 = 覆盖：用选中文件替换本地全部会话与附件。 */
const ImportHistory = ({
  historyImport,
  disabled,
}: {
  historyImport: ReturnType<typeof useHistoryImport>
  disabled: boolean
}) => {
  const t = useTranslate()
  const inputRef = useRef<HTMLInputElement>(null)
  const { progress } = historyImport

  return (
    <SettingCell
      className={progress ? styles.importing : undefined}
      label={t('historyImport')}
      description={t('historyImportDescription')}
      status={historyImport.status}
      action={
        <>
          <Button
            variant="outlined"
            size="m"
            className={clsx(styles.cellButton, styles.uploadButton)}
            aria-busy={historyImport.busy}
            aria-label={historyImport.busy ? t('historyImport') : undefined}
            disabled={disabled}
            onClick={() => inputRef.current?.click()}
          >
            {progress ? (
              <IconLoadingOutline16 />
            ) : (
              <>
                <IconUploadOutline14 />
                {t('upload')}
              </>
            )}
          </Button>
          <input
            ref={inputRef}
            type="file"
            accept=".zip,application/zip,application/x-zip-compressed"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) {
                historyImport.select(file)
              }
            }}
          />
          {progress?.total !== undefined && (
            <div className={styles.importProgress}>
              <div
                className={styles.importTrack}
                role="progressbar"
                aria-label={t('historyImport')}
                aria-valuemin={0}
                aria-valuemax={progress.total}
                aria-valuenow={progress.processed}
              >
                <span
                  style={{
                    width: `${progress.total ? (progress.processed / progress.total) * 100 : 0}%`,
                  }}
                />
              </div>
              <span>
                {progress.processed} / {progress.total}
              </span>
            </div>
          )}
        </>
      }
    />
  )
}

/** 将全部会话及图片导出为 ZIP 文件并下载 */
const ExportHistory = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const empty = useChatStore((state) => state.sessions.length === 0)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<Status>(null)

  const onExport = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const { name, blob } = await exportHistory()
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = name
      link.click()
      setTimeout(() => URL.revokeObjectURL(url), 10_000)
    } catch (error) {
      setStatus(errorStatus('historyExportFailed', error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <SettingCell
      label={t('exportAllLabel')}
      description={t('historyExportDescription')}
      status={status}
      action={
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={disabled || busy || empty}
          onClick={() => void onExport()}
        >
          <IconDownloadOutline16 />
          {t('exportAllDownload')}
        </Button>
      }
    />
  )
}

/**
 * 本地文件夹备份（Chrome / Edge 桌面版）：
 * 选择一次本地文件夹后按会话增量自动备份，清除浏览器数据后可从该文件夹恢复。
 * 文件夹里已有备份时不自动覆盖，由用户选择「用本地数据覆盖」或「从备份恢复」。
 */
const LocalBackupSetting = ({ disabled }: { disabled: boolean }) => {
  const t = useTranslate()
  const status = useLocalBackup((state) => state.status)
  const folderName = useLocalBackup((state) => state.folderName)
  const existingCount = useLocalBackup((state) => state.existingCount)
  const lastBackupAt = useLocalBackup((state) => state.lastBackupAt)
  const task = useLocalBackup((state) => state.task)
  const progress = useLocalBackup((state) => state.progress)
  const errorMessage = useLocalBackup((state) => state.errorMessage)
  const [confirm, setConfirm] = useState<'overwrite' | 'restore' | null>(null)
  const [running, setRunning] = useState(false)
  const [actionError, setActionError] = useState<Status>(null)

  const run = async (action: () => Promise<void>) => {
    if (running) {
      return
    }
    setRunning(true)
    setActionError(null)
    try {
      await action()
    } catch (error) {
      setActionError(describeLocalBackupError(error))
    } finally {
      setRunning(false)
    }
  }

  const busy = disabled || running || task !== 'none'
  const folder = folderName ?? ''
  const statusInfo: Status = actionError
    ? actionError
    : errorMessage
      ? { key: 'localBackupFailed', params: { message: errorMessage }, error: true }
      : task === 'backing-up' || task === 'restoring'
        ? {
            key: task === 'backing-up' ? 'localBackupBackingUp' : 'localBackupRestoring',
            params: { done: progress?.done ?? 0, total: progress?.total ?? 0 },
          }
        : status === 'unsupported'
          ? { key: 'localBackupUnsupported' }
          : status === 'connected'
            ? lastBackupAt !== null
              ? {
                  key: 'localBackupConnected',
                  params: { folder, time: new Date(lastBackupAt).toLocaleString() },
                }
              : { key: 'localBackupConnectedNoTime', params: { folder } }
            : status === 'needs-permission'
              ? { key: 'localBackupNeedsPermission', params: { folder } }
              : status === 'needs-folder'
                ? { key: 'localBackupNeedsFolder', params: { folder } }
                : status === 'existing'
                  ? { key: 'localBackupExisting', params: { folder, count: existingCount } }
                  : null

  const confirmAction = async () => {
    const mode = confirm
    setConfirm(null)
    if (mode === 'restore') {
      await run(async () => {
        const count = await restoreBackupFolder()
        showToast({
          key: count === 1 ? 'localBackupRestoreDoneOne' : 'localBackupRestoreDone',
          params: { count },
        })
      })
    } else if (mode === 'overwrite') {
      await run(async () => {
        const count = await adoptBackupFolder()
        showToast({ key: 'localBackupSynced', params: { count } })
      })
    }
  }

  const choose = () =>
    void run(async () => {
      await chooseBackupFolder()
    })

  const grant = () =>
    void run(async () => {
      const granted = await grantBackupPermission()
      if (!granted) {
        setActionError({ key: 'localBackupErrorPermission', error: true })
      }
    })

  const backupNow = () =>
    void run(async () => {
      const count = await syncLocalBackup()
      showToast({ key: 'localBackupSynced', params: { count } })
    })

  const disconnect = () =>
    void run(async () => {
      await disconnectBackupFolder()
    })

  const reconnect = () =>
    void run(async () => {
      await reconnectBackupFolder()
    })

  return (
    <>
      <SettingCell
        label={t('localBackupLabel')}
        description={t('localBackupDescription')}
        status={statusInfo}
        action={
          status === 'unsupported' ? null : (
            <LocalBackupActions
              status={status}
              busy={busy}
              onChoose={choose}
              onGrant={grant}
              onReconnect={reconnect}
              onBackupNow={backupNow}
              onDisconnect={disconnect}
              onConfirm={setConfirm}
            />
          )
        }
      />
      {confirm ? (
        <Modal
          title={t(
            confirm === 'restore'
              ? 'localBackupRestoreConfirmTitle'
              : 'localBackupOverwriteConfirmTitle'
          )}
          className={styles.importConfirm}
          onClose={() => setConfirm(null)}
          footer={
            <>
              <Button variant="outlined" size="m" autoFocus onClick={() => setConfirm(null)}>
                {t('cancel')}
              </Button>
              <Button variant="dangerOutlined" size="m" onClick={() => void confirmAction()}>
                {t('confirm')}
              </Button>
            </>
          }
        >
          <div className={styles.importConfirmText}>
            {t(
              confirm === 'restore'
                ? 'localBackupRestoreConfirmDescription'
                : 'localBackupOverwriteConfirmDescription'
            )}
          </div>
        </Modal>
      ) : null}
    </>
  )
}

/** 本地备份一行的操作按钮：按当前连接状态展示选择、覆盖、恢复、重新授权、立即备份与断开 */
const LocalBackupActions = ({
  status,
  busy,
  onChoose,
  onGrant,
  onReconnect,
  onBackupNow,
  onDisconnect,
  onConfirm,
}: {
  status: LocalBackupStatus
  busy: boolean
  onChoose: () => void
  onGrant: () => void
  onReconnect: () => void
  onBackupNow: () => void
  onDisconnect: () => void
  onConfirm: (mode: 'overwrite' | 'restore') => void
}) => {
  const t = useTranslate()
  const connected = status === 'connected'
  const existing = status === 'existing'
  return (
    <div className={styles.backupActions}>
      {status === 'idle' ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={onChoose}
        >
          {t('localBackupChoose')}
        </Button>
      ) : null}
      {status === 'needs-permission' ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={onGrant}
        >
          {t('localBackupGrant')}
        </Button>
      ) : null}
      {status === 'needs-folder' ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={onReconnect}
        >
          {t('localBackupReconnectPick')}
        </Button>
      ) : null}
      {existing ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={() => onConfirm('overwrite')}
        >
          {t('localBackupOverwrite')}
        </Button>
      ) : null}
      {connected ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={onBackupNow}
        >
          {t('localBackupBackupNow')}
        </Button>
      ) : null}
      {connected || existing ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={() => onConfirm('restore')}
        >
          {t('localBackupRestoreAction')}
        </Button>
      ) : null}
      {connected || existing || status === 'needs-permission' || status === 'needs-folder' ? (
        <Button
          variant="outlined"
          size="m"
          className={styles.cellButton}
          disabled={busy}
          onClick={onDisconnect}
        >
          {t('localBackupDisconnect')}
        </Button>
      ) : null}
    </div>
  )
}
