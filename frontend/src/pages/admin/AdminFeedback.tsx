import { ContextHelp } from '../../ContextHelp'
import { ArchiveAction, ArchiveResult, ArchiveToggle, useArchive } from '../../ArchiveControls'
import { adminHelpItems } from './helpContent'
import { useEffect, useRef, useState } from 'react'
import { Paperclip, RefreshCw, Send, X } from 'lucide-react'

import { ApiError, api } from '../../api/client'
import { useAdminFeedback, useFeedbackFolders, useFeedbackMutations, useFeedbackRecipients } from '../../api/queries'
import type { AdminFeedback as Feedback, FeedbackKind, FeedbackRecipient, FeedbackStatus, QuestionKind } from '../../types'
import { AttachmentList } from '../feedback/StudentFeedback'
import { DELIVERY_TITLES, KIND_TITLES, STATUS_TITLES, feedbackDate, fileSize } from '../feedback/labels'

/** Как на бэкенде: services/feedback.py. */
const MAX_FILES = 5
const MAX_FILE_BYTES = 10 * 1024 * 1024
const MAX_TOTAL_BYTES = 20 * 1024 * 1024
const FILE_TYPES = '.pdf,.jpg,.jpeg,.png,.heic,.doc,.docx,.odt,.rtf'

const QUESTION_FOLDERS: QuestionKind[] = ['unknown', 'methodist', 'deanery', 'dev']
const PAGE_SIZE = 50
const STATUS_FILTERS: { value: FeedbackStatus | ''; label: string }[] = [
  { value: '', label: 'Все' },
  { value: 'new', label: 'Новые' },
  { value: 'in_progress', label: 'В работе' },
  { value: 'answered', label: 'С ответом' },
  { value: 'archived', label: 'Закрытые' },
]

type AdminFeedbackProps = {
  token: string
  /** Токен истёк или недействителен — нужно войти заново. */
  onUnauthorized: () => void
  certificates?: boolean
}

