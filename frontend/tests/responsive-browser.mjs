import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Запуск после npm run build и запуска tests/smoke_server.py.
const playwright = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium'
const browser = await playwright[engine].launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
const origin = process.env.SMOKE_ORIGIN ?? 'http://127.0.0.1:4175'
const screenshots = process.env.THEME_SCREENSHOTS
const key = 'csu-schedule:appearance'
const viewports = [[320, 640], [360, 800], [390, 844], [430, 932], [600, 900],
  [768, 1024], [1024, 768], [1280, 800], [1440, 900], [1920, 1080], [667, 375], [844, 390]]

const appearance = (page) => page.getByRole('combobox', { name: 'Оформление' })
const heading = (page, name) => page.getByRole('heading', { name, exact: true })
const visible = (locator) => locator.waitFor({ state: 'visible' })
const bell = (page) => page.getByRole('button', { name: /^Сообщения(?:, непрочитанных: \d+)?$/ })
const themed = (page, mode) => page.waitForFunction((expected) =>
  document.documentElement.dataset.theme === expected && getComputedStyle(document.documentElement).colorScheme === expected,
mode)

async function assertFits(page, name) {
  await page.evaluate(() => document.fonts.ready)
  const width = await page.evaluate(() => [document.documentElement.clientWidth, document.documentElement.scrollWidth])
  if (width[1] > width[0] + 1) {
    const offenders = await page.locator('body *').evaluateAll((elements, width) => elements.filter((element) => {
      const bounds = element.getBoundingClientRect()
      return bounds.width > 10 && bounds.right > width + 1 && !element.closest('.week-grid-scroll, .pl-scroll')
    }).slice(0, 15).map((element) => element.tagName + '.' + element.getAttribute('class')), width[0])
    assert.fail(`${name}: ${width.join(' / ')} (${offenders.join(', ')})`)
  }
}

async function openMenu(page) {
  await page.getByRole('button', { name: 'Меню', exact: true }).click()
  return page.locator('.role-switch-menu')
}

async function signIn(page) {
  await page.goto(`${origin}/#/login`)
  await page.locator('#moodle-username').fill('fixture')
  await page.locator('#moodle-password').fill('fixture')
  await page.locator('form button[type=submit]').click()
  await visible(page.locator('.date-cell').first())
}

async function remember(context, preference) {
  await context.addInitScript(({ key, preference }) => {
    if (localStorage.getItem(key) === null) localStorage.setItem(key, preference)
  }, { key, preference })
}

async function checkAppearance() {
  const context = await browser.newContext({ colorScheme: 'dark', serviceWorkers: 'block' })
  try {
    const page = await context.newPage()
    page.setDefaultTimeout(8000)
    const errors = []
    page.on('pageerror', (error) => errors.push(error.message))
    await page.goto(origin)
    await themed(page, 'light')
    await page.evaluate((key) => localStorage.setItem(key, 'broken'), key)
    await page.reload()
    await themed(page, 'light')
    const menu = page.getByRole('button', { name: 'Меню', exact: true })
    await menu.focus()
    await page.keyboard.press('Enter')
    for (let i = 0; i < 4; i++) await page.keyboard.press('Tab')
    assert(await appearance(page).evaluate((element) => element === document.activeElement))
    await page.keyboard.press('End')
    await page.keyboard.press('Enter')
    await themed(page, 'dark')
    assert.equal(await appearance(page).inputValue(), 'system')
    await page.emulateMedia({ colorScheme: 'light' })
    await themed(page, 'light')
    await appearance(page).selectOption('dark')
    await themed(page, 'dark')
    await page.emulateMedia({ colorScheme: 'dark' })
    await page.emulateMedia({ colorScheme: 'light' })
    await themed(page, 'dark')
    assert.equal(await page.locator('meta[name=theme-color]').getAttribute('content'), '#101a27')

    let releaseApp
    const waitForRelease = new Promise((resolve) => { releaseApp = resolve })
    await page.route('**/assets/main-*.js', async (route) => {
      await waitForRelease
      await route.continue()
    })
    await page.reload({ waitUntil: 'commit' })
    try {
      await themed(page, 'dark')
      assert.equal(await page.locator('#root').innerHTML(), '')
      assert.equal(await page.locator('body').evaluate((body) => getComputedStyle(body).backgroundColor), 'rgb(12, 19, 30)')
    } finally {
      releaseApp()
    }
    await page.unrouteAll({ behavior: 'wait' })
    assert.equal(await (await openMenu(page)).getByRole('combobox', { name: 'Оформление' }).inputValue(), 'dark')
    await appearance(page).selectOption('light')
    await page.emulateMedia({ colorScheme: 'dark' })
    await themed(page, 'light')
    await appearance(page).selectOption('dark')

    await signIn(page)
    await page.goto(`${origin}/#/group`)
    await visible(appearance(page))
    assert.equal(await appearance(page).inputValue(), 'dark')
    await page.getByRole('button', { name: 'Выйти на всех устройствах' }).click()
    await visible(page.locator('#landing-title'))
    await themed(page, 'dark')
    assert.equal(await page.evaluate((key) => localStorage.getItem(key), key), 'dark')
    assert.deepEqual(errors, [])
    console.log('Оформление: три режима, клавиатура, ОС, перезапуск, первая отрисовка и выход')
  } finally {
    await context.close()
  }
}

