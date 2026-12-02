import { App as NativeApp } from '@capacitor/app'
import { Capacitor, registerPlugin } from '@capacitor/core'
import { CapacitorUpdater } from '@capgo/capacitor-updater'

const OTA_ORIGIN = 'https://iit-app.ru'
const ColdStartOta = registerPlugin<{
  isEnabled(): Promise<{ enabled: boolean }>
  keepPending(options: { version: string }): Promise<void>
  stage(options: { id: string }): Promise<void>
}>('ColdStartOta')
let watching = false
let checking = false

async function checkForUpdate() {
  if (checking) return
  checking = true
  try {
    const latest = await CapacitorUpdater.getLatest()
    if (latest.kind || latest.error) return
    const current = (await CapacitorUpdater.current()).bundle
    if (latest.version === 'builtin') {
      await ColdStartOta.keepPending({ version: 'builtin' })
      if (current.id !== 'builtin') await ColdStartOta.stage({ id: 'builtin' })
      return
    }

    if (!/^0\.0\.0\+[0-9a-f]{24}$/.test(latest.version) || !latest.checksum || !latest.sessionKey ||
      latest.url !== `${OTA_ORIGIN}/api/v1/android-ota/bundles/${latest.version}.zip`) return
    await ColdStartOta.keepPending({ version: latest.version })
    if (current.version === latest.version) return
    const { bundles } = await CapacitorUpdater.list()
    const saved = bundles.find((bundle) => bundle.version === latest.version)
    if (saved?.status === 'error') return
    const candidate = saved?.status === 'pending' || saved?.status === 'success' ? saved : await CapacitorUpdater.download({
      version: latest.version, url: latest.url, checksum: latest.checksum, sessionKey: latest.sessionKey,
    })
    await ColdStartOta.stage({ id: candidate.id })
  } catch {
    // При сбое текущая версия продолжает работать.
  } finally {
    checking = false
  }
}

export async function confirmNativeLaunch(): Promise<void> {
  if (Capacitor.getPlatform() !== 'android' || !Capacitor.isPluginAvailable('ColdStartOta')) return
  await CapacitorUpdater.notifyAppReady()
  void watchUpdates().catch(() => undefined)
}

async function watchUpdates(): Promise<void> {
  if (!watching && (await ColdStartOta.isEnabled()).enabled) {
    watching = true
    await NativeApp.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void checkForUpdate()
    })
    void checkForUpdate()
  }
}
