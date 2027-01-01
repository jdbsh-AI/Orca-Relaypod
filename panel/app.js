'use strict'
const $ = (selector) => document.querySelector(selector)
const panel = $('main')
const dialog = $('dialog')
const host = () => window.orca ?? globalThis.orca
const root = document.documentElement
const initialLang = root.lang
const readLocale = () =>
  RelaypodI18n.resolveLocale(host()?.locale, window.location?.search, initialLang, globalThis.navigator?.language)
let locale
const tr = (key, params) => RelaypodI18n.translate(locale, key, params)
const html = (key, params) => escapeText(tr(key, params))
let hydratedStale = false
let syncTimer
const rpc = (name, data = {}) => {
  if (hydratedStale && name !== 'snapshot') return Promise.reject(new Error(tr('loading')))
  return host().plugin.request('factory.' + name, { ...data, locale })
}
const escapeText = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;'
      })[c]
  )
let roles, levels, lanes, weekdayLabels
function setLanguage(next) {
  locale = next
  weekdayLabels = undefined
  root.lang = locale === 'zh' ? 'zh-CN' : locale
  panel.setAttribute?.('aria-label', tr('board'))
  roles = {
    scheduler: [tr('scheduler'), '#34d399', tr('idleScheduler')],
    planner: [tr('planner'), '#a78bfa', tr('idlePlanner')],
    developer: [tr('developer'), '#38bdf8', tr('idleDeveloper')],
    reviewer: [tr('reviewer'), '#fbbf24', tr('idleReviewer')],
    acceptance: [tr('acceptance'), '#fb7185', tr('idleAcceptance')]
  }
  levels = { easy: tr('easy'), medium: tr('medium'), hard: tr('hard') }
  lanes = {
    'needs-you': [tr('needs'), 'Needs you', 'amber', 'alert'],
    building: [tr('building'), 'Building', 'blue', 'code'],
    proving: [tr('proving'), 'Proving', 'lilac', 'shield'],
    planned: [tr('planned'), 'Planned', '', 'plan'],
    merged: [tr('delivered'), 'Merged', 'green', 'check']
  }
}
setLanguage(readLocale())
panel.innerHTML = `<p class="empty">${tr('loading')}</p>`
const brandLogo = `<svg aria-hidden="true" width="30" height="30" viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="orbTop" x1="8" y1="8" x2="40" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#fbbf24"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>
    <linearGradient id="orbBot" x1="40" y1="40" x2="8" y2="24" gradientUnits="userSpaceOnUse">
      <stop offset="0%" stop-color="#ea580c"/>
      <stop offset="100%" stop-color="#f97316"/>
    </linearGradient>
  </defs>
  <rect x="4.5" y="4.5" width="39" height="39" rx="12" fill="#0f172a" stroke="#111827" stroke-width="2.4"/>
  <path d="M12.5 23C13 16.5 18 12 24.5 12C29.5 12 33.4 14.6 35.3 18.6" stroke="url(#orbTop)" stroke-width="3.6" stroke-linecap="round"/>
  <path d="M31.5 18.5L36.2 19.6L37 14.8" stroke="#fb923c" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <path d="M35.5 25C35 31.5 30 36 23.5 36C18.5 36 14.6 33.4 12.7 29.4" stroke="url(#orbBot)" stroke-width="3.6" stroke-linecap="round"/>
  <path d="M16.5 29.5L11.8 28.4L11 33.2" stroke="#f97316" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
  <circle cx="24" cy="24" r="5" fill="#fb923c" stroke="#fef08a" stroke-width="1.8"/>
</svg>`
const paths = {
  refresh: 'M20 11a8 8 0 1 0-2 7M20 4v7h-7',
  map: 'M9 3h6v6H9z M12 9v4M5 16v-3h14v3 M2 16h6v5H2z M16 16h6v5h-6z',
  loop: 'M3 5H21V19H3z M9 5v14M15 5v14',
  config: 'M3 7h4m4 0h10M3 17h10m4 0h4 M7 4h4v6H7z M13 14h4v6h-4z',
  wake: 'M13 2 4 14h7l-1 8 10-13h-8z',
  alert: 'M12 3a9 9 0 1 0 .01 0 M12 8v5m0 3v.2',
  code: 'm7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16',
  shield: 'm12 2 8 3v7q0 6-8 10-8-4-8-10V5zM8 12l3 3 5-6',
  plan: 'M8 5H4v16h16V5h-4M8 3h8v4H8zM8 12h8m-8 4h5',
  check: 'M4 12l5 5L20 6',
  workspace: 'M3 4h18v13H3zM12 17v4m-5 0h10',
  arrow: 'M6 18 18 6M6 6h12v12',
  plus: 'M12 5v14M5 12h14',
  right: 'm9 6 6 6-6 6',
  close: 'M6 6l12 12M18 6 6 18'
}
const icon = (name, size = 15) =>
  `<svg aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[name]}"/></svg>`

// Role-Gear Bots share a 48-unit canvas without fragment IDs.
// Moving tools use separate SVG roots so Blink can composite the entire
// layer without relaying out the paths inside the robot on every frame.
const tools = {
  pencil: `<g>
        <path d="M39 13l5 3-7 14-5-3z" fill="#facc15" stroke="#111827" stroke-width="2.2" stroke-linejoin="round"/>
        <path d="M32 27l5 3-6 4z" fill="#ffedd5" stroke="#111827" stroke-width="2" stroke-linejoin="round"/>
      </g>`,
  wrench: `<path d="M21.5 16v-4Q14 8 21.5 3.5V8h5V3.5Q34 8 26.5 12v4z" fill="#e2e8f0" stroke="#111827" stroke-width="2" stroke-linejoin="round"/>`,
  gaze: `<circle cx="18" cy="25.5" r="1.2" fill="#111827"/>`,
  lens: `<g>
      <circle cx="31" cy="25.5" r="7.5" fill="#e0f2fe" stroke="#111827" stroke-width="2.6"/>
      <path d="M27.5 25.5h7" stroke="#ef4444" stroke-width="2" stroke-linecap="round"/>
      <circle cx="31" cy="25.5" r="2.4" fill="#111827"/>
      <circle cx="32.2" cy="24.2" r="0.9" fill="#ffffff"/>
      <path d="M36.5 31l5 5" stroke="#111827" stroke-width="3.2" stroke-linecap="round"/>
      <path class="glint" d="M29 23l2-1.5" stroke="#fff" stroke-width="2.4" stroke-linecap="round"/>
    </g>`,
  stamp: `<path d="M19.5 29l3 3 6.5-6.5" stroke="#4ade80" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"/>`,
  spark: `<path d="M37 4l1.7 4.3L43 10l-4.3 1.7L37 16l-1.7-4.3L31 10l4.3-1.7z" fill="#fde047" stroke="#111827" stroke-width="1.6" stroke-linejoin="round"/>`
}
const gear = { scheduler: [], planner: ['pencil'], developer: ['wrench'],
  reviewer: ['gaze', 'lens'], acceptance: ['stamp', 'spark'] }
const stickers = {
  scheduler: `
    <g class="bob">
      <path class="wave" d="M8 5q-6 4-5 11M40 5q6 4 5 11" stroke="#10b981" stroke-width="2.4" stroke-linecap="round"/>
      <path class="echo" d="M11 9q-4 3-4 7M37 9q4 3 4 7" stroke="#f59e0b" stroke-width="2.4" stroke-linecap="round"/>
      <path d="M9 24c0-9 6.5-13 15-13s15 4 15 13" stroke="#111827" stroke-width="2.6" stroke-linecap="round"/>
      <rect x="5" y="21" width="6" height="10" rx="3" fill="#facc15" stroke="#111827" stroke-width="2.4"/>
      <rect x="37" y="21" width="6" height="10" rx="3" fill="#facc15" stroke="#111827" stroke-width="2.4"/>
      <rect x="11" y="15" width="26" height="24" rx="8" fill="#34d399" stroke="#111827" stroke-width="2.6"/>
      <rect x="15" y="20" width="18" height="11" rx="4" fill="#ecfdf5" stroke="#111827" stroke-width="2.2"/>
      <circle cx="19" cy="25.5" r="1.6" fill="#111827"/>
      <circle cx="29" cy="25.5" r="1.6" fill="#111827"/>
      <path class="signal" d="M21.5 26h1l1-3 1 5 1-3h1" stroke="#059669" stroke-width="1.7" stroke-linejoin="round"/>
      <path d="M39 30c-2 4-6 5-12 5" stroke="#111827" stroke-width="2.4" stroke-linecap="round"/>
      <circle class="blink" cx="25" cy="35" r="2.2" fill="#f97316" stroke="#111827" stroke-width="1.6"/>
    </g>`,
  planner: `
    <g class="bob">
      <rect x="12" y="7" width="24" height="12" rx="3.5" fill="#2563eb" stroke="#111827" stroke-width="2.4"/>
      <path d="M16 13h16M24 9v8" stroke="#93c5fd" stroke-width="1.2" opacity="0.5"/>
      <path d="M17 15l5-4 5 3 4-3" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>
      <circle class="blink" cx="17" cy="15" r="1.6" fill="#fde047"/>
      <circle class="wave" cx="22" cy="11" r="1.6" fill="#fde047"/>
      <circle class="echo" cx="31" cy="11" r="1.6" fill="#34d399"/>
      <rect x="10" y="18" width="28" height="22" rx="8" fill="#a78bfa" stroke="#111827" stroke-width="2.6"/>
      <circle cx="19" cy="27.5" r="3.4" fill="#ffffff" stroke="#111827" stroke-width="2.2"/>
      <circle cx="29" cy="27.5" r="3.4" fill="#ffffff" stroke="#111827" stroke-width="2.2"/>
      <g>
        <circle cx="19.5" cy="27.5" r="1.4" fill="#111827"/>
        <circle cx="29.5" cy="27.5" r="1.4" fill="#111827"/>
      </g>
      <path d="M21 35h6" stroke="#111827" stroke-width="2.2" stroke-linecap="round"/>
    </g>`,
  developer: `
    <g class="bob">
      <rect x="8" y="14" width="32" height="25" rx="7" fill="#38bdf8" stroke="#111827" stroke-width="2.6"/>
      <rect x="12" y="18" width="24" height="15" rx="4" fill="#111827"/>
      <path d="M18 22.5l-2.5 2.5 2.5 2.5M26 22.5l2.5 2.5-2.5 2.5M23 21.5l-2 7" stroke="#38bdf8" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
      <rect class="blink" x="30" y="27.5" width="3" height="2" fill="#facc15"/>
      <rect x="16" y="35.5" width="16" height="2" rx="1" fill="#111827"/>
    </g>`,
  reviewer: `
    <path d="M13 15c1-5.5 5-8 11-8s10 2.5 11 8H13z" fill="#d97706" stroke="#111827" stroke-width="2.4" stroke-linejoin="round"/>
    <path d="M9 15h30" stroke="#111827" stroke-width="2.6" stroke-linecap="round"/>
    <rect x="10" y="15" width="26" height="24" rx="8" fill="#fbbf24" stroke="#111827" stroke-width="2.6"/>
    <circle cx="18" cy="25.5" r="2.6" fill="#ffffff" stroke="#111827" stroke-width="2"/>
    <path d="M15 21.5l5 1" stroke="#111827" stroke-width="2" stroke-linecap="round"/>
    <path d="M17 33.5h8" stroke="#111827" stroke-width="2" stroke-linecap="round"/>`,
  acceptance: `
    <g class="bob">
      <path d="M10 19c0-7.5 6-12 14-12s14 4.5 14 12H10z" fill="#fb923c" stroke="#111827" stroke-width="2.5" stroke-linejoin="round"/>
      <rect x="21" y="7" width="6" height="10" rx="2" fill="#fef08a" stroke="#111827" stroke-width="2"/>
      <path d="M7 19h34" stroke="#111827" stroke-width="2.8" stroke-linecap="round"/>
      <path d="M11 19h26v12c0 5-4 9-9 9h-8c-5 0-9-4-9-9V19z" fill="#fb7185" stroke="#111827" stroke-width="2.6"/>
      <rect x="15" y="23" width="18" height="12" rx="4" fill="#111827"/>
    </g>`
}
function sticker(role) {
  const parts = gear[role].map(part => tools[part]).join('')
  return role === 'developer' ? parts + stickers[role] : stickers[role] + parts
}
const symbols = $('#robot-symbols')
if (symbols) symbols.innerHTML = Object.keys(stickers)
  .map(role => `<symbol id="rp-robot-${role}" viewBox="0 0 48 48">${sticker(role)}</symbol>`).join('')

function robot(role, size = 36, layered = false) {
  if (!Object.hasOwn(stickers, role)) return ''
  const svg = (body, attributes) =>
    `<svg aria-hidden="true" ${attributes} width="${size}" height="${size}" viewBox="0 0 48 48" fill="none">${body}</svg>`
  const id = `data-robot="${role}"`
  if (size === 20) return svg(`<use href="#rp-robot-${role}"/>`, id)
  if (!layered) return svg(sticker(role), id)
  const parts = gear[role].map(part => svg(tools[part], `class="${part}"`)).join('')
  const base = svg(stickers[role], id)
  return `<span class="robot-layers">${role === 'developer' ? parts + base : base + parts}</span>`
}

let state,
  tab = 'map',
  catalog = [],
  stale = false,
  busy = false,
  dirty = false
let refreshId = 0,
  toastTimer,
  refreshTimer,
  botTimer,
  draft,
  githubDraft,
  draftGuard
const remoteBoard = () => state.config.attachedBot?.transport === 'remote-items'
const remoteSelector = () => remoteBoard() ? { environment: state.config.attachedBot.environment } : {}
const observing = () => state.config.attachedBot?.mode === 'observe'
let focusView = 'guide'
let guidePreset = 'semi-auto'
const unattachedFocus = (s = state) => s.focusedBot && !s.focusedBot.attached
const isolated = () => unattachedFocus() && focusView !== 'preview'
const attachedName = () => state.config.attachedBot?.name || tr('defaultStore')
const openRoles = new Set()
const graded = (role) => role === 'developer' || role === 'reviewer'
const fixedMap = (v) => ({ easy: v, medium: v, hard: v })
const expanded = new Set(['needs-you', 'building', 'proving', 'planned'])
const context = () => ({ revision: state.revision, sourceFile: state.stateFile })

function boardState(snapshot) {
  const stats = { ...snapshot.stats }
  const { items = [], workers = [] } = snapshot.liveBotWork ?? {}
  // A linked running Item and its dispatch are one job. Prefer the worker's
  // specific role unless the Item needs an owner decision.
  const decisions = new Set(items.filter((i) => i.status === 'needs_you').flatMap((i) => i.dispatchIds))
  const active = workers.filter((w) => !decisions.has(w.dispatchId))
  const dispatched = new Set(active.map((w) => w.dispatchId))
  const standalone = items.filter((i) => !i.dispatchIds.some((id) => dispatched.has(id)))
  const native = [...active, ...standalone].map((task) => {
    const role =
      task.status === 'planned'
        ? 'planner'
        : ['planner', 'reviewer', 'acceptance'].includes(task.role)
          ? task.role
          : 'developer'
    const waiting = task.status === 'waiting' || ['waiting', 'blocked', 'permission'].includes(task.state)
    let stage = role === 'reviewer' || role === 'acceptance' ? 'proving' : 'building'
    if (task.status === 'needs_you') {
      stage = 'needs-you'
    } else if (task.status === 'planned') {
      stage = 'planned'
      stats.planned++
    } else if (!waiting) stats.running++
    return { ...task, role, stage, waiting, working: !waiting && stage !== 'planned' }
  })
  stats.needsYou = snapshot.orders.filter(o => !o.cancelledAt && o.stage === 'needs-you').length +
    native.filter(t => t.stage === 'needs-you').length
  return { ...snapshot, native, stats }
}

// Persist only public Bot identity, counters and display enums. Free text (even
// task titles, workspace names and progress) can contain credentials. Recreate
// placeholder labels locally and never restore guards or actionable handles.
const cachePrefix = 'relaypod:cache:v1:'
const lastBot = cachePrefix + 'lastBot'
const recentBots = cachePrefix + 'recent'
const cacheLimit = 25000
const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 0
const publicLabel = s => typeof s === 'string' && /^[\p{L}\p{N}_. -]{1,64}$/u.test(s) &&
  !/(token|secret|password|bearer|gh[pousr]_|github_pat_|sk-|xox[baprs]-|[a-z\d_-]{32})/i.test(s) ? s : ''
