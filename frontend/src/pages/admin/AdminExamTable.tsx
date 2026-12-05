import { Pencil } from 'lucide-react'
import type { ExamEvent } from '../../api/types'
import { examTypeLabels } from './AdminExamCard'
import { examDate } from './examCalendarData'

const dayLabel = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', weekday: 'short', timeZone: 'UTC' })

export function adminExamType(event: ExamEvent) {
  const type = event.event_type ? examTypeLabels[event.event_type] : ''
  if (event.kind === 'retake') return type ? `Пересдача · ${type}` : 'Пересдача'
  return type || 'Тип не указан'
}

export function AdminExamTable({ sections, showDates, busy, onEdit }: {
  sections: [string, ExamEvent[]][]
  showDates: boolean
  busy: boolean
  onEdit: (event: ExamEvent) => void
}) {
  return <table className="exam-table" aria-label="События сессии" role="table">
    <colgroup><col /><col /><col /><col /><col /></colgroup>
    <thead role="rowgroup">
      <tr role="row">
        <th scope="col" role="columnheader">Время</th>
        <th scope="col" role="columnheader">Событие</th>
        <th scope="col" role="columnheader">Группы</th>
        <th scope="col" role="columnheader">Преподаватель / место</th>
        <th scope="col" role="columnheader"><span className="exam-table-action-label">Действия</span></th>
      </tr>
    </thead>
    {sections.map(([date, events]) => <tbody key={date} role="rowgroup">
      {showDates && <tr className="exam-table-date" role="row">
        <th colSpan={5} scope="rowgroup" role="rowheader"><time dateTime={date}>{dayLabel.format(examDate(date))}</time></th>
      </tr>}
      {events.map(event => <tr key={event.id} role="row" className="exam-table-event" data-cancelled={event.cancelled || undefined}>
        <td className="exam-table-time" role="cell">
          {event.start_time ? <time dateTime={event.start_time}>{event.start_time}</time> : 'Без времени'}
          {event.original?.start_time && <del>{event.original.start_time}</del>}
        </td>
        <td className="exam-table-subject" role="cell">
          <h3>{event.subject}</h3>
          <div className="exam-table-meta">
            <span className={event.event_type === 'exam' ? 'exam-table-type exam-table-type-exam' : 'exam-table-type'}>
              {adminExamType(event)}
            </span>
            <span className={event.cancelled ? 'exam-table-status exam-table-status-cancelled' : 'exam-table-status'}>
              {event.cancelled ? 'Отменено' : event.original ? 'Изменено' : 'По плану'}
            </span>
          </div>
          {event.note && <small className="exam-table-note">{event.note}</small>}
        </td>
        <td className="exam-table-groups" role="cell">
          {event.groups.map(group => <span key={group.id}>{group.name} <small>({group.course} курс)</small></span>)}
        </td>
        <td className="exam-table-location" role="cell">
          {event.teacher && <span>{event.teacher}</span>}
          {event.room && <span>{event.room}</span>}
          {!event.teacher && !event.room && <span className="exam-table-missing">—</span>}
        </td>
        <td className="exam-table-edit" role="cell">
          <button type="button" className="icon-button" disabled={busy} onClick={() => onEdit(event)}
            aria-label={`Изменить: ${event.subject}`} title="Изменить событие">
            <Pencil size={17} aria-hidden="true" />
          </button>
        </td>
      </tr>)}
    </tbody>)}
  </table>
}
