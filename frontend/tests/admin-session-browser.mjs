import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// После npm run build запустите backend/.venv/Scripts/python -m tests.admin_session_stand из backend.
const playwright = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium'
const browser = await playwright[engine].launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
const origin = process.env.SESSION_TEST_ORIGIN ?? 'http://127.0.0.1:4183'
const baseline = process.env.SESSION_TEST_BASELINE
const screenshots = process.env.SESSION_TEST_SCREENSHOTS
const fixedDate = new Date('2026-11-09T08:00:00Z')
const exact = { exact: true }
const button = (page, name) => page.getByRole('button', { name, ...exact })
const heading = (page, name) => page.getByRole('heading', { name, ...exact })
const calendarDay = (page, date, count) => page.getByRole('button', { name: new RegExp(`\\b${date} .*Событий: ${count}$`) })
const rows = (page) => page.locator('.exam-table-event')

async function adminLogin(page, base) {
  await page.goto(`${base}/#/admin/exams`)
  await page.locator('#admin-login').fill('admin')
  await page.locator('#admin-password').fill('secret')
  await button(page, 'Войти').click()
  await heading(page, 'Сессия и пересдачи').waitFor()
}

async function studentLogin(page, base = origin) {
  await page.goto(`${base}/#/login`)
  await page.locator('#moodle-username').fill('fixture')
  await page.locator('#moodle-password').fill('fixture')
  await page.locator('form button[type=submit]').click()
  await page.waitForURL(/#\/(day|week)/)
  await page.goto(`${base}/#/session`)
  await heading(page, 'Расписание сессии').waitFor()
}

async function assertFits(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth))
}

async function screenshot(page, name) {
  if (screenshots) await page.screenshot({ path: join(screenshots, name + '.png'), fullPage: true, animations: 'disabled' })
}

