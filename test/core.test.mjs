import test from 'node:test'
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import {
  configure,
  defaultConfig,
  defaultEfforts,
  parseModels,
  resolveEffort,
  roleConfig
} from '../src/core/effort-router.ts'
import {
  adoptWorktreeOrder,
  changeConfig,
  extractWorktreePath,
  initialState,
  transition
} from '../src/core/state-machine.ts'
import {
  buildMiseSnapshot,
  readState,
  stats,
  snapshotStats,
  updateState,
  updateStateAsync,
  validateGithubIntake
} from '../src/core/store.ts'
import {
  botIdAtFolder,
  createBotRuntimeLoader,
  createGithubBridge,
  githubRepoFromRemote,
  AutomationMissing,
  inspectWorkerHandle,
  loadBotHomeSession,
  switchTerminal,
  parseBots,
  cached,
  locateCli,
  queryLocalCli,
  revealBoard,
  webhookUrl,
  trigger
} from '../src/bridge.ts'

const catalog = {
  ok: true,
  result: [
    {
      agent: 'antigravity',
      models: [
        { id: 'gemini-4-neon', efforts: ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value })) },
        { id: 'orchestrator' }
      ]
    },
    {
      agent: 'codex',
      models: [{ id: 'gpt-6.3-astra', efforts: ['medium', 'low', 'high', 'persistent', 'high', '--bad'] }]
    }
  ]
}
test('provider directories support both Orca shapes, preserve legal overrides and avoid persistent by default', () => {
  const list = parseModels(JSON.stringify(catalog))
  assert.equal(list.length, 3)
  assert.deepEqual(parseModels({ result: catalog.result[0] }), list.slice(0, 2))
  assert.deepEqual(defaultEfforts(list[0].efforts), { easy: 'low', medium: 'medium', hard: 'xhigh' })
  assert.deepEqual(list[2].efforts, ['medium', 'low', 'high', 'persistent'])
  assert.equal(roleConfig(list[2]).effortMap.hard, 'high')
  const cfg = configure(
    defaultConfig(),
    { roles: { developer: { agent: 'antigravity', model: 'gemini-4-neon', effortMap: { hard: 'high' } } } },
    list
  )
  assert.equal(resolveEffort(cfg.roles.developer, 'hard').resolved, 'high')
  assert.throws(() => configure(cfg, { roles: { developer: { model: 'unavailable' } } }, list))
})
test('invalid or unsupported effort is downgraded, omitted or explicitly disabled, never invented', () => {
  const [neon, basic] = parseModels(catalog)
  assert.deepEqual(resolveEffort(roleConfig(neon), 'medium', 'bogus'), {
    requested: 'bogus',
    resolved: 'medium',
    reason: 'fallback'
  })
  assert.deepEqual(resolveEffort(roleConfig(basic), 'hard', 'high'), {
    requested: 'high',
    resolved: null,
    reason: 'unsupported'
  })
  assert.equal(resolveEffort(roleConfig(neon), 'easy', null).resolved, null)
  for (const flags of [[], ['max'], ['high'], ['minimal', 'low'], ['custom'], ['high', 'xhigh']]) {
    for (const value of Object.values(defaultEfforts(flags)))
      assert.ok(value === null || flags.includes(value))
  }
})
test('a newly available premium tier still requires a new explicit selection', () => {
  const config = configure(defaultConfig(), { roles: { developer: { effortMap: { hard: 'persistent' } } } })
  const role = config.roles.developer
  const updated = configure(config, { roles: { developer: {} } }, [
    { ...role, label: 'Astra', efforts: [...role.efforts, 'persistent'] }
  ])
  assert.equal(resolveEffort(role, 'hard').requested, 'persistent')
  assert.equal(resolveEffort(updated.roles.developer, 'hard').resolved, 'xhigh')
})

test('Mise contains five resolved role routes and compact active orders', () => {
  const config = configure(defaultConfig(), { roles: { developer: { effortMap: { hard: 'bad' } } } })
  const state = apply(initialState(config), 'add')
  const mise = buildMiseSnapshot(state, { agents: 1 })
  assert.equal(Object.keys(mise.routes).length, 5)
  assert.equal(mise.routes.developer.hard.resolved, 'xhigh')
  assert.equal(mise.routes.developer.hard.requested, 'bad')
  assert.equal(mise.config.roles.developer.effortMap.hard, 'xhigh')
  assert.equal(mise.runtime.agents, 1)
  assert.ok(!('history' in mise.orders[0]))
})

function apply(state, type, fields = {}) {
  return transition(state, {
    id: 'one',
    at: new Date(1700000000000 + state.revision * 1000).toISOString(),
    type,
    title: '开发测试',
    verdict: 'pass',
    summary: '验证通过',
    ...fields
  })
}
const auto = () => initialState(configure(defaultConfig(), { mergePolicy: 'auto-merge-after-review' }))
const start = (state, fields = {}) =>
  apply(state, 'start', { worktreeId: 'w', dispatchId: 'developer', ...fields })
const reject = (state, n, fields = {}) =>
  apply(state, 'review', {
    sha: 'abcdef' + n,
    eventId: 'event-' + n,
    verdict: 'reject',
    summary: '重复故障',
    feedback: ['需要补充边界用例'],
    dispatchId: 'review-' + n,
    ...fields
  })