function cacheKey(bot) {
  const env = bot?.environment ?? 'local'
  const id = bot?.botId
  const uuid = typeof id === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)
  return publicLabel(env) && (uuid || publicLabel(id)) && /^[a-z0-9][\w-]*$/i.test(id)
    ? cachePrefix + env + ':' + bot.botId : null
}
const phase = s => ['working', 'waiting', 'blocked', 'done', 'active', 'permission', 'inactive'].includes(s) ? s : 'inactive'
function summaryForCache(view) {
  const { config, stats } = view
  const bot = config.attachedBot
  const windows = {}
  for (const [key] of mergeRanges) {
    const w = stats.mergeWindows?.[key]
    if (!w) continue
    windows[key] = [count(w.total), w.buckets.slice(0, 31).map(b =>
      [/^[0-9: –-]{1,30}$/.test(b.label) ? b.label : '', count(b.count)])]
  }
  return {
    botId: bot.botId, environment: bot.environment || null, name: publicLabel(bot.name),
    observe: bot.mode === 'observe', auto: config.mode === 'auto', merge: config.mergePolicy === 'auto-merge-after-review',
    limit: count(view.concurrency?.limit ?? config.maxConcurrency), workers: count(view.concurrency?.runningWorkers),
    rounds: count(config.maxReviewRounds), running: count(stats.running), needsYou: count(stats.needsYou),
    planned: count(stats.planned), merged: count(view.mergedTotal ?? stats.merged), windows,
    roles: Object.keys(roles).map(role => [
      publicLabel(config.roles[role]?.model),
      (view.roleThreads?.[role] ?? []).slice(0, 12).map(t => [phase(t.state), t.kind === 'worker'])
    ]),
    spaces: view.workspaces.filter(w => bot.environment || w.active).slice(0, 64).map(w => phase(w.status?.state)),
    cards: [...view.orders.filter(o => !o.cancelledAt && o.stage !== 'merged'), ...view.native,
      ...view.orders.filter(o => !o.cancelledAt && o.stage === 'merged').slice(0, 20)]
      .filter(o => Object.hasOwn(lanes, o.stage)).slice(0, 100).map(o =>
        [o.stage, count(o.orcaItemNumber ?? o.number), Object.hasOwn(levels, o.difficulty) ? o.difficulty : 'medium'])
  }
}
function recentKeys() {
  const keys = JSON.parse(localStorage.getItem(recentBots) || '[]')
  return Array.isArray(keys) ? [...new Set(keys.filter(key => typeof key === 'string' &&
    key.startsWith(cachePrefix) && key.slice(cachePrefix.length).includes(':')))] : []
}
function savePreview(view) {
  try {
    const key = cacheKey(view.config.attachedBot)
    if (!key || unattachedFocus(view) || view.botsStale || view.liveBotWork?.stale) return
    const data = JSON.stringify(summaryForCache(view))
    if (new TextEncoder().encode(data).length > cacheLimit) return
    const keys = [key, ...recentKeys().filter(k => k !== key)]
    for (const expired of keys.splice(8)) localStorage.removeItem(expired)
    const index = JSON.stringify(keys)
    if (localStorage.getItem(key) !== data) localStorage.setItem(key, data)
    if (localStorage.getItem(recentBots) !== index) localStorage.setItem(recentBots, index)
    if (localStorage.getItem(lastBot) !== key) localStorage.setItem(lastBot, key)
  } catch { /* Sandboxed storage and quota failures are cache misses. */ }
}
function restorePreview(data) {
  const config = {
    mode: data.auto ? 'auto' : 'semi-auto', mergePolicy: data.merge ? 'auto-merge-after-review' : 'manual-pr',
    maxReviewRounds: count(data.rounds), roles: {},
    attachedBot: { botId: data.botId, environment: data.environment, name: publicLabel(data.name) || data.botId,
      mode: data.observe ? 'observe' : 'workflow', transport: data.environment ? 'remote-items' : 'local' }
  }
  const roleThreads = {}
  Object.keys(roles).forEach((role, i) => {
    const [model, threads] = data.roles[i]
    config.roles[role] = { model: publicLabel(model), agent: '', effortMap: fixedMap(null), efforts: [] }
    roleThreads[role] = threads.map(([s, worker]) => ({
      title: roles[role][0], kind: worker ? 'worker' : 'bot-chat', state: phase(s)
    }))
  })
  const mergeWindows = {}
  for (const [key] of mergeRanges) {
    const [total, buckets] = data.windows[key]
    mergeWindows[key] = { total: count(total), buckets: buckets.map(([label, n]) => ({ label: String(label), count: count(n) })) }
  }
  return {
    config, roleThreads, locale, agents: [], native: [], mergeQueue: [],
    stats: { running: count(data.running), needsYou: count(data.needsYou), merged: count(data.merged),
      planned: count(data.planned), mergeWindows },
    mergedTotal: count(data.merged), concurrency: { runningWorkers: count(data.workers), limit: count(data.limit) },
    orders: data.cards.filter(([stage]) => Object.hasOwn(lanes, stage)).map(([stage, n, level], i) => ({
      id: 'preview-' + i, stage, title: tr('taskPrefix') + lanes[stage][0], orcaItemNumber: count(n) || i + 1,
      difficulty: Object.hasOwn(levels, level) ? level : 'medium', consecutiveRejects: 0
    })),
    workspaces: data.spaces.map((s, i) => ({ active: true, name: 'Worktree ' + (i + 1), status: { state: phase(s) } }))
  }
}
function hydrate(target, environment) {
  if (document.hidden || busy || applying || tab === 'config' || dialog.open) return
  try {
    const keys = recentKeys()
    const matches = target && keys.filter(k => environment === undefined
      ? k.endsWith(':' + target) : k === cacheKey({ botId: target, environment }))
    const key = target ? matches.length === 1 && matches[0] : localStorage.getItem(lastBot)
    if (!key || !keys.includes(key) || key === cacheKey(state?.config.attachedBot)) return
    const raw = localStorage.getItem(key)
    if (!raw || raw.length > cacheLimit || new TextEncoder().encode(raw).length > cacheLimit) return
    const data = JSON.parse(raw)
    if (cacheKey(data) !== key) return
    const preview = restorePreview(data)
    hydratedStale = true
    lastSnapshot = selection = steering = prView = null
    draft = githubDraft = null
    dirty = composingAnswer = false
    decisionNotes.clear()
    expandedNotes.clear()
    heatSource = 'orders'
    archivedOrders = []
    showHistory = false
    openRoles.clear()
    state = preview
    render()
  } catch { /* Corrupt entries cannot block the live request. */ }
}

function toast(message, error = false) {
  const t = $('#toast')
  clearTimeout(toastTimer)
  t.innerHTML = escapeText(message)
  t.hidden = false
  t.className = error ? 'red' : ''
  toastTimer = setTimeout(
    () => {
      t.hidden = true
    },
    message.length > 90 ? 9000 : error ? 5400 : 2800
  )
}
function focusGuide() {
  const bot = state.focusedBot
  const name = bot.name
  const remote = bot.isLocal === false
  const status = state.bootstrap?.botId === bot.id ? state.bootstrap : null
  const reason = state.botsStale
    ? tr('botsError')
    : status && !status.isLocal && !status.environment
      ? status.reason || tr('folderError')
      : ''
  return `<section class="card stack onboarding" aria-labelledby="guide-title">
    <div class="row between"><div class="grow"><strong>${escapeText(name)}</strong>
      ${bot.agent ? `<span class="code"> · ${escapeText(bot.agent)}</span>` : ''}</div>
      <span class="pill ${remote ? 'blue host-badge' : 'amber'}">${remote ? escapeText(bot.serverName) + tr('remoteBadge') : tr('notLinked')}</span></div>
    <h2 id="guide-title">${remote ? tr('remoteTitle') : tr('localTitle')}</h2>
    <p>${remote ? tr('remoteIntro') : tr('localIntro')}</p>
    ${presetControls(guidePreset === 'auto', reason ? 'disabled' : '')}
    ${!remote && status?.skillStatus === 'outdated' ? `<small class="amber">${tr('updateSkill')}</small>` : ''}
    <button class="primary" data-action="bootstrap" ${reason ? 'disabled' : ''}>${html(remote ? 'applyRemoteNamed' : 'applyNamed', { name })}</button>
    ${reason ? `<small class="amber">${escapeText(reason)}</small>` : ''}
    <button class="ghost blue" data-action="chooseBot">${tr('manualConfig')}</button>
    ${state.config.attachedBot ? `<button class="ghost small" data-action="preview">${html('preview', { name: attachedName() })}</button>` : ''}
  </section>`
}

const views = { map: 'Map', loop: 'Loop', config: 'Config' }
const switches = {
  mode: { 'semi-auto': 'semi', auto: 'auto' },
  mergePolicy: { 'manual-pr': 'manual', 'auto-merge-after-review': 'autoMerge' }
}
let topbar
function mountHeader() {
  const root = $('header')
  root.innerHTML = `<div class="brand row">${brandLogo}<h1>Relaypod</h1>
    <small class="affiliation ellipsis" data-part="affiliation"></small>
    <button class="amber tint update-chip" data-action="showUpdate" data-part="update" hidden></button>
    <small class="amber sync-status" data-part="incomplete">${icon('alert')}<span data-part="syncLabel"></span></small>
    <button class="ghost" data-action="refresh" data-part="refresh">${icon('refresh', 17)}</button></div>
    <div data-part="board">
      <div class="metrics">
        <button class="tint green" data-action="jump" data-value="building"><i class="lamp" data-part="lamp"></i><span data-part="running"></span> <b data-part="runningCount"></b></button>
        <button class="tint amber" data-action="jump" data-value="needs-you"><span data-part="needs"></span> <b data-part="needsCount"></b></button>
        <button class="tint orange" data-action="jump" data-value="merged"><span data-part="merged"></span> <b data-part="mergedCount"></b></button>
      </div>
      <div class="modes">${Object.entries(switches).map(([key, values]) =>
        `<div class="switch">${Object.entries(values).map(([value, label]) =>
          `<button data-action="switch" data-key="${key}" data-value="${value}" data-part="${label}"></button>`
        ).join('')}</div>`
      ).join('')}</div>
    </div>
    <div class="focus-notice amber tint" role="status" data-part="notice">
      <strong data-part="target"></strong><button class="ghost" data-action="returnGuide" data-part="back"></button>
    </div>
    <nav data-part="nav">${Object.entries(views).map(([key, en]) =>
      `<button data-action="tab" data-value="${key}" data-part="${key}">${icon(key, 14)}<span data-part="${key}Label"></span><small data-part="${key}En">${en}</small></button>`
    ).join('')}</nav>`
  return Object.fromEntries([...root.querySelectorAll('[data-part]')].map(el => [el.dataset.part, el]))
}

function header() {
  // Keep pointer targets alive across snapshots, even between pointerdown and pointerup.
  topbar ??= mountHeader()
  const h = topbar
  const text = (node, value) => {
    if (node.textContent !== String(value)) node.textContent = value
  }
  updateBadge()
  h.refresh.setAttribute('aria-busy', String(hydratedStale || !!syncTimer))
  h.config.disabled = hydratedStale
  h.refresh.title = tr(hydratedStale ? 'loading' : 'refreshBoard')
  h.refresh.setAttribute('aria-label', h.refresh.title)

  const notice = !!unattachedFocus() && focusView !== 'guide'
  const board = !isolated()
  const bot = board && state.config.attachedBot
  h.incomplete.hidden = !bot || !state.liveBotWork?.stale
  h.incomplete.title = tr('incomplete')
  text(h.syncLabel, h.incomplete.title)
  const affiliation = !bot ? '' : remoteBoard()
    ? tr('remoteBotLabel', { host: bot.environment, bot: bot.name })
    : tr('localBotLabel', { bot: bot.name })
  h.affiliation.hidden = !affiliation
  h.affiliation.title = affiliation
  text(h.affiliation, affiliation)
  // Detach isolated controls without discarding the nodes or changing their order.
  const root = $('header')
  if (board !== h.nav.isConnected) {
    if (board) {
      root.insertBefore(h.board, h.notice.isConnected ? h.notice : null)
      root.append(h.nav)
    } else {
      h.board.remove()
      h.nav.remove()
    }
  }
  if (notice !== h.notice.isConnected) {
    if (notice) root.insertBefore(h.notice, board ? h.nav : null)
    else h.notice.remove()
  }
  if (notice) {
    h.target.hidden = focusView !== 'preview'
    text(h.target, h.target.hidden ? '' : tr('previewTarget', { name: attachedName() }))
    text(h.back, tr('returnGuide', { name: state.focusedBot.name }))
  }
  if (!board) return
  const { running, needsYou, merged } = state.stats
  h.lamp.classList.toggle('active', !!running)
  for (const [label, count] of Object.entries({ running, needs: needsYou, merged })) {
    text(h[label], tr(label))
    text(h[label + 'Count'], count)
  }
  for (const [key, values] of Object.entries(switches)) {
    for (const [value, label] of Object.entries(values)) {
      text(h[label], tr(label))
      h[label].disabled = hydratedStale || observing()
      h[label].setAttribute('aria-pressed', String(state.config[key] === value))
    }
  }
  h.nav.setAttribute('aria-label', tr('views'))
  for (const key of Object.keys(views)) {
    h[key].setAttribute('aria-current', String(tab === key))
    text(h[key + 'Label'], tr(key))
    h[key + 'En'].hidden = locale !== 'zh'
  }
}
function effort(config, level) {
  const v = config.effortMap[level]
  if (v === null) return tr('default')
  if (config.efforts.includes(v)) return v
  return catalog.find((m) => m.agent === config.agent && m.model === config.model)?.defaults[level] ?? tr('default')
}
function schedulerLabel() {
  const bot = state.config.attachedBot
  return bot ? [bot.name, bot.agent].filter(Boolean).join(' · ') : tr('noBot')
}
function roleActivity(role) {
  const [title, color, idle] = roles[role]
  const cfg = state.config.roles[role]
  const { orders, stats, native } = state
  const task = native.find((t) => t.role === role && t.working)
  const order = orders.find(
    (o) =>
      !o.cancelledAt &&
      {
        planner: o.stage === 'planned',
        developer: o.stage === 'building',
        reviewer:
          o.stage === 'proving' && !o.reviewedSha && !['verifying', 'merging'].includes(o.remoteStage),
        acceptance:
          o.stage === 'proving' && (o.reviewedSha || o.remoteStage === 'verifying') && !o.approvedSha
      }[role]
  )
  const active =
    (order?.stage === 'planned' ? (task ?? order) : (order ?? task)) ??
    native.find((t) => t.role === role && t.stage === 'planned')
  const threads = state.roleThreads?.[role] ?? []
  const working = threads.find((t) => t.state === 'working')
  const engaged = !!working
  const text =
    working?.title ??
    (role === 'scheduler' && (stats.running || stats.planned || stats.needsYou)
      ? tr(stats.needsYou ? 'activeNeeds' : 'activePlanned', { running: stats.running, count: stats.needsYou || stats.planned })
      : active
        ? active.retryPath
          ? tr('reworkPending', { path: active.retryPath })
          : (active.stage === 'needs-you' ? tr('pendingPrefix') : tr('taskPrefix')) + active.title
        : (threads[0]?.title ?? idle))
  const depth =
    role === 'scheduler'
      ? tr('follows')
      : role === 'developer' && order && !order.retryPath
        ? (active.resolvedEffort ?? tr('default'))
        : effort(cfg, graded(role) ? (active?.difficulty ?? 'medium') : 'medium')
  return { role, title, color, cfg, engaged, text, depth }
}
let steering = null
function steerable(t) {
  return t.kind === 'worker' && t.state === 'working' &&
    !observing() && !state.liveBotWork?.stale && /^ctx_[a-zA-Z0-9_-]+$/.test(t.dispatchId)
}
const expandedNotes = new Set()
function duration(ms) {
  const minutes = Math.floor(ms / 60000)
  return (minutes >= 60 ? Math.floor(minutes / 60) + 'h ' : '') + minutes % 60 + 'm'
}
function threadTime(t) {
  if (t.kind !== 'worker' || t.state !== 'working') return ''
  const now = Date.now()
  const time = value => typeof value === 'number' ? value : Date.parse(value)
  const started = time(t.startedAt)
  const activity = [time(t.lastActivityAt), time(t.progressUpdatedAt)].filter(value => value > 0)
  const idle = now - Math.max(started || 0, ...activity)
  const elapsed = started > 0 && started <= now ? `<small>${html('elapsed', { time: duration(now - started) })}</small>` : ''
  const warning = activity.length && idle > 600000
    ? `<small class="amber">⚠ ${html('stalled', { time: duration(idle) })}</small>` : ''
  return elapsed + warning
}
function progress(t, role, i) {
  if (t.kind !== 'worker' || t.state !== 'working') return ''
  const note = t.progressNote && t.dispatchId
    ? `<button class="progress-note ghost small" data-action="progress" data-id="${escapeText(t.dispatchId)}"
        aria-expanded="${expandedNotes.has(t.dispatchId)}"><span>${escapeText(t.progressNote)}</span></button>` : ''
  return `<div class="row thread-time" data-thread-role="${role}" data-index="${i}">${threadTime(t)}</div>` + note
}

