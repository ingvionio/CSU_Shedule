import { RefreshCw } from 'lucide-react'

import { dayLabel, LessonCard } from '../ScheduleComponents'
import { useSessionSchedule } from '../api/queries'

export function SessionSchedule({ groupName }: { groupName?: string }) {
  const session = useSessionSchedule()

  return (
    <section className="session-schedule" aria-labelledby="session-title">
      <div className="screen-heading">
        <h1 id="session-title">Расписание сессии</h1>
      </div>
      {session.isPending && <p className="state-note" role="status">
        {session.fetchStatus === 'paused' ? 'Подключитесь к интернету, чтобы загрузить расписание сессии.' : 'Загружаем расписание сессии…'}
      </p>}
      {session.isError && (
        <div className="state-note error-note" role="alert">
          <span>{session.error.message}</span>
          <button type="button" className="button button-secondary" onClick={() => session.refetch()}>
            <RefreshCw size={16} />Повторить
          </button>
        </div>
      )}
      {!session.isError && session.data?.length === 0 && (
        <p className="state-note">Расписание сессии для вашей группы пока не опубликовано.</p>
      )}
      {session.data?.map((day) => (
        <section key={day.date} className="session-day" aria-labelledby={`session-${day.date}`}>
          <h2 id={`session-${day.date}`}><time dateTime={day.date}>{dayLabel(day.date)}</time></h2>
          <div className="lesson-list">
            {day.lessons.map((lesson) => <LessonCard key={lesson.id} lesson={lesson} groupName={groupName} />)}
          </div>
        </section>
      ))}
    </section>
  )
}
