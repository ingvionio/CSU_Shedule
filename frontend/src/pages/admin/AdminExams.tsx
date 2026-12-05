import { useEffect, useState, type FormEvent } from 'react'
import { ChevronDown, FileSpreadsheet, Upload, X } from 'lucide-react'
import { ApiError } from '../../api/client'
import { useAdminExams, useExamImports, useExamMutations, useGroupSearch } from '../../api/queries'
import type { ExamEvent, ExamImportReport, ExamInput, ExamKind, ExamType, Group } from '../../api/types'
import { AdminExamCard, examDateLabel, examTypeLabels } from './AdminExamCard'

const labels: Record<ExamKind, string> = { session: 'Сессия', retake: 'Пересдачи' }

export function ExamForm({ event, groups, busy, onSave, onClose, onToggleCancel, onDelete }: {
  event: ExamEvent | null; groups: Group[]; busy: boolean
  onSave: (body: ExamInput) => Promise<void>; onClose: () => void
  /** Открыто из сетки расписания: отмена и удаление прямо в окне. */
  onToggleCancel?: () => void; onDelete?: () => void
}) {
  const [form, setForm] = useState<ExamInput>(() => ({
    kind: event?.kind ?? 'session', date: event?.date ?? '', start_time: event?.start_time ?? null,
    event_type: event?.event_type ?? null,
    subject: event?.subject ?? '', teacher: event?.teacher ?? null, room: event?.room ?? null,
    note: event?.note ?? null, group_ids: event?.groups.map(group => group.id) ?? [],
  }))
  const [error, setError] = useState('')
  const [groupQuery, setGroupQuery] = useState('')
  const groupSearch = useGroupSearch(groupQuery)
  const visibleGroups = groupQuery.trim() ? groupSearch.data ?? [] : groups
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    try { await onSave(form) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Не удалось сохранить событие') }
  }
  return <div className="modal-backdrop">
    <form className="confirm-modal exam-dialog" role="dialog" aria-modal="true" aria-labelledby="exam-dialog-title"
      onSubmit={e => void submit(e)} onKeyDown={(event) => {
        if (event.key === 'Escape' && !busy) onClose()
      }}>
      <div className="exam-dialog-heading">
        <h2 id="exam-dialog-title">{event ? 'Изменить событие' : 'Добавить событие'}</h2>
        <button type="button" className="icon-button" aria-label="Закрыть" disabled={busy} onClick={onClose} autoFocus>
          <X size={20} aria-hidden="true" />
        </button>
      </div>
      <div className="exam-dialog-content">
      <fieldset disabled={busy} className="exam-fields">
        <label className="admin-field">Вид<select className="select-field" value={form.kind}
          onChange={e => setForm({ ...form, kind: e.target.value as ExamKind })}>
          <option value="session">Сессия</option><option value="retake">Пересдачи</option>
        </select></label>
        <label className="admin-field">Тип события<select className="select-field" aria-label="Тип события" value={form.event_type ?? ''}
          onChange={e => setForm({ ...form, event_type: (e.target.value || null) as ExamType | null })}>
          <option value="">Не указан</option>
          {Object.entries(examTypeLabels).map(([code, name]) => <option key={code} value={code}>{name}</option>)}
        </select></label>
        <label className="admin-field">Дата<input className="text-field" type="date" required value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} /></label>
        <label className="admin-field">Время<input className="text-field" type="time" value={form.start_time ?? ''} onChange={e => setForm({ ...form, start_time: e.target.value || null })} /></label>
        <label className="admin-field">Дисциплина<input className="text-field" required maxLength={300} value={form.subject} onChange={e => setForm({ ...form, subject: e.target.value })} /></label>
        <label className="admin-field">Преподаватель<input className="text-field" maxLength={200} value={form.teacher ?? ''} onChange={e => setForm({ ...form, teacher: e.target.value || null })} /></label>
        <label className="admin-field">Аудитория<input className="text-field" maxLength={200} value={form.room ?? ''} onChange={e => setForm({ ...form, room: e.target.value || null })} /></label>
        <label className="admin-field">Примечание<textarea className="text-field" value={form.note ?? ''} onChange={e => setForm({ ...form, note: e.target.value || null })} /></label>
        <fieldset className="exam-group-picker"><legend>Группы</legend>
          <label className="admin-field">Поиск группы<input className="text-field" value={groupQuery}
            onChange={event => setGroupQuery(event.target.value)} placeholder="Название группы" /></label>
          {groupSearch.isError && <p role="alert">Не удалось найти группы</p>}
          {visibleGroups.map(group => <label key={group.id}><input type="checkbox" checked={form.group_ids.includes(group.id)}
            onChange={e => setForm({ ...form, group_ids: e.target.checked ? [...form.group_ids, group.id] : form.group_ids.filter(id => id !== group.id) })} />{group.display_name ?? group.name}</label>)}
        </fieldset>
      </fieldset>
      {error && <p className="error-note" role="alert">{error}</p>}
      </div>
      <div className="exam-actions exam-dialog-actions">
        <button type="submit" className="button button-primary" disabled={busy || !form.group_ids.length}>Сохранить</button>
        {event && onToggleCancel && <button type="button" className="button button-secondary" disabled={busy} onClick={onToggleCancel}>
          {event.cancelled ? 'Вернуть' : 'Отменить событие'}
        </button>}
        {event && onDelete && <button type="button" className="button button-secondary danger-action" disabled={busy} onClick={() => {
          if (window.confirm('Удалить событие? Студенты больше не увидят его в расписании.')) onDelete()
        }}>Удалить</button>}
      </div>
    </form>
  </div>
}

