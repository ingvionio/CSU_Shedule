import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const playwright = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const engine = process.env.PLAYWRIGHT_ENGINE ?? 'chromium'
const browser = await playwright[engine].launch({ channel: process.env.PLAYWRIGHT_CHANNEL })
const origin = process.env.SMOKE_ORIGIN ?? 'http://127.0.0.1:4175'
const screenshots = process.env.THEME_SCREENSHOTS
const message = 'Тестовое важное сообщение'
const certificate = 'Для учебной практики'
const question = 'К кому обратиться по поводу практики?'
const action = (page, name) => page.getByRole('button', { name, exact: true })
const archiveTab = (page) => page.getByRole('button', { name: /^Архив/ })
const shown = (item) => item.waitFor({ state: 'visible' })
const hidden = (item) => item.waitFor({ state: 'hidden' })

async function login(page, route, admin = false) {
  await page.goto(`${origin}/#/${admin ? route : 'login'}`)
  await page.locator(admin ? '#admin-login' : '#moodle-username').fill(admin ? 'admin' : 'fixture')
  await page.locator(admin ? '#admin-password' : '#moodle-password').fill('fixture')
  if (admin) await page.locator('.admin-login').getByRole('button', { name: 'Войти', exact: true }).click()
  else await page.locator('form button[type=submit]').click()
  if (admin) return shown(archiveTab(page))
  await shown(page.locator('.date-cell').first())
  await page.goto(`${origin}/#/${route}`)
}

async function checkList(page, name, title, shot) {
  const item = page.getByText(title, { exact: true })
  await shown(item)
  await checkLayout(page)
  await shot(`${name}-main`)
  await action(page, 'В архив').click()
  await shown(page.getByText('Перемещено в архив', { exact: true }))
  await hidden(item)
  await archiveTab(page).click()
  await shown(item)
  await checkLayout(page)
  await shot(`${name}-archive`)
  return item
}

async function checkLayout(page) {
  const sizes = await page.evaluate(() => ({
    width: document.documentElement.clientWidth,
    scroll: document.documentElement.scrollWidth,
    theme: document.documentElement.dataset.theme,
  }))
  assert(sizes.scroll <= sizes.width + 1, JSON.stringify(sizes))
  assert.equal(sizes.theme, await page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'))
  assert.doesNotMatch(await page.locator('.archive-card-row, .feedback-list').first().innerText(), /(?:№|#)\s*\d+/)
}

try {
  if (screenshots) await mkdir(screenshots, { recursive: true })
  for (const [width, height] of [[390, 844], [768, 1024], [1440, 900]]) {
    for (const mode of ['light', 'dark']) {
      const options = { viewport: { width, height }, colorScheme: mode, serviceWorkers: 'block' }
      const context = await browser.newContext(options)
      const fresh = await browser.newContext(options)
      try {
        for (const c of [context, fresh]) await c.addInitScript(() => {
          localStorage.setItem('csu-schedule:appearance', 'system')
        })
        await context.request.post(`${origin}/__fixture/reset`)
        const page = await context.newPage()
        const admin = await context.newPage()
        const second = await fresh.newPage()
        for (const p of [page, admin, second]) p.setDefaultTimeout(8000)
        const shot = (p) => (label) => screenshots && width !== 768 && p.screenshot({
          path: join(screenshots, `${label}-${width}-${mode}.png`),
          animations: 'disabled', fullPage: true,
        })

        await login(page, 'messages')
        await checkList(page, 'student-messages', message, shot(page))
        await page.reload()
        await archiveTab(page).click()
        await shown(page.getByText(message, { exact: true }))
        await login(second, 'messages')
        await hidden(second.getByText(message, { exact: true }))
        await second.goto(`${origin}/?message=12`)
        const dialog = second.getByRole('dialog')
        await shown(dialog.getByRole('heading', { name: message }))
        await shown(dialog.getByRole('button', { name: 'Ознакомлен' }))
        await dialog.getByRole('button', { name: 'Закрыть', exact: true }).click()

        await login(admin, 'admin/messages', true)
        const archived = await checkList(admin, 'admin-messages', message, shot(admin))
        await archived.click()
        await shown(admin.getByRole('dialog'))
        await admin.getByRole('dialog').getByRole('button', { name: 'Закрыть', exact: true }).click()
        await action(admin, 'Восстановить').click()
        await hidden(archived)
        await action(page, 'Восстановить').click()
        await hidden(page.getByText(message, { exact: true }))

        await page.goto(`${origin}/#/feedback`)
        await page.getByRole('button', { name: /^Мои обращения/ }).click()
        await checkList(page, 'student-feedback', certificate, shot(page))
        await shown(page.getByText('Справка готова.'))
        await action(page, 'Отменить').click()
        await hidden(page.getByText(certificate, { exact: true }))
        await action(page, 'Основной список').click()
        await shown(page.getByText(certificate, { exact: true }))
        await admin.goto(`${origin}/#/admin/feedback/certificates`)
        await checkList(admin, 'admin-certificates', certificate, shot(admin))
        await page.reload()
        await page.getByRole('button', { name: /^Мои обращения/ }).click()
        await shown(page.getByText(certificate, { exact: true }))
        await action(admin, 'Восстановить').click()
        await hidden(admin.getByText(certificate, { exact: true }))
        await admin.goto(`${origin}/#/admin/feedback`)
        await checkList(admin, 'admin-feedback', question, shot(admin))
        await action(admin, 'Восстановить').click()
        await hidden(admin.getByText(question, { exact: true }))
        console.log(`${engine} ${browser.version()} ${width}×${height} ${mode}: archive, undo, restore, reload, fresh sign-in, push link`)
      } finally {
        await fresh.close()
        await context.close()
      }
    }
  }
} finally {
  await browser.close()
}
