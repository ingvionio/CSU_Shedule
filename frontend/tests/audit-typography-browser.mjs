import assert from 'node:assert/strict'
import { access, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const playwright = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium'
const browser = await playwright[engine].launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
const origin = process.env.SMOKE_ORIGIN ?? 'http://127.0.0.1:4187'
const baseline = process.env.AUDIT_BASELINE
const output = process.env.AUDIT_GALLERY
const date = new Date('2026-11-09T08:00:00Z')
const navigate = async (page, url) => {
  try { await page.goto(url) } catch (error) {
    if (!/ERR_CONNECTION_REFUSED|ERR_CONNECTION_RESET/.test(error.message)) throw error
    await page.goto(url)
  }
}
const student = (page, path) => navigate(page, `${page.auditOrigin}/#/${path}`)
const button = (page, name) => page.getByRole('button', { name, exact: true })
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const visible = (locator) => locator.waitFor({ state: 'visible' })
const dialog = (page) => page.locator('dialog[open], [role="dialog"]:visible').last()
const note = (page) => page.getByRole('button', { name: 'Открыть мою заметку к паре' }).first()
const testMessage = 'Тестовое важное сообщение'

async function signIn(page, role) {
  if (role === 'student') {
    await student(page, 'login')
    await visible(page.locator('#moodle-username').or(page.locator('.date-cell').first()))
    if (await page.locator('#moodle-username').count()) {
      await page.locator('#moodle-username').fill('fixture')
      await page.locator('#moodle-password').fill('fixture')
      await page.locator('form button[type=submit]').click()
    }
    await page.waitForURL(/#\/(day|week)/)
    await visible(page.locator('.date-cell').first())
    return
  }
  const product = role === 'product'
  await page.goto(`${page.auditOrigin}/${product ? 'statistic/' : '#/admin'}`)
  const selector = product ? '.pl-login-card' : '.admin-login'
  await visible(page.locator(selector).or(product ? page.locator('.pl-chart').first() : heading(page, 'Расписание')))
  if (await page.locator(selector).count()) {
    await page.getByLabel('Логин', { exact: true }).fill('admin')
    await page.getByLabel('Пароль', { exact: true }).fill('fixture')
    await button(page.locator(selector), 'Войти').click()
  }
  await visible(product ? page.locator('.pl-chart').first() : heading(page, 'Расписание'))
}

async function openNote(page) {
  await student(page, 'day')
  if (await note(page).count()) await note(page).click()
  else await page.locator('.lesson-card').first().click()
}

async function openMessage(page, id) {
  await navigate(page, `${page.auditOrigin}/?message=${id}`)
  await visible(dialog(page))
}

async function openAdminMessage(page) {
  await student(page, 'admin/messages')
  await page.getByText(testMessage, { exact: true }).first().click()
  await visible(heading(dialog(page), testMessage))
}

async function openAdminLesson(page, index = 0) {
  await student(page, 'admin/schedule')
  await page.locator('.grid-lesson-selectable').nth(index).click()
}

async function openExam(page) {
  await student(page, 'admin/exams')
  await button(page, 'Изменить: Дискретная математика').click()
}

async function openFeedback(page, certificate = false) {
  await student(page, `admin/feedback${certificate ? '/certificates' : ''}`)
  await page.getByText(certificate ? 'Для учебной практики' : 'К кому обратиться по поводу практики?', { exact: true }).first().click()
}

const cases = [
  ['note', 'Занятие, домашние задания и личная заметка', 'Расписание → занятие или превью заметки', 'student', openNote],
  ['note-delete', 'Удаление личной заметки', 'Расписание → занятие → Удалить заметку', 'student', async (page) => {
    await openNote(page)
    await button(dialog(page), 'Удалить заметку').click()
  }],
  ['deadlines', 'Дедлайны Moodle', 'Расписание → На неделю → индикатор дедлайнов в заголовке даты', 'student', async (page) => {
    await student(page, 'day')
    await button(page, 'На неделю').click()
    await page.getByRole('button', { name: /Дедлайны/ }).first().click()
  }],
  ['message', 'Просмотр важного сообщения', 'Сообщения → Тестовое важное сообщение', 'student', (page) => openMessage(page, 12)],
  ['update-one', 'Уведомление об одной паре', 'Сообщения → Изменение расписания · одна пара', 'student', (page) => openMessage(page, 13)],
  ['update-many', 'Уведомление о нескольких парах', 'Сообщения → Изменение расписания · несколько пар', 'student', (page) => openMessage(page, 14)],
  ['long', 'Длинное сообщение об обновлении приложения', 'Сообщения → Обновление приложения', 'student', (page) => openMessage(page, 15)],
  ['long-normal', 'Длинное сообщение методиста', 'Сообщения → Памятка перед учебной практикой', 'student', (page) => openMessage(page, 18)],
  ['legacy', 'Старое уведомление', 'Сообщения → Старое уведомление', 'student', (page) => openMessage(page, 16)],
  ['unknown', 'Неизвестный формат уведомления', 'Сообщения → Уведомление нового типа', 'student', (page) => openMessage(page, 17)],
  ['feedback-form', 'Форма обращения', 'Обращения → Написать', 'student', async (page) => {
    await student(page, 'feedback')
    await visible(page.locator('.feedback-form'))
  }, 'screen'],
  ['feedback-history', 'Ответ, вложение и архив обращения', 'Обращения → Мои обращения', 'student', async (page) => {
    await student(page, 'feedback')
    await page.getByRole('button', { name: /^Мои обращения/ }).click()
    await visible(page.getByText('Справка готова.', { exact: true }))
  }, 'screen'],
  ['certificate-form', 'Форма заказа справки', 'Обращения → Заказать справку', 'student', async (page) => {
    await student(page, 'feedback/certificate')
    await visible(heading(page, 'Заказать справку'))
  }, 'screen'],
  ['update-app', 'Инструкция по обновлению Android', 'Главная → Уже установлено приложение?', 'public', async (page) => {
    await page.goto(`${page.auditOrigin}/#android-update`)
    await page.locator('#android-update').scrollIntoViewIfNeeded()
  }, 'screen'],
  ['push', 'Запрос разрешения на уведомления', 'Первый вход студента при доступном Web Push', 'push', async (page) => {
    await page.route('**/api/v1/push/config', (route) => route.fulfill({ json: { public_key: 'fixture', fcm: false } }))
    await signIn(page, 'student')
    await visible(heading(dialog(page), 'Включить уведомления?'))
  }],
  ['lesson-edit', 'Выбор действия для пары', 'Методист → Расписание → занятие', 'admin', openAdminLesson],
  ['lesson-add', 'Добавление пары', 'Методист → Расписание → свободная ячейка', 'admin', async (page) => {
    await student(page, 'admin/schedule')
    await page.locator('.grid-slot-empty').first().click()
  }],
  ...[['lesson-replace', 'Замена аудитории и преподавателя', 'Заменить аудиторию, преподавателя…'],
    ['lesson-cancel', 'Отмена пары', 'Отменить пару'], ['lesson-move', 'Перенос пары', 'Перенести пару']].map(([id, title, action]) =>
    [id, title, `Методист → Расписание → занятие → ${action}`, 'admin', async (page) => {
      await openAdminLesson(page)
      await button(dialog(page), action).click()
    }]),
  ['lesson-revert', 'Отмена изменения пары', 'Методист → Расписание → изменённая пара → Отменить изменение', 'admin', async (page) => {
    await openAdminLesson(page, 1)
    await button(dialog(page), 'Отменить изменение').click()
  }, 'native'],
  ['exam-add', 'Добавление события сессии', 'Методист → Сессия → Добавить событие', 'admin', async (page) => {
    await student(page, 'admin/exams')
    await button(page, 'Добавить событие').click()
  }],
  ['exam-edit', 'Изменение, отмена и восстановление события', 'Методист → Сессия → Изменить событие', 'admin', openExam],
  ['exam-delete', 'Удаление события сессии', 'Методист → Сессия → Изменить → Удалить', 'admin', async (page) => {
    await openExam(page)
    await button(dialog(page), 'Удалить').click()
  }, 'native'],
  ['import', 'Подтверждение замены расписания семестра', 'Методист → Импорт расписания → Бакалавры → Проверить → Загрузить', 'admin', async (page) => {
    await student(page, 'admin/imports')
    await button(page, 'Бакалавры — семестр').click()
    await page.locator('input[type=file]').setInputFiles({ name: 'Синтетическое расписание.xlsx', mimeType: 'application/octet-stream', buffer: Buffer.from('fixture') })
    await button(page, 'Проверить').click()
    await button(page, 'Загрузить').click()
  }, 'native'],
  ['editor', 'Отзыв прав редактора заданий', 'Методист → Редакторы домашки → Отозвать права', 'admin', async (page) => {
    await student(page, 'admin/homework')
    await page.getByRole('button', { name: /^Отозвать права:/ }).click()
  }, 'native'],
  ['admin-feedback', 'Карточка обращения, ответ и вложения', 'Методист → Обращения студентов → карточка', 'admin', openFeedback],
  ['admin-labels', 'Подписи полей «Статус» и «Внутренняя заметка»', 'Методист → Обращения студентов → нижняя часть карточки', 'admin', async (page) => {
    await openFeedback(page)
    const field = dialog(page).locator('label').filter({ hasText: /Внутренняя заметка|Заметка для своих/ })
    await field.scrollIntoViewIfNeeded()
    const hint = dialog(page).getByText('Заметку видят только сотрудники.', { exact: true })
    if (await hint.count()) await hint.scrollIntoViewIfNeeded()
  }],
  ['admin-certificate', 'Карточка заказа справки', 'Методист → Заказы справок → карточка', 'admin', (page) => openFeedback(page, true)],
  ['admin-message', 'Просмотр рассылки и получателей', 'Методист → История сообщений → рассылка', 'admin', openAdminMessage],
  ['admin-message-delete', 'Удаление рассылки', 'Методист → История сообщений → рассылка → Удалить сообщение', 'admin', async (page) => {
    await openAdminMessage(page)
    await button(dialog(page), 'Удалить сообщение').click()
    if (!(await page.locator('dialog[open]').count())) await button(page, 'Удалить у всех').scrollIntoViewIfNeeded()
  }],
  ['admin-compose', 'Новая рассылка', 'Методист → Новая рассылка', 'admin', async (page) => {
    await student(page, 'admin/messages/new')
    await visible(page.locator('.message-composer'))
  }, 'screen'],
  ['product', 'Выбор периода статистики', 'ЛК продукта → Обзор → кнопка периода', 'product', async (page) => {
    await page.locator('.pl-period > button').click()
  }],
]

async function assertFits(page, name) {
  const layout = await page.evaluate(() => {
    const panel = document.querySelector('dialog[open]:last-of-type .dialog-panel')
    const documentFits = document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1
    const overflow = documentFits ? [] : [...document.querySelectorAll('body *')].filter((element) => {
      const bounds = element.getBoundingClientRect()
      return bounds.width > 0 && bounds.right > document.documentElement.clientWidth + 1
        && !element.closest('.week-grid-scroll, .pl-scroll')
    }).slice(0, 12).map((element) => `${element.parentElement?.className}/${element.tagName}.${element.getAttribute('class') ?? ''} ${element.textContent?.slice(0, 40)}`)
    if (!panel) return { documentFits, overflow }
    const bounds = panel.getBoundingClientRect()
    return { documentFits, overflow, panelFits: bounds.x >= 0 && bounds.right <= innerWidth + 1 && bounds.bottom <= innerHeight + 1,
      contentFits: panel.querySelector('.dialog-content')?.scrollWidth <= panel.querySelector('.dialog-content')?.clientWidth + 1 }
  })
  assert(layout.documentFits && layout.panelFits !== false && layout.contentFits !== false, `${name} ${JSON.stringify(layout)}`)
}

async function session(base, viewport, colorScheme, role) {
  const context = await browser.newContext({ viewport, colorScheme, serviceWorkers: role === 'push' ? 'allow' : 'block' })
  await context.addInitScript(() => localStorage.setItem('csu-schedule:appearance', 'system'))
  const page = await context.newPage()
  page.auditOrigin = base
  page.setDefaultTimeout(4500)
  await page.clock.setFixedTime(date)
  if (role === 'student' || role === 'admin' || role === 'product') await signIn(page, role)
  return { page, context }
}

function escape(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char])
}