function accepted(state, id = 'one', tags = []) {
  let s = start(apply(state, 'add', { id, tags }), { id, worktreeId: 'w-' + id })
  s = apply(s, 'review', { id, sha: 'abcdef0' })
  return apply(s, 'accept', { id, sha: 'abcdef0' })
}
function broken() {
  let s = start(apply(auto(), 'add'))
  s = start(reject(s, 1))
  s = start(reject(s, 2), { dispatchId: 'new-dev' })
  return reject(s, 3)
}
test('five stages retain evidence and revisions, require review and owner sign-off in manual mode', () => {
  const original = initialState()
  const planned = apply(original, 'add', { difficulty: 'easy' })
  assert.equal(planned.orders[0].stage, 'planned')
  const building = start(planned, { effort: 'unsafe', sha: '123abcd' })
  assert.equal(building.orders[0].requestedEffort, 'unsafe')
  assert.equal(building.orders[0].resolvedEffort, 'low')
  assert.equal(building.orders[0].candidateSha, '123abcd')
  assert.equal(building.orders[0].worktreeId, 'w')
  assert.equal(building.orders[0].dispatchId, 'developer')
  assert.throws(() => apply(building, 'review', { sha: 'deadbee' }), /SHA/)
  const proving = apply(building, 'submit', { sha: '123abcd' })
  assert.throws(() => apply(proving, 'accept'))
  assert.throws(() => apply(proving, 'review', { sha: '456abcd' }))
  assert.throws(() => apply(proving, 'review', { dispatchId: 'developer' }))
  const reviewed = apply(proving, 'review', { dispatchId: 'review' })
  assert.throws(() => apply(reviewed, 'accept', { dispatchId: 'review' }))
  const waiting = apply(reviewed, 'accept', { dispatchId: 'accept' })
  assert.equal(waiting.orders[0].needsYouReason, 'manual-pr')
  assert.throws(() => apply(waiting, 'merge', { headSha: '123abcd' }))
  const approved = apply(waiting, 'resolve', { action: 'approve' })
  assert.equal(approved.mergeQueue[0].manual, true)
  const merged = apply(approved, 'merge', { headSha: '123abcd' })
  assert.equal(merged.revision, 7)
  assert.equal(merged.orders[0].stage, 'merged')
  assert.equal(merged.orders[0].mergedAt, merged.orders[0].history.at(-1).at)
  assert.equal(merged.orders[0].history.length, 7)
  assert.equal(building.orders[0].stage, 'building')
  assert.deepEqual(proving.orders[0].reviews, [])
  assert.equal(original.orders.length, 0)
  assert.equal(buildMiseSnapshot(merged).orders.length, 0)
})
test('high-risk tags always require manual sign-off despite automation', () => {
  for (const tag of ['AUTH', 'billing', 'migration', 'migrations', 'high-risk']) {
    const state = accepted(auto(), 'one', [tag])
    assert.equal(state.orders[0].stage, 'needs-you')
    assert.equal(state.orders[0].needsYouReason, 'high-risk')
    assert.deepEqual(state.mergeQueue, [])
    assert.throws(() => apply(state, 'merge', { headSha: 'abcdef0' }))
    const approved = apply(state, 'resolve', { action: 'approve' })
    assert.equal(approved.mergeQueue[0].manual, true)
    assert.throws(() => apply(approved, 'merge', { headSha: 'aaaabbb' }))
  }
})
test('same event or same candidate never consumes another round, repeats switch A to B', () => {
  const first = reject(start(apply(auto(), 'add')), 1)
  const order = first.orders[0]
  assert.equal(order.retryPath, 'A')
  assert.equal(order.consecutiveRejects, 1)
  assert.equal(order.suggestedDifficulty, 'medium')
  assert.deepEqual(order.reviews[0].feedback, ['需要补充边界用例'])
  assert.equal(reject(first, 2, { eventId: 'event-1' }), first)
  assert.equal(reject(first, 1, { eventId: 'fresh' }), first)
  const second = reject(start(first), 2)
  assert.equal(second.orders[0].retryPath, 'B')
  assert.equal(second.orders[0].suggestedDifficulty, 'hard')
  assert.throws(() => start(second))
  assert.throws(() => start(second, { dispatchId: 'new', worktreeId: 'wrong' }))
  const third = start(second, { dispatchId: 'new' })
  assert.equal(third.orders[0].difficulty, 'hard')
  assert.equal(third.orders[0].resolvedEffort, 'xhigh')
  assert.equal(reject(third, 1, { eventId: 'late' }), third)
  assert.throws(() => apply(third, 'review', { sha: '999abcd', dispatchId: 'developer' }), /独立/)
})
test('third rejection atomically freezes work and keeps the full feedback trail', () => {
  const state = broken()
  const o = state.orders[0]
  assert.equal(o.circuitBroken, true)
  assert.equal(o.stage, 'needs-you')
  assert.equal(o.needsYouReason, 'circuit-broken')
  assert.equal(o.reviews.length, 3)
  assert.equal(o.consecutiveRejects, 3)
  assert.equal(state.revision, 7)
  assert.equal(reject(state, 3, { eventId: 'other' }), state)
  for (const type of ['start', 'accept', 'review', 'submit', 'merge']) {
    assert.throws(() => apply(state, type, { sha: '1234567' }), /冻结/)
  }
})
test('operator can reset, direct rework or cancel without manufacturing an approval', () => {
  const state = broken()
  for (const action of ['approve', 'rework']) {
    const s = apply(state, 'resolve', { action, note: '按验证记录重修' })
    assert.equal(s.orders[0].circuitBroken, false)
    assert.equal(s.orders[0].consecutiveRejects, 0)
    assert.equal(s.orders[0].history.at(-1).summary, '按验证记录重修')
    assert.equal(s.orders[0].approvedSha, undefined)
    assert.deepEqual(s.mergeQueue, [])
    const next = reject(start(s), 4)
    assert.equal(next.orders[0].reviews.at(-1).round, 1)
  }
  const cancelled = apply(state, 'resolve', { action: 'cancel' })
  assert.equal(stats(cancelled.orders).needsYou, 0)
  assert.equal(buildMiseSnapshot(cancelled).orders.length, 0)
  assert.throws(() => start(cancelled))
})
test('acceptance rejection invalidates review, explicit escalation and custom limits work', () => {
  const reviewed = apply(start(apply(auto(), 'add')), 'review', { sha: 'abcdef1' })
  const failed = apply(reviewed, 'accept', { verdict: 'reject', escalate: true })
  assert.equal(failed.orders[0].reviewedSha, undefined)
  assert.equal(failed.orders[0].retryPath, 'B')
  assert.equal(apply(failed, 'accept', { sha: 'abcdef1', verdict: 'reject' }), failed)
  for (const maxReviewRounds of [0, 11, 1.5])
    assert.throws(() => configure(defaultConfig(), { maxReviewRounds }))
  const s = initialState(configure(defaultConfig(), { maxReviewRounds: 1 }))
  assert.ok(reject(start(apply(s, 'add')), 1).orders[0].circuitBroken)
})
test('FIFO requires exact approved HEAD and handles stricter policy while queued', () => {
  const queue = accepted(accepted(auto()), 'two')
  assert.deepEqual(
    queue.mergeQueue.map((e) => e.orderId),
    ['one', 'two']
  )
  assert.throws(() => apply(queue, 'merge', { id: 'two', headSha: 'abcdef0' }))
  assert.throws(() => apply(queue, 'merge', { headSha: 'abcdef1' }))
  const first = apply(queue, 'merge', { headSha: 'abcdef0' })
  assert.equal(first.mergeQueue.length, 1)
  assert.equal(first.orders[0].stage, 'merged')
  const strict = changeConfig(first, defaultConfig())
  assert.equal(strict.orders[1].needsYouReason, 'manual-pr')
  assert.equal(strict.mergeQueue.length, 0)
})
test('fixed CLI path, concurrent cache hits and stale fallback', async () => {
  assert.equal(locateCli('/path with spaces/orca'), '/path with spaces/orca')
  let n = 0
  const cache = cached(async () => {
    if (n++) throw Error('offline')
    return 12
  }, 0)
  assert.deepEqual(await Promise.all([cache(), cache()]), [
    { value: 12, stale: false },
    { value: 12, stale: false }
  ])
  assert.equal(n, 1)
  assert.deepEqual(await cache(true), { value: 12, stale: true })
  assert.deepEqual(await cache(), { value: 12, stale: true })
  assert.equal(n, 2)
})
test('webhook transport blocks redirects, strips errors and sends no order content', async (t) => {
  assert.equal(webhookUrl('http://localhost:8181/a'), 'http://localhost:8181/a')
  assert.throws(() => webhookUrl('http://127.1/'))
  assert.throws(() => webhookUrl('http://127.0.0.1@other.test/'))
  const mock = t.mock.method(globalThis, 'fetch', async (_url, opts) => {
    assert.equal(opts.redirect, 'error')
    assert.deepEqual(JSON.parse(opts.body), { source: 'relaypod', intent: 'wake' })
    return new Response(null, { status: 202 })
  })
  assert.equal((await trigger('https://example.test/key', 'wake')).status, 202)
  mock.mock.mockImplementation(async () => {
    throw Error('sensitive URL')
  })
  await assert.rejects(
    trigger('https://example.test/key', 'test'),
    (err) => !err.message.includes('sensitive')
  )
})

test('adopt is atomic and idempotent, excludes duplicate active trees and retains metadata on rework', () => {
  const base = auto()
  const input = {
    id: 'one',
    title: '纳管',
    at: '2026-01-01',
    workspaceId: 'w',
    branch: 'feature',
    hostId: 'local',
    path: '/work',
    name: '工单',
    eventId: 'adopt:w'
  }
  const state = adoptWorktreeOrder(base, input)
  assert.equal(state.revision, 1)
  assert.equal(state.orders[0].stage, 'building')
  assert.equal(state.orders[0].worktreeId, 'w')
  assert.equal(state.orders[0].worktree.adopted, true)
  assert.equal(base.orders.length, 0)
  assert.equal(adoptWorktreeOrder(state, input), state)
  const other = { ...input, id: 'two', eventId: 'adopt:two' }
  assert.throws(() => adoptWorktreeOrder(state, other), /纳管/)
  assert.throws(() => start(apply(state, 'add', { id: 'two' }), { id: 'two' }), /纳管/)
  assert.throws(() => adoptWorktreeOrder(base, { ...input, workspaceId: ' w' }), /编号/)
  const retry = reject(state, 1)
  assert.throws(() => start(retry, { worktreeId: 'other' }), /沿用/)
  assert.deepEqual(start(retry).orders[0].worktree, state.orders[0].worktree)
  const cancelled = apply(broken(), 'resolve', { action: 'cancel' })
  assert.equal(adoptWorktreeOrder(cancelled, other).orders.length, 2)
  const merged = apply(accepted(auto()), 'merge', { headSha: 'abcdef0' })
  assert.equal(adoptWorktreeOrder(merged, { ...other, workspaceId: 'w-one' }).orders.length, 2)
})

