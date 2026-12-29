import { ContextHelp } from '../../ContextHelp'
import { adminHelpItems } from './helpContent'
import { useEffect, useState } from 'react'
import { UserPlus, X } from 'lucide-react'
import { useConfirmation } from '../../Modal'

import { useHomeworkEditorMutations, useHomeworkEditors, useStudents } from '../../api/queries'
import { ApiError } from '../../api/client'
import type { Group } from '../../types'

export function AdminHomeworkEditors({ token, groups, groupId, onGroupChange, onUnauthorized }: {
  token: string
  groups: Group[]
  groupId: number | null
  onGroupChange: (id: number) => void
  onUnauthorized: () => void
}) {
  const editors = useHomeworkEditors(token, groupId)
  const students = useStudents(token, { group_id: groupId ?? undefined }, groupId !== null)
  const mutations = useHomeworkEditorMutations(token, groupId ?? 0)
  const { confirm, confirmation } = useConfirmation()
  const [selected, setSelected] = useState('')
  const [notice, setNotice] = useState('')
  const group = groups.find((item) => item.id === groupId)
  const assigned = new Set((editors.data ?? []).map((item) => item.user_id))
  const available = (students.data ?? []).filter((student) => !assigned.has(student.id))
  const failure = editors.error ?? students.error ?? mutations.assign.error ?? mutations.remove.error
  const loading = editors.isLoading || students.isLoading
  const busy = mutations.assign.isPending || mutations.remove.isPending

  useEffect(() => {
    if (failure instanceof ApiError && failure.status === 401) onUnauthorized()
  }, [failure, onUnauthorized])

  return <section className="admin-schedule">
    <div className="admin-schedule-heading">
      <h1>Редакторы домашки</h1>
      <p className="muted">Назначьте старосту и заместителя. Они смогут публиковать домашку для выбранной группы.</p>
    </div>
    <ContextHelp ids={['homework-editors', 'homework-access']} items={adminHelpItems} label="Как назначать редакторов" />

    <label className="admin-field">
      <span>Группа</span>
      <select className="select-field" value={groupId ?? ''} disabled={busy} onChange={(event) => {
        setSelected('')
        setNotice('')
        mutations.assign.reset()
        mutations.remove.reset()
        onGroupChange(Number(event.target.value))
      }}>{groups.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select>
    </label>
    {loading && <p className="state-note" role="status">Загружаем участников группы…</p>}
    {failure && <div className="state-note error-note" role="alert">
      <span>{failure.message}</span>
      {(editors.isError || students.isError) && <button className="button button-secondary" onClick={() => {
        if (editors.isError) void editors.refetch()
        if (students.isError) void students.refetch()
      }}>Повторить</button>}
    </div>}
    {notice && <p className="success-note" role="status">{notice}</p>}
    {group && <>
      <div className="admin-editor-add">
        <label className="admin-field">Студент
          <select className="select-field" value={selected} disabled={loading || busy} onChange={(event) => setSelected(event.target.value)}>
            <option value="">Выберите студента</option>
            {available.map((student) => <option key={student.id} value={student.id}>{student.full_name} · профиль №{student.id}</option>)}
          </select>
        </label>
        <button className="button button-primary" disabled={!selected || busy || !editors.data} onClick={() => {
          setNotice('')
          mutations.remove.reset()
          mutations.assign.mutate({ userId: Number(selected), isPrimary: editors.data?.length === 0 }, {
            onSuccess: () => { setSelected(''); setNotice('Редактор назначен.') },
          })
        }}><UserPlus size={16} />Назначить</button>
      </div>
      <h2 className="admin-subheading">Назначенные редакторы</h2>
      {editors.data?.length === 0 && <p className="empty-day">В этой группе пока нет редакторов.</p>}
      <div className="editor-list">{editors.data?.map((editor) => (
        <div className="editor-row" key={editor.user_id}>
          <span>
            <strong>{editor.full_name} · №{editor.user_id}</strong>
            {editor.is_primary && <small>Основной редактор</small>}
          </span>
          <button className="icon-button outlined danger-action" disabled={busy} aria-label={`Отозвать права: ${editor.full_name}`} onClick={() => confirm({
            title: 'Отозвать права редактора?',
            description: `«${editor.full_name}» больше не сможет редактировать задания группы.`,
            action: 'Отозвать права',
            destructive: true,
            onConfirm: () => {
              setNotice('')
              mutations.assign.reset()
              mutations.remove.mutate(editor.user_id, { onSuccess: () => setNotice('Права редактора отозваны.') })
            },
          })}><X size={16} /></button>
        </div>
      ))}</div>
    </>}
    {confirmation}
  </section>
}
