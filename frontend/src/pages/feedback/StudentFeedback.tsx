import { ContextHelp } from '../../ContextHelp'
import { ArchiveAction, ArchiveResult, ArchiveToggle, useArchive } from '../../ArchiveControls'
import { useState, type FormEvent } from 'react'
import { CheckCircle2, FileText, Paperclip, RefreshCw, Send } from 'lucide-react'

import { api } from '../../api/client'
import { useSendFeedback, type useMyFeedback } from '../../api/queries'
import { asStudent } from '../../api/student'
import type { StudentProfile } from '../../api/types'
import type { CertificateDelivery, FeedbackAttachment, MyFeedback, QuestionKind } from '../../types'
import { DELIVERY_OPTIONS, DELIVERY_TITLES, KIND_OPTIONS, STATUS_TITLES, feedbackDate, fileSize, isEmail } from './labels'

type Tab = 'write' | 'mine'

/** Как на бэкенде: FeedbackIn.text min_length. */
const MIN_TEXT_LENGTH = 5
const MAX_CERTIFICATE_COPIES = 2_147_483_647

type StudentFeedbackProps = {
  profile: StudentProfile
  certificateMode: boolean
  mine: ReturnType<typeof useMyFeedback>
  updates: ReadonlyMap<number, string>
  onMarkSeen: (item: MyFeedback) => void
  onOrderCertificate: () => void
  onOpenFeedback: () => void
  /** С какой вкладки начать: из сообщения об ответе — сразу «Мои обращения». */
  initialTab?: Tab
}

export function StudentFeedback({ profile, certificateMode, mine, updates, onMarkSeen, onOrderCertificate, onOpenFeedback, initialTab = 'write' }: StudentFeedbackProps) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [archived, setArchived] = useState(false)
  const archive = useArchive('feedback')
  const showTab = (next: Tab) => {
    setTab(next)
    setArchived(false)
    if (certificateMode) onOpenFeedback()
  }

  return (
    <section className="feedback-screen">
      {!certificateMode && <div className="archive-heading">
        <h2>{archived ? 'Архив обращений и справок' : 'Обращения и справки'}</h2>
        <ArchiveToggle archived={archived} onToggle={() => { setArchived(!archived); setTab('mine'); void mine.refetch() }} />
      </div>}
      <ArchiveResult mutation={archive} />
      {certificateMode
        ? <ContextHelp ids={['certificate']} label="Как заказать справку" />
        : <ContextHelp ids={['feedback']} label="Как отправить обращение" />}
      {!certificateMode && !archived && (
        <button type="button" className="button button-secondary full certificate-action" onClick={onOrderCertificate}>
          <FileText size={18} />Заказать справку
        </button>
      )}
      {!archived && <div className="segmented">
        <button className={!certificateMode && tab === 'write' ? 'active' : ''} onClick={() => showTab('write')}>Написать</button>
        <button className={!certificateMode && tab === 'mine' ? 'active' : ''} onClick={() => { showTab('mine'); void mine.refetch() }}>
          Мои обращения{updates.size ? ` · ${updates.size}` : ''}
        </button>
      </div>}

      {certificateMode ? <CertificateForm profile={profile} onShowMine={() => showTab('mine')} /> : tab === 'write' && !archived
        ? <FeedbackForm profile={profile} onShowMine={() => setTab('mine')} />
        : <MyFeedbackList items={mine.data?.filter((item) => Boolean(item.archived) === archived)} loading={mine.isLoading}
            error={mine.error} onRetry={() => mine.refetch()} archived={archived}
            archivePending={archive.isPending} onArchive={(id) => archive.mutate({ id, archived: !archived })}
            updates={updates} onMarkSeen={onMarkSeen} />}
    </section>
  )
}

