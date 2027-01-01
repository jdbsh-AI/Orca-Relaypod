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
const snapshotArgs = { refreshGithub: true, refreshItems: true }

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
    worker: {},
    detail: { worker: { dispatchId: 'ctx_r', worktreeId: 'id42', agentTerminalHandle: 'term_secret' } },
    switch: () => ({ ok: true, result: { focus: { navigated: false } } }),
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
    panels: {
      handle: (name, handler) => (requests[name] = handler),
      post(name, data) { mock.post?.(name, data) }
    },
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
    if (cmd === 'bot' && op === 'work' && mock.work) return mock.work()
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
              model: 'remote-x',
              ...mock.worker
            },
            ...(mock.otherWorkers ?? [])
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
    if (cmd === 'orchestration' && op === 'worker-show')
      return { ok: true, result: mock.activity?.(field(args, '--dispatch')) ?? mock.detail }
    if (cmd === 'terminal' && op === 'switch') return mock.switch(field(args, '--terminal'))
    if (cmd === 'webhooks') return { ok: true, result: { hooks: mock.hooks, ...mock.hookStatus } }
    if (op === 'list') return { ok: true, result: { automations: mock.rules, ...mock.ruleStatus } }
    if (op === 'trigger-options') return { result: { connected: [] } }
    assert.equal(cmd, 'automations')
    if (op === 'create') {
      const name = field(args, '--name')
      const wake = name === 'Relaypod 调度唤醒'
      if (wake && !field(args, '--on').startsWith('webhook.call where="body.source = relaypod" pick='))
        throw Object.assign(Error('private parser output'), { code: 'invalid_argument' })
      if (mock.failCreate) return { ok: false, error: { code: mock.failCreate, message: 'private stderr' } }
      const rule = {
        id: wake ? 'auto-wake' : 'auto-github',
        name,
        bot: { botId, runsIn: 'chat', resultsTo: 'chat' },
        on: wake ? [{ source: 'webhook', event: 'call', pick: field(args, '--on').split('pick=')[1].split(','), where: [{ path: 'body.source', op: '=', values: ['relaypod'] }] }]
          : [{ source: 'github', names: { ref: 'org/example' } }],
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
      if (mock.lostPrompt) rule.prompt = 'unsaved'
      return { result: mock.bare ? { id: rule.id } : { automation: rule } }
    }
    assert.equal(op, 'edit')
    const rule = mock.rules.find((r) => r.id === args[4])
    if (mock.failEdit === rule.id) throw Error('private stderr')
    if (mock.ignoreEdit === rule.id) return { ok: true, result: { automation: { id: rule.id } } }
    if (args.includes('--on')) rule.on = field(args, '--on')
    rule.prompt = field(args, '--prompt')
    return { ok: true, result: { automation: rule } }
  }
  const stop = await install(
    host,
    {
      queryCli,
      listMergedPrTimes: async () => { throw Error('unexpected gh') },
      listGhRepos: async owner => mock.gh?.(owner) ?? [],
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
      assert.equal(field(create, '--on'),
        'webhook.call where="body.source = relaypod" pick=body.source,body.intent,body.orderId,' +
        'body.title,body.difficulty,body.action,body.itemNumber,body.highRisk,body.questionEventId,body.note')
      assert.deepEqual(
        calls.map((r) => r[1]),
        ['models', 'list', 'list', 'trigger-options', 'create', 'list', 'list']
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
  await assert.rejects(rpc('worker.focus', { environment, dispatchId: 'ctx_r' }), /未能确认/)
  await assert.rejects(rpc('order.openWorkspace', { environment, workspaceId: 'id42' }), /未能确认/)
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

const focusInput = { environment, dispatchId: 'ctx_r', terminalId: null }
const switched = { ok: true, result: { focus: { navigated: true } } }

test('remote thread resolves only on demand and retries unique, paired handles until confirmed', async t => {
  const { rpc, mock, calls, opened } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  mock.items = [{ ...item, links: [{ kind: 'dispatch', ref: 'ctx_r' }] }]
  mock.worker.worktreeId = 'repo::/fixture/tree'
  mock.detail = {
    dispatch: { id: 'ctx_r', assigneeHandle: 'structworker_a', processIncarnation: 'structured:s1',
      assigneePaneKey: 'structured-agent-session-s1:pane' },
    worker: { dispatchId: 'ctx_r', agentTerminalHandle: 'structworker_a', worktreeId: mock.worker.worktreeId,
      effects: [
        { kind: 'terminal', role: 'helper', sessionId: 'other' },
        { kind: 'terminal', role: 'agent', action: 'created', id: 'structworker_a',
          sessionId: 's1', surface: 'background' }
      ] },
    terminalResource: { endpointIncarnation: 'structured:s1', terminalHandle: 'term_final' }
  }
  mock.switch = handle => {
    if (handle === 'structworker_a') throw Error('private stderr')
    return handle === 'term_final' ? switched : { ok: true, result: { navigated: true, focus: { navigated: false } } }
  }
  const view = await rpc('snapshot')
  assert.equal(view.orders[0].dispatchId, 'ctx_r')
  const thread = view.roleThreads.reviewer[0]
  assert.equal(thread.dispatchId, 'ctx_r')
  assert.equal(thread.terminalId, null)
  assert.deepEqual(calls.filter(a => a[1] === 'worker-show'), [
    ['orchestration', 'worker-show', '--environment', environment, '--dispatch', 'ctx_r', '--json']
  ])
  calls.length = 0
  assert.deepEqual(await rpc('worker.focus', { ...focusInput, workspaceId: thread.workspaceId }),
    { switched: 'thread' })
  assert.deepEqual(calls, [
    ['orchestration', 'worker-show', '--environment', environment, '--dispatch', 'ctx_r', '--full', '--json'],
    ...['orca_session_id:s1', 'structworker_a', 'term_final'].map(handle =>
      ['terminal', 'switch', '--environment', environment, '--terminal', handle, '--json'])
  ])
  assert.equal(thread.workspaceId, mock.worker.worktreeId)
  assert.deepEqual(opened, [])
})

test('remote workspace and verified terminal shortcuts use only the matching live Worker', async t => {
  const { rpc, mock, calls, opened } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  mock.worker.terminalId = 'term_known'
  mock.switch = () => switched
  await rpc('snapshot')
  calls.length = 0
  assert.deepEqual(await rpc('order.openWorkspace', { environment, workspaceId: 'id42' }), { switched: 'thread' })
  assert.deepEqual(await rpc('worker.focus', { ...focusInput, terminalId: 'term_known' }), { switched: 'thread' })
  await assert.rejects(rpc('worker.focus', { environment, terminalId: 'term_unlisted' }))
  await assert.rejects(rpc('order.openWorkspace', { environment, workspaceId: 'wrong' }))
  assert.deepEqual(calls.filter(a => a[0] === 'terminal').map(a => field(a, '--terminal')), ['term_known', 'term_known'])
  assert.deepEqual(opened, [])
})

test('remote focus refuses unsafe input, mismatched hosts and demo requests before calling the CLI', async t => {
  const { rpc, calls, opened } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  calls.length = 0
  for (const change of [{ environment: '--json' }, { environment: 'other' }, { environment: 'local' },
    { environment: undefined }, { dispatchId: 'ctx_x --full' }, { terminalId: 'active' },
    { terminalId: 'term_x;id' }, { terminalId: '--help' }, { demoMode: true }, { handle: 'term_x' }])
    await assert.rejects(rpc('worker.focus', { ...focusInput, ...change }))
  await assert.rejects(rpc('order.openWorkspace', { environment: '--help', workspaceId: 'id42' }))
  await rpc('demo.load')
  await assert.rejects(rpc('worker.focus', focusInput))
  await assert.rejects(rpc('order.openWorkspace', { environment, workspaceId: 'id42' }))
  assert.deepEqual(calls, [])
  assert.deepEqual(opened, [])
})

for (const empty of [false, true])
  test('remote non-navigation is localized and private, empty handles = ' + empty, async t => {
    const { rpc, mock, calls, opened } = await fixture(t)
    await rpc('bot.bootstrap', { botId, preset: 'auto' })
    mock.detail.worker.worktreeId = '/private/tree'
    mock.detail.worker.agentTerminalHandle = empty ? '--json' : 'structworker_a'
    mock.detail.dispatch = { assigneeHandle: empty ? '--help' : 'structworker_a',
      processIncarnation: empty ? 'structured:--bad' : 'structured:s1' }
    for (const [locale, pattern] of [['zh', /未能确认/], ['en', /could not confirm/i], ['ja', /確認できません/]]) {
      await assert.rejects(rpc('worker.focus', { ...focusInput, workspaceId: '/private/tree', locale }), err => {
        assert.match(err.message, pattern)
        assert.doesNotMatch(err.message, /private|stderr|term_secret/)
        return true
      })
    }
    assert.equal(calls.filter(a => a[0] === 'terminal').length, empty ? 0 : 6)
    assert.deepEqual(opened, [])
  })

test('remote Config and quick switches save locally with no managed rules and never create one', async t => {
  const { rpc, guard, mock, calls } = await fixture(t)
  mock.directory = parseBots([{ ...bot, linked: [] }], true)
  const { stateFile } = await rpc('bot.attach', { ...(await guard()), botId, mode: 'workflow', environment })
  mock.rules = Array.from({ length: 8 }, (_, i) => ({
    id: 'schedule-' + i, name: 'Scheduled job', enabled: true, bot: { botId, runsIn: 'chat', resultsTo: 'chat' },
    on: [], prompt: 'Unrelated'
  }))
  mock.rules.push({ id: 'foreign', name: 'Relaypod 调度唤醒', enabled: true, bot: { botId: 'other' } })
  mock.rules.push({ id: 'schedule-copy', name: 'Relaypod 调度唤醒', bot: { botId }, on: [], enabled: true })
  const initial = await rpc('snapshot', snapshotArgs)
  assert.equal(initial.bootstrap.automation.exists, false)
  assert.equal(initial.githubStatus.connected, false)
  assert.equal(initial.githubStatus.managedAutomation, null)
  assert.equal(initial.githubStatus.stale, false)
  for (const config of [
    { maxConcurrency: 5, maxAutoRetries: 0, roles: {
      developer: { agent: 'codex', model: 'remote-x', effortMap: { medium: 'high' } }
    } },
    { mode: 'auto' },
    { mergePolicy: 'auto-merge-after-review' }
  ]) {
    const context = await guard()
    calls.length = 0
    mock.offline = 'automations create'
    const result = await rpc('config.save', { ...context, ...(config.roles && { stateFile }), config })
    assert.equal(result.revision, context.revision + 1)
    assert.deepEqual(calls.filter(a => ['webhooks', 'automations'].includes(a[0])).map(a => a.slice(0, 2)).sort(),
      [['automations', 'list'], ['webhooks', 'list']])
  }
  const { config } = readState(stateFile)
  assert.equal(config.roles.developer.model, 'remote-x')
  assert.equal(config.roles.developer.effortMap.medium, 'high')
  assert.equal(config.maxConcurrency, 5)
  assert.equal(config.maxAutoRetries, 0)
  assert.equal(config.mode, 'auto')
  assert.equal(config.mergePolicy, 'auto-merge-after-review')
})

test('remote policy preflight refuses stale, incomplete and inconsistent inventories before any edit', async t => {
  const { rpc, guard, mock, calls } = await fixture(t)
  const { stateFile } = await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const before = readFileSync(stateFile, 'utf8')
  const context = await guard()
  const rule = mock.rules[0]
  for (const change of [{ offline: 'webhooks list' }, { offline: 'automations list' },
    { ruleStatus: { stale: true } }, { ruleStatus: { truncated: true } }, { hookStatus: { stale: true } },
    { ruleStatus: { automations: [{ ...rule, botId: undefined, bot: { botId: 'other' } }] } },
    { ruleStatus: { automations: [null] } }]) {
    Object.assign(mock, { offline: '', ruleStatus: {}, hookStatus: {} }, change)
    calls.length = 0
    await assert.rejects(rpc('config.save', { ...context, config: { mode: 'semi-auto' } }), /查询.*本机配置未保存/)
    assert.equal(readFileSync(stateFile, 'utf8'), before)
    assert.equal(calls.some(a => ['create', 'edit'].includes(a[1])), false)
  }
})

test('paired policy edits confirm both owned rules and report partial failures without committing locally', async t => {
  const { rpc, guard, mock, calls } = await fixture(t)
  const { stateFile } = await rpc('bot.bootstrap', { botId, preset: 'auto' })
  await rpc('github.save', { ...(await guard()), enabled: true, repo: 'org/example',
    events: ['issue_opened'], fromAuthor: null })
  for (const rule of mock.rules) {
    rule.bot = { botId, runsIn: 'chat', resultsTo: 'chat' }
    delete rule.botId
  }
  const context = await guard()
  const before = readFileSync(stateFile, 'utf8')
  const config = { maxConcurrency: 6, mode: 'semi-auto' }
  for (const [failEdit, ignoreEdit, locale, pattern] of [
    ['auto-wake', '', 'zh', /唤醒规则.*本机配置未保存/],
    ['', 'auto-wake', 'en', /wake rule.*local settings/i],
    ['auto-github', '', 'ja', /GitHub.*ローカル設定/],
    ['', 'auto-github', 'zh', /GitHub.*本机配置未保存/]
  ]) {
    Object.assign(mock, { failEdit, ignoreEdit })
    calls.length = 0
    await assert.rejects(rpc('config.save', { ...context, config, locale }), err => {
      assert.match(err.message, pattern)
      assert.doesNotMatch(err.message, /private|stderr/)
      return true
    })
    assert.equal(readFileSync(stateFile, 'utf8'), before)
    assert.equal(calls.some(a => a[1] === 'create'), false)
  }
  mock.ignoreEdit = ''
  calls.length = 0
  await rpc('config.save', { ...context, config })
  assert.deepEqual(calls.filter(a => a[1] === 'edit').map(a => a[4]), ['auto-wake', 'auto-github'])
  for (const rule of mock.rules) assert.match(rule.prompt, /"maxConcurrency":6/)
  assert.match(mock.rules[1].prompt, /"repo":"org\/example"/)
  assert.equal(readState(stateFile).config.maxConcurrency, 6)
})

test('remote policy sync recognizes a renamed webhook by its exact event filter, ignoring unrelated events', async t => {
  const { rpc, guard, mock, calls } = await fixture(t)
  await rpc('bot.attach', { ...(await guard()), botId, mode: 'workflow', environment })
  mock.rules = ['relaypod-extra', 'relaypod'].map((value, i) => ({
    id: 'rule-' + i, enabled: true, name: 'Renamed', bot: { botId },
    on: [{ source: 'webhook', event: 'call', where: [{ path: 'body.source', op: '=', values: [value] }] }]
  }))
  await rpc('config.save', { ...(await guard()), config: { mode: 'auto' } })
  assert.deepEqual(calls.filter(a => ['edit', 'create'].includes(a[1])).map(a => [a[1], a[4]]),
    [['edit', 'rule-1']])
})

test('a shared remote Worktree requires selection of a specific thread', async t => {
  const { rpc, guard, mock, calls } = await fixture(t)
  mock.otherWorkers = [
    { id: 'second', state: 'working', dispatchId: 'ctx_second', title: 'Run', worktreeId: 'id42' }
  ]
  await rpc('bot.attach', { ...(await guard()), botId, mode: 'workflow', environment })
  await assert.rejects(rpc('order.openWorkspace', { environment, workspaceId: 'id42' }), /选择具体线程/)
  assert.equal(calls.some(a => ['switch', 'worker-show'].includes(a[1])), false)
})

test('a GitHub-only board updates the existing prompt without editing triggers or creating a wake rule', async t => {
  const { rpc, guard, mock, calls } = await fixture(t)
  const { stateFile } = await rpc('bot.attach', { ...(await guard()), botId, mode: 'workflow', environment })
  await rpc('github.save', { ...(await guard()), enabled: true, repo: 'org/example',
    events: ['issue_opened'], fromAuthor: null })
  const input = { ...(await guard()), config: { maxConcurrency: 4 } }
  calls.length = 0
  await rpc('config.save', input)
  const writes = calls.filter(a => ['edit', 'create'].includes(a[1]))
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].slice(0, 6), ['automations', 'edit', '--environment', environment, 'auto-github', '--prompt'])
  assert.equal(writes[0].includes('--on'), false)
  assert.equal(mock.hooks.length, 0)
  assert.equal(readState(stateFile).config.maxConcurrency, 4)
})

test('paired bootstrap accepts bare IDs, invalidates a warm empty snapshot and reuses a rule during hook lag', async t => {
  const { rpc, mock, calls } = await fixture(t)
  const input = { botId, environment, preset: 'auto' }
  mock.bare = true
  const owners = []
  mock.gh = owner => { owners.push(owner); return [{ nameWithOwner: owner + '/other' }] }
  await rpc('snapshot')
  assert.equal((await rpc('bot.bootstrap', input)).automationAction, 'created')
  const view = await rpc('snapshot')
  assert.equal(view.bootstrap.skillStatus, 'current')
  assert.equal(view.bootstrap.automation.exists, true)
  assert.deepEqual(view.githubStatus.repoCandidates, ['org/example', 'org/other'])
  await rpc('snapshot')
  await rpc('snapshot', snapshotArgs)
  assert.deepEqual(owners, ['org', 'org'])
  mock.hooks = []
  await rpc('bot.bootstrap', input)
  assert.equal(calls.filter(a => a[1] === 'create').length, 1)
  assert.equal((await rpc('snapshot')).bootstrap.skillStatus, 'current')
  await rpc('demo.load')
  assert.deepEqual((await rpc('snapshot', snapshotArgs)).githubStatus.accounts, ['demo'])
  assert.equal(owners.length, 2)
})

test('paired bootstrap localizes inventory, create, readback and edit failures without leaking CLI output', async t => {
  const { rpc, mock, calls } = await fixture(t)
  const run = locale => rpc('bot.bootstrap', { botId, environment, preset: 'auto', locale })
  const rejects = (locale, pattern) => assert.rejects(run(locale), error => {
    assert.match(error.message, pattern)
    assert.doesNotMatch(error.message, /private|stderr|sensitive/)
    if (locale === 'en') assert.doesNotMatch(error.message, /\p{Script=Han}/u)
    return true
  })
  mock.offline = 'automations list'
  await rejects('zh', /清单查询失败/)
  assert.equal(calls.some(a => a[1] === 'create'), false)
  mock.offline = ''
  mock.failCreate = 'invalid_argument'
  await rejects('en', /create.*wake.*invalid_argument/i)
  mock.failCreate = 'private'
  await rejects('ja', /起動ルール.*作成/)
  mock.failCreate = ''
  mock.lostPrompt = true
  await rejects('zh', /回读核验失败/)
  assert.notEqual((await rpc('snapshot')).bootstrap.skillStatus, 'current')
  mock.failEdit = 'auto-wake'
  await rejects('en', /edit.*wake/i)
  assert.equal(mock.rules.length, 1)
})

test('paired bootstrap verifies the enabled GitHub prompt and refuses unconfirmed updates', async t => {
  const { rpc, guard, mock } = await fixture(t)
  const input = { botId, environment, preset: 'auto' }
  await rpc('bot.bootstrap', input)
  await rpc('github.save', { ...(await guard()), enabled: true, repo: 'org/example',
    events: ['issue_opened'], fromAuthor: null })
  mock.rules[1].prompt = 'old'
  mock.ignoreEdit = 'auto-github'
  await assert.rejects(rpc('bot.bootstrap', input), /回读核验失败/)
  assert.notEqual((await rpc('snapshot')).bootstrap.skillStatus, 'current')
  mock.ignoreEdit = ''
  await rpc('bot.bootstrap', input)
  assert.match(mock.rules[1].prompt, /"repo":"org\/example"/)
  assert.equal((await rpc('snapshot')).bootstrap.skillStatus, 'current')
  assert.equal(mock.rules.length, 2)
})

test('a conflicting webhook or an ambiguous wake inventory blocks bootstrap before any writes', async t => {
  const { rpc, mock, calls } = await fixture(t)
  const input = { botId, environment, preset: 'auto' }
  await rpc('bot.bootstrap', input)
  const rule = mock.rules[0]
  for (const rules of [
    [{ ...rule, bot: { botId: 'other' } }],
    [{ ...rule, on: [{ source: 'webhook', event: 'call', where: 'body.source = another' }] }],
    [rule, { ...rule, id: 'duplicate' }]
  ]) {
    mock.rules = rules
    calls.length = 0
    await assert.rejects(rpc('bot.bootstrap', input), /清单查询失败/)
    assert.equal(calls.some(a => a[1] === 'edit' || a[1] === 'create'), false)
  }
})

const nativeItem = {
  number: 37, version: 6, status: 'needs_you', title: 'Launch',
  lastActivityAt: '2026-01-02T12:00:00Z', chat: 'omit',
  links: [
    { kind: 'dispatch', title: 'Review', state: 'completed', ref: 'ctx_review', private: 'omit' },
    { kind: 'pr', title: 'Changes', state: 'open', ref: 'org/demo#3' }
  ],
  question: {
    eventId: 'e37', asked: { at: '2026-01-02T11:00:00Z' }, gist: 'Context\nline two', text: 'Fallback',
    decisions: [
      { question: 'When?', replies: [{ label: 'Today', description: 'Fast', recommended: true }, { label: 'Later' }] },
      { question: 'Where?', multi: true, replies: [{ label: 'Web' }, { label: 'Mobile' }] }
    ]
  }
}

test('native questions preserve structure on both transports and distinguish fixed approvals', async () => {
  const { createBotRuntimeLoader } = await import('../src/bridge.ts')
  const { projectLocalQuestions } = await import('../src/remote-ledger.ts')
  const open = { ...nativeItem, number: 38, question: { eventId: 'e38', text: 'What next?' } }
  const fixed = { ...nativeItem, question: { eventId: 'e39', decisions: [{
    question: 'Review?', replies: ['批准', '打回重修', '取消工单'].map(label => ({ label }))
  }] } }
  assert.ok(projectItem(fixed, environment).needsYouCard)
  const order = projectItem(nativeItem, environment)
  assert.equal(order.needsYouCard, undefined)
  const q = order.nativeQuestion
  assert.equal(q.itemNumber, 37)
  assert.equal(q.itemVersion, 6)
  assert.equal(q.eventId, 'e37')
  assert.equal(q.askedAt, nativeItem.question.asked.at)
  assert.equal(q.gist, nativeItem.question.gist)
  assert.equal(q.text, 'Fallback')
  assert.deepEqual(q.decisions[0].replies[0], { label: 'Today', detail: 'Fast', recommended: true })
  assert.equal(q.decisions[0].multi, false)
  assert.equal(q.decisions[1].multi, true)
  assert.deepEqual(q.links.map(l => l.title), ['Review', 'Changes'])
  assert.doesNotMatch(JSON.stringify(q), /omit/)
  const items = [nativeItem, open, open]
  const load = createBotRuntimeLoader(async args => {
    if (args[1] === 'item') assert.equal(field(args, '--bot'), 'bot')
    return { ok: true, result: { botId: 'bot', botName: 'Example', items: args[1] === 'item' ? items : [] } }
  })
  const runtime = await load('Example', 'bot')
  assert.deepEqual(runtime.items[0].nativeQuestion, q)
  const state = { ...initialState(), orders: [{ ...projectItem(fixed, environment), id: 'local' }] }
  const projected = projectLocalQuestions(state, runtime.items)
  assert.equal(projected.orders.length, 2)
  assert.equal(projected.orders[0].id, 'local')
  assert.deepEqual(projected.orders[0].nativeQuestion, q)
  assert.ok(state.orders[0].needsYouCard)
  assert.equal(state.orders[0].nativeQuestion, undefined)
  assert.deepEqual(projected.orders[1].nativeQuestion.decisions, [])
  assert.equal(projected.orders[1].nativeQuestion.text, 'What next?')
})

test('answer verifies live Item and builds bounded, clean answers from authoritative labels', async t => {
  const { rpc, mock, deliveries, calls } = await fixture(t)
  mock.items = [nativeItem]
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const { revision, focusRevision, stateFile: sourceFile } = await rpc('snapshot')
  const data = {
    revision, focusRevision, sourceFile, demo: false, botId, environment,
    itemNumber: 37, questionEventId: 'e37',
    answers: [{ choices: [2], text: 'a\n\0b' + 'x'.repeat(2200) }, { choices: [1, 2], text: 'also here' }]
  }
  const send = patch => rpc('item.answer', { ...data, ...patch })
  await assert.rejects(send(), /Webhook/)
  await rpc('webhook.save', { url: 'https://example.test/hook' })
  for (const patch of [{ demoMode: true }, { revision: -1 }, { focusRevision: -1 }, { botId: 'other' },
    { questionEventId: 'stale' }, { itemNumber: 99 }, { note: 'forged' }, { answers: [] },
    ...[[1, 2], [0], [3], ['1'], []].map(choices => ({ answers: [{ choices, text: '' }, data.answers[1]] }))])
    await assert.rejects(send(patch))
  mock.items = [{ ...nativeItem, status: 'in_progress' }]
  await assert.rejects(send())
  mock.items = [{ ...nativeItem, question: { ...nativeItem.question, eventId: 'e38' } }]
  await assert.rejects(send())
  assert.equal(deliveries.length, 0)
  mock.items = [nativeItem]
  mock.failPost = true
  await assert.rejects(send(), e => !/secret URL/.test(e.message))
  mock.failPost = false
  assert.deepEqual(await send(), { sent: true })
  const [body] = deliveries
  assert.deepEqual(body, { source: 'relaypod', intent: 'answer', itemNumber: 37, questionEventId: 'e37', note: body.note })
  assert.match(body.note, /^\[item:#37 event:e37\].*2.*Later.*1.*Web.*2.*Mobile/)
  assert.match(body.note, /a +b/)
  assert.match(body.note, /also here/)
  assert.doesNotMatch(body.note, /[\x00-\x1f]/)
  assert.ok(body.note.length <= 2000 && body.note.length > 1000)
  await rpc('demo.load')
  const before = calls.length
  await assert.rejects(send({ demo: true }))
  await rpc('snapshot')
  assert.equal(calls.length, before)
  assert.equal(deliveries.length, 1)
})

test('remote handle cache evicts oldest entries at 64', async () => {
  const calls = []
  const host = remoteHosts(async args => {
    calls.push(args)
    return { result: { worker: { dispatchId: field(args, '--dispatch') } } }
  })(botId, environment, parseBots([bot], true))
  for (let n = 0; n <= 64; n++) await host.worker('ctx_' + n)
  await host.worker('ctx_64')
  assert.equal(calls.length, 65)
  await host.worker('ctx_0')
  assert.equal(calls.length, 66)
})

test('paired activity arrives on the next frame and missing wake fields are upgraded in place', async t => {
  const { rpc, mock, calls } = await fixture(t)
  mock.worker.startedAt = Date.now() - 3600000
  mock.detail.worker.progressNote = 'Checking'
  mock.detail.worker.progressUpdatedAt = Date.now()
  const setup = { botId, preset: 'auto' }
  await rpc('bot.bootstrap', setup)
  const first = await rpc('snapshot')
  assert.equal(first.bootstrap.automation.policyStatus, 'current')
  assert.equal(first.roleThreads.reviewer[0].startedAt, mock.worker.startedAt)
  assert.match(mock.rules[0].prompt, /wake:v3[^]*intent=answer.*最高优先级.*item show.*下一条命令.*item set <itemNumber> --status in-progress/)
  mock.rules[0].on[0].pick.pop()
  const next = await rpc('snapshot', { refreshBootstrap: true })
  assert.equal(next.roleThreads.reviewer[0].progressNote, 'Checking')
  assert.equal(next.bootstrap.automation.policyStatus, 'outdated')
  assert.equal(calls.filter(a => a[1] === 'worker-show').length, 1)
  assert.equal((await rpc('bot.bootstrap', setup)).automationAction, 'updated')
  mock.rules[0].prompt = mock.rules[0].prompt.replace('wake:v3', 'wake:v2')
  assert.equal((await rpc('snapshot', { refreshBootstrap: true })).bootstrap.automation.policyStatus, 'outdated')
  assert.equal((await rpc('bot.bootstrap', setup)).automationAction, 'updated')
  assert.equal((await rpc('snapshot')).bootstrap.automation.policyStatus, 'current')
  assert.equal(mock.rules.length, 1)
  assert.equal(mock.hooks.length, 1)
})

test('refreshItems bypasses paired Item cache', async t => {
  const { rpc, mock } = await fixture(t)
  mock.items = [nativeItem]
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  assert.ok((await rpc('snapshot')).orders[0].nativeQuestion)
  mock.items = []
  assert.ok(!(await rpc('snapshot', { refreshItems: true })).orders.some(o => o.nativeQuestion))
})

test('scoped reads skip setup, share host lists and never cascade a GitHub refresh', async t => {
  const { rpc, calls, mock } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  calls.length = 0
  const count = (cmd, op) => calls.filter(a => a[0] === cmd && a[1] === op).length
  for (const view of ['map', 'loop']) {
    const board = await rpc('snapshot', { view })
    assert.equal(board.bootstrap.workflowBound, true)
    assert.ok(!board.githubStatus && !board.bootstrap.repoCandidates)
  }
  assert.equal(count('webhooks', 'list') + count('repo', 'list') + count('automations', 'list'), 0)
  const config = await rpc('snapshot', { view: 'config', includeGithub: true })
  assert.deepEqual(config.githubStatus.repoEntries.map(r => r.nameWithOwner), ['org/example'])
  assert.equal(config.githubStatus.repoCandidates, undefined)
  assert.equal(count('repo', 'list'), 1)
  assert.equal(count('automations', 'list'), 1)
  assert.equal(count('webhooks', 'list'), 1)
  calls.length = 0
  const legacy = await rpc('snapshot', { refreshGithub: true })
  assert.deepEqual(legacy.githubStatus.repoCandidates, ['org/example'])
  assert.equal(count('automations', 'list'), 1)
  assert.ok(calls.every(a => ['repo', 'automations'].includes(a[0])))
  mock.offline = 'bot item'
  const offline = await rpc('snapshot', { view: 'map', refreshItems: true })
  assert.equal(offline.liveBotWork.stale, true)
  mock.offline = ''
  const recovered = await rpc('snapshot', { view: 'map', refreshItems: true, ifNoneMatch: offline.etag })
  assert.equal(recovered.liveBotWork.stale, false)
})

test('history keeps exact counts, pins released trees and guards paged archive by snapshot', async t => {
  const { rpc, mock } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  mock.items = Array.from({ length: 200 }, (_, i) => ({
    number: 1000 + i, title: 'Done ' + i, status: 'done', updatedAt: Date.now() - (200 - i) * 1000
  }))
  mock.items.push({ ...decision, description: '' })
  const view = await rpc('snapshot', { view: 'map' })
  assert.equal(view.stats.merged, 201)
  assert.equal(view.stats.mergeWindows.all.total, 201)
  assert.equal(view.mergedTotal, 201)
  assert.equal(view.mergedTruncated, true)
  assert.equal(view.orders.length, 22)
  assert.ok(view.orders.some(o => o.orcaItemNumber === 90 && o.worktreeStillAlive))
  assert.deepEqual(view.orders.filter(o => o.stage === 'merged').slice(0, 20).map(o => o.orcaItemNumber),
    Array.from({ length: 20 }, (_, i) => 1199 - i))
  const request = { demo: false, sourceFile: view.stateFile, revision: view.revision, archiveToken: view.archiveToken }
  const all = await rpc('orders.archive', request)
  assert.equal(all.total, 180)
  assert.equal(new Set([...view.orders, ...all.orders].map(o => o.id)).size, 202)
  assert.deepEqual((await rpc('orders.archive', { ...request, offset: 7, limit: 6 })).orders, all.orders.slice(7, 13))
  assert.deepEqual(await rpc('snapshot', { view: 'map', ifNoneMatch: view.etag }),
    { unchanged: true, etag: view.etag })
  mock.items[0].title = 'Updated'
  const changed = await rpc('snapshot', { view: 'loop', refreshItems: true, ifNoneMatch: view.etag })
  assert.notEqual(changed.archiveToken, view.archiveToken)
  await assert.rejects(rpc('orders.archive', request))
  await assert.rejects(rpc('orders.archive', { ...request, archiveToken: changed.archiveToken, demoMode: true }))
  await rpc('demo.load')
  await assert.rejects(rpc('orders.archive', request))
})

test('four completed progress probes trigger one debounced panel notification', async t => {
  const { rpc, mock } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const probes = []
  mock.activity = dispatchId => {
    probes.push(dispatchId)
    return { worker: { dispatchId, progressNote: 'Checking' } }
  }
  mock.otherWorkers = [1, 2, 3].map(n => ({
    id: 's' + n, title: 'Worker ' + n, dispatchId: 'ctx_' + n, state: 'working'
  }))
  const posts = []
  mock.post = (name, data) => { if (data.progress) posts.push(name) }
  await rpc('snapshot', { view: 'map' })
  assert.equal(probes.length, 4)
  assert.equal(posts.length, 0)
  await new Promise(resolve => setTimeout(resolve, 160))
  assert.deepEqual(posts, ['factory.updated'])
  assert.equal((await rpc('snapshot', { view: 'map' })).roleThreads.reviewer[0].progressNote, 'Checking')
})

test('remote steering never joins an outstanding worker inventory poll', async t => {
  const { rpc, mock, calls } = await fixture(t)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const pending = Promise.withResolvers()
  const started = Promise.withResolvers()
  mock.work = () => {
    started.resolve()
    return pending.promise
  }
  const poll = rpc('snapshot', { view: 'map' })
  await started.promise
  mock.work = () => ({ result: { items: [] } })
  try {
    await assert.rejects(rpc('worker.steer', { dispatchId: 'ctx_r', message: 'Review', environment }))
    assert.equal(calls.filter(args => args[1] === 'work').length, 2)
    assert.ok(!calls.some(args => args[1] === 'send'))
  } finally {
    pending.resolve({ result: { items: [{ id: 's', dispatchId: 'ctx_r', title: 'Review', state: 'working' }] } })
    await poll
  }
})

test('expired remote views return unchanged while changes, failures and recovery publish once each', async t => {
  const { rpc, mock, calls } = await fixture(t)
  let now = Date.now()
  t.mock.method(Date, 'now', () => now)
  await rpc('bot.bootstrap', { botId, preset: 'auto' })
  const view = () => rpc('snapshot', { view: 'loop' })
  const first = await view()
  let pushes = 0
  mock.post = (_, data) => { if (data.revalidated) pushes++ }
  const poll = async previous => {
    now += 5000
    const start = calls.length
    const reply = await rpc('snapshot', { view: 'map', ifNoneMatch: previous.etag })
    assert.deepEqual(reply, { unchanged: true, etag: previous.etag, revalidating: true })
    await new Promise(resolve => setTimeout(resolve, 45))
    assert.equal(calls.slice(start).filter(args => args[1] === 'work').length, 1)
    return view()
  }
  mock.items = [{ ...decision, title: 'After' }]
  const changed = await poll(first)
  assert.equal(changed.orders[0].title, 'After')
  assert.equal(pushes, 1)
  mock.offline = 'bot item'
  const stale = await poll(changed)
  assert.ok(stale.liveBotWork.stale)
  assert.equal(stale.orders[0].title, 'After')
  assert.equal(pushes, 2)
  mock.offline = ''
  const fresh = await poll(stale)
  assert.equal(fresh.liveBotWork.stale, false)
  assert.equal(pushes, 3)
  await poll(fresh)
  assert.equal(pushes, 3)
})
