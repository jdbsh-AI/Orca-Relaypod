import test from 'node:test'
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { initialState } from '../src/core/state-machine.ts'
import { configure } from '../src/core/effort-router.ts'
import { snapshotStats } from '../src/core/store.ts'

const source = ['i18n.js', 'app.js'].map(file =>
  readFileSync(new URL('../panel/' + file, import.meta.url), 'utf8')
).join('\n')

// Replacing the template invalidates all nodes, just as in the browser.
function headerFixture() {
  let markup, parts
  return {
    set innerHTML(value) {
      markup = value
      parts = {}
      for (const [tag, part] of value.matchAll(/<[^>]+data-part="([^"]+)"[^>]*>/g)) {
        parts[part] = {
          dataset: { part, action: tag.match(/data-action="(.*?)"/)?.[1], value: tag.match(/data-value="(.*?)"/)?.[1] },
          isConnected: true,
          classList: { toggle() {} },
          remove() { this.isConnected = false },
          setAttribute(name, value) { this[name] = value },
          textContent: ''
        }
      }
    },
    get innerHTML() { return markup },
    get parts() { return parts },
    append(node) { node.isConnected = true },
    insertBefore(node) { node.isConnected = true },
    querySelectorAll(selector) {
      if (selector === '[data-part]') return Object.values(parts)
      assert.equal(selector, 'nav button[data-action="tab"]')
      return parts.nav.isConnected ? Object.values(parts).filter(el => el.dataset.action === 'tab') : []
    }
  }
}

// Drive the actual frame script through the same snapshot and delegated clicks as Orca.
async function mount({
  pending = {},
  locale = 'zh-CN',
  focusResult = { switched: 'workspace', reason: 'fallback', workspaceName: 'Main' },
  orders = [],
  agents = [],
  workspaces = [],
  scheme = 'light',
  liveBotWork,
  roleThreads,
  githubStatus,
  bootstrap,
  bootstrapStatus,
  config,
  focusedBot,
  webhookConfigured = false,
  bots = [],
  models = [],
  demo = false
} = {}) {
  const snapshot = {
    ...initialState(),
    orders,
    agents,
    workspaces,
    roleThreads,
    githubStatus,
    bootstrap,
    models,
    demo,
    focusedBot,
    focusRevision: 7,
    webhookConfigured,
    bots,
    stats: snapshotStats(orders),
    liveBotWork
  }
  Object.assign(snapshot.config, config)
  if (liveBotWork) snapshot.config.attachedBot ??= { name: 'Bot', mode: 'observe' }
  const events = {}
  const elements = {
    header: headerFixture(),
    main: {
      set innerHTML(value) {
        this.markup = value
        if (value.includes('id="url"')) elements['#url'] = { value: '' }
      },
      get innerHTML() { return this.markup },
      querySelectorAll(selector) {
        if (selector !== '[data-role]') return []
        const main = this
        return [...this.markup.matchAll(/data-role="(.*?)">/g)].map(([, role]) => ({
          dataset: { role },
          contains: () => false,
          set innerHTML(value) {
            main.markup = main.markup.replace(new RegExp('data-role="' + role + '">[^]*?</section>'),
              () => 'data-role="' + role + '">' + value + '</section>')
          }
        }))
      },
      addEventListener(name, fn) {
        events[name] = fn
      }
    },
    dialog: {
      innerHTML: '',
      open: false,
      showModal() {
        this.open = true
      },
      close() {
        this.open = false
      }
    },
    '#toast': {
      hidden: true,
      get textContent() {
        return this.innerHTML
      }
    }
  }
  const requests = []
  const payloads = []
  const copied = []
  const root = { dataset: {}, className: scheme, classList: { contains: (name) => root.className === name } }
  await runInNewContext(source, {
    structuredClone,
    URLSearchParams,
    navigator: { clipboard: { writeText: async text => copied.push(text) } },
    crypto,
    MutationObserver: class {
      constructor(fn) {
        events.mutation = fn
      }
      observe(node, options) {
        assert.equal(node, root)
        assert.equal(options.attributeFilter[0], 'class')
      }
    },
    document: {
      documentElement: root,
      querySelector: (selector) => elements[selector],
      addEventListener: (name, fn) => {
        events[name] = fn
      }
    },
    window: {
      scrollTo(x, y) {
        events.scroll = [x, y]
      }
    },
    orca: {
      get locale() { return locale },
      on(name, fn) {
        events[name] = fn
      },
      plugin: {
        on(name, fn) { events[name] = fn },
        request: async (name, data) => {
          payloads.push(data)
          if (name === 'factory.config.save')
            snapshot.config = configure(snapshot.config, data.config, models)
          requests.push(name)
          if (pending[name]) return pending[name].promise
          if (name === 'factory.worker.focus') return focusResult
          if (name === 'factory.bot.bootstrap.status' && bootstrapStatus) return bootstrapStatus(data)
          return snapshot
        }
      }
    },
    clearTimeout() {},
    setTimeout(fn, delay) {
      if (delay === 5000) events.poll = fn
      if (delay === 120) events.updated = fn
    }
  })
  const click = (dataset) => events.click({ target: { closest: () => ({ dataset }) } })
  assert.match(elements.header.innerHTML, /<h1[^>]*>Relaypod<\/h1>/)
  assert.doesNotMatch(elements.header.innerHTML, /class="row connection"|只读观测|完整工作流/)
  return { ...elements, elements, requests, payloads, copied, click, root, events, snapshot,
    switchLocale(next) { locale = next; return events.visibilitychange() } }
}

test('refresh, locale changes and Config snapshots preserve all three tab nodes', async () => {
  const frame = await mount()
  const tabs = () => frame.header.querySelectorAll('nav button[data-action="tab"]')
  const original = tabs()
  assert.deepEqual(original.map(button => button.dataset.value), ['map', 'loop', 'config'])
  for (const button of original) {
    frame.click(button.dataset)
    frame.events['factory.updated']({})
    await frame.events.updated()
    await frame.switchLocale(button === original[1] ? 'ja' : 'en')
    tabs().forEach((node, i) => assert.equal(node, original[i]))
    assert.equal(tabs().length, 3)
    assert.equal(button['aria-current'], 'true')
  }
})