function FeedbackForm({ profile, onShowMine }: { profile: StudentProfile; onShowMine: () => void }) {
  const [kind, setKind] = useState<QuestionKind>('methodist')
  const [text, setText] = useState('')
  const [contact, setContact] = useState('')
  const [consent, setConsent] = useState(false)
  const [website, setWebsite] = useState('')
  const [sent, setSent] = useState<{ id: number; kind_title: string } | null>(null)
  const [formError, setFormError] = useState('')
  const send = useSendFeedback()
  const hasContact = Boolean(contact.trim())
  const hint = KIND_OPTIONS.find((option) => option.kind === kind)?.hint

  /** Почему форму нельзя отправить; пустая строка — можно. */
  const problem = text.trim().length < MIN_TEXT_LENGTH
    ? `Сообщение слишком короткое — напишите хотя бы ${MIN_TEXT_LENGTH} символов.`
    : hasContact && !consent
      ? 'Отметьте согласие на обработку данных или очистите поле «Куда ответить».'
      : ''

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setFormError(problem)
    if (problem) return
    try {
      const result = await send.mutateAsync({
        kind,
        text: text.trim(),
        group_id: profile.group_id,
        contact: contact.trim() || null,
        website,
      })
      setSent(result)
      setText('')
    } catch {
      // Ошибка показывается из send.error.
    }
  }

  if (sent) {
    return (
      <div className="screen-card selection-screen feedback-sent">
        <span className="feedback-sent-icon"><CheckCircle2 size={22} /></span>
        <h1>Обращение отправлено</h1>
        <p className="muted">
          Адресат: {sent.kind_title}. Ответ появится в разделе «Мои обращения» вашего аккаунта Moodle
          {isEmail(contact) ? ' и придёт на почту' : ''}.
        </p>
        <button className="button button-primary full" onClick={onShowMine}>Мои обращения</button>
        <button className="button button-secondary full" onClick={() => { setSent(null); send.reset() }}>Написать ещё</button>
      </div>
    )
  }

  return (
    <form className="screen-card selection-screen feedback-form" onSubmit={submit}>
      <div className="eyebrow">ОБРАТНАЯ СВЯЗЬ</div>
      <h1>Задать вопрос</h1>
      <p className="muted">Напишите методисту, в деканат или нам, разработчикам приложения.</p>

      <span className="field-label">Кому</span>
      <div className="feedback-kinds">
        {KIND_OPTIONS.map((option) => (
          <button
            type="button"
            key={option.kind}
            className={`choice ${kind === option.kind ? 'selected' : ''}`}
            onClick={() => setKind(option.kind)}
          >{option.label}</button>
        ))}
      </div>
      {hint && <p className="feedback-hint">{hint}</p>}

      <label className="field-label" htmlFor="feedback-text">Сообщение</label>
      <textarea
        id="feedback-text"
        className="text-field text-area"
        rows={5}
        maxLength={4000}
        value={text}
        placeholder="Опишите вопрос как можно подробнее"
        onChange={(event) => setText(event.target.value)}
      />

      <p className="feedback-author">
        <span className="field-label">Отправитель</span>
        <strong>{profile.full_name}</strong>{profile.group_name ? `, ${profile.group_name}` : ''}
        <span className="optional"> — из профиля Moodle</span>
      </p>

      <label className="field-label" htmlFor="feedback-contact">Куда ответить <span className="optional">— необязательно</span></label>
      <input
        id="feedback-contact"
        className="text-field"
        maxLength={200}
        autoComplete="email"
        placeholder="Email или @ник в телеграме"
        value={contact}
        onChange={(event) => setContact(event.target.value)}
      />
      <p className="feedback-hint">
        Ответ появится во вкладке «Мои обращения». Оставьте email — он придёт и на почту.
      </p>

      {hasContact && (
        <label className="feedback-consent">
          <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)} />
          <span>Согласен(на) на обработку указанных данных, чтобы мне ответили на обращение</span>
        </label>
      )}

      {/* Ловушка для ботов: человек это поле не видит. */}
      <input
        className="feedback-trap"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        value={website}
        onChange={(event) => setWebsite(event.target.value)}
      />

      {/* Ошибка исчезает, как только её причину исправили. */}
      {formError && problem && <p className="form-error" role="alert">{problem}</p>}
      {send.error && <p className="form-error" role="alert">{(send.error as Error).message}</p>}
      <button className="button button-primary full" disabled={send.isPending}>
        <Send size={16} />{send.isPending ? 'Отправляем…' : 'Отправить'}
      </button>
    </form>
  )
}

