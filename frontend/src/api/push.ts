/**
 * Подписка этого устройства на push-уведомления о сообщениях.
 *
 * Push — только сигнал «пришло новое»: сообщения всё равно лежат в инбоксе.
 * Android APK использует FCM. Web Push работает по HTTPS (или localhost).
 * На iPhone — только если приложение
 * добавлено на экран «Домой» (iOS 16.4+).
 */

import { useCallback, useEffect, useState } from 'react'
import { Capacitor } from '@capacitor/core'

import { detectNativePush, disableNativePush, enableNativePush, nativePushError } from './native-push'

import { api } from './client'
import { readCache, removeCache, writeCache } from './cache'
import { asStudent } from './student'

export type PushState =
  | 'checking'
  /** Браузер не умеет push. */
  | 'unsupported'
  /** iPhone/iPad в Safari: сначала «На экран Домой». */
  | 'ios-install'
  /** На сервере не настроена платформа уведомлений. */
  | 'unconfigured'
  | 'denied'
  | 'off'
  | 'on'

export type PushDetection = { state: PushState; permission: 'prompt' | 'granted' | null }

const SUBSCRIPTION_KEY = 'push-subscription-id'

const isIos = () => /iPad|iPhone|iPod/.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches
  || (navigator as Navigator & { standalone?: boolean }).standalone === true
const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window

/** VAPID-ключ приходит строкой base64url, браузеру нужен массив байт. */
function keyBytes(base64: string): Uint8Array {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/')
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0))
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await navigator.serviceWorker.ready
  return registration.pushManager.getSubscription()
}

export async function detect(): Promise<PushDetection> {
  if (Capacitor.isNativePlatform()) return detectNativePush()
  if (isIos() && !isStandalone()) return { state: 'ios-install', permission: null }
  if (!supported()) return { state: 'unsupported', permission: null }
  const { public_key } = await api.pushConfig()
  if (!public_key) return { state: 'unconfigured', permission: null }
  if (Notification.permission === 'denied') return { state: 'denied', permission: null }
  const subscription = await currentSubscription()
  return {
    state: subscription && readCache<number>(SUBSCRIPTION_KEY) !== null ? 'on' : 'off',
    permission: Notification.permission === 'granted' ? 'granted' : 'prompt',
  }
}

async function enable(): Promise<void> {
  if (Capacitor.isNativePlatform()) return enableNativePush()
  // Запрашиваем до первого await, пока действует жест пользователя в Safari.
  if (Notification.permission !== 'granted' && await Notification.requestPermission() !== 'granted') {
    throw new Error('Уведомления запрещены в настройках браузера')
  }
  const { public_key } = await api.pushConfig()
  if (!public_key) throw new Error('Уведомления на сервере пока не настроены')

  const registration = await navigator.serviceWorker.ready
  const subscription = await registration.pushManager.getSubscription()
    ?? await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(public_key) })
  const json = subscription.toJSON()
  const saved = await asStudent((token) => api.subscribePush(token, {
    endpoint: subscription.endpoint,
    keys: { p256dh: json.keys?.p256dh ?? '', auth: json.keys?.auth ?? '' },
  }))
  writeCache(SUBSCRIPTION_KEY, saved.id)
}

async function disable(): Promise<void> {
  if (Capacitor.isNativePlatform()) return disableNativePush()
  const id = readCache<number>(SUBSCRIPTION_KEY)
  if (id !== null) await asStudent((token) => api.unsubscribePush(token, id)).catch(() => undefined)
  removeCache(SUBSCRIPTION_KEY)
  await (await currentSubscription())?.unsubscribe()
}

export function usePush(active = true) {
  const [detection, setDetection] = useState<PushDetection>({ state: 'checking', permission: null })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(nativePushError)

  const refresh = useCallback(() => {
    if (active) detect().then(setDetection).catch(() => setDetection({ state: 'unsupported', permission: null }))
  }, [active])

  useEffect(refresh, [refresh])
  useEffect(() => {
    const handle = (event: Event) => {
      setError((event as CustomEvent<string>).detail)
      refresh()
    }
    window.addEventListener('push-error', handle)
    window.addEventListener('push-state-changed', refresh)
    return () => {
      window.removeEventListener('push-error', handle)
      window.removeEventListener('push-state-changed', refresh)
    }
  }, [refresh])

  const run = (action: () => Promise<void>, silent = false) => async () => {
    setBusy(true)
    setError('')
    try {
      await action()
      return true
    } catch (reason) {
      if (silent) console.warn('Не удалось автоматически подключить уведомления', reason)
      else setError((reason as Error).message)
      return false
    } finally {
      setBusy(false)
      window.dispatchEvent(new Event('push-state-changed'))
    }
  }

  return { ...detection, busy, error, enable: run(enable), enableSilently: run(enable, true), disable: run(disable) }
}