function updateTimers() {
  for (const node of panel.querySelectorAll('.thread-time')) {
    const t = state.roleThreads[node.dataset.threadRole]?.[node.dataset.index]
    if (!t) continue
    const text = threadTime(t)
    if (node.innerHTML !== text) node.innerHTML = text
  }
}
function threadList(role, open) {
  const threads = state.roleThreads?.[role] ?? []
  const labels = { working: tr('working'), waiting: tr('waiting'), blocked: tr('blocked'), done: tr('done') }
  const rows = threads
    .map((t, i) => {
      const tags = [t.agent, t.model, t.branch]
        .filter(Boolean)
        .map((v) => `<span class="pill ellipsis" title="${escapeText(v)}">${escapeText(v)}</span>`)
        .join('')
      const thread = `<button class="thread" data-action="focus" data-value="${role}" data-id="${i}" title="${escapeText(t.title)}">
      <span class="row"><i class="lamp ${t.state === 'working' ? 'active' : ''}"></i>
      <span class="grow ellipsis">${escapeText(t.title)}</span><small>${Object.hasOwn(labels, t.state) ? labels[t.state] : tr('working')}</small>${icon('arrow', 12)}</span>
      <span class="thread-tags">${tags}</span></button>`
      if (!steerable(t)) return thread + progress(t, role, i)
      const expanded = !!steering && steering.id === t.dispatchId
      const title = html('steerHint')
      return `<div class="steerable">${thread}
        <button class="steer small blue" data-action="steer" data-id="${escapeText(t.dispatchId)}"
          title="${title}" aria-expanded="${expanded}">${tr('steer')}</button></div>${progress(t, role, i)}
        ${expanded ? `<div class="row steer-editor"><input name="steer" maxlength="1000" autocomplete="off"
          placeholder="${title}" aria-label="${title}" value="${escapeText(steering.message)}">
          <button class="primary" data-action="sendSteer">${tr('steerSend')}</button></div>` : ''}`
    })
    .join('')
  return `<div class="threads" id="threads-${role}" ${open ? '' : 'inert'}><div>
    <div class="thread-list"><h3>${tr('threads')}</h3>
    ${rows || `<p class="empty">${tr('noThreads')}</p>`}
    <button class="ghost blue" data-action="role" data-value="${role}">${role === 'scheduler' ? tr('linkBot') + ' →' : tr('roleSettings') + ' →'}</button>
  </div></div></div>`
}
function roleRow({ role, title, color, cfg, engaged, text, depth }, index, lastActive) {
  const open = openRoles.has(role)
  const bot = state.config.attachedBot
  const subtitle = role === 'scheduler' ? (bot ? bot.agent ?? '' : tr('noBot')) : cfg.model
  const hint = role === 'scheduler' ? tr('linkBot') : tr('roleHint', { title, agent: cfg.agent, depth })
  return `<div class="branch${engaged ? ' working' : ''}" style="--role:${color}">
    <svg aria-hidden="true" viewBox="0 0 20 64" fill="none">
      <path d="M5 0V35H19${index < 4 ? 'M5 35V64' : ''}" stroke="currentColor" stroke-opacity=".48"/>
    </svg>
    ${index < 4 ? '<svg class="extension" aria-hidden="true"><line x1="5" x2="5" y2="100%" stroke="currentColor" stroke-opacity=".48"/></svg>' : ''}
    ${index <= lastActive ? `<i aria-hidden="true" class="flow trunk${index === lastActive ? ' end' : ''}"></i>` : ''}
    ${engaged ? '<i aria-hidden="true" class="flow spur"></i>' : ''}
    <div class="card role role-card${engaged ? ' is-working' : ''}">
      <div class="role-head">
        <button class="role-toggle" data-action="threads" data-value="${role}" aria-expanded="${open}" aria-controls="threads-${role}">
          <span class="avatar">${robot(role, 36, true)}<i class="lamp ${engaged ? 'active' : ''}"></i></span>
          <span class="row"><strong>${title}</strong><span class="code grow ellipsis" title="${escapeText(subtitle)}">${escapeText(subtitle)}</span></span>
          <span class="activity ellipsis ${engaged ? 'live' : ''}">${escapeText(text)}</span>${icon('right', 12)}
        </button>
        <button class="pill ellipsis" data-action="role" data-value="${role}" title="${escapeText(hint)}">${escapeText(depth)}</button>
      </div>
      ${threadList(role, open)}
    </div></div>`
}
const mergeRanges = [
  ['7d', 'trend', 'rangeWeek'],
  ['30d', 'trendMonth', 'rangeMonth'],
  ['all', 'trendAll', 'rangeAll'],
  ['today', 'trendToday', 'rangeToday']
]
let mergeRangeIndex = 0
let heatSource = 'orders'
let prView
function prRepo() {
  const repo = state.config.githubIntake?.repo
  return /^[a-z0-9][a-z0-9-]{0,38}(?<!-)\/(?!\.{1,2}$)[a-z0-9_.-]{1,100}$/i.test(repo) ? repo : ''
}

async function loadPrView(refresh = false) {
  const repo = prRepo()
  if (!repo || heatSource !== 'pr' || tab !== 'map' || isolated()) return
  if (!refresh && prView?.repo === repo && (prView.loading || prView.expires > Date.now())) return
  const view = prView = { repo, loading: true }
  try {
    const data = await rpc('github.merges', { ...context(), repo, refresh })
    view.windows = data.prMergeWindows
  } catch {
    view.windows = null
  }
  view.loading = false
  view.expires = Date.now() + (view.windows ? 90000 : 10000)
  if (!document.hidden && prView === view && tab === 'map' && heatSource === 'pr' && !isolated()) render()
}

function trend() {
  const repo = prRepo()
  const pr = repo && heatSource === 'pr'
  const view = prView?.repo === repo ? prView : null
  const source = repo ? `<div class="switch heat-switch">
    <button data-action="heatSource" data-value="orders" aria-pressed="${!pr}">${tr('heatOrders')}</button>
    <button data-action="heatSource" data-value="pr" aria-pressed="${!!pr}">GitHub PR</button></div>` : ''
  const windows = pr ? view?.windows : state.stats.mergeWindows
  const grid = windows ? heatGrid(windows) : `<small role="status">${tr(!view || view.loading ? 'prLoading' : 'prUnavailable')}</small>`
  return `<section class="card heat-card stack">
    <div class="row between"><h3 class="ellipsis" title="${escapeText(pr ? repo : tr('heatScope'))}">${pr ? escapeText(repo) : tr('heatTasks')}</h3>${source}</div>
    <small>${tr(pr ? 'heatPrScope' : 'heatScope')}</small>${grid}</section>`
}

function heatGrid(windows) {
  const [range, heading, short] = mergeRanges[mergeRangeIndex]
  const { total, buckets } = windows[range]
  const hint = html('cycleRange', { title: tr(heading), count: total })
  const peak = Math.max(0, ...buckets.map(b => b.count))
  const week = range === '7d'
  const hourly = range === 'today'
  // The store labels calendar dates in local time. Read the ISO date as a
  // civil day in UTC to avoid shifting the weekday west of Greenwich.
  if (week) weekdayLabels ??= new Intl.DateTimeFormat(locale, {
    weekday: locale === 'en' ? 'short' : 'narrow', timeZone: 'UTC'
  })
  const current = hourly ? Math.floor(new Date().getHours() / 4) : 6
  const cells = buckets.map(({ label, count }, i) => {
    const ratio = count / Math.max(1, peak)
    const level = !count ? 0 : ratio <= 0.34 ? 1 : ratio <= 0.67 ? 2 : 3
    const date = hourly ? label.replace(/([0-9]{2})/g, '$1:00') : label
    let tick = ''
    if (hourly) tick = label.slice(0, 2) + 'h'
    if (week) {
      const day = Date.parse(label)
      tick = i === current ? tr('heatToday') : Number.isFinite(day) ? weekdayLabels.format(day) : label
    }
    return `<span class="heat-slot" title="${html('day', { date, count })}">
      <span class="heat-cell lv${level}">${tick && count ? escapeText(count) : ''}</span>
      ${tick ? `<span class="heat-tick${i === current ? ' is-now' : ''}">${escapeText(tick)}</span>` : ''}
    </span>`
  }).join('')
  const summary = week || range === '30d'
    ? html('heatDays', { count: buckets.filter(b => b.count > 0).length, days: buckets.length })
    : html('heatPeak', { count: peak })
  const legend = [0, 1, 2, 3].map(level => `<i class="lv${level}"></i>`).join('')
  return `<button type="button" class="trend" data-action="mergeRange" data-range="${range}" title="${hint}" aria-label="${hint}">
    <span class="row between"><span class="row"><small>${html(heading)}</small><strong class="orange">${escapeText(total)}</strong></span><span class="pill orange">${html(short)} ↻</span></span>
    <span class="heat-grid">${cells}</span>
    <span class="row between small"><span>${summary}</span>
      <span class="heat-legend">${html('heatLess')}${legend}${html('heatMore')}</span>
    </span>
  </button>`
}
function treeLabels(tree) {
  return [tree.branch, tree.hostId]
    .map((value, i) =>
      value
        ? `<span class="pill ellipsis ${i ? 'small' : 'blue'}" title="${escapeText(value)}">${escapeText(value)}</span>`
        : ''
    )
    .join('')
}

function treeLink(order) {
  const tree = order.worktree ?? {}
  const id = tree.workspaceId ?? order.worktreeId
  const remote = remoteBoard()
  const dispatch = remote && order.dispatchId
  if (!id && !dispatch) return ''
  const disabled = remote
    ? order.reused || (!dispatch && !order.worktreeStillAlive)
    : order.worktreeStillAlive === false && !state.runtimePartial
  const e = escapeText
  const label = tree.name || id || tr('openWorker')
  return `<button class="tree-link" data-action="workspace" data-value="${e(id)}" ${remote ? `data-id="${e(order.id)}"` : ''}
    title="${e(remote ? label : tree.path || id)}" ${disabled ? 'disabled' : ''}>
    <span class="row">${icon('workspace', 13)}<span class="ellipsis grow">${e(label)}</span>
    ${tree.adopted ? `<small class="green">${tr('adopted')}</small>` : ''}${icon('arrow', 12)}</span>
    ${tree.branch || tree.hostId ? `<span class="badges">${treeLabels(tree)}</span>` : ''}
  </button>`
}

function runtime() {
  const labels = {
    active: tr('active'),
    working: tr('working'),
    done: tr('done'),
    permission: tr('permission'),
    waiting: tr('pending'),
    blocked: tr('blocked')
  }
  const workspaces = state.workspaces.filter((w) => remoteBoard() || w.active)
  if (hydratedStale) {
    const rows = workspaces.map(w => `<div class="space row"><strong class="grow">${escapeText(w.name)}</strong>
      <small>${escapeText(labels[w.status.state] ?? tr('unknown'))}</small></div>`)
    return `<div class="card runtime"><h2>${tr('spaces')}</h2>${rows.join('')}</div>`
  }
  const released = state.orders.filter(
    (o) => (o.stage === 'merged' || o.cancelledAt) && o.worktreeStillAlive && !o.reused
  )
  const e = escapeText
  return `<div class="card runtime"><h2>${tr('spaces')}</h2>
    ${workspaces
      .map(
        (w) => `<div class="space row">
      <button class="tree-link ghost grow" data-action="workspace" data-value="${e(w.id)}" title="${e(remoteBoard() ? w.name : [w.project, w.path].filter(Boolean).join(' · '))}">
        <span class="row">${icon('workspace')}<strong class="ellipsis grow">${e(w.name)}</strong><small>${Object.hasOwn(labels, w.status?.state) ? labels[w.status.state] : tr('unknown')}</small>${icon('arrow', 12)}</span>
        <span class="badges">${treeLabels(w)}</span>
      </button>
      ${
        remoteBoard()
          ? `<small>${tr('readOnly')}</small>`
          : w.kind !== 'worktree'
            ? ''
            : w.managed
              ? `<small class="green">${tr('adopted')}</small>`
              : `<button data-action="adopt" class="tint blue" data-value="${e(w.id)}" ${observing() ? 'disabled' : ''}>${tr('adopt')}</button>`
      }
    </div>`
      )
      .join('')}
    ${released
      .map(
        (o) => `<div class="release"><small>${o.cancelledAt ? tr('cancelled') : tr('delivered')} · ${e(o.title)}</small>
      ${treeLink(o)}<small class="amber">${tr('cleanup')}</small></div>`
      )
      .join('')}
    ${state.agents
      .map(
        (agent) => `<div class="row"><i class="lamp ${agent.state === 'working' ? 'active' : ''}"></i>
      <span class="grow ellipsis">${escapeText(agent.task?.title || agent.title || agent.agent || 'Agent')}</span><small>${Object.hasOwn(labels, agent.state) ? labels[agent.state] : tr('unknown')}</small></div>`
      )
      .join('')}
    ${!workspaces.length && !state.agents.length && !released.length ? `<p class="empty">${tr('noSessions')}</p>` : ''}
    ${state.runtimePartial ? `<small>${tr('partial')}</small>` : ''}</div>`
}
function mountMap() {
  const rows = Object.keys(roles).map(roleActivity)
  const lastActive = rows.findLastIndex((row) => row.engaged)
  // A pending work order can count as running even when every thread is idle.
  const hubWorking = lastActive >= 0
  const active = state.concurrency?.runningWorkers ?? Object.values(state.roleThreads ?? {}).flat()
    .filter(t => t.kind === 'worker' && t.state === 'working').length
  const mismatch =
    unattachedFocus() ||
    (state.focusedBot && state.focusedBot.id !== state.config.attachedBot?.botId)
  const target = attachedName()
  mountRegions([`<section class="card hub row">
    <span class="hub-pod${hubWorking ? ' is-working' : ''}" aria-hidden="true">
    <svg viewBox="0 0 48 48" fill="none" xmlns="http://www.w3.org/2000/svg">
      <!-- 4 relay connectors -->
      <path d="M24 6.5V11M24 37V41.5M6.5 24H11M37 24H41.5" stroke="#111827" stroke-width="2.8" stroke-linecap="round"/>
      <circle cx="24" cy="6.5" r="2.5" fill="#34d399" stroke="#111827" stroke-width="2"/>
      <circle cx="41.5" cy="24" r="2.5" fill="#38bdf8" stroke="#111827" stroke-width="2"/>
      <circle cx="24" cy="41.5" r="2.5" fill="#fbbf24" stroke="#111827" stroke-width="2"/>
      <circle cx="6.5" cy="24" r="2.5" fill="#c084fc" stroke="#111827" stroke-width="2"/>
      <!-- Outer pod shell -->
      <rect x="11" y="11" width="26" height="26" rx="9" fill="#fb923c" stroke="#111827" stroke-width="2.6"/>
      <!-- Inner dark chamber -->
      <circle cx="24" cy="24" r="8.6" fill="#0f172a" stroke="#111827" stroke-width="2"/>
    </svg>
    <i class="hub-core-ring"></i><i class="hub-beacon"></i></span>
    <div class="grow"><h2>${tr('hub')}</h2>
    <button class="jump amber" data-action="jump" data-value="needs-you">${html('needsCount', { count: state.stats.needsYou })} ${icon('right', 12)}</button></div>
    <button class="tint ${mismatch ? 'amber' : 'green'}" data-action="wake" title="${html('wake', { target })}" ${observing() ? 'disabled' : ''}>${icon('wake', 13)}<span class="ellipsis">${html('wake', { target: mismatch ? target : 'Bot' })}</span></button></section>`,
    `<small class="quota"><svg class="quota-line" aria-hidden="true"><line x1="5" x2="5" y2="100%" stroke="currentColor" stroke-opacity=".48"/></svg>
      ${html('quota', { active, limit: state.concurrency?.limit ?? state.config.maxConcurrency })}</small>`,
    rows.map((row, i) => roleRow(row, i, lastActive)),
    `<div class="overview stack">
    ${!state.orders.some((o) => !o.cancelledAt) && !observing() ? `<button class="primary" data-action="new">＋ ${tr('new')}</button>` : ''}
    ${trend()}</div>`, runtime()])
}

const decisionNotes = new Map()
const canWakeScheduler = () =>
  state.config.attachedBot?.mode === 'workflow' && state.webhookConfigured
