import clsx from 'clsx'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import type { ValidationTurn } from '../../services/chat/types.js'
import {
  estimateUsageCost,
  formatCost,
  formatTokens,
  getUsageTotals,
} from '../../services/chat/tokens.js'
import {
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconChevronUpOutline14,
  IconCloseOutline16,
  IconValidationOutline16,
} from '../base/icons.js'
import { Tooltip } from '../base/Tooltip.js'
import { Markdown } from '../markdown/Markdown.js'
import { useMessageScroll } from './scrollContext.js'
import styles from './ValidationRounds.module.css'
import './thinking.markdown.css'

/** 校验结论的标签（对应 validationTurnXxx）与样式，进行中不判定为不通过 */
const VERDICT_LABELS = {
  checking: 'Checking',
  passed: 'Passed',
  failed: 'Failed',
} as const

/** 跳转步骤时在滚动区域顶部留出的间距，让步骤标题落在悬浮导航条下方 */
const STEP_SCROLL_MARGIN = 60
/** 判定当前步骤时的顶部偏移，略大于跳转间距，避免跳转后标记错位 */
const STEP_ACTIVE_OFFSET = STEP_SCROLL_MARGIN + 8
/** 距底部小于该值时视为在底部，高亮最后一步 */
const STEP_BOTTOM_THRESHOLD = 40

/** 步骤结论：生成中为「校验中」，被中断的步骤没有结论 */
const verdictOf = (turn: ValidationTurn): keyof typeof VERDICT_LABELS | null =>
  turn.streaming
    ? 'checking'
    : turn.passed === true
      ? 'passed'
      : turn.passed === false
        ? 'failed'
        : null

/** 导航步骤圆点：作答用品牌色，校验按结论着色，生成中为呼吸的灰色 */
const stepDotClass = (turn: ValidationTurn) => {
  if (turn.streaming) {
    return styles.dotChecking
  }
  if (turn.kind === 'answer') {
    return styles.dotAnswer
  }
  const verdict = verdictOf(turn)
  if (verdict === 'passed') {
    return styles.dotPassed
  }
  if (verdict === 'failed') {
    return styles.dotFailed
  }
  return null
}

/**
 * 校验过程：按执行顺序展示每一轮作答 / 校验的模型与正文，
 * 每一步的思考过程默认折叠；生成中展开，回答完成后默认收起。
 * 展开时暂停滚动跟随，并在右上角显示悬浮的竖向步骤导航与关闭按钮：
 * 可直接跳到某一步、用上一步 / 下一步切换，关闭后滚到该回答底部。
 */
