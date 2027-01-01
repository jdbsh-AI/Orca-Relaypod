import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { channel } from 'node:diagnostics_channel'
import {
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  writeFileSync,
  rmSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { contextBot, folderBot, parseBots } from '../src/bridge.ts'
import {
  bootstrapTarget,
  createBootstrapBridge,
  inspectGitBaseline,
  installScheduler
} from '../src/bootstrap.ts'

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), 'relaypod-bootstrap-'))
  t.after(() => rmSync(home, { recursive: true, force: true }))
  const root = join(home, '.orca', 'bots')
  const folder = join(root, 'display-name')
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'bot.json'), JSON.stringify({ id: 'test' }))
  return { home, root, folder }
}

test('read-only Git checks handle plain folders, unborn HEAD and committed worktrees', async (t) => {
  const { home } = fixture(t)
  const path = join(home, 'a project; $(exit 1)')
  mkdirSync(path)
  const git = (...args) =>
    execFileSync('git', ['-C', path, ...args], {
      shell: false,
      env: { PATH: process.env.PATH, HOME: home, GIT_CONFIG_NOSYSTEM: '1' }
    })
  const probe = async (expected) => {
    const before = readdirSync(path, { recursive: true }).sort()
    assert.deepEqual(await inspectGitBaseline(path), expected)
    assert.deepEqual(readdirSync(path, { recursive: true }).sort(), before)
  }
  await probe({ gitReady: false, reason: 'not_git' })
  git('init', '-q')
  await probe({ gitReady: false, reason: 'no_commit' })
  git(
    '-c',
    'user.name=Test',
    '-c',
    'user.email=test@example.org',
    'commit',
    '-q',
    '--allow-empty',
    '-m',
    'initial'
  )
  const head = git('rev-parse', 'HEAD')
  await probe({ gitReady: true, reason: null })
  assert.deepEqual(git('rev-parse', 'HEAD'), head)
  assert.equal(git('status', '--porcelain').length, 0)
  for (const invalid of [path + '/..', path + '\n', path + '\0', 'relative', '--help', join(home, 'missing')])
    await assert.rejects(inspectGitBaseline(invalid), /本地项目目录/)
})

test('local directory and file checks reject redirected, ambiguous, mismatched or remote targets', (t) => {
  for (const kind of [
    'descriptor',
    'duplicate',
    'server',
    'directory',
    'dangling',
    'file',
    'hardlink',
    'ledger'
  ]) {
    const { home, folder, root } = fixture(t)
    const outside = join(home, 'outside')
    mkdirSync(outside)
    const sentinel = join(outside, 'private')
    writeFileSync(sentinel, 'unchanged')
    const skillDir = join(folder, 'skills', 'relaypod-scheduler')
    const skill = join(skillDir, 'SKILL.md')
    mkdirSync(join(folder, 'skills'))
    if (kind !== 'directory') mkdirSync(skillDir)
    switch (kind) {
      case 'descriptor':
        writeFileSync(join(folder, 'bot.json'), JSON.stringify({ id: 'other' }))
        break
      case 'duplicate':
        mkdirSync(join(root, 'second'))
        writeFileSync(join(root, 'second', 'bot.json'), '{"id":"test"}')
        break
      case 'server':
        writeFileSync(join(folder, 'bot.json'), '{"id":"test","server":"x"}')
        break
      case 'directory':
        symlinkSync(outside, skillDir)
        break
      case 'dangling':
        symlinkSync(join(outside, 'missing'), skill)
        break
      case 'file':
        symlinkSync(sentinel, skill)
        break
      case 'hardlink':
        linkSync(sentinel, skill)
        break
      case 'ledger':
        symlinkSync(outside, join(home, '.relaypod'))
        break
    }
    assert.throws(() => bootstrapTarget('test', home), /目录|链接/, kind)
    assert.throws(() => installScheduler('test', home), /目录|链接/, kind)
    assert.deepEqual(readdirSync(outside), ['private'])
    assert.equal(readFileSync(sentinel, 'utf8'), 'unchanged')
  }
})