test('Bot identity requires a direct local Bot folder and a regular, valid descriptor', (t) => {
  const home = mkdtempSync(join(tmpdir(), 'relaypod-focus-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, '.orca', 'bots')
  const folder = join(root, 'display-name')
  const outside = join(home, '.orca', 'bots-other', 'display-name')
  const nested = join(folder, 'child')
  const put = (dir, id) => writeFileSync(join(dir, 'bot.json'), JSON.stringify({ id }))
  for (const dir of [folder, outside, nested]) {
    mkdirSync(dir, { recursive: true })
    put(dir, 'bot_123-a')
  }
  assert.equal(botIdAtFolder(folder + '/', home), 'bot_123-a')
  for (const dir of [root, outside, nested, 'display-name', nested + '/..', join(root, 'missing')]) {
    assert.equal(botIdAtFolder(dir, home), null)
  }
  symlinkSync(outside, join(root, 'link'))
  assert.equal(botIdAtFolder(join(root, 'link'), home), null)
  const fake = join(root, 'fake')
  mkdirSync(fake)
  assert.equal(botIdAtFolder(fake, home), null)
  symlinkSync(join(outside, 'bot.json'), join(fake, 'bot.json'))
  assert.equal(botIdAtFolder(fake, home), null)
  put(folder, '../escape')
  assert.equal(botIdAtFolder(folder, home), null)
  writeFileSync(join(folder, 'bot.json'), '{')
  assert.equal(botIdAtFolder(folder, home), null)
})

test('Bot directory uses the local CLI specialty without exposing chat or linked account data', () => {
  const bot = {
    id: 'abc-123',
    name: '示例',
    paused: false,
    specialty: '日常\n 协调',
    chats: ['private'],
    linked: ['x']
  }
  assert.deepEqual(
    parseBots([
      bot,
      { ...bot, id: '../x' },
      { ...bot, paused: true },
      { ...bot, on: 'remote' },
      { ...bot, server: 'paired' }
    ]),
    [
      {
        id: 'abc-123',
        name: '示例',
        purpose: '日常 协调',
        agent: null,
        isLocal: true,
        environment: null,
        transport: 'local-file'
      }
    ]
  )
  assert.equal(parseBots([{ ...bot, purpose: 'x'.repeat(150) }])[0].purpose.length, 120)
})

test('local worktree paths match CLI and host forms in both adoption directions', () => {
  const host = 'identity:wt2:local:123'
  assert.equal(extractWorktreePath('repo::/a/b//'), '/a/b')
  assert.equal(extractWorktreePath('/a/b/'), '/a/b')
  assert.equal(extractWorktreePath(host, '/a/b/'), '/a/b')
  assert.equal(extractWorktreePath('repo::/'), '/')
  for (const id of [host, 'repo::relative', undefined, 'relative'])
    assert.equal(extractWorktreePath(id), undefined)
  const input = {
    workspaceId: host,
    path: '/a/b/',
    hostId: 'local',
    id: 'host',
    title: 'tree',
    at: '2026-01-01'
  }
  const worktreeId = 'repo::/a/b'
  const cli = start(apply(auto(), 'add'), { worktreeId })
  assert.throws(() => adoptWorktreeOrder(cli, input), /纳管/)
  assert.equal(adoptWorktreeOrder(cli, { ...input, hostId: 'ssh:test' }).orders.length, 2)
  const adopted = adoptWorktreeOrder(auto(), input)
  assert.throws(() => start(apply(adopted, 'add'), { worktreeId }), /纳管/)
  assert.throws(() => adoptWorktreeOrder(adopted, { ...input, id: 'copy', workspaceId: '/a/b' }), /纳管/)
})

test('Bot runtime projects only known fields, coalesces reads and expires per identity', async (t) => {
  let now = 100
  t.mock.method(Date, 'now', () => now)
  const calls = []
  const name = '工厂 A'
  const load = createBotRuntimeLoader(async (argv, timeout) => {
    calls.push([argv, timeout])
    const item = {
      number: 1,
      title: '事项',
      status: 'in_progress',
      links: [{ kind: 'dispatch', ref: 'd' }],
      chat: 'private'
    }
    const worker = {
      id: 'a',
      title: '审查',
      state: 'working',
      agent: 'codex',
      dispatchId: 'd',
      workspace: '/repo',
      source: 'private'
    }
    const items =
      argv[1] === 'item'
        ? [
            null,
            item,
            { ...item, number: Infinity },
            { ...item, status: 'constructor' },
            { ...item, title: {} }
          ]
        : [worker, { ...worker, state: 'completed' }, { ...worker, id: null }]
    return { ok: true, result: { botName: name, botId: 'bot', items } }
  })
  const [a, b] = await Promise.all([load(name, 'bot'), load(name, 'bot')])
  assert.deepEqual(
    calls,
    ['item', 'work'].map((kind) => [['bot', kind, 'list', '--bot', kind === 'item' ? 'bot' : name, ...(kind === 'item' ? ['--all'] : []), '--json'], 2500])
  )
  assert.deepEqual(a, {
    items: [{ number: 1, title: '事项', status: 'in_progress', dispatchIds: ['d'] }],
    workers: [
      { id: 'a', title: '审查', state: 'working', agent: 'codex', dispatchId: 'd', workspace: '/repo' }
    ],
    stale: false
  })
  assert.deepEqual(b, JSON.parse(JSON.stringify(a)))
  now += 3500
  await load(name, 'bot')
  assert.equal(calls.length, 2)
  now += 600
  await load(name, 'bot')
  assert.equal(calls.length, 2)
  now += 700
  await load(name, 'bot')
  assert.equal(calls.length, 4)
  assert.deepEqual(await load(name, 'other'), { items: [], workers: [], stale: true })
  await assert.rejects(load('--json', 'bot'))
  assert.equal(calls.length, 6)
})

test('Bot runtime degrades each command independently on timeout or a malformed envelope', async () => {
  const load = createBotRuntimeLoader(async ([, kind, , , name]) => {
    if (kind === 'item') {
      if (name === 'a') throw Error('timeout')
      return {
        ok: true,
        result: { botName: 'b', botId: 'id', items: [{ number: 2, title: 'x', status: 'needs_you' }] }
      }
    }
    if (name === 'b') return { ok: true, result: { items: {} } }
    return { ok: true, result: { items: [{ id: 'w', title: 'work', state: 'running' }] } }
  })
  const a = await load('a', 'id')
  assert.equal(a.stale, true)
  assert.deepEqual(a.items, [])
  assert.equal(a.workers[0].id, 'w')
  const b = await load('b', 'id')
  assert.equal(b.stale, true)
  assert.equal(b.items[0].number, 2)
  assert.deepEqual(b.workers, [])
})

test('fixed role depths agree across Mise routes, including omission, without changing graded defaults', () => {
  const cfg = defaultConfig()
  for (const role of ['developer', 'reviewer'])
    assert.deepEqual(cfg.roles[role].effortMap, { easy: 'low', medium: 'medium', hard: 'xhigh' })
  for (const role of ['scheduler', 'planner', 'acceptance']) {
    assert.deepEqual(Object.values(cfg.roles[role].effortMap), ['medium', 'medium', 'medium'])
    for (const value of ['high', null]) {
      const effortMap = { easy: value, medium: value, hard: value }
      const saved = configure(cfg, { roles: { [role]: { effortMap } } })
      const mise = buildMiseSnapshot(initialState(saved))
      for (const route of Object.values(mise.routes[role])) {
        assert.equal(route.resolved, value)
        assert.equal(route.reason, value ? 'supported' : 'omitted')
      }
    }
  }
})

test('worker navigation uses bounded identifiers and honors the CLI focus result', async () => {
  const calls = []
  const query = async (args) => {
    calls.push(args)
    return {
      ok: true,
      result: {
        worker: {
          dispatchId: 'ctx_A-1',
          effects: [{ kind: 'terminal', sessionId: 'chat-1', surface: 'background' }],
          agentTerminalHandle: 'structworker_test',
          worktreeId: '/repo',
          private: 'ignored'
        },
        projection: { resource: { releaseState: 'released' } },
        dispatch: { processIncarnation: 'structured:other' },
        bot: 'Bot',
        chats: [
          { id: 'old', home: true, closed: true },
          { id: 'current', home: true, closed: false, lastSaid: 'private' }
        ],
        navigated: true
      }
    }
  }
  assert.deepEqual(await inspectWorkerHandle('ctx_A-1', query), {
    handles: ['orca_session_id:chat-1', 'orca_session_id:other', 'structworker_test'],
    surface: 'background',
    released: true,
    worktreeId: '/repo'
  })
  assert.equal(await loadBotHomeSession('Bot', query), 'current')
  assert.deepEqual(await switchTerminal('term_t1', query), { navigated: true })
  assert.deepEqual(calls, [
    ['orchestration', 'worker-show', '--dispatch', 'ctx_A-1', '--full', '--json'],
    ['bot', 'chats', '--bot', 'Bot', '--json'],
    ['terminal', 'switch', '--terminal', 'term_t1', '--json']
  ])
  for (const id of ['--json', 'abc', 'ctx_', 'ctx_1\n', 'ctx_X;id', 'ctx_' + '1'.repeat(300)])
    await assert.rejects(inspectWorkerHandle(id, query))
  for (const handle of [
    'term_',
    'structworker_',
    'structworker_;id',
    'orca_session_id:--all',
    'active',
    'term_a b'
  ])
    await assert.rejects(switchTerminal(handle, query))
  await assert.rejects(loadBotHomeSession('--all', query))
  assert.equal(calls.length, 3)
  await assert.rejects(inspectWorkerHandle('ctx_other', query))
  await assert.rejects(loadBotHomeSession('other', query))
  assert.deepEqual(
    await switchTerminal('orca_session_id:current', async () => ({ result: { navigated: 'true' } })),
    { navigated: false }
  )
  assert.deepEqual(
    await inspectWorkerHandle('ctx_x', async () => ({
      result: {
        dispatch: { processIncarnation: 'structured:chat_2' },
        worker: {
          dispatchId: 'ctx_x',
          effects: [{ kind: 'terminal', sessionId: '--bad' }],
          agentTerminalHandle: '--json',
          worktreeId: []
        }
      }
    })),
    { handles: ['orca_session_id:chat_2'], worktreeId: null, surface: null, released: false }
  )
})

function githubFixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'relaypod-github-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const github = {
  enabled: true,
  repo: 'Org_1/repo-2.3',
  events: ['issue_opened'],
  fromAuthor: 'a-2',
  automationId: null
}
test('GitHub intake validates persisted fields and cannot be changed by ordinary config patches', (t) => {
  const path = join(githubFixture(t), 'state.json')
  const state = initialState()
  const read = (value) => {
    state.config.githubIntake = value
    writeFileSync(path, JSON.stringify(state))
    return readState(path).config.githubIntake
  }
  assert.deepEqual(read(github), github)
  assert.throws(() => configure(state.config, { githubIntake: github }), /未知配置/)
  for (const patch of [
    { enabled: 'yes' },
    { repo: '' },
    { repo: 'a/b/c' },
    { repo: 'a/b from=me' },
    { repo: 'a/b;exit' },
    { repo: "a/b'" },
    { repo: 'a/b\n' },
    { repo: ['a/b'] },
    { enabled: false, repo: 'a/b$' },
    { events: [] },
    { events: ['issue_opened', 'issue_opened'] },
    { events: ['pr_opened --on'] },
    { events: 'pr_opened' },
    { fromAuthor: '-abc' },
    { fromAuthor: 'abc-' },
    { fromAuthor: 'a_b' },
    { fromAuthor: 'a'.repeat(40) },
    { fromAuthor: 'dev --on' },
    { fromAuthor: '@dev' },
    { fromAuthor: '' },
    { fromAuthor: undefined },
    { automationId: '--help' },
    { automationId: 'id\n' },
    { automationId: undefined },
    { automationId: 123 },
    { extra: '--prompt' }
  ])
    assert.throws(() => read({ ...github, ...patch }), /工单库/, JSON.stringify(patch))
  for (const bad of [null, [], false]) assert.throws(() => read(bad))
  for (const fromAuthor of [null, 'a', 'a'.repeat(39)]) validateGithubIntake({ ...github, fromAuthor })
  assert.equal(read({ ...github, enabled: false, repo: '', automationId: 'auto-1' }).repo, '')
})

test('GitHub remote parsing accepts only exact GitHub origin URLs and optional .git', () => {
  for (const prefix of ['git@github.com:', 'https://github.com/', 'ssh://git@github.com/'])
    for (const suffix of ['', '.git', '.git/'])
      assert.equal(githubRepoFromRemote(prefix + 'Org/repo.name' + suffix), 'Org/repo.name')
  for (const url of [
    'git@gitlab.com:a/b',
    'https://github.com.evil/a/b',
    'https://github.com/a/b/tree/master',
    'https://token@github.com/a/b.git',
    'ssh://git@github.com/a/b?x',
    'https://github.com/a/b --on'
  ])
    assert.equal(githubRepoFromRemote(url), null)
})

test('GitHub probes cache by Bot, deduplicate origin, verify ownership, isolate failures and ambiguity', async (t) => {
  const dir = githubFixture(t)
  const repos = ['z/z', 'a/a', 'z/z', 'not/git', 'remote/repo'].map((repo, i) => {
    const path = join(dir, String(i))
    mkdirSync(join(path, '.git'), { recursive: true })
    writeFileSync(
      join(path, '.git/config'),
      [
        '[remote "upstream"]',
        'url = https://github.com/ignore/me',
        '[remote "origin"]',
        '  url = "git@github.com:' + repo + '.git"',
        '[remote "other"]',
        'url = https://github.com/wrong/repo'
      ].join('\n')
    )
    return { path, kind: i === 3 ? 'folder' : 'git', hostId: i === 4 ? 'remote' : 'local' }
  })
  const name = 'Relaypod · GitHub 自动调度 (z/z)'
  const managed = { bot: { botId: 'A' }, id: 'managed', name, enabled: false }
  const automations = [
    { ...managed, id: 'foreign', bot: { botId: 'B' } },
    { ...managed, id: 'personal', name: 'user rule' },
    managed
  ]
  const calls = []
  let offline = false
  const { loadBotGithubStatus: load } = createGithubBridge(async (args, timeout) => {
    assert.ok(timeout > 0 && timeout <= 4500)
    calls.push(args)
    if (args[0] === 'repo' && offline) throw Error('timeout')
    return { result: { repos, connected: ['github'], automations } }
  }, undefined, async () => [])
  for (const bad of ['--bot', 'bad;echo', 'bad\nname', 'bad"']) await assert.rejects(load('A', bad))
  assert.equal(calls.length, 0)
  const status = await load('A', '调度 Bot', 'personal')
  assert.deepEqual(status, {
    connected: true,
    stale: false,
    accounts: ['z', 'a'],
    repoEntries: ['a', 'z'].map(owner => ({ owner, nameWithOwner: owner + '/' + owner, source: 'orca-repo' })),
    repoCandidates: ['a/a', 'z/z'],
    managedAutomation: { id: 'managed', name, enabled: false }
  })
  await load('A', '调度 Bot', 'personal')
  assert.deepEqual(calls, [
    ['automations', 'trigger-options', '--bot', '调度 Bot', '--json'],
    ['repo', 'list', '--json'],
    ['automations', 'list', '--json'],
    ['bot', 'connectors', '--json']
  ])
  offline = true
  const other = await load('B', 'Bot', 'managed')
  assert.equal(other.managedAutomation.id, 'foreign')
  assert.equal(other.stale, true)
  assert.equal(other.connected, true)
  assert.deepEqual(other.repoCandidates, [])
  automations.push({ ...managed, id: 'another' })
  assert.equal((await load('A', 'Bot', 'another')).managedAutomation.id, 'another')
  await assert.rejects(load('A', 'Bot', null, 'save'), /核验/)
})

test('only confirmed missing edits recreate or clear a managed automation', async () => {
  const calls = []
  let missing = false
  const { syncGithubAutomation: sync } = createGithubBridge(async (args) => {
    calls.push(args[1])
    if (args[1] === 'edit') throw missing ? new AutomationMissing() : Error('timeout')
    return { result: { automation: { id: 'new' } } }
  })
  const params = {
    botId: 'bot-a',
    botName: 'Bot',
    skillPath: '/bot/skills/relaypod-scheduler/SKILL.md',
    intake: { ...github, automationId: 'old' },
    managedAutomation: { id: 'old', name: 'Relaypod · GitHub 自动调度 (org/repo)', enabled: true }
  }
  await assert.rejects(sync({ ...params, managedAutomation: { id: 'old', name: 'personal' } }))
  await assert.rejects(sync({ ...params, intake: { ...params.intake, repo: 'org/repo --json' } }))
  await assert.rejects(sync(params))
  assert.deepEqual(calls, ['edit'])
  missing = true
  assert.equal((await sync(params)).id, 'new')
  assert.equal(await sync({ ...params, intake: { ...params.intake, enabled: false } }), null)
  assert.deepEqual(calls, ['edit', 'edit', 'create', 'edit'])
})

test('a pending GitHub edit holds the state lock and cannot duplicate its revision', async (t) => {
  const file = join(githubFixture(t), 'state.json')
  const gate = Promise.withResolvers()
  const write = updateStateAsync(file, 0, async (state) => {
    await gate.promise
    return { ...state, revision: 1, config: { ...state.config, githubIntake: github } }
  })
  assert.throws(() => updateState(file, 0, (s) => s), /正在写入/)
  await assert.rejects(
    updateStateAsync(file, 0, async (s) => s),
    /正在写入/
  )
  gate.resolve()
  await write
  await assert.rejects(
    updateStateAsync(file, 0, async (s) => s),
    /revision/
  )
  assert.deepEqual(readState(file).config.githubIntake, github)
})

test('each gate creates a specific decision with ordered, explained actions and the right evidence', () => {
  const manual = accepted(initialState())
  const risk = accepted(auto(), 'one', ['auth'])
  const circuit = broken()
  for (const [state, question, actions, label] of [
    [manual, '审查与验收已通过，是否批准放行交付？', ['approve', 'rework', 'cancel'], '批准放行'],
    [risk, '涉及高危变更，审查与验收已通过，是否批准放行？', ['approve', 'rework', 'cancel'], '批准放行'],
    [circuit, '连续 3 轮审查未通过已熔断，下一步如何处理？', ['rework', 'approve', 'cancel'], '打回重修']
  ]) {
    const { needsYouCard: card, candidateSha } = state.orders[0]
    assert.equal(card.question, question)
    assert.ok(card.context.includes(candidateSha))
    assert.deepEqual(
      card.options.map((o) => o.action),
      actions
    )
    assert.ok(card.options.every((o) => o.detail && o.label))
    assert.deepEqual(
      card.options.filter((o) => o.recommended).map((o) => o.label),
      [label]
    )
  }
  assert.match(risk.orders[0].needsYouCard.context, /auth[^]*审查通过[^]*验收通过/)
  assert.match(circuit.orders[0].needsYouCard.context, /重复故障/)
  const strict = changeConfig(accepted(auto()), defaultConfig())
  assert.deepEqual(strict.orders[0].needsYouCard, manual.orders[0].needsYouCard)
  const one = initialState(configure(defaultConfig(), { maxReviewRounds: 1 }))
  const rejected = reject(start(apply(one, 'add')), 1)
  assert.match(rejected.orders[0].needsYouCard.question, /连续 1 轮/)
})

test('a native Item binds once per pending decision and follows the owner record on resolution', () => {
  const state = accepted(accepted(initialState()), 'two')
  for (const item of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1, '1'])
    assert.throws(() => apply(state, 'link-item', { item }))
  const linked = apply(state, 'link-item', { item: 42 })
  assert.equal(state.orders[0].needsYouCard.orcaItemNumber, undefined)
  assert.equal(apply(linked, 'link-item', { item: 42 }), linked)
  assert.throws(() => apply(linked, 'link-item', { item: 43 }))
  assert.throws(() => apply(linked, 'link-item', { id: 'two', item: 42 }))
  for (const action of ['approve', 'rework', 'cancel']) {
    const result = apply(linked, 'resolve', { action, note: '原文', eventId: 'owner-42' })
    const o = result.orders[0]
    assert.equal(o.needsYouCard, undefined)
    assert.equal(o.history.at(-1).orcaItemNumber, 42)
    assert.equal(o.history.at(-1).summary, '原文')
    assert.equal(o.history.at(-1).action, action)
    assert.equal(apply(result, 'resolve', { action, eventId: 'owner-42' }), result)
    assert.throws(() => apply(result, 'link-item', { item: 42 }))
  }
})