function ImportReport({ report }: { report: ExamImportReport }) {
  return <div className="exam-report">
    <h3>{report.applied ? 'Загружено' : 'Результат проверки'}: {report.events_count} событий</h3>
    <ul>{report.sheets.map(sheet => <li key={sheet.sheet}>
      {sheet.sheet} · {sheet.academic_year ?? 'Год не указан'} · {sheet.events_count} событий · {sheet.groups.join(', ')}
    </li>)}</ul>
    <div className="import-table-scroll"><table className="import-table"><thead><tr><th>Лист / строка</th><th>Дата / время</th><th>Событие</th><th>Группы</th><th>Аудитория / примечание</th></tr></thead>
      <tbody>{report.rows.map((row, index) => <tr key={index}>
        <td>{row.sheet} / {row.row}</td>
        <td>{row.original?.date && <del>{examDateLabel(row.original.date)}</del>} {examDateLabel(row.date)}<br />
          {row.original?.start_time && <del>{row.original.start_time}</del>} {row.start_time ?? '—'}</td>
        <td>{row.event_type && <small>{examTypeLabels[row.event_type]}</small>}{row.subject}<small>{row.teacher}</small></td><td>{row.groups.map(group => group.name).join(', ')}</td>
        <td>{row.original?.room && <del>{row.original.room}</del>} {row.room}<small>{row.note}</small></td>
      </tr>)}</tbody></table></div>
    <h4>Сопоставление групп</h4>
    <ul>{report.mappings.map(item => <li key={item.short_name}>{item.short_name} → {item.group_name ?? 'не найдена'}</li>)}</ul>
    <h4>Предупреждения ({report.warnings.length})</h4>
    <ul>{report.warnings.map((warning, index) => <li key={index}>
      {warning.sheet}, строка {warning.row}, {warning.column}: {warning.reason} <small>{warning.text}</small>
    </li>)}</ul>
  </div>
}