// Keep drafts out of snapshots and storage. A version or link change is not a new question.
const nativeDrafts = new Map()
const pendingAnswers = new Map()
const expired = pending => Date.now() - pending.sentAt >= 90000
const waiting = pending => pending && !expired(pending)
const syncLabel = pending => tr(expired(pending) ? 'nativeTimeout' : 'nativeWaiting', {
  seconds: Math.floor((Date.now() - pending.sentAt) / 1000)
})
function answerSummary(q, d) {
  const text = d.answers.flatMap(({ choices, text }, i) =>
    [...choices.map(n => q.decisions[i].replies[n - 1].label), text.trim()]
  ).filter(Boolean).join(' · ').replace(/\s+/g, ' ')
  return text.length > 160 ? text.slice(0, 159).replace(/[\ud800-\udbff]$/, '') + '…' : text
}
function fastPoll() {
  const bot = state.config.attachedBot
  return [...pendingAnswers.values()].some(p => p.botId === bot?.botId &&
    p.environment === bot?.environment && Date.now() - p.sentAt < 60000)
}
function reconcileAnswers() {
  if (!pendingAnswers.size || state.liveBotWork?.stale) return
  let synced = false
  for (const [key, p] of pendingAnswers) {
    if (key !== nativeKey(p)) continue
    if (state.orders.some(o => o.stage === 'needs-you' && o.nativeQuestion && nativeKey(o.nativeQuestion) === key)) continue
    pendingAnswers.delete(key)
    nativeDrafts.delete(key)
    synced = true
  }
  if (synced) toast(tr('nativeSynced'))
}
function updateAnswerTimers() {
  if (tab !== 'loop' || !pendingAnswers.size || composingAnswer) return
  for (const label of panel.querySelectorAll('[data-sync]')) {
    const pending = pendingAnswers.get(label.dataset.sync)
    if (!pending) continue
    if (expired(pending)) return render()
    label.textContent = syncLabel(pending)
  }
}
function nativeKey(q, event = q.eventId) {
  const bot = state.config.attachedBot
  return JSON.stringify([bot?.environment, bot?.botId, q.itemNumber, event])
}
function nativeQuestions(q) {
  return q.decisions.length ? q.decisions : [{
    question: q.gist && q.text !== q.gist ? q.text : '', replies: []
  }]
}
function nativeDraft(q) {
  const key = nativeKey(q)
  const questions = nativeQuestions(q)
  const d = nativeDrafts.get(key)
  if (d && d.answers.length === questions.length) return d
  nativeDrafts.set(key, {
    answers: questions.map(() => ({ choices: [], text: '' }))
  })
  return nativeDrafts.get(key)
}
function currentQuestion(id) {
  return state.orders.find(o => o.id === id && o.stage === 'needs-you')?.nativeQuestion
}
const complete = d => d.answers.every(a => a.choices.length || a.text.trim())
function copyAnswer(q, d) {
  const lines = nativeQuestions(q).map((question, i) => {
    const { choices, text } = d.answers[i]
    const labels = choices.map(n => n + '. ' + question.replies[n - 1].label)
    return [question.question, ...labels, text.trim()].filter(Boolean).join('\n')
  })
  return copyGuide(['[item:#' + q.itemNumber + ' event:' + q.eventId + ']', ...lines].join('\n\n'))
}
function nativeContext(q) {
  if (q.gist || !q.decisions.length) return q.gist || q.text
  // Keep prose and remove only repeated question/option lines from the CLI fallback.
  return q.text.split('\n').filter(line => {
    const value = line.trim().replace(/^(?:[-*•]|\d+[.):、])\s*/, '').replace(/^★\s*/, '')
    return !q.decisions.some(d => value === d.question || d.replies.some(r =>
      value === r.label || value.startsWith(r.label + ' | ') || value.startsWith(r.label + ' — ') ||
      value.startsWith(r.label + ' ★') || value.startsWith(r.label + ' - ')))
  }).join('\n').trim()
}
function nativeLink(link) {
  const done = /^(done|completed|merged|success|succeeded|closed)$/i.test(link.state)
  const failed = /^(failed|error|cancelled|canceled|abandoned)$/i.test(link.state)
  const mark = done ? '✓' : failed ? '✕' : '●'
  const tint = done ? 'green' : failed ? 'red' : 'blue'
  const label = escapeText(link.title)
  const content = `<span class="${tint}">${mark}</span><span class="ellipsis grow">${label}</span>`
  const attrs = `class="native-link row" title="${escapeText([link.title, link.state].filter(Boolean).join(' · '))}"`
  if (link.ref) {
    for (const [role, threads] of Object.entries(state.roleThreads ?? {})) {
      const index = threads.findIndex(t => t.kind === 'worker' && t.dispatchId === link.ref)
      if (index >= 0) return `<button ${attrs} data-action="focus" data-value="${escapeText(role)}" data-id="${index}">${content}${icon('arrow', 12)}</button>`
    }
  }
  return `<div ${attrs}>${content}</div>`
}
function nativeTicket(o) {
  const e = escapeText
  const q = o.nativeQuestion
  const id = e(o.id)
  const d = nativeDraft(q)
  const pending = pendingAnswers.get(nativeKey(q))
  const locked = d.sending || waiting(pending)
  const context = nativeContext(q)
  const long = context.length > 220
  const preview = long && !d.full ? context.slice(0, 220).replace(/[\ud800-\udbff]$/, '') + '…' : context
  const send = canWakeScheduler() && !!q.eventId
  const home = state.roleThreads?.scheduler?.findIndex(t => t.kind === 'bot-chat')
  const time = new Date(q.askedAt)
  const date = Number.isFinite(time.valueOf()) ? time.toLocaleString(locale, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''
  const toggle = (action, open, label) => `<button class="ghost small blue" data-action="${action}" data-id="${id}" aria-expanded="${!!open}">${open ? tr('nativeLess') : label}</button>`
  const questions = nativeQuestions(q).map(({ question, multi, replies }, i) => {
    const a = d.answers[i]
    const hint = tr(replies.length ? 'nativeOther' : 'nativeText')
    return `<section class="native-question" data-question="${i}">
      ${question ? `<strong>${e(question)} ${multi ? `<span class="pill blue">${tr('nativeMulti')}</span>` : ''}</strong>` : ''}
      ${replies.map(({ label, detail, recommended }, j) =>
        `<button class="native-option" data-action="nativeChoice" data-id="${id}" data-key="${i}" data-value="${j+1}" aria-pressed="${a.choices.includes(j+1)}" ${locked ? 'disabled' : ''}>
        <b>${j+1}</b><span>${e(label)}${recommended ? ` <span class="amber" title="${tr('recommended')}">★</span>` : ''}
        ${detail ? `<small>${e(detail)}</small>` : ''}</span></button>`).join('')}
      <textarea rows="2" name="nativeText" data-id="${id}" data-key="${i}" data-draft="${e(nativeKey(q))}" maxlength="2000" placeholder="${hint}" aria-label="${hint}" ${locked ? 'disabled' : ''}>${e(a.text)}</textarea>
    </section>`
  }).join('')
  return `<article class="ticket card native-card" data-ticket="order-${id}">
    <div class="row between"><h3>${e(o.title)}</h3><code>#${e(q.itemNumber)}</code></div>
    <div class="decision-head">${robot('scheduler', 20)}<small>Orca${date ? ' · ' + e(date) : ''}</small>
      ${!remoteBoard() && home >= 0 ? `<button class="ghost blue" data-action="focus" data-value="scheduler" data-id="${home}">${tr('chat')} ${icon('arrow', 12)}</button>` : ''}</div>
    ${pending ? `<div class="native-sync ${expired(pending) ? 'amber' : 'blue'}" role="status">
      <strong ${expired(pending) ? '' : `data-sync="${e(nativeKey(q))}"`}>${e(syncLabel(pending))}</strong>
      <span>${e(pending.summary)}</span></div>` : ''}
    ${q.links.slice(0, d.links ? undefined : 2).map(nativeLink).join('')}
    ${q.links.length > 2 ? toggle('nativeLinks', d.links, html('nativeMoreLinks', { count: q.links.length - 2 })) : ''}
    ${preview ? `<p class="decision-context">${e(preview)}</p>` : ''}
    ${long ? toggle('nativeContext', d.full, tr('nativeMore')) : ''}
    ${questions}
    <button class="native-submit ${send ? 'primary' : ''}" data-action="${send ? 'nativeSend' : 'nativeCopy'}" data-id="${id}" ${!complete(d) || locked ? 'disabled' : ''}>${tr(!send ? 'nativeCopy' : pending && expired(pending) ? 'nativeResend' : 'nativeSend')}</button>
    ${send ? '' : `<small>${tr('nativeGuide')}</small>`}
  </article>`
}

function decision(o) {
  const e = escapeText
  const card = o.needsYouCard
  const rounds = Number(o.consecutiveRejects)
  const reason = o.resumeStage ? tr('needs') : o.circuitBroken
    ? tr('breaker', { rounds }) + (o.highRisk ? ' · ' + tr('risk') : '')
    : o.highRisk
      ? tr('riskGate')
      : remoteBoard()
        ? tr('needs')
        : tr('waitMerge')
  const badge = `<span class="pill amber">${e(reason)}</span>`
  if (!card) return badge + `<small>${e(o.lastReview?.summary)} ${tr('refreshDecision')}</small>`
  const id = e(o.id)
  const item = card.orcaItemNumber
  const home = state.roleThreads?.scheduler?.findIndex((t) => t.kind === 'bot-chat')
  const chat =
    home >= 0
      ? `<button class="ghost blue" data-action="focus" data-value="scheduler" data-id="${e(home)}">${tr('chat')} ${icon('arrow', 12)}</button>`
      : ''
  const disabled = observing() || o.pendingAction ? 'disabled' : ''
  const actionLabel = (action, label) => {
    const verb = { approve: tr('approve'), rework: tr('rework'), cancel: tr('cancel') }[action]
    return remoteBoard() && verb && label !== verb ? verb + ' · ' + label : label
  }
  return `<div class="decision">
    <div class="decision-head">${badge}${chat}</div>
    ${item ? `<div><span class="pill green">${tr('synced')} #${e(item)}</span></div>` : ''}
    <p class="decision-context">${e(card.context)}</p>
    <strong class="question">${e(card.question)}</strong>
    <input name="note" data-id="${id}" value="${e(decisionNotes.get(o.id)?.note)}" maxlength="${remoteBoard() ? 300 : 2000}" autocomplete="off"
      placeholder="${tr('note')}" aria-label="${tr('note')}" ${disabled}>
    ${card.options
      .map(
        ({ action, label, detail, recommended }) =>
          `<button class="choice" ${disabled} data-action="resolve" data-id="${id}" data-value="${e(action)}">
        <span class="row"><strong>${e(actionLabel(action, label))}</strong>${recommended === true ? `<span class="pill green">${tr('recommended')}</span>` : ''}</span>
        ${detail ? `<small>${e(detail)}</small>` : ''}
      </button>`
      )
      .join('')}
    <div class="cancel-check" hidden>
      <strong>${tr('confirmQuestion')}</strong>
      <button data-action="keep">${tr('back')}</button>
      <button class="red tint" data-action="confirmCancel" data-id="${id}" ${disabled}>${tr('confirm')}</button>
    </div>
    ${item && !observing() ? `<small>${remoteBoard() ? tr('answerRemote') : canWakeScheduler() ? tr('answerWake') : tr('answerLater')}</small>` : ''}
  </div>`
}

function ticket(o) {
  if (o.nativeQuestion) return nativeTicket(o)
  const e = escapeText
  const role =
    o.stage === 'planned'
      ? 'planner'
      : o.stage === 'building'
        ? 'developer'
        : o.stage === 'needs-you'
          ? 'scheduler'
          : o.reviewedSha || o.remoteStage === 'verifying'
            ? 'acceptance'
            : 'reviewer'
  const max = Number(o.remoteMax ?? state.config.maxReviewRounds)
  const rejects = Number(o.consecutiveRejects)
  const depth =
    role === 'developer' && !o.retryPath
      ? (o.resolvedEffort ?? tr('default'))
      : effort(state.config.roles[role], o.suggestedDifficulty ?? o.difficulty)
  const queue = state.mergeQueue.findIndex((item) => item.orderId === o.id)
  let content
  if (o.stage === 'needs-you') {
    content = decision(o)
  } else if (o.stage === 'merged') {
    content = o.lastAction?.action === 'reconcile' ? `<span class="green">${tr('archived')}</span>`
      : remoteBoard() || o.remoteStage === 'done'
      ? `<span class="green">${tr('orcaDone')}</span>`
      : `<span class="green">${tr('verified')}</span>`
  } else if (o.remoteStage === 'waiting' || o.remoteStage === 'in_progress') {
    content = `<small>${tr(o.remoteStage === 'waiting' ? 'waiting' : 'working')} · Orca Item</small>`
  } else if (o.remoteStage === 'merging' || o.remoteStage === 'verifying') {
    content =
      o.remoteStage === 'merging'
        ? `<span class="green">${tr('merging')}</span>`
        : `<span class="lilac">${tr('verifying')}</span>`
  } else if (queue >= 0) {
    content = `<span class="green">${tr('accepted')} · ${state.mergeQueue[queue].manual ? tr('manualPending') : tr('queue')} #${queue + 1}</span>`
  } else if (o.stage === 'proving') {
    content = `<span class="lilac">${tr('blind')} ${Math.min(max, rejects + 1)}/${max} · ${o.reviewedSha ? tr('reviewPassed') : tr('reviewing')}</span>
      <div class="track lilac"><i style="width:${o.reviewedSha ? 80 : 60}%"></i></div>`
  } else if (o.stage === 'building') {
    content = `<span class="${o.retryPath ? 'red' : 'small'}">${o.retryPath ? `${tr('retryPath')} ${e(o.retryPath)} · ${e(o.lastAction?.summary)}` : tr('developing')}</span>
      <div class="track blue"><i style="width:40%"></i></div>`
  } else content = `<small>${tr('planNext')}</small>`
  if (o.pendingAction)
    content += `<div class="row between"><small class="amber">${tr(o.pendingAction === 'create' ? 'createPending' : 'decisionPending')}</small><button data-action="retry" data-id="${e(o.id)}" ${observing() ? 'disabled' : ''}>${tr('retry')}</button></div>`
  return `<article class="ticket card" data-ticket="order-${e(o.id)}"><div class="row between"><h3>${e(o.title)}</h3><code>#${e(o.orcaItemNumber ?? o.id.slice(0, 6))}</code></div>
    <div class="row">${robot(role, 20)}<span>${roles[role][0]}</span>
    <span class="pill">${levels[o.suggestedDifficulty ?? o.difficulty]}</span>
    <span class="code ellipsis grow">${e(depth)}</span>
    ${o.highRisk && o.stage !== 'needs-you' ? `<span class="amber">${tr('risk')}</span>` : ''}
    </div>${treeLink(o)}${content}
    ${o.stage === 'merged' && o.worktreeStillAlive && !o.reused ? `<span class="pill amber cleanup">${tr('treePending')}</span>` : ''}</article>`
}
function botTicket(task) {
  return `<article class="ticket card bot-ticket" data-ticket="live-${escapeText(task.dispatchId ?? task.id ?? task.number)}"><h3>${escapeText(task.title)}</h3>
    <div class="row">${robot(task.role, 20)}<span>${roles[task.role][0]}</span>
    <small class="grow ellipsis">${task.waiting ? tr('waiting') : escapeText(task.agent || '')}</small>
    <span class="pill blue">${tr('live')}</span></div></article>`
}
function anomaliesCard() {
  if (!state.anomalies?.length || remoteBoard()) return ''
  const rows = state.anomalies.map(({ orderId, kind }) => {
    const order = state.orders.find(o => o.id === orderId)
    if (!order || !['missing_worktree', 'stale_dispatch'].includes(kind)) return ''
    const actions = [['needs-you', 'freezeOrder'], ['planned', 'resetOrder'],
      ['complete', 'completeOrder'], ['cancel', 'cancel']].map(([action, label]) =>
      `<button class="small" data-action="reconcile" data-key="${escapeText(kind)}"
        data-id="${escapeText(orderId)}" data-value="${action}" ${observing() ? 'disabled' : ''}>${html(label)}</button>`
    ).join('')
    return `<div class="stack"><strong>${escapeText(order.title)}</strong>
      <small>${html(kind)}</small><div class="row">${actions}</div></div>`
  }).join('')
  return rows ? `<section class="card stack anomalies"><h3 class="amber">${html('reconcileTitle')}</h3>
    ${rows}<small>${html('resetHint')}</small></section>` : ''
}
let archivedOrders = []
let showHistory = false
let historyMarkup
function mergedContent() {
  const orders = state.orders.filter(o => o.stage === 'merged' && !o.cancelledAt)
  if (state.mergedTotal == null) orders.reverse()
  // Archived pages are immutable until the worker changes archiveToken.
  // Avoid generating hundreds of identical SVG and ticket strings on each tick.
  const signature = JSON.stringify([locale, state.runtimePartial, state.mergedTotal, showHistory,
    state.config.roles, state.config.attachedBot?.transport, orders])
  if (historyMarkup?.archive === archivedOrders && historyMarkup.signature === signature) return historyMarkup.html
  const batch = showHistory ? orders.concat(archivedOrders) : orders.slice(0, 20)
  const remaining = (state.mergedTotal ?? orders.length) - batch.length
  const more = remaining > 0
    ? `<button data-action="archive">${html('loadHistory', { count: remaining })}</button>` : ''
  // After loading the archive, let Blink activate 20 tickets together.
  // Per-ticket containment otherwise triggers layout on every scroll frame.
  let cards = ''
  for (let i = 0; i < batch.length; i += 20) {
    const page = batch.slice(i, i + 20)
    cards += `<div class="history-page" style="--rows:${page.length}">${page.map(ticket).join('')}</div>`
  }
  const markup = `<div class="history">${cards || `<p class="empty">${tr('noTasks')}</p>`}${more}</div>`
  historyMarkup = { archive: archivedOrders, signature, html: markup }
  return markup
}
function mountLoop() {
  mountRegions([
    `<div class="row between"><h2>${tr('pipeline')}</h2><button class="primary" ${observing() ? 'disabled' : ''} data-action="new">${icon('plus')}${tr('new')}</button></div>`,
    anomaliesCard(), ...Object.entries(lanes)
      .map(([key, [title, en, color, symbol]]) => {
        const orders = state.orders.filter((o) => !o.cancelledAt && o.stage === key)
        const live = state.native.filter((t) => t.stage === key)
        const count = key === 'merged' ? state.mergedTotal ?? orders.length : orders.length + live.length
        const content = key === 'merged' ? (expanded.has(key) ? mergedContent() : '') :
          orders.map(ticket).join('') + live.map(botTicket).join('') || `<p class="empty">${tr('noTasks')}</p>`
        return `<details class="lane ${key === 'needs-you' && count ? 'attention' : ''}" id="${key}" ${expanded.has(key) ? 'open' : ''}>
        <summary class="${color}">${icon(symbol)}${title}${locale === 'zh' ? `<small>${en}</small>` : ''}<b>${count}</b></summary>
        ${content}</details>`
      })
  ])
}
function select(label, key, values, selected) {
  return `<label>${label}<select name="${key}">${Object.entries(values)
    .map(
      ([k, v]) =>
        `<option value="${escapeText(k)}" ${k === selected ? 'selected' : ''}>${escapeText(v)}</option>`
    )
    .join('')}</select></label>`
}
function choices(items) {
  return Object.fromEntries(items.map((v) => [v, v]))
}
function roleFields(role) {
  if (role === 'scheduler')
    return `<div class="row between"><h3 class="row">${robot(role)}${tr('scheduler')}</h3><span class="pill blue">${tr('follows')}</span></div>
      <p>${state.config.attachedBot ? tr('following') : ''}${escapeText(schedulerLabel())}</p>
      <small>${tr('followHint')}</small>`
  const r = draft.roles[role]
  const models = catalog.filter((m) => m.agent === r.agent)
  const live = models.find((m) => m.model === r.model)
  const efforts = live?.efforts ?? r.efforts
  const flags = graded(role)
  return `<h3 class="row">${robot(role)}${roles[role][0]}</h3>
    <div class="double model">${select('Agent', 'agent', choices([r.agent, ...catalog.map((m) => m.agent)]), r.agent)}
    ${select(tr('model'), 'model', choices([r.model, ...models.map((m) => m.model)]), r.model)}</div>
    ${
      flags && efforts.length
        ? `<div class="triple">${Object.entries(levels)
            .map(([level, label]) =>
              select(
                label + ' · ' + tr('effort'),
                level,
                { '': tr('default'), ...choices(efforts) },
                efforts.includes(r.effortMap[level]) ? r.effortMap[level] : ''
              )
            )
            .join('')}</div>`
        : efforts.length
          ? select(
              tr('defaultEffort'),
              'fixed',
              { '': tr('omit'), ...choices(efforts) },
              efforts.includes(r.effortMap.medium) ? r.effortMap.medium : ''
            )
          : `<small>${tr('noEffort')}</small>`
    }
    ${!live ? `<small class="amber">${tr('unlisted')}</small>` : ''}`
}
let repoFilter = ''
let repoIndex = new Map()
function filterRepos() {
  const picker = $('#githubRepos')
  const query = repoFilter.trim().toLowerCase()
  const selected = $('#githubRepo').value.trim().toLowerCase()
  let count = 0
  let value = ''
  for (const group of picker.querySelectorAll('optgroup')) {
    const before = count
    for (const option of group.children) {
      const name = repoIndex.get(option.value)
      const hide = !name?.includes(query)
      if (option.hidden !== hide) option.hidden = hide
      if (!hide) {
        count++
        if (name === selected) value = option.value
      }
    }
    if (group.hidden !== (count === before)) group.hidden = count === before
  }
  if (picker.value !== value) picker.value = value
  $('#githubCount').textContent = count + ' / ' + repoIndex.size
}