test('merge windows use local calendar boundaries, merge timestamps and bounded history', () => {
  const now = new Date(2024, 2, 1, 23, 59, 59).getTime()
  const at = (days, hour = 0, minute = 0) => new Date(2024, 2, 1 - days, hour, minute).toISOString()
  const merged = (days, hour, minute) => ({ stage: 'merged', updatedAt: at(days, hour, minute) })
  const result = snapshotStats([
    merged(0), merged(0, 3, 59), merged(0, 4), merged(0, 20), merged(1, 23, 59),
    { ...merged(0), mergedAt: at(6), history: [{ stage: 'merged', at: at(0) }] },
    { ...merged(0), history: [{ stage: 'merged', at: at(15) }, { stage: 'merged', at: at(7) }] },
    merged(29), merged(30), merged(800), merged(-1),
    { ...merged(0), stage: 'building' }, { ...merged(0), cancelledAt: at(0) }
  ], now)
  const windows = result.mergeWindows
  const counts = key => windows[key].buckets.map(b => b.count)
  assert.deepEqual(counts('today'), [2, 1, 0, 0, 0, 1])
  assert.deepEqual(windows.today.buckets.map(b => b.label), ['00–04', '04–08', '08–12', '12–16', '16–20', '20–24'])
  assert.deepEqual(counts('7d'), [1, 0, 0, 0, 0, 1, 4])
  assert.deepEqual(counts('30d'), [1, ...Array(21).fill(0), 1, 1, 0, 0, 0, 0, 1, 4])
  assert.deepEqual(windows['30d'].buckets[28], { label: '2024-02-29', count: 1 })
  assert.equal(result.merged7d, 6)
  assert.deepEqual(result.daily[5], { date: '2024-02-29', count: 1 })
  assert.equal(windows.all.total, 10)
  assert.equal(counts('all').length, 12)
  assert.equal(counts('all')[0], 1)
  assert.equal(counts('all')[11], 9)
  for (const key of Object.keys(windows))
    assert.equal(windows[key].total, counts(key).reduce((a, b) => a + b))
  assert.deepEqual(JSON.parse(JSON.stringify(windows)), windows)
  assert.deepEqual(snapshotStats([], now).mergeWindows.all.buckets.map(b => b.count), Array(12).fill(0))
})

