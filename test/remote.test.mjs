import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, readFileSync, existsSync, rmSync, mkdirSync, writeFileSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { install } from '../worker.ts'
import { parseBots, pairedQuery, validEnvironment, trigger } from '../src/bridge.ts'
import { parseRemoteMarker, projectItem, projectLedger } from '../src/remote-ledger.ts'
import { initialState } from '../src/core/state-machine.ts'
import { stats, snapshotStats, readState, updateState } from '../src/core/store.ts'
import { remoteTarget } from '../src/bootstrap.ts'
import { remoteHosts } from '../src/remote-host.ts'

const environment = 'Remote Host'
const botId = 'paired-1'
const bot = {
  id: botId,
  name: 'Remote <img>',
  paused: false,
  server: { name: environment },
  linked: ['GitHub']
}
const marker =
  '[relaypod:v1 stage=reviewing difficulty=hard round=2/3 highRisk=1 sha=abc1234 worktree=feature/42]'
const item = {
  number: 42,
  title: 'Review <img>',
  status: 'In progress',
  description: marker,
  updatedAt: '2026-12-29T01:23:45Z'
}
const decision = {
  ...item,
  status: 'Needs you',
  version: 1,
  needsYou: {
    context: '请核对变更',
    questions: [{ question: '继续吗？', options: [{ label: '立即处理', detail: '来自手机端' }, '等待'] }]
  }
}
const field = (args, flag) => args[args.indexOf(flag) + 1]
const snapshotArgs = { refreshGithub: true }

test('native stages, strict markers, native decisions and terminal states project without trusting arbitrary fields', () => {
  assert.deepEqual(parseRemoteMarker(marker), {
    stage: 'reviewing',
    difficulty: 'hard',
    round: 2,
    max: 3,
    highRisk: true,
    sha: 'abc1234',
    worktree: 'feature/42'
  })
  const order = projectItem(item, environment)
  assert.equal(order.stage, 'proving')
  assert.equal(order.candidateSha, 'abc1234')
  assert.deepEqual(order.worktree, { name: 'feature/42', workspaceId: 'feature/42', hostId: environment })
  for (const change of [
    'highRisk=9',
    'sha=$(evil)',
    'worktree=../escape',
    'round=3/0',
    'stage=<img>',
    'difficulty=hard extra=admin',
    'worktree=' + 'a'.repeat(100),
    'worktree=x\ny'
  ]) {
    const malformed = marker.replace(new RegExp(change.split('=')[0] + '=[^ \\]]+'), () => change)
    assert.equal(parseRemoteMarker(malformed), undefined, change)
    assert.equal(projectItem({ ...item, description: malformed }, environment).difficulty, 'medium')
  }
  assert.equal(projectItem({ ...item, number: 0 }, environment), undefined)
  assert.equal(projectItem({ ...item, title: 'a'.repeat(500) }, environment).title.length, 240)
  for (const [status, stage] of Object.entries({
    'In progress': 'building',
    Planned: 'planned',
    'Needs you': 'needs-you',
    Done: 'merged',
    Canceled: 'planned'
  })) {
    const native = projectItem({ ...item, description: 'plain', status }, environment)
    assert.equal(native.stage, stage)
    assert.equal(native.difficulty, 'medium')
    assert.equal(!!native.cancelledAt, status === 'Canceled')
  }
  const card = projectItem(decision, environment)
  assert.equal(card.needsYouCard.orcaItemNumber, 42)
  assert.match(card.needsYouCard.context, /请核对变更.*立即处理.*来自手机端.*等待/s)
  assert.equal(card.needsYouCard.question, '继续吗？')
  assert.equal(card.stage, 'needs-you')
  const latest = projectItem({ ...item, latestStatus: marker.replace('reviewing', 'verifying') }, environment)
  assert.equal(latest.remoteStage, 'verifying')
  const state = projectLedger(
    initialState(),
    [
      decision,
      decision,
      { ...item, number: 43, status: 'Done' },
      { ...item, number: 44, status: 'Canceled' }
    ],
    environment
  )
  assert.deepEqual(stats(state.orders), { needsYou: 1, running: 0, merged: 1, planned: 0 })
})

