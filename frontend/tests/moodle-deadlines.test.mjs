import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(path, mocks = {}, globals = {}) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require: name => mocks[name] ?? require(name), ...globals })
  return exports
}
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children)]
}
const components = load('../src/ScheduleComponents.tsx')
const deadlineUI = load('../src/MoodleDeadlines.tsx', { './ScheduleComponents': components })
const item = { id: 1, title: '<Лабораторная>', kind: 'due', kind_text: 'Срок сдачи', course: 'Информатика',
  date: '2026-12-07', time: '23:59', overdue: true, url: 'https://eu.iit.csu.ru/task' }
const items = [item, { ...item, id: 2, overdue: false, url: null }]
const day = { date: item.date, weekday: 1, is_today: true, lessons: [] }
const html = (component, props) => renderToStaticMarkup(React.createElement(component, props))

test('week header counts all deadlines and opens the selected day', () => {
  let opened
  const tree = components.WeekGrid({ days: [day], slots: [], currentMinutes: 0,
    deadlinesByDate: new Map([[day.date, items]]), onDeadlinesClick: value => { opened = value } })
  const header = nodes(tree).find(node => node.props?.className?.startsWith('grid-day'))
  const mark = nodes(header).find(node => node.type === 'button')
  assert.match(renderToStaticMarkup(header), /Дедлайны · 2/)
  assert.match(mark.props.className, /overdue/)
  mark.props.onClick()
  assert.equal(opened, day.date)
  assert.doesNotMatch(html(components.WeekGrid, { days: [day], slots: [], currentMinutes: 0 }), /Дедлайны/)
})

test('day view renders a dot and the list, session errors are quiet', () => {
  assert.match(html(deadlineUI.DeadlineDot, { items }), /deadline-dot/)
  assert.equal(html(deadlineUI.DeadlineDot, { items: [] }), '')
  const block = html(deadlineUI.DeadlineDayBlock, { data: { status: 'ok', items }, date: day.date })
  assert.match(block, /Дедлайны/)
  assert.match(block, /23:59/)
  assert.match(block, /просрочено/)
  assert.match(block, /Информатика/)
  assert.equal(html(deadlineUI.DeadlineDayBlock, { data: { status: 'ok', items }, date: '2026-12-08' }), '')
  assert.match(html(deadlineUI.DeadlineDayBlock, { data: { status: 'session_expired', items: [] }, date: day.date }),
    /Дедлайны Moodle не загрузились — войдите заново/)
  assert.equal(html(deadlineUI.DeadlineDayBlock, { data: { status: 'unavailable', items }, date: day.date }), '')
  assert.equal(html(deadlineUI.DeadlineDayBlock, { date: day.date }), '')
})

test('list escapes text and only provides a link when url is present', () => {
  const output = html(deadlineUI.DeadlineItems, { items })
  assert.match(output, /&lt;Лабораторная&gt;/)
  assert.match(output, /Срок сдачи/)
  assert.equal((output.match(/Открыть в Moodle/g) ?? []).length, 1)
  assert.match(output, /target="_blank" rel="noopener noreferrer"/)
})

test('dialog closes by Escape and close button, traps focus and restores it', () => {
  const effects = []
  const focused = []
  const previous = { focus() { focused.push('previous') } }
  const document = { activeElement: previous, body: { style: { overflow: 'auto' } } }
  const ui = load('../src/MoodleDeadlines.tsx', {
    './ScheduleComponents': components,
    'react-dom': { createPortal: node => node },
    react: { ...React, useEffect: fn => effects.push(fn), useRef: () => ({ current: { focus() { focused.push('close') } } }) },
  }, { document })
  let closed = 0
  const tree = ui.DeadlineDialog({ date: day.date, items, onClose: () => { closed++ } })
  const dialog = nodes(tree).find(node => node.props?.role === 'dialog')
  assert.equal(dialog.props['aria-modal'], 'true')
  assert.match(renderToStaticMarkup(tree), /Дедлайны/)
  const cleanup = effects[0]()
  assert.equal(document.body.style.overflow, 'hidden')
  nodes(dialog).find(node => node.props?.['aria-label'] === 'Закрыть').props.onClick()
  dialog.props.onKeyDown({ key: 'Escape' })
  assert.equal(closed, 2)
  const first = { focus() { focused.push('first') } }, last = { focus() { focused.push('last') } }
  document.activeElement = last
  dialog.props.onKeyDown({ key: 'Tab', shiftKey: false, preventDefault() {},
    currentTarget: { querySelectorAll: () => [first, last] } })
  assert.equal(focused.at(-1), 'first')
  cleanup()
  assert.equal(document.body.style.overflow, 'auto')
  assert.equal(focused.at(-1), 'previous')
})

test('student week opens and closes deadline dialog from the header', () => {
  const values = []
  let cursor = 0
  const hooks = { ...React, useId: () => 'slider', useRef: value => ({ current: value }), useLayoutEffect() {},
    useState(initial) {
      const i = cursor++
      if (!(i in values)) values[i] = typeof initial === 'function' ? initial() : initial
      return [values[i], value => { values[i] = value }]
    } }
  const { StudentWeekGrid } = load('../src/StudentWeekGrid.tsx', {
    react: hooks, './ScheduleComponents': components, './ContextHelp': { ContextHelp: () => null },
    './api/cache': { readCache() {} }, './MoodleDeadlines': deadlineUI,
  })
  const props = { days: [day], slots: [], currentMinutes: 0, deadlinesByDate: new Map([[day.date, items]]) }
  const render = () => { cursor = 0; return StudentWeekGrid(props) }
  let tree = render()
  const grid = nodes(tree).find(node => node.type === components.WeekGrid)
  grid.props.onDeadlinesClick(day.date)
  tree = render()
  let dialog = nodes(tree).find(node => node.type === deadlineUI.DeadlineDialog)
  assert.equal(dialog.props.date, day.date)
  assert.equal(dialog.props.items, items)
  dialog.props.onClose()
  assert.equal(nodes(render()).some(node => node.type === deadlineUI.DeadlineDialog), false)
})

test('query requires student and range; keys, freshness, focus and credentials match the API', async () => {
  let session = null, options, call
  const { useDeadlines } = load('../src/api/queries.ts', {
    '@tanstack/react-query': { useQuery: value => { options = value; return {} } },
    './client': { api: { deadlines(...args) { call = args; return { status: 'ok', items: [] } } } },
    './student': { useStudentSession: () => session, asStudent: fn => fn('student-token') }, './cache': {},
  })
  useDeadlines(true, day.date, day.date)
  assert.equal(options.enabled, false)
  session = { profile: { id: 42 } }
  useDeadlines(true)
  assert.equal(options.enabled, false)
  useDeadlines(false, day.date, day.date)
  assert.equal(options.enabled, false)
  useDeadlines(true, day.date, day.date)
  assert.equal(options.enabled, true)
  assert.equal(JSON.stringify(options.queryKey), JSON.stringify(['deadlines', 42, day.date, day.date]))
  assert.equal(options.staleTime, 300000)
  assert.equal(options.refetchOnWindowFocus, true)
  await options.queryFn()
  assert.deepEqual(call, ['student-token', day.date, day.date])
})
