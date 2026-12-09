import clsx from 'clsx'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslate } from '../../i18n/index.js'
import type { ValidationTurn } from '../../services/chat/types.js'
import {
  IconChevronDownOutline14,
  IconChevronRightOutline14,
  IconCloseOutline16,
  IconValidationOutline16,
} from '../base/icons.js'
import { Markdown } from '../markdown/Markdown.js'
import { useMessageScroll } from './scrollContext.js'
import styles from './ValidationRounds.module.css'
import './thinking.markdown.css'

/**
 * 校验过程：按执行顺序展示每一轮作答 / 校验的模型与正文，
 * 每一步的思考过程默认折叠；生成中展开，回答完成后默认收起。
 * 展开时暂停滚动跟随并显示悬浮关闭按钮，关闭后滚到该回答底部。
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
  const { holdScroll, releaseScroll, scrollToReplyBottom } = useMessageScroll()
  const [open, setOpen] = useState(streaming)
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
            <button
              type="button"
              className={styles.floatClose}
              aria-label={t('close')}
              title={t('close')}
              onClick={() => setOpen(false)}
            >
              <IconCloseOutline16 />
              <span>{t('close')}</span>
            </button>,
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
}: {
  messageId: string
  turn: ValidationTurn
  index: number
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
  return (
    <div className={styles.turn}>
      <div className={styles.turnHead}>
        <span className={clsx(styles.badge, answer ? styles.answerBadge : styles.checkBadge)}>
          {t(answer ? 'validationTurnAnswer' : 'validationTurnCheck')}
        </span>
        <span className={styles.round}>{t('validationRoundLabel', { round: turn.round })}</span>
        <span className={styles.model} title={turn.model}>
          {turn.model}
        </span>
        {answer ? null : (
          <span className={clsx(styles.verdict, turn.passed ? styles.passed : styles.failed)}>
            {t(turn.passed ? 'validationTurnPassed' : 'validationTurnFailed')}
          </span>
        )}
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
                loading={false}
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
            loading={false}
            cacheKey={`${messageId}-validation-${index}-text`}
            disableLink={!answer}
          />
        </div>
      ) : null}
    </div>
  )
}
