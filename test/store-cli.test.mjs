import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readdirSync, readFileSync, writeFileSync, statSync, renameSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync, execFile } from 'node:child_process'
import { readState, updateState } from '../src/core/store.ts'
import { transition } from '../src/core/state-machine.ts'

const directory = (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'relaypod-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return join(dir, 'orders.json')
}
const add = (state) =>
  transition(state, { type: 'add', at: new Date().toISOString(), eventId: 'e1', id: 'one', title: '测试' })

test('atomic store persists events, refuses stale revision, and leaves old data on failure', (t) => {
  const file = directory(t)
  assert.equal(readState(file).revision, 0)
  updateState(file, 0, add)
  const before = readFileSync(file, 'utf8')
  const ino = statSync(file).ino
  assert.deepEqual(readState(file).processedEventIds, ['e1'])
  assert.throws(() => updateState(file, 0, add), /revision/)
  assert.throws(
    () =>
      updateState(file, 1, () => {
        throw Error('aborted')
      }),
    /aborted/
  )
  updateState(file, 1, add)
  assert.equal(statSync(file).ino, ino)
  assert.equal(readFileSync(file, 'utf8'), before)
  updateState(file, 1, (s) => transition(s, { id: 'one', type: 'start', at: new Date().toISOString() }))
  assert.notEqual(statSync(file).ino, ino)
  assert.deepEqual(readdirSync(join(file, '..')), ['orders.json'])
})
test('existing lock and corrupt documents never get overwritten', (t) => {
  const file = directory(t)
  writeFileSync(file + '.lock', 'busy')
  assert.throws(() => updateState(file, 0, add), /写入/)
  assert.equal(readFileSync(file + '.lock', 'utf8'), 'busy')
  writeFileSync(file, '{"name":"user data"}')
  assert.throws(() => readState(file), /无法读取/)
  assert.equal(readFileSync(file, 'utf8'), '{"name":"user data"}')
})

test('store rejects invalid review metadata and empty history, allowing absent or null retry hints', (t) => {
  const file = directory(t)
  const state = add(readState(file))
  const save = (fields) => {
    writeFileSync(file, JSON.stringify({ ...state, orders: [{ ...state.orders[0], ...fields }] }))
    return readState(file).orders[0]
  }
  for (const invalid of [
    { consecutiveRejects: -1 },
    { consecutiveRejects: 1.25 },
    { consecutiveRejects: '2' },
    { consecutiveRejects: undefined },
    { retryPath: 'C' },
    { retryPath: '' },
    { suggestedDifficulty: 'extreme' },
    { suggestedDifficulty: false },
    { history: [] },
    { history: {} }
  ])
    assert.throws(() => save(invalid), /无法读取工单库/)
  assert.equal(save({}).consecutiveRejects, 0)
  for (const [retryPath, suggestedDifficulty] of [
    [null, null],
    ['A', 'easy'],
    ['B', 'hard']
  ]) {
    const order = save({ retryPath, suggestedDifficulty })
    assert.equal(order.retryPath, retryPath)
    assert.equal(order.suggestedDifficulty, suggestedDifficulty)
  }
})

const ctl = 'src/cli/factory-ctl.mjs'
const env = (file) => ({ ...process.env, RELAYPOD_STATE_FILE: file })
test('Relaypod CLI identifies itself and resolves new, legacy and default state locations in order', (t) => {
  const file = directory(t)
  const home = join(file, '..')
  const legacy = join(home, 'legacy.json')
  const run = (args, current = '', old = '') => {
    const result = spawnSync(process.execPath, [ctl, ...args, '--json'], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RELAYPOD_STATE_FILE: current,
        ORCA_FACTORY_STATE_FILE: old
      }
    })
    assert.equal(result.status, 0, result.stdout + result.stderr)
    const output = JSON.parse(result.stdout)
    assert.equal(output.product, 'Relaypod')
    return output
  }
  const help = run(['--help'], 'invalid').usage
  assert.match(help.join(' '), /--full/)
  assert.match(help.join(' '), /RELAYPOD_STATE_FILE/)
  assert.match(
    help.find((line) => line.startsWith('order adopt ')),
    /--name <name>.*--high-risk/
  )
  assert.equal(run(['status'], file, legacy).stateFile, file)
  assert.equal(run(['status'], '', legacy).stateFile, legacy)
  assert.equal(run(['status']).stateFile, join(home, '.relaypod', 'state.json'))
  assert.deepEqual(readdirSync(home), [])
})

