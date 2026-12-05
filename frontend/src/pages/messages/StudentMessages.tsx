import { ContextHelp } from '../../ContextHelp'
import { ArchiveAction, ArchiveResult, ArchiveToggle, useArchive } from '../../ArchiveControls'
import { useEffect, useState } from 'react'
import { BellOff, CheckCircle2, MessageSquareText, RefreshCw, UserRound, X } from 'lucide-react'

import { usePush, type PushState } from '../../api/push'
import { useInbox, useInboxMutations } from '../../api/queries'
import { useStudentSession } from '../../api/student'
import type { InboxMessage } from '../../types'
import { IMPORTANCE_TITLES, messageDate, messageTitle } from './labels'

type StudentMessagesProps = {
  /** Сообщение, которое нужно открыть сразу (нажали на push-уведомление). */
  requestedId: number | null
  /** Запрос из уведомления исполнен: иначе окно открывалось бы при каждом заходе во вкладку. */
  onRequestHandled: () => void
  /** Переход к ответам на обращения из сообщения со ссылкой `feedback/mine`. */
  onOpenFeedback: () => void
}

export function StudentMessages({ requestedId, onRequestHandled, onOpenFeedback }: StudentMessagesProps) {
  const session = useStudentSession()
  const inbox = useInbox(session !== null)
  const [openId, setOpenId] = useState<number | null>(requestedId)
  const [archived, setArchived] = useState(false)
  const archive = useArchive('inbox')
  const items = inbox.data?.messages.filter((item) => Boolean(item.archived) === archived)
  const archivedUnread = inbox.data?.messages.filter((item) => item.archived && item.is_unread).length
  const opened = inbox.data?.messages.find((item) => item.id === openId) ?? null

  useEffect(() => {
    // До входа запрос нужен App, чтобы после входа перейти к сообщению.
    if (requestedId === null || !session) return
    setOpenId(requestedId)
    onRequestHandled()
  }, [requestedId, session, onRequestHandled])

  if (!session) return <div className="state-note">Войдите через Moodle, чтобы читать сообщения.</div>

  return (
    <section className="feedback-screen">
      <div className="archive-heading">
        <div className="profile-line">
          <UserRound size={16} />
          <span>{session.profile.full_name} · {session.profile.group_name ?? 'без группы'}</span>
        </div>
        <ArchiveToggle archived={archived} unread={archivedUnread} onToggle={() => setArchived(!archived)} />
      </div>
      <ArchiveResult mutation={archive} />

      <ContextHelp ids={['ack', 'push', 'push-device']} label="О сообщениях и уведомлениях" />
      <PushToggle />

      {inbox.isError && !inbox.data && (
        <div className="state-note error-note">
          <span>{(inbox.error as Error).message}</span>
          <button className="button button-secondary" onClick={() => inbox.refetch()}><RefreshCw size={16} />Повторить</button>
        </div>
      )}
      {inbox.isLoading && !inbox.data && <div className="state-note">Загружаем сообщения…</div>}
      {items?.length === 0 && (
        <div className="empty-day">{archived ? 'Архив сообщений пуст.' : 'Здесь появятся сообщения от методиста и деканата, изменения расписания и ответы на ваши обращения.'}</div>
      )}

      <div className="feedback-list">
        {items?.map((item) => (
          <div className="archive-card-row" key={item.id}>
          <button
            className={`feedback-card feedback-card-button ${item.is_unread ? 'unread' : ''}`}
            onClick={() => setOpenId(item.id)}
          >
            <div className="feedback-card-head">
              <span>{messageDate(item.sent_at)}</span>
              <MessageBadge item={item} />
            </div>
            <strong className="message-title">{messageTitle(item)}</strong>
            <p className="feedback-text clamp">{item.body}</p>
          </button>
          <ArchiveAction compact archived={archived} busy={archive.isPending}
            onClick={() => archive.mutate({ id: item.id, archived: !archived })} />
          </div>
        ))}
      </div>

      {opened && <MessageDialog item={opened} onClose={() => setOpenId(null)} onOpenFeedback={onOpenFeedback} />}
    </section>
  )
}

const PUSH_NOTES: Partial<Record<PushState, string>> = {
  'ios-install': 'Чтобы получать уведомления на iPhone, добавьте приложение на экран «Домой»: «Поделиться» → «На экран Домой», и откройте его оттуда.',
  unsupported: 'Этот браузер не поддерживает уведомления. Новые сообщения появятся здесь.',
  denied: 'Уведомления запрещены в настройках браузера или приложения Android. Разрешите их, чтобы не пропустить важное.',
}

function PushToggle() {
  const push = usePush()
  // Включённым уведомлениям плашка не нужна: отключают их в настройках телефона или браузера.
  if (push.state === 'checking' || push.state === 'unconfigured' || push.state === 'on') return null

  const note = PUSH_NOTES[push.state]
  return (
    <div className="push-card">
      <div>
        <BellOff size={18} />
        <span>
          <strong>Уведомления выключены</strong>
          <small>{note ?? 'Включите, чтобы узнавать о новых сообщениях сразу.'}</small>
        </span>
      </div>
      {push.state === 'off' && (
        <button className="button button-primary" disabled={push.busy} onClick={push.enable}>Включить</button>
      )}
      {push.error && <p className="form-error" role="alert">{push.error}</p>}
    </div>
  )
}

function MessageBadge({ item }: { item: InboxMessage }) {
  if (item.requires_ack && !item.acknowledged_at) return <span className="badge importance-high">Нужно подтвердить</span>
  if (item.importance === 'high') return <span className="badge feedback-status-answered">Ознакомлен</span>
  if (item.is_unread) return <span className="badge feedback-status-new">Новое</span>
  return null
}

function MessageDialog({ item, onClose, onOpenFeedback }: { item: InboxMessage; onClose: () => void; onOpenFeedback: () => void }) {
  const { open, acknowledge } = useInboxMutations()
  const [error, setError] = useState('')

  // Открытие сообщения — это и есть «прочитано».
  useEffect(() => {
    if (!item.read_at) open.mutate(item.id)
  }, [item.id])

  const confirm = async () => {
    setError('')
    try {
      await acknowledge.mutateAsync(item.id)
    } catch (reason) {
      setError((reason as Error).message)
    }
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="confirm-modal feedback-dialog" role="dialog" aria-modal="true" onClick={(event) => event.stopPropagation()}>
        <button className="modal-close" aria-label="Закрыть" onClick={onClose}><X size={17} /></button>
        <span className="eyebrow">{IMPORTANCE_TITLES[item.importance].toUpperCase()} · {messageDate(item.sent_at)}</span>
        <h2>{messageTitle(item)}</h2>
        <p className="feedback-text">{item.body}</p>

        {item.requires_ack && (item.acknowledged_at
          ? <p className="success-note"><CheckCircle2 size={16} />Вы подтвердили {messageDate(item.acknowledged_at)}</p>
          : <button className="button button-primary full" disabled={acknowledge.isPending} onClick={confirm}>
            <CheckCircle2 size={16} />{acknowledge.isPending ? 'Отправляем…' : 'Ознакомлен'}
          </button>)}
        {item.link === 'feedback/mine' && (
          <button className="button button-secondary full" onClick={onOpenFeedback}>
            <MessageSquareText size={16} />Открыть обращение
          </button>
        )}
        {error && <p className="form-error" role="alert">{error}</p>}
      </div>
    </div>
  )
}