test('merge windows skip invalid timestamps and fall back to valid history or updates', () => {
  const now = new Date(2026, 11, 30, 12).getTime()
  const today = new Date(now).toISOString()
  const yesterday = new Date(2026, 11, 29, 12).toISOString()
  const invalid = ['invalid', new Date(0).toISOString(), new Date(-1).toISOString()]
  const orders = invalid.flatMap(at => {
    const order = { stage: 'merged', mergedAt: at, history: [{ stage: 'merged', at }] }
    return [
      { ...order, updatedAt: at },
      { ...order, updatedAt: today },
      { ...order, updatedAt: today, history: [{ stage: 'merged', at: yesterday }, ...order.history] }
    ]
  })
  const result = snapshotStats(orders, now)
  assert.equal(result.merged, 9)
  assert.equal(result.mergeWindows.today.total, 3)
  assert.equal(result.mergeWindows.all.total, 6)
  assert.deepEqual(result.mergeWindows.all.buckets.map(b => b.count), [...Array(11).fill(0), 6])
})

test('board navigation resolves local and published plugin keys without opening forks', async () => {
  for (const pluginKey of ['local.relaypod', 'jdbsh-AI.relaypod', 'jdbsh-ai.relaypod']) {
    const calls = []
    await revealBoard(async args => {
      calls.push(args)
      return { result: { plugins: [
        { pluginKey: 'other.relaypod', status: 'running' },
        { pluginKey, status: 'running' }
      ] } }
    })
    assert.deepEqual(calls, [
      ['plugin', 'list', '--json'],
      ['plugin', 'open', pluginKey, '--panel', 'factory-board', '--json']
    ])
  }
  for (const plugins of [
    [{ pluginKey: 'local.relaypod', status: 'disabled' }],
    ['local.relaypod', 'jdbsh-AI.relaypod'].map(pluginKey => ({ pluginKey, status: 'running' }))
  ]) {
    await assert.rejects(revealBoard(async () => ({ result: { plugins } })), /Relaypod/)
  }
})