test('only a unique registered bot/host pair can scope argv, and timeouts and caches are isolated', async () => {
  const rows = parseBots([bot], true)
  assert.equal(parseBots([{ ...bot, server: { on: environment } }], true)[0].server, environment)
  for (const bad of [
    null,
    '',
    ' ',
    '--help',
    ' -x',
    '\n',
    'host\x00',
    'a\u2028b',
    'x'.repeat(129),
    'local'
  ]) {
    assert.equal(validEnvironment(bad), false)
    assert.throws(() => pairedQuery(botId, bad, rows))
  }
  assert.throws(() => pairedQuery(botId, 'other', rows))
  assert.throws(() => pairedQuery(botId, environment, [...rows, ...rows]))
  assert.throws(() => pairedQuery('unlisted', environment, rows))
  await assert.rejects(
    pairedQuery(botId, environment, rows, () => new Promise(() => {}))(['repo', 'list', '--json'], 10),
    /超时/
  )
  const calls = []
  const hosts = remoteHosts(async (args) => {
    const host = field(args, '--environment')
    calls.push(host)
    if (args[0] === 'agent') return { result: [{ agent: 'codex', models: [{ id: host }] }] }
    if (args[1] === 'item') return { result: { items: [item] } }
    throw Error('offline')
  })
  const first = hosts(botId, environment, rows)
  const second = hosts(botId, 'other', [{ ...rows[0], server: 'other' }])
  for (const b of [first, second, first])
    assert.equal((await b.models()).value[0].model, b === first ? environment : 'other')
  assert.deepEqual(calls, [environment, 'other'])
  const live = await first.read(false)
  assert.equal(live.ledger.stale, false)
  assert.equal(live.runtime.stale, true)
  assert.equal(live.ledger.value[0].title, item.title)
})