function repoOptions(selected) {
  const { repoCandidates, repoEntries } = state.githubStatus
  const metadata = new Map(repoEntries?.map(entry => [entry.nameWithOwner, entry]))
  const owners = new Map()
  const workspace = []
  let count = 0
  const filter = repoFilter.trim().toLowerCase()
  for (const repo of repoCandidates) {
    const name = repoIndex.get(repo)
    const hidden = !name.includes(filter)
    if (!hidden) count++
    const entry = metadata.get(repo)
    const local = ['orca-repo', 'managed'].includes(entry?.source)
    const label = [repo, entry?.isPrivate && tr('ghPrivate'), local && tr('ghWorkspace')].filter(Boolean).join(' · ')
    const match = !hidden && name === selected?.trim().toLowerCase()
    const markup = `<option value="${escapeText(repo)}"${match ? ' selected' : ''}${hidden ? ' hidden' : ''}>${escapeText(label)}</option>`
    const option = { markup, hidden }
    if (local) workspace.push(option)
    else {
      const owner = repo.split('/')[0]
      if (!owners.has(owner)) owners.set(owner, [])
      owners.get(owner).push(option)
    }
  }
  const groups = [[tr('workspaceRepos'), workspace], ...owners]
    .filter(([, options]) => options.length)
    .map(([owner, options]) => `<optgroup label="${escapeText(owner)}"${options.every(o => o.hidden) ? ' hidden' : ''}>${options.map(o => o.markup).join('')}</optgroup>`)
  return { count: count + ' / ' + repoCandidates.length,
    markup: `<option value="">${tr('ghChoose')}</option>` + groups.join('') }
}

function githubControls() {
  if (!state.config.attachedBot || observing())
    return `<small>${tr('ghRequires')}</small>`
  const status = state.githubStatus
  if (!status) return `<small>${tr('loading')}</small>`
  if (!status.connected)
    return status.stale
      ? `<small>${tr('ghCheck')}</small>`
      : `<small>${tr('ghLink')}</small>`
  const saved = state.config.githubIntake
  const managed = status.managedAutomation
  const enabled = managed?.enabled ?? (status.stale && saved?.enabled)
  const selected = githubDraft ?? saved
  const events = selected?.events ?? ['issue_opened', 'pr_opened']
  const checked = (value) => (value ? 'checked' : '')
  const accounts = status.accounts?.join(', ')
  const options = repoOptions(selected?.repo)
  return `<div class="row between">
      <label class="row"><input id="githubEnabled" type="checkbox" ${checked(githubDraft?.enabled ?? enabled)}><strong>${tr('ghEnable')}</strong></label>
      <small class="pill ${enabled ? 'green' : ''}">${enabled ? tr('working') : managed ? tr('off') : tr('unset')}</small>
    </div>
    <small>${tr('ghHint')}</small>
    ${status.stale ? `<small class="amber">${tr('ghStale')}</small>` : ''}
    <div class="row gh-accounts">
      <small class="grow">${accounts ? html('ghAccounts', { accounts }) : tr('ghUnknown')}</small>
      <button type="button" class="ghost" data-action="refreshGithub">${icon('refresh', 13)}${tr('ghRefresh')}</button>
    </div>
    <div class="row"><input class="grow" type="search" id="githubFilter" autocomplete="off"
      placeholder="${tr('filterRepos')}" aria-label="${tr('filterRepos')}" value="${escapeText(repoFilter)}">
      <small id="githubCount" aria-live="polite">${options.count}</small></div>
    <select id="githubRepos" aria-label="${tr('ghChoose')}">${options.markup}</select>
    <label>${tr('ghRepo')}<input id="githubRepo" placeholder="owner/repo" autocomplete="off" value="${escapeText(selected?.repo)}"></label>
    <div class="row between" role="group" aria-label="${tr('events')}"><small>${tr('events')}</small>
      <label class="row"><input id="githubIssue" type="checkbox" ${checked(events.includes('issue_opened'))}>${tr('issue')}</label>
      <label class="row"><input id="githubPr" type="checkbox" ${checked(events.includes('pr_opened'))}>${tr('pr')}</label></div>
    <label>${tr('author')}<input id="githubAuthor" autocomplete="off" placeholder="${tr('username')}" value="${escapeText(selected?.fromAuthor)}"></label>
    <button data-action="saveGithub">${tr('saveGh')}</button>
    <small>${tr('ghScope')}</small>`
}

function readGithubControls() {
  const events = []
  if ($('#githubIssue').checked) events.push('issue_opened')
  if ($('#githubPr').checked) events.push('pr_opened')
  return {
    enabled: $('#githubEnabled').checked,
    repo: $('#githubRepo').value,
    events,
    fromAuthor: $('#githubAuthor').value || null
  }
}

let selection,
  statusRequest = 0,
  applying = false

function bootstrapControls(selected) {
  const data = state.bootstrap?.botId === selected?.id ? state.bootstrap : null
  const remote = !!data?.environment
  const unavailable = state.botsStale
    ? tr('botsError')
    : !selected
      ? tr('choose')
      : !data
        ? tr('checkingBot')
        : !data.isLocal && !remote
          ? data.reason || tr('folderError')
          : ''
  const disabled = unavailable ? 'disabled' : ''
  const current = data?.skillStatus === 'current'
  const hook = data?.automation
  const outdated = hook?.policyStatus === 'outdated'
  const ready = !outdated && hook?.exists && !['disabled', 'paused', 'inactive'].includes(hook.state)
  const action = !data?.workflowBound
    ? remote
      ? tr('applyRemote')
      : tr('apply')
    : current && ready && data.webhookConfigured
      ? tr('resync')
      : tr('sync')
  const item = (label, ok, status) =>
    `<div class="row"><span class="grow">${label}</span><span class="${ok ? 'green' : 'amber'}">${escapeText(status)}</span></div>`
  const automatic = data?.preset === 'auto'
  const repos = data?.repoCandidates ?? []
  return `${presetControls(automatic, disabled)}
    ${data?.skillStatus === 'outdated' ? `<small class="amber">${tr('overwrite')}</small>` : ''}
    <button class="primary" data-action="bootstrap" ${disabled}>${action}</button>
    ${unavailable ? `<small class="amber">${escapeText(unavailable)}</small>` : ''}
    <div class="readiness small">
      ${item(remote ? tr('native') : tr('store'), data?.workflowBound, data?.workflowBound ? tr('bound') : tr('unbound'))}
      ${remote ? item(tr('remotePolicy'), current, current ? tr('embedded') : tr('syncPending')) : item(tr('skill'), current, current ? tr('latest') : data?.skillStatus === 'outdated' ? tr('outdated') : data?.skillStatus === 'missing' ? tr('missing') : tr('unverified'))}
      ${item(tr('wakeRule'), ready, ready ? tr('ready') : outdated ? tr('newPolicy') : hook?.exists ? tr('enableOrca') : !hook || hook.state === 'unavailable' ? tr('unverified') : tr('absent'))}
      ${item(tr('hookCheck'), data?.webhookConfigured, data?.webhookConfigured ? tr('configured') : tr('paste'))}
    </div>
    ${remote ? `<details class="remote-skill">
      <summary>${html('chatIntake')}</summary>
      <p class="small">${html('chatInstall', { path: 'skills/relaypod-remote-scheduler/SKILL.md' })}</p>
      <p class="small">${html('chatPolicy')}</p>
      <button type="button" data-action="copyRemoteSkill">${html('copyRemoteSkill')}</button>
    </details>` : ''}
    <details><summary>${tr('baseline')}</summary>
      ${
        remote
          ? `<p class="small">${html('remoteRepos', { environment: data.environment })}</p>
        ${repos.map((r) => `<small class="remote-repo">${escapeText(r.name)}</small>`).join('')}`
          : repos.length
            ? select(
                tr('localRepo'),
                'repoPath',
                Object.fromEntries([['', tr('selectProject')], ...repos.map((r) => [r.path, r.name])]),
                ''
              )
            : ''
      }
      <small id="gitResult" aria-live="polite">${data?.reposStale ? tr('repoError') : !repos.length ? (remote ? tr('noRemote') : tr('noLocal')) : ''}</small>
    </details>`
}

function presetControls(automatic, disabled) {
  return `<div class="switch" role="group" aria-label="${tr('presets')}">
    <button data-action="preset" data-value="semi-auto" aria-pressed="${!automatic}" ${disabled}>${tr('semiPreset')}</button>
    <button data-action="preset" data-value="auto" aria-pressed="${automatic}" ${disabled}>${tr('autoPreset')}</button></div>
    <small id="presetHint">${presetHint(automatic)}</small>`
}

function presetHint(automatic) {
  return automatic
    ? tr('autoHint')
    : tr('semiHint')
}

async function inspectProject(repoPath) {
  const element = $('#gitResult')
  element.className = ''
  element.textContent = repoPath ? tr('checking') : ''
  const token = ++statusRequest
  if (!repoPath) return
  try {
    const result = await rpc('bot.bootstrap.status', { botId: $('[name=botId]').value, repoPath })
    if (token !== statusRequest) return
    element.className = result.gitReady ? 'green' : 'amber'
    element.innerHTML = escapeText(
      result.gitReady
        ? tr('gitReady')
        : result.reason === 'no_commit'
          ? tr('commitFirst')
          : result.reason === 'not_git'
            ? tr('notGit')
            : tr('gitError')
    )
  } catch (error) {
    if (token !== statusRequest) return
    element.className = 'red'
    element.innerHTML = escapeText(error.message)
  }
}

const dismissalKey = 'relaypod:dismissed-update'
let dismissed, versionInfo, updateResult, checkTimer, updateBusy
let nextCheck = 0
const updatable = () => versionInfo?.available === true &&
  ['marketplace', 'git'].includes(versionInfo.installKind) && !!versionInfo.latestVersion
function updateBadge() {
  const chip = topbar.update
  chip.hidden = hydratedStale || !updatable() || dismissed === versionInfo.latestVersion
  const text = chip.hidden ? '' : '↑ v' + versionInfo.latestVersion
  if (chip.textContent !== text) chip.textContent = text
  chip.title = chip.hidden ? '' : tr('updateTitle')
}

function notesUrl() {
  const url = versionInfo?.releaseUrl
  return typeof url === 'string' &&
    /^https:\/\/github\.com\/jdbsh-AI\/Orca-Relaypod\/releases(?:\/tag\/v?\d+\.\d+\.\d+)?$/.test(url) ? url : null
}

function updateSection() {
  const { currentVersion, latestVersion, installKind, status } = versionInfo ?? {}
  const source = { dev: 'devSource', folder: 'folderSource', git: 'gitSource', marketplace: 'marketSource' }[installKind]
  const manual = installKind === 'dev' || installKind === 'folder'
  const current = currentVersion ? 'v' + currentVersion : '—'
  const available = updatable()
  const summary = !versionInfo ? tr('loading') : available ? tr('updateAvailable', { version: latestVersion })
    : current + ' · ' + tr(manual ? source : status === 'up-to-date' ? 'latestLabel'
      : status === 'error' ? 'checkFailed' : 'unknownSource')
  const disabled = updateBusy ? 'disabled' : ''
  const result = updateResult?.status
  const command = result === 'approval_required' && updateResult.approveCommand
  const resultKey = { updated: 'updateDone', approval_required: 'approvalGuide', network_error: 'updateNetwork',
    git_auth_failed: 'updateAuth' }[result] ?? 'updateFailed'
  const body = `<div class="row between"><small>${tr('currentVersion')}</small><b>${escapeText(current)}</b></div>
    <div class="row between"><small>${tr('latestVersion')}</small><b>${latestVersion ? 'v' + escapeText(latestVersion) : '—'}</b></div>
    <div class="row between"><small>${tr('installSource')}</small><span>${html(source ?? 'unknownSource')}</span></div>
    ${manual ? `<small>${html('manualUpdate', { source: tr(source) })}</small>` : ''}
    ${status === 'error' ? `<small>${tr('checkFailed')}</small>` : ''}
    ${notesUrl() ? `<button class="ghost blue" data-action="releaseNotes">${tr('releaseNotes')} ↗</button>` : ''}
    <button data-action="checkUpdate" ${disabled}>${tr(updateBusy === 'check' ? 'checkingVersion' : 'checkUpdate')}</button>
    ${available || manual ? `<button class="primary" data-action="applyUpdate" ${manual ? 'disabled' : disabled}>${tr(updateBusy === 'apply' ? 'updating' : 'applyUpdate')}</button>` : ''}
    ${available && dismissed !== latestVersion ? `<button class="ghost" data-action="dismissUpdate" ${disabled}>${tr('dismissUpdate')}</button>` : ''}
    ${result ? `<small role="status" class="${result === 'updated' ? 'green' : 'amber'}">${html(resultKey)}</small>` : ''}
    ${command ? `<code>${escapeText(command)}</code><button data-action="copyApproval">${tr('copyApproval')}</button>` : ''}`
  return configSection('update', 'updateTitle', summary, body, available ? 'amber' : status === 'up-to-date' ? 'green' : '')
}

function paintUpdate() {
  if (!topbar || document.hidden) return
  updateBadge()
  const section = $('#update')
  if (section) section.outerHTML = updateSection()
}

function scheduleCheck() {
  if (document.hidden || !lastSuccess || checkTimer || updateBusy || nextCheck === Infinity) return
  checkTimer = setTimeout(() => {
    checkTimer = undefined
    return checkUpdate(false)
  }, Math.max(3500, nextCheck - Date.now()))
}

async function checkUpdate(force) {
  if (document.hidden || updateBusy || hydratedStale) return
  clearTimeout(checkTimer)
  checkTimer = undefined
  updateBusy = 'check'
  updateResult = null
  if (force) paintUpdate()
  try {
    versionInfo = await rpc('update.check', { force })
    try { dismissed = localStorage.getItem(dismissalKey) } catch { /* Memory only. */ }
  } catch {
    versionInfo = { status: 'error' }
  } finally {
    updateBusy = null
    nextCheck = ['dev', 'folder'].includes(versionInfo.installKind) ? Infinity :
      (versionInfo.checkedAt || Date.now()) + 6 * 3600000
    paintUpdate()
    scheduleCheck()
  }
}

async function applyUpdate() {
  if (!updatable() || updateBusy) return
  updateBusy = 'apply'
  updateResult = null
  paintUpdate()
  try {
    updateResult = await rpc('update.apply')
    if (updateResult.ok && updateResult.status === 'updated') {
      versionInfo = { ...versionInfo, available: false, currentVersion: updateResult.version, status: 'up-to-date' }
      nextCheck = Infinity
      clearTimeout(checkTimer)
    }
  } catch {
    updateResult = { status: 'update_failed' }
  } finally {
    updateBusy = null
    paintUpdate()
    scheduleCheck()
  }
}