const results = new Map(cases.map(([id]) => [id, []]))
const failures = []

async function exists(path) {
  try { await access(path); return true } catch { return false }
}

async function gallery() {
  await mkdir(output, { recursive: true })
  for (const [phase, base] of [['before', baseline], ['after', origin]]) {
    if (!base) continue
    for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
      for (const theme of ['light', 'dark']) {
        const sessions = new Map()
        try {
          for (const [id, title, , role, open, kind] of cases) {
            const name = `${phase}-${viewport.width}-${theme}-${id}`
            const file = `${name}.png`
            const refreshAfter = process.env.AUDIT_REFRESH_AFTER?.split(',')
            const reuse = phase === 'before' ? kind !== 'native' && process.env.AUDIT_REUSE_BEFORE === '1'
              : refreshAfter && !refreshAfter.includes(id)
            if (reuse && await exists(join(output, file))) {
              results.get(id).push({ name, file })
              continue
            }
            let nativeText = ''
            let page
            try {
              const reusable = role !== 'push'
              if (!reusable || !sessions.has(role)) sessions.set(role, await session(base, viewport, theme, role))
              const current = sessions.get(role)
              page = current.page
              const native = async (event) => {
                nativeText = event.message()
                await event.dismiss()
              }
              page.once('dialog', native)
              try { await open(page) } finally { page.removeListener('dialog', native) }
              if (kind !== 'screen' && !(phase === 'before' && (kind === 'native' || nativeText))) await visible(dialog(page))
              await page.evaluate(() => document.fonts.ready)
              await page.screenshot({ path: join(output, file), animations: 'disabled', fullPage: false, timeout: 8000 })
              results.get(id).push({ name, file, nativeText })
              if (phase === 'after') await assertFits(page, title)
            } catch (error) {
              failures.push(`${name}: ${error.message.split('\n')[0]}`)
              results.get(id).push({ name, error: error.message.split('\n')[0] })
            } finally {
              if (page) {
                for (let count = 0; count < 2; count++) {
                  const close = dialog(page).getByRole('button', { name: 'Закрыть', exact: true })
                  if (await close.count()) await close.click({ timeout: 1000 }).catch(() => {})
                }
              }
              if (role === 'push') {
                await sessions.get(role)?.context.close()
                sessions.delete(role)
              }
            }
          }
        } finally {
          await Promise.all([...sessions.values()].map(({ context }) => context.close()))
        }
        console.log(`${phase} ${viewport.width}px ${theme}`)
      }
    }
  }
  const section = ([id, title, path, , , kind]) => `<section id="${id}"><h2>${escape(title)}</h2><p>${escape(path)} · ${kind === 'screen' ? 'экран приложения' : 'диалог'}
    · ${results.get(id).filter(({ name, file }) => name.startsWith('after-') && file).length}/4 вариантов после правок</p>
    <div class="shots">${results.get(id).map(({ name, file, error, nativeText }) => {
      const [phase, width, mode] = name.split('-')
      const caption = `${phase === 'before' ? 'До' : 'После'} · ${width} px · ${mode === 'light' ? 'светлая' : 'тёмная'}`
      return `<figure><figcaption>${caption}</figcaption>${file
        ? `<a href="${file}"><img loading="lazy" src="${file}" alt="${escape(title)}. ${caption}"></a>`
        : `<p>Кадр отсутствует. ${escape(error)}</p>`}${nativeText ? `<p>Нативное окно браузера. На кадре видна страница под ним. Текст окна: ${escape(nativeText)}</p>` : ''}</figure>`
    }).join('')}</div></section>`
  const android = []
  for (const [file, description] of [
    ['android-update-many-light.png', 'Уведомление в Android WebView, светлая тема'],
    ['android-update-many-dark.png', 'Уведомление в Android WebView, тёмная тема'],
    ['android-note-keyboard.png', 'Видимая область WebView при открытой системной клавиатуре'],
  ]) {
    if (await exists(join(output, file))) android.push(`<figure><figcaption>${description}</figcaption>
      <a href="${file}"><img loading="lazy" src="${file}" alt="${description}"></a></figure>`)
  }
  await writeFile(join(output, 'index.html'), `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Визуальный аудит · Приложение ИИТ</title><style>
    :root{font:16px/1.5 system-ui;color-scheme:light dark}body{max-width:1600px;margin:auto;padding:20px}a{color:inherit}
    nav ul{columns:2}section{border-top:1px solid GrayText;margin-top:30px;padding-top:12px}
    .shots{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,290px),1fr));gap:16px}
    figure{margin:0;border:1px solid GrayText;border-radius:12px;padding:8px;min-width:0}img{display:block;width:100%;margin-top:8px}
    figcaption{font-weight:600}li{break-inside:avoid}@media(max-width:600px){nav ul{columns:1}}
  </style><main><h1>Визуальный аудит «Приложения ИИТ»</h1>
  <p>Скриншоты запущенных сборок с синтетическими данными. ${engine} ${browser.version()}.</p>
  <nav aria-label="Сценарии"><ul>${cases.map(([id, title]) => `<li><a href="#${id}">${escape(title)}</a></li>`).join('')}</ul></nav>
  <section><h2>Типографика</h2><p>Заголовки, основной и вспомогательный текст, подписи, поля и кнопки показаны в <a href="#admin-labels">карточке обращения</a>, <a href="#feedback-form">форме студента</a> и <a href="#admin-compose">новой рассылке</a>. Статусы и перенос длинных названий видны в <a href="#update-many">изменениях расписания</a>.</p></section>
  ${android.length ? `<section><h2>Android WebView · Pixel 9</h2><div class="shots">${android.join('')}</div></section>` : ''}
  ${cases.map(section).join('')}
  <section><h2>Окна и формы вне снимков</h2><ul>
  <li>«Опубликовать изменение?» из DemoAdminScreens. Компонент не подключён ни к одному маршруту рабочей сборки.</li>
  <li>Диалоги системы: выбор файла, разрешение на уведомления и установка APK. Интерфейс рисует операционная система. Галерея показывает формы приложения и предшествующий запрос разрешения.</li>
  <li>Архивирование и восстановление выполняются кнопками в списках с возможностью отмены. Отдельного окна нет.</li>
  </ul></section></main></html>`)
}