async function fixture(t, { earlyContext, readContext = () => null } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'relaypod-remote-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const requests = {},
    calls = [],
    secrets = new Map(),
    deliveries = [],
    opened = []
  const mock = {
    directory: parseBots([bot], true),
    stateFile: join(home, 'default.json'),
    repoName: 'Project',
    workspaces: [
      { kind: 'folder', name: bot.name, hostId: 'ssh:paired', path: '/missing', id: 'f', active: true }
    ],
    items: [decision],
    rules: [],
    hooks: [],
    offline: '',
    failPost: false
  }
  const host = {
    settings: {
      get: async () => mock.stateFile,
      set: async (key, value) => {
        assert.equal(key, 'stateFile')
        mock.stateFile = value
      },
      onDidChange: () => ({ dispose() {} })
    },
    storage: { get: async (key) => key === 'uiLocale' ? 'zh' : null, set: async () => {} },
    log() {},
    commands: { register() {} },
    events: {
      on(name, handler) {
        if (name !== 'workspace.changed') return
        mock.select = (context) => handler({ context })
        if (earlyContext) mock.select(earlyContext)
      }
    },
    secrets: { get: async (k) => secrets.get(k), set: async (k, v) => secrets.set(k, v) },
    panels: { handle: (name, handler) => (requests[name] = handler), post() {} },
    host: {
      call: async (name) => {
        if (name === 'workspace.list') return { workspaces: mock.workspaces }
        if (name === 'workspace.readContext') return readContext()
        if (name === 'agents.list')
          return { agents: [{ title: 'local secret', state: 'working', terminalId: 'private' }] }
        if (name === 'secrets.protection') return { status: 'os-keyring' }
        if (name.endsWith('.open') || name.endsWith('.focus')) opened.push(name)
        return {}
      }
    }
  }
  async function queryCli(args, timeout) {
    calls.push(args)
    const [cmd, op] = args
    assert.ok(timeout > 0)
    if (mock.offline === cmd + ' ' + op) throw Error('sensitive error')
    if (cmd === 'repo')
      return {
        result: {
          repos: [
            {
              id: 'repo',
              path: '/Users/secret/project',
              displayName: mock.repoName,
              remoteUrl: 'git@github.com:org/example.git'
            }
          ]
        }
      }
    if (cmd === 'agent')
      return { result: [{ agent: 'codex', models: [{ id: 'remote-x', efforts: ['high', 'medium'] }] }] }
    if (cmd === 'worktree')
      return { result: { worktrees: [{ id: 'id42', name: 'feature/42', status: 'working', branch: 'b' }] } }
    if (cmd === 'bot' && op === 'work')
      return {
        result: {
          items: [
            {
              title: '审查',
              id: 's',
              dispatchId: 'ctx_r',
              workspace: 'feature/42',
              state: 'working',
              model: 'remote-x'
            }
          ]
        }
      }
    if (cmd === 'bot' && op === 'item')
      return {
        result: {
          botId,
          items: args.includes('--cursor') ? [{ ...item, number: 90, status: 'Done' }] : mock.items,
          nextCursor: args.includes('--cursor') ? null : 'page2'
        }
      }
    if (cmd === 'orchestration' && op === 'send')
      return { ok: true, result: { message: { id: 'msg_remote', body: 'omit' } } }
    if (cmd === 'orchestration')
      return {
        result: { worker: { dispatchId: 'ctx_r', worktreeId: 'id42', agentTerminalHandle: 'term_secret' } }
      }
    if (cmd === 'webhooks') return { result: { hooks: mock.hooks } }
    if (op === 'list') return { result: { automations: mock.rules } }
    if (op === 'trigger-options') return { result: { connected: [] } }
    assert.equal(cmd, 'automations')
    if (op === 'create') {
      const name = field(args, '--name')
      const wake = name === 'Relaypod 调度唤醒'
      const rule = {
        id: wake ? 'auto-wake' : 'auto-github',
        name,
        botId,
        enabled: true,
        prompt: field(args, '--prompt')
      }
      mock.rules.push(rule)
      if (wake)
        mock.hooks.push({
          botId,
          automationId: rule.id,
          automationName: 'renamed',
          state: 'active',
          filters: { where: [{ path: 'body.source', op: '=', values: ['relaypod'] }] }
        })
      return { result: { automation: rule } }
    }
    assert.equal(op, 'edit')
    const rule = mock.rules.find((r) => r.id === args[4])
    rule.prompt = field(args, '--prompt')
    return { result: { automation: rule } }
  }
  const stop = await install(
    host,
    {
      queryCli,
      loadBots: async () => mock.directory,
      loadModels: async () => [],
      trigger: async (url, command) => {
        if (mock.failPost) throw Error('secret URL')
        deliveries.push(command)
        return { status: 202 }
      }
    },
    home
  )
  t.after(() => {
    stop()
    for (const args of calls) {
      assert.equal(field(args, '--environment'), environment)
      if (args.includes('--bot')) assert.equal(field(args, '--bot'), botId)
      if (args[1] === 'item') assert.ok(args.includes('--all'))
      assert.ok(args.includes('--json'))
    }
  })
  async function rpc(key, data = {}) {
    const result = await requests['factory.' + key](data)
    assert.deepEqual(result, JSON.parse(JSON.stringify(result)))
    return result
  }
  async function guard() {
    const { stateFile, revision } = await rpc('snapshot')
    return { sourceFile: stateFile, revision, demo: false }
  }
  return { rpc, guard, home, calls, mock, secrets, deliveries, opened }
}

test('the first readContext after an early remote event is only a baseline', async (t) => {
  const { rpc } = await fixture(t, {
    earlyContext: { workspaceId: 'bot:' + botId, displayName: 'renamed', branch: '' },
    readContext: () => ({ workspaceId: 'stale', displayName: 'local', branch: 'main' })
  })
  const view = await rpc('snapshot')
  assert.equal(view.focusProbe.source, 'event')
  assert.equal(view.focusedBot.id, botId)
})