function client(file) {
  return (...args) => {
    const error = args[0] === 'error'
    if (error) args.shift()
    const p = spawnSync(process.execPath, [ctl, ...args, '--json'], { env: env(file), encoding: 'utf8' })
    assert.equal(p.status, error ? 1 : 0, [args, p.stderr, p.stdout].join('\n'))
    return JSON.parse(p.stdout)
  }
}
function assertSummary(order, historyCount, reviewCount) {
  assert.ok(!('history' in order) && !('reviews' in order))
  assert.equal(order.historyCount, historyCount)
  assert.equal(order.reviewCount, reviewCount)
  assert.equal(order.lastAction.stage, order.stage)
  assert.equal(Boolean(order.lastReview), reviewCount > 0)
}

test('CLI shares one JSON store across processes and covers automatic delivery from init to merge', (t) => {
  const cmd = client(directory(t))
  assert.equal(cmd('init').revision, 0)
  assert.equal(cmd('config', 'show').config.maxReviewRounds, 3)
  assert.equal(
    cmd('config', 'set', '--mode', 'auto', '--merge-policy', 'auto-merge-after-review').config.mode,
    'auto'
  )
  cmd('config', 'set', '--role', 'developer', '--hard', 'high')
  const order = ['order', 'add', '--title', 'CLI 验收', '--difficulty', 'hard', '--event-id', 'add-1']
  const added = cmd(...order)
  assertSummary(added.order, 1, 0)
  assert.equal(added.duplicate, false)
  const { id } = added.order
  assert.equal(cmd(...order).order.id, id)
  assert.equal(cmd('order', 'list').orders.length, 1)
  const started = cmd(
    'stage',
    'start',
    id,
    '--role',
    'developer',
    '--difficulty',
    'hard',
    '--dispatch',
    'd1',
    '--worktree',
    'w1'
  )
  assertSummary(started.order, 2, 0)
  assert.equal(started.order.resolvedEffort, 'high')
  assertSummary(cmd('stage', 'submit', id, '--sha', '123abcdef').order, 3, 0)
  assert.equal(
    cmd('stage', 'review', id, '--summary', '无问题', '--verdict', 'pass').order.reviewedSha,
    '123abcdef'
  )
  assertSummary(cmd('stage', 'accept', id, '--summary', '验收通过', '--verdict', 'pass').order, 5, 2)
  assert.equal(cmd('mise').mergeQueue[0].approvedSha, '123abcdef')
  cmd('error', 'stage', 'merge', id, '--sha', 'abcdeff')
  const merged = cmd('stage', 'merge', id, '--sha', '123abcdef')
  assertSummary(merged.order, 6, 2)
  assert.deepEqual(cmd('order', 'list').orders, [merged.order])
  const detail = cmd('order', 'show', id).order
  assert.equal(detail.stage, 'merged')
  assert.equal(detail.history.length, 6)
  assert.equal(detail.reviews.length, 2)
  assert.deepEqual(merged.order.lastAction, detail.history.at(-1))
  assert.deepEqual(merged.order.lastReview, detail.reviews.at(-1))
  const next = cmd('order', 'add', '--title', '下一单', '--full')
  assert.equal(next.duplicate, false)
  assert.equal(next.order.history.length, 1)
  assert.deepEqual(next.order.reviews, [])
  assert.deepEqual(cmd('order', 'list', '--full').orders, [detail, next.order])
  assert.equal(cmd('status').stats.merged, 1)
  assert.equal(cmd('init').stats.merged, 1)
})
test('CLI supports circuit resolution, high-risk flag and idempotent reject receipts', (t) => {
  const cmd = client(directory(t))
  cmd('config', 'set', 'maxReviewRounds', '1')
  const { id } = cmd('order', 'add', '--title', '需要复核', '--high-risk').order
  assert.equal(cmd('order', 'show', id).order.highRisk, true)
  cmd('stage', 'start', id, '--role', 'developer', '--difficulty', 'medium')
  const reject = [
    'stage',
    'review',
    id,
    '--verdict',
    'reject',
    '--sha',
    'abcdef1',
    '--summary',
    '问题',
    '--feedback',
    '一',
    '--feedback',
    '二',
    '--event-id',
    'r1'
  ]
  const broken = cmd(...reject)
  assert.equal(broken.order.circuitBroken, true)
  assertSummary(broken.order, 4, 1)
  assert.deepEqual(broken.order.lastReview.feedback, ['一', '二'])
  const replay = cmd(...reject, '--full')
  assert.equal(replay.duplicate, true)
  assert.equal(replay.revision, broken.revision)
  assert.deepEqual(replay.order.reviews[0].feedback, ['一', '二'])
  assert.deepEqual(replay.order, cmd('order', 'show', id).order)
  cmd('error', 'stage', 'start', id, '--role', 'developer', '--difficulty', 'medium')
  assertSummary(cmd('stage', 'resolve', id, '--action', 'rework', '--note', '人工指定说明').order, 5, 1)
  assert.equal(cmd('mise').orders[0].lastAction.summary, '人工指定说明')
  assert.match(cmd('error', 'config', 'set', '--mode', 'auto', '--revision', '0').error.message, /revision/)
})
test('competing CLI writers at the same revision cannot overwrite each other', async (t) => {
  const file = directory(t)
  const results = await Promise.all(
    ['first', 'second', 'third'].map(
      (title) =>
        new Promise((resolve) => {
          execFile(
            process.execPath,
            [ctl, 'order', 'add', '--title', title, '--revision', '0', '--json'],
            { env: env(file) },
            (err, stdout) => resolve({ err, output: JSON.parse(stdout) })
          )
        })
    )
  )
  assert.equal(results.filter((result) => !result.err).length, 1)
  assert.equal(readState(file).orders.length, 1)
  for (const result of results.filter((r) => r.err))
    assert.match(result.output.error.message, /revision|写入/)
})