test('pending wake serializes writes while Loop and Config open synchronously', async () => {
  const wake = Promise.withResolvers()
  const frame = await mount({ webhookConfigured: true, pending: { 'factory.webhook.test': wake } })
  frame.click({ action: 'wake' })
  frame.click({ action: 'wake' })
  assert.equal(frame.requests.filter(name => name === 'factory.webhook.test').length, 1)
  for (const value of ['loop', 'config']) {
    frame.click({ action: 'tab', value })
    assert.equal(frame.header.parts[value]['aria-current'], 'true')
    assert.equal(frame.main.className, value)
    assert.match(frame.main.innerHTML, value === 'loop' ? /class="lane/ : /id="settings"/)
  }
  wake.resolve({})
  await new Promise(setImmediate)
  assert.equal(frame.main.className, 'config')
})

test('first Config click renders before models and fills roles without replacing the Webhook input', async () => {
  const models = Promise.withResolvers()
  const frame = await mount({ pending: { 'factory.models': models } })
  frame.click({ action: 'tab', value: 'config' })
  assert.equal(frame.header.parts.config['aria-current'], 'true')
  assert.equal(frame.main.className, 'config')
  assert.match(frame.main.innerHTML, /id="settings"/)
  assert.doesNotMatch(frame.main.innerHTML, /late-model/)
  const input = frame.elements['#url']
  input.value = 'https://example.invalid/draft'
  models.resolve({ models: [{ agent: 'codex', model: 'late-model', efforts: [] }] })
  await new Promise(setImmediate)
  assert.match(frame.main.innerHTML, /<option value="late-model"/)
  assert.equal(frame.elements['#url'], input)
  assert.equal(input.value, 'https://example.invalid/draft')
})

test('role navigation retries failed catalogs and ignores superseded responses after leaving Config', async () => {
  const first = Promise.withResolvers()
  const pending = { 'factory.models': first }
  const frame = await mount({ pending })
  frame.click({ action: 'role', value: 'planner' })
  assert.equal(frame.main.className, 'config')
  first.reject(new Error('offline'))
  await new Promise(setImmediate)
  assert.equal(frame['#toast'].hidden, false)
  frame.click({ action: 'tab', value: 'map' })
  const slow = Promise.withResolvers()
  pending['factory.models'] = slow
  frame.click({ action: 'tab', value: 'config' })
  frame.click({ action: 'tab', value: 'loop' })
  frame.click({ action: 'tab', value: 'config' })
  assert.equal(frame.requests.filter(name => name === 'factory.models').length, 2)
  const latest = Promise.withResolvers()
  pending['factory.models'] = latest
  frame.click({ action: 'models' })
  frame.click({ action: 'tab', value: 'loop' })
  latest.resolve({ models: [{ agent: 'codex', model: 'latest-model', efforts: [] }] })
  slow.resolve({ models: [{ agent: 'codex', model: 'old-model', efforts: [] }] })
  await new Promise(setImmediate)
  assert.equal(frame.main.className, 'loop')
  frame.click({ action: 'tab', value: 'config' })
  assert.match(frame.main.innerHTML, /latest-model/)
  assert.doesNotMatch(frame.main.innerHTML, /old-model/)
})

// Use the same optional Playwright installation as scripts/panel-smoke.mjs.
if (process.env.PLAYWRIGHT_MODULE) test('Chrome delivers a single click across pointer-down refreshes', async () => {
  const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_MODULE)
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 320, height: 750 } })
    await page.addInitScript(snapshot => {
      window.orca = { locale: 'zh', plugin: {
        request(name) {
          if (name === 'factory.models') return new Promise(resolve => { window.complete = resolve })
          if (name === 'factory.webhook.test') return new Promise(resolve => { window.finishWake = resolve })
          return snapshot
        }
      } }
    }, { ...initialState(), stats: snapshotStats([]), workspaces: [], bots: [], agents: [], webhookConfigured: true })
    await page.goto(new URL('../panel/index.html', import.meta.url).href)
    const buttons = page.locator('nav button[data-action="tab"]')
    await buttons.first().waitFor()
    const original = await buttons.elementHandles()
    assert.equal(original.length, 3)
    await page.click('[data-action=wake]')
    assert.equal(await page.evaluate(() => busy), true)
    for (const view of ['loop', 'map', 'config']) {
      const rect = await page.locator(`nav [data-value="${view}"]`).boundingBox()
      await page.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2)
      await page.mouse.down()
      await page.evaluate(() => refresh(true))
      await page.mouse.up()
      assert.equal(await page.locator('main').getAttribute('class'), view)
      assert.equal(await page.locator('nav [aria-current=true]').getAttribute('data-value'), view)
      assert.ok(await buttons.evaluateAll((nodes, prior) =>
        nodes.length === 3 && nodes.every((node, i) => node === prior[i]), original))
    }
    await page.evaluate(() => window.finishWake({}))
    await page.fill('#url', 'https://example.invalid/draft')
    await page.fill('[name=maxReviewRounds]', '7')
    const before = await page.evaluate(() => {
      window.scrollTo(0, 180)
      return window.scrollY
    })
    await page.evaluate(() => window.complete({ models: [{ agent: 'codex', model: 'added', efforts: [] }] }))
    await page.waitForSelector('option[value=added]', { state: 'attached' })
    assert.equal(await page.inputValue('#url'), 'https://example.invalid/draft')
    assert.equal(await page.inputValue('[name=maxReviewRounds]'), '7')
    assert.equal(await page.evaluate(() => window.scrollY), before)
  } finally {
    await browser.close()
  }
})

