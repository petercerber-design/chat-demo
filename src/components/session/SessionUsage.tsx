import { useMemo } from 'react'
import { useTranslate } from '../../i18n/index.js'
import { getVisibleMessages } from '../../services/chat/branches.js'
import {
  formatCost,
  formatPercent,
  formatTokenLimit,
  formatTokens,
  summarizeUsage,
} from '../../services/chat/tokens.js'
import type { Session } from '../../services/chat/types.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './SessionUsage.module.css'

/**
 * 会话头部的 token 统计：下方只显示累计 tokens 与合计费用（人民币），
 * 悬停展开明细——累计输入 / 输出、当前上下文、校验模式合计与费用。
 * 归档导入的历史没有用量；没有任何用量时整块不显示。
 */
export const SessionUsage = ({ session }: { session: Session }) => {
  const t = useTranslate()
  const summary = useMemo(() => summarizeUsage(getVisibleMessages(session)), [session])
  if (!summary) {
    return null
  }
  const { totals, validation, validationCost, cost, context, pdfPages, pdfCost } = summary
  const input = totals.input + validation.input
  const cached = totals.cached + validation.cached
  const detail = (
    <div className={styles.detail}>
      <div>
        {t('sessionTokensInput', {
          tokens: formatTokens(input + cached),
          cached: formatTokens(cached),
        })}
      </div>
      <div>
        {t('sessionTokensOutput', { tokens: formatTokens(totals.output + validation.output) })}
      </div>
      {context ? (
        <div>
          {t('sessionTokensContext', {
            tokens: formatTokens(context.tokens),
            limit: formatTokenLimit(context.limit),
            percent: formatPercent(context.share),
          })}
        </div>
      ) : null}
      {validation.total > 0 ? (
        <div>
          {t('sessionTokensValidation', {
            tokens: formatTokens(validation.total),
            cost: formatCost(validationCost),
          })}
        </div>
      ) : null}
      {pdfPages > 0 ? (
        <div>{t('sessionTokensPdfParse', { pages: pdfPages, cost: formatCost(pdfCost) })}</div>
      ) : null}
      <div>{t('sessionTokensCost', { cost: formatCost(cost) })}</div>
    </div>
  )
  return (
    <Tooltip content={detail}>
      <span className={styles.usage} aria-label={t('tokenStatsLabel')}>
        <span>
          {t('sessionTokensTotal', { tokens: formatTokens(totals.total + validation.total) })}
        </span>
        <span className={styles.cost}>{formatCost(cost)}</span>
      </span>
    </Tooltip>
  )
}