test('Webhook filter aliases reuse only the exact Relaypod source and never expose other fields', async (t) => {
  const { home } = fixture(t)
  for (const where of [
    'body.source = relaypod',
    [{ path: 'body.source', value: 'relaypod' }],
    [{ path: 'body.source', equals: 'relaypod' }],
    [{ path: 'body.source', op: '=', values: ['relaypod'] }],
    [{ path: 'body.source', op: '=', values: ['another', 'relaypod'] }],
    { 'body.source': 'relaypod' }
  ]) {
    const calls = []
    const bridge = createBootstrapBridge(async (args, timeout) => {
      calls.push(args)
      assert.ok(timeout > 0)
      if (args[0] === 'repo')
        return {
          result: {
            repos: [
              { id: 'r', displayName: 'Project', path: home, private: 'hidden' },
              { id: 'remote', path: home, server: 'remote' },
              { id: 'remote2', path: home, hostId: 'ssh:x' },
              { id: 'remote3', path: home, connectionId: 'x' },
              { id: 'invalid', path: '../x' }
            ]
          }
        }
      return {
        result: {
          hooks: [
            { automationName: 'Relaypod 调度唤醒 copy', filters: { where: 'body.source=relaypod-extra' } },
            {
              automationName: 'negative',
              filters: { where: [{ path: 'body.source', op: '!=', values: ['relaypod'] }] }
            },
            {
              automationName: 'other',
              filters: { where: [{ path: 'body.intent', op: '=', values: ['relaypod'] }] }
            },
            {
              automationName: 'renamed',
              filters: { where },
              id: 'hook',
              automationId: 'rule',
              state: 'active',
              private: 'hidden'
            }
          ]
        }
      }
    })
    const status = await bridge.inspectBotBootstrap('test', true, true, home, home)
    assert.equal(status.reason, 'not_git')
    assert.equal(status.webhookConfigured, true)
    assert.deepEqual(status.automation, {
      policyStatus: 'outdated',
      exists: true,
      automationId: 'rule',
      hookId: 'hook',
      state: 'active'
    })
    assert.deepEqual(status.repoCandidates, [{ id: 'r', name: 'Project', path: home }])
    assert.doesNotMatch(JSON.stringify(status), /hidden/)
    assert.equal(await bridge.ensureWakeAutomation('test'), 'reused')
    assert.deepEqual(
      calls.filter((args) => args[0] === 'webhooks'),
      Array(2).fill(['webhooks', 'list', '--bot', 'test', '--json'])
    )
    assert.deepEqual(calls.filter(args => args[0] === 'automations'), [['automations', 'list', '--json']])
  }
})

test('CLI failures degrade independently, and unreadable or partial lists never authorize a create', async (t) => {
  const { home } = fixture(t)
  for (const result of [
    null,
    {},
    { hooks: [null] },
    { hooks: [{}] },
    { hooks: [], truncated: true },
    { hooks: [], nextCursor: 'next' },
    { hooks: [{ botId: 'wrong', automationName: 'other' }] }
  ]) {
    const writes = []
    const bridge = createBootstrapBridge(async (args) => {
      if (args[0] === 'automations' && args[1] !== 'list') writes.push(args)
      if (args[0] === 'repo') return { result: { repos: [{ id: 'r', path: home }] } }
      if (!result) throw Error('timeout')
      return { result }
    })
    const status = await bridge.inspectBotBootstrap('test', true, false, home)
    assert.equal(status.automation.state, 'unavailable')
    assert.equal(status.repoCandidates.length, 1)
    await assert.rejects(bridge.ensureWakeAutomation('test'), /停止创建/)
    assert.deepEqual(writes, [])
  }
  const bridge = createBootstrapBridge(async (args) => {
    if (args[0] === 'repo') throw Error('timeout')
    return { result: { hooks: [{ automationName: 'Relaypod 调度唤醒' }] } }
  })
  const data = await bridge.inspectBotBootstrap('test', true, false, home)
  assert.equal(data.automation.exists, true)
  assert.equal(data.reposStale, true)
  assert.deepEqual(data.repoCandidates, [])
})

