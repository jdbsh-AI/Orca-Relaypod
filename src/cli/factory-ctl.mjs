#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { randomUUID } from 'node:crypto'
import {
  botStatePath,
  buildMiseSnapshot,
  concurrency,
  reconcileDiagnostics,
  readState,
  statePath,
  stats,
  updateState
} from '../core/store.ts'
import { adoptWorktreeOrder, changeConfig, transition } from '../core/state-machine.ts'
import { check, configure } from '../core/effort-router.ts'
import { activeDispatches, loadBotRuntime, loadBots, loadModels, localRecord, localWorkspaces } from '../bridge.ts'

const options = {}
const product = 'Relaypod'
const usage = [
  'node src/cli/factory-ctl.mjs <command> [--bot <botId>] [--state <path>] [--json] [--full]',
  '--full  工单写入与 order list 返回完整履历，order show 默认完整',
  'init | status | mise | reconcile --json',
  'reconcile <id> --kind missing_worktree|stale_dispatch --action needs-you|planned|complete|cancel --revision <n>',
  'order add --title <title> [--difficulty easy|medium|hard] [--high-risk] | order list | order show <id>',
  'order adopt --title <title> --workspace-id <id> --branch <branch> [--name <name>] [--path <path>] [--host <host>] [--difficulty <level>] [--high-risk]',
  'stage start <id> --role developer --difficulty <level> [--worktree <id>] [--dispatch <id>]',
  'stage bind <id> --dispatch <id>',
  'stage fail <id> --kind transient_retryable|hard_blocker|warning_degrade --summary <text> [--event-id <id>] [--revision <n>]',
  'stage submit <id> --sha <sha>',
  'stage review|accept <id> --verdict pass|reject --summary <text> [--sha <sha>] [--event-id <id>]',
  'stage needs-you-cmd <id> [--item <n>] --json',
  'stage link-item <id> --item <n>',
  'stage resolve <id> --action approve|rework|cancel [--note <text>]',
  'stage merge <id> --sha <approvedSha>',
  'config show | config set [--max-concurrency 1-6] [--max-auto-retries 0-3] [--mode semi-auto|auto] [--merge-policy manual-pr|auto-merge-after-review]',
  'RELAYPOD_STATE_FILE → ORCA_FACTORY_STATE_FILE → --state → --bot → ~/.relaypod/state.json'
]
options.help = { type: 'boolean', short: 'h' }
for (const key of [
  'bot',
  'state',
  'workspace-id',
  'branch',
  'path',
  'host',
  'name',
  'title',
  'difficulty',
  'role',
  'worktree',
  'dispatch',
  'sha',
  'effort',
  'action',
  'item',
  'note',
  'verdict',
  'summary',
  'event-id',
  'revision',
  'mode',
  'merge-policy',
  'max-review-rounds',
  'max-concurrency',
  'max-auto-retries',
  'kind',
  'agent',
  'model',
  'easy',
  'medium',
  'hard'
])
  options[key] = { type: 'string' }
for (const key of ['tag', 'feedback']) options[key] = { type: 'string', multiple: true }
for (const key of ['json', 'full', 'high-risk', 'escalate']) options[key] = { type: 'boolean' }

function summarizeOrder({ history, reviews, tags, createdAt, updatedAt, ...order }) {
  return {
    ...order,
    historyCount: history.length,
    reviewCount: reviews.length,
    lastAction: history.at(-1),
    lastReview: reviews.at(-1)
  }
}

function itemNumber(value) {
  check(/^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value)), '请指定正整数 --item')
  return Number(value)
}

function decisionCommand(order, requested) {
  const card = order?.needsYouCard
  check(order?.stage === 'needs-you' && !order.cancelledAt && card, '当前无待确认决策')
  const item = requested === undefined ? card.orcaItemNumber : itemNumber(requested)
  check(card.orcaItemNumber == null || card.orcaItemNumber === item, '当前决策已绑定其他 Item')
  const { context: comment, question: ask } = card
  const options = card.options.map(({ label, detail }) => (detail ? label + ' | ' + detail : label))
  const recommended = card.options.findIndex((o) => o.recommended) + 1 || null
  const argv = [
    'bot',
    'item',
    'set',
    String(item ?? '<n>'),
    '--status',
    'needs-you',
    '--comment',
    comment,
    '--ask',
    ask,
    ...options.flatMap((option) => ['--option', option])
  ]
  if (recommended) argv.push('--recommended', String(recommended))
  return { comment, ask, options, recommended, argv }
}

