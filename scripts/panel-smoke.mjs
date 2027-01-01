import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { demoState, demoSpaces, translateDemo } from '../test/fixtures/board.ts'
import { initialState, transition } from '../src/core/state-machine.ts'
import { deliveryWindows, readState, snapshotStats, updateState } from '../src/core/store.ts'
import { associate, install } from '../worker.ts'
import { loadModels } from '../src/bridge.ts'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
const require = createRequire(import.meta.url)
// Optional visual QA with an existing Playwright and Chrome installation.
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright')
const requests = {}
// Keep QA fixtures and local paths out of the published screenshots.
const shots = process.env.RELAYPOD_SHOTS ?? process.env.FACTORY_SHOTS ?? mkdtempSync(join(tmpdir(), 'relaypod-shots-'))
if (shots) console.log('Screenshot directory', shots)
const models =
  (process.env.RELAYPOD_LIVE_MODELS ?? process.env.FACTORY_LIVE_MODELS)
    ? await loadModels()
    : [
        {
          agent: 'codex',
          model: 'gpt-6.3-astra',
          label: 'Astra',
          efforts: ['low', 'medium', 'high', 'xhigh']
        },
        {
          agent: 'antigravity',
          model: 'gemini-4-neon',
          label: 'Neon',
          efforts: ['low', 'medium', 'high', 'xhigh']
        }
      ]