test('reconciliation uses live dispatches and local paths without confusing prior receipts or remote work', async () => {
  const { reconcileDiagnostics, concurrency } = await import('../src/core/store.ts')
  const building = start(apply(auto(), 'add'), { dispatchId: 'ctx_dev', worktreeId: 'repo::/project/' })
  const original = structuredClone(building)
  const local = [{ id: 'alias', path: '/project', hostId: 'local' }]
  const active = [{ dispatchId: 'ctx_dev', state: 'working' }]
  assert.deepEqual(reconcileDiagnostics(building, active, local), [])
  assert.deepEqual(reconcileDiagnostics(building, null, null), [])
  assert.deepEqual(concurrency(building, [...active, ...active, { state: 'waiting' }]),
    { limit: 2, active: 2, available: 0 })
  for (const state of ['stopped', 'exited', 'failed']) {
    const dead = [{ dispatchId: 'ctx_dev', state }]
    assert.deepEqual(reconcileDiagnostics(building, dead, local), [{ orderId: 'one', kind: 'stale_dispatch' }])
  }
  assert.deepEqual(building, original)
  const remote = structuredClone(building)
  remote.orders[0].worktree = { hostId: 'ssh:other', path: '/project' }
  assert.deepEqual(reconcileDiagnostics(remote, active, []), [])
  const proof = apply(building, 'submit', { sha: '123abcd' })
  proof.orders[0].dispatchId = 'ctx_dev' // Legacy developer binding after submission.
  assert.deepEqual(reconcileDiagnostics(proof, [], local), [])
  const reviewing = apply(proof, 'bind', { dispatchId: 'ctx_review' })
  assert.equal(reconcileDiagnostics(reviewing, [], local)[0].kind, 'stale_dispatch')
  const pass = apply(reviewing, 'review', { dispatchId: 'ctx_review' })
  assert.deepEqual(reconcileDiagnostics(pass, [], local), [])
  const verifying = apply(pass, 'bind', { dispatchId: 'ctx_verify' })
  assert.equal(reconcileDiagnostics(verifying, [], local)[0].kind, 'stale_dispatch')
  const accepted = apply(verifying, 'accept', { dispatchId: 'ctx_verify' })
  assert.deepEqual(reconcileDiagnostics(accepted, [], local), [])
  assert.deepEqual(reconcileDiagnostics(accepted, [], []), [{ orderId: 'one', kind: 'missing_worktree' }])
  const held = apply(accepted, 'reconcile', { kind: 'missing_worktree', action: 'needs-you' })
  assert.deepEqual(held.mergeQueue, [])
  assert.equal(held.orders[0].approvedSha, undefined)
  assert.equal(apply(held, 'resolve', { action: 'approve' }).orders[0].retryPath, 'A')
  assert.equal(concurrency(accepted).active, 0)
  const reset = apply(verifying, 'reconcile', { kind: 'missing_worktree', action: 'planned' })
  assert.equal(reset.orders[0].reviewedSha, undefined)
  assert.equal(reset.orders[0].candidateSha, undefined)
  assert.deepEqual(reset.orders[0].reviews, verifying.orders[0].reviews)
  assert.deepEqual(reconcileDiagnostics(reset, [], []), [])
})

test('a planning blocker resumes planning only and a manual retry cannot renew a spent budget', () => {
  const planned = apply(initialState(), 'add')
  const hard = apply(planned, 'fail', { kind: 'hard_blocker', summary: 'No project' })
  assert.equal(hard.orders[0].stage, 'needs-you')
  const ready = apply(hard, 'resolve', { action: 'approve' })
  assert.equal(ready.orders[0].stage, 'planned')
  assert.deepEqual(ready.mergeQueue, [])
  const retry = state => apply(state, 'fail', { kind: 'transient_retryable', summary: 'stalled' })
  const first = retry(start(ready))
  const resumed = apply(retry(first), 'resolve', { action: 'approve' })
  assert.equal(resumed.orders[0].stage, 'building')
  const failed = retry(resumed).orders[0]
  assert.equal(failed.autoRetries, 1)
  assert.equal(failed.stage, 'needs-you')
  assert.equal(failed.history.at(-1).failureKind, 'transient_retryable')
})

test('worker-show supports structured pane and resource identifiers and rejects conflicting dispatches', async () => {
  const inspect = result => inspectWorkerHandle('ctx_a', async () => ({ ok: true, result }))
  const dispatch = { id: 'ctx_a', assigneePaneKey: 'structured-agent-session-session-1:pane-2',
    assigneeHandle: 'structworker_one' }
  const terminalResource = { endpointIncarnation: 'structured:session-2', terminalHandle: 'term_two' }
  assert.deepEqual((await inspect({ dispatch, terminalResource })).handles,
    ['orca_session_id:session-1', 'orca_session_id:session-2', 'structworker_one', 'term_two'])
  await assert.rejects(inspect({ worker: { dispatchId: 'ctx_b' }, dispatch }))
  await assert.rejects(inspect({ worker: { dispatchId: 'ctx_a' }, dispatch: { id: 'ctx_b' } }))
  for (const [response, navigated] of [
    [{ ok: true, result: { focus: { navigated: false }, navigated: true } }, false],
    [{ ok: true, result: { navigated: false } }, false],
    [{ ok: false, result: { focus: { navigated: true } } }, false],
    [{ ok: true, result: {} }, false],
    [{ ok: true, result: { focus: { navigated: null }, navigated: true } }, false],
    [{ ok: true, result: { focus: { navigated: true } } }, true]
  ]) assert.deepEqual(await switchTerminal('structworker_one', async () => response), { navigated })
})