test('CLI isolates Bot stores, checks IDs before overrides and resolves env > --state > --bot', (t) => {
  const file = directory(t)
  const home = join(file, '..')
  const run = (args, env = {}, status = 0) => {
    const result = spawnSync(process.execPath, [ctl, ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        RELAYPOD_STATE_FILE: '',
        ORCA_FACTORY_STATE_FILE: '',
        ...env
      }
    })
    assert.equal(result.status, status, result.stderr + result.stdout)
    return JSON.parse(result.stdout)
  }
  for (const id of [
    '..',
    '../outside',
    'a..b',
    '/tmp/path',
    'foo\\bar',
    'a/b',
    '.hidden',
    '%2e%2e',
    ' ',
    'a'.repeat(129)
  ]) {
    assert.match(run(['init', '--bot', id], { RELAYPOD_STATE_FILE: file }, 1).error.message, /Bot ID/)
  }
  assert.deepEqual(readdirSync(home), [])
  const args = ['status', '--bot', 'bot_A-1']
  assert.equal(run(args).stateFile, join(home, '.relaypod', 'bots', 'bot_A-1.json'))
  const explicit = [...args, '--state', file]
  assert.equal(run(explicit).stateFile, file)
  const legacy = join(home, 'legacy.json')
  assert.equal(run(explicit, { ORCA_FACTORY_STATE_FILE: legacy }).stateFile, legacy)
  assert.equal(run(explicit, { ORCA_FACTORY_STATE_FILE: legacy, RELAYPOD_STATE_FILE: file }).stateFile, file)
  run(['order', 'add', '--title', '独立', '--bot', 'bot_A-1'])
  assert.equal(run(args).stats.planned, 1)
  assert.equal(run(['status', '--bot', 'bot_B']).stats.planned, 0)
})

