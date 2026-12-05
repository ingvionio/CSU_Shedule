import type { PushDetection } from './push'
import type { View } from '../types'

export type PushPromptHistory = { shows: number; dismissedAt: number | null }
export const PUSH_PROMPT_KEY = 'push-prompt'

export function normalizePushPrompt(value: unknown): PushPromptHistory {
  const saved = value as Partial<PushPromptHistory> | null
  return {
    shows: typeof saved?.shows === 'number' && Number.isInteger(saved.shows) && saved.shows >= 0 ? saved.shows : 0,
    dismissedAt: typeof saved?.dismissedAt === 'number' && Number.isFinite(saved.dismissedAt) ? saved.dismissedAt : null,
  }
}

export function recordPushPrompt(history: PushPromptHistory): PushPromptHistory {
  return { ...history, shows: history.shows + 1 }
}

export function dismissPushPrompt(history: PushPromptHistory, now: number): PushPromptHistory {
  return { ...history, dismissedAt: now }
}

export function pushLaunchAction({ push, history, now, signedIn, view, search, handled }: {
  push: PushDetection; history: PushPromptHistory; now: number
  signedIn: boolean; view: View; search: string; handled: boolean
}): 'none' | 'prompt' | 'enable' {
  const studentScreen = ['group', 'day', 'week', 'session', 'messages', 'feedback', 'feedback/certificate'].includes(view)
  if (!signedIn || !studentScreen || handled || new URLSearchParams(search).has('message') || push.state !== 'off') return 'none'
  if (push.permission === 'granted') return 'enable'
  if (push.permission !== 'prompt' || history.shows >= 3) return 'none'
  if (history.dismissedAt !== null && now - history.dismissedAt < 7 * 86400000) return 'none'
  return 'prompt'
}
