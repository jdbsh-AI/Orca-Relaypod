// Offline Chrome QA. All panel requests terminate in the page fixture.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { initialState } from '../src/core/state-machine.ts'
import { snapshotStats } from '../src/core/store.ts'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE || 'playwright')
const snapshot = initialState()
snapshot.config.attachedBot = { mode: 'workflow', botId: 'fixture', name: 'Studio' }
snapshot.orders = [{ id: 'item', stage: 'needs-you', title: 'Decision', nativeQuestion: {
  itemNumber: 37, eventId: 'event', text: 'Choose', links: [],
  decisions: [{ question: 'Option?', replies: [{ label: 'Selected <img>' }] }]
} }]
Object.assign(snapshot, { stats: snapshotStats(snapshot.orders), liveBotWork: { stale: false },
  bots: [], agents: [], workspaces: [], webhookConfigured: true })
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] })
try {
  for (const locale of ['zh', 'en', 'ja']) {
    const page = await browser.newPage({ offline: true })
    page.setDefaultTimeout(4000)
    const errors = []
    page.on('pageerror', err => errors.push(err.message))
    await page.addInitScript(({ locale, snapshot }) => {
      window.fixture = snapshot
      window.orca = { locale, plugin: { request: async name => {
        if (name === 'factory.snapshot') return structuredClone(snapshot)
        if (name === 'factory.update.check') return { installKind: 'dev', status: 'dev' }
        if (name === 'factory.item.answer') return { sent: true }
        throw Error(name)
      } } }
    }, { locale, snapshot })
    await page.goto(new URL('../panel/index.html', import.meta.url).href)
    await page.locator('[data-action=tab][data-value=loop]').click()
    await page.locator('.native-option').click()
    const input = page.locator('.native-card textarea')
    await input.fill('draft')
    await input.evaluate(el => {
      window.editor = el
      window.ends = 0
      el.addEventListener('compositionend', () => window.ends++)
      el.setSelectionRange(2, 2)
    })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Input.imeSetComposition', { text: '输入', selectionStart: 1, selectionEnd: 1 })
    const selection = () => input.evaluate(el => [el.value, el.selectionStart, el.selectionEnd, el.scrollTop,
      el === window.editor, document.activeElement === el, window.ends, composingAnswer])
    const before = await selection()
    assert.equal(before.at(-1), true)
    await page.evaluate(async () => {
      window.fixture.orders[0].title = 'Updated <img>'
      window.fixture.orders[0].nativeQuestion.links.push({ title: 'Link', state: 'done' })
      await refresh()
    })
    assert.deepEqual(await selection(), before)
    assert.equal(await page.locator('.native-card h3').textContent(), 'Updated <img>')
    assert.equal(await page.locator('.native-option').getAttribute('aria-pressed'), 'true')
    await cdp.send('Input.insertText', { text: '输入' })
    assert.equal(await input.inputValue(), 'dr输入aft')
    await input.fill('x'.repeat(200))
    await page.locator('.native-submit').click()
    await page.locator('.native-sync').waitFor()
    await page.evaluate(async () => {
      window.fixture.orders[0].title = 'Pending'
      await refresh()
    })
    assert.equal(await input.evaluate(el => el === window.editor), true)
    for (const colorScheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme })
      for (const width of [300, 320, 380]) {
        await page.setViewportSize({ width, height: 890 })
        assert.equal(await page.locator('.native-card :disabled').count(), 3)
        assert.equal(await page.locator('.native-card img').count(), 0)
        assert.match(await page.locator('.native-sync span').textContent(), /^Selected <img> · x+/)
        const overflow = await page.evaluate(() =>
          [...document.querySelectorAll('html, .native-card, .native-sync, .native-sync > *, .native-submit, .native-option')]
            .filter(el => el.scrollWidth > el.clientWidth + 1 || el.getBoundingClientRect().right > innerWidth + 1 ||
              el.getBoundingClientRect().left < -1).map(el => el.tagName + '.' + el.className))
        assert.deepEqual(overflow, [], [locale, colorScheme, width, overflow].join(' '))
        console.log(locale, colorScheme, width, 'PASS')
      }
    }
    assert.deepEqual(errors, [])
    await page.close()
  }
} finally {
  await browser.close()
}
