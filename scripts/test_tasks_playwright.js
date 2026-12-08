import path from 'path'
import { fileURLToPath } from 'url'
import { preview } from 'vite'
import { chromium } from 'playwright'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const rootDir = path.resolve(__dirname, '..')

async function launchBrowser() {
  try {
    return await chromium.launch({ headless: true })
  } catch {
    try {
      return await chromium.launch({ channel: 'msedge', headless: true })
    } catch {
      return await chromium.launch({ channel: 'chrome', headless: true })
    }
  }
}

async function run() {
  const server = await preview({ root: rootDir, preview: { port: 5194 } })
  const baseUrl = `http://localhost:${server.config.preview.port}`
  const browser = await launchBrowser()

  try {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const page = await context.newPage()
    const failures = []

    // 1. Wrong-password auth test: never reloads page, preserves typed email, shows alert error
    await page.route('**/auth/v1/token*', async (route) => {
      await route.fulfill({
        status: 400,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'invalid_grant', error_description: 'Invalid login credentials' }),
      })
    })

    await page.goto(`${baseUrl}/login`, { waitUntil: 'networkidle' })
    await page.evaluate(() => { window.__nbMarker = 'no-reload-token' })
    await page.fill('#login-email', 'commuter@hubballi.test')
    await page.fill('#login-password', 'wrongpass123')
    await page.click('button[type="submit"]')

    const alertBox = page.locator('[role="alert"]')
    await alertBox.waitFor({ state: 'visible', timeout: 5000 })

    const markerAfterError = await page.evaluate(() => window.__nbMarker)
    const emailValueAfterError = await page.inputValue('#login-email')
    const passwordValueAfterError = await page.inputValue('#login-password')

    if (markerAfterError !== 'no-reload-token') {
      failures.push('Login page reloaded on wrong password')
    }
    if (emailValueAfterError !== 'commuter@hubballi.test') {
      failures.push(`Expected typed email preserved, got "${emailValueAfterError}"`)
    }
    if (passwordValueAfterError !== '') {
      failures.push('Expected wrong password cleared for security re-entry')
    }

    // 2. Landing page -> Roles section -> "Sign up as driver" navigates to /driver/signup with driver fields
    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

    const overflowDesktop = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    if (overflowDesktop) failures.push('Landing page has horizontal overflow on desktop')

    const heroBusCount = await page.locator('svg path#nbRoadAsphalt, svg text:has-text("200A")').count()
    if (heroBusCount === 0) {
      failures.push('Landing hero bus scene (200A) not rendered')
    }

    await page.click('[data-testid="landing-driver-signup-cta"]')
    await page.waitForURL('**/driver/signup', { timeout: 5000 })
    await page.locator('#drv-key').waitFor({ state: 'visible', timeout: 8000 })
    await page.locator('#drv-bus-reg').waitFor({ state: 'visible', timeout: 5000 })

    const hasDriverKeyField = await page.locator('#drv-key').isVisible()
    const hasBusRegField = await page.locator('#drv-bus-reg').isVisible()
    if (!hasDriverKeyField || !hasBusRegField) {
      failures.push('/driver/signup missing driver key or bus reg field')
    }

    // 3. Direct /signup check has NO driver fields & /driver/signin works without reload on wrong password
    await page.goto(`${baseUrl}/signup`, { waitUntil: 'networkidle' })
    if ((await page.locator('#drv-key').count()) > 0) {
      failures.push('/signup still exposes driver key input')
    }

    await page.goto(`${baseUrl}/driver/signin`, { waitUntil: 'networkidle' })
    await page.evaluate(() => { window.__nbDriverMarker = 'no-reload' })
    await page.fill('#drv-in-email', 'driver@hubballi.test')
    await page.fill('#drv-in-password', 'badpass')
    await page.click('button[type="submit"]')
    await page.locator('[role="alert"]').waitFor({ state: 'visible', timeout: 5000 })
    const drvMarker = await page.evaluate(() => window.__nbDriverMarker)
    const drvEmail = await page.inputValue('#drv-in-email')
    if (drvMarker !== 'no-reload' || drvEmail !== 'driver@hubballi.test') {
      failures.push('DriverSignIn reloaded or lost email on wrong password')
    }

    // 4. Signed-in passenger visiting /driver/signup sees sign-out prompt (no auto-promotion)
    const paxContext = await browser.newContext({ viewport: { width: 390, height: 844 } })
    const paxPage = await paxContext.newPage()
    await paxPage.addInitScript(() => {
      window.__mockAuth = {
        user: { id: 'pax-test-1', email: 'pax@test.local' },
        profile: { id: 'pax-test-1', full_name: 'Passenger User', role: 'passenger', preferred_lang: 'en' },
      }
    })
    await paxPage.goto(`${baseUrl}/driver/signup`, { waitUntil: 'networkidle' })
    const bodyText = await paxPage.locator('main').innerText()
    if (!bodyText.includes('You are signed in as a passenger')) {
      failures.push('Signed-in passenger on /driver/signup missing sign-out message')
    }
    await paxContext.close()

    // 5. Mobile landing zero overflow
    await page.setViewportSize({ width: 360, height: 780 })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
    const overflowMobile = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
    if (overflowMobile) failures.push('Landing page has horizontal overflow on 360px mobile')

    if (failures.length > 0) {
      console.error('❌ Playwright task verification failures:')
      failures.forEach((f) => console.error(`  - ${f}`))
      process.exit(1)
    }
    console.log('✅ All Task 6/7/9 Playwright checks passed!')
  } finally {
    await browser.close()
    server.httpServer.close()
  }
}

run().catch((err) => {
  console.error('❌ Test runner failed:', err)
  process.exit(1)
})