const space = {
  id: 'w1',
  kind: 'worktree',
  name: 'feature/sidebar',
  branch: 'feature/' + 'long-name'.repeat(20),
  hostId: 'ssh:' + 'long-host'.repeat(10),
  path: '/tmp/fake',
  status: { state: 'working' }
}
const dir = mkdtempSync(join(tmpdir(), 'relaypod-view-'))
const stateFile = join(dir, 'state.json')
const workspaces = [space]
const events = {}
const secrets = new Map()
const deliveries = []
const instructions = []
const github = {
  connected: false,
  managedAutomation: null,
  accounts: ['org', 'long'.repeat(9)],
  repoEntries: [{ nameWithOwner: 'org/repo', source: 'orca-repo', isPrivate: true }],
  repoCandidates: ['org/repo', 'org/' + 'abcdefghij'.repeat(10), 'x"><img src=x>'],
  stale: false
}
const githubSaves = []
const automationCalls = []
const hooks = []
let remoteRule
const smokeBot = join(dir, '.orca', 'bots', 'smoke-folder')
mkdirSync(smokeBot, { recursive: true })
writeFileSync(join(smokeBot, 'bot.json'), JSON.stringify({ id: 'smoke' }))
const host = {
  settings: { get: async () => stateFile, set: async () => {}, onDidChange: () => ({ dispose() {} }) },
  storage: { get: async () => null, set: async () => {} },
  log: console.log,
  secrets: {
    get: async (key) => secrets.get(key) ?? null,
    set: async (key, value) => {
      secrets.set(key, value)
    }
  },
  panels: {
    handle: (key, fn) => {
      requests[key] = fn
    },
    post() {}
  },
  commands: { register() {} },
  events: {
    on(name, handler) {
      events[name] = handler
    }
  },
  host: {
    call: async (m) =>
      m === 'workspace.list'
        ? { workspaces }
        : m === 'agents.list'
          ? { agents: [{ agent: 'codex', title: '独立审查', state: 'working' }] }
          : m === 'secrets.protection'
            ? { status: 'os-keyring' }
            : { ok: true }
  }
}
const stop = await install(
  host,
  {
    listGhRepos: async () => [],
    listMergedPrTimes: async () => { throw Error('unexpected live request') },
    queryCli: async (args) => {
      if (args[1] === 'worker-list') return { result: { workers: [] } }
      if (args[1] === 'worker-show') return { result: { worker: { dispatchId: args[3] } } }
      if (args[1] === 'send') {
        instructions.push(args)
        return { ok: true, result: { messageId: 'msg_1' } }
      }
      if (args.includes('--environment')) {
        assert.equal(args[args.indexOf('--environment') + 1], 'Remote Host <img>')
        if (args[0] === 'webhooks')
          return {
            result: {
              hooks: remoteRule ? [{ automationId: 'wake', automationName: 'Relaypod 调度唤醒' }] : []
            }
          }
        if (args[0] === 'agent')
          return { result: [{ agent: 'codex', models: [{ id: 'remote-model', efforts: ['high'] }] }] }
        if (args[0] === 'repo')
          return { result: { repos: [{ id: 'repo', name: 'repo<img>', path: '/remote/path' }] } }
        if (args[0] === 'worktree')
          return { result: { worktrees: [{ id: 'wt', name: 'wt<img>', state: 'working' }] } }
        if (args[0] === 'bot')
          return {
            result: {
              items:
                args[1] === 'item'
                  ? [
                      {
                        number: 2,
                        title: 'Review <img>',
                        status: 'needs_you',
                        question: '通过 <img>?',
                        options: ['接受<img>', '打回']
                      },
                      { number: 3, title: 'Done', status: 'done', updatedAt: Date.now() }
                    ]
                  : []
            }
          }
        if (args[1] === 'trigger-options') return { result: { connected: ['github'] } }
        if (args[1] === 'list') return { result: { automations: remoteRule ? [remoteRule] : [] } }
        assert.equal(args[1], 'create')
        remoteRule = { id: 'wake', on: args[args.indexOf('--on') + 1], bot: { botId: 'remote' }, enabled: true, prompt: args[args.indexOf('--prompt') + 1] }
        return { result: { automation: remoteRule } }
      }
      if (args[0] === 'repo')
        return {
          result: { repos: [{ id: 'repo', path: dir, displayName: '<img src=x>' + 'project'.repeat(30) }] }
        }
      if (args[0] === 'webhooks') return { result: { hooks: hooks.filter((h) => h.botId === args[3]) } }
      if (args[1] === 'list') {
        const create = automationCalls.find(a => a[1] === 'create')
        if (!create) return { result: { automations: [] } }
        return { result: { automations: [{ id: 'a', botId: create[3],
          on: create[create.indexOf('--on') + 1], prompt: create[create.indexOf('--prompt') + 1] }] } }
      }
      automationCalls.push(args)
      if (args[1] === 'trigger-options') return { result: {} }
      assert.equal(args[1], 'create')
      hooks.push({ botId: args[3], automationName: 'Relaypod 调度唤醒', automationId: 'a', hookId: 'h' })
      return { result: { automation: { id: 'a' } } }
    },
    loadModels: async () => models,
    loadBots: async () => [
      { id: 'smoke', name: '演练', agent: 'antigravity', purpose: '测试观测' },
      { id: 'remote', name: '远端 <img>', agent: 'codex', server: 'Remote Host <img>' },
      { id: 'other', name: '新 Bot <img>' + 'long-name'.repeat(10), agent: null, purpose: '待接入' }
    ],
    loadBotGithubStatus: async () => github,
    syncGithubAutomation: async ({ intake }) => {
      githubSaves.push(intake)
      github.managedAutomation = {
        id: 'smoke-auto',
        name: 'Relaypod · GitHub 自动调度 (org/repo)',
        enabled: intake.enabled
      }
      return github.managedAutomation
    },
    loadBotHomeSession: async () => 'home',
    inspectWorkerHandle: async () => ({
      handles: ['orca_session_id:smoke'],
      surface: 'background',
      released: false,
      worktreeId: null
    }),
    switchTerminal: async (handle) => ({ navigated: handle === 'orca_session_id:smoke' }),
    loadBotRuntime: async () => ({
      items: [
        { number: 1, title: '审查', status: 'in_progress', dispatchIds: ['ctx_review'] },
        { number: 2, title: '验收确认', status: 'needs_you', dispatchIds: [] }
      ],
      workers: [
        {
          title: 'Review ' + 'long-title'.repeat(25),
          agent: 'reviewer',
          state: 'working',
          id: 'review',
          dispatchId: 'ctx_review',
          workspace: 'w1'
        }
      ],
      stale: false
    }),
    revealBoard: async () => {},
    trigger: async (url, intent) => {
      deliveries.push({ url, intent })
      return { status: 202 }
    }
  },
  dir
)
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--disable-background-networking']
})
try {
  const deviceScaleFactor = Number(process.env.RELAYPOD_DPR ?? 2)
  const p = await browser.newPage({ viewport: { width: 320, height: 890 }, deviceScaleFactor })
  p.setDefaultTimeout(4000)
  const errors = []
  p.on('pageerror', (err) => errors.push(err.message))
  let scenario, seeded
  function fixtureBoard(snapshot, locale) {
    const state = translateDemo(readState(stateFile), locale)
    const question = demoState(seeded, locale).orders.at(-1)
    state.orders.push(question)
    const { orders, workspaces } = associate(state, demoSpaces, locale)
    const roleThreads = { scheduler: [{ kind: 'bot-chat', title: 'Studio', state: 'working' }],
      planner: [], developer: [], reviewer: [], acceptance: [] }
    for (const order of orders) {
      if (order.stage === 'merged' || order.stage === 'needs-you' || order.cancelledAt) continue
      const role = order.stage === 'planned' ? 'planner' : order.stage === 'building' ? 'developer'
        : order.reviewedSha ? 'acceptance' : 'reviewer'
      roleThreads[role].push({ kind: 'worker', title: order.title, state: 'working' })
    }
    const config = { ...snapshot.config }
    if (snapshot.bots) config.attachedBot = { botId: 'fixture', name: 'Studio', mode: 'workflow' }
    const repoEntries = ['board', 'tools'].map((name, i) => ({ nameWithOwner: 'demo/' + name, owner: 'demo',
      source: i ? 'gh' : 'orca-repo', isPrivate: !!i }))
    return { ...snapshot, config, orders, workspaces, agents: [], roleThreads, anomalies: [],
      concurrency: { runningWorkers: 5, limit: 5 }, stats: snapshotStats(orders), bots: [], bootstrap: null,
      githubStatus: { connected: true, accounts: ['demo'], repoEntries, stale: false } }
  }
  await p.exposeFunction('rpc', async (name, data) => {
    assert.ok(['zh', 'en', 'ja'].includes(data.locale))
    if (name === 'factory.update.check') return { currentVersion: '1.3.0', installKind: 'dev', status: 'dev' }
    if (name === 'factory.update.apply') throw Error('unexpected update')
    if (seeded && name === 'factory.github.merges')
      return { prMergeWindows: deliveryWindows([Date.now(), Date.now() - 86400000]) }
    if (seeded && name === 'factory.snapshot') delete data.ifNoneMatch
    let result = await requests[name](data)
    if (name !== 'factory.snapshot' || result.unchanged) return result
    assert.equal(result.locale, data.locale)
    if (seeded) result = fixtureBoard(result, data.locale)
    if (!scenario) return result
    if (scenario.attachedBot) return {
      ...result, focusedBot: null,
      config: { ...result.config, attachedBot: scenario.attachedBot },
      liveBotWork: { items: [], workers: [], stale: scenario.stale }
    }
    const remote = scenario === 'remote-guide'
    const attached = scenario === 'connected'
    const bot = { id: 'fixture', name: 'Studio', agent: 'codex', isLocal: !remote, attached,
      environment: remote ? 'Remote Host' : null, serverName: remote ? 'Remote Host' : null }
    return {
      ...result, bots: [bot], focusedBot: bot,
      ...(attached && {
        anomalies: [{ orderId: '5020', kind: 'stale_dispatch' }, { orderId: '5021', kind: 'missing_worktree' }],
        roleThreads: { ...result.roleThreads, reviewer: [
          { kind: 'worker', title: 'Review', state: 'working', dispatchId: 'ctx_review',
            startedAt: Date.now() - 4320000, lastActivityAt: Date.now() - 720000,
            progressNote: '<img src=x onerror=alert(1)>' + 'progress'.repeat(45) }
        ] }
      }),
      config: { ...result.config, attachedBot: { botId: attached ? bot.id : 'prev', name: 'Project', mode: 'workflow' } },
      bootstrap: { ...bot, botId: bot.id, workflowBound: attached, skillStatus: 'current', automation: { exists: true } },
      githubStatus: { ...github, connected: true }
    }
  })
  await p.addInitScript(() => {
    window.orca = {
      locale: 'zh-CN',
      plugin: { request: (name, data) => window.rpc(name, data), on: (n, fn) => (window.onpost = fn) },
      on: (n, fn) => {
        if (n === 'theme') window.theme = fn
      }
    }
  })
  await p.goto(pathToFileURL(process.cwd() + '/panel/index.html').href)
  await p.waitForLoadState('networkidle')
  assert.equal(await p.title(), 'Relaypod')
  assert.equal(await p.locator('header h1').textContent(), 'Relaypod')
  const brand = p.locator('.brand')
  const badge = brand.locator('[data-part=affiliation]')
  const originalBadge = await badge.elementHandle()
  assert.ok(await badge.isHidden())
  const brandHeight = await brand.evaluate(row => row.clientHeight)
  console.log('Relaypod page title and sidebar heading PASS, DPR', deviceScaleFactor)
  const checkBrand = () =>
    brand.evaluate((row, height) => {
      const logo = row.querySelector('svg')
      const title = row.querySelector('h1')
      const affiliation = row.querySelector('[data-part=affiliation]')
      const refresh = row.querySelector('[data-action=refresh]')
      const center = (el) => el.getBoundingClientRect().top + el.getBoundingClientRect().height / 2
      const box = affiliation.getBoundingClientRect()
      const style = getComputedStyle(affiliation)
      if (!affiliation.hidden && (
        !affiliation.textContent || affiliation.title !== affiliation.textContent || affiliation.childElementCount ||
        style.whiteSpace !== 'nowrap' || style.overflow !== 'hidden' || style.textOverflow !== 'ellipsis' ||
        box.width < 48 || box.left <= title.getBoundingClientRect().right ||
        box.right >= refresh.getBoundingClientRect().left || Math.abs(center(affiliation) - center(title)) > 1
      )) throw Error('Bot attribution at ' + innerWidth)
      if (
        row.clientHeight !== height || row.scrollWidth > row.clientWidth ||
        refresh.querySelector('svg').clientWidth !== 17 ||
        logo.clientWidth !== 30 || logo.clientHeight !== 30 ||
        logo.querySelectorAll('linearGradient').length !== 2 ||
        logo.querySelector('circle')?.getAttribute('fill') !== '#fb923c' ||
        getComputedStyle(title).fontSize !== '21px' ||
        Math.abs(center(logo) - center(title)) > 1 ||
        Math.abs(center(logo) - center(refresh)) > 1 ||
        [...row.children].some(el => (el !== affiliation && el.scrollWidth > el.clientWidth) ||
          el.getBoundingClientRect().right > innerWidth)
      ) throw Error('Brand layout at ' + innerWidth)
    }, brandHeight)
  const click = async (selector) => p.locator(selector).first().click()
  const tab = async (name) => {
    await click('nav [data-value="' + name + '"]')
    await p.waitForSelector('main.' + name)
  }
  const shoot = async (name) => {
    await p.mouse.move(0, 0)
    await p.screenshot({
      path: join(shots, name + '.png'),
      fullPage: true,
      animations: 'disabled'
    })
  }
  // Composite the computed text and solid ancestor backgrounds, including translucent pills.
  const checkContrast = () =>
    p.evaluate(() => {
      const ctx = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      const luminance = () => {
        const channels = Array.from(ctx.getImageData(0, 0, 1, 1).data.slice(0, 3), (value) => {
          const c = value / 255
          return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        })
        return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722
      }
      const paint = (color) => {
        ctx.fillStyle = color
        ctx.fillRect(0, 0, 1, 1)
      }
      let minimum = 21
      for (const el of document.querySelectorAll('header *, main *')) {
        if (
          !el.getClientRects().length ||
          el.closest(':disabled') ||
          !Array.from(el.childNodes).some((n) => n.nodeType === 3 && n.textContent.trim())
        )
          continue
        const layers = []
        for (let node = el; node; node = node.parentElement)
          layers.unshift(getComputedStyle(node).backgroundColor)
        ctx.clearRect(0, 0, 1, 1)
        layers.forEach(paint)
        const background = luminance()
        paint(getComputedStyle(el).color)
        const ink = luminance()
        const ratio = (Math.max(ink, background) + 0.05) / (Math.min(ink, background) + 0.05)
        if (ratio < 4.5) throw Error('Low contrast ' + ratio + ' ' + el.outerHTML.slice(0, 125))
        minimum = Math.min(minimum, ratio)
      }
      return minimum
    })
  const checkStickers = async (view) => {
    const selector = { map: '.avatar', loop: '.ticket', config: '[data-role] h3' }[view]
    const size = view === 'loop' ? 20 : 36
    const roles = await p.locator(selector).evaluateAll((slots, size) => {
      // Include the normally collapsed delivery history when checking rendered sizes.
      const merged = document.querySelector('#merged')
      const wasOpen = merged?.open
      if (merged) merged.open = true
      const result = slots.map((slot) => {
        const icons = slot.querySelectorAll('svg[data-robot]')
        const svg = icons[0]
        if (icons.length !== 1 || svg.getAttribute('viewBox') !== '0 0 48 48' || svg.querySelector('[id]'))
          throw Error('Missing sticker, incorrect viewBox or non-reusable ID')
        const rect = svg.getBoundingClientRect()
        if (rect.width !== size || rect.height !== size) throw Error('Incorrect sticker size')
        for (const shape of svg.querySelectorAll('path, rect, circle')) {
          const { x, y, width, height } = shape.getBBox()
          const pad = Number(shape.getAttribute('stroke-width')) / 2
          if (Math.min(x, y, 48 - x - width, 48 - y - height) < pad)
            throw Error('Clipped sticker: ' + svg.dataset.robot)
        }
        return svg.dataset.robot
      })
      if (merged) merged.open = wasOpen
      return result
    }, size)
    assert.deepEqual([...new Set(roles)].sort(), [
      'acceptance',
      'developer',
      'planner',
      'reviewer',
      'scheduler'
    ])
  }
  for (const theme of ['light', 'dark']) {
    await p.evaluate((scheme) => (document.documentElement.className = scheme), theme)
    assert.equal(await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme), theme)
  }
  const tokens = await p.evaluate(() => {
    const root = document.documentElement
    root.style.setProperty('--orca-background', '#f8f9fa')
    root.style.setProperty('--orca-card', '#ffffff')
    root.style.setProperty('--orca-border', '#d6d7d8')
    root.className = 'light'
    window.theme({ colorScheme: 'light' })
    const card = getComputedStyle(document.querySelector('.card.role'))
    const colors = [
      getComputedStyle(document.body).backgroundColor,
      card.backgroundColor,
      card.borderTopColor
    ]
    for (const key of ['background', 'card', 'border']) root.style.removeProperty('--orca-' + key)
    return colors
  })
  assert.deepEqual(tokens, ['rgb(248, 249, 250)', 'rgb(255, 255, 255)', 'rgb(214, 215, 216)'])
  const hubAnimations = () =>
    p.locator('.hub-pod').evaluate((svg) =>
      svg.getAnimations({ subtree: true }).map((a) => a.animationName).sort()
    )
  assert.deepEqual(await hubAnimations(), [])
  assert.equal(await p.locator('[data-action=demo],[data-action=clear]').count(), 0)
  seeded = Date.now()
  const seed = demoState(seeded)
  // Native questions are snapshot projections and never belong on disk.
  seed.orders.pop()
  updateState(stateFile, 0, () => ({ ...seed, revision: 1 }))
  await p.evaluate(() => refresh(true))
  assert.ok(await badge.isHidden())
  assert.equal(await badge.getAttribute('title'), '')
  // Exercise the real worker and the already-open frame. Only synthesize Bot identities
  // and readiness for the isolated screens, so no real host or automation is needed.
  const matrix = [
    ['zh-CN', 'zh-CN', '调度中枢', '连续 3 轮'],
    ['en-US', 'en', 'Dispatch hub', 'Paused after 3'],
    ['ja-JP', 'ja', '司令塔', '3 回連続'],
    ['fr-FR', 'en', 'Dispatch hub', 'Paused after 3']
  ]
  const layout = async (view, tag, lang, theme, width) => {
    const problems = await p.evaluate((lang) => {
      const issues = []
      const doc = document.documentElement
      if (doc.lang !== lang || doc.scrollWidth !== innerWidth || document.body.scrollWidth !== innerWidth)
        issues.push([doc.lang, doc.scrollWidth, document.body.scrollWidth])
      const picker = document.querySelector('select#githubRepos')
      if (picker?.getClientRects().length && (picker.getBoundingClientRect().right > innerWidth || picker.clientWidth < 100))
        issues.push(['Repository picker width', picker.clientWidth])
      const content = [...document.querySelectorAll('header,main,dialog')].map(el =>
        [el.textContent, ...[...el.querySelectorAll('[title],[placeholder],[aria-label]')].flatMap(n =>
          [n.title, n.placeholder, n.getAttribute('aria-label')])].join(' ')
      ).join(' ').replaceAll('Relaypod 调度唤醒', '') // exact Orca identifier, shared by every locale
      if (lang === 'en' && /\p{Script=Han}/u.test(content)) issues.push(content.match(/.{0,15}\p{Script=Han}.{0,15}/u)[0])
      if (lang === 'ja' && /调度|审查|配置页|审批|简体|载入|默认|工单|待你|刷新|已合并|预设|补充说明/.test(content))
        issues.push('Chinese copy in Japanese UI')
      for (const el of document.querySelectorAll('.native-question, .native-link, .native-card textarea, button, .heat-grid, .heat-slot, .heat-cell, .heat-tick, .heat-legend, .role-head, .role-toggle strong, .question, .decision, .card, .row, .switch, .hub h2, .pill, .lane, dialog')) {
        if (!el.getClientRects().length || el.closest('[inert]')) continue
        const rect = el.getBoundingClientRect()
        const overflow = el.scrollWidth > el.clientWidth + 1 && !el.matches('.ellipsis:not(button)')
        // Measure text fragments directly. Button height also includes padding, borders and icons.
        const multiline = el.matches('button:not(.tree-link,.role-toggle,.choice,.thread,.progress-note), .hub h2, .role-toggle strong') &&
          [...el.childNodes].some(node => {
            if (node.nodeType !== Node.TEXT_NODE || !node.textContent.trim()) return false
            const range = document.createRange()
            range.selectNodeContents(node)
            const lines = [...range.getClientRects()]
            return lines.some(line => line.top >= lines[0].bottom - 1)
          })
        if (el.matches('.role-toggle strong')) {
          const badge = el.closest('.role-head').querySelector('.pill')
          if (rect.right > badge.getBoundingClientRect().left) issues.push(['Role overlaps badge', el.textContent])
        }
        if (rect.right > innerWidth + 1 || rect.left < -1 || overflow || multiline)
          issues.push([el.className, el.textContent.trim().slice(0,35), el.clientWidth, el.scrollWidth, el.clientHeight])
      }
      const line = document.querySelector('.quota-line')?.getBoundingClientRect()
      if (line) {
        const extensions = [...document.querySelectorAll('.branch > .extension')]
        const branches = [...document.querySelectorAll('.branch > svg:first-child')].map(svg => svg.getBoundingClientRect())
        for (const [index, segment] of extensions.entries()) {
          const box = segment.getBoundingClientRect()
          if (Math.abs(box.top - branches[index].bottom) > 1 ||
              Math.abs(box.bottom - branches[index + 1].top) > 1 ||
              Math.abs(box.left - line.left) > 0.5) issues.push(['Branch gap', index, box.height])
        }
        const bottom = document.querySelector('.hub').getBoundingClientRect().bottom
        if (Math.abs(bottom - line.top) > 1 || Math.abs(line.bottom - branches[0].top) > 1 ||
            branches.length !== 5 || branches.some(branch => Math.abs(branch.left - line.left) > 0.5))
          issues.push(['Hub connector', bottom, line.top, line.bottom, branches[0].top])
      }
      return issues
    }, lang)
    assert.deepEqual(problems, [], [tag, theme, width, view].join(' ') + JSON.stringify(problems))
    await checkBrand()
    if (shots && width === 320 && ['en-US', 'ja-JP'].includes(tag)) await shoot([lang,view,theme].join('-'))
  }
  for (const [tag, lang, hub, decision] of matrix) {
    await p.evaluate(tag => { window.orca.locale = tag; window.dispatchEvent(new Event('languagechange')) }, tag)
    await p.waitForFunction(hub => document.querySelector('.hub h2')?.textContent === hub, hub)
    await p.waitForFunction(lang => document.documentElement.lang === lang, lang)
    for (const theme of ['light', 'dark']) {
      await p.evaluate(colorScheme => window.theme({ colorScheme }), theme)
      for (const width of [300, 320, 380]) {
        await p.setViewportSize({ width, height: 890 })
        for (const view of ['map', 'loop', 'config']) {
          await tab(view)
          if (view === 'loop') {
            await p.waitForSelector('.decision:has-text("' + decision + '")')
            assert.equal(await p.locator('.decision .choice').count(), 6)
            const native = p.locator('.native-card')
            assert.equal(await native.locator('.native-option').count(), 4)
            assert.equal(await native.locator('.native-option .amber').textContent(), '★')
            const selected = native.locator('[aria-pressed=true]')
            if (await selected.count() === 0) {
              await native.locator('.native-option').first().click()
              await native.locator('.native-option').last().click()
              await native.locator('[data-action=nativeLinks]').click()
              await native.locator('textarea').fill('Draft <img>')
            }
            assert.equal(await selected.count(), 2)
            assert.equal(await native.locator('.native-link').count(), 3)
            assert.equal(await native.locator('textarea').inputValue(), 'Draft <img>')
            assert.ok(await native.locator('[data-action=nativeCopy]').isEnabled())
          }
          if (view === 'config') {
            if (tag === 'zh-CN' && theme === 'light' && width === 300)
              assert.equal(await p.locator('.section-body:visible').count(), 1)
            await click('[data-action=sections][data-value=close]')
            assert.equal(await p.locator('.section-body:visible').count(), 0)
            await layout('collapsed', tag, lang, theme, width)
            await click('[data-action=section][data-value=github]')
            await p.evaluate(() => refresh(true))
            assert.equal(await p.locator('.section-body:visible').count(), 1)
            assert.equal(await p.locator('#githubRepos optgroup').count(), 2)
            await p.fill('#githubFilter', 'TOOL')
            assert.equal(await p.textContent('#githubCount'), '1 / 2')
            assert.equal(await p.locator('#githubRepos optgroup option:not([hidden])').count(), 1)
            await layout('filtered', tag, lang, theme, width)
            await p.fill('#githubFilter', '')
            await click('[data-action=sections][data-value=open]')
            assert.equal(await p.locator('.section-body:visible').count(), 7)
            assert.equal(await p.locator('select#githubRepos option[value="demo/board"]').count(), 1)
            assert.equal(await p.locator('[data-action=saveGithub]').count(), 1)
          }
          await layout(view, tag, lang, theme, width)
          if (view === 'map') {
            assert.match(await p.textContent('.quota'), /5\/5/)
            if (tag === 'zh-CN' && width === 320) await shoot('connector-' + theme)
            await click('[data-action=heatSource][data-value=pr]')
            await p.waitForSelector('.heat-card .trend')
            await p.evaluate(() => refresh(true))
            assert.equal(await p.getAttribute('[data-value=pr]', 'aria-pressed'), 'true')
            await layout('pr', tag, lang, theme, width)
            await click('[data-action=heatSource][data-value=orders]')
            const card = p.locator('.trend')
            await card.focus()
            for (const [key, range] of [['Enter', '30d'], ['Space', 'all'], ['Enter', 'today'], ['Space', '7d']]) {
              await p.keyboard.press(key)
              assert.equal(await card.getAttribute('data-range'), range)
              assert.equal(await card.evaluate(el => el === document.activeElement), true)
              await layout('map-' + range, tag, lang, theme, width)
              const dimensions = await card.evaluate(el => {
                const slots = [...el.querySelectorAll('.heat-slot')]
                return [
                  slots.length,
                  new Set(slots.map(s => s.offsetTop)).size,
                  el.querySelectorAll('.is-now').length,
                  el.querySelectorAll('.heat-legend i').length,
                  slots.every(s => s.title && s.querySelector('.heat-cell').offsetHeight >= 15)
                ]
              })
              const [cells, rows, highlighted] = {
                '7d': [7, 1, 1], '30d': [30, 3, 0], all: [12, 1, 0], today: [6, 1, 1]
              }[range]
              assert.deepEqual(dimensions, [cells, rows, highlighted, 4, true])
              await checkContrast()
            }
            if (width === 320) {
              await card.locator('.pill').click()
              assert.equal(await card.getAttribute('data-range'), '30d')
              await p.evaluate(() => refresh(true))
              assert.equal(await card.getAttribute('data-range'), '30d')
              for (const next of ['all', 'today', '7d']) {
                await card.locator('.heat-cell').first().click()
                assert.equal(await card.getAttribute('data-range'), next)
              }
            }
          }
          if (view === 'loop') {
            await click('[data-action=new]')
            await layout('dialog', tag, lang, theme, width)
            await click('[data-action=close]')
          }
        }
        for (const view of ['guide', 'remote-guide', 'connected']) {
          scenario = view
          await p.evaluate(() => refresh(true))
          if (view === 'connected') {
            await tab('config')
            assert.equal(await p.locator('select#githubRepos option[value="org/repo"]').count(), 1)
            await p.locator('#bot details').evaluateAll(nodes => nodes.forEach(n => { n.open = true }))
          } else assert.equal(await p.locator('main.guide').count(), 1)
          await layout(view, tag, lang, theme, width)
          if (view === 'connected') {
            if (tag === 'zh-CN' && theme === 'light' && width === 300) {
              await click('[data-action=sections][data-value=close]')
              await click('[data-action=section][data-value=github]')
              await p.fill('#githubFilter', 'org')
              const timer = await p.evaluate(() => botTimer)
              await p.waitForFunction(id => botTimer !== id, timer, { timeout: 8000 })
              assert.equal(await p.locator('.section-body:visible').count(), 1)
              assert.equal(await p.inputValue('#githubFilter'), 'org')
              await p.fill('#githubFilter', '')
              await click('[data-action=sections][data-value=open]')
            }
            await tab('loop')
            assert.equal(await p.locator('.anomalies button').count(), 8)
            await layout('reconcile', tag, lang, theme, width)
            if (tag === 'zh-CN' && theme === 'light' && width === 300) {
              const native = p.locator('.native-card')
              await native.locator('.native-option').first().click()
              await native.locator('.native-option').last().click()
              const field = native.locator('textarea')
              await field.fill('Active draft <img>')
              await field.evaluate(el => el.setSelectionRange(2, 5))
              const previous = await p.evaluate(() => botTimer)
              await p.waitForFunction(id => botTimer !== id && document.activeElement?.name === 'nativeText',
                previous, { timeout: 8000 })
              assert.equal(await field.inputValue(), 'Active draft <img>')
              assert.deepEqual(await field.evaluate(el => [el.selectionStart, el.selectionEnd]), [2, 5])
              assert.equal(await native.locator('[aria-pressed=true]').count(), 2)
              assert.equal(await native.locator('img').count(), 0)
              console.log('Native Needs you live 5s poll, text selection, multi-select and escaping PASS')
            }
            await tab('map')
            await click('.role-toggle[data-value=reviewer]')
            const progress = p.locator('#threads-reviewer .progress-note')
            assert.match(await p.textContent('#threads-reviewer .thread-time'), /1h 12m.*12m/)
            assert.equal(await progress.locator('span').evaluate(el => el.scrollWidth > el.clientWidth), true)
            await progress.click()
            await layout('progress', tag, lang, theme, width)
            assert.equal(await progress.locator('span').evaluate(el => el.scrollWidth <= el.clientWidth), true)
            await progress.click()
            await click('#threads-reviewer [data-action=steer]')
            await p.fill('[name=steer]', '<img src=x> ' + 'x'.repeat(150))
            await p.evaluate(() => refresh(true))
            assert.equal(await p.locator('img').count(), 0)
            assert.equal((await p.inputValue('[name=steer]')).length, 162)
            await layout('steer', tag, lang, theme, width)
            await p.locator('[name=steer]').press('Escape')
          }
          if (view === 'guide') {
            await click('[data-action=preview]')
            await p.waitForFunction(() => !busy && document.querySelector('.focus-notice'))
            await layout('preview', tag, lang, theme, width)
            await click('[data-action=returnGuide]')
            await p.waitForFunction(() => !busy && document.querySelector('main.guide'))
          }
        }
        const [localLabel, remoteLabel] = {
          'zh-CN': ['本机', '远端'], en: ['Local', 'Remote'], ja: ['ローカル', 'リモート']
        }[lang]
        for (const remote of [false, true]) {
          for (const stale of [false, true]) {
            const name = stale ? 'Studio <img src=x> ' + 'long'.repeat(25) : 'Build'
            const environment = remote ? (stale ? 'Host "<img>" ' + 'lab'.repeat(20) : 'Lab') : null
            const expected = (remote ? remoteLabel + ' · ' + environment : localLabel) + ' · ' + name
            scenario = { stale, attachedBot: { botId: 'fixture', mode: 'workflow', name, environment,
              transport: remote ? 'remote-items' : 'local-file' } }
            await p.evaluate(() => refresh(true))
            await checkBrand()
            assert.ok(await badge.evaluate((node, original) => node === original, originalBadge))
            assert.equal(await badge.textContent(), expected)
            assert.equal(await badge.getAttribute('title'), expected)
            assert.equal(await p.locator('header img').count(), 0)
            assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
            assert.equal(await badge.evaluate(el => el.scrollWidth > el.clientWidth), stale)
            if (stale) {
              const sync = brand.locator('.sync-status')
              assert.ok(await sync.isVisible())
              assert.equal(await sync.getAttribute('title'), await sync.textContent())
              assert.equal(await sync.locator('svg').isVisible(), width <= 355)
            }
            if (shots && tag !== 'fr-FR' && (width === 300 || width === 380)) {
              const file = [lang, theme, width, remote ? 'remote' : 'local', stale ? 'long' : 'short'].join('-')
              await p.locator('header').screenshot({ path: join(shots, file + '.png'), animations: 'disabled' })
            }
          }
        }
        scenario = null
        await p.evaluate(() => refresh(true))
        assert.ok(await badge.isHidden())
        assert.equal(await badge.textContent(), '')
        assert.equal(await badge.getAttribute('title'), '')
        await tab('map')
      }
    }
    console.log(tag, '→', lang, 'DPR', deviceScaleFactor, 'Local + remote attribution, Map/connector/PR/Loop/native multi-select/Config/filter/dialog/local + remote guide/preview/connected/progress/steer/reconcile, light + dark, 300/320/380 PASS')
  }
  // Switch languages while editing. No submit, setting change or live webhook is needed.
  await tab('loop')
  await click('[data-action=new]')
  await p.fill('dialog [name=title]', 'Draft <img>')
  await p.check('dialog [name=highRisk]')
  await p.evaluate(async () => { window.orca.locale = 'ja-JP'; await refresh() })
  assert.equal(await p.inputValue('dialog [name=title]'), 'Draft <img>')
  assert.ok(await p.isChecked('dialog [name=highRisk]'))
  assert.match(await p.textContent('#dialog-title'), /新規タスク/)
  await click('[data-action=close]')
  scenario = 'connected'
  await p.evaluate(() => refresh(true))
  await tab('config')
  await click('[data-action=preset][data-value=auto]')
  await p.fill('#url', 'https://example.test/draft')
  await p.fill('#githubRepo', 'org/draft')
  await p.evaluate(async () => { window.orca.locale = 'en-US'; await refresh() })
  assert.equal(await p.inputValue('#url'), 'https://example.test/draft')
  assert.equal(await p.inputValue('#githubRepo'), 'org/draft')
  assert.equal(await p.getAttribute('[data-action=preset][aria-pressed=true]', 'data-value'), 'auto')
  assert.match(await p.textContent('#presetHint'), /Auto-merge/)
  scenario = null
  await p.evaluate(async () => { window.orca.locale = 'zh-CN'; await refresh(true) })
  await tab('map')
  await p.setViewportSize({ width: 320, height: 890 })
  const animations = () => p.evaluate(() => document.getAnimations().map((a) => a.animationName))
  assert.deepEqual(await hubAnimations(), ['hubBeacon', 'hubSpin'])
  assert.ok((await animations()).includes('downstream'))
  assert.ok((await animations()).includes('ripple'))
  const resets = await p.evaluate(async () => {
    const frame = () => new Promise(requestAnimationFrame)
    await frame()
    const before = document.getAnimations().filter(a => a instanceof CSSAnimation).map(a => [a, a.currentTime])
    const thread = Object.values(state.roleThreads).flat().find(t => t.kind === 'worker' && t.state === 'working')
    const title = thread.title
    thread.title += ' <img>'
    render()
    await frame()
    await frame()
    const after = document.getAnimations()
    thread.title = title
    render()
    return before.filter(([a, t]) => !after.includes(a) || a.currentTime <= t).map(([a]) => a.animationName)
  })
  assert.deepEqual(resets, [])
  const checkFrames = () =>
    p.locator('.role-card').evaluateAll((cards) =>
      cards.map((card) => {
        const svg = card.querySelector('[data-robot]')
        const robot = card.querySelector('.robot-layers')
        const animations = robot.getAnimations({ subtree: true })
        const working = card.classList.contains('is-working')
        const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
        if (working && !reduced) {
          const layers = robot.querySelectorAll('svg[class], .blink, .wave, .echo, .signal, .glint')
          if (animations.length < 3 || [...layers].some((layer) => layer.getAnimations().length !== 1))
            throw Error('Missing animated layer: ' + svg.dataset.robot)
          const poses = new Set()
          const layerPoses = animations.map(() => new Set())
          for (let i = 0; i < 16; i++) {
            for (const a of animations) {
              a.pause()
              a.currentTime = (a.effect.getTiming().duration * i) / 16
            }
            poses.add(
              animations
                .map((a, index) => {
                  const style = getComputedStyle(a.effect.target)
                  const pose = [style.opacity, style.transform].join()
                  layerPoses[index].add(pose)
                  return pose
                })
                .join()
            )
          }
          if (poses.size < 3 || layerPoses.some((frames) => frames.size < 2))
            throw Error('Static poses: ' + svg.dataset.robot)
          for (const a of animations) a.play()
        } else if (animations.length) {
          throw Error('Expected first frame: ' + svg.dataset.robot)
        }
        return working
      })
    )
  assert.deepEqual(await checkFrames(), Array(5).fill(true))
  await click('.role-toggle[data-value=developer]')
  assert.ok(await p.locator('#threads-developer .thread').count())
  await click('.role-toggle[data-value=developer]')
  await p.waitForSelector('#toast', { state: 'hidden' })
  const schedulerBadge = p.locator('.role-head .pill[data-value=scheduler]')
  assert.equal(await schedulerBadge.textContent(), '跟随 Bot')
  await schedulerBadge.click()
  await p.waitForSelector('main.config [data-role=scheduler]')
  assert.equal(await p.locator('[data-role=scheduler] select').count(), 0)
  assert.equal(await p.evaluate(() => window.scrollY), 0)
  await tab('map')
  await click('.role-toggle[data-value=scheduler]')
  await click('#threads-scheduler button:has-text("前往接入 Orca Bot →")')
  await p.waitForSelector('main.config > #bot')
  assert.equal(await p.evaluate(() => window.scrollY), 0)
  await tab('map')
  await click('.role-toggle[data-value=scheduler]')
  // Check untransformed sticker geometry as well as motion suppression.
  await p.emulateMedia({ reducedMotion: 'reduce' })
  assert.deepEqual(await animations(), [])
  await checkFrames()
  const expandAll = async (width) => {
    await p.locator('.role-toggle[aria-expanded=false]').evaluateAll(async (buttons) => {
      for (const b of buttons) {
        b.click()
        await Promise.resolve()
      }
    })
    assert.equal(await p.locator('.threads:not([inert])').count(), 5)
    assert.ok(
      await p
        .locator('.threads, .thread, .role-head')
        .evaluateAll((rows) =>
          rows.every((r) => r.scrollWidth <= r.clientWidth && r.getBoundingClientRect().height > 0)
        )
    )
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
    await checkContrast()
    if (shots && width === 320)
      await shoot('threads-' + (await p.evaluate(() => document.documentElement.dataset.theme)))
    await p.locator('.role-toggle').evaluateAll(async (buttons) => {
      for (const b of buttons) {
        b.click()
        await Promise.resolve()
      }
    })
    assert.equal(await p.locator('.threads[inert]').count(), 5)
  }
  for (const theme of ['dark', 'light']) {
    await p.evaluate((colorScheme) => window.theme({ colorScheme }), theme)
    for (const width of [300, 320, 380]) {
      await p.setViewportSize({ width, height: 890 })
      const contrasts = []
      for (const name of ['map', 'loop', 'config']) {
        await tab(name)
        await checkBrand()
        const widths = await p.evaluate(() => [
          document.body.scrollWidth,
          document.documentElement.scrollWidth
        ])
        assert.deepEqual(widths, [width, width], name + ' ' + theme + ' ' + width)
        const actual = await p.evaluate(() => getComputedStyle(document.documentElement).colorScheme)
        assert.equal(actual, theme)
        if (name === 'map') {
          assert.deepEqual(await hubAnimations(), [])
          assert.ok(await p.locator('.hub h2, .hub [data-action=wake] span').evaluateAll((nodes) =>
            nodes.length === 2 && nodes.every((el) =>
              el.scrollWidth <= el.clientWidth && el.clientHeight <= Math.ceil(parseFloat(getComputedStyle(el).lineHeight))
            )
          ))
        }
        if (width === 320 && shots && name !== 'config')
          await shoot(name + (theme === 'light' ? '-light' : ''))
        contrasts.push(await checkContrast())
        await checkStickers(name)
        if (name === 'loop') {
          assert.equal(await p.locator('.decision .choice').count(), 6)
          assert.equal(await p.locator('.choice .pill').count(), 2)
          assert.ok(
            await p
              .locator('.decision, .choice, .question, .choice small')
              .evaluateAll((nodes) =>
                nodes.every(
                  (n) =>
                    n.scrollWidth <= n.clientWidth &&
                    (!n.matches('.question') ||
                      n.clientHeight < 2 * parseFloat(getComputedStyle(n).lineHeight))
                )
              ),
            'decision overflow or wrapped question at ' + width
          )
        }
        if (name === 'map') await expandAll(width)
      }
      console.log(
        theme,
        width,
        'map/loop/config no overflow, min text contrast',
        Math.min(...contrasts).toFixed(2)
      )
    }
  }
  console.log('5 sticker roles per view, 48x48 viewBox, 36/20px, stroke bounds and ID checks PASS')
  await p.emulateMedia({ reducedMotion: 'no-preference' })
  await p.setViewportSize({ width: 320, height: 750 })
  const checkHookDisabled = async () => {
    for (const selector of ['#url', '[data-action=saveHook]', '[data-action=testHook]'])
      assert.ok(await p.locator('#webhook ' + selector).isDisabled())
  }
  for (const role of ['planner', 'acceptance'])
    await p.selectOption('[data-role=' + role + '] [name=fixed]', 'high')
  const schedulerBefore = (await requests['factory.snapshot']()).config.roles.scheduler
  await p.selectOption('[data-role="developer"] [name=agent]', 'codex')
  await p.selectOption('[data-role="developer"] [name=hard]', 'high')
  await click('[data-action=sections][data-value=close]')
  await click('.save')
  await p.waitForSelector('#toast:has-text("已保存配置")')
  assert.deepEqual((await requests['factory.snapshot']()).config.roles.scheduler, schedulerBefore)
  assert.equal((await requests['factory.snapshot']()).config.roles.developer.effortMap.hard, 'high')
  await tab('map')
  assert.equal(await schedulerBadge.textContent(), '跟随 Bot')
  for (const role of ['planner', 'acceptance'])
    assert.equal(await p.locator('.role-head .pill[data-value=' + role + ']').textContent(), 'high')
  await tab('loop')
  const note = '保留分支 <img src=x> "重新审查"'
  await p.fill('input[name=note][data-id="5017"]', note)
  await click('[data-action="resolve"][data-value="cancel"]')
  await p.waitForSelector('.cancel-check:visible')
  assert.equal((await requests['factory.snapshot']()).stats.needsYou, 2)
  await click('.cancel-check:visible [data-action=keep]')
  await click('[data-action="resolve"][data-value="approve"]')
  await p.waitForSelector('#toast:has-text("已记录裁决")')
  assert.equal(await p.locator('dialog[open]').count(), 0)
  const after = await requests['factory.snapshot']()
  assert.equal(after.orders.find((o) => o.id === '5017').lastAction.summary, note)
  await click('[data-action="resolve"][data-value="cancel"]')
  await click('.cancel-check:visible [data-action=confirmCancel]')
  await p.waitForSelector('.decision', { state: 'detached' })
  assert.equal((await requests['factory.snapshot']()).stats.needsYou, 0)
  await click('[data-action="new"]')
  await p.fill('input[name=title]', '<img src=x onerror=alert(1)>'.repeat(6))
  await click('dialog .primary')
  await p.waitForSelector('#planned .ticket:nth-child(3)')
  assert.equal(await p.locator('img').count(), 0)
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 320)
  seeded = null
  updateState(stateFile, readState(stateFile).revision, s => ({ ...initialState(), revision: s.revision + 1 }))
  await p.evaluate(() => refresh(true))
  assert.equal((await requests['factory.snapshot']()).orders.length, 0)
  await tab('config')
  await click('[data-action=sections][data-value=open]')
  await click('[data-action="bots"]')
  await click('#bot .manual summary')
  await click('[data-action="attach"]')
  await p.waitForSelector('#bot small:has-text("已接入 · 演练")')
  assert.equal(await badge.textContent(), '本机 · 演练')
  assert.doesNotMatch(await p.locator('header').textContent(), /只读观测|完整工作流/)
  assert.match(await p.locator('[data-role=scheduler]').textContent(), /已跟随：演练 · antigravity/)
  await p.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (text) => {
          window.copied = text
        }
      }
    })
  })
  await click('[data-action=copyRule]')
  assert.equal(await p.evaluate(() => window.copied), 'Relaypod 调度唤醒')
  await click('[data-action=copy][data-value=cli]')
  assert.match(await p.evaluate(() => window.copied), /--bot smoke/)
  await click('[data-action=copy][data-value=steps]')
  assert.match(await p.evaluate(() => window.copied), /SOUL.md.*MEMORY.md/)
  assert.equal(await p.locator('.save').count(), 1)
  await checkHookDisabled()
  assert.equal(await p.getByRole('heading', { name: /^接入 Orca Bot/ }).count(), 1)
  assert.equal(await p.getByRole('heading', { name: '调度 Bot', exact: true }).count(), 0)
  const summary = p.locator('#bot .manual + details summary')
  assert.match(await p.locator('#github').textContent(), /接入完整工作流 Bot/)
  assert.equal(await summary.textContent(), '无侵入接入步骤')
  assert.equal(await summary.evaluate((el) => getComputedStyle(el, '::after').content), 'none')
  await summary.click()
  await p.waitForSelector('#bot details[open] .instructions')
  for (const theme of ['dark', 'light']) {
    await p.evaluate((colorScheme) => window.theme({ colorScheme }), theme)
    for (const width of [300, 320, 380]) {
      await p.setViewportSize({ width, height: 750 })
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      assert.ok(await p.locator('#bot').evaluate((el) => el.scrollWidth <= el.clientWidth))
    }
  }
  await p.setViewportSize({ width: 320, height: 750 })
  await click('#bot .manual summary')
  await p.selectOption('[name=botMode]', 'workflow')
  await click('[data-action="attach"]')
  await p.waitForSelector('#bot small:has-text("已接入 · 演练 · 完整工作流")')
  const checkGithub = async () => {
    for (const theme of ['dark', 'light']) {
      await p.evaluate((colorScheme) => window.theme({ colorScheme }), theme)
      for (const width of [300, 320, 380]) {
        await p.setViewportSize({ width, height: 750 })
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
        assert.ok(
          await p
            .locator('#bot, #github, #github .row, #github label, #github button')
            .evaluateAll((rows) => rows.every((r) => r.scrollWidth <= r.clientWidth))
        )
        await checkContrast()
      }
    }
  }
  await p.waitForSelector('#github:has-text("尚未连接 GitHub")')
  await checkGithub()
  github.connected = true
  await click('[data-action=bots]')
  await p.waitForSelector('#github:has-text("未配置")')
  await checkGithub()
  assert.equal(await p.locator('#github img').count(), 0)
  assert.equal(await p.locator('select#githubRepos option').count(), 4)
  await p.selectOption('#githubRepos', 'org/repo')
  assert.equal(await p.inputValue('#githubRepo'), 'org/repo')
  await p.fill('#githubRepo', 'org/custom')
  await p.fill('#githubFilter', 'aaaa')
  assert.equal(await p.textContent('#githubCount'), '0 / 3')
  assert.equal(await p.inputValue('#githubRepo'), 'org/custom')
  await p.fill('#githubFilter', '')
  assert.equal(await p.inputValue('#githubRepos'), '')
  await p.fill('#githubRepo', 'ORG/REPO')
  assert.equal(await p.inputValue('#githubRepos'), 'org/repo')
  await p.click('[data-action=refreshGithub]')
  await p.waitForSelector('[data-action=refreshGithub]:enabled')
  assert.equal(await p.inputValue('#githubRepo'), 'ORG/REPO')
  assert.equal(await p.locator('#github input:checked').count(), 2)
  await p.check('#githubEnabled')
  await p.fill('#githubRepo', 'org/repo')
  await p.fill('#githubAuthor', 'owner')
  await p.uncheck('#githubPr')
  await checkGithub()
  assert.deepEqual(githubSaves, [])
  await click('[data-action=saveGithub]')
  await p.waitForSelector('#github .pill:has-text("运行中")')
  assert.deepEqual(githubSaves, [
    {
      enabled: true,
      repo: 'org/repo',
      events: ['issue_opened'],
      fromAuthor: 'owner',
      automationId: null
    }
  ])
  await checkGithub()
  await p.uncheck('#githubEnabled')
  await click('[data-action=saveGithub]')
  await p.waitForSelector('#github .pill:has-text("已停用")')
  assert.equal(githubSaves.length, 2)
  assert.equal(githubSaves[1].automationId, 'smoke-auto')
  assert.equal(githubSaves[1].enabled, false)
  await checkGithub()
  console.log(
    'GitHub disconnected, connected, checked, running and disabled states: dark/light 300/320/380px PASS'
  )
  await p.setViewportSize({ width: 320, height: 750 })
  const url = 'https://example.test/smoke'
  assert.ok(await p.locator('#webhook [data-action=testHook]').isDisabled())
  await p.getByPlaceholder('从 Orca 复制 URL').fill(url)
  await click('#webhook [data-action=saveHook]')
  await p.waitForSelector('#bot small:has-text("已接入 · 演练 · 完整工作流 · Webhook 已加密保存")')
  assert.equal(secrets.get('scheduler-webhook-smoke'), url)
  assert.equal(await p.inputValue('#url'), '')
  assert.deepEqual(deliveries, [])
  await click('#webhook [data-action=testHook]')
  await p.waitForSelector('#toast:has-text("Webhook 已接收测试")')
  assert.deepEqual(deliveries, [{ url, intent: 'test' }])
  console.log('Bot and Webhook sections, expanded guide, disabled states, Webhook save and simulated test PASS')
  const path = join(dir, '.orca', 'bots', 'other-folder')
  mkdirSync(path, { recursive: true })
  writeFileSync(join(path, 'bot.json'), JSON.stringify({ id: 'other' }))
  workspaces.push({ id: 'folder:other', kind: 'folder', path, name: '新 Bot', active: true })
  await events['workspace.changed']({ context: { workspaceId: 'folder:other' } })
  await p.evaluate(() => window.onpost({}))
  await p.waitForSelector('main.guide')
  const back = async () => {
    await click('[data-action=returnGuide]')
    await p.waitForSelector('main.guide [data-action=bootstrap]:enabled')
  }
  const preview = async () => {
    await click('[data-action=preview]')
    await p.waitForSelector('.focus-notice:has-text("跨 Bot 预览")')
    assert.match(await p.locator('.focus-notice').textContent(), /唤醒目标「演练」/)
  }
  for (const theme of ['dark', 'light']) {
    await p.evaluate((colorScheme) => window.theme({ colorScheme }), theme)
    for (const width of [300, 320, 380]) {
      await p.setViewportSize({ width, height: 750 })
      if (await p.locator('.focus-notice').count()) await back()
      await checkBrand()
      assert.equal(await p.locator('nav, .metrics, .modes, .hub, .lane, [data-action=wake], img').count(), 0)
      assert.match(await p.locator('.guide h2').textContent(), /尚未启用 Relaypod/)
      assert.equal(
        await p.locator('.guide [data-action=preset][aria-pressed=true]').textContent(),
        '半自动起步'
      )
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      assert.ok(
        await p
          .locator('.guide, .onboarding, .guide button')
          .evaluateAll((nodes) =>
            nodes.every(
              (el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth
            )
          )
      )
      await checkContrast()
      if (shots && width === 320) await shoot('guide-' + theme)
      await preview()
      const subtitle = p.locator('.role-toggle[data-value=scheduler] .code')
      assert.equal(await subtitle.textContent(), 'antigravity')
      assert.ok(await subtitle.evaluate((el) => el.scrollWidth <= el.clientWidth), theme + ' ' + width)
      assert.equal(await p.locator('[data-action=wake]').textContent(), '唤醒 演练')
      assert.equal(await p.locator('img').count(), 0)
      assert.ok(await p.locator('.focus-notice').evaluate((el) => el.scrollWidth <= el.clientWidth))
      await back()
      await click('[data-action=chooseBot]')
      await p.waitForSelector('main.config > #bot')
      await checkBrand()
      assert.equal(await p.evaluate(() => window.scrollY), 0)
      assert.equal(await p.inputValue('[name=botId]'), 'other')
      assert.equal(await p.inputValue('[name=botMode]'), 'observe')
      assert.equal(await p.locator('#purpose').textContent(), '待接入')
      await p.waitForSelector('[data-action=bootstrap]:enabled')
      assert.equal(await p.locator('.readiness .row').count(), 4)
      assert.equal(await p.locator('[data-action=bootstrap]').textContent(), '一键套用流水线')
      assert.equal(await p.locator('[data-action=preset][aria-pressed=true]').textContent(), '半自动起步')
      await checkHookDisabled()
      if (shots && width === 320) await shoot('bootstrap-' + theme)
      await click('#bootstrap summary')
      await p.selectOption('[name=repoPath]', dir)
      await p.waitForSelector('#gitResult:has-text("尚未初始化 Git 仓库")')
      assert.equal(await p.locator('#bootstrap img').count(), 0)
      assert.ok(
        await p
          .locator('#bootstrap, .readiness .row')
          .evaluateAll((nodes) =>
            nodes.every(
              (el) => el.scrollWidth <= el.clientWidth && (!el.matches('.row') || el.clientHeight < 22)
            )
          )
      )
      await checkContrast()
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      await back()
      await preview()
      assert.deepEqual(await hubAnimations(), ['hubBeacon', 'hubSpin'])
      assert.ok((await animations()).includes('examine'))
      // Only the reviewer has a running Worker. The Bot chat and pending approval are idle.
      assert.deepEqual(await checkFrames(), [false, false, false, true, false])
      assert.match(await p.textContent('.quota'), /1\/2/)
      assert.equal(await p.locator('.flow.spur').count(), 1)
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      await checkContrast()
      await click('.role-toggle[data-value=reviewer]')
      await p.waitForSelector('#threads-reviewer .thread')
      assert.equal(await p.getByRole('button', { name: '输出', exact: true }).count(), 0)
      assert.ok(
        await p
          .locator('#threads-reviewer .thread')
          .evaluateAll((nodes) =>
            nodes.every(
              (n) =>
                n.scrollWidth <= n.clientWidth &&
                n.offsetWidth === n.parentElement.clientWidth &&
                n.getBoundingClientRect().right <= innerWidth
            )
          )
      )
      await click('.role-toggle[data-value=reviewer]')
      await tab('loop')
      assert.equal(await p.locator('.bot-ticket').count(), 1)
      assert.equal(await p.locator('#building .ticket').count(), 1)
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      await checkContrast()
    }
  }
  console.log(
    'Isolated guide, live Bot Map/Loop preview, return, wake target, Config preselection and narrow layouts PASS'
  )
  await p.setViewportSize({ width: 320, height: 750 })
  await tab('map')
  await click('.role-toggle[data-value=reviewer]')
  await click('#threads-reviewer [data-action=steer]')
  await p.fill('[name=steer]', 'Draft')
  await p.keyboard.press('Escape')
  assert.equal(await p.locator('[name=steer]').count(), 0)
  await click('#threads-reviewer [data-action=steer]')
  await p.fill('[name=steer]', 'Check logs')
  await p.keyboard.press('Enter')
  await p.waitForSelector('#toast:has-text("纠偏指令已发送")')
  assert.equal(await p.locator('[name=steer]').count(), 0)
  assert.deepEqual(instructions, [['orchestration', 'send', '--to', 'dispatch:ctx_review',
    '--subject', 'Relaypod Steer', '--body', 'Check logs', '--json']])
  await click('#threads-reviewer .thread')
  await p.waitForSelector('#toast:has-text("已切换至对应线程")')
  await tab('config')
  await click('[data-action=section][data-value=roles]')
  await tab('map')
  await click('#threads-reviewer [data-action=role]')
  await p.waitForSelector('main.config [data-role=reviewer]:focus')
  await tab('map')
  await click('[data-action="adopt"]')
  await p.waitForSelector('main.loop .tree-link')
  assert.equal(await p.evaluate(() => document.body.scrollWidth), 320)
  assert.equal((await requests['factory.snapshot']()).orders[0].worktree.adopted, true)
  await click('.tree-link')
  const snap = await requests['factory.snapshot']()
  const meta = { id: snap.orders[0].id, at: new Date().toISOString() }
  const pass = { ...meta, verdict: 'pass', sha: 'ab1234567890', summary: '<img src=x>' + 'abc'.repeat(100) }
  let revision = snap.revision
  for (const ev of [
    { ...pass, type: 'review' },
    { ...pass, type: 'accept' },
    { ...meta, type: 'link-item', item: 2 }
  ])
    updateState(snap.stateFile, revision++, (s) => transition(s, ev))
  await click('[data-action=refresh]')
  await p.waitForSelector('.decision:has-text("已同步 Orca 原生决策卡 #2")')
  assert.equal(await p.locator('.decision-head [data-action=focus]').count(), 1)
  assert.equal(await p.locator('#needs-you .ticket').count(), 1)
  for (const theme of ['dark', 'light']) {
    await p.evaluate((colorScheme) => window.theme({ colorScheme }), theme)
    for (const width of [300, 320, 380]) {
      await p.setViewportSize({ width, height: 750 })
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width)
      assert.equal(await p.locator('img').count(), 0)
      await checkContrast()
    }
  }
  console.log('Inline decisions, cancellation, linked native card, overflow and escaping PASS')
  workspaces[1].active = false
  workspaces.push({
    id: 'paired',
    kind: 'folder',
    name: '远端 <img>',
    hostId: 'ssh:paired',
    path: '/remote',
    active: true
  })
  await click('[data-action=refresh]')
  await p.waitForSelector('.guide:has-text("Remote Host")')
  const remoteWidths = async (view) => {
    for (const theme of ['dark', 'light']) {
      await p.evaluate((colorScheme) => window.theme({ colorScheme }), theme)
      for (const width of [300, 320, 380]) {
        await p.setViewportSize({ width, height: 780 })
        assert.equal(await p.evaluate(() => document.documentElement.scrollWidth), width, view)
        if (view.startsWith('config-')) {
          assert.ok(await p.locator('.remote-skill').evaluate(el => el.open && el.scrollWidth <= el.clientWidth), view)
        }
        assert.equal(await p.locator('img').count(), 0)
        await checkContrast()
        await checkBrand()
      }
    }
  }
  assert.equal(await p.locator('img,.hub').count(), 0)
  await p.waitForSelector('main.guide :text("远端免装插件")')
  await p.waitForSelector('[data-action=bootstrap]:enabled')
  await remoteWidths('guide')
  await preview()
  workspaces.pop()
  space.active = true
  await click('[data-action=refresh]')
  await p.waitForSelector('main.map')
  assert.equal(await p.locator('.focus-notice').count(), 0)
  // A residual active Bot must not steal a selected worktree on refresh.
  workspaces[1].active = true
  await events['workspace.changed']({ context: { workspaceId: space.id } })
  await click('[data-action=refresh]')
  assert.equal((await requests['factory.snapshot']()).focusedBot, null)
  assert.equal(await p.locator('main.guide, .focus-notice').count(), 0)
  space.active = false
  await events['workspace.changed']({ context: { workspaceId: 'folder:other' } })
  await click('[data-action=refresh]')
  await p.waitForSelector('main.guide [data-action=bootstrap]:enabled')
  await click('[data-action=preset][data-value=auto]')
  await click('[data-action=bootstrap]')
  await p.waitForSelector('#bootstrap :text("一键补齐 / 同步")')
  assert.equal((await requests['factory.snapshot']()).config.mode, 'auto')
  await p.waitForSelector('#url:focus')
  assert.equal(await p.locator('.focus-notice').count(), 0)
  assert.equal(await p.inputValue('[name=botId]'), 'other')
  assert.ok(await p.locator('#url').isEnabled())
  await p.fill('#url', 'https://example.test/other')
  await click('[data-action=saveHook]')
  await p.waitForSelector('#bootstrap :text("重新同步配置")')
  assert.equal(secrets.get('scheduler-webhook-other'), 'https://example.test/other')
  assert.equal(secrets.get('scheduler-webhook-smoke'), url)
  await click('[data-action=bootstrap]')
  await p.waitForSelector('#toast:has-text("流水线配置已同步")')
  assert.deepEqual(
    automationCalls.map((args) => args[1]),
    ['trigger-options', 'create']
  )
  assert.equal(await p.locator('.readiness .green').count(), 4)
  console.log('Bootstrap, Git check, escaped names, isolated URL and idempotent resync PASS')
  workspaces[1].active = false
  workspaces.push({
    id: 'paired',
    kind: 'folder',
    name: '远端 <img>',
    hostId: 'ssh:paired',
    path: '/remote',
    active: true
  })
  await events['workspace.changed']({ context: { workspaceId: 'paired' } })
  await click('[data-action=refresh]')
  await p.waitForSelector('main.guide [data-action=bootstrap]:enabled')
  await click('[data-action=bootstrap]')
  await p.waitForSelector('#url:focus')
  for (const name of ['map', 'loop', 'config']) {
    await tab(name)
    if (name === 'loop') {
      await p.waitForSelector('.decision .question:has-text("通过")')
      await p.evaluate(() => refresh(true))
      await click('[data-action=new]')
      await p.waitForSelector('dialog [name=repoId]')
      await p.selectOption('dialog [name=repoId]', 'repo')
      assert.equal(await p.locator('dialog img').count(), 0)
      await click('dialog [data-action=close]')
    }
    if (name === 'config') {
      await p.waitForSelector('.readiness :text("已内嵌唤醒规则")')
      assert.equal(await p.locator('[name=model] option[value=remote-model]').count(), 4)
      await click('#bootstrap details:not(.remote-skill) summary')
      for (const lang of ['zh-CN', 'en', 'ja']) {
        await p.evaluate(async lang => { window.orca.locale = lang; await refresh(true) }, lang)
        await p.waitForFunction(lang => document.documentElement.lang === lang, lang)
        const skill = p.locator('#bootstrap .remote-skill')
        assert.equal(await skill.getAttribute('open'), null)
        await click('.remote-skill summary')
        await p.waitForSelector('[data-action=copyRemoteSkill]:visible')
        await remoteWidths(name + '-' + lang)
        await click('.remote-skill summary')
        console.log('Expanded remote Skill', lang, 'dark/light 300/320/380 PASS')
      }
      continue
    }
    await remoteWidths(name)
  }
  console.log('Remote guide, bootstrap, Map/Loop/Config light + dark 300/320/380 no overflow PASS')
  assert.deepEqual(errors, [])
  console.log(
    'model change, save, approval, new order, escaping, fixture isolation, Bot selection, copy, adoption and jump PASS'
  )
} finally {
  await browser.close()
  stop()
  rmSync(dir, { recursive: true, force: true })
}