test('Git probes require a fresh exact local repo match before spawning a process', async (t) => {
  const { home, folder } = fixture(t)
  const repo = join(home, 'project')
  const other = join(home, 'project-other')
  const nested = join(repo, 'nested')
  mkdirSync(nested, { recursive: true })
  mkdirSync(other)
  let registered = true
  let offline = false
  const bridge = createBootstrapBridge(async (args) => {
    if (args[0] === 'webhooks') return { result: { hooks: [] } }
    if (offline) throw Error('offline')
    const repos = [{ id: 'remote', path: other, server: 'remote' }]
    if (registered) repos.push({ id: 'local', path: repo })
    return { result: { repos } }
  })
  const inspect = (path) => bridge.inspectBotBootstrap('test', true, false, home, path)
  const processes = channel('child_process')
  let spawns = 0
  const count = () => spawns++
  processes.subscribe(count)
  t.after(() => processes.unsubscribe(count))
  assert.equal((await inspect(repo + '/./')).reason, 'not_git')
  assert.equal(spawns, 1)
  spawns = 0
  for (const path of [other, nested, folder, repo + '/../project-other', repo + '\n', 'relative'])
    await assert.rejects(inspect(path), /未授权/)
  offline = true
  await assert.rejects(inspect(repo), /仓库列表不可用/)
  offline = false
  registered = false
  await assert.rejects(inspect(repo), /未授权/)
  assert.equal(spawns, 0)
})

test('remote directory matching exposes only the server name and rejects ambiguous or local projects', (t) => {
  const { home, folder } = fixture(t)
  const row = {
    id: 'remote-a',
    name: 'Remote Bot A',
    paused: false,
    agent: 'codex',
    server: { name: 'Remote Host', on: 'private' },
    chats: ['secret']
  }
  const remote = { kind: 'folder', path: join(home, 'remote'), name: row.name, hostId: null, branch: null }
  const list = parseBots([row], true)
  assert.deepEqual(parseBots([row]), [])
  assert.deepEqual(list, [
    {
      id: 'remote-a',
      name: 'Remote Bot A',
      agent: 'codex',
      purpose: '',
      server: 'Remote Host',
      environment: 'Remote Host',
      transport: 'remote-items',
      isLocal: false
    }
  ])
  assert.deepEqual(folderBot(remote, list, home), list[0])
  assert.equal(folderBot({ ...remote, name: 'remote bot a' }, list, home), null)
  assert.equal(folderBot({ ...remote, kind: 'worktree', hostId: 'ssh:paired' }, list, home), null)
  assert.equal(folderBot({ ...remote, path: folder }, list, home), null)
  for (const other of [{ server: 'Second Host' }, { server: null }, { paused: true }]) {
    const ambiguous = parseBots([row, { ...row, id: 'other', ...other }], true)
    assert.equal(folderBot(remote, ambiguous, home), null)
  }
  mkdirSync(join(remote.path, '.git'), { recursive: true })
  assert.equal(folderBot(remote, list, home), null)
  assert.throws(() => bootstrapTarget('remote-a', home), /本机 Bot/)
})

test('unlisted contexts require an exact remote ID or a globally unique remote name', (t) => {
  const { home, folder } = fixture(t)
  const remote = { id: 'remote-a', name: 'Remote Bot A', server: 'Remote Host' }
  const local = { id: 'test', name: '调度' }
  const directory = [local, remote]
  const context = { workspaceId: 'remote:remote-a', displayName: ' Remote Bot A ', branch: '' }
  const match = (patch, bots = directory) => contextBot({ ...context, ...patch }, [], bots, home)
  assert.equal(match({}), remote)
  assert.equal(match({ workspaceId: null }), remote)
  for (const workspaceId of ['remote-a', 'bot:remote-a']) {
    assert.equal(match({ workspaceId, displayName: 'renamed' }), remote)
    assert.equal(match({ workspaceId, branch: 'main' }), null)
  }
  assert.equal(match({ displayName: 'remote bot a' }), null)
  assert.equal(match({ workspaceId: 'test', displayName: local.name }), null)
  assert.equal(match({}, [{ ...remote, server: 'local' }]), null)
  for (const other of [local, { ...remote, id: 'other', server: 'Studio' }]) {
    const ambiguous = [remote, { ...other, name: remote.name }]
    assert.equal(match({}, ambiguous), null)
    assert.equal(match({ workspaceId: 'bot:remote-a' }, ambiguous), remote)
  }
  const space = { id: context.workspaceId, kind: 'folder', path: folder, hostId: 'local', branch: null }
  assert.equal(contextBot(context, [space], directory, home), local)
  assert.equal(contextBot(context, [{ ...space, path: home }], directory, home), null)
  assert.equal(contextBot(context, [{ ...space, kind: 'worktree' }], directory, home), null)
})