export function AdminFeedback({ token, onUnauthorized, certificates = false }: AdminFeedbackProps) {
  const [questionKind, setQuestionKind] = useState(QUESTION_FOLDERS[0])
  const kind = certificates ? 'certificate' : questionKind
  const [status, setStatus] = useState<FeedbackStatus | ''>('')
  const [openId, setOpenId] = useState<number | null>(null)
  const [pageCursors, setPageCursors] = useState<number[]>([])
  const [archived, setArchived] = useState(false)
  const archive = useArchive('adminFeedback', { token, onUnauthorized })

  const folders = useFeedbackFolders(token, archived)
  const list = useAdminFeedback(token, kind, status, PAGE_SIZE + 1, pageCursors[pageCursors.length - 1], archived)
  const items = list.data?.slice(0, PAGE_SIZE)
  const nextCursor = list.data && list.data.length > PAGE_SIZE ? items?.[PAGE_SIZE - 1]?.id : undefined
  const opened = items?.find((item) => item.id === openId) ?? null

  useEffect(() => {
    if ([folders.error, list.error].some((error) => error instanceof ApiError && error.status === 401)) onUnauthorized()
  }, [folders.error, list.error, onUnauthorized])

  const countOf = (folder: FeedbackKind) => folders.data?.find((item) => item.kind === folder)

  return (
    <section className="admin-schedule">
      <div className="admin-schedule-heading admin-heading-actions">
        <h1>{archived ? (certificates ? 'Архив заказов справок' : 'Архив обращений') : (certificates ? 'Заказы справок' : 'Обращения студентов')}</h1>
        <ArchiveToggle archived={archived} onToggle={() => { setArchived(!archived); setOpenId(null); setPageCursors([]) }} />
      </div>
      <ArchiveResult mutation={archive} />

      <ContextHelp ids={certificates ? ['feedback-certificates'] : ['feedback-reply', 'feedback-organize']}
        items={adminHelpItems} label={certificates ? 'Как обработать заказ' : 'Как работать с обращениями'} />

      {!certificates && <div className="feedback-folders" aria-label="Папки">
        {QUESTION_FOLDERS.map((folder) => {
          const count = countOf(folder)
          return (
            <button
              key={folder}
              className={kind === folder ? 'active' : ''}
              aria-pressed={kind === folder}
              onClick={() => { setQuestionKind(folder); setOpenId(null); setPageCursors([]) }}
            >
              <span>{KIND_TITLES[folder]}</span>
              {count?.new ? <b className="feedback-count">{count.new}</b> : <small>{count?.total ?? ''}</small>}
            </button>
          )
        })}
      </div>}

      <div className="feedback-filters" role="group" aria-label="Статус">
        {STATUS_FILTERS.map((filter) => (
          <button
            key={filter.value}
            className={`choice ${status === filter.value ? 'selected' : ''}`}
            aria-pressed={status === filter.value}
          onClick={() => { setStatus(filter.value); setOpenId(null); setPageCursors([]) }}
          >{filter.label}</button>
        ))}
      </div>

      {list.isError && !(list.error instanceof ApiError && list.error.status === 401) && (
        <div className="state-note error-note">
          <span>{(list.error as Error).message}</span>
          <button className="button button-secondary" onClick={() => list.refetch()}><RefreshCw size={16} />Повторить</button>
        </div>
      )}
      {list.isLoading && <div className="state-note" role="status">Загружаем {certificates ? 'заказы справок' : 'обращения'}…</div>}
      {list.data && !list.data.length && <div className="empty-day">
        {certificates ? 'Нет заказов справок с выбранным статусом.' : 'Нет обращений в выбранной папке и статусе.'}
      </div>}

      <div className="feedback-list">
        {items?.map((item) => (
          <div className="archive-card-row" key={item.id}>
          <button className={`feedback-card feedback-card-button ${item.status === 'new' ? 'unread' : ''}`} onClick={() => setOpenId(item.id)}>
            <div className="feedback-card-head">
              <span>{item.group_name ?? 'без группы'} · {feedbackDate(item.created_at)}</span>
              <span className={`badge feedback-status-${item.status}`}>{STATUS_TITLES[item.status]}</span>
            </div>
            {(item.purpose || item.text || item.kind === 'certificate') && (
              <p className="feedback-text clamp">{item.purpose || item.text || 'Без дополнительной информации'}</p>
            )}
            {(item.author_name || item.replies.length > 0) && (
              <small className="feedback-card-meta">
                {item.author_name ?? 'Аноним'}{item.replies.length ? ` · ответов: ${item.replies.length}` : ''}
              </small>
            )}
          </button>
          <ArchiveAction compact archived={archived} busy={archive.isPending}
            onClick={() => archive.mutate({ id: item.id, archived: !archived })} />
          </div>
        ))}
      </div>

      {(pageCursors.length > 0 || nextCursor !== undefined) && (
        <div className="feedback-filters" aria-label="Страницы обращений">
          <button className="choice" disabled={pageCursors.length === 0}
            onClick={() => { setOpenId(null); setPageCursors((previous) => previous.slice(0, -1)) }}>Назад</button>
          <button className="choice" disabled={nextCursor === undefined}
            onClick={() => { if (nextCursor !== undefined) setPageCursors((previous) => [...previous, nextCursor]); setOpenId(null) }}>Далее</button>
        </div>
      )}

      {opened && <FeedbackDialog item={opened} token={token} onClose={() => setOpenId(null)} onUnauthorized={onUnauthorized} />}
    </section>
  )
}