test('order adopt preserves branch, id, host and path, checks duplicates and read-only binding', (t) => {
  const file = directory(t)
  const cmd = client(file)
  const args = [
    'order',
    'adopt',
    '--workspace-id',
    'repo::/a b',
    '--title',
    '已有任务',
    '--branch',
    'feat/a',
    '--path',
    '/a b',
    '--host',
    'ssh:mac',
    '--difficulty',
    'hard'
  ]
  const { order } = cmd(...args, '--event-id', 'adopt')
  assert.equal(cmd(...args, '--event-id', 'adopt').duplicate, true)
  assertSummary(order, 1, 0)
  assert.equal(order.difficulty, 'hard')
  assert.deepEqual(order.worktree, {
    workspaceId: 'repo::/a b',
    branch: 'feat/a',
    path: '/a b',
    hostId: 'ssh:mac',
    adopted: true
  })
  assert.match(cmd('error', ...args).error.message, /纳管/)
  const state = readState(file)
  state.config.attachedBot = { botId: 'test', name: '调度', mode: 'observe' }
  writeFileSync(file, JSON.stringify(state))
  assert.equal(cmd('mise').orders.length, 1)
  assert.match(cmd('error', 'config', 'set', '--mode', 'auto').error.message, /只读/)
  assert.match(cmd('error', 'status', '--bot', 'other').error.message, /其他 Bot/)
  assert.equal(readState(file).revision, 1)
  for (const patch of [{ botId: '../x' }, { mode: 'bad' }, { chatId: 42 }]) {
    writeFileSync(
      file,
      JSON.stringify({
        ...state,
        config: { ...state.config, attachedBot: { ...state.config.attachedBot, ...patch } }
      })
    )
    assert.throws(() => readState(file), /无法读取/)
  }
})

function pending(file) {
  const meta = { id: 'one', at: '2026-12-30T01:00:00Z' }
  const state = transition(add(readState(file)), { ...meta, type: 'start' })
  const pass = { ...meta, verdict: 'pass', sha: '0123456789abcdef', summary: "核验通过 ' $() <反馈>" }
  const reviewed = transition(state, { ...pass, type: 'review' })
  return transition(reviewed, { ...pass, type: 'accept' })
}

test('legacy cards materialize read-only and CLI emits shell-free native Item arguments', (t) => {
  const file = directory(t)
  const state = pending(file)
  const cmd = client(file)
  const card = state.orders[0].needsYouCard
  delete state.orders[0].needsYouCard
  const original = JSON.stringify(state)
  writeFileSync(file, original)
  const preview = cmd('stage', 'needs-you-cmd', 'one')
  assert.equal(preview.comment, card.context)
  assert.match(preview.comment, /SHA 0123456789\n/)
  assert.equal(preview.ask, card.question)
  assert.equal(preview.recommended, 1)
  assert.deepEqual(
    preview.options,
    card.options.map((o) => o.label + ' | ' + o.detail)
  )
  assert.deepEqual(preview.argv, [
    'bot',
    'item',
    'set',
    '<n>',
    '--status',
    'needs-you',
    '--comment',
    card.context,
    '--ask',
    card.question,
    ...preview.options.flatMap((text) => ['--option', text]),
    '--recommended',
    '1'
  ])
  assert.equal(cmd('stage', 'needs-you-cmd', 'one', '--item', '42').argv[3], '42')
  for (const item of ['0', '1.2', '1e2', '9007199254740992', 'bad'])
    cmd('error', 'stage', 'link-item', 'one', '--item', item)
  assert.equal(readFileSync(file, 'utf8'), original)
  const link = ['stage', 'link-item', 'one', '--item', '42']
  const linked = cmd(...link, '--revision', String(preview.revision))
  assert.equal(linked.order.needsYouCard.orcaItemNumber, 42)
  assert.equal(cmd(...link).duplicate, true)
  assert.equal(cmd('stage', 'needs-you-cmd', 'one').argv[3], '42')
  cmd('error', 'stage', 'needs-you-cmd', 'one', '--item', '41')
  const resolve = [
    'stage',
    'resolve',
    'one',
    '--action',
    'approve',
    '--note',
    '同意',
    '--event-id',
    'owner42'
  ]
  cmd('error', ...resolve, '--revision', String(preview.revision))
  const resolved = cmd(...resolve)
  assert.equal(resolved.order.lastAction.orcaItemNumber, 42)
  assert.equal(resolved.order.lastAction.summary, '同意')
  assert.equal(resolved.order.needsYouCard, undefined)
  assert.equal(cmd(...resolve).duplicate, true)
  cmd('error', 'stage', 'needs-you-cmd', 'one')
  cmd('error', ...link)
})

