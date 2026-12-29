import { useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

type ModalProps = {
  title: string
  description?: string
  size?: 'compact' | 'default' | 'wide'
  children?: ReactNode
  actions?: ReactNode
  onClose: () => void
  busy?: boolean
  closeOnBackdrop?: boolean
  initialFocus?: RefObject<HTMLElement>
}

type Confirmation = {
  title: string
  description: string
  action: string
  destructive?: boolean
  onConfirm: () => void
}

export function useConfirmation() {
  const [pending, confirm] = useState<Confirmation | null>(null)
  const dismiss = () => confirm(null)
  const confirmation = pending && <Modal title={pending.title} description={pending.description} size="compact"
    onClose={dismiss} actions={<>
      <button className="button button-secondary" onClick={dismiss}>Отмена</button>
      <button className={`button ${pending.destructive ? 'button-danger' : 'button-primary'}`}
        onClick={() => { dismiss(); pending.onConfirm() }}>{pending.action}</button>
    </>} />
  return { confirm, confirmation }
}

export function Modal({
  title, description, size = 'default', children, actions, onClose, busy = false,
  closeOnBackdrop = true, initialFocus,
}: ModalProps) {
  const headingId = useId()
  const descriptionId = useId()
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)

  useLayoutEffect(() => {
    const element = dialog.current
    if (!element) return
    const previous = document.activeElement
    const viewport = window.visualViewport
    const syncViewport = () => {
      if (!viewport) return
      element.style.setProperty('--dialog-height', `${viewport.height}px`)
      element.style.setProperty('--dialog-width', `${viewport.width}px`)
      element.style.setProperty('--dialog-top', `${viewport.offsetTop}px`)
      element.style.setProperty('--dialog-left', `${viewport.offsetLeft}px`)
    }
    syncViewport()
    viewport?.addEventListener('resize', syncViewport)
    viewport?.addEventListener('scroll', syncViewport)
    element.showModal()
    const target = initialFocus?.current ?? closeButton.current
    target?.focus({ preventScroll: true })
    return () => {
      element.close()
      viewport?.removeEventListener('resize', syncViewport)
      viewport?.removeEventListener('scroll', syncViewport)
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true })
    }
  }, [initialFocus])

  return createPortal(
    <dialog ref={dialog} className="app-dialog" aria-labelledby={headingId}
      aria-modal="true"
      aria-describedby={description ? descriptionId : undefined}
      onCancel={(event) => {
        event.preventDefault()
        event.stopPropagation()
        if (!busy) onClose()
      }}
      onClick={(event) => {
        if (closeOnBackdrop && !busy && event.target === event.currentTarget) onClose()
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Tab') return
        event.stopPropagation()
        const controls = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
          'button, a[href], input, select, textarea, summary, [tabindex]',
        )).filter((control) => control.tabIndex >= 0 && !control.matches(':disabled') && control.getClientRects().length)
        const first = controls[0], last = controls[controls.length - 1]
        if (!first || (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
          event.preventDefault()
          if (event.shiftKey) last?.focus()
          else first?.focus()
        }
      }}>
      <section className={`dialog-panel dialog-${size}`}>
        <header className="dialog-heading">
          <h2 id={headingId}>{title}</h2>
          <button ref={closeButton} type="button" className="modal-close" aria-label="Закрыть" disabled={busy} onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>
        {(description || children) && <div className="dialog-content">
          {description && <p id={descriptionId}>{description}</p>}
          {children}
        </div>}
        {actions && <footer className="dialog-actions">{actions}</footer>}
      </section>
    </dialog>,
    document.body,
  )
}