async function checkViewport(width, height, mode) {
  const mobile = width < 600 || height < 500
  const context = await browser.newContext({ viewport: { width, height }, isMobile: mobile, hasTouch: mobile,
    colorScheme: mode, serviceWorkers: 'block' })
  await remember(context, mode)
  // Внешняя карта представлена локальным документом, чтобы исключить сетевой запрос.
  await context.route('https://map.csu.ru/**', (route) => route.fulfill({ contentType: 'text/html',
    body: '<html lang="ru"><meta charset="utf-8"><body style="background:#fff;color:#152d42;font:16px sans-serif;padding:12px">Макет внешней карты ЧелГУ</body></html>' }))
  await context.route('**/downloads/raspisanie-iit.apk', (route) => route.fulfill({ status: 204 }))
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', (error) => errors.push(`${page.url()}: ${error.message}`))
  const device = { 390: 'phone', 768: 'tablet', 1440: 'desktop' }[width]
  const assertAlignedControls = async (scene) => {
    const differences = await page.locator(
      '.admin-time-row, .recipient-edit, .exam-upload-actions, .exam-actions, .import-actions, .landing-actions, .schedule-quick-actions',
    ).evaluateAll((rows) => rows.flatMap((row) => {
      const controls = [...row.children].filter((element) => element.matches('.button, .text-field, .select-field'))
        .map((element) => element.getBoundingClientRect()).filter((box) => box.height > 0)
      return controls.flatMap((first, index) => controls.slice(index + 1).filter((second) =>
        first.top < second.bottom && second.top < first.bottom
        && (Math.abs(first.top - second.top) > 1 || Math.abs(first.height - second.height) > 1)
      ).map(() => row.className))
    }))
    assert.deepEqual(differences, [], `${scene}: размеры соседних элементов`)
  }
  const show = async (scene, locator) => {
    await visible(locator)
    await themed(page, mode)
    await assertFits(page, `${width}×${height} ${mode} ${scene}`)
    await assertAlignedControls(scene)
    if (screenshots && device && (device === 'phone' || device === 'desktop' || ['landing', 'day', 'week', 'note', 'analytics'].includes(scene))) {
      await page.screenshot({ path: join(screenshots, `${device}-${scene}-${mode}.png`), animations: 'disabled' })
    }
  }

  try {
    await page.goto(origin)
    await show('landing', page.locator('#landing-title'))
    const guide = page.locator('#android-update details')
    const summary = guide.getByText('Как обновить приложение', { exact: true })
    assert.equal(await guide.getAttribute('open'), null)
    await summary.focus()
    await page.keyboard.press('Enter')
    await show('android-update', guide.getByText('Скачайте последнюю версию приложения.'))
    await page.keyboard.press('Enter')
    assert.equal(await guide.getAttribute('open'), null)
    await openMenu(page)
    await show('appearance', appearance(page))
    await openMenu(page)
    await page.goto(`${origin}/#/help`)
    await show('help', page.locator('.faq-item').first())
    await page.getByText('Как обновить приложение на Android?', { exact: true }).click()
    await page.getByRole('link', { name: 'Инструкция по обновлению' }).click()
    assert.equal(new URL(page.url()).hash, '#android-update')
    await visible(guide.getByText('Скачайте последнюю версию приложения.'))
    await page.reload()
    await visible(guide.getByText('Скачайте последнюю версию приложения.'))
    assert(await page.locator('#android-update').evaluate((section) => {
      const top = section.getBoundingClientRect().top
      return top >= 0 && top < window.innerHeight
    }))
    await page.goto(`${origin}/#/login`)
    await show('login', page.locator('#moodle-username'))
    assert(await page.locator('form button[type=submit]').isDisabled())
    await signIn(page)
    await page.locator('.date-cell').first().click()
    await show('day', heading(page, 'Тестовое занятие'))
    for (const state of ['changed', 'cancelled', 'schedule-event']) await visible(page.locator(`.lesson-card.${state}`).first())
    await visible(page.getByText('Перенесено', { exact: true }).first())
    const nav = page.getByRole('navigation', { name: 'Разделы приложения' })
    assert((await nav.boundingBox()).height >= 44)
    assert.equal(await nav.getByRole('button').count(), 4)
    assert.equal(await nav.getByRole('button', { name: 'Сообщения' }).count(), 0)
    const [menuBox, bellBox] = await Promise.all([page.getByRole('button', { name: 'Меню', exact: true }).boundingBox(), bell(page).boundingBox()])
    assert(menuBox.x + menuBox.width <= bellBox.x && bellBox.x + bellBox.width <= width + 1)
    await page.getByRole('button', { name: 'Сессия', exact: true }).click()
    await show('session', heading(page, 'Расписание сессии'))
    await visible(heading(page, 'Теория вероятностей'))
    assert.equal(await page.locator('.session-day').count(), 3)
    await page.getByRole('button', { name: 'Назад', exact: true }).click()
    await visible(page.locator('.date-cell').first())
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
    const homework = await page.locator('.homework-panel').boundingBox()
    assert(homework.y + homework.height <= (await nav.boundingBox()).y + 1, `Домашка под навигацией при ${width}×${height}`)
    await page.evaluate(() => window.scrollTo(0, 0))
    await page.getByRole('button', { name: 'На неделю', exact: true }).click()
    await show('week', page.getByText('Тестовое занятие', { exact: true }).first())
    if (width >= 900) {
      const grid = page.locator('.week-grid-scroll')
      assert(await grid.evaluate((element) => element.scrollWidth <= element.clientWidth + 1))
    }
    await page.getByRole('button', { name: 'На день', exact: true }).click()
    const regular = page.locator('.lesson-card').first()
    if (width <= 600) await regular.click()
    else await regular.getByRole('button', { name: 'Открыть мою заметку к паре' }).click()
    const dialog = page.getByRole('dialog')
    await show('note', dialog)
    const box = await dialog.boundingBox()
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1)
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })

    {
      await page.locator('.date-cell').nth(1).click()
      await show('empty-day', page.locator('.day-section .empty-day').first())
      await page.goto(`${origin}/#/group`)
      await show('profile', appearance(page))
      await bell(page).click()
      await show('messages', page.getByText('Тестовое важное сообщение', { exact: true }))
      await page.getByText('Тестовое важное сообщение', { exact: true }).click()
      await show('message-detail', dialog)
      await page.goto(`${origin}/#/feedback`)
      await show('feedback', page.locator('.feedback-form'))
      await page.getByRole('button', { name: /^Мои обращения/ }).click()
      await show('feedback-history', page.getByText('Справка готова.'))
      await page.goto(`${origin}/#/feedback/certificate`)
      await show('certificate', heading(page, 'Заказать справку'))
      await page.goto(`${origin}/#/map`)
      await visible(page.frameLocator('.campus-map-frame').getByText('Макет внешней карты ЧелГУ'))
      await page.locator('.campus-map-status').waitFor({ state: 'hidden' })
      await show('map', page.locator('.campus-map-frame'))
      assert.equal(await page.locator('.campus-map-frame').evaluate((element) => getComputedStyle(element).filter), 'none')
      await bell(page).click()
      await visible(page.getByText('Тестовое важное сообщение', { exact: true }))
      await page.getByRole('button', { name: 'Назад', exact: true }).click()
      await visible(page.locator('.campus-map-frame'))
      if (engine === 'webkit') await page.waitForLoadState('networkidle')
      await page.goto(`${origin}/download/`)
      await show('download', appearance(page))
      await page.goto(`${origin}/#/admin`)
      await show('admin-login', page.locator('#admin-login'))
      await page.locator('#admin-login').fill('admin')
      await page.locator('#admin-password').fill('fixture')
      await page.locator('.admin-login').getByRole('button', { name: 'Войти', exact: true }).click()
      await show('admin-schedule', heading(page, 'Расписание'))
      await page.locator('.grid-lesson-selectable').first().click()
      await show('admin-edit', dialog)
      await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
      const adminNav = page.getByRole('navigation', { name: 'Кабинет методиста' })
      for (const [section, group, label, title] of [
        ['admin-exams', 'Учебный процесс', 'Сессия', 'Сессия и пересдачи'],
        ['admin-imports', 'Учебный процесс', 'Импорт расписания', 'Импорт расписания'],
        ['admin-homework', 'Учебный процесс', 'Редакторы домашки', 'Редакторы домашки'],
        ['admin-messages', 'Сообщения студентам', 'История сообщений', 'История сообщений'],
        ['admin-message-compose', 'Сообщения студентам', 'Новая рассылка', 'Новая рассылка'],
        ['admin-feedback', 'Обращения и справки', 'Обращения студентов', 'Обращения студентов'],
        ['admin-certificates', 'Обращения и справки', 'Заказы справок', 'Заказы справок'],
        ['admin-recipients', 'Обращения и справки', 'Настройки адресатов', 'Настройки адресатов'],
      ]) {
        const category = adminNav.getByRole('button', { name: group, exact: true })
        if (await category.getAttribute('aria-expanded') === 'false') await category.click()
        const link = adminNav.getByRole('link', { name: label, exact: true })
        await link.click()
        await show(section, heading(page, title))
        assert.equal(await link.getAttribute('aria-current'), 'page')
        if (section === 'admin-message-compose') {
          const cancel = await page.getByRole('button', { name: 'Отмена', exact: true }).boundingBox()
          const send = await page.getByRole('button', { name: 'Отправить', exact: true }).boundingBox()
          assert(cancel && send && Math.abs(cancel.y - send.y) <= 1 && Math.abs(cancel.height - send.height) <= 1)
          if (width >= 1440) {
            assert((await page.locator('.message-composer').boundingBox()).width > 620)
          }
        }
        if (section === 'admin-exams') {
          await page.getByText('Загрузка Excel', { exact: true }).click()
          await assertAlignedControls('Загрузка Excel')
          await page.getByText('Загрузка Excel', { exact: true }).click()
          await page.getByRole('button', { name: 'Добавить событие', exact: true }).click()
          await show('exam-edit', dialog)
          const save = await dialog.getByRole('button', { name: 'Сохранить', exact: true }).boundingBox()
          const bounds = await dialog.boundingBox()
          assert(save.y + save.height <= bounds.y + bounds.height && save.y + save.height <= height)
          await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
        }
      }
      if (engine === 'webkit') await page.waitForLoadState('networkidle')
      await page.reload()
      await visible(heading(page, 'Настройки адресатов'))
      if (engine === 'webkit') await page.waitForLoadState('networkidle')
      await page.goto(`${origin}/statistic/`)
      await show('analytics-login', page.locator('.pl-login-card'))
      await page.getByLabel('Логин', { exact: true }).fill('admin')
      await page.getByLabel('Пароль', { exact: true }).fill('fixture')
      await page.locator('.pl-login-card button').click()
      await show('analytics', page.locator('.pl-chart').first())
      await page.locator('.pl-period > button').click()
      await show('analytics-period', page.getByRole('dialog', { name: 'Период статистики' }))
      await page.keyboard.press('Escape')
      await page.getByRole('link', { name: 'Пользователи', exact: true }).click()
      await show('analytics-users', page.locator('.pl-table').first())
      await page.getByText('Тестовый студент', { exact: true }).first().click()
      await show('analytics-user', heading(page, 'Тестовый студент'))
    }
    assert.deepEqual(errors, [])
    console.log(`${width}×${height} ${mode}: пройдено`)
  } catch (error) {
    console.error(`${width}×${height} ${mode}: ${page.url()}`, errors)
    throw error
  } finally {
    await context.close()
  }
}

