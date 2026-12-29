import type { ScheduleChangeEntry, ScheduleUpdate } from '../../api/types'

const changeLabels: Record<ScheduleChangeEntry['kind'], string> = {
  added: 'Добавлено',
  cancelled: 'Отменено',
  moved: 'Перенесено',
  changed: 'Изменено',
  restored: 'Восстановлено',
  removed: 'Удалено',
  uploaded: 'Обновлено',
}

type Message = { body: string; schedule_update?: ScheduleUpdate | null }

function scheduleUpdate(item: Message) {
  const update = item.schedule_update
  if (update?.version !== 1 || !update.days?.length) return null
  if (update.days.some(({ date, entries }) => (date !== null && !Number.isFinite(Date.parse(date)))
    || !entries?.length || entries.some(({ kind, fields }) => !Object.prototype.hasOwnProperty.call(changeLabels, kind)
      || !Array.isArray(fields)))) return null
  return update
}

export function messagePreview(item: Message) {
  const update = scheduleUpdate(item)
  if (!update) return item.body
  const first = update.days[0].entries[0]
  const count = update.days.reduce((total, day) => total + day.entries.length, 0)
  const summary = first.description ?? [changeLabels[first.kind], first.subject].filter(Boolean).join(' · ')
  return count > 1 ? `${summary} · ещё ${count - 1}` : summary
}

const dateFormat = new Intl.DateTimeFormat('ru-RU', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })

export function MessageBody({ item, onOpenDate }: { item: Message; onOpenDate?: (date: string) => void }) {
  const update = scheduleUpdate(item)
  if (!update) return <p className="feedback-text message-body">{item.body}</p>

  return <div className="schedule-update">
    {update.days.map(({ date, entries }) => <section className="schedule-update-day" key={date ?? 'undated'}>
      {date && <h3><time dateTime={date}>{dateFormat.format(new Date(date))}</time></h3>}
      <ul className="schedule-update-entries">
        {entries.map((entry, index) => <li key={index}>
          {entry.subject && (index === 0 || entry.subject !== entries[index - 1].subject)
            && <strong className="schedule-update-subject">{entry.subject}</strong>}
          <div className="schedule-update-position">
            <span className={`badge schedule-update-kind kind-${entry.kind}`}>{changeLabels[entry.kind]}</span>
            {entry.slot !== null && <span>Пара {entry.slot}</span>}
            {entry.start_time && <time dateTime={entry.start_time}>{entry.start_time}</time>}
          </div>
          {entry.description && <p>{entry.description}</p>}
          {entry.fields.length > 0 && <dl className="schedule-update-fields">
            {entry.fields.map(({ label, before, after }) => <div key={label}>
              <dt>{label}</dt>
              <dd>{before !== null && <>
                <span className="sr-only">Было </span><del>{before}</del><span aria-hidden="true"> → </span>
                <span className="sr-only">Стало </span>
              </>}{after ?? 'Не указано'}</dd>
            </div>)}
          </dl>}
        </li>)}
      </ul>
      {date && onOpenDate && <button className="quiet-link" onClick={() => onOpenDate(date)}>Открыть расписание на эту дату</button>}
    </section>)}
  </div>
}
