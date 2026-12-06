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
  IconUploadOutline14,
} from '../base/icons.js'
import {
  BackupError,
  clearHistory,
  exportHistory,
  importHistory,
} from '../../services/chat/backup.js'
import {
  MODEL_CONFIG_LIMITS,
  resetModelConfig,
  setFileRetryBaseDelay,
  setFileRetryLimit,
  setMaxTokens,
  setReasoningEffort,
  setSafetyCheckLevel,
  setSessionCacheLimit,
  setSystemPrompt,
  setTemperature,
  setZhipuParseTool,
  setZhipuSearchCount,
  setZhipuSearchEngine,
  setZhipuWebFetch,
  useModelConfig,
  type SafetyCheckLevel,
} from '../../services/chat/config.js'
import {
  ZHIPU_SEARCH_COUNTS,
  type ReasoningEffort,
  type ZhipuParseTool,
  type ZhipuSearchCount,
  type ZhipuSearchEngine,
} from '../../services/api/zhipu.js'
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
          ) : section === 'model' ? (
            <>
              <SettingGroup title={t('settingsModelGroupCommon')} />
              <MaxTokensSetting />
              <ReasoningEffortSetting />
              <SystemPromptSetting />
              <SessionCacheLimitSetting />

              <SettingGroup title={t('settingsModelGroupDeepseek')} />
              <SafetyCheckSetting />
              <FileRetryLimitSetting />
              <FileRetryBaseDelaySetting />

              <SettingGroup title={t('settingsModelGroupZhipu')} />
              <TemperatureSetting />
              <ZhipuParseToolSetting />
              <ZhipuSearchEngineSetting />
              <ZhipuSearchCountSetting />
              <ZhipuWebFetchSetting />

              <SettingGroup title={t('settingsModelGroupReset')} />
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
              <ImportHistory historyImport={historyImport} disabled={historyBusy} />
              <ExportHistory disabled={historyBusy} />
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
                <ApiKeyConfirm editors={[deepseekKeyEditor, zhipuKeyEditor]} />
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
              const factor = 10 ** ((String(step).split('.')[1] ?? '').length)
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

const MaxTokensSetting = () => {
  const t = useTranslate()
  const maxTokens = useModelConfig((state) => state.maxTokens)
  return (
    <NumberSetting
      label={t('settingsModelMaxTokens')}
      description={t('settingsModelMaxTokensDescription')}
      value={maxTokens}
      {...MODEL_CONFIG_LIMITS.maxTokens}
      onChange={setMaxTokens}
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

/** 智谱智能搜索调用的搜索引擎编码，接口要求必填 */
const ZhipuSearchEngineSetting = () => {
  const t = useTranslate()
  const zhipuSearchEngine = useModelConfig((state) => state.zhipuSearchEngine)
  return (
    <SettingCell
      label={t('settingsModelZhipuSearchEngine')}
      description={t('settingsModelZhipuSearchEngineDescription')}
      status={null}
      action={
        <Select<ZhipuSearchEngine>
          ariaLabel={t('settingsModelZhipuSearchEngine')}
          value={zhipuSearchEngine}
          options={[
            { value: 'search_std', label: t('settingsModelZhipuSearchStd') },
            { value: 'search_pro', label: t('settingsModelZhipuSearchPro') },
            { value: 'search_pro_sogou', label: t('settingsModelZhipuSearchSogou') },
            { value: 'search_pro_quark', label: t('settingsModelZhipuSearchQuark') },
          ]}
          onChange={setZhipuSearchEngine}
        />
      }
    />
  )
}

/** 下拉框的 value 为字符串，提交时再转成数字 */
type SearchCountValue = `${ZhipuSearchCount}`

/** 智谱智能搜索返回的结果条数，接口支持 10 / 20 / 30 / 40 / 50 */
const ZhipuSearchCountSetting = () => {
  const t = useTranslate()
  const zhipuSearchCount = useModelConfig((state) => state.zhipuSearchCount)
  return (
    <SettingCell
      label={t('settingsModelZhipuSearchCount')}
      description={t('settingsModelZhipuSearchCountDescription')}
      status={null}
      action={
        <Select<SearchCountValue>
          ariaLabel={t('settingsModelZhipuSearchCount')}
          value={String(zhipuSearchCount) as SearchCountValue}
          options={ZHIPU_SEARCH_COUNTS.map((count) => ({
            value: String(count) as SearchCountValue,
            label: String(count),
          }))}
          onChange={(value) => setZhipuSearchCount(Number(value) as ZhipuSearchCount)}
        />
      }
    />
  )
}

/** 提问中有链接时是否调用智谱网页阅读接口读取正文 */
const ZhipuWebFetchSetting = () => {
  const t = useTranslate()
  const zhipuWebFetch = useModelConfig((state) => state.zhipuWebFetch)
  return (
    <SettingCell
      label={t('settingsModelZhipuWebFetch')}
      description={t('settingsModelZhipuWebFetchDescription')}
      status={null}
      action={
        <Select<'on' | 'off'>
          ariaLabel={t('settingsModelZhipuWebFetch')}
          value={zhipuWebFetch ? 'on' : 'off'}
          options={[
            { value: 'on', label: t('settingsModelZhipuWebFetchOn') },
            { value: 'off', label: t('settingsModelZhipuWebFetchOff') },
          ]}
          onChange={(value) => setZhipuWebFetch(value === 'on')}
        />
      }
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
