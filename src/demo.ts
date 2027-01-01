import { msg, type Locale } from './i18n.ts'
import type { Difficulty, FactoryState } from './core/types.ts'
import type { HostResult } from 'orca/host'
import { adoptWorktreeOrder, defaultNeedsYouCard, initialState, transition } from './core/state-machine.ts'
import type { FactoryEvent } from './core/state-machine.ts'
import { defaultConfig, roleConfig } from './core/effort-router.ts'

export const demoSpaces: HostResult<'workspace.list'>['workspaces'] = [
  ['5019', 'sidebar', 'feature/drag', 'local'],
  ['new', 'shortcuts', 'fix/keys', 'ssh:studio'],
  ['5016', 'scroll', 'fix/scroll', 'local']
].map(([id, name, branch, hostId]) => ({
  id: 'demo-' + id,
  kind: 'worktree',
  name,
  branch,
  hostId,
  project: 'Relaypod',
  path: '/demo/' + name,
  status: { state: id === '5016' ? 'done' : 'working', terminalCount: 1, unread: false, lastActivityAt: null }
}))

export function demoConfig() {
  const config = defaultConfig()
  config.maxConcurrency = 5
  config.githubIntake = { repo: 'demo/board', enabled: false, events: ['issue_opened', 'pr_opened'],
    automationId: null, fromAuthor: null }
  config.mergePolicy = 'auto-merge-after-review'
  config.roles.developer = roleConfig({
    agent: 'antigravity',
    model: 'gemini-4-neon',
    efforts: ['low', 'medium', 'high', 'xhigh']
  })
  return config
}

// Exercise real transitions while keeping the entire demo in worker memory.
export function demoState(now = Date.now(), locale: Locale = 'zh'): FactoryState {
  let state = initialState(demoConfig())
  const at = (days: number) => new Date(now - days * 86400000).toISOString()
  function create(id: string, title: string, difficulty: Difficulty, days = 0, highRisk = false) {
    const time = at(days)
    const apply = (event: FactoryEvent) => {
      state = transition(state, event)
    }
    apply({ id, at: time, type: 'add', title, difficulty, highRisk })
    const sha = 'e300' + id + 'ac'
    const start = (round = 0) =>
      apply({ id, at: time, type: 'start', worktreeId: 'demo-' + id, dispatchId: id + '-' + round })
    const pass = () =>
      apply({
        id,
        at: time,
        type: 'review',
        sha,
        verdict: 'pass',
        summary: highRisk ? msg(locale, 'expiry') : msg(locale, 'passed')
      })
    const accept = () =>
      apply({
        id,
        at: time,
        type: 'accept',
        sha,
        verdict: 'pass',
        summary: highRisk ? msg(locale, 'regression') : msg(locale, 'tests')
      })
    const merge = () => apply({ id, at: time, type: 'merge', headSha: sha })
    const reject = (round: number) =>
      apply({
        id,
        at: time,
        type: 'review',
        sha: sha + round,
        verdict: 'reject',
        summary: msg(locale, 'draftLost')
      })
    return { start, pass, accept, merge, reject }
  }
  const titles = [
    msg(locale, 'task5010'),
    msg(locale, 'task5011'),
    msg(locale, 'task5012'),
    msg(locale, 'task5013'),
    msg(locale, 'task5014'),
    msg(locale, 'task5015'),
    msg(locale, 'task5016')
  ]
  titles.forEach((title, i) => {
    const item = create(String(5010 + i), title, 'easy', [45, 14, 6, 3, 1, 0, 0][i])
    item.start()
    item.pass()
    item.accept()
    item.merge()
  })
  const broken = create('5017', msg(locale, 'task5017'), 'medium')
  for (let i = 1; i <= 3; i++) {
    broken.start(i)
    broken.reject(i)
  }
  const risk = create('5018', msg(locale, 'task5018'), 'hard', 0, true)
  risk.start()
  risk.pass()
  risk.accept()
  state = adoptWorktreeOrder(state, {
    id: '5019',
    title: msg(locale, 'task5019'),
    difficulty: 'hard',
    workspaceId: 'demo-5019',
    at: at(0)
  })
  create('5020', msg(locale, 'task5020'), 'easy').start()
  const proof = create('5021', msg(locale, 'task5021'), 'medium')
  proof.start()
  proof.pass()
  const review = create('5022', msg(locale, 'task5022'), 'medium')
  review.start()
  state = transition(state, { id: '5022', at: at(0), type: 'submit', sha: 'e3005022ac' })
  create('5023', msg(locale, 'task5023'), 'medium')
  state.orders.push({
    id: '5024', title: msg(locale, 'demoQuestion'), stage: 'needs-you', orcaItemNumber: 5024,
    tags: [], difficulty: 'medium', highRisk: false, createdAt: at(0), updatedAt: at(0),
    history: [], reviews: [], consecutiveRejects: 0, circuitBroken: false,
    nativeQuestion: {
      itemNumber: 5024, itemVersion: 1, eventId: 'demo-event', askedAt: at(0),
      gist: msg(locale, 'demoGist'), text: '',
      links: [
        { kind: 'dispatch', title: msg(locale, 'task5012'), ref: '', state: 'completed' },
        { kind: 'pr', title: 'PR #24', ref: '', state: 'open' },
        { kind: 'dispatch', title: msg(locale, 'task5023'), ref: '', state: 'working' }
      ],
      decisions: [{
        question: msg(locale, 'demoScope'), multi: true,
        replies: (['demoKeys', 'demoFilter', 'demoEmpty', 'demoTheme'] as const).map((key, i) => ({
          label: msg(locale, key), detail: i ? '' : msg(locale, 'demoDetail'), recommended: i === 0
        }))
      }]
    }
  })
  // The state machine stores the legacy Chinese defaults. The demo is memory-only.
  for (const order of state.orders) {
    if (order.needsYouCard) order.needsYouCard = defaultNeedsYouCard(order, locale)
    for (const entry of order.history) {
      const action = entry.action
      if (action === 'adopt' || action === 'start' || action === 'submit' || action === 'merge')
        entry.summary = msg(locale, action)
    }
  }
  return state
}

// Only the seeded tasks change language. Keep user-created tasks, notes and decisions intact.
export function translateDemo(state: FactoryState, locale: Locale) {
  const seed = demoState(Date.now(), locale)
  const byId = new Map(seed.orders.map(order => [order.id, order]))
  return {
    ...state,
    orders: state.orders.map(order => {
      const sample = byId.get(order.id)
      if (!sample) return order
      const translated = {
        ...order,
        title: sample.title,
        ...(order.lastFailure?.kind === 'review_rejected' && { lastFailure: { ...order.lastFailure, summary: sample.lastFailure!.summary } }),
        history: order.history.map((entry, index) => {
          const initial = sample.history[index]
          return initial?.action === entry.action ? { ...entry, summary: initial.summary } : entry
        }),
        reviews: order.reviews.map((review, index) => {
          const initial = sample.reviews[index]
          return initial ? { ...review, summary: initial.summary, feedback: initial.feedback } : review
        })
      }
      if (order.nativeQuestion && sample.nativeQuestion)
        translated.nativeQuestion = { ...sample.nativeQuestion, askedAt: order.nativeQuestion.askedAt }
      if (order.needsYouCard && sample.needsYouCard)
        translated.needsYouCard = sample.needsYouCard
      return translated
    })
  }
}