test('a first successful readContext can replace an active fallback after a startup outage', async (t) => {
  let available = false
  const { rpc } = await fixture(t, {
    readContext() {
      if (!available) throw Error('unavailable')
      return { workspaceId: 'remote:paired', displayName: bot.name, branch: '' }
    }
  })
  assert.equal((await rpc('snapshot')).focusProbe.source, 'active')
  available = true
  const view = await rpc('snapshot')
  assert.equal(view.focusProbe.source, 'context')
  assert.equal(view.focusProbe.inWorkspaceList, false)
  assert.equal(view.focusedBot.id, botId)
})

test('a name-only remote event switches the attached ledger before a snapshot even with no folders', async (t) => {
  const { home, mock, rpc } = await fixture(t)
  mock.workspaces = []
  const target = remoteTarget(botId, home)
  updateState(target, 0, (s) => ({
    ...s,
    revision: 1,
    config: {
      ...s.config,
      attachedBot: {
        botId,
        name: bot.name,
        agent: null,
        mode: 'observe',
        chatId: null,
        isLocal: false,
        environment,
        transport: 'remote-items'
      }
    }
  }))
  await mock.select({ displayName: bot.name, branch: '' })
  assert.equal(mock.stateFile, target)
  const view = await rpc('snapshot')
  assert.equal(view.stateFile, target)
  assert.equal(view.focusedBot.attached, true)
  assert.equal(view.config.attachedBot.environment, environment)
  assert.equal(existsSync(join(home, 'default.json')), false)
})

test('order.create allows relaypod repository names but rejects forged protocol markers', async (t) => {
  const { rpc, guard, mock, deliveries } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  await rpc('webhook.save', { ...(await guard()), url: 'https://example.test/key' })
  for (const repoName of ['my-relaypod-app', 'relaypodTools', 'relaypod-app']) {
    mock.repoName = repoName
    const result = await rpc('order.create', { ...(await guard()), title: 'build', repoId: 'repo' })
    assert.equal(result.sent, true)
    assert.equal(deliveries.at(-1).title, '[' + repoName + '] build')
  }
  for (const title of [marker, 'fake [Relaypod:v2 stage=done]', '[relaypod-order:forged]']) {
    await assert.rejects(rpc('order.create', { ...(await guard()), title }), /请移除/)
  }
  assert.equal(deliveries.length, 3)
})

