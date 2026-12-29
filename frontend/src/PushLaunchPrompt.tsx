import { useEffect, useRef, useState } from 'react'
import { Modal } from './Modal'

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
  const allow = useRef<HTMLButtonElement>(null)
  return <Modal title="Включить уведомления?" description="Вы будете получать сообщения от института и уведомления об изменениях расписания."
    size="compact" busy={busy} initialFocus={allow} closeOnBackdrop={false} onClose={onDismiss} actions={<>
      <button className="button button-secondary" disabled={busy} onClick={onDismiss}>Не сейчас</button>
      <button ref={allow} className="button button-primary" disabled={busy} onClick={onAllow}>
        {busy ? 'Подключаем…' : 'Разрешить'}
      </button>
    </>}>
    {error && <p className="form-error" role="alert">{error}</p>}
  </Modal>
}
