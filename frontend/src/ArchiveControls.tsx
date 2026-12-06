import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Archive, ArchiveRestore } from 'lucide-react'

import { ApiError, api } from './api/client'
import { asStudent } from './api/student'

const scopes = {
  inbox: { path: '/me/messages', keys: ['inbox'] },
  feedback: { path: '/feedback/mine', keys: ['my-feedback'] },
  adminMessages: { path: '/admin/messages', keys: ['admin-messages'] },
  adminFeedback: { path: '/admin/feedback', keys: ['admin-feedback', 'admin-feedback-folders'] },
}

export function useArchive(scope: keyof typeof scopes, admin?: { token: string; onUnauthorized: () => void }) {
  const client = useQueryClient()
  const { path, keys } = scopes[scope]
  return useMutation({
    mutationFn: ({ id, archived }: { id: number; archived: boolean }) =>
      admin ? api.setArchive(admin.token, path, id, archived)
        : asStudent((token) => api.setArchive(token, path, id, archived)),
    onSuccess: () => Promise.all(keys.map((key) => client.invalidateQueries({ queryKey: [key] }))),
    onError: (error) => {
      if (admin && error instanceof ApiError && error.status === 401) admin.onUnauthorized()
    },
  })
}

export function ArchiveToggle({ archived, onToggle, unread = 0 }: { archived: boolean; onToggle: () => void; unread?: number }) {
  return <button type="button" className="quiet-link archive-toggle" aria-pressed={archived} onClick={onToggle}>
    <Archive size={16} aria-hidden="true" />{archived ? 'Основной список' : 'Архив'}
    {!archived && unread > 0 && <span className="badge" aria-label={`Непрочитанных в архиве: ${unread}`}>{unread}</span>}
  </button>
}

export function ArchiveAction({ archived, busy, onClick, compact = false }: {
  archived?: boolean; busy: boolean; onClick: () => void; compact?: boolean
}) {
  const Icon = archived ? ArchiveRestore : Archive
  const label = archived ? 'Восстановить' : 'В архив'
  return <button type="button" className={compact ? 'icon-button archive-card-action' : 'quiet-link'}
    aria-label={label} title={label} disabled={busy} onClick={onClick}>
    <Icon size={16} aria-hidden="true" />{!compact && label}
  </button>
}

export function ArchiveResult({ mutation }: { mutation: ReturnType<typeof useArchive> }) {
  if (mutation.isError) return <p className="form-error" role="alert">{mutation.error.message}</p>
  if (!mutation.isSuccess) return null
  const { id, archived } = mutation.variables
  return <div className="archive-result" role="status">
    <span>{archived ? 'Перемещено в архив' : 'Возвращено в основной список'}</span>
    {archived && <button type="button" className="quiet-link" onClick={() => mutation.mutate({ id, archived: false })}>Отменить</button>}
  </div>
}