async function regressions() {
  for (const [width, height] of [[320, 640], [390, 844], [430, 932], [768, 1024], [1024, 768], [1440, 900], [1920, 1080], [844, 390]]) {
    const theme = height > width ? 'dark' : 'light'
    const { page, context } = await session(origin, { width, height }, theme, 'student')
    try {
      await openMessage(page, 14)
      const current = dialog(page)
      assert.equal(await current.locator('.schedule-update-day').count(), 2)
      assert.deepEqual(await current.locator('.schedule-update-day').first().locator('.schedule-update-position time').allTextContents(), ['17:30', '19:10', '20:50'])
      assert.equal(await current.locator('.schedule-update-subject').count(), 2)
      assert.equal(await current.locator('del').first().textContent(), 'А-13')
      if (width === 390) {
        const subject = current.locator('.schedule-update-subject').first()
        console.log('CSS font family:', await subject.evaluate((element) => getComputedStyle(element).fontFamily))
        if (engine === 'chromium') {
          const cdp = await context.newCDPSession(page)
          await cdp.send('DOM.enable')
          await cdp.send('CSS.enable')
          const { root } = await cdp.send('DOM.getDocument')
          const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector: '.schedule-update-subject' })
          console.log('Rendered fonts:', (await cdp.send('CSS.getPlatformFontsForNode', { nodeId })).fonts)
          await cdp.detach()
        }
      }
      await assertFits(page, 'изменения')
      await page.evaluate(() => document.documentElement.style.fontSize = '200%')
      await assertFits(page, 'изменения при 200%')
      const close = button(current, 'Закрыть')
      await close.focus()
      await page.keyboard.press('Shift+Tab')
      assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Открыть расписание на эту дату')
      await page.keyboard.press('Tab')
      assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Закрыть')
      await page.keyboard.press('Escape')
      await current.waitFor({ state: 'hidden' })
      await openMessage(page, 17)
      await visible(current.getByText('Текст уведомления сохраняется и доступен для чтения.'))
      await openMessage(page, 14)
      await button(current, 'Открыть расписание на эту дату').last().click()
      await page.waitForURL(/#\/day/)
      assert.match(await page.locator('.date-cell.selected, .date-cell.active').first().innerText(), /10/)
      console.log(`${engine} ${width}×${height}: изменение расписания, 200%, фокус, безопасный текст, переход`)
    } finally { await context.close() }
    const admin = await session(origin, { width, height }, theme, 'admin')
    try {
      await openFeedback(admin.page)
      const current = dialog(admin.page)
      const styles = await current.locator('label.admin-field').evaluateAll((labels) => labels
        .filter((label) => /^(Статус|Внутренняя заметка)$/.test(label.firstElementChild?.textContent ?? ''))
        .map((label) => {
          const text = getComputedStyle(label.firstElementChild)
          const control = getComputedStyle(label.lastElementChild)
          return [text.fontFamily, text.fontSize, text.fontWeight, control.fontFamily, control.fontSize, control.fontWeight]
        }))
      assert.equal(styles.length, 2)
      assert.deepEqual(styles[0], styles[1])
      await admin.page.evaluate(() => document.documentElement.style.fontSize = '200%')
      await assertFits(admin.page, 'обращение при 200%')
      await current.locator('label').filter({ hasText: 'Внутренняя заметка' }).locator('textarea').fill('Синтетическая заметка')
      await button(current, 'Сохранить заметку').scrollIntoViewIfNeeded()
      assert.equal(await button(current, 'Сохранить заметку').isEnabled(), true)
      console.log(`${engine} ${width}×${height}: совпали стили подписей, форма обращения и кнопка сохранения доступны при 200%`)
    } finally { await admin.context.close() }
  }
}