export function AdminExams({ token, groups, onUnauthorized }: { token: string; groups: Group[]; onUnauthorized: () => void }) {
  const [filters, setFilters] = useState({ kind: '', course: '', group_id: '' })
  const [kind, setKind] = useState<ExamKind>('session')
  const [file, setFile] = useState<File | null>(null)
  const [report, setReport] = useState<ExamImportReport | null>(null)
  const [editing, setEditing] = useState<ExamEvent | null | undefined>(undefined)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const events = useAdminExams(token, filters)
  const history = useExamImports(token)
  const mutations = useExamMutations(token)
  const busy = Object.values(mutations).some(item => item.isPending)
  useEffect(() => {
    if ([events.error, history.error].some(item => item instanceof ApiError && item.status === 401)) onUnauthorized()
  }, [events.error, history.error, onUnauthorized])
  const failure = (error: unknown) => {
    if (error instanceof ApiError && error.status === 401) onUnauthorized()
    setError(error instanceof Error ? error.message : 'Не удалось выполнить действие')
  }
  const action = async (perform: () => Promise<unknown>, done = '') => {
    setError('')
    setNotice('')
    try {
      await perform()
      setNotice(done)
    } catch (error) { failure(error) }
  }
  const upload = async (apply: boolean) => {
    if (!file || (apply && (!report || report.applied))) return
    await action(async () => setReport(await mutations.upload.mutateAsync({ file, kind, apply })))
  }
  return <section className="form-screen exam-admin">
    <div className="admin-schedule-heading admin-heading-actions">
      <h1>Сессия и пересдачи</h1>
      <button className="button button-primary" disabled={busy} onClick={() => setEditing(null)}>Добавить событие</button>
    </div>
    <details className="exam-upload">
      <summary>
        <span className="upload-icon small"><FileSpreadsheet size={18} aria-hidden="true" /></span>
        Загрузка Excel
        <ChevronDown className="exam-upload-chevron" size={18} aria-hidden="true" />
      </summary>
      <div className="exam-upload-body">
        <p className="muted">Файл заменит импортированные события выбранного вида за активный семестр. Ручные события останутся.</p>
        <label className="admin-field">
          Вид загрузки
          <select className="select-field" disabled={busy} value={kind} onChange={e => { setKind(e.target.value as ExamKind); setReport(null) }}>
            <option value="session">Сессия</option><option value="retake">Пересдачи</option>
          </select>
        </label>
        <div className="exam-file-row">
          <span className="exam-file-name" aria-live="polite">{file?.name ?? 'Файл .xlsx не выбран'}</span>
          <label className="button button-secondary exam-file-picker" aria-disabled={busy}>
            <Upload size={16} aria-hidden="true" />
            {file ? 'Заменить файл' : 'Выбрать файл'}
            <input type="file" aria-label="Файл Excel" accept=".xlsx" disabled={busy} onChange={e => { setFile(e.target.files?.[0] ?? null); setReport(null) }} />
          </label>
        </div>
        <div className="exam-upload-actions">
          <button className="button button-secondary" disabled={busy || !file} onClick={() => void upload(false)}>Проверить</button>
          <button className="button button-primary" disabled={busy || !file || !report || report.applied} onClick={() => void upload(true)}>Применить</button>
        </div>
        {report && <ImportReport report={report} />}
      </div>
    </details>
    {busy && <p className="muted" role="status">Сохраняем…</p>}
    {error && <p className="state-note error-note" role="alert">{error}</p>}
    {notice && <p className="success-note" role="status">{notice}</p>}
    <h2 className="admin-subheading">События расписания</h2>
    <div className="exam-filters admin-controls">
      <label className="admin-field">Вид<select className="select-field" value={filters.kind} onChange={e => setFilters({ ...filters, kind: e.target.value })}>
        <option value="">Все виды</option><option value="session">Сессия</option><option value="retake">Пересдачи</option>
      </select></label>
      <label className="admin-field">Курс<select className="select-field" value={filters.course} onChange={e => setFilters({ ...filters, course: e.target.value, group_id: '' })}>
        <option value="">Все курсы</option>{[1, 2, 3, 4, 5, 6].map(course => <option key={course} value={course}>{course}</option>)}
      </select></label>
      <label className="admin-field">Группа<select className="select-field" value={filters.group_id} onChange={e => setFilters({ ...filters, group_id: e.target.value })}>
        <option value="">Все группы</option>{groups.filter(group => !filters.course || String(group.course) === filters.course).map(group => <option key={group.id} value={group.id}>{group.display_name ?? group.name}</option>)}
      </select></label>
    </div>
    {events.isPending && <p>Загружаем события…</p>}
    {events.isError && <p className="state-note error-note">{events.error.message}<button className="button button-secondary" onClick={() => void events.refetch()}>Повторить</button></p>}
    {events.data?.length === 0 && <p className="empty-day">Событий по выбранным фильтрам нет.</p>}
    {events.data?.map(event => <AdminExamCard key={event.id} event={event} original={event.original} cancelled={event.cancelled}>
      <p>{examDateLabel(event.date)} · {labels[event.kind]}</p>
      <p className="muted">{event.groups.map(group => group.name).join(', ')} · {event.source === 'manual' ? 'Вручную' : 'Загрузка № ' + event.import_id}</p>
      <div className="exam-actions">
        <button className="button button-secondary" disabled={busy} onClick={() => setEditing(event)}>Изменить</button>
        <button className="button button-secondary" disabled={busy} onClick={() => void action(
          () => mutations.cancel.mutateAsync({ id: event.id, cancelled: !event.cancelled }),
          event.cancelled ? 'Событие возвращено.' : 'Событие отменено.',
        )}>{event.cancelled ? 'Вернуть' : 'Отменить'}</button>
        <button className="button button-secondary danger-action" disabled={busy} onClick={() => {
          if (window.confirm(`Удалить событие «${event.subject}» из расписания?`)) {
            void action(() => mutations.remove.mutateAsync(event.id), 'Событие удалено.')
          }
        }}>Удалить</button>
      </div>
    </AdminExamCard>)}
    <h2 className="admin-subheading">История загрузок</h2>
    {history.isPending && <p>Загружаем историю…</p>}
    {history.isError && <p className="state-note error-note">{history.error.message}<button className="button button-secondary" onClick={() => void history.refetch()}>Повторить</button></p>}
    {history.data?.length === 0 && <p className="muted">Загрузок пока нет</p>}
    {history.data?.map(item => <details key={item.id} className="exam-history">
      <summary>№ {item.id} · {item.file_name} · {labels[item.kind]} · {item.events_count} событий</summary>
      <p>{new Date(item.uploaded_at).toLocaleString('ru-RU')} · {item.uploaded_by} · семестр № {item.semester_id}</p>
      <ul>{item.warnings.map((warning, index) => <li key={index}>{warning.sheet}, {warning.row}{warning.column}: {warning.reason}</li>)}</ul>
    </details>)}
    {editing !== undefined && <ExamForm key={editing?.id ?? 'new'} event={editing} groups={groups} busy={busy} onClose={() => setEditing(undefined)} onSave={async body => {
      setError('')
      setNotice('')
      try {
        if (editing) await mutations.patch.mutateAsync({ id: editing.id, body })
        else await mutations.create.mutateAsync(body)
        setEditing(undefined)
        setNotice(editing ? 'Событие изменено.' : 'Событие добавлено.')
      } catch (error) { failure(error); throw error }
    }} />}
  </section>
}
