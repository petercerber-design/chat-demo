import clsx from 'clsx'
import { useEffect, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPosition, useDelayedOpen, useDismiss } from './anchored.js'
import styles from './Menu.module.css'

const ENTER_DELAY = 100
const LEAVE_DELAY = 150

export type HoverMenuOption = {
  key: string
  label: string
  icon: ReactNode
  disabled?: boolean
  onSelect: () => void
}

/**
 * 悬停触发、向下展开的菜单；点外部、按 Esc 或选中选项后关闭。
 * 离开后保留一小段时间，鼠标可以从触发按钮移入菜单再选择。
 */
export const HoverMenu = ({
  options,
  children,
}: {
  options: HoverMenuOption[]
  children: (props: { open: boolean; show: () => void }) => ReactNode
}) => {
  const { open, setOpen, schedule, cancel } = useDelayedOpen()
  const { anchorRef, floatingRef, position } = useAnchoredPosition<HTMLSpanElement, HTMLDivElement>(
    open,
    { side: 'bottom', align: 'start', offset: 4 }
  )
  useDismiss(open, [anchorRef, floatingRef], () => setOpen(false))
  useEffect(() => () => cancel(), [cancel])

  return (
    <>
      <span
        ref={anchorRef}
        className={styles.anchor}
        onMouseEnter={() => schedule(true, ENTER_DELAY)}
        onMouseLeave={() => schedule(false, LEAVE_DELAY)}
      >
        {children({ open, show: () => setOpen(true) })}
      </span>
      {open
        ? createPortal(
            <div
              ref={floatingRef}
              className={styles.menu}
              style={position ?? { top: 0, left: 0, visibility: 'hidden' }}
              role="menu"
              onMouseEnter={cancel}
              onMouseLeave={() => schedule(false, LEAVE_DELAY)}
            >
              {options.map((option) => (
                <div
                  key={option.key}
                  role="menuitem"
                  aria-disabled={option.disabled || undefined}
                  className={clsx(styles.option, option.disabled && styles.disabled)}
                  onClick={() => {
                    if (option.disabled) {
                      return
                    }
                    setOpen(false)
                    option.onSelect()
                  }}
                >
                  <span className={styles.icon}>{option.icon}</span>
                  {option.label}
                </div>
              ))}
            </div>,
            document.body
          )
        : null}
    </>
  )
}
