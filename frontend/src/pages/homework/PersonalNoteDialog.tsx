import { useRef, useState } from 'react'
import { LockKeyhole } from 'lucide-react'
import { Modal, useConfirmation } from '../../Modal'

import { usePersonalNoteMutations } from '../../api/queries'
import type { GroupHomework, PersonalNote } from '../../api/types'
import type { Day, Lesson } from '../../types'
import { dayLabel, OnlineLessonLink } from '../../ScheduleComponents'

export function PersonalNoteDialog({ groupId, day, lesson, note, homework, homeworkLoading, homeworkError, onRetryHomework, onClose }: {
  groupId: number; day: Day; lesson: Lesson; note?: PersonalNote; onClose: () => void
  homework: GroupHomework[]; homeworkLoading: boolean; homeworkError?: string; onRetryHomework: () => void
}) {
  const [body, setBody] = useState(note?.body ?? '')
  const [error, setError] = useState('')
  const { confirm, confirmation } = useConfirmation()
  const mutations = usePersonalNoteMutations()
  const busy = mutations.save.isPending || mutations.remove.isPending
  const textarea = useRef<HTMLTextAreaElement>(null)
  const [focusNote] = useState(() => !note && homework.length === 0 && !homeworkLoading)

  const save = async () => {
    setError('')
    try {
      await mutations.save.mutateAsync({ group_id: groupId, lesson_date: day.date, lesson_ref: lesson.id,
        body: body.trim(), version: note?.version ?? 0 })
      onClose()
    } catch (reason) { setError((reason as Error).message) }
  }

  const remove = async () => {
    if (!note) return
    setError('')
    try {
      await mutations.remove.mutateAsync({ id: note.id, version: note.version })
      onClose()
    } catch (reason) { setError((reason as Error).message) }
  }

  return <Modal title={lesson.subject} onClose={onClose} busy={busy} initialFocus={focusNote ? textarea : undefined} actions={<>
    {note && <button className="button button-secondary danger-action" disabled={busy} onClick={() => confirm({
      title: 'Удалить заметку?',
      description: 'Личная заметка к этой паре будет удалена.',
      action: 'Удалить заметку',
      destructive: true,
      onConfirm: () => void remove(),
    })}>Удалить заметку</button>}
    <button className="button button-primary" disabled={busy || !body.trim()} onClick={save}>{busy ? 'Сохраняем…' : 'Сохранить заметку'}</button>
  </>}>
      <div className="admin-selected-lesson"><span>{dayLabel(day.date)} · {lesson.start_time}–{lesson.end_time}</span><span>{[lesson.type.name, lesson.teacher, lesson.online_url ? 'Онлайн' : lesson.room ? `Ауд. ${lesson.room}` : null].filter(Boolean).join(' · ')}</span></div>
      <OnlineLessonLink lesson={lesson} />
      <section className="lesson-homework-section" aria-label="Задания к паре">
        <h3>Задания к паре</h3>
        {homeworkLoading && <p className="muted">Загружаем задания…</p>}
        {homeworkError && <div className="form-error" role="alert"><span>Не удалось загрузить задания. {homeworkError}</span><button className="button button-secondary" onClick={onRetryHomework}>Повторить</button></div>}
        {!homeworkLoading && !homeworkError && homework.length === 0 && <p className="muted">К этой паре пока нет заданий.</p>}
        {homework.map((item) => <article className="lesson-homework-detail" key={item.id}>
          <strong>{item.title}</strong>
          {item.due_date && <span className="homework-due">Срок сдачи: {new Date(`${item.due_date}T00:00:00`).toLocaleDateString('ru-RU')}</span>}
          {item.body && <p>{item.body}</p>}
          <small className="muted">Добавил(а): {item.created_by_name}{item.completed_by_me ? ' · Выполнено вами' : ''}</small>
        </article>)}
      </section>
      <p className="private-note-caption"><LockKeyhole size={16} />Моя заметка · видна только вам</p>
      <label className="admin-field"><span>Текст заметки</span><textarea ref={textarea} className="text-field" rows={6} maxLength={5000} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Что повторить, о чём спросить, что взять с собой…" /></label>
      {error && <p className="form-error" role="alert">{error}</p>}
      {confirmation}
  </Modal>
}