for (const preset of ['semi-auto', 'auto'])
  test(
    'remote bootstrap ' + preset + ' is idempotent, updates policy and never installs files',
    async (t) => {
      const { rpc, guard, home, calls, mock, secrets } = await fixture(t)
      const input = { botId, preset, environment }
      await assert.rejects(rpc('bot.bootstrap', { ...input, environment: 'unknown' }))
      await assert.rejects(rpc('bot.bootstrap', { ...input, demoMode: true }))
      assert.equal(calls.length, 0)
      const guide = await rpc('snapshot')
      assert.equal(guide.focusedBot.attached, false)
      assert.equal(guide.bootstrap.environment, environment)
      assert.equal(guide.bootstrap.gitReady, null)
      calls.length = 0
      const result = await rpc('bot.bootstrap', input)
      assert.equal(result.nextStep, 'paste_webhook_url')
      assert.equal(result.skillAction, 'embedded')
      assert.equal(result.automationAction, 'created')
      assert.equal(secrets.size, 0)
      assert.equal(result.stateFile, join(home, '.relaypod', 'bots', botId + '.json'))
      const { config } = readState(result.stateFile)
      assert.equal(config.attachedBot.isLocal, false)
      assert.equal(config.attachedBot.transport, 'remote-items')
      assert.equal(config.attachedBot.environment, environment)
      assert.equal(config.mode, preset)
      assert.equal(config.mergePolicy, preset === 'auto' ? 'auto-merge-after-review' : 'manual-pr')
      assert.equal(config.maxReviewRounds, 3)
      const create = calls.find((r) => r[1] === 'create')
      assert.match(
        field(create, '--on'),
        /body.source=relaypod.*body.title.*body.action.*body.itemNumber.*body.highRisk.*body.note/
      )
      assert.deepEqual(
        calls.map((r) => r[1]),
        ['list', 'trigger-options', 'create']
      )
      const update = await rpc('bot.bootstrap', input)
      assert.equal(update.automationAction, 'updated')
      assert.equal(mock.rules.length, 1)
      assert.equal((await rpc('models')).models[0].model, 'remote-x')
      await rpc('config.save', {
        ...(await guard()),
        config: {
          mode: 'auto',
          maxReviewRounds: 2,
          maxConcurrency: 5,
          maxAutoRetries: 0,
          roles: { developer: { agent: 'codex', model: 'remote-x', effortMap: { medium: 'high' } } }
        }
      })
      const prompt = mock.rules[0].prompt
      assert.match(prompt, /orca bot item.*orca orchestration/s)
      assert.match(prompt, /高风险.*Needs you.*SHA/s)
      assert.match(prompt, /relaypod:v1/)
      assert.doesNotMatch(prompt, /factory-ctl|\.relaypod|\/Users|secret/)
      const policy = JSON.parse(prompt.split('\n').at(-1))
      assert.equal(policy.maxReviewRounds, 2)
      assert.equal(policy.maxConcurrency, 5)
      assert.equal(policy.maxAutoRetries, 0)
      assert.match(prompt, /transient_retryable.*review_rejected.*hard_blocker.*warning_degrade/)
      assert.equal(policy.roles.developer.model, 'remote-x')
      assert.equal(policy.roles.developer.effortMap.medium, 'high')
      assert.equal(Object.keys(policy.roles).length, 4)
      assert.equal(calls.filter((r) => r[1] === 'edit').length, 2)
      assert.equal(existsSync(join(home, '.orca')), false)
      mock.offline = 'webhooks list'
      await assert.rejects(rpc('bot.bootstrap', input), /失败/)
      assert.equal(mock.rules.length, 1)
    }
  )

test('remote pending queue, retries, optimistic decisions, native confirmation and no local navigation', async (t) => {
  const { rpc, guard, home, deliveries, mock, opened } = await fixture(t)
  const { stateFile } = await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const view = await rpc('snapshot', snapshotArgs)
  assert.equal(view.roleThreads.scheduler.length, 1)
  assert.equal(view.roleThreads.reviewer[0].model, 'remote-x')
  assert.equal(view.workspaces[0].hostId, environment)
  assert.equal(view.orders[0].worktreeStillAlive, true)
  assert.equal(view.stats.needsYou, 1)
  assert.equal(view.stats.merged, 1)
  assert.doesNotMatch(JSON.stringify(view), /local secret|term_secret/)
  await assert.rejects(rpc('worker.focus', { dispatchId: 'ctx_r' }), /Remote Host.*feature\/42/)
  await assert.rejects(rpc('order.openWorkspace', { workspaceId: 'id42' }), /远端/)
  await assert.rejects(rpc('worktree.adopt', { ...(await guard()), workspaceId: 'id42' }), /远端/)
  assert.deepEqual(opened, [])
  for (const title of [
    'secret:abc',
    '/Users/private/file',
    'https://example.com/key',
    'bad\ntext',
    'ghp_abc123456789'
  ]) {
    await assert.rejects(rpc('order.create', { ...(await guard()), title }))
  }
  const create = await rpc('order.create', {
    ...(await guard()),
    title: 'build',
    repoId: 'repo',
    difficulty: 'hard',
    highRisk: true,
    token: 'private',
    path: home
  })
  assert.equal(create.sent, false)
  assert.match(create.message, /待同步/)
  assert.equal((await rpc('snapshot')).orders[0].pendingAction, 'create')
  await rpc('webhook.save', { ...(await guard()), url: 'https://example.test/key' })
  mock.failPost = true
  assert.match((await rpc('order.retry', { ...(await guard()), id: create.id })).message, /发送失败/)
  mock.failPost = false
  await rpc('order.retry', { ...(await guard()), id: create.id })
  assert.deepEqual(deliveries, [
    {
      source: 'relaypod',
      intent: 'create',
      orderId: create.id,
      title: '[Project] build',
      difficulty: 'hard',
      highRisk: true
    }
  ])
  mock.items.push({ ...item, number: 51, description: '[relaypod-order:' + create.id + ']' })
  const confirmed = await rpc('snapshot', snapshotArgs)
  assert.equal(confirmed.orders.length, 3)
  assert.equal(readState(stateFile).pending.length, 0)
  const id = confirmed.orders.find((o) => o.stage === 'needs-you').id
  const resolve = {
    ...(await guard()),
    id,
    action: 'approve',
    note: 'looks good',
    itemNumber: 999,
    secret: 'never'
  }
  const response = await rpc('order.resolve', resolve)
  assert.equal(response.sent, true)
  assert.deepEqual(deliveries[1], {
    source: 'relaypod',
    intent: 'resolve',
    orderId: id,
    itemNumber: 42,
    action: 'approve',
    note: 'looks good'
  })
  assert.equal((await rpc('snapshot')).stats.needsYou, 1)
  await assert.rejects(rpc('order.resolve', { ...resolve, ...(await guard()) }))
  mock.items[0] = { ...decision, status: 'in_progress', version: 2 }
  assert.equal((await rpc('snapshot', snapshotArgs)).stats.needsYou, 0)
  await assert.rejects(rpc('order.resolve', { ...resolve, ...(await guard()) }))
  const disk = readState(stateFile)
  assert.deepEqual(disk.pending, [])
  assert.deepEqual(disk.orders, [])
  assert.doesNotMatch(readFileSync(stateFile, 'utf8'), /looks good|Review <img>|example.test/)
  await rpc('webhook.test', { ...(await guard()), intent: 'wake' })
  assert.equal(deliveries[2], 'wake')
  mock.directory = []
  await assert.rejects(rpc('order.create', { ...(await guard()), title: 'gone' }))
  assert.equal(deliveries.length, 3)
})

