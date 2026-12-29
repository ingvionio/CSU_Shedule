import { modalFixture, messageBodyFixture } from './modal-fixture.mjs'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function nodes(tree) {
  if (!tree || typeof tree !== 'object') return []
  if (Array.isArray(tree)) return tree.flatMap(nodes)
  return [tree, ...nodes(tree.props?.children)]
}
const text = tree => nodes(tree).flatMap(node => {
  const children = node.props?.children
  return (Array.isArray(children) ? children : [children]).filter(item => typeof item === 'string' || typeof item === 'number').join('')
}).join(' ')

function harness() {
  let cursor = 0
  const states = []
  const sent = []
  const searches = []
  const source = readFileSync(new URL('../src/pages/admin/AdminMessages.tsx', import.meta.url), 'utf8')
    + '\nexport { MessageComposer, StudentPicker, GroupPicker }'
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  const exports = {}
  vm.runInNewContext(code, { exports, require(name) {
    if (name.endsWith('/Modal')) return modalFixture
    if (name.endsWith('/MessageBody')) return messageBodyFixture
    if (name === 'react') return {
      useState(value) {
        const index = cursor++
        if (!(index in states)) states[index] = value
        return [states[index], value => { states[index] = typeof value === 'function' ? value(states[index]) : value }]
      },
      useEffect() {}, useMemo: fn => fn(),
    }
    if (name === '../../api/queries') return {
      useDirections: () => ({ data: [{ code: 'МПИ' }] }),
      useMessageMutations: () => ({ send: { mutateAsync: async value => { sent.push(value); return {} } } }),
      useStudents: (...args) => { searches.push(args); return {} },
      useGroupSearch: () => ({}),
    }
    if (name === '../../api/client') return { ApiError: class extends Error {} }
    if (name === '../../ContextHelp' || name === './helpContent') return {}
    if (name === '../../ArchiveControls') return { ArchiveAction: () => null, ArchiveResult: () => null, ArchiveToggle: () => null, useArchive: () => ({}) }
    if (name === '../messages/labels') return { IMPORTANCE_HINTS: {}, messageTitle: item => item.title, IMPORTANCE_TITLES: {},
      TARGET_TITLES: { course: 'По курсу', direction: 'Поток', students: 'Студенты' } }
    return require(name)
  } })
  return {
    render(name = 'MessageComposer', props = {}) { cursor = 0; return exports[name]({ token: 'token', groups: [], selected: [], onSent() {}, onChange() {}, ...props }) },
    sent, searches,
  }
}
const click = (tree, label) => nodes(tree).find(node => node.type === 'button' && node.props.children === label).props.onClick()

test('форма отправляет оба списка, разрешает только магистров и проверяет пустой выбор', async () => {
  const h = harness()
  let tree = h.render()
  for (const node of nodes(tree).filter(node => node.type === 'input' || node.type === 'textarea')) {
    node.props.onChange({ target: { value: 'Текст' } })
  }
  click(tree, 'По курсу')
  tree = h.render()
  assert.match(text(tree), /Бакалавриат/)
  assert.match(text(tree), /Магистратура/)
  await tree.props.onSubmit({ preventDefault() {} })
  assert.equal(h.sent.length, 0)
  const courseButtons = nodes(tree).filter(node => node.type === 'button' && node.props.children === 1)
  assert.equal(courseButtons.length, 2)
  courseButtons[1].props.onClick()
  tree = h.render()
  await tree.props.onSubmit({ preventDefault() {} })
  assert.equal(JSON.stringify(h.sent[0].target), JSON.stringify({ type: 'course', courses: [], master_courses: [1] }))
  nodes(tree).find(node => node.type === 'button' && node.props.children === 1).props.onClick()
  tree = h.render()
  await tree.props.onSubmit({ preventDefault() {} })
  assert.equal(JSON.stringify(h.sent[1].target), JSON.stringify({ type: 'course', courses: [1], master_courses: [1] }))
  click(tree, 'Поток')
  tree = h.render()
  assert.doesNotMatch(text(tree), /Магистратура/)
  assert.equal(nodes(tree).filter(node => node.type === 'button' && node.props.children === 1).length, 1)
  click(tree, 'МПИ')
  tree = h.render()
  await tree.props.onSubmit({ preventDefault() {} })
  assert.equal(JSON.stringify(h.sent[2].target), JSON.stringify({ type: 'direction', directions: ['МПИ'], courses: [1] }))
})

test('фильтр студентов передаёт курс и уровень, сброс убирает оба', () => {
  const h = harness()
  let tree = h.render('StudentPicker')
  const select = nodes(tree).find(node => node.type === 'select')
  const options = nodes(select).filter(node => node.type === 'option' && node.props.value)
  assert.equal(options.length, 6)
  for (const option of options) {
    select.props.onChange({ target: { value: option.props.value } })
    tree = h.render('StudentPicker')
    const [, params, enabled] = h.searches.at(-1)
    const isMaster = text(option).includes('Магистратура')
    assert.equal(params.level, isMaster ? 'master' : 'bachelor')
    assert.equal(params.course, Number(text(option).match(/\d/)[0]))
    assert.equal(enabled, true)
  }
  nodes(tree).find(node => node.type === 'select').props.onChange({ target: { value: '' } })
  h.render('StudentPicker')
  assert.equal(h.searches.at(-1)[1].level, undefined)
  assert.equal(h.searches.at(-1)[1].course, undefined)
})

test('клиент кодирует level в запрос списка студентов', async () => {
  const source = readFileSync(new URL('../src/api/client.ts', import.meta.url), 'utf8')
    .replaceAll('import.meta.env', '({})')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const exports = {}
  let url
  vm.runInNewContext(code, { exports, URLSearchParams, FormData, require: () => ({ clientPlatform: () => 'web' }),
    fetch: async value => { url = value; return { ok: true, json: async () => [] } },
  })
  await exports.api.students('token', { course: 1, level: 'master' })
  assert.equal(url, '/api/v1/admin/messages/students?course=1&level=master')
  await exports.api.students('token', {})
  assert.equal(url, '/api/v1/admin/messages/students?')
})

test('выбор групп: магистры отдельным блоком от бакалавров того же курса', () => {
  const groups = [
    { id: 1, name: 'ИТ1-ПИб-11', course: 1, level: 'bachelor' },
    { id: 2, name: 'ИТ1-ПИм-11', course: 1, level: 'master' },
    { id: 3, name: 'ПИ 201', course: 2, level: 'bachelor' },
  ]
  const tree = harness().render('GroupPicker', { groups })
  const sets = nodes(tree).filter(node => node.type === 'fieldset').map(node => text(node).trim())
  assert.equal(sets.length, 3)
  assert.match(sets[0], /^1 курс.*ИТ1-ПИб-11/)
  assert.doesNotMatch(sets[0], /ПИм/)
  assert.match(sets[1], /^2 курс.*ПИ 201/)
  assert.match(sets[2], /^Магистратура, 1 курс.*ИТ1-ПИм-11/)
})