async function main() {
  const { positionals, values: v } = parseArgs({ options, allowPositionals: true })
  const [group, sub, id, value] = positionals
  if (v.help || group === 'help') return { usage }
  const command = ['stage', 'order', 'config'].includes(group) ? group + ' ' + sub : group
  const botFile = v.bot === undefined ? undefined : botStatePath(v.bot)
  const file = statePath(
    process.env.RELAYPOD_STATE_FILE || process.env.ORCA_FACTORY_STATE_FILE || v.state || botFile
  )
  const state = readState(file)
  const attached = state.config.attachedBot
  check(!attached || !v.bot || attached.botId === v.bot, '工单库已绑定其他 Bot，请检查路径覆盖')
  const expected = Number(v.revision ?? state.revision)
  const save = (fn) =>
    updateState(file, expected, (s) => {
      check(s.config.attachedBot?.mode !== 'observe', '只读观测模式不能写入工单库')
      return fn(s)
    })
  const overview = (s) => ({
    stateFile: file,
    revision: s.revision,
    stats: stats(s.orders),
    queue: s.mergeQueue
  })
  switch (command) {
    case 'init':
      return overview(save((s) => s))
    case 'status':
      return overview(state)
    case 'mise':
    case 'reconcile': {
      let bot = null
      if (attached && !attached.environment) {
        const matches = (await loadBots().catch(() => []))
          .filter(b => b.id === attached.botId || b.name === attached.name)
        if (matches.length === 1 && matches[0].id === attached.botId && localRecord(matches[0]))
          bot = await loadBotRuntime(matches[0].name, attached.botId).catch(() => null)
      }
      if (command === 'mise') {
        const view = buildMiseSnapshot(state, { stateFile: file })
        if (bot && !bot.stale) view.concurrency = concurrency(state, bot.workers)
        if (attached) view.runtime.workersStale = !bot || bot.stale
        return view
      }
      check(!attached?.environment, '远端工单请核对原生 Item')
      const [workers, spaces] = await Promise.all([
        attached ? (bot && !bot.stale ? bot.workers : null) : activeDispatches().catch(() => null),
        localWorkspaces().catch(() => null)
      ])
      const anomalies = reconcileDiagnostics(state, workers, spaces)
      if (sub || v.action || v.kind) {
        check(positionals.length === 2 && /^(0|[1-9]\d*)$/.test(v.revision) &&
          ['needs-you', 'planned', 'complete', 'cancel'].includes(v.action) &&
          anomalies.some(a => a.orderId === sub && a.kind === v.kind), '请核对异常、操作与 --revision')
        const saved = save(s => transition(s, {
          type: 'reconcile', id: sub, kind: v.kind, action: v.action, at: new Date().toISOString()
        }))
        return { revision: saved.revision, order: summarizeOrder(saved.orders.find(o => o.id === sub)) }
      }
      return { revision: state.revision, anomalies,
        incomplete: { workers: !workers, workspaces: !spaces } }
    }
    case 'stage needs-you-cmd': {
      const order = state.orders.find((o) => o.id === id)
      const command = decisionCommand(order, v.item)
      if (v.item !== undefined)
        check(
          !state.orders.some((o) => o !== order && o.needsYouCard?.orcaItemNumber === Number(v.item)),
          'Item 已绑定其他决策'
        )
      return { revision: state.revision, ...command }
    }
    case 'order list':
      return { revision: state.revision, orders: v.full ? state.orders : state.orders.map(summarizeOrder) }
    case 'order show': {
      const order = state.orders.find((o) => o.id === id)
      check(order, '工单不存在')
      return { revision: state.revision, order }
    }
    case 'config show':
      return { revision: state.revision, config: state.config }
    case 'config set': {
      const patch = {}
      if (id) {
        check(['mode', 'mergePolicy', 'maxReviewRounds'].includes(id) && value, '请指定配置键和值')
        patch[id] = id === 'maxReviewRounds' ? Number(value) : value
      }
      if (v.mode) patch.mode = v.mode
      if (v['merge-policy']) patch.mergePolicy = v['merge-policy']
      if (v['max-review-rounds']) patch.maxReviewRounds = Number(v['max-review-rounds'])
      for (const [flag, key] of [['max-concurrency', 'maxConcurrency'], ['max-auto-retries', 'maxAutoRetries']]) {
        if (v[flag] === undefined) continue
        check(/^\d$/.test(v[flag]), '请指定整数 --' + flag)
        patch[key] = Number(v[flag])
      }
      let catalog = []
      if (v.role) {
        const effortMap = {}
        for (const level of ['easy', 'medium', 'hard']) {
          if (v[level]) effortMap[level] = v[level] === 'omit' ? null : v[level]
        }
        const selection = { effortMap }
        if (v.agent || v.model) {
          check(v.agent && v.model, '同时指定 --agent 与 --model')
          selection.agent = v.agent
          selection.model = v.model
          catalog = await loadModels()
        }
        patch.roles = { [v.role]: selection }
      }
      check(Object.keys(patch).length, '请提供配置项')
      const saved = save((s) => changeConfig(s, configure(s.config, patch, catalog)))
      return { revision: saved.revision, config: saved.config }
    }
  }
  const event = { id, at: new Date().toISOString(), eventId: v['event-id'] }
  switch (command) {
    case 'order adopt':
      check(v.branch?.trim(), '请指定 --branch')
      Object.assign(event, {
        type: 'adopt',
        id: randomUUID(),
        title: v.title,
        difficulty: v.difficulty,
        workspaceId: v['workspace-id'],
        name: v.name,
        branch: v.branch,
        path: v.path,
        hostId: v.host,
        highRisk: v['high-risk'],
        tags: v.tag
      })
      break
    case 'order add':
      Object.assign(event, {
        type: 'add',
        id: randomUUID(),
        title: v.title,
        difficulty: v.difficulty,
        highRisk: v['high-risk'],
        tags: v.tag
      })
      break
    case 'stage start':
      check(v.role === 'developer' && v.difficulty, '请指定 --role developer --difficulty easy|medium|hard')
      Object.assign(event, {
        type: 'start',
        difficulty: v.difficulty,
        worktreeId: v.worktree,
        dispatchId: v.dispatch,
        sha: v.sha,
        effort: v.effort
      })
      break
    case 'stage bind':
      Object.assign(event, { type: 'bind', dispatchId: v.dispatch })
      break
    case 'stage fail':
      Object.assign(event, { type: 'fail', kind: v.kind, summary: v.summary })
      break
    case 'stage submit':
      Object.assign(event, { type: 'submit', sha: v.sha })
      break
    case 'stage review':
    case 'stage accept':
      Object.assign(event, {
        type: sub,
        verdict: v.verdict,
        sha: v.sha,
        dispatchId: v.dispatch,
        summary: v.summary,
        feedback: v.feedback,
        escalate: v.escalate
      })
      break
    case 'stage link-item':
      Object.assign(event, { type: 'link-item', item: itemNumber(v.item) })
      break
    case 'stage resolve':
      Object.assign(event, { type: 'resolve', action: v.action, note: v.note })
      break
    case 'stage merge':
      Object.assign(event, { type: 'merge', headSha: v.sha })
      break
    default:
      throw new Error('Relaypod 命令无效，请使用 --help 查看用法')
  }
  const saved = save((s) => (event.type === 'adopt' ? adoptWorktreeOrder(s, event) : transition(s, event)))
  const order = saved.orders.find(
    (o) => o.id === event.id || (event.eventId && o.history.some((h) => h.eventId === event.eventId))
  )
  return {
    revision: saved.revision,
    duplicate: saved.revision === expected,
    ...(event.type === 'fail' && saved.revision !== expected && {
      recommendation: order.stage === 'needs-you' ? 'needs_you'
        : event.kind === 'transient_retryable' ? 'auto_retry' : 'continue'
    }),
    order: v.full || !order ? order : summarizeOrder(order)
  }
}

try {
  console.log(JSON.stringify({ product, ...(await main()) }))
} catch (err) {
  console.log(
    JSON.stringify({ product, error: { code: err.code ?? 'relaypod_error', message: err.message } })
  )
  process.exitCode = 1
}
