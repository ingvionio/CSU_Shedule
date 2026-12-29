import { Modal } from './Modal'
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
  return <Modal title="Дедлайны" description={dayLabel(date)} onClose={onClose}>
    <DeadlineItems items={items} />
  </Modal>
}