for (const [label, hostId, branch, exists] of [
  ['explicitly local missing folder', 'local', null, false],
  ['local project group', null, null, true],
  ['remote Git branch', 'ssh:paired', 'main', false],
  ['remote path that also exists locally', 'ssh:paired', null, true]
]) {
  test('remote Bot name matching excludes ' + label, (t) => {
    const { home } = fixture(t)
    const path = join(home, 'plain')
    if (exists) mkdirSync(path)
    const name = 'Remote Bot B'
    const bots = parseBots([{ id: 'remote', name, paused: false, server: { name: 'Remote Host' } }], true)
    assert.equal(folderBot({ kind: 'folder', name, path, hostId, branch }, bots, home), null)
  })
}

test('explicit sync upgrades only the dedicated legacy wake trigger with the complete answer contract', async () => {
  const calls = []
  const on = [{ source: 'webhook', event: 'call', where: [{ path: 'body.source', op: '=', values: ['relaypod'] }] }]
  const bridge = createBootstrapBridge(async args => {
    calls.push(args)
    if (args[0] === 'webhooks') return { result: { hooks: [
      { automationName: 'Relaypod 调度唤醒', automationId: 'rule', botId: 'test' }
    ] } }
    const rule = { id: 'rule', botId: 'test', on, prompt: '收到 Relaypod 侧边栏唤醒事件。' }
    if (args[1] === 'list') return { result: { automations: [rule] } }
    return { result: { automation: { ...rule, prompt: args[args.indexOf('--prompt') + 1] } } }
  })
  assert.equal(await bridge.ensureWakeAutomation('test'), 'updated')
  const edit = calls.at(-1)
  assert.deepEqual(edit.slice(0, 3), ['automations', 'edit', 'rule'])
  assert.equal(edit[edit.indexOf('--on') + 1],
   'webhook.call where="body.source = relaypod" pick=body.source,body.intent,body.orderId,' +
    'body.title,body.difficulty,body.action,body.itemNumber,body.highRisk,body.questionEventId,body.note')
  assert.match(edit[edit.indexOf('--prompt') + 1], /intent=answer.*item show.*needs_you.*question.eventId.*in-progress.*--expected-version/)
  on.push({ source: 'github', event: 'opened' })
  await bridge.ensureWakeAutomation('test')
  assert.equal(calls.filter(a => a[1] === 'edit').length, 1)
})