async function sameWeekDateRegression() {
  const { page, context } = await session(origin, { width: 390, height: 844 }, 'light', 'public')
  const sunday = '2026-11-15'
  try {
    await page.route('**/api/v1/me/messages', async (route) => {
      const response = await route.fetch()
      const inbox = await response.json()
      const message = inbox.messages.find((item) => item.id === 13)
      message.schedule_update.days[0].date = sunday
      await route.fulfill({ response, json: inbox })
    })
    await page.route('**/api/v1/groups/1/schedule?**', async (route) => {
      if (new URL(route.request().url()).searchParams.get('day') !== sunday) return route.continue()
      const response = await route.fetch()
      const schedule = await response.json()
      schedule.days.push({ date: sunday, weekday: 7, is_today: false, lessons: [] })
      await route.fulfill({ response, json: schedule })
    })
    await signIn(page, 'student')
    assert.equal(await page.locator('.date-cell').count(), 6)
    await student(page, 'messages')
    await page.getByText('Изменение расписания · одна пара', { exact: true }).click()
    await button(dialog(page), 'Открыть расписание на эту дату').click()
    await page.waitForURL(/#\/day/)
    await page.locator('.date-cell[aria-pressed="true"]').filter({ hasText: '15' }).waitFor()
    assert.equal(await page.locator('.date-cell').count(), 7)
    console.log(`${engine}: новая дата открывается в уже загруженной неделе`)
    await page.locator('.date-cell').first().click()
    await openNote(page)
    await button(dialog(page), 'Удалить заметку').click()
    await visible(heading(dialog(page), 'Удалить заметку?'))
    await page.keyboard.press('Escape')
    await visible(heading(dialog(page), 'Тестовое занятие'))
    await button(dialog(page), 'Удалить заметку').focus()
    assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Удалить заметку')
    await page.keyboard.press('Escape')
    await dialog(page).waitFor({ state: 'hidden' })
    console.log(`${engine}: Escape закрывает только верхнее окно`)
  } finally { await context.close() }
}

try {
  if (output) await gallery()
  if (process.env.AUDIT_SKIP_REGRESSIONS !== '1') {
    await sameWeekDateRegression()
    if (process.env.AUDIT_DATE_ONLY !== '1') await regressions()
  }
  if (failures.length) throw new Error(failures.join('\n'))
} finally {
  await browser.close()
}