export const ValidationRounds = ({
  messageId,
  turns,
  streaming,
}: {
  messageId: string
  turns: ValidationTurn[]
  streaming: boolean
}) => {
  const t = useTranslate()
  const {
    holdScroll,
    releaseScroll,
    scrollToReplyBottom,
    scrollToElement,
    getScrollContainer,
  } = useMessageScroll()
  const [open, setOpen] = useState(streaming)
  const [activeIndex, setActiveIndex] = useState(0)
  const stepRefs = useRef<Array<HTMLDivElement | null>>([])
  const stepListRef = useRef<HTMLDivElement>(null)
  const wasOpen = useRef(false)
  // 回答（含校验）完成后默认关闭；用户手动展开后保持展开
  useEffect(() => {
    if (!streaming) {
      setOpen(false)
    }
  }, [streaming])
  // 展开时固定当前阅读位置；折叠后滚到该回答底部
  useLayoutEffect(() => {
    if (open) {
      wasOpen.current = true
      holdScroll()
    } else if (wasOpen.current) {
      wasOpen.current = false
      const frame = requestAnimationFrame(() => scrollToReplyBottom(messageId))
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [open, holdScroll, scrollToReplyBottom, messageId])
  // 卸载时解除暂停，避免影响之后的会话
  useEffect(() => releaseScroll, [releaseScroll])

  const lastIndex = Math.max(turns.length - 1, 0)
  const activeStep = Math.min(Math.max(activeIndex, 0), lastIndex)

  // 跟随滚动位置高亮当前阅读的步骤；面板展开、步骤增减后重新测量
  useEffect(() => {
    if (!open) {
      return
    }
    let frame = 0
    const update = () => {
      frame = 0
      const scroller = getScrollContainer()
      const items = stepRefs.current
      if (!scroller || items.length === 0) {
        return
      }
      // 已在底部时当前步骤就是最后一步，避免最后一步较短时高亮停在上一步
      if (
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <
        STEP_BOTTOM_THRESHOLD
      ) {
        setActiveIndex(lastIndex)
        return
      }
      const top = scroller.getBoundingClientRect().top + STEP_ACTIVE_OFFSET
      let active = 0
      for (let index = 0; index < turns.length; index += 1) {
        const item = items[index]
        if (!item) {
          continue
        }
        if (item.getBoundingClientRect().top > top) {
          break
        }
        active = index
      }
      setActiveIndex(Math.min(active, lastIndex))
    }
    const schedule = () => {
      if (frame === 0) {
        frame = requestAnimationFrame(update)
      }
    }
    update()
    window.addEventListener('scroll', schedule, true)
    window.addEventListener('resize', schedule)
    return () => {
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule, true)
      window.removeEventListener('resize', schedule)
    }
  }, [open, turns.length, lastIndex, getScrollContainer])

  // 高亮的步骤始终留在步骤列表的可视范围内
  useEffect(() => {
    if (!open) {
      return
    }
    const list = stepListRef.current
    const item = list?.children[activeStep] as HTMLElement | undefined
    if (!list || !item) {
      return
    }
    const top = item.offsetTop
    const bottom = top + item.offsetHeight
    if (top < list.scrollTop) {
      list.scrollTop = top - 4
    } else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight + 4
    }
  }, [open, activeStep])

  /** 跳到某一步：暂停跟随并把该步骤对齐到滚动区域顶部附近 */
  const jumpToStep = useCallback(
    (index: number) => {
      const target = stepRefs.current[index]
      if (!target) {
        return
      }
      setActiveIndex(index)
      scrollToElement(target, STEP_SCROLL_MARGIN)
    },
    [scrollToElement]
  )

  const toggle = () => {
    if (open) {
      setOpen(false)
      return
    }
    // 先暂停跟随，避免展开引起的布局变化触发自动滚到底部
    holdScroll()
    setOpen(true)
  }

  return (
    <div className={styles.container}>
      <button
        type="button"
        className={styles.header}
        aria-expanded={open}
        onClick={toggle}
      >
        <span className={styles.headerIcon}>
          <IconValidationOutline16 />
        </span>
        <span className={styles.headerText}>{t('validationTurnsTitle', { count: turns.length })}</span>
        {open ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
      </button>
      {open
        ? createPortal(
            <nav
              className={styles.dock}
              aria-label={t('validationNav')}
              onKeyDown={(event) => {
                if (event.key === 'ArrowUp' && activeStep > 0) {
                  event.preventDefault()
                  jumpToStep(activeStep - 1)
                } else if (event.key === 'ArrowDown' && activeStep < lastIndex) {
                  event.preventDefault()
                  jumpToStep(activeStep + 1)
                }
              }}
            >
              <div className={styles.dockHeader}>
                <span className={styles.dockIcon} aria-hidden="true">
                  <IconValidationOutline16 />
                </span>
                <Tooltip content={t('validationPrevStep')}>
                  <button
                    type="button"
                    className={styles.dockButton}
                    aria-label={t('validationPrevStep')}
                    disabled={activeStep <= 0}
                    onClick={() => jumpToStep(activeStep - 1)}
                  >
                    <IconChevronUpOutline14 />
                  </button>
                </Tooltip>
                <Tooltip content={t('validationNextStep')}>
                  <button
                    type="button"
                    className={styles.dockButton}
                    aria-label={t('validationNextStep')}
                    disabled={activeStep >= lastIndex}
                    onClick={() => jumpToStep(activeStep + 1)}
                  >
                    <IconChevronDownOutline14 />
                  </button>
                </Tooltip>
                <Tooltip content={t('close')}>
                  <button
                    type="button"
                    className={clsx(styles.dockButton, styles.dockClose)}
                    aria-label={t('close')}
                    onClick={() => setOpen(false)}
                  >
                    <IconCloseOutline16 />
                  </button>
                </Tooltip>
              </div>
              <div ref={stepListRef} className={styles.stepList}>
                {turns.map((turn, index) => {
                  const answer = turn.kind === 'answer'
                  const label = t('validationStepLabel', {
                    kind: t(answer ? 'validationTurnAnswer' : 'validationTurnCheck'),
                    round: turn.round,
                  })
                  const verdict = answer ? null : verdictOf(turn)
                  const description = [
                    t('validationRoundLabel', { round: turn.round }),
                    t(answer ? 'validationTurnAnswer' : 'validationTurnCheck'),
                    turn.model,
                    verdict ? t(`validationTurn${VERDICT_LABELS[verdict]}`) : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')
                  const dotClass = stepDotClass(turn)
                  return (
                    <button
                      key={`${turn.kind}-${turn.round}-${index}`}
                      type="button"
                      className={clsx(styles.step, index === activeStep && styles.stepActive)}
                      aria-label={description}
                      aria-current={index === activeStep ? 'step' : undefined}
                      title={description}
                      onClick={() => jumpToStep(index)}
                    >
                      {dotClass ? (
                        <span className={clsx(styles.stepDot, dotClass)} aria-hidden="true" />
                      ) : null}
                      {label}
                    </button>
                  )
                })}
              </div>
            </nav>,
            document.body
          )
        : null}
      {open ? (
        <div className={styles.list}>
          {turns.map((turn, index) => (
            <ValidationTurnItem
              key={`${turn.kind}-${turn.round}-${index}`}
              messageId={messageId}
              turn={turn}
              index={index}
              active={index === activeStep}
              turnRef={(element) => {
                stepRefs.current[index] = element
              }}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** 单步记录：标题行标注角色、轮次与模型；思考默认折叠 */
const ValidationTurnItem = ({
  messageId,
  turn,
  index,
  active,
  turnRef,
}: {
  messageId: string
  turn: ValidationTurn
  index: number
  active: boolean
  turnRef: Ref<HTMLDivElement>
}) => {
  const t = useTranslate()
  const [thinkingOpen, setThinkingOpen] = useState(false)
  // 思考流式输出时自动展开，思考结束（开始输出正文）时收起
  useEffect(() => {
    setThinkingOpen(Boolean(turn.thinkingStreaming))
  }, [turn.thinkingStreaming])
  // 这一步完成或中止后收起思考
  useEffect(() => {
    if (!turn.streaming) {
      setThinkingOpen(false)
    }
  }, [turn.streaming])
  const answer = turn.kind === 'answer'
  // 判定：生成中显示灰色的「校验中」，结束后才显示通过 / 未通过；
  // 被中断的步骤没有结论，不显示判定，避免误标成未通过。
  const verdict = verdictOf(turn)
  // 该步骤的用量：校验与修改回答都按实际请求计费，首轮作答的用量计入回答本身
  const usageCost = turn.usage ? estimateUsageCost(turn.model, turn.usage) : null
  return (
    <div ref={turnRef} className={clsx(styles.turn, active && styles.turnActive)}>
      <div className={styles.turnHead}>
        <span className={clsx(styles.badge, answer ? styles.answerBadge : styles.checkBadge)}>
          {t(answer ? 'validationTurnAnswer' : 'validationTurnCheck')}
        </span>
        <span className={styles.round}>{t('validationRoundLabel', { round: turn.round })}</span>
        <span className={styles.model} title={turn.model}>
          {turn.model}
        </span>
        {answer ? null : verdict ? (
          <span className={clsx(styles.verdict, styles[verdict])}>
            {t(`validationTurn${VERDICT_LABELS[verdict]}`)}
          </span>
        ) : null}
        {turn.usage && usageCost ? (
          <span className={styles.usage}>
            {t('validationTurnUsage', {
              tokens: formatTokens(getUsageTotals(turn.usage).total),
              cost: formatCost(usageCost.total),
            })}
          </span>
        ) : null}
      </div>
      {turn.thinking ? (
        <div className={styles.thinking}>
          <button
            type="button"
            className={styles.thinkingToggle}
            aria-expanded={thinkingOpen}
            onClick={() => setThinkingOpen((value) => !value)}
          >
            {thinkingOpen ? <IconChevronDownOutline14 /> : <IconChevronRightOutline14 />}
            {t('validationTurnThinking')}
          </button>
          {thinkingOpen ? (
            <div className={clsx(styles.thinkingBody, 'ds-think-content')}>
              <Markdown
                content={turn.thinking}
                loading={Boolean(turn.thinkingStreaming)}
                cacheKey={`${messageId}-validation-${index}-thinking`}
                disableLink
              />
            </div>
          ) : null}
        </div>
      ) : null}
      {turn.text ? (
        <div className={styles.body}>
          <Markdown
            content={turn.text}
            loading={Boolean(turn.streaming)}
            cacheKey={`${messageId}-validation-${index}-text`}
            disableLink={!answer}
          />
        </div>
      ) : null}
    </div>
  )
}
