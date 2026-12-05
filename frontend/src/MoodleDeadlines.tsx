import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

import type { Deadline, DeadlineList } from './api/types'
import { dayLabel } from './ScheduleComponents'

export function DeadlineItems({ items }: { items: Deadline[] }) {
  return <ul className="deadline-list">
    {items.map(item => <li className="deadline-item" key={item.id}>
      <div className="deadline-meta"><time>{item.time}</time><span>{item.kind_text}</span>
        {item.overdue && <strong className="deadline-overdue">просрочено</strong>}</div>
      <strong className="deadline-title">{item.title}</strong>
      {item.course && <span className="deadline-course" title={item.course}>{item.course}</span>}
      {item.url && <a className="quiet-link" href={item.url} target="_blank" rel="noopener noreferrer">Открыть в Moodle</a>}
    </li>)}
  </ul>
}

export function DeadlineDot({ items }: { items: Deadline[] }) {
  if (!items.length) return null
  return <span className={`deadline-dot${items.some(item => item.overdue) ? ' overdue' : ''}`}
    role="img" aria-label={`Дедлайны · ${items.length}`} />
}

export function DeadlineDayBlock({ data, date }: { data?: DeadlineList; date: string }) {
  if (data?.status === 'session_expired') return <p className="muted deadline-session-note">Дедлайны Moodle не загрузились — войдите заново</p>
  if (data?.status !== 'ok') return null
  const items = data.items.filter(item => item.date === date)
  if (!items.length) return null
  return <section className="deadline-day-block" aria-label="Дедлайны">
    <h2>Дедлайны</h2>
    <DeadlineItems items={items} />
  </section>
}

export function DeadlineDialog({ date, items, onClose }: { date: string; items: Deadline[]; onClose: () => void }) {
  const closeButton = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeButton.current?.focus()
    return () => {
      document.body.style.overflow = previousOverflow
      previous?.focus()
    }
  }, [])

  // Портал: сетка недели анимируется со сдвигом, внутри неё fixed-окно центрируется по сетке и уходит под нижнюю панель.
  return createPortal(<div className="modal-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
    <section className="confirm-modal deadline-dialog" role="dialog" aria-modal="true" aria-labelledby="deadline-dialog-title"
      onKeyDown={event => {
        if (event.key === 'Escape') onClose()
        if (event.key === 'Tab') {
          const nodes = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('button, a[href]'))
          const first = nodes[0], last = nodes[nodes.length - 1]
          if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus() }
          if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus() }
        }
      }}>
      <button ref={closeButton} className="modal-close" aria-label="Закрыть" onClick={onClose}><X size={18} /></button>
      <h2 id="deadline-dialog-title">Дедлайны</h2>
      <p className="muted">{dayLabel(date)}</p>
      <DeadlineItems items={items} />
    </section>
  </div>, document.body)
}