function FeedbackDialog({
  item,
  token,
  onClose,
  onUnauthorized,
}: {
  item: Feedback
  token: string
  onClose: () => void
  onUnauthorized: () => void
}) {
  const [answer, setAnswer] = useState('')
  const [files, setFiles] = useState<File[]>([])
  const fileInput = useRef<HTMLInputElement>(null)
  const [note, setNote] = useState(item.admin_note ?? '')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const { update, reply } = useFeedbackMutations(token)
  const busy = update.isPending || reply.isPending
  const isCertificate = item.kind === 'certificate'

  useEffect(() => {
    setNote(item.admin_note ?? '')
  }, [item.id, item.admin_note])

  const run = async (action: () => Promise<unknown>, done: string) => {
    setError('')
    setNotice('')
    try {
      await action()
      setNotice(done)
    } catch (reason) {
      if (reason instanceof ApiError && reason.status === 401) onUnauthorized()
      else setError((reason as Error).message)
    }
  }

  const filesProblem = files.length > MAX_FILES
    ? `Можно приложить не больше ${MAX_FILES} файлов.`
    : files.find((file) => file.size > MAX_FILE_BYTES)
      ? 'Файл больше 10 МБ — уменьшите скан.'
      : files.reduce((sum, file) => sum + file.size, 0) > MAX_TOTAL_BYTES
        ? 'Файлы вместе больше 20 МБ — письмо с ними не дойдёт.'
        : ''

  const addFiles = (picked: FileList | null) => {
    if (picked) setFiles((previous) => [...previous, ...Array.from(picked)])
    if (fileInput.current) fileInput.current.value = ''
  }

  const sendAnswer = () => run(async () => {
    await reply.mutateAsync({ id: item.id, text: answer.trim(), files })
    setAnswer('')
    setFiles([])
  }, item.contact_is_email
    ? `Ответ${files.length ? ' с файлами' : ''} отправлен: в приложение и на почту студента.`
    : `Ответ${files.length ? ' с файлами' : ''} отправлен в приложение.`)

  const move = (kind: QuestionKind) => run(
    () => update.mutateAsync({ id: item.id, body: { kind } }),
    `Перенесено в папку «${KIND_TITLES[kind]}». Адресату ушло письмо, если у него указана почта.`,
  )

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="confirm-modal feedback-dialog" role="dialog" aria-modal="true" aria-labelledby="feedback-dialog-title" onClick={(event) => event.stopPropagation()}>
        <button className="modal-close" aria-label="Закрыть" onClick={onClose}><X size={17} /></button>
        <span className="eyebrow" id="feedback-dialog-title">{isCertificate ? 'ЗАКАЗ СПРАВКИ' : 'ОБРАЩЕНИЕ'}</span>

        <dl className="feedback-meta">
          <dt>Группа</dt><dd>{item.group_name ?? '—'}</dd>
          <dt>{isCertificate ? 'ФИО' : 'Автор'}</dt><dd>{item.author_name ?? 'Аноним'}</dd>
          {!isCertificate && <><dt>Контакт</dt><dd>{item.contact ?? '—'}</dd></>}
          <dt>Получено</dt><dd>{feedbackDate(item.created_at)}{item.recipient_title ? ` · ${item.recipient_title}` : ''}</dd>
          {isCertificate && <>
            <dt>В какое учреждение</dt><dd>{item.purpose ?? '—'}</dd>
            <dt>Количество справок</dt><dd>{item.copies ?? '—'}</dd>
            <dt>Способ получения</dt><dd>{item.delivery ? DELIVERY_TITLES[item.delivery] : '—'}</dd>
            {item.address && <><dt>Почтовый адрес</dt><dd>{item.address}</dd></>}
            <dt>Почта студента</dt><dd>{item.contact ?? '—'}</dd>
          </>}
        </dl>

        <p className="feedback-text feedback-original">{item.text || 'Без дополнительной информации'}</p>

        {item.replies.map((entry) => (
          <div key={entry.id} className={`feedback-reply ${entry.author_kind}`}>
            <b>{entry.author_title}{entry.author_name ? ` (${entry.author_name})` : ''} · {feedbackDate(entry.created_at)}</b>
            {entry.text && <p className="feedback-text">{entry.text}</p>}
            <AttachmentList items={entry.attachments}
              download={(file) => api.downloadAttachment(`/admin/feedback/attachments/${file.id}`, token, file.filename)} />
          </div>
        ))}

        <label className="admin-field">
          <span>Ответ студенту</span>
          <textarea className="text-field text-area" rows={4} maxLength={4000} value={answer} onChange={(event) => setAnswer(event.target.value)} />
        </label>

        {files.length > 0 && (
          <ul className="feedback-files">
            {files.map((file, index) => (
              <li key={`${file.name}-${index}`}>
                <Paperclip size={14} />
                <span>{file.name}</span>
                <small>{fileSize(file.size)}</small>
                <button type="button" aria-label={`Убрать ${file.name}`} disabled={busy}
                  onClick={() => setFiles((previous) => previous.filter((_, position) => position !== index))}>
                  <X size={14} />
                </button>
              </li>
            ))}
          </ul>
        )}
        <input ref={fileInput} type="file" multiple accept={FILE_TYPES} hidden onChange={(event) => addFiles(event.target.files)} />
        <button type="button" className="button button-secondary full" disabled={busy || files.length >= MAX_FILES}
          onClick={() => fileInput.current?.click()}>
          <Paperclip size={16} />Прикрепить файл
        </button>
        {filesProblem && <p className="form-error" role="alert">{filesProblem}</p>}

        <p className="admin-dialog-hint">
          {item.contact_is_email
            ? 'Студент увидит ответ в приложении и получит его на почту — вместе с файлами.'
            : 'Студент увидит ответ и файлы во вкладке «Мои обращения». Почту он не оставил.'}
          {' '}Можно PDF, фото или документ Word: до {MAX_FILES} файлов, вместе до 20 МБ.
        </p>
        <button className="button button-primary full" disabled={busy || Boolean(filesProblem) || (!answer.trim() && !files.length)} onClick={sendAnswer}>
          <Send size={16} />Ответить
        </button>

        <div className="admin-time-row">
          <label className={isCertificate ? 'admin-field feedback-status-field' : 'admin-field'}>
            <span>Статус</span>
            <select
              className="select-field"
              value={item.status}
              disabled={busy}
              onChange={(event) => run(
                () => update.mutateAsync({ id: item.id, body: { status: event.target.value as FeedbackStatus } }),
                'Статус изменён.',
              )}
            >
              {(Object.keys(STATUS_TITLES) as FeedbackStatus[]).map((value) => (
                <option key={value} value={value}>{STATUS_TITLES[value]}</option>
              ))}
            </select>
          </label>
          {!isCertificate && (
            <label className="admin-field">
              <span>Папка</span>
              <select
                className="select-field"
                value={item.kind}
                disabled={busy}
                onChange={(event) => move(event.target.value as QuestionKind)}
              >
                {QUESTION_FOLDERS.map((folder) => <option key={folder} value={folder}>{KIND_TITLES[folder]}</option>)}
              </select>
            </label>
          )}
        </div>

        <label className="admin-field">
          <span>Заметка для своих (студент не видит)</span>
          <textarea className="text-field text-area" rows={2} maxLength={1000} value={note} onChange={(event) => setNote(event.target.value)} />
        </label>
        {note !== (item.admin_note ?? '') && (
          <button
            className="button button-secondary full"
            disabled={busy}
            onClick={() => run(() => update.mutateAsync({ id: item.id, body: { admin_note: note } }), 'Заметка сохранена.')}
          >Сохранить заметку</button>
        )}

        {notice && <p className="success-note">{notice}</p>}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </div>
  )
}