async function checkSpecialStates(mode) {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, colorScheme: mode, serviceWorkers: 'block' })
  try {
    await remember(context, mode)
    const page = await context.newPage()
    let unblock
    const paused = new Promise((resolve) => { unblock = resolve })
    await page.route('**/api/v1/groups/1/schedule?*', async (route) => {
      await paused
      await route.fulfill({ status: 503, json: { detail: 'Расписание временно недоступно' } })
    })
    await page.goto(`${origin}/#/login`)
    await page.locator('#moodle-username').fill('fixture')
    await page.locator('#moodle-password').fill('fixture')
    await page.locator('form button[type=submit]').click()
    try {
      await visible(page.getByText('Загружаем неделю…', { exact: true }))
      await themed(page, mode)
      if (screenshots) await page.screenshot({ path: join(screenshots, `phone-loading-${mode}.png`) })
    } finally {
      unblock()
    }
    await visible(page.getByText('Расписание временно недоступно', { exact: true }))
    await assertFits(page, `${mode} ошибка API`)
    await visible(page.getByRole('button', { name: 'Повторить', exact: true }))
    if (screenshots) await page.screenshot({ path: join(screenshots, `phone-api-error-${mode}.png`) })
  } finally {
    await context.close()
  }
}

async function checkNavigationFlows() {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  page.setDefaultTimeout(8000)
  try {
    await context.request.post(`${origin}/__fixture/reset`)
    await signIn(page)
    await visible(page.getByRole('button', { name: 'Сообщения, непрочитанных: 1' }))
    await bell(page).click()
    const message = 'Тестовое важное сообщение'
    await page.getByRole('button', { name: new RegExp(message) }).click()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Ознакомлен' }).click()
    await visible(dialog.getByText(/Вы подтвердили/))
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await page.getByRole('button', { name: 'Назад', exact: true }).click()
    await visible(page.getByRole('button', { name: 'Сообщения', exact: true }))
    assert.equal(await bell(page).locator('.nav-badge').count(), 0)
    await page.goto(`${origin}/?message=12`)
    await visible(dialog.getByRole('heading', { name: message }))
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await page.getByRole('button', { name: 'Назад', exact: true }).click()
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('student-push', {
      detail: { type: 'open-message', url: '/?message=12' },
    })))
    await visible(dialog.getByRole('heading', { name: message }))
    await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()
    await page.getByRole('button', { name: 'Назад', exact: true }).click()

    await page.getByRole('button', { name: 'Заказать справку', exact: true }).click()
    await visible(heading(page, 'Заказать справку'))
    assert.match(await page.locator('.certificate-profile').innerText(), /Тестовый студент[\s\S]+ТЕСТ ПИ 101/)
    await page.locator('#certificate-purpose').fill('Для проверки стенда')
    await page.locator('#certificate-copies').fill('1')
    await page.getByRole('radio', { name: /лично/ }).click()
    await page.locator('.feedback-form button[type=submit]').click()
    await visible(page.getByText('Справка заказана', { exact: true }))
    await page.getByRole('button', { name: /^Мои обращения/ }).last().click()
    await visible(page.getByText('Справка готова.'))
    await visible(page.getByText('Для проверки стенда', { exact: true }))
    await page.goto(`${origin}/#/group`)
    await page.getByRole('button', { name: 'Заказать справку', exact: true }).click()
    await visible(heading(page, 'Заказать справку'))

    await page.goto(`${origin}/#/session`)
    const exam = page.locator('.session-schedule article').filter({ has: heading(page, 'Дискретная математика') })
    await visible(exam.getByText('Изменено', { exact: true }))
    assert.equal(await exam.count(), 1)
    const adminPage = await context.newPage()
    await adminPage.goto(`${origin}/#/admin/exams`)
    await adminPage.locator('#admin-login').fill('admin')
    await adminPage.locator('#admin-password').fill('fixture')
    await adminPage.locator('.admin-login').getByRole('button', { name: 'Войти', exact: true }).click()
    await adminPage.getByRole('button', { name: /9 ноября 2026 г.*Событий: 1/ }).click()
    const adminExam = adminPage.locator('.exam-table-event').filter({ hasText: 'Дискретная математика' })
    await adminExam.getByRole('button', { name: 'Изменить: Дискретная математика', exact: true }).click()
    await adminPage.getByRole('dialog').getByLabel('Аудитория', { exact: true }).fill('405')
    await adminPage.getByRole('button', { name: 'Сохранить', exact: true }).click()
    await visible(adminPage.getByText('Событие изменено.'))
    await page.reload()
    await visible(exam.getByText('Ауд. 405', { exact: true }))
    await adminExam.getByRole('button', { name: 'Изменить: Дискретная математика', exact: true }).click()
    await adminPage.getByRole('dialog').getByRole('button', { name: 'Отменить событие', exact: true }).click()
    await visible(adminPage.getByText('Событие отменено.'))
    await page.reload()
    await visible(exam.getByText('Отменено', { exact: true }))
    assert.equal(await exam.count(), 1)
    await page.route('**/api/v1/me/session-schedule', (route) => route.fulfill({ json: [] }))
    await page.reload()
    await visible(page.getByText('Расписание сессии для вашей группы пока не опубликовано.'))
    await page.unroute('**/api/v1/me/session-schedule')
    await page.route('**/api/v1/me/session-schedule', (route) => route.fulfill({ status: 503, json: { detail: 'Тестовая ошибка' } }))
    await page.reload()
    await visible(page.getByRole('alert').getByText('Тестовая ошибка'))
    await page.unroute('**/api/v1/me/session-schedule')
    await page.getByRole('button', { name: 'Повторить', exact: true }).click()
    await visible(exam)
    console.log('Колокольчик, push-ссылки, заказ справки, история и правки сессии пройдены')
  } finally {
    await context.request.post(`${origin}/__fixture/reset`)
    await context.close()
  }
}

