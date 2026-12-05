import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const exports = {}
const source = readFileSync(new URL('../src/api/push-prompt.ts', import.meta.url), 'utf8')
vm.runInNewContext(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText, { exports, URLSearchParams })
const { pushLaunchAction, recordPushPrompt, dismissPushPrompt, normalizePushPrompt } = exports
const now = Date.UTC(2026, 11, 5)
const day = 86400000
const decide = (push, history = { shows: 0, dismissedAt: null }, extra = {}) => pushLaunchAction({
  push, history, now, signedIn: true, view: 'day', search: '', handled: false, ...extra,
})

test('all push states and permissions select the launch action', () => {
  for (const state of ['checking', 'on', 'denied', 'unsupported', 'unconfigured', 'ios-install']) {
    assert.equal(decide({ state, permission: null }), 'none')
  }
  assert.equal(decide({ state: 'off', permission: 'prompt' }), 'prompt')
  assert.equal(decide({ state: 'off', permission: 'granted' }), 'enable')
})

test('device limit and seven-day cooldown apply only to prompting', () => {
  for (const shows of [0, 1, 2, 3]) {
    for (const days of [null, 0, 6, 7]) {
      const history = { shows, dismissedAt: days === null ? null : now - days * day }
      assert.equal(decide({ state: 'off', permission: 'prompt' }, history),
        shows < 3 && (days === null || days >= 7) ? 'prompt' : 'none')
      assert.equal(decide({ state: 'on', permission: 'granted' }, history), 'none')
      assert.equal(decide({ state: 'off', permission: 'granted' }, history), 'enable')
    }
  }
})

test('session, screens, push links and a handled launch suppress the action', () => {
  const push = { state: 'off', permission: 'prompt' }
  for (const view of ['landing', 'login', 'help', 'map', 'admin', 'admin/messages']) {
    assert.equal(decide(push, undefined, { view }), 'none')
  }
  for (const view of ['day', 'week', 'group', 'session', 'messages', 'feedback', 'feedback/certificate']) {
    assert.equal(decide(push, undefined, { view }), 'prompt')
  }
  for (const extra of [{ signedIn: false }, { handled: true }, { search: '?message=12' }, { search: '?message=' }]) {
    assert.equal(decide(push, undefined, extra), 'none')
  }
})

test('show and dismissal update independent fields without mutating the device history', () => {
  const original = { shows: 1, dismissedAt: now - 7 * day }
  const shown = recordPushPrompt(original)
  assert.equal(shown.shows, 2)
  assert.equal(shown.dismissedAt, original.dismissedAt)
  const dismissed = dismissPushPrompt(shown, now)
  assert.equal(dismissed.shows, 2)
  assert.equal(dismissed.dismissedAt, now)
  assert.equal(original.shows, 1)
  assert.equal(normalizePushPrompt(null).shows, 0)
  assert.equal(normalizePushPrompt({ shows: 'bad', dismissedAt: 'bad' }).shows, 0)
})