test('the guide isolates the previous board, escapes names and opens only the focused Bot setup', async () => {
  const attachedBot = { botId: 'a', name: 'A"<img>&', mode: 'workflow' }
  const focusedBot = { id: 'b', name: "B'<svg>&", attached: false }
  const bots = [
    { id: 'a', name: attachedBot.name },
    { ...focusedBot, purpose: '规划' }
  ]
  const frame = await mount({ config: { attachedBot }, focusedBot, bots })
  assert.equal(frame.main.className, 'guide')
  const guide = frame.main.innerHTML
  assert.match(guide, /尚未启用 Relaypod/)
  assert.match(guide, /为 B&#39;&lt;svg&gt;&amp; 一键套用流水线/)
  assert.match(guide, /临时查看「A&quot;&lt;img&gt;&amp;」的看板/)
  assert.match(guide, /半自动起步[^]*全自动流转/)
  assert.match(guide, /SOUL.md[^]*MEMORY.md/)
  assert.match(frame.header.innerHTML, /data-action="refresh"/)
  assert.doesNotMatch(
    guide,
    /<img>|<svg>|metrics|modes|<nav|调度中枢|data-action="wake"|待你确认/
  )
  for (const part of ['board', 'nav', 'notice']) assert.equal(frame.header.parts[part].isConnected, false)
  frame.click({ action: 'preview' })
  await new Promise(setImmediate)
  assert.equal(frame.main.className, 'map')
  assert.equal(frame.header.parts.target.textContent, '跨 Bot 预览 · 唤醒目标「A"<img>&」')
  assert.equal(frame.header.parts.back.textContent, "返回「B'<svg>&」引导页")
  assert.match(frame.main.innerHTML, /data-action="wake" title="唤醒 A&quot;&lt;img&gt;&amp;"/)
  assert.match(frame.main.innerHTML, />唤醒 A&quot;&lt;img&gt;&amp;</)
  frame.click({ action: 'returnGuide' })
  await new Promise(setImmediate)
  assert.equal(frame.main.innerHTML, guide)
  frame.click({ action: 'chooseBot' })
  await new Promise(setImmediate)
  assert.equal(frame.main.className, 'config')
  assert.match(frame.main.innerHTML, /^<section [^>]*id="bot"/)
  assert.deepEqual(frame.events.scroll, [0, 0])
  assert.match(frame.main.innerHTML, /value="b" selected/)
  assert.match(frame.main.innerHTML, /value="observe" selected/)
  assert.match(frame.main.innerHTML, /id="purpose">规划</)
  assert.doesNotMatch(frame.main.innerHTML, /id="settings"|value="a" selected/)
  assert.deepEqual(frame.requests, [
    'factory.snapshot',
    'factory.snapshot',
    'factory.snapshot',
    'factory.bot.bootstrap.status'
  ])
  assert.equal(frame.payloads.at(-1).botId, 'b')
})

test('wake carries the focus revision of the visible Map, including after a manual override', async () => {
  const frame = await mount({
    config: { attachedBot: { botId: 'a', name: '调度', mode: 'workflow' } },
    focusedBot: { id: 'b', name: '规划', attached: true },
    webhookConfigured: true
  })
  assert.match(frame.main.innerHTML, />唤醒 调度</)
  frame.click({ action: 'wake' })
  await new Promise(setImmediate)
  assert.equal(frame.requests.at(-1), 'factory.webhook.test')
  assert.equal(frame.payloads.at(-1).focusRevision, 7)
  assert.equal(frame.payloads.at(-1).intent, 'wake')
})

test('the guide never offers a default-store preview or interrupts demo and attached boards', async () => {
  const focusedBot = { id: 'b', name: '规划', attached: false }
  const blank = await mount({ focusedBot })
  assert.doesNotMatch(blank.main.innerHTML, /临时查看|默认库/)
  for (const frame of [
    await mount({ focusedBot, demo: true }),
    await mount({ focusedBot: { ...focusedBot, attached: true } }),
    await mount({ focusedBot: null })
  ]) {
    assert.equal(frame.main.className, 'map')
    assert.doesNotMatch(frame.main.innerHTML, /尚未启用/)
  }
})

test('the direct guide action uses the focused ledger revision and semi-auto preset', async () => {
  const frame = await mount({
    config: { attachedBot: { botId: 'old', name: '旧看板', mode: 'workflow' } },
    focusedBot: { id: 'new', isLocal: true, name: '新 Bot', attached: false },
    bootstrap: { botId: 'new', isLocal: true, revision: 3 }
  })
  frame.click({ action: 'bootstrap' })
  await new Promise(setImmediate)
  assert.equal(frame.requests[1], 'factory.bot.bootstrap')
  const payload = frame.payloads[1]
  assert.equal(payload.botId, 'new')
  assert.equal(payload.preset, 'semi-auto')
  assert.equal(payload.expectedRevision, 3)
  assert.equal(payload.focusRevision, 7)
})

test('remote host details are escaped and changing focus revokes the session preview', async () => {
  const frame = await mount({
    config: { attachedBot: { botId: 'a', name: '本机', mode: 'workflow' } },
    focusedBot: {
      id: 'r',
      name: 'R<img>',
      agent: '<script>',
      serverName: 'host<&',
      isLocal: false,
      attached: false
    }
  })
  assert.match(
    frame.main.innerHTML,
    /R&lt;img&gt;[^]*&lt;script&gt;[^]*host&lt;&amp; · 远端免装插件[^]*一键套用远端流水线[^]*临时查看/
  )
  assert.match(frame.main.innerHTML, /半自动起步[^]*全自动流转[^]*bootstrap[^]*chooseBot/)
  assert.doesNotMatch(frame.main.innerHTML, /<img>|<script>|data-action="wake"/)
  frame.click({ action: 'preview' })
  await new Promise(setImmediate)
  frame.snapshot.focusRevision++
  frame.snapshot.focusedBot = { id: 'b', name: '新项目', attached: false, isLocal: true }
  frame.click({ action: 'refresh' })
  await new Promise(setImmediate)
  assert.equal(frame.main.className, 'guide')
  assert.match(frame.main.innerHTML, /新项目/)
  assert.equal(frame.header.parts.notice.isConnected, false)
  frame.snapshot.focusedBot = null
  frame.click({ action: 'refresh' })
  await new Promise(setImmediate)
  assert.equal(frame.main.className, 'map')
})

test('tickets render numeric rounds and escaped retry information even without a last action', async () => {
  const order = { id: 'one', title: '编辑文档', difficulty: 'easy', stage: 'building', consecutiveRejects: 0 }
  const frame = await mount({
    orders: [
      { ...order, retryPath: 'A & B' },
      { ...order, id: 'two', retryPath: 'A', lastAction: { summary: '甲 < 乙' } },
      { ...order, id: 'three', stage: 'proving', consecutiveRejects: '1' },
      { ...order, id: 'four', stage: 'needs-you', circuitBroken: true, consecutiveRejects: '03' }
    ]
  })
  frame.click({ action: 'tab', value: 'loop' })
  assert.match(frame.main.innerHTML, /重修路径 A &amp; B/)
  assert.match(frame.main.innerHTML, /甲 &lt; 乙/)
  assert.match(frame.main.innerHTML, /盲审 2\/3/)
  assert.match(frame.main.innerHTML, /第 3\/3 轮熔断/)
  assert.doesNotMatch(frame.main.innerHTML, /undefined/)
})

test('Agent labels use only known own properties and keep the normal state label', async () => {
  const agents = ['constructor', 'toString', '__proto__', 'unlisted', 'working'].map((state) => ({ state }))
  const { main } = await mount({ agents })
  assert.equal(main.innerHTML.match(/<small>未知<\/small>/g)?.length, 4)
  assert.match(main.innerHTML, /<small>运行中<\/small>/)
})

test('a stale resolve click prompts a refresh without opening a new order dialog or writing', async () => {
  const frame = await mount()
  frame.click({ action: 'resolve', value: 'approve', id: 'gone' })
  assert.equal(frame['#toast'].textContent, '工单状态已变更，请刷新')
  assert.equal(frame['#toast'].hidden, false)
  assert.equal(frame.dialog.innerHTML, '')
  assert.equal(frame.dialog.open, false)
  assert.deepEqual(frame.requests, ['factory.snapshot'])
})

test('the initial host class, theme events and later class changes switch the same frame', async () => {
  for (const scheme of ['dark', 'light']) {
    const { events, root } = await mount({ scheme })
    assert.equal(root.dataset.theme, scheme)
    events.theme({ colorScheme: 'light' })
    assert.equal(root.dataset.theme, 'light')
    events.theme({ colorScheme: 'dark' })
    assert.equal(root.dataset.theme, 'dark')
    root.className = 'light'
    events.mutation()
    assert.equal(root.dataset.theme, 'light')
    root.className = 'dark'
    events.mutation()
    assert.equal(root.dataset.theme, 'dark')
  }
})

test('only unmanaged active trees offer adoption, closed and reused trees never re-enter approval', async () => {
  const tree = {
    name: 'X<Y',
    branch: 'fix/a&b',
    hostId: 'ssh:box',
    kind: 'worktree',
    active: true,
    status: { state: 'working' }
  }
  const order = {
    id: 'one',
    title: '完成',
    stage: 'merged',
    worktreeStillAlive: true,
    worktree: { ...tree, workspaceId: 'w1', adopted: true }
  }
  const frame = await mount({
    workspaces: [
      { ...tree, id: 'w1' },
      { ...tree, id: 'w2', managed: true },
      { ...tree, id: 'w3', kind: 'folder' }
    ],
    orders: [
      order,
      { ...order, id: 'two', reused: true },
      { ...order, id: 'three', stage: 'needs-you', cancelledAt: '2026-01-01' }
    ]
  })
  assert.equal(frame.main.innerHTML.match(/data-action="adopt"/g).length, 1)
  assert.match(frame.main.innerHTML, /已取消/)
  assert.match(frame.main.innerHTML, /X&lt;Y/)
  frame.click({ action: 'tab', value: 'loop' })
  assert.match(frame.main.innerHTML, /fix\/a&amp;b/)
  assert.match(frame.main.innerHTML, /ssh:box/)
  assert.match(frame.main.innerHTML, /已纳管/)
  assert.equal(frame.main.innerHTML.match(/原 Worktree 待清理/g).length, 1)
  assert.doesNotMatch(frame.main.innerHTML, /data-action="resolve"/)
})

test('Relay Orbit assets match the single-path tab and the color header logo', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../orca-plugin.json', import.meta.url)))
  const icon = manifest.contributes.panels[0].icon
  assert.equal(icon.mode, 'stroke')
  assert.equal(icon.viewBox, '0 0 24 24')
  assert.equal(manifest.contributes.statusBarItems[0].icon, 'refresh')
  const mono = readFileSync(new URL('../docs/brand-logo-mono.svg', import.meta.url), 'utf8')
  assert.match(mono, /stroke="currentColor" stroke-width="2"/)
  assert.deepEqual(
    [...mono.matchAll(/<path d="([^"]+)"/g)].map((m) => m[1]),
    [icon.path]
  )
  const color = readFileSync(new URL('../docs/brand-logo-color.svg', import.meta.url), 'utf8').trim()
  const header = (await mount()).header.innerHTML
  assert.ok(header.includes(color.replace('<svg ', '<svg aria-hidden="true" ')))
  assert.doesNotMatch(color + mono, /<script|<foreignObject|\son\w+=|href=|url\((?!#)/i)
})

test('Config opens with one Orca Bot card containing binding and Webhook controls', async () => {
  const frame = await mount()
  frame.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  const html = frame.main.innerHTML
  assert.equal(html.match(/<h2>接入 Orca Bot<\/h2>/g)?.length, 1)
  assert.doesNotMatch(html, /<h2>(调度 Bot|接入已有 Bot)<\/h2>/)
  const card = html.split('</section>')[0]
  assert.match(card, /^<section class="card stack" id="bot">/)
  assert.match(card, /0 个 Bot 未暂停.*Webhook 未配置/)
  assert.match(
    card,
    /data-action="attach".*id="webhook".*id="url".*data-action="saveHook".*data-action="testHook" disabled/s
  )
})

test('manual building work stays in Loop while Map waits for runtime threads', async () => {
  const order = {
    id: 'manual',
    title: '手工纳管',
    stage: 'building',
    difficulty: 'medium',
    dispatchId: null,
    worktree: { workspaceId: 'w1', branch: 'feature', adopted: true }
  }
  const frame = await mount({
    orders: [order],
    liveBotWork: { items: [], workers: [], stale: false },
    roleThreads: { scheduler: [{ kind: 'bot-chat', title: '主聊天', state: 'waiting' }], developer: [] }
  })
  assert.doesNotMatch(frame.main.innerHTML, /is-working|lamp active|flow |branch working/)
  assert.match(frame.main.innerHTML, /工单 · 手工纳管/)
  const developer = frame.main.innerHTML.split('id="threads-developer"')[1].split('</div></div></div>')[0]
  assert.match(developer, /暂无运行中的 Worker 线程/)
  assert.doesNotMatch(developer, /手工纳管|data-action="focus"/)
  frame.click({ action: 'tab', value: 'loop' })
  assert.match(frame.main.innerHTML.split('id="building"')[1].split('</details>')[0], /手工纳管/)
})

test('live dispatches count once and render in role-specific lanes without order controls', async () => {
  const liveBotWork = {
    items: [
      { status: 'in_progress', title: 'linked', dispatchIds: ['review'] },
      { status: 'planned', title: '新计划', dispatchIds: [] },
      { status: 'needs_you', role: 'acceptance', title: '验收确认', dispatchIds: ['accept'] },
      { status: 'in_progress', role: 'planner', title: '规划路径', dispatchIds: [] },
      { status: 'waiting', title: '依赖下游', dispatchIds: [] }
    ],
    workers: [
      { dispatchId: 'review', role: 'reviewer', title: '检查 <PR>', agent: 'reviewer', state: 'working' },
      { dispatchId: 'accept', title: 'duplicate', state: 'active' },
      { dispatchId: 'build', title: '修复 & 构建', state: 'running' }
    ],
    stale: true
  }
  const roleThreads = {
    reviewer: [{ kind: 'worker', title: '检查 <PR>', state: 'working' }],
    developer: [{ kind: 'worker', title: '修复 & 构建', state: 'working' }],
    acceptance: [{ kind: 'worker', title: '验收确认', state: 'blocked' }]
  }
  const frame = await mount({ liveBotWork, roleThreads })
  assert.equal(frame.header.parts.incomplete.hidden, false)
  assert.match(frame.header.parts.incomplete.textContent, /同步不完整/)
  assert.equal(frame.header.parts.running.textContent, '运转中')
  assert.equal(frame.header.parts.runningCount.textContent, 3)
  assert.equal(frame.header.parts.needs.textContent, '待你确认')
  assert.equal(frame.header.parts.needsCount.textContent, 1)
  assert.match(frame.main.innerHTML, /待确认 · 验收确认/)
  assert.match(frame.main.innerHTML, /规划路径/)
  assert.match(frame.main.innerHTML, /检查 &lt;PR&gt;/)
  assert.match(frame.main.innerHTML, /修复 &amp; 构建/)
  assert.deepEqual(
    [...frame.main.innerHTML.matchAll(/role-card is-working[^]*?data-robot="(\w+)"/g)].map((m) => m[1]),
    ['developer', 'reviewer']
  )
  frame.click({ action: 'tab', value: 'loop' })
  const html = frame.main.innerHTML
  const lane = (key) => html.split('id="' + key + '"')[1].split('</details>')[0]
  assert.match(lane('proving'), /检查 &lt;PR&gt;/)
  assert.match(lane('building'), /修复 &amp; 构建/)
  assert.match(lane('building'), /等待中/)
  assert.match(lane('planned'), /新计划/)
  assert.match(lane('needs-you'), /验收确认/)
  assert.equal(html.match(/Bot 实时同步/g).length, 6)
  assert.doesNotMatch(html, /linked|duplicate|data-action="resolve"|undefined/)
})

test('live refresh lights the trunk only down to working branches and stops on idle', async () => {
  const liveBotWork = { items: [], workers: [], stale: false }
  const roleThreads = { developer: [] }
  const frame = await mount({ liveBotWork, roleThreads })
  assert.doesNotMatch(frame.main.innerHTML, /flow |is-working|branch working/)
  roleThreads.developer.push({ kind: 'worker', title: 'develop', state: 'working' })
  await frame.events.poll()
  const map = frame.main.innerHTML
  assert.match(map, /class="hub-pod is-working"/)
  assert.equal(map.match(/flow trunk/g).length, 3)
  assert.equal(map.match(/flow spur/g).length, 1)
  assert.equal(map.match(/branch working/g).length, 1)
  assert.equal(map.match(/role-card is-working/g).length, 1)
  assert.match(map, /role-card is-working[^]*?data-robot="developer"/)
  roleThreads.developer[0].state = 'waiting'
  await frame.events.poll()
  assert.doesNotMatch(frame.main.innerHTML, /flow |is-working|branch working/)
  assert.equal(frame.requests.length, 3)
})

test('motion uses only transforms, opacity and SVG dash offset with complete reduced-motion coverage', () => {
  const css = readFileSync(new URL('../panel/styles.css', import.meta.url), 'utf8')
  assert.match(css, /stroke-dashoffset:\s*-16/)
  const reduced = css.split('@media (prefers-reduced-motion: reduce)')[1].split('}')[0]
  for (const selector of [
    '.hub-pod.is-working .hub-core-ring',
    '.hub-pod.is-working .hub-beacon',
    '.flow',
    '.role-card.is-working [data-robot] [class]',
    '.threads:not([inert]) .lamp.active',
    '.branch.working::after',
    '.avatar .lamp.active::after'
  ])
    assert.ok(reduced.includes(selector))
  assert.match(reduced, /animation:\s*none/)
  for (const [, body] of css.matchAll(/@keyframes \w+\s*\{((?:[^{}]|\{[^{}]*\})*)\}/g))
    for (const [, key] of body.matchAll(/([\w-]+)\s*:/g))
      assert.ok(['opacity', 'transform', 'stroke-dashoffset'].includes(key))
})

test('Config uses the selected model catalog, saves fixed choices and updates Map badges', async () => {
  const models = [{ agent: 'codex', model: 'gpt-6.3-astra', efforts: ['low', 'medium', 'custom'] }]
  const frame = await mount({ models })
  frame.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  const html = frame.main.innerHTML
  const scheduler = html.split('data-role="scheduler"')[1].split('</section>')[0]
  assert.doesNotMatch(scheduler, /<select/)
  assert.match(scheduler, /跟随 Bot[^]*未接入 Bot[^]*请在 Orca 聊天框或 Bot 设置中切换。/)
  assert.equal(html.match(/默认推理深度/g).length, 2)
  assert.equal(html.match(/class="triple"/g).length, 2)
  const values = { planner: '', acceptance: 'low' }
  for (const [role, value] of Object.entries(values)) {
    const section = html.split('data-role="' + role + '"')[1].split('</section>')[0]
    assert.match(section, /name="fixed".*模型默认（不传）.*custom/)
    assert.doesNotMatch(section, /xhigh|class="triple"/)
    frame.events.input({ target: { name: 'fixed', value, closest: () => ({ dataset: { role } }) } })
  }
  frame.events.submit({ preventDefault() {} })
  await new Promise(setImmediate)
  const { config } = frame.payloads[frame.requests.indexOf('factory.config.save')]
  assert.deepEqual(Object.keys(config.roles).sort(), ['acceptance', 'developer', 'planner', 'reviewer'])
  frame.click({ action: 'tab', value: 'map' })
  await new Promise(setImmediate)
  assert.equal(frame['#toast'].textContent, '已保存配置')
  assert.equal(frame.main.className, 'map', frame['#toast'].textContent)
  for (const [role, value] of Object.entries(values)) {
    assert.deepEqual(Object.values(config.roles[role].effortMap), Array(3).fill(value || null))
    assert.match(
      frame.main.innerHTML,
      new RegExp('data-action="role" data-value="' + role + '"[^>]*>' + (value || '默认') + '</button>')
    )
  }
  models[0].efforts = []
  const other = await mount({ models })
  other.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  assert.equal(other.main.innerHTML.match(/此模型不传 effort/g).length, 4)
  assert.doesNotMatch(other.main.innerHTML, /name="fixed"/)
})

test('Map threads escape labels, pass only navigation IDs and isolate demo clicks', async () => {
  const roleThreads = {
    planner: [
      {
        title: 'plan <A>',
        agent: 'A & B',
        model: 'm',
        branch: 'a"<b',
        dispatchId: 'ctx_p',
        terminalId: null,
        workspaceId: 'w',
        state: 'working'
      }
    ]
  }
  for (const demo of [false, true]) {
    const frame = await mount({ roleThreads, demo })
    const html = frame.main.innerHTML
    assert.equal(html.match(/role-card is-working/g).length, 1)
    assert.equal(html.match(/aria-expanded="false"/g).length, 5)
    assert.equal(html.match(/配置此角色模型 →/g).length, 4)
    assert.match(html, /data-value="scheduler">前往接入 Orca Bot →/)
    assert.match(html, /调度<\/strong>[^]*?未接入 Bot<\/span>/)
    assert.equal(html.match(/暂无运行中的 Worker 线程/g).length, 4)
    assert.match(html, /plan &lt;A&gt;/)
    assert.match(html, /a&quot;&lt;b/)
    assert.doesNotMatch(html, />输出<|data-action="output"/)
    assert.match(html, /class="thread" data-action="focus" data-value="planner" data-id="0"/)
    frame.click({ action: 'focus', value: 'planner', id: '0' })
    await new Promise(setImmediate)
    if (demo) {
      assert.deepEqual(frame.requests, ['factory.snapshot'])
      assert.equal(frame['#toast'].textContent, '演示数据不支持跳转真实线程')
    } else {
      assert.deepEqual(frame.requests, ['factory.snapshot', 'factory.worker.focus'])
      assert.deepEqual(
        { ...frame.payloads.at(-1) },
        { locale: 'zh', terminalId: null, dispatchId: 'ctx_p', workspaceId: 'w', botChatId: null }
      )
      assert.equal(frame['#toast'].textContent, '已打开所在工作区 Main')
    }
  }
})

test('role gear uses self-contained SVG layers animated only on working cards', async () => {
  const css = readFileSync(new URL('../panel/styles.css', import.meta.url), 'utf8')
  const { main } = await mount()
  assert.doesNotMatch(main.innerHTML, /role-card is-working/)
  assert.ok(css.includes('.role-card.is-working [data-robot] [class] {'))
  for (const [role, parts] of Object.entries({
    scheduler: ['bob', 'wave', 'echo', 'signal', 'blink'],
    planner: ['bob', 'pencil', 'blink', 'wave', 'echo'],
    developer: ['bob', 'wrench', 'blink'],
    reviewer: ['gaze', 'lens', 'glint'],
    acceptance: ['bob', 'stamp', 'spark']
  })) {
    const svg = main.innerHTML.split('data-robot="' + role + '"')[1].split('</svg>')[0]
    assert.match(svg, /viewBox="0 0 48 48"/)
    assert.match(svg, /stroke="#111827"/)
    assert.doesNotMatch(svg, /<script|<foreignObject|\b(?:href|on\w+|id)=|url\(/i)
    for (const part of parts) {
      assert.ok(svg.includes('class="' + part + '"'), part)
      assert.ok(css.includes('[data-robot] .' + part + ' { --motion:'), part)
    }
  }
})

test('GitHub intake is scoped to the attached workflow Bot and escapes every dynamic field', async () => {
  const attachedBot = { botId: 'bot', name: 'Bot', mode: 'workflow' }
  const attack = '"><img src=x onerror=alert(1)>'
  const connected = { connected: true, accounts: [attack], repoCandidates: ['org/repo', attack], managedAutomation: null }
  const open = async (config, githubStatus = connected, demo = false) => {
    const frame = await mount({ config, githubStatus, demo })
    frame.click({ action: 'tab', value: 'config' })
    await new Promise(setImmediate)
    return frame.main.innerHTML.split('id="github">')[1].split('</section>')[0]
  }
  for (const html of [
    await open({}),
    await open({ attachedBot }, connected, true),
    await open({ attachedBot: { ...attachedBot, mode: 'observe' } })
  ]) {
    assert.match(html, /接入完整工作流 Bot/)
    assert.doesNotMatch(html, /saveGithub/)
  }
  const disconnected = await open({ attachedBot }, { connected: false })
  assert.match(disconnected, /当前 Bot 尚未连接 GitHub.*Connectors/)
  assert.doesNotMatch(disconnected, /saveGithub/)
  const html = await open({ attachedBot })
  assert.match(html, /启用 GitHub 自动调度.*未配置.*保存 GitHub 调度/s)
  assert.match(html, /<select id="githubRepos"[^]*<option value="org\/repo"/)
  assert.match(html, /&quot;&gt;&lt;img/)
  assert.equal(html.match(/type="checkbox" checked/g).length, 2)
  for (const enabled of [true, false]) {
    const edited = await open(
      { attachedBot, githubIntake: { enabled, repo: attack, fromAuthor: attack, events: ['pr_opened'] } },
      { ...connected, managedAutomation: { id: 'auto', name: attack, enabled } }
    )
    assert.match(edited, enabled ? /运行中/ : /已停用/)
    assert.equal(edited.includes('id="githubEnabled" type="checkbox" checked'), enabled)
    assert.match(edited, /id="githubPr" type="checkbox" checked/)
    assert.doesNotMatch(edited, /<img|id="githubIssue" type="checkbox" checked/)
    assert.equal(edited.match(/&quot;&gt;&lt;img/g).length, 5)
  }
})

test('GitHub checkbox changes only the dedicated save payload and never accepts an automation ID', async () => {
  const frame = await mount({
    config: { attachedBot: { botId: 'bot', name: 'Bot', mode: 'workflow' } },
    githubStatus: { connected: true, repoCandidates: [], managedAutomation: null }
  })
  frame.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  Object.assign(frame.elements, {
    '#githubEnabled': { id: 'githubEnabled', checked: true },
    '#githubRepo': { value: 'org/repo' },
    '#githubIssue': { checked: false },
    '#githubPr': { checked: true },
    '#githubAuthor': { value: 'dev' }
  })
  for (const enabled of [true, false]) {
    frame.elements['#githubEnabled'].checked = enabled
    frame.events.input({ target: frame.elements['#githubEnabled'] })
    const count = frame.requests.length
    frame.click({ action: 'saveGithub' })
    await new Promise(setImmediate)
    assert.equal(frame.requests[count], 'factory.github.save')
    assert.deepEqual(structuredClone(frame.payloads[count]), {
      locale: 'zh',
      enabled,
      repo: 'org/repo',
      events: ['pr_opened'],
      fromAuthor: 'dev',
      revision: 0,
      demo: false,
      sourceFile: undefined
    })
  }
  assert.equal(frame.requests.filter((name) => name === 'factory.github.save').length, 2)
  assert.ok(!frame.requests.includes('factory.config.save'))
})

test('Scheduler follows the attached Bot even with legacy model and effort settings', async () => {
  const { config } = initialState()
  config.roles.scheduler.model = 'legacy-model'
  config.roles.scheduler.effortMap.medium = 'high'
  config.attachedBot = { name: '<工厂>', agent: 'antigravity', mode: 'workflow' }
  const frame = await mount({ config })
  assert.match(frame.main.innerHTML, /调度<\/strong><span [^>]*title="antigravity">antigravity<\/span>/)
  assert.match(frame.main.innerHTML, /data-action="role" data-value="scheduler"[^>]*>跟随 Bot</)
  assert.doesNotMatch(frame.main.innerHTML, /legacy-model|<工厂>/)
  frame.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  assert.match(frame.main.innerHTML, /已跟随：&lt;工厂&gt; · antigravity/)
})

test('Map leaves the scheduler subtitle empty for an attached Bot without an agent', async () => {
  const { config } = initialState()
  config.attachedBot = { name: '工厂' }
  const { main } = await mount({ config })
  assert.match(main.innerHTML, /调度<\/strong><span [^>]*title=""><\/span>/)
})

test('Map shows the Bot default and safe thread status for unknown and inherited states', async () => {
  const { config } = initialState()
  config.roles.scheduler.effortMap.medium = null
  config.roles.planner.effortMap.medium = null
  const { main } = await mount({
    config,
    roleThreads: {
      developer: ['__proto__', 'constructor', 'new-state'].map((state) => ({ title: '安全', state }))
    }
  })
  assert.match(main.innerHTML, /<h2>调度中枢<\/h2>/)
  assert.match(main.innerHTML, /data-action="role" data-value="scheduler"[^>]*>跟随 Bot</)
  assert.match(main.innerHTML, /data-action="role" data-value="planner"[^>]*>默认</)
  assert.equal(main.innerHTML.match(/安全<\/span><small>运行中/g).length, 3)
})

test('Map distinguishes exact navigation from background and released workspace fallbacks', async () => {
  const roleThreads = { reviewer: [{ title: 'review', dispatchId: 'ctx_r' }] }
  for (const [reason, expected] of [
    ['background', '该 Worker 为后台会话（无独立前台标签），已打开所在工作区 Main'],
    ['released', '该 Worker 会话已结束回收，已打开所在工作区 Main'],
    [null, '已切换至对应线程']
  ]) {
    const focusResult = { switched: reason ? 'workspace' : 'thread', reason, workspaceName: 'Main' }
    const frame = await mount({ roleThreads, focusResult })
    frame.click({ action: 'focus', value: 'reviewer', id: '0' })
    await new Promise(setImmediate)
    assert.equal(frame['#toast'].textContent, expected)
  }
})

const decisionOrder = {
  id: 'risk"<img>',
  title: '工单 <img>',
  difficulty: 'hard',
  stage: 'needs-you',
  highRisk: true,
  candidateSha: 'abcdef0123456789',
  needsYouCard: {
    orcaItemNumber: 16,
    context: '审查 <img> & SHA abcdef0123',
    question: '批准 "<img>"？',
    options: [
      { action: 'approve', label: '放行 <img>', detail: '允许 <img>', recommended: true },
      { action: 'rework', label: '打回重修', detail: '退回开发' },
      { action: 'cancel', label: '取消工单', detail: '停止推进' }
    ]
  }
}
test('decision card escapes text, retains a draft on refresh, opens home and submits one guarded answer', async () => {
  const frame = await mount({
    config: { attachedBot: { mode: 'workflow', botId: 'a', name: '调度' } },
    orders: [decisionOrder],
    roleThreads: { scheduler: [{ kind: 'bot-chat', title: '主聊天', botChatId: 'home' }] },
    webhookConfigured: true
  })
  frame.click({ action: 'tab', value: 'loop' })
  await new Promise(setImmediate)
  const html = frame.main.innerHTML
  assert.match(html, /高危审批[^]*调度主聊天[^]*已同步 Orca 原生决策卡 #16/)
  assert.match(html, /审查 &lt;img&gt; &amp; SHA abcdef0123[^]*批准 &quot;&lt;img&gt;&quot;？/)
  assert.match(html, /补充说明（可选）[^]*放行 &lt;img&gt;[^]*推荐[^]*允许 &lt;img&gt;/)
  assert.equal(html.match(/data-action="resolve"/g).length, 3)
  assert.doesNotMatch(html, /<img>|textarea/)
  frame.click({ action: 'focus', value: 'scheduler', id: '0' })
  await new Promise(setImmediate)
  assert.equal(frame.payloads.at(-1).botChatId, 'home')
  const { id } = decisionOrder
  const note = '请补证据 "<img>"'
  frame.events.input({ target: { name: 'note', dataset: { id }, value: note } })
  await frame.events.poll()
  assert.match(frame.main.innerHTML, /value="请补证据 &quot;&lt;img&gt;&quot;"/)
  frame.click({ action: 'resolve', value: 'rework', id })
  frame.click({ action: 'resolve', value: 'approve', id })
  await new Promise(setImmediate)
  assert.equal(frame.dialog.open, false)
  assert.equal(frame.requests.filter((n) => n === 'factory.order.resolve').length, 1)
  const payload = frame.payloads[frame.requests.indexOf('factory.order.resolve')]
  assert.equal(payload.note, note)
  assert.equal(payload.action, 'rework')
  assert.equal(payload.id, id)
  assert.equal(payload.revision, 0)
  assert.ok(payload.eventId)
  assert.equal(frame.requests.at(-1), 'factory.webhook.test')
  assert.equal(frame.payloads.at(-1).intent, 'wake')
  assert.equal(frame.payloads.at(-1).note, undefined)
})

test('only cancel needs an explicit second click and observation never sends a decision', async () => {
  const { id } = decisionOrder
  const frame = await mount({ orders: [decisionOrder] })
  const confirm = { hidden: true, querySelector: () => ({ focus() {} }) }
  const button = {
    dataset: { action: 'resolve', value: 'cancel', id },
    closest: () => ({ querySelector: () => confirm })
  }
  frame.events.click({ target: { closest: () => button } })
  await new Promise(setImmediate)
  assert.equal(confirm.hidden, false)
  assert.deepEqual(frame.requests, ['factory.snapshot'])
  frame.click({ action: 'confirmCancel', id })
  await new Promise(setImmediate)
  assert.equal(frame.payloads[1].action, 'cancel')
  assert.ok(!('note' in frame.payloads[1]))
  for (const value of ['approve', 'rework']) {
    const live = await mount({ orders: [decisionOrder] })
    live.click({ action: 'resolve', value, id })
    await new Promise(setImmediate)
    assert.equal(live.payloads[1].action, value)
    assert.equal(live.dialog.open, false)
    assert.ok(!('note' in live.payloads[1]))
  }
  const read = await mount({ orders: [decisionOrder], config: { attachedBot: { mode: 'observe' } } })
  read.click({ action: 'tab', value: 'loop' })
  await new Promise(setImmediate)
  assert.match(read.main.innerHTML, /disabled data-action="resolve"/)
  read.click({ action: 'resolve', value: 'approve', id })
  await new Promise(setImmediate)
  assert.deepEqual(read.requests, ['factory.snapshot'])
})

test('bootstrap escapes repository options, Bot fields and errors, and disables unavailable targets', async () => {
  const attack = '"><img src=x onerror=alert(1)>'
  const bootstrap = {
    botId: 'bot',
    isLocal: true,
    revision: 0,
    skillStatus: 'missing',
    automation: { exists: false },
    repoCandidates: [{ path: '/' + attack, name: attack }]
  }
  const open = async (patch, demo = false) => {
    const frame = await mount({
      bots: [{ id: 'bot', name: attack, purpose: attack }],
      bootstrap: { ...bootstrap, ...patch },
      demo
    })
    frame.click({ action: 'tab', value: 'config' })
    await new Promise(setImmediate)
    assert.doesNotMatch(frame.main.innerHTML, /<img/)
    return frame.main.innerHTML
  }
  const html = await open({})
  assert.match(html, /name="repoPath"[^]*value="\/&quot;&gt;&lt;img[^]*>&quot;&gt;&lt;img/)
  assert.match(html, /半自动起步[^]*全自动流转[^]*一键套用流水线/)
  assert.match(html, /独立工单库[^]*未安装[^]*未创建[^]*待粘贴 Copy URL/)
  assert.match(await open({ workflowBound: true, skillStatus: 'outdated' }), /一键补齐 \/ 同步[^]*需更新/)
  assert.match(
    await open({
      workflowBound: true,
      skillStatus: 'current',
      automation: { exists: true },
      webhookConfigured: true
    }),
    /重新同步配置/
  )
  assert.match(await open({ isLocal: false, reason: attack }), /data-action="bootstrap" disabled[^]*&lt;img/)
  assert.match(await open({}, true), /data-action="bootstrap" disabled[^]*演示模式/)
})

test('Git checks clear previous colors while loading, on error and when deselected', async () => {
  const frame = await mount({
    bootstrapStatus: () => {
      throw new Error('未授权 <img>')
    }
  })
  const result = { className: 'amber' }
  frame.elements['#gitResult'] = result
  frame.elements['[name=botId]'] = { value: 'bot' }
  const select = (value) => frame.events.input({ target: { name: 'repoPath', value } })
  const pending = select('/outside')
  assert.equal(result.className, '')
  await pending
  assert.equal(result.className, 'red')
  assert.equal(result.innerHTML, '未授权 &lt;img&gt;')
  await select('')
  assert.equal(result.className, '')
  assert.equal(result.textContent, '')
})

test('remote Map uses seven calendar days and Loop, Config and the host badge escape projected values', async () => {
  const { projectLedger } = await import('../src/remote-ledger.ts')
  const attack = '<img src=x onerror=alert(1)>'
  const environment = 'Host ' + attack
  const attachedBot = {
    botId: 'r',
    name: 'Remote ' + attack,
    mode: 'workflow',
    isLocal: false,
    transport: 'remote-items',
    environment
  }
  const items = [0, 6, 7, 15].map((age, i) => {
    const date = new Date()
    date.setDate(date.getDate() - age)
    return { number: i + 1, status: 'done', title: 'delivered', updatedAt: date.toISOString() }
  })
  items.push({
    number: 6,
    status: 'needs_you',
    title: attack,
    question: 'Ship ' + attack + '?',
    options: [{ label: 'yes' + attack, detail: 'check ' + attack }, 'no']
  })
  const { orders } = projectLedger(initialState(), items, environment)
  const frame = await mount({
    orders,
    config: { attachedBot },
    bots: [{ id: 'r', name: attachedBot.name, environment }],
    bootstrap: {
      botId: 'r',
      environment,
      isLocal: false,
      skillStatus: 'current',
      workflowBound: true,
      automation: { exists: true },
      webhookConfigured: true,
      repoCandidates: [{ id: 'p', name: attack }]
    },
    workspaces: [{ id: 'wt', name: 'Feature ' + attack, hostId: environment, kind: 'worktree' }],
    models: [{ agent: 'codex', model: 'remote-' + attack, efforts: ['high'] }]
  })
  assert.match(frame.header.parts.remote.textContent, /远端 · Host <img/)
  assert.match(frame.main.innerHTML, /近 7 天合并[^]*?class="orange">2</)
  assert.match(frame.main.innerHTML, /Feature &lt;img/)
  assert.doesNotMatch(frame.main.innerHTML, /data-action="adopt"|<img /)
  frame.click({ action: 'tab', value: 'loop' })
  await new Promise(setImmediate)
  assert.match(frame.main.innerHTML, /原生决策卡 #6[^]*yes&lt;img[^]*Ship &lt;img/)
  assert.match(frame.main.innerHTML, /data-action="resolve"/)
  assert.doesNotMatch(frame.main.innerHTML, /<img /)
  frame.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  assert.match(frame.main.innerHTML, /\[远端 · Host &lt;img/)
  assert.match(frame.main.innerHTML, /远端策略与规程[^]*已内嵌唤醒规则[^]*--environment Host &lt;img/)
  assert.match(frame.main.innerHTML, /remote-&lt;img/)
  assert.doesNotMatch(frame.main.innerHTML, /调度 Skill|<img /)
})

for (const [locale, lang, map, loop, config, guide, note, recommended] of [
  ['en-US', 'en', 'Dispatch hub', 'Delivery pipeline', 'Scheduling rules', 'Set up Relaypod', 'Add a note', 'Recommended'],
  ['fr-FR', 'en', 'Dispatch hub', 'Delivery pipeline', 'Scheduling rules', 'Set up Relaypod', 'Add a note', 'Recommended'],
  ['ja-JP', 'ja', '司令塔', '納品パイプライン', 'スケジュール設定', 'Relaypod を設定', '補足', '推奨'],
  ['zh-Hans', 'zh-CN', '调度中枢', '交付流水线', '调度规则', '尚未启用 Relaypod', '补充说明', '推荐']
]) {
  test(locale + ' renders the board, decisions and isolated guide with escaped parameters', async () => {
    const attack = '"><img src=x onerror=alert(1)>'
    const attachedBot = { botId: 'a', name: attack, mode: 'workflow', agent: attack }
    const frame = await mount({ locale, orders: [decisionOrder], config: { attachedBot } })
    assert.equal(frame.root.lang, lang)
    assert.ok(frame.main.innerHTML.includes(map))
    const select = async value => {
      frame.click({ action: 'tab', value })
      await new Promise(setImmediate)
      assert.doesNotMatch(frame.main.innerHTML + frame.header.innerHTML, /<img/)
    }
    await select('loop')
    for (const text of [loop, note, recommended, '批准 &quot;&lt;img&gt;&quot;？', '#16'])
      assert.ok(frame.main.innerHTML.includes(text), text)
    await select('config')
    assert.ok(frame.main.innerHTML.includes(config))
    const isolated = await mount({
      locale,
      focusedBot: { id: 'b', name: attack, isLocal: true, attached: false },
      config: { attachedBot }
    })
    assert.equal(isolated.main.className, 'guide')
    assert.ok(isolated.main.innerHTML.includes(guide))
    assert.match(isolated.main.innerHTML, /&quot;&gt;&lt;img/)
    assert.doesNotMatch(isolated.main.innerHTML, /<img/)
    for (const payload of [...frame.payloads, ...isolated.payloads]) assert.equal(payload.locale, lang.split('-')[0])
  })
}

test('visibility and explicit refresh detect locale changes, even on a cached board with a decision draft', async () => {
  const frame = await mount({ locale: 'en', orders: [decisionOrder], config: { attachedBot: { name: 'Test', mode: 'workflow' } }, liveBotWork: { items: [], workers: [] } })
  frame.click({ action: 'tab', value: 'loop' })
  await new Promise(setImmediate)
  frame.events.input({ target: { name: 'note', dataset: { id: decisionOrder.id }, value: 'draft <script>' } })
  await frame.switchLocale('ja_JP')
  assert.equal(frame.root.lang, 'ja')
  assert.match(frame.main.innerHTML, /納品パイプライン[^]*draft &lt;script&gt;/)
  await frame.switchLocale('de-DE')
  assert.match(frame.main.innerHTML, /Delivery pipeline[^]*draft &lt;script&gt;/)
  assert.equal(frame.payloads.at(-1).locale, 'en')
})

test('merge card cycles in three languages and survives polling and factory updates', async () => {
  for (const [locale, headings, chips] of [
    ['zh', ['近 7 天合并', '近 30 天合并', '全部合并', '今日合并'], ['7天', '30天', '全部', '今天']],
    ['en', ['Merged · Last 7 days', 'Merged · Last 30 days', 'Merged · All time', 'Merged · Today'], ['7d', '30d', 'All time', 'Today']],
    ['ja', ['過去 7 日間のマージ', '過去 30 日間のマージ', '全期間のマージ', '今日のマージ'], ['7日', '30日', '全期間', '今日']]
  ]) {
    const frame = await mount({ locale, liveBotWork: { items: [], workers: [] } })
    const { main, snapshot, events } = frame
    const month = snapshot.stats.mergeWindows['30d']
    month.buckets[0].label = '"><img src=x>&'
    for (const [i, key] of ['7d', '30d', 'all', 'today', '7d'].entries()) {
      if (i) {
        frame.click({ action: 'mergeRange' })
        await new Promise(setImmediate)
      }
      assert.ok(main.innerHTML.includes('data-range="' + key + '"'))
      assert.ok(main.innerHTML.includes('<small>' + headings[i % 4] + '</small>'))
      assert.ok(main.innerHTML.includes('>' + chips[i % 4] + ' ↻'))
      assert.match(main.innerHTML, /data-action="mergeRange"[^>]*title="[^"]+" aria-label="[^"]+"/)
      const cells = main.innerHTML.match(/class="heat-cell lv[0-3]"/g)
      assert.equal(cells.length, [7, 30, 12, 6][i % 4])
      assert.equal(main.innerHTML.match(/class="heat-tick is-now"/g)?.length ?? 0, ['today', '7d'].includes(key) ? 1 : 0)
      assert.equal(main.innerHTML.match(/<i class="lv[0-3]"/g).length, 4)
      if (key === 'today') {
        assert.match(main.innerHTML, /00:00–04:00/)
        assert.match(main.innerHTML, /20:00–24:00/)
        assert.match(main.innerHTML, />00h<[^]*>04h<[^]*>08h<[^]*>12h<[^]*>16h<[^]*>20h</)
      }
      if (i !== 1) continue
      for (const count of [3, 4]) {
        month.total = month.buckets[0].count = count
        if (count === 3) await events.poll()
        else {
          events['factory.updated']()
          await events.updated()
        }
        assert.match(main.innerHTML, /data-range="30d"/)
        assert.ok(main.innerHTML.includes('<strong class="orange">' + count + '</strong>'))
        assert.match(main.innerHTML, /&quot;&gt;&lt;img src=x&gt;&amp;/)
        assert.doesNotMatch(main.innerHTML, /<img src=x>/)
      }
    }
  }
})

test('heatmap uses relative intensity, localized civil weekdays and counts only dated activity', async () => {
  for (const [locale, friday, today, summary] of [
    ['en', 'Fri', 'Today', '3/7 active days'],
    ['zh', '五', '今', '活跃 3/7 天'],
    ['ja', '金', '今日', '稼働 3/7 日']
  ]) {
    const { main, snapshot, events } = await mount({ locale, liveBotWork: { items: [], workers: [] } })
    const window = snapshot.stats.mergeWindows['7d']
    window.total = 6
    window.buckets = [1, 2, 3, 0, 0, 0, 0].map((count, i) => ({ count, label: '2024-03-0' + (i + 1) }))
    await events.poll()
    assert.ok(main.innerHTML.includes('>' + friday + '</span>'))
    assert.ok(main.innerHTML.includes('is-now">' + today + '</span>'))
    assert.ok(main.innerHTML.includes(summary))
    for (const n of [0, 1, 2, 3])
      assert.ok(main.innerHTML.includes('heat-cell lv' + n + '">' + (n || '') + '</span>'))
  }
})

test('only live Worker rows expose steering and Loop escapes anomaly titles and identifiers', async () => {
  const threads = ['working', 'waiting', 'done', 'blocked'].map((state, i) =>
    ({ state, title: 'Worker', dispatchId: 'ctx_' + i, kind: 'worker' }))
  const frame = await mount({ locale: 'en', roleThreads: { developer: threads } })
  assert.equal(frame.main.innerHTML.match(/data-action="steer"/g).length, 1)
  assert.match(frame.main.innerHTML, /data-action="steer" data-id="ctx_0"/)
  const id = 'a"><img src=x>'
  frame.snapshot.orders.push({ id, title: '<img src=x>', stage: 'building', difficulty: 'easy' })
  frame.click({ action: 'tab', value: 'loop' })
  await new Promise(setImmediate)
  assert.doesNotMatch(frame.main.innerHTML, /class="card stack anomalies"/)
  frame.snapshot.anomalies = [{ orderId: id, kind: 'stale_dispatch' }]
  frame.click({ action: 'refresh' })
  await new Promise(setImmediate)
  assert.doesNotMatch(frame.main.innerHTML, /<img/)
  assert.match(frame.main.innerHTML, /&lt;img src=x&gt;/)
  assert.equal(frame.main.innerHTML.match(/data-action="reconcile"/g).length, 2)
  frame.click({ action: 'reconcile', value: 'planned', key: 'stale_dispatch', id })
  await new Promise(setImmediate)
  const index = frame.requests.indexOf('factory.order.reconcile')
  assert.equal(frame.payloads[index].expectedRevision, 0)
  assert.equal(frame.payloads[index].id, id)
})

test('remote Map and Loop scope navigation to the board and keep tabs responsive', async () => {
  const environment = 'Paired'
  const attachedBot = { botId: 'paired', mode: 'observe', name: 'Test', transport: 'remote-items', environment }
  const worker = { kind: 'worker', title: 'Run', state: 'working', dispatchId: 'ctx_r', terminalId: null,
    workspaceId: 'wt' }
  const order = { id: 'one', stage: 'building', title: 'Run', difficulty: 'medium', dispatchId: 'ctx_r',
    worktree: { workspaceId: 'wt', name: 'tree "<img>' }, worktreeStillAlive: false }
  const pending = { 'factory.order.openWorkspace': Promise.withResolvers() }
  const frame = await mount({ config: { attachedBot }, roleThreads: { developer: [worker] },
    workspaces: [{ id: 'wt', name: 'tree', kind: 'worktree', active: true }],
    orders: [order, { ...order, id: 'two', worktree: null }], focusResult: { switched: 'thread' }, pending })
  const button = () => frame.main.innerHTML.match(/<button [^>]*data-action="workspace"[^>]*>/)?.[0]
  assert.ok(button())
  assert.doesNotMatch(button(), /disabled/)
  frame.click({ action: 'workspace', value: 'wt' })
  assert.equal(frame.requests.at(-1), 'factory.order.openWorkspace')
  assert.deepEqual({ ...frame.payloads.at(-1) }, { environment, locale: 'zh', workspaceId: 'wt' })
  frame.click({ action: 'tab', value: 'loop' })
  assert.match(frame.main.innerHTML, /data-action="workspace"[^>]*data-id="one"/)
  assert.match(frame.main.innerHTML, /data-action="workspace"[^>]*data-id="two"/)
  assert.doesNotMatch(button(), /disabled|<img>/)
  pending['factory.order.openWorkspace'].resolve({ switched: 'thread' })
  await new Promise(setImmediate)
  for (const click of [{ action: 'workspace', id: 'one', value: 'wt' }, { action: 'workspace', id: 'two' },
    { action: 'focus', value: 'developer', id: '0' }]) {
    frame.click(click)
    await new Promise(setImmediate)
    assert.equal(frame.requests.at(-1), 'factory.worker.focus')
    assert.equal(frame.payloads.at(-1).environment, environment)
    assert.equal(frame.payloads.at(-1).dispatchId, 'ctx_r')
    assert.equal(frame['#toast'].textContent, '已切换至对应线程')
  }
})

test('remote Config and both header shortcuts send the same scoped save request', async () => {
  const attachedBot = { botId: 'paired', environment: 'Paired', transport: 'remote-items', mode: 'workflow' }
  const frame = await mount({ config: { attachedBot } })
  for (const [key, value] of [['mode', 'auto'], ['mergePolicy', 'auto-merge-after-review']]) {
    frame.click({ action: 'switch', key, value })
    await new Promise(setImmediate)
  }
  frame.click({ action: 'tab', value: 'config' })
  await new Promise(setImmediate)
  frame.events.submit({ preventDefault() {} })
  await new Promise(setImmediate)
  const saves = frame.payloads.filter((_, i) => frame.requests[i] === 'factory.config.save')
  assert.equal(saves.length, 3)
  assert.equal(saves[0].config.mode, 'auto')
  assert.equal(saves[1].config.mergePolicy, 'auto-merge-after-review')
  assert.ok(saves[2].config.roles.developer)
  for (const request of saves) {
    assert.equal(request.environment, attachedBot.environment)
    assert.equal(request.demo, false)
    assert.equal(request.revision, frame.snapshot.revision)
  }
})

test('GitHub picker mirrors manual edits and preserves draft revision across repo refresh', async () => {
  const frame = await mount({
    config: { attachedBot: { botId: 'bot', name: 'Bot', mode: 'workflow' },
      githubIntake: { repo: 'ORG/REPO', enabled: true, events: ['issue_opened'] } },
    githubStatus: { connected: true, accounts: ['Org'], repoCandidates: ['org/repo'],
      repoEntries: [{ nameWithOwner: 'org/repo', source: 'orca-repo', isPrivate: true }] }
  })
  frame.click({ action: 'tab', value: 'config' })
  assert.match(frame.main.innerHTML, /Org[^]*refreshGithub[^]*value="org\/repo" selected[^]*私有[^]*工作区/)
  await new Promise(setImmediate)
  const picker = { id: 'githubRepos', value: 'org/repo' }
  const input = { id: 'githubRepo', value: '' }
  Object.assign(frame.elements, {
    '#githubRepos': picker, '#githubRepo': input, '#githubEnabled': { checked: true },
    '#githubIssue': { checked: true }, '#githubPr': { checked: false }, '#githubAuthor': { value: '' }
  })
  frame.events.input({ target: picker })
  assert.equal(input.value, 'org/repo')
  input.value = 'org/custom'
  frame.events.input({ target: input })
  assert.equal(picker.value, '')
  frame.snapshot.revision++
  frame.click({ action: 'refreshGithub' })
  await new Promise(setImmediate)
  assert.equal(frame.payloads.at(-1).refreshGithub, true)
  frame.click({ action: 'tab', value: 'loop' })
  frame.click({ action: 'tab', value: 'config' })
  assert.match(frame.main.innerHTML, /id="githubRepo"[^>]+value="org\/custom"/)
  frame.click({ action: 'saveGithub' })
  assert.equal(frame.payloads[frame.requests.indexOf('factory.github.save')].revision, 0)
})

test('native drafts survive a changed poll, escape every field and reset on a new event', async () => {
  const attack = '"><img onerror=alert(1)>'
  const q = { itemNumber: 37, eventId: 'e3', gist: attack + 'x'.repeat(240) + 'tail', text: '',
    links: [1,2,3].map(i => ({ title: attack + i, state: 'completed', kind: 'pr' })),
    decisions: [false, true].map(multi => ({ multi, question: attack, replies: [
      { label: attack, detail: attack, recommended: true }, { label: 'Second' }
    ] })) }
  const order = { ...decisionOrder, id: 'native', nativeQuestion: q, title: attack }
  const frame = await mount({ orders: [order], webhookConfigured: true,
    pending: { 'factory.item.answer': { promise: Promise.resolve({ sent: true }) } },
    config: { attachedBot: { mode: 'workflow', botId: 'bot' } } })
  frame.click({ action: 'tab', value: 'loop' })
  const markup = () => frame.main.innerHTML
  assert.doesNotMatch(markup(), /<img|xtail|data-action="resolve"/)
  assert.match(markup(), /★/)
  const click = (action, key, value) => frame.click({ action, key, value, id: 'native' })
  click('nativeContext')
  click('nativeLinks')
  click('nativeChoice', '0', '1')
  click('nativeChoice', '0', '2')
  click('nativeChoice', '1', '1')
  click('nativeChoice', '1', '2')
  frame.events.input({ target: { name: 'nativeText', dataset: { id: 'native', key: '1' }, value: attack } })
  assert.equal(frame.requests.length, 1)
  frame.snapshot.revision++
  await frame.events.poll()
  assert.equal(markup().match(/aria-pressed="true"/g).length, 3)
  assert.match(markup(), /xtail/)
  assert.match(markup(), /&lt;img onerror=alert\(1\)&gt;3/)
  assert.match(markup(), /&gt;<\/textarea>/)
  assert.doesNotMatch(markup(), /<img/)
  click('nativeChoice', '1', '1')
  click('nativeSend')
  await new Promise(setImmediate)
  const payload = frame.payloads[frame.requests.indexOf('factory.item.answer')]
  assert.equal(payload.questionEventId, 'e3')
  assert.match(frame['#toast'].textContent, /Webhook.*Bot.*Orca/)
  assert.doesNotMatch(markup(), /aria-pressed="true"|&gt;<\/textarea>/)
  assert.deepEqual(JSON.parse(JSON.stringify(payload.answers)), [{ choices: [2], text: '' }, { choices: [2], text: attack }])
  click('nativeChoice', '0', '2')
  order.nativeQuestion = { ...q, eventId: 'e4', decisions: [], gist: '', text: attack }
  frame.snapshot.webhookConfigured = false
  await frame.events.poll()
  assert.doesNotMatch(markup(), /<img|aria-pressed="true"|nativeSend/)
  assert.match(markup(), /&lt;img.*[^]*<textarea[^>]*><\/textarea>[^]*nativeCopy/)
  frame.events.input({ target: { name: 'nativeText', dataset: { id: 'native', key: '0' }, value: 'Open reply' } })
  click('nativeCopy')
  await new Promise(setImmediate)
  assert.deepEqual(frame.copied, ['[item:#37 event:e4]\n\nOpen reply'])
})

test('observe supports formatted copy and never sends', async () => {
  const nativeQuestion = { itemNumber: 15, eventId: 'e15', gist: '', text: 'Background\nTarget?\n1. Web\n2. Mobile',
    links: [], decisions: [{ question: 'Target?', multi: true, replies: [{ label: 'Web' }, { label: 'Mobile' }] }] }
  const frame = await mount({ orders: [{ ...decisionOrder, id: 'item', nativeQuestion }],
    config: { attachedBot: { mode: 'observe', botId: 'bot' } }, webhookConfigured: true })
  frame.click({ action: 'tab', value: 'loop' })
  assert.doesNotMatch(frame.main.innerHTML, /nativeSend|1\. Web/)
  assert.match(frame.main.innerHTML, /Background/)
  for (const value of ['1','2']) frame.click({ action: 'nativeChoice', id: 'item', key: '0', value })
  frame.events.input({ target: { name: 'nativeText', dataset: { id: 'item', key: '0' }, value: 'Extra' } })
  frame.click({ action: 'nativeSend', id: 'item' })
  frame.click({ action: 'nativeCopy', id: 'item' })
  await new Promise(setImmediate)
  assert.deepEqual(frame.requests, ['factory.snapshot'])
  assert.deepEqual(frame.copied, ['[item:#15 event:e15]\n\nTarget?\n1. Web\n2. Mobile\nExtra'])
})