test('remote GitHub intake follows host policy and demo/observe never write remote rules', async (t) => {
  const { rpc, guard, mock, deliveries } = await fixture(t)
  await rpc('bot.attach', { ...(await guard()), botId, mode: 'observe' })
  const input = { enabled: true, repo: 'org/example', events: ['issue_opened'], fromAuthor: null }
  await assert.rejects(rpc('github.save', { ...(await guard()), ...input }), /只读/)
  await assert.rejects(rpc('order.create', { ...(await guard()), title: 'no' }), /只读/)
  assert.equal(mock.rules.length, 0)
  await rpc('bot.bootstrap', { botId, preset: 'semi-auto' })
  const { githubStatus } = await rpc('snapshot')
  assert.equal(githubStatus.connected, true)
  assert.deepEqual(githubStatus.repoCandidates, ['org/example'])
  await rpc('github.save', { ...(await guard()), ...input })
  assert.equal(mock.rules.length, 2)
  assert.match(mock.rules[1].prompt, /relaypod:v1/)
  assert.doesNotMatch(mock.rules[1].prompt, /factory-ctl|\.relaypod/)
  await rpc('config.save', { ...(await guard()), config: { mode: 'auto' } })
  assert.match(mock.rules[1].prompt, /"mode":"auto"/)
  await rpc('demo.load')
  await assert.rejects(rpc('bot.bootstrap', { botId, preset: 'auto' }))
  await assert.rejects(rpc('webhook.test', { intent: 'wake' }))
  await assert.rejects(rpc('github.save', input))
  assert.equal(deliveries.length, 0)
})

test('remote bootstrap refuses redirected ledgers before touching local Bot files', async (t) => {
  const { rpc, home, calls } = await fixture(t)
  const dir = join(home, '.orca', 'bots')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'SOUL.md'), 'unchanged')
  symlinkSync(dir, join(home, '.relaypod'))
  await assert.rejects(rpc('bot.bootstrap', { botId, preset: 'auto' }), /链接/)
  assert.equal(calls.length, 0)
  assert.equal(readFileSync(join(dir, 'SOUL.md'), 'utf8'), 'unchanged')
})

