import { APP_VERSION, clientPlatform, type Platform } from './analytics'
import { feedbackToken, readCache, readStudentSession, writeCache } from './cache'
import { api, ApiError } from './client'
import { asStudent } from './student'

type Launch = { version: string; platform: Platform; startedAt: string }

const reported = new Set<number>()
let launch: Launch | undefined
let sending = false
let retry: ReturnType<typeof setTimeout> | undefined

function storageKey(userId: number) {
  return `version-launches:${userId}`
}

async function sendPending() {
  const userId = readStudentSession()?.profile.id
  if (sending || userId === undefined || navigator.onLine === false) return
  if (retry !== undefined) clearTimeout(retry)
  retry = undefined
  sending = true
  const key = storageKey(userId)
  try {
    for (const item of readCache<Launch[]>(key) ?? []) {
      try {
        await asStudent((token) => {
          if (readStudentSession()?.profile.id !== userId) throw new Error('Сменился пользователь')
          return api.reportVersionLaunch(token, {
            device_key: feedbackToken(), platform: item.platform, app_version: item.version,
            events: [{ name: 'version_launch', started_at: item.startedAt }],
          })
        })
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 422)) throw error
      }
      const current = readCache<Launch[]>(key) ?? []
      writeCache(key, current.filter((entry) => entry.startedAt !== item.startedAt ||
        entry.version !== item.version || entry.platform !== item.platform))
    }
  } catch {
    retry = setTimeout(() => void sendPending(), 30_000)
  } finally {
    sending = false
    const activeId = readStudentSession()?.profile.id
    if (activeId !== undefined && activeId !== userId) void sendPending()
  }
}

export function markVersionReady() {
  if (launch || !APP_VERSION) return
  launch = { version: APP_VERSION, platform: clientPlatform(), startedAt: new Date().toISOString() }
  window.addEventListener('online', () => void sendPending())
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void sendPending()
  })
}

export function observeVersionForStudent(userId: number | undefined) {
  if (!launch || userId === undefined || reported.has(userId)) return
  const key = storageKey(userId)
  const pending = readCache<Launch[]>(key) ?? []
  writeCache(key, [...pending, launch])
  reported.add(userId)
  void sendPending()
}