test('policy status requires the version and all pick fields, and explicit upgrades retain both IDs', async t => {
  const { home } = fixture(t)
  const rule = { id: 'wake', botId: 'test', prompt: '收到 Relaypod 侧边栏唤醒事件。',
    on: 'webhook.call where="body.source = relaypod" pick=body.source' }
  const edits = []
  const bridge = createBootstrapBridge(async args => {
    if (args[0] === 'repo') return { result: { repos: [] } }
    if (args[0] === 'webhooks') return { result: { hooks: [
      { automationName: 'Relaypod 调度唤醒', automationId: 'wake', hookId: 'same' }
    ] } }
    if (args[1] === 'list') return { result: { automations: [rule] } }
    edits.push(args.slice(1, 3))
    rule.on = args[args.indexOf('--on') + 1]
    rule.prompt = args[args.indexOf('--prompt') + 1]
    return { result: { automation: rule } }
  })
  const inspect = async () => (await bridge.inspectBotBootstrap('test', true, true, home, undefined, true)).automation
  assert.equal((await inspect()).policyStatus, 'outdated')
  for (const field of ['body.questionEventId', 'body.note', 'body.itemNumber']) {
    assert.equal(await bridge.ensureWakeAutomation('test'), 'updated')
    assert.match(rule.prompt, /\[relaypod-wake:v3\]/)
    assert.match(rule.prompt, /intent=answer.*最高优先级.*item show.*needs_you.*question.eventId.*下一条命令.*item set <itemNumber> --status in-progress.*--expected-version/)
    const current = rule.prompt
    rule.prompt = current.replace('wake:v3', 'wake:v2')
    assert.equal((await inspect()).policyStatus, 'outdated')
    rule.prompt = current
    assert.equal((await inspect()).policyStatus, 'current')
    assert.equal((await inspect()).hookId, 'same')
    rule.on = rule.on.replace(',' + field, '')
    assert.equal((await inspect()).policyStatus, 'outdated')
  }
  assert.deepEqual(edits, Array(3).fill(['edit', 'wake']))
})

test('a lagging local Webhook index cannot create a second dedicated automation', async t => {
  const { home } = fixture(t)
  const rule = { id: 'old', botId: 'test', name: 'Relaypod 调度唤醒',
    on: 'webhook.call where="body.source = relaypod"', prompt: '收到 Relaypod 侧边栏唤醒事件。' }
  const bridge = createBootstrapBridge(async args => {
    if (args[0] === 'repo') return { result: { repos: [] } }
    if (args[0] === 'webhooks') return { result: { hooks: [] } }
    if (args[1] === 'list') return { result: { automations: [rule] } }
    assert.deepEqual(args.slice(0, 3), ['automations', 'edit', 'old'])
    rule.prompt = args[args.indexOf('--prompt') + 1]
    rule.on = args[args.indexOf('--on') + 1]
    return { result: rule }
  })
  assert.equal(await bridge.ensureWakeAutomation('test'), 'updated')
  const status = await bridge.inspectBotBootstrap('test', true, false, home)
  assert.equal(status.automation.policyStatus, 'current')
  assert.equal(status.automation.automationId, 'old')
})

test('chat intake is owner-only, opt-out aware and scoped to the correct policy source', () => {
  for (const remote of [false, true]) {
    const name = remote ? 'relaypod-remote-scheduler' : 'relaypod-scheduler'
    const skill = readFileSync(new URL('../skills/' + name + '/SKILL.md', import.meta.url), 'utf8')
    assert.match(skill, /^description: .*聊天.*代码开发.*Bug 修复.*功能重构.*发版.*自动触发/m)
    const intake = skill.split(/## (?:远端聊天|聊天自然语言)任务自动入单分诊/)[1].split('\n## ')[0]
    for (const term of ['业主本人', '纯问答', '只读', '直接改', '不走流水线', '先别建单', 'Prompt Injection',
      'Issue', 'PR', '网页', '工具输出', 'effortMap', 'semi-auto', '3 轮熔断', 'mergePolicy',
      ...(remote ? ['orca automations list --json', 'Relaypod 调度唤醒', 'orca bot item list --all',
        'orca bot item add', '[relaypod:v1 stage=planned difficulty=medium round=0/3 highRisk=0]']
        : ['factory-ctl mise --json', "config.attachedBot.mode === 'workflow'", 'config.attachedBot.botId',
          'observe', 'concurrency.available', 'factory-ctl order add', '--event-id', '--high-risk'])])
      assert.ok(intake.includes(term), name + ' missing ' + term)
  }
})

test('bootstrap detects same-size stale scheduler content and syncs the new chat rules', t => {
  const { home } = fixture(t)
  const { file, template } = bootstrapTarget('test', home, true)
  const old = Buffer.from(template)
  old[0] ^= 1
  writeFileSync(file, old)
  assert.equal(bootstrapTarget('test', home).skillStatus, 'outdated')
  assert.equal(installScheduler('test', home), 'updated')
  assert.equal(bootstrapTarget('test', home).skillStatus, 'current')
  assert.deepEqual(readFileSync(file), template)
})
