import { useTranslate } from '../../i18n/index.js'
import type { AssistantMessage } from '../../services/chat/types.js'
import {
  formatCost,
  formatPercent,
  formatTokenLimit,
  formatTokens,
  summarizeReplyUsage,
} from '../../services/chat/tokens.js'
import { Tooltip } from '../base/Tooltip.js'
import styles from './UsageStats.module.css'

/**
 * 回答的 token 统计：下方只显示上下文占用与合计费用（人民币），
 * 悬停展开明细——最近一次请求的输入 / 输出与上下文、累计用量（含工具往返与续写）、
 * 校验模式各轮的 tokens 与费用。
 * 所有数值都来自服务端返回的 usage，不是本地估算的 token 数。
 * 归档导入的历史没有用量，不显示。
 */
export const UsageStats = ({ message }: { message: AssistantMessage }) => {
  const t = useTranslate()
  const summary = summarizeReplyUsage(message)
  if (!summary) {
    return null
  }
  const {
    totals,
    lastRequest,
    validation,
    answerCost,
    validationCost,
    cost,
    steps,
    context,
    pdfPages,
    pdfCost,
  } = summary
  // 有工具往返 / 自动续写时，累计用量与最近一次请求不同；有校验时也单独列出回答费用便于对照
  const showAnswerTotal = totals.total > lastRequest.total || steps.length > 0
  const detail = (
    <div className={styles.detail}>
      <div>
        {t('messageTokensInput', {
          tokens: formatTokens(lastRequest.input + lastRequest.cached),
          cached: formatTokens(lastRequest.cached),
        })}
      </div>
      <div>{t('messageTokensOutput', { tokens: formatTokens(lastRequest.output) })}</div>
      {context ? (
        <div>
          {t('messageTokensContext', {
            tokens: formatTokens(context.tokens),
            limit: formatTokenLimit(context.limit),
            percent: formatPercent(context.share),
          })}
        </div>
      ) : null}
      {showAnswerTotal ? (
        <div>
          {t('messageTokensAnswer', {
            tokens: formatTokens(totals.total),
            cost: formatCost(answerCost),
          })}
        </div>
      ) : null}
      {steps.length > 0 ? (
        <>
          <div>
            {t('messageTokensValidation', {
              tokens: formatTokens(validation.total),
              cost: formatCost(validationCost),
            })}
          </div>
          {/* 校验模式逐轮明细：第几轮、作答 / 校验、模型、该轮 tokens 与费用 */}
          <div className={styles.steps}>
            {steps.map((step, index) => (
              <div key={`${step.kind}-${step.round}-${index}`}>
                {t('validationStepUsage', {
                  round: t('validationRoundLabel', { round: step.round }),
                  kind: t(step.kind === 'answer' ? 'validationTurnAnswer' : 'validationTurnCheck'),
                  model: step.model,
                  tokens: formatTokens(step.totals.total),
                  cost: formatCost(step.cost),
                })}
              </div>
            ))}
          </div>
        </>
      ) : null}
      {pdfPages > 0 ? (
        <div>{t('messageTokensPdfParse', { pages: pdfPages, cost: formatCost(pdfCost) })}</div>
      ) : null}
      <div>{t('messageTokensCost', { cost: formatCost(cost) })}</div>
    </div>
  )
  return (
    <Tooltip content={detail}>
      <span className={styles.stats} aria-label={t('tokenStatsLabel')}>
        {context ? (
          <span>
            {t('messageTokensChip', {
              tokens: formatTokens(context.tokens),
              limit: formatTokenLimit(context.limit),
              percent: formatPercent(context.share),
            })}
          </span>
        ) : null}
        <span className={styles.cost}>{formatCost(cost)}</span>
      </span>
    </Tooltip>
  )
}
