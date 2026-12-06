import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { ExamEvent } from '../../api/types'
import { changeExamMonth, examDate, examMonthDays } from './examCalendarData'

const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
const examMonthName = new Intl.DateTimeFormat('ru-RU', { month: 'long', year: 'numeric', timeZone: 'UTC' })
export const fullExamDate = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric', month: 'long', year: 'numeric', weekday: 'long', timeZone: 'UTC',
})

export function ExamCalendar({ date, today, days, onSelect, onChooseDay }: {
  date: string
  today: string
  days: Map<string, ExamEvent[]>
  onSelect: (date: string) => void
  onChooseDay: (date: string) => void
}) {
  const month = date.slice(0, 7)
  const moveMonth = (offset: number) => {
    const next = changeExamMonth(month, offset)
    onSelect([...days.keys()].find((day) => day.startsWith(next)) ?? next + '-01')
  }

  return <section className="exam-calendar" aria-labelledby="exam-calendar-month">
    <div className="exam-calendar-heading">
      <button type="button" className="icon-button" aria-label="Предыдущий месяц" onClick={() => moveMonth(-1)}>
        <ChevronLeft size={20} aria-hidden="true" />
      </button>
      <h2 id="exam-calendar-month" aria-live="polite">{examMonthName.format(examDate(month + '-01'))}</h2>
      <button type="button" className="icon-button" aria-label="Следующий месяц" onClick={() => moveMonth(1)}>
        <ChevronRight size={20} aria-hidden="true" />
      </button>
    </div>
    <div className="exam-calendar-grid">
      {weekdays.map((day) => <span className="exam-calendar-weekday" key={day} aria-hidden="true">{day}</span>)}
      {examMonthDays(month).map((day, index) => {
        if (!day) return <span key={index} aria-hidden="true" />
        const count = days.get(day)?.length ?? 0
        return <button type="button" key={day} className="exam-calendar-day" aria-pressed={day === date}
          aria-current={day === today ? 'date' : undefined}
          aria-label={`${fullExamDate.format(examDate(day))} Событий: ${count}`} onClick={() => onChooseDay(day)}>
          <span>{Number(day.slice(-2))}</span>
          {count > 0 && <span className="exam-calendar-count" aria-hidden="true">{count}</span>}
        </button>
      })}
    </div>
    <div className="exam-calendar-footer">
      <button type="button" className="button button-secondary exam-jump-to-events" onClick={() => {
        const heading = document.getElementById('exam-day-heading')
        heading?.focus({ preventScroll: true })
        heading?.scrollIntoView({ block: 'start' })
      }}>К списку событий</button>
      <button type="button" className="button button-secondary" onClick={() => onChooseDay(today)}>Сегодня</button>
    </div>
  </section>
}