async function checkWeekScroll() {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, serviceWorkers: 'block',
  })
  try {
    const page = await context.newPage()
    await signIn(page)
    await page.getByRole('button', { name: 'На неделю', exact: true }).click()
    const grid = page.locator('.student-week-grid .week-grid-scroll')
    const slider = page.getByRole('slider', { name: 'Высота строк' })
    const firstRow = grid.locator('.grid-time').first()
    await visible(firstRow)
    assert(await grid.evaluate((element) => element.scrollHeight <= element.clientHeight + 1))
    const initialRowHeight = (await firstRow.boundingBox()).height

    await slider.press('Home')
    assert((await firstRow.boundingBox()).height < initialRowHeight)
    assert(await page.locator('.student-week-grid[data-compact]').count())
    assert.equal(await grid.locator('.grid-time-duplicate').first().isVisible(), false)
    if (screenshots) {
      await slider.blur()
      await page.screenshot({ path: join(screenshots, 'phone-week-compact.png'), animations: 'disabled' })
    }
    await slider.press('End')
    assert((await firstRow.boundingBox()).height > initialRowHeight)
    await page.reload()
    await visible(firstRow)
    assert.equal(await slider.inputValue(), await slider.getAttribute('max'))

    if (engine === 'chromium') {
      const session = await context.newCDPSession(page)
      const touch = (type, points) => session.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: points.map(([x, y], id) => ({ x, y, id })),
      })
      await page.evaluate(() => window.scrollTo(0, 0))
      const bounds = await grid.boundingBox()
      const x = Math.round(bounds.x + bounds.width / 2)
      const y = Math.round(bounds.y + 105)

      await touch('touchStart', [[x - 3, y - 45], [x + 3, y + 45]])
      await touch('touchMove', [[x - 3, y - 20], [x + 3, y + 20]])
      await page.waitForFunction(() => document.querySelector('.student-week-grid')?.hasAttribute('data-compact'))
      await touch('touchEnd', [])
      assert.equal(await page.evaluate(() => window.visualViewport.scale), 1)
      assert.equal(await page.getByRole('dialog').count(), 0)

      await page.evaluate(() => window.scrollTo(0, 0))
      await touch('touchStart', [[x - 3, y - 20], [x + 3, y + 20]])
      await touch('touchMove', [[x - 3, y - 49], [x + 3, y + 49]])
      await page.waitForFunction(() => !document.querySelector('.student-week-grid')?.hasAttribute('data-compact'))
      await touch('touchEnd', [])
      assert.equal(await page.evaluate(() => window.visualViewport.scale), 1)

      await page.evaluate(() => window.scrollTo(0, 0))
      await touch('touchStart', [[x, y + 130]])
      await touch('touchMove', [[x, y + 80]])
      await touch('touchMove', [[x, y + 20]])
      await touch('touchEnd', [])
      await page.waitForFunction(() => window.scrollY > 0)
      assert.equal(await grid.evaluate((element) => element.scrollTop), 0)

      await page.evaluate(() => window.scrollTo(0, 0))
      await touch('touchStart', [[x + 58, y]])
      await touch('touchMove', [[x + 12, y]])
      await touch('touchMove', [[x - 58, y]])
      await touch('touchEnd', [])
      await page.waitForFunction(() => document.querySelector('.student-week-grid .week-grid-scroll')?.scrollLeft > 0)
      await grid.evaluate((element) => { element.scrollLeft = 0 })
    }

    await slider.press('End')
    const lastLesson = grid.getByText('Дискретная математика', { exact: true })
    await lastLesson.evaluate((element) => element.scrollIntoView({ block: 'center', inline: 'nearest' }))
    const lesson = await lastLesson.boundingBox()
    const bottomNav = await page.getByRole('navigation', { name: 'Разделы приложения' }).boundingBox()
    assert(lesson.y > 0 && lesson.y + lesson.height < bottomNav.y)
    if (screenshots) await page.screenshot({ path: join(screenshots, 'phone-week-last-slot.png'), animations: 'disabled' })
    await grid.evaluate((element) => { element.scrollLeft = element.scrollWidth })
    assert(await grid.evaluate((element) => element.scrollLeft > 0))
    console.log('Недельная сетка: последняя пара над навигацией, горизонтальная прокрутка и сохранение высоты строк')
  } finally {
    await context.close()
  }
}

try {
  console.log(`${engine} ${browser.version()}`)
  if (screenshots) await mkdir(screenshots, { recursive: true })
  await checkAppearance()
  await checkNavigationFlows()
  await checkWeekScroll()
  for (const [width, height] of viewports) {
    for (const mode of ['light', 'dark']) await checkViewport(width, height, mode)
  }
  for (const mode of ['light', 'dark']) await checkSpecialStates(mode)
  console.log('Загрузка недели и ошибка API: обе темы')
} finally {
  await browser.close()
}