export function AdminFeedbackRecipients({ token, onUnauthorized }: AdminFeedbackProps) {
  const recipients = useFeedbackRecipients(token)
  useEffect(() => {
    if (recipients.error instanceof ApiError && recipients.error.status === 401) onUnauthorized()
  }, [recipients.error, onUnauthorized])

  return (
    <section className="admin-schedule">
      <div className="admin-schedule-heading"><h1>Настройки адресатов</h1></div>
      <p className="muted">Обращения и заказы справок дублируются на эти адреса. Несколько адресов — через запятую.</p>
      {recipients.isLoading && <div className="state-note" role="status">Загружаем адресатов…</div>}
      {recipients.isError && <div className="state-note error-note" role="alert">
        <span>{recipients.error.message}</span>
        <button className="button button-secondary" onClick={() => recipients.refetch()}>Повторить</button>
      </div>}
      {recipients.data?.length === 0 && <p className="empty-day">Адресатов пока нет.</p>}
      {recipients.data && recipients.data.length > 0 && <div className="feedback-recipients">
        {recipients.data.map((recipient) => <RecipientRow key={recipient.id} recipient={recipient} token={token} />)}
      </div>}
    </section>
  )
}

function RecipientRow({ recipient, token }: { recipient: FeedbackRecipient; token: string }) {
  const [emails, setEmails] = useState(recipient.emails.join(', '))
  const [message, setMessage] = useState('')
  const [failed, setFailed] = useState(false)
  const { updateRecipient } = useFeedbackMutations(token)

  const save = async (body: Parameters<typeof updateRecipient.mutateAsync>[0]['body']) => {
    setMessage('')
    try {
      const saved = await updateRecipient.mutateAsync({ id: recipient.id, body })
      setEmails(saved.emails.join(', '))
      setFailed(false)
      setMessage('Сохранено')
    } catch (reason) {
      setFailed(true)
      setMessage((reason as Error).message)
    }
  }

  const parsed = emails.split(/[,;\s]+/).map((value) => value.trim()).filter(Boolean)
  const changed = parsed.join(',') !== recipient.emails.join(',')

  return (
    <div className="recipient-row">
      <div className="recipient-head">
        <strong>{recipient.title}</strong>
        <label>
          <input
            type="checkbox"
            checked={recipient.is_active}
            disabled={updateRecipient.isPending}
            onChange={(event) => save({ is_active: event.target.checked })}
          />
          <span>Письма включены</span>
        </label>
      </div>
      <div className="recipient-edit">
        <input
          className="text-field"
          aria-label={`Почта: ${recipient.title}`}
          placeholder="Адреса электронной почты"
          value={emails}
          onChange={(event) => setEmails(event.target.value)}
        />
        <button className="button button-secondary" disabled={!changed || updateRecipient.isPending} onClick={() => save({ emails: parsed })}>
          Сохранить
        </button>
      </div>
      {message && <small className={failed ? 'recipient-error' : 'recipient-saved'} role={failed ? 'alert' : 'status'}>{message}</small>}
    </div>
  )
}