try {
  if (screenshots) await mkdir(screenshots, { recursive: true })
  for (const [device, width, height] of [['phone', 390, 844], ['tablet', 768, 1024], ['desktop', 1440, 900]]) {
    for (const theme of ['light', 'dark']) {
      const context = await browser.newContext({ viewport: { width, height }, colorScheme: theme,
        isMobile: device === 'phone', hasTouch: device === 'phone', serviceWorkers: 'block' })
      try {
        await context.addInitScript(() => localStorage.setItem('csu-schedule:appearance', 'system'))
        const page = await context.newPage()
        await page.clock.setFixedTime(fixedDate)
        await adminLogin(page, origin)
        await calendarDay(page, 9, 3).waitFor()
        await page.waitForFunction(mode => document.documentElement.dataset.theme === mode, theme)
        assert.equal(await calendarDay(page, 9, 3).getAttribute('aria-current'), 'date')
        await screenshot(page, `after-admin-month-${device}-${theme}`)
        await calendarDay(page, 9, 3).click()
        assert.deepEqual(await rows(page).locator('h3').allTextContents(),
          ['Консультация по алгоритмам', 'Дискретная математика', 'Проектная практика'])
        await assertFits(page)
        const firstRow = await rows(page).first().boundingBox()
        assert(firstRow.height < (device === 'desktop' ? 100 : 150))
        const calendar = await page.locator('.exam-calendar').boundingBox()
        const events = await page.locator('.exam-calendar-events').boundingBox()
        assert(device === 'desktop' ? calendar.x + calendar.width < events.x : calendar.y + calendar.height < events.y)
        await screenshot(page, `after-admin-${device}-${theme}`)
        if (baseline && device !== 'tablet') {
          const before = await context.newPage()
          await adminLogin(before, baseline)
          await heading(before, 'Дискретная математика').waitFor()
          await screenshot(before, `before-admin-${device}-${theme}`)
          await studentLogin(before, baseline)
          await heading(before, 'Дискретная математика').waitFor()
          await screenshot(before, `before-student-${device}-${theme}`)
          await before.close()
        }
        await studentLogin(page)
        await heading(page, 'Дискретная математика').waitFor()
        assert.equal(await heading(page, 'Проектная практика').count(), 0)
        await assertFits(page)
        if (device === 'desktop' || device === 'phone') await screenshot(page, `student-${device}-${theme}`)
        console.log(`${engine} ${device} ${theme} — календарь, компоновка и сессия студента`)
      } finally {
        await context.close()
      }
    }
  }

  if (process.env.SESSION_TEST_READONLY !== '1') {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    await page.clock.setFixedTime(fixedDate)
    await adminLogin(page, origin)
    const nav = page.getByRole('navigation', { name: 'Кабинет методиста' })
    const exams = nav.getByRole('link', { name: 'Сессия', ...exact })
    const messages = button(nav, 'Сообщения студентам')
    const learning = button(nav, 'Учебный процесс')
    const requests = button(nav, 'Обращения и справки')
    assert.equal(await exams.getAttribute('aria-current'), 'page')
    await messages.click()
    await requests.click()
    assert.equal(await exams.getAttribute('aria-current'), 'page')
    assert.equal(await messages.getAttribute('aria-expanded'), 'true')
    assert.equal(await requests.getAttribute('aria-expanded'), 'true')
    await nav.getByRole('link', { name: 'Новая рассылка', ...exact }).click()
    await page.getByLabel('Заголовок', exact).fill('Проверка черновика')
    await learning.click()
    await requests.click()
    await learning.click()
    assert(page.url().endsWith('#/admin/messages/new'))
    assert.equal(await page.getByLabel('Заголовок', exact).inputValue(), 'Проверка черновика')
    await page.goto(`${origin}/#/admin/exams`)
    await exams.waitFor()
    assert.equal(await exams.getAttribute('aria-current'), 'page')
    await page.reload()
    await exams.waitFor()
    assert.equal(await exams.getAttribute('aria-current'), 'page')

    await heading(page, 'Базы данных').waitFor()
    assert.equal(await button(page, 'Месяц').getAttribute('aria-pressed'), 'true')
    await calendarDay(page, 9, 3).click()
    assert.equal(await button(page, 'День').getAttribute('aria-pressed'), 'true')
    assert.equal(await heading(page, 'Базы данных').count(), 0)
    const sort = page.getByRole('combobox', { name: 'Сортировка внутри дня' })
    await sort.selectOption('subject')
    assert.deepEqual(await rows(page).locator('h3').allTextContents(),
      ['Дискретная математика', 'Консультация по алгоритмам', 'Проектная практика'])
    await sort.selectOption('time')
    const search = page.getByRole('searchbox', { name: 'Поиск' })
    await search.fill('онлайн')
    await calendarDay(page, 9, 1).waitFor()
    assert.deepEqual(await rows(page).locator('h3').allTextContents(), ['Консультация по алгоритмам'])
    await search.fill('')
    await page.getByText('Фильтры', exact).click()
    const course = page.getByRole('combobox', { name: 'Курс', ...exact })
    const group = page.getByRole('combobox', { name: 'Группа', ...exact })
    await course.selectOption('2')
    assert.deepEqual(await group.locator('option').allTextContents(), ['Все группы', 'ИТ2-БИб-21', 'ИТ2-ПИб-21'])
    await page.getByRole('combobox', { name: 'Направление' }).selectOption('ПИ')
    await group.selectOption({ label: 'ИТ2-ПИб-21' })
    await calendarDay(page, 9, 2).waitFor()
    assert.equal(await rows(page).count(), 2)
    const type = page.getByRole('combobox', { name: 'Тип события', ...exact })
    await type.selectOption('credit')
    await calendarDay(page, 9, 1).waitFor()
    assert.deepEqual(await rows(page).locator('h3').allTextContents(), ['Проектная практика'])
    await type.selectOption('exam')
    await page.getByText('Подходящих событий нет.').waitFor()
    await course.selectOption('')
    assert.equal(await group.inputValue(), '')
    await type.selectOption('')
    await button(page, 'Следующий месяц').click()
    await calendarDay(page, 4, 1).click()
    await heading(page, 'Теория вероятностей').waitFor()
    await calendarDay(page, 5, 0).click()
    await page.getByText('На выбранную дату событий нет.').waitFor()
    await button(page, 'Предыдущий месяц').click()
    await button(page, 'Сегодня').click()
    await calendarDay(page, 9, 3).waitFor()

    const dialog = page.getByRole('dialog')
    await button(page, 'Добавить событие').click()
    assert.equal(await dialog.getByLabel('Дата', exact).inputValue(), '2026-11-09')
    await dialog.getByLabel('Дисциплина', exact).fill('Ручное тестовое событие')
    await dialog.getByLabel('ИТ1-ПИб-11', exact).check()
    await button(dialog, 'Сохранить').click()
    await calendarDay(page, 9, 4).waitFor()
    const manual = rows(page).filter({ has: heading(page, 'Ручное тестовое событие') })
    const openEdit = () => button(manual, 'Изменить: Ручное тестовое событие').click()
    await openEdit()
    await dialog.getByLabel('Дата', exact).fill('2026-11-10')
    await dialog.getByLabel('Аудитория', exact).fill('405')
    await button(dialog, 'Сохранить').click()
    await calendarDay(page, 9, 3).waitFor()
    await calendarDay(page, 10, 1).waitFor()
    await manual.getByText('405', exact).waitFor()
    await openEdit()
    await button(dialog, 'Отменить событие').click()
    await manual.getByText('Отменено', exact).waitFor()
    await openEdit()
    await button(dialog, 'Вернуть').click()
    await manual.getByText('Изменено', exact).waitFor()
    await openEdit()
    await button(dialog, 'Удалить').click()
    await button(page.getByRole('dialog', { name: 'Удалить событие?' }), 'Удалить событие').click()
    await calendarDay(page, 10, 0).waitFor()
    assert.equal(await manual.count(), 0)

    await page.getByText('Загрузка Excel', exact).click()
    for (const [kind, day, title] of [['session', 17, 'Импортированный экзамен'], ['retake', 18, 'Импортированная пересдача']]) {
      await page.getByRole('combobox', { name: 'Вид загрузки' }).selectOption(kind)
      const file = await page.request.get(`${origin}/__fixture/workbooks/${kind}`)
      assert(file.ok())
      await page.getByLabel('Файл Excel', exact).setInputFiles({
        name: kind + '.xlsx',
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        buffer: await file.body(),
      })
      await button(page, 'Проверить').click()
      await heading(page, 'Результат проверки: 1 событий').waitFor()
      await button(page, 'Применить').click()
      await heading(page, 'Загружено: 1 событий').waitFor()
      await calendarDay(page, day, 1).click()
      await heading(page, title).waitFor()
      assert.equal(await rows(page).count(), 1)
    }
    await page.getByText('История загрузок', exact).click()
    await page.locator('.exam-history summary').filter({ hasText: 'session.xlsx' }).first().waitFor()
    await page.locator('.exam-history summary').filter({ hasText: 'retake.xlsx' }).first().waitFor()
    console.log(`${engine} — категории и черновик, прямые ссылки, фильтры, даты, CRUD, предпросмотр и два импорта Excel`)
  }
} finally {
  await browser.close()
}