function CertificateForm({ profile, onShowMine }: { profile: StudentProfile; onShowMine: () => void }) {
  const [purpose, setPurpose] = useState('')
  const [copies, setCopies] = useState('')
  const [delivery, setDelivery] = useState<CertificateDelivery | null>(null)
  const [address, setAddress] = useState('')
  const [email, setEmail] = useState('')
  const [text, setText] = useState('')
  const [website, setWebsite] = useState('')
  const [orderId, setOrderId] = useState<number | null>(null)
  const [formError, setFormError] = useState('')
  const send = useSendFeedback()
  const groupName = profile.group_name
  const hasGroup = profile.group_id !== null && Boolean(groupName)

  /** Почему заказ нельзя отправить; пустая строка — можно. Остальное проверяет сам браузер. */
  const problem = !delivery
    ? 'Выберите, как получить справку.'
    : delivery === 'post' && !address.trim()
      ? 'Укажите почтовый адрес с индексом.'
      : delivery === 'scan' && !isEmail(email)
        ? 'Укажите почту, на которую прислать скан.'
        : email.trim() && !isEmail(email)
          ? 'Проверьте адрес почты.'
          : ''

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const count = Number(copies)
    setFormError(problem)
    if (send.isPending || !hasGroup || !delivery || problem || !purpose.trim()
      || !Number.isInteger(count) || count < 1 || count > MAX_CERTIFICATE_COPIES) return
    try {
      const order = await send.mutateAsync({
        kind: 'certificate',
        purpose: purpose.trim(),
        copies: count,
        delivery,
        address: delivery === 'post' ? address.trim() : null,
        email: email.trim() || null,
        text,
        website,
      })
      setOrderId(order.id)
    } catch {
      // Ошибка показывается из send.error.
    }
  }

  if (orderId !== null) {
    return (
      <div className="screen-card selection-screen feedback-sent">
        <span className="feedback-sent-icon"><CheckCircle2 size={22} /></span>
        <h1 role="status">Справка заказана</h1>
        <p className="muted">
          Следите за статусом и ответом методиста в разделе «Мои обращения»{isEmail(email) ? '. Ответ придёт и на почту' : ''}.
        </p>
        <button type="button" className="button button-primary full" onClick={onShowMine}>Мои обращения</button>
      </div>
    )
  }

  return (
    <form className="screen-card selection-screen feedback-form" onSubmit={submit}>
      <h1>Заказать справку</h1>
      <p className="muted">Заказ получит методист. Данные студента взяты из Moodle.</p>
      <dl className="feedback-meta certificate-profile">
        <dt>ФИО</dt><dd>{profile.full_name}</dd>
        <dt>Группа</dt><dd>{groupName ?? 'Не указана'}</dd>
      </dl>
      {!hasGroup && <p className="form-error" role="alert">В профиле Moodle не указана учебная группа.</p>}

      <label className="field-label" htmlFor="certificate-purpose">В какое учреждение требуется <span className="optional">— обязательно</span></label>
      <input
        id="certificate-purpose"
        className="text-field"
        required
        pattern={'.*\\S.*'}
        maxLength={4000}
        value={purpose}
        placeholder="Например, на работу"
        onChange={(event) => setPurpose(event.target.value)}
      />

      <label className="field-label" htmlFor="certificate-copies">Количество справок <span className="optional">— обязательно</span></label>
      <input
        id="certificate-copies"
        className="text-field"
        type="number"
        inputMode="numeric"
        required
        min={1}
        max={MAX_CERTIFICATE_COPIES}
        step={1}
        value={copies}
        onChange={(event) => setCopies(event.target.value)}
      />

      <span className="field-label" id="certificate-delivery">Способ получения <span className="optional">— обязательно</span></span>
      <div className="certificate-delivery" role="radiogroup" aria-labelledby="certificate-delivery">
        {DELIVERY_OPTIONS.map((option) => (
          <button
            type="button"
            key={option.value}
            role="radio"
            aria-checked={delivery === option.value}
            className={`choice ${delivery === option.value ? 'selected' : ''}`}
            onClick={() => setDelivery(option.value)}
          >{option.label}</button>
        ))}
      </div>

      {delivery === 'post' && <>
        <label className="field-label" htmlFor="certificate-address">Почтовый адрес с индексом <span className="optional">— обязательно</span></label>
        <textarea
          id="certificate-address"
          className="text-field text-area"
          rows={2}
          required
          maxLength={500}
          autoComplete="street-address"
          placeholder="454001, г. Челябинск, ул. Братьев Кашириных, д. 129, кв. 1"
          value={address}
          onChange={(event) => setAddress(event.target.value)}
        />
      </>}

      <label className="field-label" htmlFor="certificate-email">
        Почта {delivery === 'scan'
          ? <span className="optional">— обязательно, сюда придёт скан</span>
          : <span className="optional">— необязательно, сюда придёт ответ</span>}
      </label>
      <input
        id="certificate-email"
        className="text-field"
        type="email"
        required={delivery === 'scan'}
        maxLength={200}
        autoComplete="email"
        placeholder="name@mail.ru"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
      />

      <label className="field-label" htmlFor="certificate-text">Дополнительная информация <span className="optional">— необязательно</span></label>
      <textarea
        id="certificate-text"
        className="text-field text-area"
        rows={3}
        maxLength={4000}
        value={text}
        onChange={(event) => setText(event.target.value)}
      />
      <input
        className="feedback-trap"
        tabIndex={-1}
        autoComplete="off"
        aria-hidden="true"
        value={website}
        onChange={(event) => setWebsite(event.target.value)}
      />
      {formError && problem && <p className="form-error" role="alert">{problem}</p>}
      {send.error && <p className="form-error" role="alert">{send.error.message}</p>}
      <button className="button button-primary full" type="submit" disabled={send.isPending || !hasGroup}>
        <Send size={16} />{send.isPending ? 'Отправляем…' : 'Отправить заказ'}
      </button>
    </form>
  )
}

