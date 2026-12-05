import { useEffect, useRef, useState } from 'react'

import { readCache, writeCache } from './api/cache'
import { usePush } from './api/push'
import { dismissPushPrompt, normalizePushPrompt, PUSH_PROMPT_KEY, pushLaunchAction, recordPushPrompt } from './api/push-prompt'
import type { View } from './types'

export function PushLaunchPrompt({ signedIn, view, pushLaunch }: { signedIn: boolean; view: View; pushLaunch: boolean }) {
  const push = usePush(signedIn)
  const handled = useRef(pushLaunch)
  const history = useRef(normalizePushPrompt(readCache(PUSH_PROMPT_KEY)))
  const [open, setOpen] = useState(false)
  const eligible = signedIn && ['group', 'day', 'week', 'session', 'messages', 'feedback', 'feedback/certificate'].includes(view)

  useEffect(() => {
    if (pushLaunch) { handled.current = true; setOpen(false); return }
    if (!eligible) { setOpen(false); return }
    const action = pushLaunchAction({ push, history: history.current, now: Date.now(), signedIn, view, search: '', handled: handled.current })
    if (action === 'none') return
    handled.current = true
    if (action === 'enable') {
      void push.enableSilently()
    } else {
      history.current = writeCache(PUSH_PROMPT_KEY, recordPushPrompt(history.current))
      setOpen(true)
    }
  }, [eligible, signedIn, view, pushLaunch, push])

  const dismiss = () => {
    history.current = writeCache(PUSH_PROMPT_KEY, dismissPushPrompt(history.current, Date.now()))
    setOpen(false)
  }

  if (!open || !eligible) return null
  return <PushPromptDialog busy={push.busy} error={push.error} onDismiss={dismiss}
    onAllow={async () => { if (await push.enable()) setOpen(false) }} />
}

function PushPromptDialog({ busy, error, onDismiss, onAllow }: {
  busy: boolean; error: string; onDismiss: () => void; onAllow: () => Promise<void>
}) {
  const dialog = useRef<HTMLElement>(null)
  const allow = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    allow.current?.focus()
    return () => { document.body.style.overflow = previousOverflow; previous?.focus() }
  }, [])

  return <div className="modal-backdrop">
    <section ref={dialog} className="confirm-modal" role="dialog" aria-modal="true" tabIndex={-1}
      aria-labelledby="push-prompt-title" aria-describedby="push-prompt-description"
      onKeyDown={(event) => {
        event.stopPropagation()
        if (event.key === 'Escape' && !busy) onDismiss()
        if (event.key === 'Tab') {
          const buttons = Array.from(dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? [])
          const first = buttons[0], last = buttons[buttons.length - 1]
          if (!first) { event.preventDefault(); dialog.current?.focus(); return }
          if (event.shiftKey && (document.activeElement === first || !buttons.includes(document.activeElement as HTMLButtonElement))) {
            event.preventDefault(); last.focus()
          } else if (!event.shiftKey && (document.activeElement === last || !buttons.includes(document.activeElement as HTMLButtonElement))) {
            event.preventDefault(); first.focus()
          }
        }
      }}>
      <h2 id="push-prompt-title">Включить уведомления?</h2>
      <p id="push-prompt-description">Сообщим о новых сообщениях от института и изменениях расписания.</p>
      {error && <p className="form-error" role="alert">{error}</p>}
      <button ref={allow} className="button button-primary full" disabled={busy} onClick={onAllow}>
        {busy ? 'Подключаем…' : 'Разрешить'}
      </button>
      <button className="button button-secondary full" disabled={busy} onClick={onDismiss}>Не сейчас</button>
    </section>
  </div>
}