const configSections = new Set(['bot'])
const sectionKeys = ['bot', 'webhook', 'github', 'rules', 'roles', 'path', 'update']

function setSection(key, open) {
  const opening = open && !configSections.has(key)
  if (open) configSections.add(key)
  else configSections.delete(key)
  if (opening && key === 'github' && !observing() && state.config.attachedBot)
    void refresh().catch(err => toast(err.message, true))
  const body = $('#section-' + key)
  if (body) body.hidden = !open
  $('[aria-controls="section-' + key + '"]')?.setAttribute('aria-expanded', String(open))
}

function configSection(key, title, summary, body, tone = '') {
  const open = configSections.has(key)
  return `<section class="card config-section" id="${key}">
    <h2><button type="button" class="section-toggle" data-action="section" data-value="${key}" aria-expanded="${open}" aria-controls="section-${key}">
      ${icon('right', 12)}<span class="grow">${tr(title)}</span>
      <span class="pill ellipsis ${tone}" id="summary-${key}" title="${escapeText(summary)}">${escapeText(summary)}</span>
    </button></h2>
    <div class="section-body stack" id="section-${key}" ${open ? '' : 'hidden'}>${body}</div>
  </section>`
}

function rulesSummary() {
  return tr('ruleSummary', { mode: tr(draft.mode === 'auto' ? 'auto' : 'semi'), count: draft.maxConcurrency })
}
function pathSummary() {
  return draft.stateFile?.split(/[\\/]/).pop() || tr('defaultStore')
}
function hookInstructions(bot) {
  return tr('hookHint', {
    rule: RelaypodI18n.wakeName, bot: bot?.name || bot?.id || tr('noBot'),
    host: bot?.environment || tr('localHost')
  })
}

function botSummary(selectedId) {
  const linked = state.config.attachedBot
  if (!linked) return { text: tr('notLinked'), tone: '' }
  const setup = state.bootstrap
  if ((selectedId && selectedId !== linked.botId) || setup?.automation?.policyStatus === 'outdated' ||
    setup?.skillStatus === 'outdated') return { text: tr('pendingSync'), tone: 'amber' }
  return { text: tr('linked') + ' · ' + linked.name, tone: 'green' }
}

function botCard() {
  const linked = state.config.attachedBot
  const bots = (state.bots ?? []).filter((bot) => !isolated() || bot.id === state.focusedBot.id)
  const choices = Object.fromEntries(
    bots.map((b) => [
      b.id,
      (b.environment ? '[' + tr('remote') + ' · ' + b.environment + '] ' : '') + b.name + (b.agent ? ' · ' + b.agent : '')
    ])
  )
  const selectedId = selection ?? linked?.botId ?? state.bootstrap?.botId ?? bots[0]?.id
  const available = bots.find((b) => b.id === selectedId)
  const selected = available ?? (selectedId && { id: selectedId })
  if (selected && !available)
    choices[selectedId] = (linked?.botId === selectedId ? linked.name : selectedId) + tr('unavailable')
  const unavailable = state.botsStale || !available
  const differentBot = selected && selected.id !== linked?.botId
  const disableHook = observing() || differentBot || (linked && !available)
  const modes = { observe: tr('observe'), workflow: tr('workflow') }
  const directory = state.botsStale ? tr('botsStale') : html('botCount', { count: bots.length })
  const status = linked ? `${tr('linked')} · ${escapeText(linked.name)} · ${modes[linked.mode]}` : directory
  const body = `<div class="row between">
      <small>${differentBot && linked ? tr('current') + escapeText(linked.name) : `<span class="${linked ? 'green' : ''}">${status}</span> · ${state.webhookConfigured ? tr('hookSaved') : tr('noHook')}`}</small>
      <button class="ghost" data-action="bots">${icon('refresh', 13)}${tr('refresh')}</button></div>
    ${select('Orca Bot', 'botId', selected ? choices : { '': tr('noBots') }, selected?.id)}
    <small id="purpose">${escapeText(selected?.purpose)}</small>
    <div id="bootstrap" class="stack" aria-live="polite">${bootstrapControls(selected)}</div>
    <details class="manual" ${isolated() ? 'open' : ''}><summary>${tr('manualLink')}</summary>
      <div class="double">
        ${select(tr('mode'), 'botMode', modes, selected && selected.id === linked?.botId ? linked.mode : 'observe')}
        <button data-action="attach" ${unavailable ? 'disabled' : ''}>${tr('attach')}</button>
      </div>
    </details>
    ${
      state.guide && !differentBot
        ? `<details><summary>${tr('steps')}</summary><p class="instructions small">${escapeText(state.guide.steps)}</p></details>
      <div class="double"><button data-action="copy" data-value="steps">${tr('copySteps')}</button><button data-action="copy" data-value="cli">${tr('copyCli')}</button></div>`
        : ''
    }`
  const webhook = `<small>${escapeText(hookInstructions(available ?? linked))}</small>
      <button class="ghost blue small" data-action="copyRule">${tr('copyRule')}</button>
      <label>${tr('url')}<input type="password" autocomplete="off" id="url" placeholder="${tr('copyUrl')}" ${disableHook ? 'disabled' : ''}></label>
      <div class="double"><button data-action="saveHook" ${disableHook ? 'disabled' : ''}>${tr('encrypt')}</button>
      <button data-action="testHook" ${disableHook || !state.webhookConfigured ? 'disabled' : ''}>${remoteBoard() ? tr('testWake') : tr('test')}</button></div>
      <small>${tr('postHint')}</small>`
  const github = differentBot ? `<small>${tr('switchFirst')}</small>` : githubControls()
  const intake = state.config.githubIntake
  const enabled = !differentBot && (state.githubStatus?.managedAutomation?.enabled ?? intake?.enabled)
  const summary = botSummary(selectedId)
  return configSection('bot', 'connect', summary.text, body, summary.tone) +
    configSection('webhook', 'webhookTitle', tr(state.webhookConfigured && !differentBot ? 'configured' : 'unset'),
      webhook, state.webhookConfigured && !differentBot ? 'green' : 'amber') +
    configSection('github', 'githubTitle', enabled ? tr('enabled') + ' · ' + (intake?.repo ?? '') : tr('unset'),
      github, enabled ? 'green' : '')
}

async function copyGuide(text, success = 'copied') {
  try {
    await navigator.clipboard.writeText(text)
  } catch {
    const field = document.createElement('textarea')
    field.value = text
    panel.append(field)
    field.select()
    try {
      if (!document.execCommand?.('copy')) throw new Error(tr('copyError'))
    } finally {
      field.remove()
    }
  }
  toast(tr(success))
}

function configView() {
  const disabled = observing() ? 'disabled' : ''
  const rules = `<fieldset class="stack" ${disabled}>
      ${select(tr('dispatchMode'), 'mode', { 'semi-auto': tr('step'), auto: tr('continuous') }, draft.mode)}
      ${select(tr('merge'), 'mergePolicy', { 'manual-pr': tr('manualPolicy'), 'auto-merge-after-review': tr('autoPolicy') }, draft.mergePolicy)}
      <label>${tr('limit')}<input name="maxReviewRounds" type="number" required min="1" max="10" value="${draft.maxReviewRounds}"></label>
      <small>${tr('riskHint')}</small>
      <label class="policy-limit">${html('maxConcurrency')}<input name="maxConcurrency" type="number" required min="1" max="6" value="${escapeText(draft.maxConcurrency)}"></label>
      <label class="policy-limit">${html('maxAutoRetries')}<input name="maxAutoRetries" type="number" required min="0" max="3" value="${escapeText(draft.maxAutoRetries)}"></label>
      <small>${html('costHint')}</small></fieldset>`
  const models = `<fieldset class="stack" ${disabled}>
    <button type="button" data-action="models" class="ghost">${icon('refresh')}${tr('models')}</button>
    <small id="catalog-status" class="amber" ${stale ? '' : 'hidden'}>${tr('stale')}</small>
    ${Object.keys(roles).map(role =>
      `<section class="card stack" tabindex="-1" data-role="${role}">${roleFields(role)}</section>`).join('')}
  </fieldset>`
  const path = `<label>${tr('path')}<input name="stateFile" value="${escapeText(draft.stateFile)}"></label>
    <small>${tr('pathHint')}</small>`
  return `<div class="section-tools row">
    <button class="ghost small" data-action="sections" data-value="open">${tr('expandAll')}</button>
    <button class="ghost small" data-action="sections" data-value="close">${tr('collapseAll')}</button>
  </div>${botCard()}<form id="settings" class="stack">
    ${configSection('rules', 'rules', rulesSummary(), rules)}
    ${configSection('roles', 'roles', tr('roleCount', { count: Object.keys(roles).length }), models)}
    ${configSection('path', 'path', pathSummary(), path)}
    <button class="primary save" type="submit">${observing() ? tr('switchStore') : tr('save')}</button></form>
    ${updateSection()}`
}

let mounted
const previewAction = (action, value) => action === 'refresh' || action === 'threads' ||
  action === 'mergeRange' || action === 'jump' || (action === 'tab' && ['map', 'loop'].includes(value))

// Renderers supply escaped markup. Only parse changed regions, and match children
// by semantic identity before touching the live DOM. In particular an inserted
// warning, progress note or ticket must not steal an existing editor or avatar.
function nodeKey(node) {
  if (node.nodeType !== 1) return node.nodeName
  const { ticket, draft, question, action } = node.dataset
  const key = ticket ?? draft ?? question ?? action ?? node.classList[0] ?? ''
  return node.nodeName + ':' + key
}
function patchNode(node, next) {
  if (node.isEqualNode(next)) return
  if (node.nodeType !== 1) {
    node.textContent = next.textContent
    return
  }
  for (const name of node.getAttributeNames())
    if (!next.hasAttribute(name)) node.removeAttribute(name)
  for (const { name, value } of next.attributes)
    if (node.getAttribute(name) !== value) node.setAttribute(name, value)
  // Input events already maintain the draft. Reassigning a textarea's text
  // nodes can commit the IME buffer or move its selection.
  if (node.matches('textarea,input')) {
    if (node.value !== next.value && !(composingAnswer && node === document.activeElement)) node.value = next.value
    return
  }
  const available = new Map()
  for (const child of node.childNodes) {
    const key = nodeKey(child)
    if (!available.has(key)) available.set(key, [])
    available.get(key).push(child)
  }
  const children = Array.from(next.childNodes, child => {
    const previous = available.get(nodeKey(child))?.shift()
    if (!previous) return child
    patchNode(previous, child)
    return previous
  })
  for (const unused of available.values()) for (const child of unused) child.remove()
  let cursor = node.firstChild
  for (const child of children) {
    if (child !== cursor) {
      if (child.isConnected && node.moveBefore) node.moveBefore(child, cursor)
      else node.insertBefore(child, cursor)
    }
    cursor = child.nextSibling
  }
}

function patchRegion(parent, index, previous, markup) {
  if (previous === markup) return
  const current = parent.children[index]
  if (!markup) return current.remove()
  const template = document.createElement('template')
  template.innerHTML = markup
  const next = template.content.firstElementChild
  if (previous) patchNode(current, next)
  else parent.insertBefore(next, current)
}

function mountRegions(regions) {
  const identity = JSON.stringify([tab, state.config.attachedBot?.botId,
    state.config.attachedBot?.environment])
  if (mounted?.identity !== identity) {
    panel.innerHTML = regions.map(region => Array.isArray(region)
      ? `<div class="tree">${region.join('')}</div>` : region).join('')
    if (panel.children) mounted = { identity, regions }
    return
  }
  let index = 0
  for (const [i, region] of regions.entries()) {
    const previous = mounted.regions[i]
    // Five fixed role slots. A progress change parses only its own branch.
    if (Array.isArray(region)) {
      const tree = panel.children[index]
      region.forEach((markup, role) => patchRegion(tree, role, previous[role], markup))
    } else patchRegion(panel, index, previous, region)
    if (region) index++
  }
  mounted.regions = regions
}

function render() {
  header()
  if (isolated() || tab === 'config') mounted = undefined
  if (isolated() || tab !== 'loop' || !expanded.has('merged')) historyMarkup = undefined
  if (isolated()) {
    panel.className = focusView === 'setup' ? 'config' : 'guide'
    panel.innerHTML = focusView === 'setup' ? botCard() + updateSection() : focusGuide()
    return
  }
  panel.className = tab
  if (draft && !dirty && draftGuard.revision !== state.revision) draft = null
  if (tab === 'config' && !draft) {
    draft = { ...structuredClone(state.config), stateFile: state.stateFile }
    draftGuard = { ...context(), ...remoteSelector() }
  }
  if (tab === 'map') mountMap()
  else if (tab === 'loop') mountLoop()
  else panel.innerHTML = configView()
  if (hydratedStale) {
    for (const button of panel.querySelectorAll('button,input,textarea,select')) {
      if (!button.disabled && !previewAction(button.dataset.action, button.dataset.value)) {
        button.disabled = true
        button.dataset.previewLock = ''
      }
    }
  }
}
function navigate(view, anchor) {
  tab = view
  if (view === 'map') void loadPrView()
  if (anchor?.startsWith('[data-role=')) configSections.add('roles')
  if (anchor === '#bot' || anchor === '#webhook') configSections.add(anchor.slice(1))
  // Scroll the old view before replacing it. Scrolling immediately after
  // inserting the new cards forces synchronous style and layout.
  window.scrollTo(0, 0)
  render()
  // The Bot card is first. Scrolling it again would hide it under the sticky header.
  if (anchor && anchor !== '#bot') {
    const target = $(anchor)
    if (!target) return
    if (target.tagName === 'DETAILS') target.open = true
    target.scrollIntoView({ block: 'center' })
    if (anchor.startsWith('[data-role=')) target.focus({ preventScroll: true })
  }
}

let modelRequest
async function fetchModels(force = false) {
  if (modelRequest && !force) return
  const token = Symbol()
  modelRequest = token
  let data
  try {
    data = await rpc('models', { refresh: force })
    if (token !== modelRequest) return
    catalog = data.models
    stale = data.stale
  } catch {
    if (token !== modelRequest) return
    stale = true
  }
  modelRequest = null
  if (document.hidden || tab !== 'config' || isolated()) return
  const status = $('#catalog-status')
  if (status) status.hidden = !stale
  if (stale || force) toast(tr(stale ? 'catalogError' : 'catalogDone'))
  if (!data || !draft) return
  const active = document.activeElement
  const scroll = window.scrollY
  for (const section of panel.querySelectorAll('[data-role]')) {
    const role = section.dataset.role
    if (role === 'scheduler') continue
    const name = section.contains(active) && active.name
    section.innerHTML = roleFields(role)
    if (name) section.querySelector('[name=' + name + ']')?.focus({ preventScroll: true })
  }
  if (window.scrollY !== scroll) window.scrollTo(0, scroll)
}

async function refreshRepos() {
  const button = $('[data-action=refreshGithub]')
  if (button?.disabled) return
  if (button) button.disabled = true
  try {
    await refresh(false, { refreshGithub: true })
  } catch (error) {
    toast(error.message, true)
  } finally {
    if (button) button.disabled = false
  }
}

function openConfig(anchor) {
  const entering = tab !== 'config'
  navigate('config', anchor)
  if (!catalog.length || stale) void fetchModels()
  if (entering && (!state.bots || unattachedFocus())) return refresh().catch(err => toast(err.message, true))
}

// Bot Items can change without a workspace event. Poll data only while visible,
// and leave the DOM (focus, expanded lanes and animation progress) intact on a cache hit.
function scheduleBotRefresh() {
  clearTimeout(botTimer)
  if (document.hidden || (!state?.config.attachedBot && !state?.focusedBot)) return
  botTimer = setTimeout(async () => {
    if (document.hidden) return
    if (busy || applying) return scheduleBotRefresh()
    try {
      await refresh(false, { refreshItems: fastPoll() })
    } catch {
      scheduleBotRefresh()
    }
  }, fastPoll() ? 2000 : 5000)
}

