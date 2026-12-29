import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Запуск после установки debug APK, adb reverse для API и adb forward для сокета WebView.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE
  ? pathToFileURL(process.env.PLAYWRIGHT_MODULE).href : 'playwright')
const browser = await chromium.connectOverCDP(process.env.AUDIT_ANDROID_CDP ?? 'http://127.0.0.1:9228')
const context = browser.contexts()[0]
const page = context.pages().find((tab) => tab.url().startsWith('https://localhost/'))
assert(page, 'Нет локального WebView тестового APK')
const cdp = await context.newCDPSession(page)
const output = process.env.AUDIT_GALLERY
const adb = (...args) => execFileSync('adb', ['-s', process.env.ANDROID_SERIAL ?? 'emulator-5554', ...args])
const appearance = 'csu-schedule:appearance'
const appDialog = page.getByRole('dialog')
const close = appDialog.getByRole('button', { name: 'Закрыть', exact: true })
const api = process.env.AUDIT_ANDROID_FIXTURE

if (api) {
  // Перехват только локального API, если Android блокирует HTTP по настройкам cleartext.
  await context.route('http://127.0.0.1:4187/api/v1/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url())
    const url = new URL(path.pathname + path.search, api)
    const options = {
      method: request.method(),
      headers: { 'content-type': request.headers()['content-type'] ?? 'application/json' },
      body: request.postDataBuffer() ?? undefined,
    }
    let response
    try { response = await fetch(url, options) }
    catch {
      if (request.method() !== 'GET') return route.abort()
      try { response = await fetch(url, options) }
      catch { return route.abort() }
    }
    await route.fulfill({ status: response.status, headers: {
      'access-control-allow-origin': 'https://localhost',
      'access-control-allow-headers': '*',
      'content-type': 'application/json',
    }, body: Buffer.from(await response.arrayBuffer()) })
  })
}

async function screenshot(name) {
  if (!output) return
  await mkdir(output, { recursive: true })
  await page.screenshot({ path: join(output, `android-${name}.png`), animations: 'disabled' })
}

async function fonts(selector) {
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const { root } = await cdp.send('DOM.getDocument')
  const { nodeId } = await cdp.send('DOM.querySelector', { nodeId: root.nodeId, selector })
  const { fonts } = await cdp.send('CSS.getPlatformFontsForNode', { nodeId })
  return fonts.map(({ familyName, postScriptName, glyphCount }) => ({ familyName, postScriptName, glyphCount }))
}

try {
  page.setDefaultTimeout(15000)
  await page.goto('https://localhost/#/login')
  await page.locator('#moodle-username').or(page.locator('.date-cell').first()).waitFor()
  if (await page.locator('#moodle-username').count()) {
    await page.locator('#moodle-username').fill('fixture')
    await page.locator('#moodle-password').fill('fixture')
    await page.locator('form button[type=submit]').click()
  }
  await page.waitForURL(/#\/(day|week)/)
  assert.equal(await page.evaluate(() => location.origin), 'https://localhost')
  for (const mode of ['light', 'dark']) {
    await page.evaluate(([key, mode]) => localStorage.setItem(key, mode), [appearance, mode])
    await page.goto('https://localhost/?message=14')
    await appDialog.locator('.schedule-update-day').first().waitFor()
    await page.waitForFunction((mode) => document.documentElement.dataset.theme === mode, mode)
    assert.equal(await appDialog.locator('.schedule-update-day').count(), 2)
    assert.equal(await appDialog.locator('del').first().textContent(), 'А-13')
    console.log(`WebView ${mode}`, await fonts('.schedule-update-subject'))
    await screenshot(`update-many-${mode}`)
    await close.click()
  }

  await page.goto('https://localhost/#/day')
  await page.locator('.lesson-card').first().click()
  const note = appDialog.getByRole('textbox', { name: 'Текст заметки' })
  await note.scrollIntoViewIfNeeded()
  const originalHeight = await page.evaluate(() => visualViewport.height)
  const box = await note.boundingBox()
  const x = box.x + box.width / 2
  const y = box.y + Math.min(box.height / 2, 20)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForFunction((height) => visualViewport.height < height - 90, originalHeight)
  const sizes = await page.evaluate(() => {
    const panel = document.querySelector('.dialog-panel').getBoundingClientRect()
    return { bottom: panel.bottom, viewportBottom: visualViewport.offsetTop + visualViewport.height }
  })
  assert(sizes.bottom <= sizes.viewportBottom + 1, JSON.stringify(sizes))
  const save = appDialog.getByRole('button', { name: 'Сохранить заметку' })
  await note.evaluate((field) => field.scrollIntoView({ block: 'center' }))
  await save.evaluate((button) => button.scrollIntoView({ block: 'nearest' }))
  const saveButton = await save.evaluate((button) => {
    const box = button.getBoundingClientRect()
    return { top: box.top, bottom: box.bottom, viewportTop: visualViewport.offsetTop, viewportHeight: visualViewport.height,
      viewportBottom: visualViewport.offsetTop + visualViewport.height }
  })
  assert(saveButton.top >= saveButton.viewportTop && saveButton.bottom <= saveButton.viewportBottom + 1,
    JSON.stringify(saveButton))
  assert.match(adb('shell', 'dumpsys', 'input_method').toString(), /mInputShown=true|mIsInputViewShown=true/)
  await screenshot('note-keyboard')
  console.log(`Android WebView: клавиатура, видимая высота ${Math.round(originalHeight)} → ${Math.round(saveButton.viewportHeight)} px, кнопка сохранения доступна.`)
} finally {
  await browser.close()
}