test('store rejects malformed cards, duplicate choices and ambiguous native arguments', (t) => {
  const file = directory(t)
  const state = pending(file)
  const order = state.orders[0]
  const card = order.needsYouCard
  const [first, second, last] = card.options
  const save = (value) => {
    order.needsYouCard = value
    writeFileSync(file, JSON.stringify(state))
    return readState(file)
  }
  for (const patch of [
    { context: 123 },
    { context: 'a'.repeat(2001) },
    { context: 'a\0b' },
    { question: ' ' },
    { question: 'a\nb' },
    { question: 'a'.repeat(141) },
    { options: null },
    { options: [] },
    { options: [first, second, second] },
    { options: [first, { ...second, recommended: true }, last] },
    ...[0, -1, '2', 1.25, 2 ** 53].map((orcaItemNumber) => ({ orcaItemNumber })),
    ...[
      { action: 'merge' },
      { label: second.label },
      { label: 'a | b' },
      { label: 'a'.repeat(81) },
      { detail: false },
      { detail: 'a'.repeat(201) },
      { recommended: 1 },
      { extra: true }
    ].map((value) => ({ options: [{ ...first, ...value }, second, last] }))
  ])
    assert.throws(() => save({ ...card, ...patch }), /无法读取/)
  assert.throws(() => save(null))
  save({ ...card, orcaItemNumber: null, options: [second, first, { ...last, detail: null }] })
  const preview = client(file)('stage', 'needs-you-cmd', 'one')
  assert.deepEqual(preview.argv.slice(-4), ['--option', last.label, '--recommended', '2'])
})

test('v1 defaults load without rewriting legacy bytes and limits reject unsafe values', (t) => {
  const file = directory(t)
  const old = add(readState(file))
  delete old.config.maxAutoRetries
  delete old.config.maxConcurrency
  const bytes = JSON.stringify(old)
  writeFileSync(file, bytes)
  const cmd = client(file)
  assert.deepEqual(cmd('mise').concurrency, { limit: 2, active: 0, available: 2 })
  assert.equal(cmd('config', 'show').config.maxAutoRetries, 1)
  assert.equal(readFileSync(file, 'utf8'), bytes)
  for (const [key, flag, invalid] of [
    ['maxConcurrency', '--max-concurrency', [0, 7, 1.5, '2', null]],
    ['maxAutoRetries', '--max-auto-retries', [-1, 4, 1.5, '1', null]]
  ]) {
    for (const value of invalid) {
      writeFileSync(file, JSON.stringify({ ...old, config: { ...old.config, [key]: value } }))
      assert.throws(() => readState(file))
    }
    writeFileSync(file, bytes)
    for (const value of ['', ' ', '1.5', '7', '1e0']) cmd('error', 'config', 'set', flag, value)
  }
  assert.equal(cmd('config', 'set', '--max-concurrency', '6', '--max-auto-retries', '3').config.maxConcurrency, 6)
  assert.equal(cmd('mise').config.maxAutoRetries, 3)
})