let pendingRefreshWhenVisible = false
let pendingModels = false
let lastSuccess = 0
let lastSnapshot
let composingAnswer = false
panel.addEventListener('compositionstart', e => { composingAnswer = e.target.name === 'nativeText' })
panel.addEventListener('compositionend', () => { composingAnswer = false })
async function refresh(force = false, { refreshGithub, refreshItems, refreshRuntime } = {}) {
  if (document.hidden) {
    pendingRefreshWhenVisible = true
    return
  }
  const token = ++refreshId
  const next = readLocale()
  if (next !== locale) {
    setLanguage(next)
    lastSnapshot = null
    $('#toast').hidden = true
    if (state) renderLocalized()
    else panel.innerHTML = `<p class="empty">${tr('loading')}</p>`
  }
  const requestedBot = selection
  const includeGithub = tab === 'config' && (refreshGithub || configSections.has('github'))
  const result = await rpc('snapshot', {
    view: tab,
    ...(includeGithub && { includeGithub: true }),
    ...(includeGithub && refreshGithub && { refreshGithub }),
    ...(refreshRuntime && { refreshRuntime, refreshBootstrap: true }),
    ...(!force && !refreshGithub && state?.etag && { ifNoneMatch: state.etag }),
    ...(refreshItems && { refreshItems }),
    ...(requestedBot && { botId: requestedBot })
  })
  if (token !== refreshId) return
  if (document.hidden) {
    pendingRefreshWhenVisible = true
    return
  }
  const wasPreview = hydratedStale
  if (hydratedStale && (result.unchanged || !Number.isSafeInteger(result.revision) ||
      !Number.isSafeInteger(result.focusRevision) || result.revision < 0 || result.focusRevision < 0)) {
    scheduleBotRefresh()
    return
  }
  if (hydratedStale) {
    for (const control of panel.querySelectorAll('[data-preview-lock]')) {
      control.disabled = false
      delete control.dataset.previewLock
    }
    hydratedStale = false
  }
  clearTimeout(syncTimer)
  syncTimer = result.revalidating ? setTimeout(() => {
    syncTimer = undefined
    if (!hydratedStale) topbar?.refresh.setAttribute('aria-busy', 'false')
  }, 1000) : undefined
  topbar?.refresh.setAttribute('aria-busy', String(!!syncTimer))
  lastSuccess = Date.now()
  scheduleCheck()
  if (result.unchanged) {
    scheduleBotRefresh()
    if (tab === 'map') updateTimers()
    updateAnswerTimers()
    void loadPrView()
    return
  }
  const focusChanged =
    state &&
    (unattachedFocus() || unattachedFocus(result)) &&
    (state.focusRevision !== result.focusRevision ||
      state.focusedBot?.id !== result.focusedBot?.id ||
      state.focusedBot?.isLocal !== result.focusedBot?.isLocal ||
      !!unattachedFocus() !== !!unattachedFocus(result))
  const switched =
    state && (focusChanged || state.stateFile !== result.stateFile)
  if (
    switched &&
    requestedBot &&
    (unattachedFocus(result) || requestedBot !== result.config.attachedBot?.botId)
  ) {
    selection = null
    return refresh(true)
  }
  if (!switched && requestedBot !== selection) result.bootstrap = state.bootstrap
  if (switched || state?.archiveToken !== result.archiveToken) {
    archivedOrders = []
    showHistory = false
  }
  const github = result.githubStatus
  if (github) {
    github.repoCandidates ??= github.repoEntries?.map(entry => entry.nameWithOwner) ?? []
    repoIndex = new Map(github.repoCandidates.map(repo => [repo, repo.toLowerCase()]))
  }
  const signature = result.etag ?? (result.liveBotWork ? JSON.stringify(result) : null)
  const languageChanged = state && state.locale !== locale
  const reposChanged = JSON.stringify(state?.githubStatus) !== JSON.stringify(result.githubStatus)
  const setupChanged = state && (!!state.bots !== !!result.bots ||
    state.bootstrap?.botId !== result.bootstrap?.botId ||
    state.webhookConfigured !== result.webhookConfigured ||
    JSON.stringify(state.bootstrap?.automation) !== JSON.stringify(result.bootstrap?.automation) ||
    state.bootstrap?.skillStatus !== result.bootstrap?.skillStatus ||
    state.githubStatus?.managedAutomation?.enabled !== result.githubStatus?.managedAutomation?.enabled)
  const unchanged = signature && signature === lastSnapshot && !languageChanged
  lastSnapshot = signature
  state = boardState({ ...result, locale })
  if (!unchanged) savePreview(state)
  reconcileAnswers()
  scheduleBotRefresh()
  if (switched || !prRepo()) {
    prView = null
    heatSource = 'orders'
  }
  void loadPrView(force && refreshRuntime)
  if (unchanged && !force && !result.create) {
    if (tab === 'map') updateTimers()
    updateAnswerTimers()
    return
  }
  if (nativeDrafts.size) {
    const events = new Map(state.orders.filter(o => o.nativeQuestion).map(({ nativeQuestion: q }) =>
      [nativeKey(q, null), q.eventId]))
    for (const key of nativeDrafts.keys()) {
      const [env, bot, item, event] = JSON.parse(key)
      const next = events.get(JSON.stringify([env, bot, item, null]))
      if (next !== undefined && next !== event) nativeDrafts.delete(key)
    }
  }
  for (const [id, draft] of decisionNotes) {
    const order = state.orders.find((o) => o.id === id)
    if (switched || !order?.needsYouCard || order.candidateSha !== draft.sha || observing()) {
      decisionNotes.delete(id)
      const input = [...panel.querySelectorAll('[name=note]')].find(el => el.dataset.id === id)
      if (input) input.value = ''
    }
  }
  if (steering && (switched || !Object.values(state.roleThreads ?? {}).flat()
    .some(t => t.dispatchId === steering.id && steerable(t)))) steering = null
  if (switched) {
    if (!wasPreview) mounted = undefined
    expandedNotes.clear()
    composingAnswer = false
    catalog = []
    stale = false
    modelRequest = null
    if (focusChanged || unattachedFocus()) {
      tab = 'map'
      window.scrollTo(0, 0)
    }
    focusView = 'guide'
    guidePreset = 'semi-auto'
    selection = null
    statusRequest++
    openRoles.clear()
    githubDraft = null
    repoFilter = ''
    draft = null
    dirty = false
    dialog.close()
    $('#toast').hidden = true
  }
  if (languageChanged && !switched) renderLocalized()
  else if (tab === 'config' && !switched && !force) {
    header()
    if (!dirty && draftGuard?.revision !== state.revision && !$('#url')?.value) {
      draft = null
      render()
    } else if (setupChanged) {
      renderLocalized()
    } else if (reposChanged && $('#github') && (!selection || selection === state.config.attachedBot?.botId)) {
      const active = document.activeElement
      $('#section-github').innerHTML = githubControls()
      if (active?.id?.startsWith('github')) {
        const input = $('#' + active.id)
        input?.focus({ preventScroll: true })
        if (active.selectionStart != null) input?.setSelectionRange(active.selectionStart, active.selectionEnd)
      }
    }
  } else render()
  if (switched && tab === 'config' && !isolated()) void fetchModels()
  if (result.create && !isolated() && !dialog.open && !observing()) orderDialog()
}
const eventId = () => Array.from(crypto.getRandomValues(new Uint32Array(4))).join('-')
// A locale change must not discard drafts or move a pending write to a newer revision.
function renderLocalized() {
  const bot = $('[name=botId]')?.value
  const editingUrl = document.activeElement?.id === 'url'
  const url = $('#url')?.value
  const mode = $('[name=botMode]')?.value
  const preset = $('#bootstrap [data-action=preset][aria-pressed=true]')?.dataset.value
  const opened = [...(panel.querySelectorAll?.('details') ?? [])].map(el => el.open)
  render()
  if (bot === $('[name=botId]')?.value) {
    if (url && $('#url')) $('#url').value = url
    if (editingUrl) $('#url')?.focus({ preventScroll: true })
    if (mode && $('[name=botMode]')) $('[name=botMode]').value = mode
    if (preset && $('#presetHint')) selectPreset(preset)
  }
  panel.querySelectorAll?.('details').forEach((el, i) => {
    if (opened[i] !== undefined) el.open = opened[i]
  })
  if (dialog.open) orderDialog(dialogGuard)
  else dialog.innerHTML = ''
}
function selectPreset(value) {
  for (const option of panel.querySelectorAll('[data-action=preset]'))
    option.setAttribute('aria-pressed', String(option.dataset.value === value))
  $('#presetHint').textContent = presetHint(value === 'auto')
}
let dialogGuard, dialogRepos
function orderDialog(guard = { ...context(), eventId: eventId() }) {
  dialogGuard = guard
  const fields = dialog.open ? new FormData(dialog.querySelector('form')) : null
  if (!dialog.open) dialogRepos = remoteBoard() && state.bootstrap?.botId === state.config.attachedBot.botId
    ? (state.bootstrap.repoCandidates ?? []) : []
  const repos = dialogRepos
  dialog.innerHTML = `<form class="stack"><div class="row between">
    <h2 id="dialog-title">${tr('new')}</h2>
    <button type="button" class="ghost" data-action="close" aria-label="${tr('close')}">${icon('close')}</button></div>
    <label>${tr('title')}<input autofocus required name="title" maxlength="240" placeholder="${tr('placeholder')}"></label>
    ${repos.length ? select(tr('remoteRepo'), 'repoId', Object.fromEntries([['', tr('botDecides')], ...repos.map((r) => [r.id, r.name])]), '') : ''}
    ${select(tr('difficulty'), 'difficulty', levels, 'medium')}
    <label class="row"><input name="highRisk" type="checkbox">${tr('highRisk')}</label>
    <p class="red" role="alert"></p><button class="primary">${tr('create')}</button></form>`
  if (fields) {
    for (const el of dialog.querySelectorAll('[name]')) {
      if (el.type === 'checkbox') el.checked = fields.has(el.name)
      else el.value = fields.get(el.name) ?? ''
    }
  }
  dialog.querySelector('form').onsubmit = async (event) => {
    event.preventDefault()
    if (busy) return
    const form = new FormData(event.currentTarget)
    busy = true
    try {
      const response = await rpc('order.create', {
        ...(form.get('repoId') && { repoId: form.get('repoId') }),
        ...guard,
        title: form.get('title'),
        difficulty: form.get('difficulty'),
        highRisk: form.has('highRisk')
      })
      dialog.close()
      await refresh()
      navigate('loop', '#planned')
      toast(response?.message ?? tr('added'), response?.sent === false)
    } catch (err) {
      dialog.querySelector('[role=alert]').textContent = err.message
    } finally {
      busy = false
    }
  }
  if (!dialog.open) {
    dialog.showModal()
    if (remoteBoard() && !repos.length) {
      const botId = state.config.attachedBot.botId
      void rpc('bot.repos', { ...context(), ...remoteSelector() }).then(({ repos }) => {
        if (!repos?.length || !dialog.open || guard !== dialogGuard || document.hidden ||
            state.config.attachedBot?.botId !== botId) return
        dialogRepos = repos
        const options = Object.fromEntries([['', tr('botDecides')], ...repos.map(r => [r.id, r.name])])
        dialog.querySelector('[name=difficulty]').closest('label')
          .insertAdjacentHTML('beforebegin', select(tr('remoteRepo'), 'repoId', options, ''))
      }).catch(error => { if (dialog.open && guard === dialogGuard) toast(error.message, true) })
    }
  }
}

panel.addEventListener(
  'toggle',
  (e) => {
    const lane = e.target
    if (lane.matches('details') && lane.isConnected) {
      if (lane.open) expanded.add(lane.id)
      else expanded.delete(lane.id)
      if (lane.id === 'merged') {
        const history = lane.querySelector('.history')
        if (lane.open !== !!history) render()
      }
    }
  },
  true
)

async function chooseBot(id, jump = false) {
  const token = ++statusRequest
  selection = id
  repoFilter = ''
  state.bootstrap = null
  if (jump) navigate('config', '#bot')
  else render()
  if (tab === 'config' && configSections.has('github') && id === state.config.attachedBot?.botId &&
      state.config.attachedBot?.mode === 'workflow')
    void refresh().catch(err => toast(err.message, true))
  try {
    const status = await rpc('bot.bootstrap.status', { botId: id })
    if (token !== statusRequest || selection !== id) return
    state.bootstrap = status
  } catch (error) {
    if (token !== statusRequest) return
    state.bootstrap = { botId: id, isLocal: false, reason: error.message }
  }
  const controls = $('#bootstrap')
  if (controls) controls.innerHTML = bootstrapControls({ id })
  const badge = $('#summary-bot')
  if (badge) {
    const summary = botSummary(id)
    badge.textContent = badge.title = summary.text
    badge.className = 'pill ellipsis ' + summary.tone
  }
}

panel.addEventListener('input', (e) => {
  const field = e.target
  if (field.name === 'steer' && steering) {
    steering.message = field.value
    return
  }
  if (field.name === 'nativeText') {
    const q = currentQuestion(field.dataset.id)
    if (!q) return
    const d = nativeDraft(q)
    if (d.sending || waiting(pendingAnswers.get(nativeKey(q)))) return
    d.answers[field.dataset.key].text = field.value
    const button = field.closest?.('.native-card')?.querySelector('.native-submit')
    if (button) button.disabled = !complete(d)
    return
  }
  if (field.name === 'note') {
    const order = state.orders.find((o) => o.id === field.dataset.id)
    if (order?.needsYouCard && !observing())
      decisionNotes.set(order.id, { note: field.value, sha: order.candidateSha })
    return
  }
  if (field.id === 'githubFilter') {
    repoFilter = field.value
    filterRepos()
    return
  }
  if (field.id?.startsWith('github')) {
    if (field.id === 'githubRepos') $('#githubRepo').value = field.value
    if (field.id === 'githubRepo') {
      const value = field.value.trim().toLowerCase()
      $('#githubRepos').value = state.githubStatus.repoCandidates.find(repo =>
        repoIndex.get(repo) === value && value.includes(repoFilter.trim().toLowerCase())) ?? ''
    }
    githubDraft = { ...readGithubControls(), guard: githubDraft?.guard ?? context() }
    return
  }
  if (field.name === 'botId') return chooseBot(field.value)
  if (field.name === 'repoPath') return inspectProject(field.value)
  if (!field.closest('#settings')) return
  dirty = true
  const section = field.closest('[data-role]')
  if (!section) {
    draft[field.name] = field.type === 'number' ? field.valueAsNumber : field.value
    const path = field.name === 'stateFile'
    const summary = $(path ? '#summary-path' : '#summary-rules')
    if (summary) summary.textContent = summary.title = path ? pathSummary() : rulesSummary()
    return
  }
  const role = section.dataset.role
  const config = draft.roles[role]
  if (field.name === 'fixed') {
    config.effortMap = fixedMap(field.value || null)
    return
  }
  if (field.name in levels) {
    config.effortMap[field.name] = field.value || null
    return
  }
  const selected =
    field.name === 'agent'
      ? catalog.find((m) => m.agent === field.value)
      : catalog.find((m) => m.agent === config.agent && m.model === field.value)
  if (!selected) return
  const { agent, model, efforts, defaults } = selected
  draft.roles[role] = {
    agent,
    model,
    efforts,
    effortMap: graded(role) ? { ...defaults } : fixedMap(defaults.medium)
  }
  section.innerHTML = roleFields(role)
  section.querySelector('[name=' + field.name + ']').focus()
})

async function run(fn) {
  if (busy) return
  busy = true
  try {
    await fn()
  } catch (err) {
    toast(err.message || tr('failed'), true)
  } finally {
    busy = false
  }
}
panel.addEventListener('invalid', e => {
  const section = e.target.closest('.config-section')
  if (section) setSection(section.id, true)
}, true)
panel.addEventListener('submit', (e) => {
  e.preventDefault()
  run(async () => {
    const { stateFile, attachedBot, githubIntake, ...config } = structuredClone(draft)
    const { scheduler, ...executionRoles } = config.roles
    config.roles = executionRoles
    // Legacy files can still contain three different levels. Save the value
    // shown in the fixed selector, including an explicit model default.
    for (const [role, r] of Object.entries(config.roles)) {
      if (graded(role)) continue
      const efforts = catalog.find((m) => m.agent === r.agent && m.model === r.model)?.efforts ?? r.efforts
      r.effortMap = fixedMap(efforts.includes(r.effortMap.medium) ? r.effortMap.medium : null)
    }
    const result = await rpc('config.save', { ...draftGuard, stateFile, config })
    if (githubDraft?.guard.revision === draftGuard.revision) githubDraft.guard.revision = result.revision
    draft = null
    dirty = false
    await refresh(true)
    toast(tr('saved'))
  })
})