test('connected GitHub scopes owners, merges sources and refreshes only on request or TTL expiry', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  let connected = true, fail = false
  const calls = []
  const cli = async args => {
    if (args[0] === 'bot') {
      assert.deepEqual(args, ['bot', 'connectors', '--json'])
      return { result: { bot: 'Alpha', workspaces: [
        { source: 'github', label: 'Studio' }, { source: 'github', label: '--bad' },
        { source: 'other', label: 'skip' }
      ] } }
    }
    if (args[0] === 'repo') return { result: { repos: [
      { gitUsername: 'team', gitRemoteIdentity: { canonicalKey: 'github.com/Team/Kit' } },
      { server: 'elsewhere', remoteUrl: 'https://github.com/skip/skip' }
    ] } }
    if (args[1] === 'trigger-options') return { result: { connected: connected ? ['github'] : [] } }
    return { result: { automations: [{
      bot: { botId: 'one' }, id: 'rule', name: 'Relaypod · GitHub 自动调度', enabled: true,
      on: [{ source: 'github', names: { ref: 'Bound/App' } }]
    }] } }
  }
  const gh = async owner => {
    calls.push(owner)
    if (fail) throw Error('private stderr')
    return [
      { nameWithOwner: 'team/kit', isPrivate: true }, { nameWithOwner: 'foreign/secret' },
      { nameWithOwner: 'studio/older', updatedAt: '2025-01-01' },
      { nameWithOwner: 'Studio/New', updatedAt: '2026-01-01', isPrivate: true, secret: 'private stderr' }
    ]
  }
  const { loadBotGithubStatus: load } = createGithubBridge(cli, undefined, gh)
  const status = await load('one', 'Alpha')
  assert.deepEqual(calls, ['Studio', 'Team', 'Bound'])
  assert.deepEqual(status.accounts, calls)
  assert.deepEqual(status.repoCandidates, ['Bound/App', 'Team/Kit', 'Studio/New', 'studio/older'])
  assert.deepEqual(status.repoEntries.map(r => r.source), ['managed', 'orca-repo', 'gh', 'gh'])
  assert.equal(status.repoEntries[1].isPrivate, true)
  assert.doesNotMatch(JSON.stringify(status), /foreign|stderr|skip/)
  t.mock.timers.tick(20000)
  await load('one', 'Alpha')
  await load('one', 'Alpha', 'rule', 'save')
  assert.equal(calls.length, 3)
  t.mock.timers.tick(121000)
  await load('one', 'Alpha')
  assert.equal(calls.length, 6)
  fail = true
  assert.deepEqual((await load('one', 'Alpha', null, 'refresh')).repoCandidates, ['Bound/App', 'Team/Kit'])
  assert.equal(calls.length, 9)
  connected = false
  assert.deepEqual((await load('one', 'Alpha', null, 'refresh')).repoCandidates, [])
  assert.equal(calls.length, 9)
})

test('connector identity mismatch is ignored, unscoped gh is local only and paired owners stay isolated', async () => {
  const calls = []
  const gh = async owner => { calls.push(owner); return [{ nameWithOwner: (owner ?? 'Local') + '/more' }] }
  const data = { connected: ['github'], repos: [], automations: [], bot: 'Other',
    workspaces: [{ source: 'github', label: 'Unrelated' }] }
  const cli = async () => ({ result: data })
  const local = createGithubBridge(cli, undefined, gh)
  assert.deepEqual((await local.loadBotGithubStatus('one', 'Alpha')).accounts, ['Local'])
  const remote = createGithubBridge(cli, { id: 'one', environment: 'Paired' }, gh)
  assert.deepEqual((await remote.loadBotGithubStatus('one', 'Alpha')).repoCandidates, [])
  data.repos = [{ gitRemoteIdentity: { canonicalKey: 'github.com/Team/Box' }, gitUsername: 'Builder' }]
  const status = await remote.loadBotGithubStatus('one', 'Alpha', null, 'refresh')
  assert.deepEqual(calls, [undefined, 'Team', 'Builder'])
  assert.deepEqual(status.repoCandidates, ['Team/Box', 'Builder/more', 'Team/more'])
})

test('gh executable receives only read-only argv, and missing CLI keeps the registered repository', async t => {
  const bin = githubFixture(t)
  const path = process.env.PATH
  t.after(() => { process.env.PATH = path })
  process.env.PATH = bin
  const cli = async () => ({ result: {
    connected: ['github'], repos: [{ gitRemoteIdentity: { remoteUrl: 'https://github.com/Studio/Kit.git' } }],
    automations: []
  } })
  const { loadBotGithubStatus: load } = createGithubBridge(cli, { id: 'one', environment: 'Paired' })
  assert.deepEqual((await load('one', 'Alpha')).repoCandidates, ['Studio/Kit'])
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
[ "$#" = 7 ] && [ "$*" = "repo list Studio --limit 100 --json nameWithOwner,isPrivate,updatedAt" ] || exit 1
echo '[{"nameWithOwner":"Studio/hidden","isPrivate":true,"description":"omit"}]'
`, { mode: 0o700 })
  const result = await load('one', 'Alpha', null, 'refresh')
  assert.deepEqual(result.repoCandidates, ['Studio/Kit', 'Studio/hidden'])
  assert.equal(result.repoEntries[1].isPrivate, true)
  assert.doesNotMatch(JSON.stringify(result), /omit/)
})

test('distinct Bot catalogs stay scoped and exclude usernames from non-GitHub remotes', async () => {
  const owners = []
  const cli = async () => ({ result: { connected: ['github'], automations: [], repos: [
    { gitUsername: 'skip', gitRemoteIdentity: { canonicalKey: 'git.example/skip/repo' } },
    { gitUsername: 'one' }, { gitUsername: 'two' }, { gitUsername: 'three' }, { gitUsername: 'four' }
  ] } })
  const { loadBotGithubStatus: load } = createGithubBridge(cli, undefined, async owner => {
    owners.push(owner)
    return [{ nameWithOwner: owner + '/repo' }]
  })
  await Promise.all([load('a', 'A'), load('a', 'A')])
  await load('b', 'B')
  await load('a', 'A')
  assert.deepEqual(owners, ['one', 'two', 'three', 'one', 'two', 'three'])
})

test('Orca nonzero exit retains only a safe diagnostic code, never stdout, stderr or an untrusted code', async t => {
  const cli = join(githubFixture(t), 'fixture')
  const previous = process.env.ORCA_CLI_COMMAND
  t.after(() => {
    if (previous === undefined) delete process.env.ORCA_CLI_COMMAND
    else process.env.ORCA_CLI_COMMAND = previous
  })
  process.env.ORCA_CLI_COMMAND = cli
  for (const code of ['invalid_argument', 'not_found', 'sensitive']) {
    writeFileSync(cli, `#!/bin/sh
echo '{"ok":false,"error":{"code":"${code}","message":"private"}}'
echo sensitive >&2
exit 2
`, { mode: 0o700 })
    await assert.rejects(queryLocalCli(['fixture', '--json']), error => {
      assert.equal(error.code, code === 'sensitive' ? undefined : code)
      assert.doesNotMatch(error.message + JSON.stringify(error), /sensitive|private/)
      return true
    })
  }
})

test('answer POST sends only the five allowlisted fields and refuses redirects', async t => {
  const command = { source: 'relaypod', intent: 'answer', itemNumber: 37,
    questionEventId: 'e37', note: '[item:#37 event:e37] | Q1 1. "Web"' }
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.deepEqual(JSON.parse(options.body), command)
    return new Response(null, { status: 202 })
  })
  assert.equal((await trigger('https://example.test/hook', { ...command, extra: true })).status, 202)
})

test('local Item collection follows safe cursors within one budget and discards a stale page', async () => {
  const calls = []
  let stale = false
  const load = createBotRuntimeLoader(async (args, timeout) => {
    if (args[1] === 'work') return { ok: true, result: { items: [] } }
    calls.push(args)
    assert.ok(timeout <= 2500 && timeout > 0)
    const next = args.includes('--cursor')
    return { ok: true, result: { botId: 'id', botName: 'Example', stale: next && stale,
      nextCursor: next ? null : 'next',
      items: next ? [{ number: 51, title: 'Open', status: 'needs_you',
        question: { eventId: 'e51', gist: 'Explain' } }] : [] } }
  })
  const first = await load('Example', 'id')
  assert.equal(first.items[0].nativeQuestion.eventId, 'e51')
  assert.deepEqual(calls[1], ['bot', 'item', 'list', '--bot', 'id', '--all', '--cursor', 'next', '--json'])
  stale = true
  const second = await load('Example', 'id', true)
  assert.equal(second.stale, true)
  assert.deepEqual(second.items, [])
})

test('terminal reconciliation releases slots without granting a delivery approval', async () => {
  const { concurrency, runningWorkers } = await import('../src/core/store.ts')
  const one = start(apply(auto(), 'add'), { dispatchId: 'ctx_old' })
  const full = start(apply(one, 'add', { id: 'two' }), { id: 'two', dispatchId: 'ctx_other', worktreeId: 'other' })
  assert.equal(concurrency(full).active, 2)
  assert.equal(runningWorkers([]), 0)
  assert.equal(runningWorkers([{ kind: 'bot-chat', state: 'working' }, { kind: 'worker', state: 'waiting' },
    { kind: 'worker', state: 'working' }]), 1)
  for (const action of ['complete', 'cancel']) {
    const result = apply(full, 'reconcile', { action, kind: 'stale_dispatch' })
    assert.equal(concurrency(result).available, 1)
    assert.equal(result.orders[0].stage, action === 'complete' ? 'merged' : 'canceled')
    assert.equal(result.orders[0].history.at(-1).dispatchId, 'ctx_old')
    assert.equal(stats(result.orders).merged, Number(action === 'complete'))
    const archived = apply(accepted(auto()), 'reconcile', { action, kind: 'missing_worktree' })
    assert.deepEqual(archived.mergeQueue, [])
    assert.equal(archived.orders[0].approvedSha, undefined)
    assert.throws(() => start(result))
  }
})

test('local Items project once by number, preserving ledger ownership and dated delivery', async () => {
  const { projectLocalQuestions } = await import('../src/remote-ledger.ts')
  const ledger = apply(auto(), 'add')
  ledger.orders[0].orcaItemNumber = 5
  const before = structuredClone(ledger)
  const load = createBotRuntimeLoader(async args => {
    if (args[1] === 'item') assert.ok(args.includes('--all'))
    const items = ['in_progress', 'waiting', 'done', 'done', 'done'].map((status, i) =>
      ({ number: [1, 2, 3, 3, 5][i], status, title: 'Item', completedAt: '2026-12-30T12:00:00Z' }))
    return { ok: true, result: { botId: 'test', items: args[1] === 'item' ? items : [] } }
  })
  const view = projectLocalQuestions(ledger, (await load('Example', 'test')).items)
  assert.deepEqual(stats(view.orders), { running: 2, planned: 1, needsYou: 0, merged: 1 })
  assert.equal(snapshotStats(view.orders, Date.parse('2026-12-31')).merged7d, 1)
  assert.deepEqual(ledger, before)
})

test('activity probes are bounded, nonblocking, scoped and cached for 20 seconds', async t => {
  const { workerActivity } = await import('../src/bridge.ts')
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  const probe = workerActivity()
  const pending = Promise.withResolvers()
  let calls = 0
  const query = async (args, timeout) => {
    calls++
    assert.ok(timeout <= 2500)
    await pending.promise
    return { result: { worker: { dispatchId: args[3], lastActivityAt: Date.now(), progressNote: 'First' } } }
  }
  const get = (id, scope = 'a') => probe(scope, 'ctx_' + id, query)
  for (let n = 0; n < 8; n++) assert.equal(get(n), undefined)
  assert.equal(calls, 4)
  pending.resolve()
  await new Promise(setImmediate)
  assert.equal(get(0).progressNote, 'First')
  assert.equal(get(0, 'b'), undefined)
  assert.equal(calls, 5)
  t.mock.timers.tick(20001)
  assert.equal(get(0), undefined)
  assert.equal(calls, 6)
})

test('merged PR reader validates the repo, uses restricted gh argv, and returns timestamps only', async t => {
  const { listMergedPrTimes } = await import('../src/bridge.ts')
  const bin = githubFixture(t)
  const path = process.env.PATH
  t.after(() => { process.env.PATH = path })
  process.env.PATH = bin
  for (const bad of ['--org/repo', 'a/..', 'a/.', 'user/repo;ls', 'org/repo/other'])
    await assert.rejects(listMergedPrTimes(bad), /owner\/repo/)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh
[ "$GH_HOST" = github.com ] && [ "$GH_PROMPT_DISABLED" = 1 ] || exit 1
[ "$*" = "pr list --repo org/repo --state merged --limit 100 --json number,mergedAt,title" ] || exit 1
echo '[{"number":1,"mergedAt":"2026-12-31T00:00:00Z","title":"private"}]'
`, { mode: 0o700 })
  assert.deepEqual(await listMergedPrTimes('org/repo'), [Date.parse('2026-12-31')])
})