test('CLI retry receipts are idempotent, bounded per phase and independent of review rounds', t => {
  const cmd = client(directory(t))
  cmd('config', 'set', '--max-concurrency', '1', '--max-auto-retries', '1')
  const { id } = cmd('order', 'add', '--title', 'Delivery').order
  const other = cmd('order', 'add', '--title', 'Wait').order.id
  const start = ['--role', 'developer', '--difficulty', 'medium']
  cmd('stage', 'start', id, ...start, '--worktree', '/tmp/a', '--dispatch', 'ctx_dev')
  assert.deepEqual(cmd('mise').concurrency, { limit: 1, active: 1, available: 0 })
  cmd('error', 'stage', 'start', other, ...start)
  const failure = ['stage', 'fail', id, '--summary', 'timeout', '--kind']
  cmd('error', ...failure, 'review_rejected')
  cmd('error', ...failure, 'unknown')
  cmd('error', ...failure, 'hard_blocker', '--revision', '0')
  const warning = cmd(...failure, 'warning_degrade')
  assert.equal(warning.order.stage, 'building')
  assert.equal(warning.order.lastFailure.kind, 'warning_degrade')
  const retry = [...failure, 'transient_retryable', '--event-id', 'timeout-1']
  const first = cmd(...retry)
  assert.equal(first.recommendation, 'auto_retry')
  assert.equal(first.order.autoRetries, 1)
  assert.equal(first.order.worktreeId, '/tmp/a')
  assert.equal(first.order.reviewCount, 0)
  const replay = cmd(...retry)
  assert.equal(replay.duplicate, true)
  assert.equal(replay.recommendation, undefined)
  const paused = cmd(...failure, 'transient_retryable')
  assert.equal(paused.recommendation, 'needs_you')
  assert.equal(paused.order.stage, 'needs-you')
  assert.equal(paused.order.consecutiveRejects, 0)
  assert.equal(paused.order.needsYouCard.options.length, 3)
  assert.equal(cmd('stage', 'resolve', id, '--action', 'rework').order.needsYouReason, 'takeover')
  const resumed = cmd('stage', 'resolve', id, '--action', 'approve')
  assert.equal(resumed.order.stage, 'building')
  assert.equal(resumed.order.autoRetries, 1)
  assert.equal(cmd('stage', 'submit', id, '--sha', 'ab12345').order.autoRetries, 0)
  cmd('stage', 'bind', id, '--dispatch', 'ctx_review')
  assert.equal(cmd(...failure, 'transient_retryable').recommendation, 'auto_retry')
  cmd('stage', 'bind', id, '--dispatch', 'ctx_new')
  const review = ['stage', 'review', id, '--verdict', 'pass', '--summary', 'ok', '--dispatch']
  cmd('error', ...review, 'ctx_review')
  assert.equal(cmd(...review, 'ctx_new').order.autoRetries, 0)
  const blocked = cmd(...failure, 'hard_blocker').order
  assert.equal(blocked.lastFailure.recoverable, false)
  assert.equal(blocked.stage, 'needs-you')
  assert.equal(cmd('stage', 'needs-you-cmd', id).options.length, 2)
  cmd('error', 'stage', 'resolve', id, '--action', 'rework')
  const fixed = cmd('stage', 'resolve', id, '--action', 'approve').order
  assert.equal(fixed.stage, 'proving')
  assert.equal(fixed.reviewedSha, 'ab12345')
  assert.equal(fixed.approvedSha, undefined)
  const rejected = cmd('stage', 'accept', id, '--verdict', 'reject', '--summary', 'fix').order
  assert.equal(rejected.lastFailure.kind, 'review_rejected')
  assert.equal(rejected.consecutiveRejects, 1)
  cmd('stage', 'start', id, ...start)
  cmd('config', 'set', '--max-auto-retries', '0')
  const frozen = cmd(...failure, 'transient_retryable').order
  assert.equal(frozen.stage, 'needs-you')
  assert.equal(frozen.consecutiveRejects, 1)
  assert.equal(frozen.autoRetries, 0)
  assert.ok(cmd('stage', 'resolve', id, '--action', 'cancel').order.cancelledAt)
})

