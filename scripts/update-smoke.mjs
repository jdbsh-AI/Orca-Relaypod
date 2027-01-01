// Offline Chrome QA. Neither the CLI nor GitHub is reachable through this host.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { initialState } from '../src/core/state-machine.ts'
import { snapshotStats } from '../src/core/store.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] })
const approval = 'orca plugin update jdbsh-ai.relaypod --approve ap1-' + 'a'.repeat(43)
const releaseUrl = 'https://github.com/jdbsh-AI/Orca-Relaypod/releases/tag/v1.4.0'
const snapshot = { ...initialState(), stats: snapshotStats([]), bots: [], agents: [], workspaces: [] }
try {
  for (const locale of ['zh', 'en', 'ja']) {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(7000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    await page.addInitScript(({ locale, snapshot, approval, releaseUrl }) => {
      window.fixture = snapshot
      window.checks = []
      window.reply = { currentVersion: '1.3.0', latestVersion: '1.4.0', status: 'available',
        installKind: 'marketplace', available: true, releaseUrl }
      window.orca = { locale, shell: { openExternal: async url => { window.opened = url } },
        plugin: { request: async (name, data) => {
          if (name === 'factory.snapshot') return structuredClone(snapshot)
          if (name === 'factory.models') return { models: [], stale: false }
          if (name === 'factory.update.check') {
            window.checks.push(data.force)
            return structuredClone(window.reply)
          }
          if (name === 'factory.update.apply')
            return { ok: false, status: 'approval_required', approveCommand: approval }
          throw Error(name)
        } } }
      Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } })
    }, { locale, snapshot, approval, releaseUrl })
    await page.goto(new URL('../panel/index.html', import.meta.url).href)
    await page.locator('main.map').waitFor()
    assert.deepEqual(await page.evaluate(() => window.checks), [])
    const chip = page.locator('.update-chip')
    const card = page.locator('#update')
    await chip.waitFor()
    assert.equal(await chip.textContent(), '↑ v1.4.0')
    assert.deepEqual(await page.evaluate(() => window.checks), [false])
    await chip.click()
    await page.locator('main.config #section-update:visible').waitFor()
    await card.locator('[data-action=checkUpdate]').click()
    assert.deepEqual(await page.evaluate(() => window.checks), [false, true])
    await card.locator('[data-action=releaseNotes]').click()
    assert.equal(await page.evaluate(() => window.opened), releaseUrl)
    await card.locator('[data-action=applyUpdate]').click()
    await card.locator('[data-action=copyApproval]').click()
    assert.equal(await page.evaluate(() => window.copied), approval)
    for (const theme of ['dark', 'light']) {
      await page.evaluate(theme => syncTheme({ colorScheme: theme }), theme)
      for (const width of [300, 320, 380]) {
        await page.setViewportSize({ width, height: 890 })
        for (const remote of [false, true]) {
          await page.evaluate(async remote => {
            window.fixture.config.attachedBot = { botId: 'studio', name: 'Studio <img>'.repeat(5), mode: 'workflow',
              environment: remote ? 'Long Host' : null, transport: remote ? 'remote-items' : 'local' }
            window.fixture.liveBotWork = { stale: remote }
            await refresh(true)
          }, remote)
          assert.equal(await card.locator('code').textContent(), approval)
          assert.match(await card.locator('[role=status]').textContent(), /Plugins/)
          assert.equal(await page.locator('img,[data-action=demo],[data-action=clear],#demo').count(), 0)
          assert.doesNotMatch(await page.locator('body').textContent(), /演示|デモ|Demo/)
          const issues = await page.evaluate(() => {
            const problems = []
            for (const el of document.querySelectorAll('html, body, header, .brand, .brand > *, #update, #section-update, #section-update > *')) {
              const box = el.getBoundingClientRect()
              if (!box.width) continue
              if (box.left < -1 || box.right > innerWidth + 1 ||
                  (!el.matches('.affiliation') && el.scrollWidth > el.clientWidth + 1))
                problems.push([el.tagName, el.className, el.clientWidth, el.scrollWidth])
            }
            const [title, bot, badge] = ['h1', '.affiliation', '.update-chip'].map(selector =>
              document.querySelector(selector).getBoundingClientRect())
            if (title.right >= bot.left || bot.width < 48 || bot.right >= badge.left) problems.push(['brand', bot.width])
            return problems
          })
          assert.deepEqual(issues, [], JSON.stringify({ locale, theme, width, remote, issues }))
        }
        console.log(locale, theme, width, 'local + remote, badge, Config, approval PASS')
      }
    }
    await card.locator('[data-action=dismissUpdate]').click()
    assert.ok(await chip.isHidden())
    await page.evaluate(() => { window.reply.latestVersion = '1.5.0' })
    await card.locator('[data-action=checkUpdate]').click()
    assert.equal(await chip.textContent(), '↑ v1.5.0')
    for (const installKind of ['dev', 'folder']) {
      await page.evaluate(installKind => Object.assign(window.reply, { installKind, available: false }), installKind)
      await card.locator('[data-action=checkUpdate]').click()
      assert.ok(await chip.isHidden())
      assert.ok(await card.locator('[data-action=applyUpdate]').isDisabled())
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
} finally {
  await browser.close()
}
