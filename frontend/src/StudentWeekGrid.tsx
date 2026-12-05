import { useId, useLayoutEffect, useRef, useState, type ComponentProps } from 'react'

import { WeekGrid } from './ScheduleComponents'
import { ContextHelp } from './ContextHelp'
import { DeadlineDialog } from './MoodleDeadlines'
import { readCache, writeCache } from './api/cache'

const rowHeightKey = 'week-row-height'
const minRowHeight = 56
const maxRowHeight = 180
const defaultRowHeight = 108

function clampRowHeight(height: number) {
  return Math.round(Math.max(minRowHeight, Math.min(maxRowHeight, height)))
}

function touchPosition(touches: TouchList) {
  const [first, second] = [touches[0], touches[1]]
  return {
    distance: Math.hypot(first.clientX - second.clientX, first.clientY - second.clientY),
    centerY: (first.clientY + second.clientY) / 2,
  }
}

export function StudentWeekGrid(props: ComponentProps<typeof WeekGrid>) {
  const [deadlineDate, setDeadlineDate] = useState<string | null>(null)
  const wrapper = useRef<HTMLElement>(null)
  const slider = useRef<HTMLInputElement>(null)
  const sliderId = useId()
  const [initialHeight] = useState(() => {
    const saved = readCache<number>(rowHeightKey)
    return typeof saved === 'number' && Number.isFinite(saved) ? clampRowHeight(saved) : defaultRowHeight
  })
  const height = useRef(initialHeight)

  const resize = (next: number) => {
    height.current = next
    const element = wrapper.current
    if (element) {
      element.style.setProperty('--week-row-height', `${next}px`)
      element.toggleAttribute('data-compact', next < 82)
    }
    if (slider.current) slider.current.value = String(next)
  }

  useLayoutEffect(() => {
    resize(height.current)
    const grid = wrapper.current?.querySelector<HTMLDivElement>('.week-grid-scroll')
    if (!grid) return
    let pinch: {
      distance: number
      height: number
      row?: HTMLElement
      rowFraction: number
    } | null = null
    let frame: number | null = null
    let position: ReturnType<typeof touchPosition> | null = null

    const draw = () => {
      frame = null
      if (!pinch || !position) return
      const { distance, centerY } = position
      resize(clampRowHeight(pinch.height * distance / pinch.distance))
      // Оставляем под пальцами то же место в строке, пока меняется её высота.
      if (pinch.row?.isConnected) {
        const bounds = pinch.row.getBoundingClientRect()
        window.scrollBy(0, bounds.top + bounds.height * pinch.rowFraction - centerY)
      }
    }

    const finish = () => {
      if (!pinch) return
      if (frame !== null) {
        cancelAnimationFrame(frame)
        draw()
      }
      pinch = null
      position = null
      writeCache(rowHeightKey, height.current)
    }

    const handleTouch = (event: TouchEvent) => {
      if (event.touches.length !== 2 || !Array.from(event.touches).every((touch) => grid.contains(touch.target as Node))) {
        finish()
        return
      }
      if (!event.cancelable) return
      event.preventDefault()
      position = touchPosition(event.touches)
      if (!pinch) {
        const { distance, centerY } = position
        if (distance < 1) return
        const row = Array.from(grid.querySelectorAll<HTMLElement>('.grid-time')).find((cell) => {
          const bounds = cell.getBoundingClientRect()
          return centerY >= bounds.top && centerY < bounds.bottom
        })
        const bounds = row?.getBoundingClientRect()
        pinch = { distance, height: height.current, row, rowFraction: bounds ? (centerY - bounds.top) / bounds.height : 0 }
        return
      }
      if (frame === null) frame = requestAnimationFrame(draw)
    }

    grid.addEventListener('touchstart', handleTouch, { passive: false })
    grid.addEventListener('touchmove', handleTouch, { passive: false })
    grid.addEventListener('touchend', finish)
    grid.addEventListener('touchcancel', finish)
    return () => {
      if (frame !== null) cancelAnimationFrame(frame)
      grid.removeEventListener('touchstart', handleTouch)
      grid.removeEventListener('touchmove', handleTouch)
      grid.removeEventListener('touchend', finish)
      grid.removeEventListener('touchcancel', finish)
    }
  }, [props.schedulePending])

  return (
    <section className="student-week-grid" ref={wrapper}>
      <div className="week-controls">
        <ContextHelp ids={['views', 'parity', 'changes']} label="Как читать расписание" />
        {!props.schedulePending && props.slots.length > 0 && (
        <div className="week-density">
          <label htmlFor={sliderId}>Высота строк</label>
          <input ref={slider} id={sliderId} type="range" min={minRowHeight} max={maxRowHeight} defaultValue={initialHeight}
            onChange={(event) => {
              const next = event.target.valueAsNumber
              resize(next)
              writeCache(rowHeightKey, next)
            }} />
        </div>
        )}
      </div>
      <WeekGrid {...props} fullWidthTimeLine onDeadlinesClick={setDeadlineDate} />
      {deadlineDate && !!props.deadlinesByDate?.get(deadlineDate)?.length && (
        <DeadlineDialog date={deadlineDate} items={props.deadlinesByDate.get(deadlineDate)!} onClose={() => setDeadlineDate(null)} />
      )}
    </section>
  )
}