test('CLI reconcile only reads verified host inventories and never treats a failed lookup as absence', t => {
  const file = directory(t)
  const cmd = client(file)
  const id = cmd('order', 'add', '--title', 'Inspect').order.id
  cmd('stage', 'start', id, '--role', 'developer', '--difficulty', 'easy',
    '--dispatch', 'ctx_gone', '--worktree', '/tmp/gone')
  const before = readFileSync(file, 'utf8')
  const cli = join(file, '..', 'mock-orca')
  writeFileSync(cli, `#!/usr/bin/env node
const truncated = !!process.env.INCOMPLETE
const result = process.argv[2] === 'worktree'
  ? { worktrees: [], truncated } : { workers: [], truncated }
console.log(JSON.stringify({ok:true, result}))
`, { mode: 0o700 })
  for (const incomplete of ['', 'yes']) {
    const res = spawnSync(process.execPath, [ctl, 'reconcile', '--json'], {
      env: { ...env(file), ORCA_CLI_COMMAND: cli, INCOMPLETE: incomplete }, encoding: 'utf8'
    })
    assert.equal(res.status, 0, res.stdout)
    const data = JSON.parse(res.stdout)
    assert.deepEqual(data.anomalies, incomplete ? [] : [
      { orderId: id, kind: 'stale_dispatch' }, { orderId: id, kind: 'missing_worktree' }
    ])
    assert.equal(data.incomplete.workers, !!incomplete)
    assert.equal(data.incomplete.workspaces, !!incomplete)
    assert.equal(readFileSync(file, 'utf8'), before)
  }
})

test('CLI reconcile rechecks the anomaly and requires a revision before closing a stale slot', t => {
  for (const action of ['complete', 'cancel']) {
    const file = directory(t)
    const cmd = client(file)
    const id = cmd('order', 'add', '--title', 'Old').order.id
    cmd('stage', 'start', id, '--dispatch', 'ctx_old', '--role', 'developer', '--difficulty', 'easy')
    const cli = join(file, '..', 'inventory')
    writeFileSync(cli, '#!/bin/sh\necho \'{"ok":true,"result":{"workers":[],"worktrees":[]}}\'\n', { mode: 0o700 })
    const run = (...rest) => spawnSync(process.execPath, [ctl, 'reconcile', id, '--action', action,
      '--kind', 'stale_dispatch', '--json', ...rest], {
      env: { ...env(file), ORCA_CLI_COMMAND: cli }, encoding: 'utf8'
    })
    for (const args of [[], ['--revision', '1'], ['--revision', '2', '--demoMode']])
      assert.notEqual(run(...args).status, 0)
    const result = run('--revision', '2')
    assert.equal(result.status, 0, result.stdout)
    assert.equal(JSON.parse(result.stdout).order.stage, action === 'complete' ? 'merged' : 'canceled')
    assert.equal(cmd('mise').concurrency.active, 0)
  }
})

test('state memo isolates callers and detects equal-size equal-mtime atomic replacements', t => {
  const file = directory(t)
  updateState(file, 0, add)
  const time = new Date(1700000000000)
  utimesSync(file, time, time)
  const original = statSync(file)
  readState(file).orders[0].title = 'mutated'
  assert.equal(readState(file).orders[0].title, '测试')
  const view = readState(file, 'snapshot')
  assert.equal(view, readState(file, 'snapshot'))
  assert.throws(() => { view.orders[0].title = 'mutated' }, TypeError)
  const next = file + '.next'
  writeFileSync(next, readFileSync(file, 'utf8').replace('测试', '更新'))
  utimesSync(next, time, time)
  renameSync(next, file)
  assert.equal(statSync(file).size, original.size)
  assert.equal(statSync(file).mtimeMs, original.mtimeMs)
  assert.notEqual(statSync(file).ino, original.ino)
  assert.equal(readState(file).orders[0].title, '更新')
})