function MyFeedbackList({
  items,
  loading,
  error,
  onRetry,
  updates,
  onMarkSeen,
  archived,
  archivePending,
  onArchive,
}: {
  items?: MyFeedback[]
  loading: boolean
  error: Error | null
  onRetry: () => void
  updates: ReadonlyMap<number, string>
  onMarkSeen: (item: MyFeedback) => void
  archived: boolean
  archivePending: boolean
  onArchive: (id: number) => void
}) {
  if (loading && !items) return <div className="state-note">Загружаем обращения…</div>
  if (error && !items) {
    return (
      <div className="state-note error-note">
        <span>{error.message}</span>
        <button className="button button-secondary" onClick={onRetry}><RefreshCw size={16} />Повторить</button>
      </div>
    )
  }
  if (!items?.length) {
    return <div className="empty-day">{archived ? 'Архив обращений и справок пуст.' : 'Здесь появятся ваши обращения и ответы на них.'}</div>
  }

  return (
    <div className="feedback-list">
      {items.map((item) => {
        const update = updates.get(item.id)
        return <article key={item.id} className={`feedback-card${update ? ' unread' : ''}`}>
          <div className="feedback-card-head">
            <div className="feedback-card-meta-row">
              {update && <span className="badge feedback-update-badge">{update}</span>}
              {item.kind === 'certificate'
                ? <span className="badge feedback-certificate-badge">{item.kind_title}</span>
                : <span>{item.kind_title}</span>}
              <time dateTime={item.created_at}>{feedbackDate(item.created_at)}</time>
            </div>
            <div className="archive-card-meta">
              <span className={`badge feedback-status-${item.status}`}>{STATUS_TITLES[item.status]}</span>
              <ArchiveAction compact archived={archived} busy={archivePending} onClick={() => onArchive(item.id)} />
            </div>
          </div>
          {item.kind === 'certificate' && item.purpose && (
            <dl className="feedback-meta">
              <dt>Куда</dt><dd>{item.purpose}</dd>
              <dt>Справок</dt><dd>{item.copies}</dd>
              {item.delivery && <><dt>Получение</dt><dd>{DELIVERY_TITLES[item.delivery]}{item.address ? `: ${item.address}` : ''}</dd></>}
            </dl>
          )}
          {item.text && <p className="feedback-text">{item.text}</p>}
          {item.replies.map((reply) => (
            <div key={reply.id} className={`feedback-reply ${reply.author_kind}`}>
              <b>{reply.author_title} · {feedbackDate(reply.created_at)}</b>
              {reply.text && <p className="feedback-text">{reply.text}</p>}
              <AttachmentList items={reply.attachments}
                download={(file) => asStudent((token) => api.downloadAttachment(`/feedback/attachments/${file.id}`, token, file.filename))} />
            </div>
          ))}
          {update && (
            <button type="button" className="quiet-link feedback-mark-seen" onClick={() => onMarkSeen(item)}>
              <CheckCircle2 size={15} /> Отметить прочитанным
            </button>
          )}
        </article>
      })}
    </div>
  )
}

/** Файлы ответа. Скачивание идёт через API с авторизацией. */
export function AttachmentList({ items, download }: {
  items?: FeedbackAttachment[]
  download: (file: FeedbackAttachment) => Promise<void>
}) {
  const [busy, setBusy] = useState<number | null>(null)
  const [error, setError] = useState('')
  if (!items?.length) return null

  const open = async (file: FeedbackAttachment) => {
    setBusy(file.id)
    setError('')
    try {
      await download(file)
    } catch (reason) {
      setError((reason as Error).message)
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="feedback-attachments">
      {items.map((file) => (
        <button key={file.id} type="button" className="feedback-attachment" disabled={busy === file.id} onClick={() => open(file)}>
          <Paperclip size={14} />
          <span>{file.filename}</span>
          <small>{busy === file.id ? 'скачиваем…' : fileSize(file.size)}</small>
        </button>
      ))}
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
  )
}
