import { modalFixture } from './modal-fixture.mjs'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(path, mocks, globals = {}) {
  const exports = {}
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  vm.runInNewContext(ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText, { exports, require: name => mocks[name] ?? (name.endsWith('/Modal') ? modalFixture : require(name)), ...globals })
  return exports
}

test('web detection distinguishes permission and subscription; permission request precedes config awaits', async () => {
  const calls = []
  const cache = new Map()
  const notification = { permission: 'default', requestPermission() {
    calls.push('permission'); notification.permission = 'granted'; return Promise.resolve('granted')
  } }
  let subscription = null
  const manager = { getSubscription: async () => subscription, subscribe: async () => {
    subscription = { endpoint: 'endpoint', toJSON: () => ({ keys: { p256dh: 'key', auth: 'auth' } }) }
    return subscription
  } }
  const hooks = { useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useCallback: fn => fn, useEffect() {} }
  const push = load('../src/api/push.ts', {
    react: hooks, '@capacitor/core': { Capacitor: { isNativePlatform: () => false } },
    './native-push': { nativePushError: () => '' },
    './client': { api: { pushConfig: async () => { calls.push('config'); return { public_key: 'AQ' } }, subscribePush: async () => ({ id: 1 }) } },
    './cache': { readCache: key => cache.get(key) ?? null, writeCache: (key, value) => cache.set(key, value) },
    './student': { asStudent: fn => fn('jwt') },
  }, {
    navigator: { userAgent: 'Chrome', serviceWorker: { ready: Promise.resolve({ pushManager: manager }) } },
    window: { PushManager: {}, Notification: notification, dispatchEvent() {}, matchMedia: () => ({ matches: false }) },
    Notification: notification, Event: class {}, atob: value => Buffer.from(value, 'base64').toString('binary'),
  })
  assert.equal((await push.detect()).permission, 'prompt')
  calls.length = 0
  const pending = push.usePush().enable()
  assert.deepEqual(calls, ['permission'])
  assert.equal(await pending, true)
  assert.equal((await push.detect()).state, 'on')
  cache.clear()
  assert.equal((await push.detect()).permission, 'granted')
  calls.length = 0
  assert.equal(await push.usePush().enableSilently(), true)
  assert.equal(calls.includes('permission'), false)
  notification.permission = 'denied'
  assert.equal((await push.detect()).state, 'denied')
})

function launchHarness() {
  let cursor = 0
  const values = [], effects = [], cache = new Map()
  const hooks = {
    useState(initial) {
      const i = cursor++
      if (!(i in values)) values[i] = initial
      return [values[i], next => { values[i] = next }]
    },
    useRef(initial) {
      const i = cursor++
      if (!(i in values)) values[i] = { current: initial }
      return values[i]
    },
    useEffect(effect) { effects.push(effect) },
  }
  const logic = load('../src/api/push-prompt.ts', {}, { URLSearchParams })
  const push = { state: 'off', permission: 'prompt', busy: false, error: '', enable: async () => false }
  const { PushLaunchPrompt } = load('../src/PushLaunchPrompt.tsx', {
    react: hooks, './api/push': { usePush: () => push }, './api/push-prompt': logic,
    './api/cache': { readCache: key => cache.get(key), writeCache: (key, value) => { cache.set(key, value); return value } },
  })
  let props = { signedIn: true, view: 'day', pushLaunch: false }
  return {
    cache, push,
    render(changes = {}) { props = { ...props, ...changes }; cursor = 0; return PushLaunchPrompt(props) },
    flush() { for (const effect of effects.splice(0)) effect() },
  }
}

test('launch counts once, retains dialog on enable error and saves dismissal across navigation and logout', async () => {
  const h = launchHarness()
  assert.equal(h.render(), null)
  h.flush()
  const dialog = h.render()
  assert.ok(dialog)
  h.flush()
  assert.equal(h.cache.get('push-prompt').shows, 1)
  await dialog.props.onAllow()
  assert.ok(h.render())
  dialog.props.onDismiss()
  assert.equal(h.render(), null)
  h.flush()
  h.render({ view: 'messages' }); h.flush()
  h.render({ signedIn: false }); h.flush()
  assert.equal(h.render({ signedIn: true }), null)
  h.flush()
  assert.equal(h.cache.get('push-prompt').shows, 1)
  assert.equal(typeof h.cache.get('push-prompt').dismissedAt, 'number')
})

test('successful enable closes dialog; push launch suppresses it after navigation', async () => {
  const h = launchHarness()
  h.render(); h.flush()
  h.push.enable = async () => true
  await h.render().props.onAllow()
  assert.equal(h.render(), null)
  const fromPush = launchHarness()
  fromPush.render({ pushLaunch: true }); fromPush.flush()
  assert.equal(fromPush.render({ pushLaunch: false, view: 'messages' }), null)
  fromPush.flush()
  assert.equal(fromPush.cache.size, 0)
})

test('granted permission silently enables once per launch without counting a prompt', () => {
  const h = launchHarness()
  h.push.permission = 'granted'
  let enabled = 0
  h.push.enableSilently = async () => { enabled++ }
  h.render(); h.flush()
  assert.equal(h.render(), null)
  h.flush()
  assert.equal(enabled, 1)
  assert.equal(h.cache.size, 0)
})