test('a later ledger history entry does not resurrect a linked Done Item', async () => {
  const { projectLocalQuestions } = await import('../src/remote-ledger.ts')
  const ledger = apply(accepted(auto()), 'merge', { headSha: 'abcdef0' })
  ledger.orders[0].history[1].orcaItemNumber = 71
  const done = { status: 'done', number: 71, title: 'Already delivered', dispatchIds: [] }
  assert.deepEqual(projectLocalQuestions(ledger, [done]), ledger)
})

test('failed gh owners back off for ten minutes and unsupported connectors are not retried', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: 1700000000000 })
  let connectors = 0, owners = 0
  const bridge = createGithubBridge(async args => {
    if (args[1] === 'connectors') { connectors++; throw Error('unsupported') }
    return { result: { connected: ['github'], automations: [], repos: [{ gitUsername: 'Missing' }] } }
  }, undefined, async () => { owners++; throw Error('offline') })
  const refresh = () => bridge.loadBotGithubStatus('one', 'Alpha', null, 'refresh')
  await refresh()
  t.mock.timers.tick(599999)
  await refresh()
  assert.equal(owners, 1)
  t.mock.timers.tick(1)
  await refresh()
  assert.equal(owners, 2)
  assert.equal(connectors, 1)
})

test('snapshot SWR coalesces, pushes content and health transitions and loses to a later refresh', async t => {
  let now = 100, pushes = 0
  t.mock.method(Date, 'now', () => now)
  const flights = []
  const read = cached(() => {
    const flight = Promise.withResolvers()
    flights.push(flight)
    return flight.promise
  }, [], 100)
  const snapshot = () => read(false, () => pushes++)
  const flush = () => new Promise(setImmediate)
  const cold = snapshot()
  await flush()
  flights[0].resolve([1])
  assert.deepEqual(await cold, { value: [1], stale: false })
  for (const [result, count] of [[[1], 0], [[2], 1], [null, 2], [null, 2], [[2], 3]]) {
    now += 101
    const before = flights.length
    const [a, b] = await Promise.all([snapshot(), snapshot()])
    assert.deepEqual(a, b)
    assert.equal(a.revalidating, true)
    assert.equal(flights.length, before + 1)
    if (result) flights.at(-1).resolve(result)
    else flights.at(-1).reject(Error('offline'))
    await flush()
    assert.equal(pushes, count)
    assert.deepEqual(await snapshot(), { value: result ?? [2], stale: !result })
  }
  now += 101
  assert.equal((await snapshot()).revalidating, true)
  const poll = flights.at(-1)
  const joined = read()
  const fresh = read(true)
  await flush()
  assert.notEqual(poll, flights.at(-1))
  flights.at(-1).resolve([3])
  assert.deepEqual((await fresh).value, [3])
  poll.resolve([0])
  assert.deepEqual((await joined).value, [3])
  await flush()
  assert.deepEqual((await snapshot()).value, [3])
  assert.equal(pushes, 3)
})

test('local SWR keeps the last good Items during independent worker and Item outages', async t => {
  let now = 100, offline = '', pushes = 0
  t.mock.method(Date, 'now', () => now)
  const load = createBotRuntimeLoader(async ([, kind]) => {
    if (kind === offline) throw Error('timeout')
    return { ok: true, result: { botId: 'fixture', items: kind === 'item'
      ? [{ number: 1, title: 'task', status: 'planned' }] : [{ id: 'w', title: 'worker', state: 'working' }] } }
  })
  const snapshot = () => load('Example', 'fixture', false, () => pushes++)
  const first = await snapshot()
  assert.equal(first.items.length, 1)
  assert.equal(first.workers.length, 1)
  for (offline of ['item', 'work', '']) {
    now += 5000
    assert.equal((await snapshot()).revalidating, true)
    await new Promise(setImmediate)
    assert.deepEqual(await snapshot(), { ...first, stale: !!offline })
  }
  assert.equal(pushes, 4)
})