test('remote HTTP transport allowlists fields even if persisted retry metadata has extra keys', async (t) => {
  const message = {
    source: 'relaypod',
    intent: 'resolve',
    orderId: 'item-1',
    action: 'rework',
    itemNumber: 1,
    note: 'ok'
  }
  const mock = t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 202 }))
  await trigger('https://example.test/key', {
    ...message,
    url: 'secret',
    token: 'private',
    path: '/Users/local'
  })
  const options = mock.mock.calls[0].arguments[1]
  assert.deepEqual(JSON.parse(options.body), message)
  assert.equal(options.redirect, 'error')
})

test('projected merges use native completion dates across year boundaries and skip pending creates', () => {
  const at = days => new Date(2026, 0, 1 - days, 11).toISOString()
  const orders = [0, 6, 7, 29, 30].map((days, i) => projectItem({
    number: i + 1, title: 'Done', status: 'done', updatedAt: at(0),
    ...(i === 1 ? { mergedAt: at(days), completedAt: at(0) } : { completedAt: at(days) })
  }, environment))
  const result = snapshotStats([...orders, { ...orders[0], pendingAction: 'create' }], Date.parse(at(0)))
  const windows = result.mergeWindows
  assert.equal(result.merged, 5)
  assert.deepEqual(windows.today.buckets.map(b => b.count), [0, 0, 1, 0, 0, 0])
  assert.deepEqual(windows['7d'].buckets[0], { label: '2025-12-26', count: 1 })
  assert.deepEqual(['today', '7d', '30d', 'all'].map(key => windows[key].total), [1, 2, 4, 5])
  assert.equal(windows['30d'].buckets[0].count, 1)
  assert.equal(windows['30d'].buckets.length, 30)
  assert.deepEqual(windows.all.buckets.map(b => b.count), [...Array(7).fill(0), 2, 0, 0, 1, 2])
  assert.equal(windows.all.buckets.at(-1).label, '2025-12-26 – 2026-01-01')
})

test('remote Done items with epoch-zero placeholders never stretch the merge timeline', () => {
  const now = new Date(2026, 11, 30, 12).getTime()
  const done = { title: 'Done', status: 'done' }
  const undated = [undefined, 'invalid', '1970-01-01T00:00:00.000Z'].map((updatedAt, i) =>
    projectItem({ ...done, number: i + 1, updatedAt }, environment)
  )
  for (const order of undated) assert.equal(order.updatedAt, '1970-01-01T00:00:00.000Z')
  assert.deepEqual(snapshotStats(undated, now).mergeWindows, snapshotStats([], now).mergeWindows)
  const valid = projectItem({ ...done, number: 4, completedAt: now }, environment)
  const result = snapshotStats([...undated, valid], now)
  assert.equal(result.merged, 4)
  assert.equal(result.mergeWindows.all.total, 1)
  assert.deepEqual(result.mergeWindows, snapshotStats([valid], now).mergeWindows)
})

test('remote steering requires an exact paired environment and a fresh dispatch, never falls back locally', async t => {
  const { rpc, calls, mock } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const input = { dispatchId: 'ctx_r', message: 'Review the new case', environment }
  for (const change of [{ environment: 'local' }, { environment: undefined },
    { environment: 'other' }, { dispatchId: 'ctx_unknown' }, { demoMode: true }])
    await assert.rejects(rpc('worker.steer', { ...input, ...change }))
  assert.deepEqual(await rpc('worker.steer', input), { ok: true, messageId: 'msg_remote' })
  mock.offline = 'bot work'
  await assert.rejects(rpc('worker.steer', input))
  await rpc('demo.load')
  await assert.rejects(rpc('worker.steer', input))
  assert.deepEqual(calls.filter(a => a[1] === 'send'), [['orchestration', 'send', '--to', 'dispatch:ctx_r',
    '--subject', 'Relaypod Steer', '--body', input.message, '--environment', environment, '--json']])
})
