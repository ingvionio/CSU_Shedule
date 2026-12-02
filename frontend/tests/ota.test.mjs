import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { setImmediate } from 'node:timers/promises'
import { test } from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'

const version = '0.0.0+' + 'a'.repeat(24)

function load(file, context, modules) {
  const exports = {}
  const source = readFileSync(new URL(file, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  })
  vm.runInNewContext(outputText, { exports, require: (name) => modules[name], ...context })
  return exports
}

test('Android verifies the download before staging it and keeps activation out of foreground checks', async () => {
  const calls = []
  let onState
  let url = `https://iit-app.ru/api/v1/android-ota/bundles/${version}.zip`
  let invalid = true
  const stage = {
    isEnabled: async () => ({ enabled: true }),
    keepPending: async (target) => calls.push(['target', target.version]),
    stage: async (bundle) => calls.push(['stage', bundle.id]),
  }
  const updater = {
    notifyAppReady: async () => calls.push(['ready']),
    getLatest: async () => url ? { url, version, checksum: 'signed', sessionKey: 'key' } : { version: 'builtin' },
    current: async () => ({ bundle: { id: 'existing', version: 'previous' } }),
    list: async () => ({ bundles: [] }),
    download: async () => {
      calls.push(['download'])
      if (invalid) throw new Error('Bad signature')
      return { id: 'downloaded' }
    },
  }
  const ota = load('../src/api/native-ota.ts', {}, {
    '@capacitor/app': { App: { addListener: async (_name, listener) => { onState = listener } } },
    '@capacitor/core': { Capacitor: { getPlatform: () => 'android', isPluginAvailable: () => true }, registerPlugin: () => stage },
    '@capgo/capacitor-updater': { CapacitorUpdater: updater },
  })
  await ota.confirmNativeLaunch()
  await setImmediate()
  assert.deepEqual(calls, [['ready'], ['target', version], ['download']])
  invalid = false
  onState({ isActive: false })
  await setImmediate()
  assert.equal(calls.length, 3)
  onState({ isActive: true })
  await setImmediate()
  assert.deepEqual(calls.slice(3), [['target', version], ['download'], ['stage', 'downloaded']])
  url = undefined
  onState({ isActive: true })
  await setImmediate()
  assert.deepEqual(calls.slice(-2), [['target', 'builtin'], ['stage', 'builtin']])
})

test('the first successful launch is saved offline and sent with its original version and time', async () => {
  const cache = new Map()
  const events = new Map()
  const sent = []
  const navigator = { onLine: false }
  const loadTracker = (build) => load('../src/api/version-launch.ts', {
    navigator, setTimeout, clearTimeout,
    window: { addEventListener: (name, callback) => events.set(name, callback) },
    document: { addEventListener: () => {} },
  }, {
    './analytics': { APP_VERSION: build, clientPlatform: () => 'apk' },
    './cache': {
      feedbackToken: () => 'device-0001', readCache: (key) => cache.get(key), writeCache: (key, value) => cache.set(key, value),
      readStudentSession: () => ({ profile: { id: 1 } }),
    },
    './student': { asStudent: async (call) => call('token') },
    './client': { api: { reportVersionLaunch: async (_token, body) => sent.push(body) }, ApiError: class extends Error {} },
  })
  const tracker = loadTracker(version)
  tracker.observeVersionForStudent(1)
  assert.equal(cache.size, 0)
  tracker.markVersionReady()
  tracker.observeVersionForStudent(1)
  tracker.observeVersionForStudent(1)
  const startedAt = cache.get('version-launches:1')[0].startedAt
  assert.equal(cache.get('version-launches:1').length, 1)
  assert.equal(sent.length, 0)

  const nextVersion = '0.0.0+' + 'b'.repeat(24)
  const next = loadTracker(nextVersion)
  next.markVersionReady()
  next.observeVersionForStudent(1)
  navigator.onLine = true
  events.get('online')()
  await setImmediate()
  assert.deepEqual(sent.map((item) => item.app_version), [version, nextVersion])
  assert.equal(sent[0].events[0].started_at, startedAt)
  assert.equal(cache.get('version-launches:1').length, 0)
})