async function sendInstruction() {
  const draft = steering
  if (!draft || !draft.message.trim() || observing()) return
  const result = await rpc('worker.steer', {
    dispatchId: draft.id, message: draft.message.trim(),
    ...(remoteBoard() && { environment: state.config.attachedBot.environment })
  })
  if (!result?.ok) throw new Error(tr('failed'))
  if (steering === draft) {
    steering = null
    render()
    toast(tr('steerSent'))
  }
}
panel.addEventListener('keydown', (e) => {
  if (e.target.name !== 'steer' || e.isComposing || !['Enter', 'Escape'].includes(e.key)) return
  e.stopPropagation()
  e.preventDefault()
  if (e.key === 'Enter') run(sendInstruction)
  else {
    steering = null
    render()
  }
})
document.addEventListener('click', (e) => {
  const button = e.target.closest('button[data-action]')
  if (!button) return
  const { action, value, key, id } = button.dataset
  if (hydratedStale && !previewAction(action, value)) return
  if (action === 'steer' || action === 'sendSteer') e.stopPropagation()
  // Navigation and local controls must remain usable during writes.
  switch (action) {
    case 'showUpdate':
      configSections.add('update')
      if (isolated()) focusView = 'setup'
      if (tab === 'config' && $('#update')) {
        setSection('update', true)
        $('#update').scrollIntoView({ block: 'center' })
      } else openConfig('#update')
      return
    case 'checkUpdate':
      return checkUpdate(true)
    case 'applyUpdate':
      return applyUpdate()
    case 'dismissUpdate':
      if (!updatable()) return
      dismissed = versionInfo.latestVersion
      try { localStorage.setItem(dismissalKey, dismissed) } catch { /* Memory only. */ }
      return paintUpdate()
    case 'releaseNotes':
      if (notesUrl()) {
        if (host().shell?.openExternal) host().shell.openExternal(notesUrl()).catch(() => toast(tr('failed'), true))
        else window.open?.(notesUrl(), '_blank', 'noopener,noreferrer')
      }
      return
    case 'copyApproval':
      if (updateResult?.approveCommand) return run(() => copyGuide(updateResult.approveCommand))
      return
    case 'archive':
      return run(async () => {
        const { archiveToken, stateFile } = state
        const page = archiveToken ? await rpc('orders.archive', { ...context(), archiveToken }) : { orders: [] }
        if (stateFile !== state.stateFile || archiveToken !== state.archiveToken) return
        archivedOrders = page.orders
        showHistory = true
        if (tab === 'loop' && !document.hidden && expanded.has('merged')) render()
      })
    case 'progress':
      if (expandedNotes.has(id)) expandedNotes.delete(id)
      else expandedNotes.add(id)
      button.setAttribute?.('aria-expanded', String(expandedNotes.has(id)))
      return
    case 'heatSource':
      heatSource = value
      void loadPrView()
      render()
      return
    case 'section':
      setSection(value, !configSections.has(value))
      return
    case 'sections':
      for (const section of sectionKeys) setSection(section, value === 'open')
      return
    case 'copyRule':
      return void copyGuide(RelaypodI18n.wakeName).catch(err => toast(err.message, true))
    case 'nativeContext':
    case 'nativeLinks':
    case 'nativeChoice': {
      const q = currentQuestion(id)
      if (!q) return
      const d = nativeDraft(q)
      if (action === 'nativeContext') d.full = !d.full
      else if (action === 'nativeLinks') d.links = !d.links
      else {
        const n = Number(value)
        const a = d.answers[key]
        if (d.sending || waiting(pendingAnswers.get(nativeKey(q))) || !a || !q.decisions[key]?.replies[n - 1]) return
        a.choices = a.choices.includes(n) ? a.choices.filter(x => x !== n)
          : q.decisions[key].multi ? [...a.choices, n].sort((x, y) => x - y) : [n]
      }
      render()
      return
    }
    case 'nativeCopy':
    case 'nativeSend': {
      const q = currentQuestion(id)
      if (!q) return
      const d = nativeDraft(q)
      if (!complete(d) || d.sending || waiting(pendingAnswers.get(nativeKey(q)))) return
      if (action === 'nativeCopy') return void copyAnswer(q, d).catch(err => toast(err.message, true))
      if (!canWakeScheduler() || !q.eventId) return
      const draftKey = nativeKey(q)
      const { botId, environment } = state.config.attachedBot
      return run(async () => {
        d.sending = true
        render()
        try {
          const result = await rpc('item.answer', {
            ...context(), ...remoteSelector(), focusRevision: state.focusRevision,
            botId: state.config.attachedBot.botId, itemNumber: q.itemNumber,
            questionEventId: q.eventId, answers: structuredClone(d.answers)
          })
          if (!result?.sent) throw new Error(tr('failed'))
          const pending = { botId, environment, sentAt: Date.now(), summary: answerSummary(q, d),
            itemNumber: q.itemNumber, eventId: q.eventId }
          pendingAnswers.set(draftKey, pending)
          scheduleBotRefresh()
          // A failed snapshot must never leave the form locked indefinitely.
          setTimeout(() => {
            if (pendingAnswers.get(draftKey) !== pending) return
            if (document.hidden) pendingRefreshWhenVisible = true
            else updateAnswerTimers()
          }, 90000)
          toast(tr('nativeSent'))
        } finally {
          d.sending = false
          if (tab === 'loop') render()
        }
      })
    }
    case 'steer':
      if (observing()) return
      steering = steering?.id === id ? null : { id, message: '' }
      render()
      $('[name=steer]')?.focus({ preventScroll: true })
      return
    case 'mergeRange':
      mergeRangeIndex = (mergeRangeIndex + 1) % mergeRanges.length
      render()
      return
    case 'threads': {
      const open = !openRoles.has(value)
      if (open) openRoles.add(value)
      else openRoles.delete(value)
      button.setAttribute('aria-expanded', String(open))
      $('#threads-' + value).inert = !open
      return
    }
    case 'preview':
      if (!unattachedFocus() || !state.config.attachedBot) return
      focusView = 'preview'
      selection = state.config.attachedBot.botId
      navigate('map')
      void refresh().catch(err => toast(err.message, true))
      return
    case 'returnGuide':
      if (!unattachedFocus()) return
      focusView = 'guide'
      selection = null
      statusRequest++
      draft = githubDraft = null
      dirty = false
      navigate('map')
      void refresh().catch(err => toast(err.message, true))
      return
    case 'refreshGithub':
      void refreshRepos()
      return
    case 'tab':
      if (value === 'config') openConfig()
      else navigate(value)
      return
    case 'role':
      openConfig(value === 'scheduler' ? '#bot' : '[data-role=' + value + ']')
      return
    case 'jump':
      expanded.add(value)
      navigate('loop', '#' + value)
      return
    case 'models':
      void fetchModels(true)
      return
    case 'new':
      orderDialog()
      return
    case 'close':
      dialog.close()
      return
    case 'keep':
      button.closest('.cancel-check').hidden = true
      return
    case 'preset':
      if (isolated() && focusView === 'guide') guidePreset = value
      selectPreset(value)
      return
  }
  run(async () => {
    switch (action) {
      case 'sendSteer':
        return sendInstruction()
      case 'reconcile':
        if (observing() || remoteBoard()) return
        await rpc('order.reconcile', { id, kind: key, action: value, expectedRevision: state.revision,
          sourceFile: state.stateFile })
        if (value !== 'cancel') expanded.add(value === 'complete' ? 'merged' : value)
        await refresh(true)
        toast(tr('recorded'))
        break
      case 'workspace':
      case 'focus': {
        const remote = remoteBoard()
        const selector = remoteSelector()
        let thread
        if (action === 'workspace') {
          const order = remote && id
            ? state.orders.find(o => o.id === id) ?? archivedOrders.find(o => o.id === id) : null
          if (remote && id && (!order || order.reused)) throw new Error(tr('changed'))
          if (!order?.dispatchId) {
            const opened = await rpc('order.openWorkspace', { ...selector, workspaceId: value })
            if (!remote) return
            if (opened?.switched !== 'thread') throw new Error(tr('noSwitch'))
            return toast(tr('switched'))
          }
          thread = Object.values(state.roleThreads ?? {}).flat()
            .find(t => t.dispatchId === order.dispatchId) ?? { dispatchId: order.dispatchId }
        } else {
          thread = state.roleThreads?.[value]?.[id]
        }
        if (!thread) throw new Error(tr('changed'))
        const { terminalId, dispatchId, botChatId, workspaceId } = thread
        if (!terminalId && !dispatchId && !botChatId && !workspaceId)
          throw new Error(tr('noTarget'))
        const result = await rpc('worker.focus', {
          ...selector,
          terminalId: terminalId ?? null,
          dispatchId: dispatchId ?? null,
          workspaceId: workspaceId ?? null,
          botChatId: botChatId ?? null
        })
        if (!['thread', 'workspace'].includes(result?.switched)) throw new Error(tr('noSwitch'))
        if (result.switched === 'thread') return toast(tr('switched'))
        const opened = tr('opened', { name: result.workspaceName })
        if (result.reason === 'background') return toast(tr('background') + opened)
        if (result.reason === 'released') return toast(tr('released') + opened)
        toast(opened)
        break
      }
      case 'chooseBot': {
        const id = state.focusedBot?.id
        if (!unattachedFocus() || state.focusedBot.id !== id) return
        focusView = 'setup'
        await chooseBot(id, true)
        break
      }
      case 'refresh':
        dirty = false
        githubDraft = null
        draft = null
        await refresh(true, { refreshRuntime: true })
        break
      case 'switch':
        if (dirty) throw new Error(tr('dirty'))
        if (state.config[key] === value) return
        await rpc('config.save', { ...context(), ...remoteSelector(), config: { [key]: value } })
        draft = null
        await refresh(true)
        break
      case 'confirmCancel':
      case 'resolve': {
        const order = state.orders.find((o) => o.id === id)
        const choice = action === 'confirmCancel' ? 'cancel' : value
        if (
          observing() ||
          order?.stage !== 'needs-you' ||
          order.cancelledAt ||
          !order.needsYouCard?.options.some((opt) => opt.action === choice)
        )
          return toast(tr('orderChanged'))
        if (choice === 'cancel' && action === 'resolve') {
          const check = button.closest('.decision').querySelector('.cancel-check')
          check.hidden = false
          check.querySelector('[data-action=keep]').focus()
          return
        }
        const note = decisionNotes.get(id)?.note.trim()
        const guard = context()
        const wake = !remoteBoard() && order.needsYouCard.orcaItemNumber && canWakeScheduler()
        const focusRevision = state.focusRevision
        const response = await rpc('order.resolve', {
          ...guard,
          eventId: eventId(),
          id,
          action: choice,
          ...(note ? { note } : {})
        })
        decisionNotes.delete(id)
        const refreshed = await refresh(true).then(
          () => true,
          () => false
        )
        if (response?.pendingAction) return toast(response.message, !response.sent)
        if (wake) {
          try {
            await rpc('webhook.test', {
              ...guard,
              revision: guard.revision + 1,
              intent: 'wake',
              focusRevision
            })
          } catch {
            return toast(tr('wakeManually'), true)
          }
        }
        toast(refreshed ? tr('recorded') : tr('recordedRefresh'), !refreshed)
        break
      }
      case 'retry': {
        const result = await rpc('order.retry', { ...context(), id })
        await refresh(true, { refreshRuntime: true })
        toast(result.message, !result.sent)
        break
      }
      case 'adopt':
        await rpc('worktree.adopt', { ...context(), workspaceId: value })
        await refresh(true)
        expanded.add('building')
        navigate('loop', '#building')
        toast(tr('tracked'))
        break
      case 'bots': {
        await refresh(true, { refreshRuntime: true })
        break
      }
      case 'bootstrap': {
        if (dirty || githubDraft) throw new Error(tr('dirty'))
        const direct = isolated() && focusView === 'guide'
        const botId = direct ? state.focusedBot.id : $('[name=botId]').value
        const preset = direct ? guidePreset : $('[data-action=preset][aria-pressed=true]').dataset.value
        if (direct && state.bootstrap?.botId !== botId) {
          const status = await rpc('bot.bootstrap.status', { botId })
          if (!isolated() || state.focusedBot.id !== botId) return
          state.bootstrap = status
        }
        if ((!state.bootstrap?.isLocal && !state.bootstrap?.environment) || state.bootstrap.botId !== botId)
          throw new Error(tr('verifyBot'))
        button.disabled = true
        if (!direct) $('[name=botId]').disabled = true
        button.textContent = tr('applying')
        applying = true
        let result
        try {
          result = await rpc('bot.bootstrap', {
            ...context(),
            botId,
            preset,
            focusRevision: state.focusRevision,
            environment: state.bootstrap.environment ?? null,
            expectedRevision: state.bootstrap.revision
          })
        } finally {
          try {
            await refresh(true, { refreshRuntime: true })
          } finally {
            applying = false
            if (button.isConnected) render()
          }
        }
        if (isolated() || state.config.attachedBot?.botId !== botId) break
        if (result.nextStep === 'paste_webhook_url') {
          if (tab !== 'config') await openConfig()
          if (tab !== 'config' || state.config.attachedBot?.botId !== botId || document.hidden) break
          setSection('webhook', true)
          $('#webhook').scrollIntoView({ block: 'center' })
          $('#url').focus({ preventScroll: true })
        }
        toast(tr('syncedPipeline') + ' ' + hookInstructions(state.config.attachedBot))
        break
      }
      case 'attach':
        if (dirty) throw new Error(tr('dirty'))
        await rpc('bot.attach', {
          ...context(),
          botId: $('[name=botId]').value,
          environment: state.bootstrap?.environment ?? null,
          focusRevision: state.focusRevision,
          mode: $('[name=botMode]').value
        })
        await refresh(true)
        toast(tr('storeSwitched'))
        break
      case 'copyRemoteSkill': {
        const { content } = await rpc('remoteSkill.read')
        await copyGuide(content, 'remoteSkillCopied')
        break
      }
      case 'copy':
        await copyGuide(state.guide[value])
        break
      case 'saveGithub': {
        const guard = githubDraft?.guard ?? context()
        const input = readGithubControls()
        if (!input.enabled && !input.events.length)
          input.events = state.config.githubIntake?.events ?? ['issue_opened', 'pr_opened']
        const result = await rpc('github.save', { ...guard, ...input })
        if (dirty && draftGuard.revision === guard.revision) draftGuard.revision = result.revision
        githubDraft = null
        await refresh(true)
        toast(input.enabled ? tr('ghOn') : tr('ghOff'))
        break
      }
      case 'saveHook':
        await rpc('webhook.save', { ...context(), url: $('#url').value.trim() })
        if ($('#url')) $('#url').value = ''
        await refresh(true)
        toast(tr('urlSaved'))
        break
      case 'testHook':
      case 'wake':
        if (!state.webhookConfigured) {
          selection = null
          statusRequest++
          await refresh(true)
          if (isolated()) return
          openConfig('#webhook')
          $('#url').focus()
          toast(tr('hookFirst'))
          return
        }
        await rpc('webhook.test', {
          ...context(),
          intent: action === 'wake' || remoteBoard() ? 'wake' : 'test',
          focusRevision: state.focusRevision
        })
        toast(action === 'wake' || remoteBoard() ? tr('wakeSent') : tr('hookOk'))
        break
    }
  })
})

function syncTheme(theme) {
  const scheme = theme?.colorScheme
  if (scheme === 'light' || scheme === 'dark') root.dataset.theme = scheme
  else if (root.classList.contains('dark')) root.dataset.theme = 'dark'
  else if (root.classList.contains('light')) root.dataset.theme = 'light'
}
syncTheme()
new MutationObserver(() => syncTheme()).observe(root, { attributes: true, attributeFilter: ['class'] })
// The frame exposes locale as a property without a dedicated change event.
function checkLanguage() {
  if (!document.hidden && !busy && readLocale() !== locale)
    return refresh().catch(err => toast(err.message, true))
}
function visibilityChanged() {
  document.body?.classList.toggle('is-hidden', document.hidden)
  if (document.hidden) {
    clearTimeout(checkTimer)
    checkTimer = undefined
    if (refreshTimer) pendingRefreshWhenVisible = true
    clearTimeout(refreshTimer)
    refreshTimer = undefined
    clearTimeout(botTimer)
    return
  }
  scheduleCheck()
  paintUpdate()
  if (pendingModels) {
    pendingModels = false
    modelRequest = null
    void fetchModels()
  }
  if (pendingRefreshWhenVisible || Date.now() - lastSuccess > 4000 || readLocale() !== locale) {
    pendingRefreshWhenVisible = false
    return refresh().catch(err => {
      pendingRefreshWhenVisible = true
      scheduleBotRefresh()
      toast(err.message, true)
    })
  }
  scheduleBotRefresh()
}
document.body?.classList.toggle('is-hidden', document.hidden)
document.addEventListener('visibilitychange', visibilityChanged)
window.addEventListener?.('focus', checkLanguage)
window.addEventListener?.('languagechange', checkLanguage)
host()?.on?.('theme', theme => {
  syncTheme(theme)
  checkLanguage()
})
function scheduleRefresh(data) {
  if (data?.models) pendingModels = true
  if (document.hidden) {
    pendingRefreshWhenVisible = true
    return
  }
  if (data?.workspace && data.botId) hydrate(data.botId, data.environment)
  if (data?.workspace && hydratedStale) refreshId++
  clearTimeout(refreshTimer)
  refreshTimer = setTimeout(async () => {
    refreshTimer = undefined
    if (document.hidden) {
      pendingRefreshWhenVisible = true
      return
    }
    // The bootstrap RPC publishes intermediate updates during the ledger switch.
    // Its final forced snapshot must win so the URL field targets the new Bot.
    if (applying) return
    try {
      if (pendingModels && !hydratedStale) {
        pendingModels = false
        // The Worker has already refreshed its cache.
        modelRequest = null
        void fetchModels()
      }
      await refresh()
    } catch (err) {
      if (hydratedStale) scheduleBotRefresh()
      toast(err.message, true)
    }
  }, data?.progress || data?.revalidated || data?.items ? 0 : data?.workspace ? 16 : 120)
}
host()?.plugin?.on?.('factory.updated', scheduleRefresh)
host()?.on?.('workspace.changed', ({ context } = {}) => {
  const id = context?.workspaceId?.replace(/^bot:/, '')
  if (!context?.branch && id) hydrate(id)
  scheduleRefresh({ workspace: true })
})
host()?.on?.('workspace.created', scheduleRefresh)
host()?.on?.('workspace.removed', scheduleRefresh)
hydrate()
refresh().catch((err) => {
  if (state) {
    scheduleBotRefresh()
    if (hydratedStale) toast(err.message, true)
    return
  }
  panel.innerHTML =
    `<p class="empty">${tr('readError')}</p><button data-action="refresh">${tr('retry')}</button>`
  if (host()?.plugin) toast(err.message, true)
})
