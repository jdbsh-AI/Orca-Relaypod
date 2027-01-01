import { msg, normalizeLocale, uiError, type Locale } from './src/i18n.ts'
import type { OrcaWorkerApi, JsonValue } from 'orca/worker'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, watch, watchFile, unwatchFile } from 'node:fs'
import { basename, dirname } from 'node:path'
import type { HostResult } from 'orca/host'
import {
  botGuide,
  activeDispatches,
  steerText,
  sendSteer,
  withLocation,
  validEnvironment,
  botFolder,
  folderBot,
  contextBot,
  localRecord,
  queryLocalCli,
  inspectWorkerHandle,
  switchTerminal,
  loadBotHomeSession,
  validHandle,
  validDispatch,
  validSession,
  liveWorkerStates,
  cached,
  loadModels,
  loadBots,
  listBotItems,
  listMergedPrTimes,
  validPrRepo,
  workerActivity,
  type WorkerProgress,
  listGhRepos,
  loadBotGithubStatus,
  syncGithubAutomation,
  loadBotRuntime,
  revealBoard,
  webhookUrl,
  trigger
} from './src/bridge.ts'
import { remoteHosts } from './src/remote-host.ts'
import { answerCommand, validEvent } from './src/native-question.ts'
import { linkedNumber, projectItem, projectLedger, projectLocalQuestions, remoteText } from './src/remote-ledger.ts'
import {
  PolicySyncError,
  readRemoteSkill,
  remotePolicy,
  remoteTarget,
  bootstrapTarget,
  createBootstrapBridge,
  installScheduler
} from './src/bootstrap.ts'
import type { BotRuntime, FocusContext, GithubStatus } from './src/bridge.ts'
import { check, configure, defaultEfforts, field, parseModels } from './src/core/effort-router.ts'
import type { ConfigPatch } from './src/core/effort-router.ts'
import {
  activeOrder,
  executionDispatch,
  defaultNeedsYouCard,
  adoptWorktreeOrder,
  changeConfig,
  localTreePath,
  transition,
  workspaceOf
} from './src/core/state-machine.ts'
import type { FactoryEvent } from './src/core/state-machine.ts'
import type {
  AttachedBot,
  BotBinding,
  FactoryState,
  RemoteCommand,
  WorkOrder,
  Worktree,
  Role,
  Difficulty
} from './src/core/types.ts'
import {
  botStatePath,
  concurrency,
  deliveryWindows,
  runningWorkers,
  reconcileDiagnostics,
  defaultStatePath,
  readState,
  safeBotId,
  statePath,
  stats,
  snapshotStats,
  mergeTime,
  updateState,
  updateStateAsync,
  validateGithubIntake
} from './src/core/store.ts'
import { demoConfig, demoState, demoSpaces, translateDemo } from './src/demo.ts'

const services = {
  queryCli: queryLocalCli,
  listMergedPrTimes,
  loadModels,
  loadBots,
  listGhRepos,
  loadBotGithubStatus,
  syncGithubAutomation,
  loadBotRuntime,
  loadBotHomeSession,
  inspectWorkerHandle,
  switchTerminal,
  revealBoard,
  trigger
}
const demoGithubStatus: GithubStatus = {
  connected: true, stale: false, managedAutomation: null, accounts: ['demo'],
  repoCandidates: ['demo/board', 'demo/tools'],
  repoEntries: [
    { nameWithOwner: 'demo/board', owner: 'demo', source: 'orca-repo' },
    { nameWithOwner: 'demo/tools', owner: 'demo', source: 'gh', isPrivate: true }
  ]
}
class LocalizedError extends Error {}
type Input = Record<string, JsonValue>

// Orca validates the object before transport. Normalize nested optionals and non-finite
// numbers exactly as JSON would, without mutating cached host data or in-memory orders.
function jsonReply(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value) ?? 'null')
}

function normalizeContext(context: HostResult<'workspace.readContext'>): FocusContext | null {
  if (!context) return null
  return {
    workspaceId: context.workspaceId ?? null,
    displayName: (context.displayName ?? '').trim(),
    branch: (context.branch ?? '').trim()
  }
}

function contextKey(context: FocusContext | null) {
  return context && JSON.stringify([context.workspaceId, context.displayName, context.branch])
}

function probeName(name?: string) {
  if (!name || /[\\/]/.test(name)) return null
  try {
    return remoteText(name, 80)
  } catch {
    return null
  }
}

function hookKey(bot?: Pick<AttachedBot, 'botId' | 'environment'>) {
  if (!bot) return 'scheduler-webhook'
  if (bot.environment)
    return (
      'remote-hook-' +
      createHash('sha256')
        .update(JSON.stringify([bot.botId, bot.environment]))
        .digest('hex')
    )
  return 'scheduler-webhook-' + bot.botId
}
// Some hosts also supply a selection flag. The SDK only declares status,
// which describes terminal activity and must never drive Bot selection.
type Space = HostResult<'workspace.list'>['workspaces'][number] & { active?: boolean }
function activeSpace(w: Space) {
  return ['working', 'active', 'permission'].includes(w.status?.state ?? '')
}

function treeResolver(spaces: Space[]) {
  const ids = new Map<string, Space>()
  const paths = new Map<string, Space>()
  for (const w of spaces) {
    if (w.kind !== 'worktree') continue
    ids.set(w.id, w)
    const path = localTreePath(w.id, w)
    if (path) paths.set(path, w)
  }
  return (id?: string | null, tree?: Worktree) =>
    ids.get(id ?? '') ?? paths.get(localTreePath(id, tree) ?? '')
}

// The ledger has no translation keys. Match individual legacy defaults by action,
// leaving custom wording, native remote Items and persisted records untouched.
function displayOrder(order: WorkOrder, locale: Locale): WorkOrder {
  const card = order.needsYouCard
  if (!card || locale === 'zh' || order.remoteStage) return order
  const original = defaultNeedsYouCard(order)
  const translated = defaultNeedsYouCard(order, locale)
  return {
    ...order,
    needsYouCard: {
      ...card,
      context: card.context === original.context ? translated.context : card.context,
      question: card.question === original.question ? translated.question : card.question,
      options: card.options.map((option) => {
        const before = original.options.find((o) => o.action === option.action)
        const after = translated.options.find((o) => o.action === option.action)
        if (!before || !after) return option
        return {
          ...option,
          label: option.label === before.label ? after.label : option.label,
          detail: option.detail === before.detail ? after.detail : option.detail
        }
      })
    }
  }
}

export function associate(state: FactoryState, spaces: Space[], locale: Locale = 'zh') {
  const resolveTree = treeResolver(spaces)
  const linked = state.orders.map((o) => {
    if (state.config.attachedBot?.environment && o.worktree?.name) {
      const rows = spaces.filter(
        (w) => w.name === o.worktree?.name && w.hostId === state.config.attachedBot?.environment
      )
      return rows.length === 1 ? rows[0] : undefined
    }
    return resolveTree(workspaceOf(o), o.worktree)
  })
  const managed = new Set<string>()
  const managedPaths = new Set<string>()
  state.orders.forEach((o, i) => {
    const live = linked[i]
    if (!live || !activeOrder(o)) return
    managed.add(live.id)
    const path = localTreePath(live.id, live)
    if (path) managedPaths.add(path)
  })
  const isManaged = (w: Space) =>
    w.kind === 'worktree' && (managed.has(w.id) || managedPaths.has(localTreePath(w.id, w) ?? ''))
  const workspaces = spaces
    .map((w) => ({
      ...w,
      active: activeSpace(w),
      managed: isManaged(w)
    }))
    .sort((a, b) => Number(b.kind === 'worktree') - Number(a.kind === 'worktree'))
  const orders = state.orders.map((source, index) => {
    const { history, reviews, ...order } = displayOrder(source, locale)
    const live = linked[index]
    const worktree = live
      ? {
          ...order.worktree,
          workspaceId: live.id,
          name: live.name,
          path: live.path,
          branch: live.branch,
          hostId: live.hostId
        }
      : order.worktree
    const last = history.at(-1)
    let lastAction = last ?? null
    if (last && locale !== 'zh') {
      const key = last.action
      if (key === 'start' || key === 'adopt' || key === 'merge' || key === 'submit') {
        if (last.summary === msg('zh', key)) lastAction = { ...last, summary: msg(locale, key) }
      } else if (key === 'link-item' && last.orcaItemNumber && !order.remoteStage) {
        const params = { number: last.orcaItemNumber }
        if (last.summary === msg('zh', 'linkedItem', params))
          lastAction = { ...last, summary: msg(locale, 'linkedItem', params) }
      }
    }
    return {
      ...order,
      worktree: worktree ?? null,
      worktreeStillAlive: !!live,
      reused: !!live && (order.stage === 'merged' || !!order.cancelledAt) && isManaged(live),
      lastAction,
      lastReview: reviews.at(-1) ?? null
    }
  })
  return { workspaces, orders }
}

type BoardOrder = ReturnType<typeof associate>['orders'][number]
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 16)

function boardOrders(state: FactoryState, orders: BoardOrder[], scoped: boolean) {
  const merged = orders.flatMap((order, i) => order.stage === 'merged' && !order.cancelledAt
    ? [{ order, time: mergeTime(state.orders[i]) || 0, i }] : [])
    .sort((a, b) => b.time - a.time || b.i - a.i)
  const archived: BoardOrder[] = []
  const recent: BoardOrder[] = []
  for (const { order } of merged) {
    if (recent.length < 20 || (order.worktreeStillAlive && !order.reused)) recent.push(order)
    else archived.push(order)
  }
  if (!scoped) {
    const hidden = new Set(archived)
    return { visible: orders.filter(o => !hidden.has(o)), archived, mergedTotal: merged.length }
  }
  const active = orders.filter(o => o.stage !== 'merged' || o.cancelledAt)
  // Keep all decision data and jump targets. Remote Items do not have local
  // reviews, and their projected timestamps/history are only used for stats.
  const remote = !!state.config.attachedBot?.environment
  const visible = [
    ...active.map(o => {
      if (!remote) return o
      const { createdAt, updatedAt, lastAction, lastReview, tags, remoteRound, ...card } = o
      return card
    }),
    ...recent.map(o => ({
      id: o.id, title: o.title, stage: o.stage, mergedAt: o.mergedAt, orcaItemNumber: o.orcaItemNumber,
      difficulty: o.difficulty, suggestedDifficulty: o.suggestedDifficulty, highRisk: o.highRisk || undefined,
      reviewedSha: o.reviewedSha, dispatchId: o.dispatchId, worktree: o.worktree ?? undefined,
      worktreeId: o.worktree?.workspaceId ? undefined : o.worktreeId,
      worktreeStillAlive: remote ? o.worktreeStillAlive || undefined : o.worktreeStillAlive,
      reused: o.reused || undefined, remoteStage: remote ? undefined : o.remoteStage,
      lastAction: o.lastAction?.action === 'reconcile' ? o.lastAction : undefined
    }))
  ]
  return { visible, archived, mergedTotal: merged.length }
}

function untrackedWork(state: FactoryState, runtime: BotRuntime) {
  const recorded = new Set<string>()
  const linkedItems = new Set<number>()
  for (const order of state.orders) {
    const item = linkedNumber(order)
    if (item) linkedItems.add(item)
    for (const step of order.history) if (step.orcaItemNumber) linkedItems.add(step.orcaItemNumber)
    if (order.dispatchId) recorded.add(order.dispatchId)
    for (const step of [...order.history, ...order.reviews]) {
      if (step.dispatchId) recorded.add(step.dispatchId)
    }
  }
  const items = runtime.items.filter(item => {
    if (linkedItems.has(item.number)) {
      for (const id of item.dispatchIds) recorded.add(id)
      return false
    }
    linkedItems.add(item.number)
    return item.status === 'needs_you' || !item.dispatchIds.some(id => recorded.has(id))
  })
  const workers = runtime.workers.filter(({ dispatchId }) => {
    if (!dispatchId) return true
    if (recorded.has(dispatchId)) return false
    recorded.add(dispatchId)
    return true
  })
  return {
    items: items.map((item) => ({
      ...item,
      role: item.status === 'planned' ? 'planner' : inferRole(item.title, null)
    })),
    workers: workers.map((worker) => ({ ...worker, role: inferRole(worker.title, worker.agent) })),
    stale: runtime.stale
  }
}
type Agent = HostResult<'agents.list'>['agents'][number]
type Thread = WorkerProgress & {
  id: string
  title: string
  kind: 'bot-chat' | 'worker'
  state: Agent['state']
  agent: string | null
  model: string | null
  effort: string | null
  dispatchId: string | null
  terminalId: string | null
  workspaceId: string | null
  branch: string | null
  botChatId?: string | null
}

const validTerminal = (id: unknown): id is string =>
  field(id, 512) && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]*$/.test(id)

function inferRole(title: string, agent: string | null): Exclude<Role, 'scheduler'> {
  // A task can describe the scheduler, but only the Bot chat is the scheduler.
  const text = title.trim().replace(/^[【[(（\s]+/, '')
  const prefix =
    /^(?:独立)?(开发|实现|审查|评审|验收|规划|计划|developer\b|review(?:er)?\b|accept(?:ance)?\b|plan(?:ner)?\b)/i.exec(
      text
    )
  const role = prefix?.[1] ?? text + ' ' + (agent ?? '')
  if (/(?:^|[^\p{L}\p{N}])(?:独立)?(?:审查|评审|review(?:er)?)(?![\p{L}\p{N}])/iu.test(role))
    return 'reviewer'
  if (/(?:^|[^\p{L}\p{N}])(?:独立)?(?:验收|accept(?:ance)?)(?![\p{L}\p{N}])/iu.test(role)) return 'acceptance'
  if (/(?:^|[^\p{L}\p{N}])(?:规划|计划|plan(?:ner)?)(?![\p{L}\p{N}])/iu.test(role)) return 'planner'
  return 'developer'
}

// A CLI worktree reference may have a repository prefix. Never match a remote
// workspace by path or choose between two same-named workspaces.
function findSpace(spaces: Space[], id: string, byName = false, tree?: Worktree) {
  const exact = spaces.find((w) => w.id === id)
  if (exact) return exact
  const path = localTreePath(id, tree)
  const matches = spaces.filter((w) =>
    path ? localTreePath(w.id, w) === path : byName && (!w.hostId || w.hostId === 'local') && w.name === id
  )
  return matches.length === 1 ? matches[0] : undefined
}

function findRemoteSpace(spaces: Space[], ref: string) {
  const exact = spaces.find(w => w.id === ref)
  if (exact) return exact
  const named = spaces.filter(w => w.name === ref)
  return named.length === 1 ? named[0] : undefined
}

export function roleThreads(
  state: FactoryState,
  { orders, workspaces }: ReturnType<typeof associate>,
  agents: Agent[],
  runtime: BotRuntime | null,
  homeChat: string | null,
  folder: string | undefined,
  demo: boolean,
  locale: Locale = 'zh'
) {
  const result: Record<Role, Thread[]> = {
    scheduler: [],
    planner: [],
    developer: [],
    reviewer: [],
    acceptance: []
  }
  const dispatches = new Map<string, Thread>()
  const terminals = new Map<string, Thread>()
  const sessions = new Map<string, Thread>()
  function add(
    role: Role,
    data: Pick<Thread, 'kind' | 'id' | 'title' | 'state'> & Partial<Thread>,
    level: Difficulty = 'medium'
  ) {
    const cfg = state.config.roles[role]
    const thread: Thread = {
      agent: cfg.agent,
      model: null,
      effort: cfg.effortMap[level],
      branch: null,
      workspaceId: null,
      ...data,
      terminalId: validTerminal(data.terminalId) ? data.terminalId : null,
      dispatchId: validDispatch(data.dispatchId) ? data.dispatchId : null
    }
    if (thread.dispatchId) dispatches.set(thread.dispatchId, thread)
    if (thread.terminalId) terminals.set(thread.terminalId, thread)
    result[role].push(thread)
    return thread
  }
  const bot = state.config.attachedBot
  if (demo || (bot && (homeChat || folder || bot.environment))) {
    const chat = add('scheduler', {
      kind: 'bot-chat',
      id: 'home',
      title: (bot?.name ?? msg(locale, 'demoScheduler')) + ' · ' + msg(locale, 'home'),
      agent: bot?.agent ?? state.config.roles.scheduler.agent,
      botChatId: homeChat,
      workspaceId: folder
        ? (findSpace(workspaces, folder)?.id ?? folder)
        : bot?.environment
          ? bot.name
          : null,
      state: demo ? 'working' : 'waiting'
    })
    if (homeChat) sessions.set(homeChat, chat)
  }
  // Join projected orders with live dispatches. A ledger entry alone never proves liveness.
  const dispatched = new Map<string, (typeof orders)[number]>()
  for (const [index, order] of orders.entries()) {
    // A native local Item describes status only. Infer its role from the live Worker.
    if (order.cancelledAt || order.approvedSha || (!bot?.environment && order.remoteStage)) continue
    if (
      (executionDispatch(state.orders[index]) || (bot?.environment && order.stage === 'planned')) &&
      validDispatch(order.dispatchId)
    )
      dispatched.set(order.dispatchId, order)
    if (!demo || order.stage === 'merged' || order.stage === 'needs-you') continue
    const role =
      order.stage === 'planned'
        ? 'planner'
        : order.stage === 'building'
          ? 'developer'
          : order.reviewedSha
            ? 'acceptance'
            : 'reviewer'
    add(
      role,
      {
        id: 'demo:' + order.id,
        kind: 'worker',
        title: order.title,
        state: order.retryPath ? 'waiting' : 'working',
        workspaceId: order.worktree?.workspaceId ?? order.worktreeId ?? null,
        branch: order.worktree?.branch ?? null,
        ...(role === 'developer' && order.resolvedEffort !== undefined && { effort: order.resolvedEffort })
      },
      order.difficulty
    )
  }
  for (const worker of runtime?.workers ?? []) {
    if (!liveWorkerStates.includes(worker.state)) continue
    const { title, agent, id, dispatchId } = worker
    const terminalId = !bot?.environment || validHandle(worker.terminalId) ? worker.terminalId : null
    const order = dispatchId ? dispatched.get(dispatchId) : undefined
    const workspace = worker.worktreeId ?? worker.workspace
    const space = workspace && (bot?.environment
      ? findRemoteSpace(workspaces, workspace)
      : findSpace(workspaces, workspace, true))
    const existing =
      (dispatchId && dispatches.get(dispatchId)) ||
      (terminalId && terminals.get(terminalId)) ||
      (id !== homeChat && sessions.get(id))
    const thread =
      existing ||
      add(
        order
          ? order.stage === 'planned'
            ? 'planner'
            : order.remoteStage === 'verifying' || (order.stage === 'proving' && order.reviewedSha)
              ? 'acceptance'
              : order.remoteStage === 'reviewing' || order.stage === 'proving'
                ? 'reviewer'
                : 'developer'
          : inferRole(title, agent),
        {
          kind: 'worker',
          id: 'worker:' + id,
          title: order?.title ?? title,
          agent,
          state: 'working',
          dispatchId,
          terminalId,
          workspaceId: order?.worktree?.workspaceId ?? order?.worktreeId ?? null,
          branch: order?.worktree?.branch ?? null,
          ...(order?.resolvedEffort !== undefined && { effort: order.resolvedEffort })
        },
        order?.difficulty
      )
    if (thread.kind !== 'bot-chat' && !thread.dispatchId && validDispatch(dispatchId)) {
      thread.dispatchId = dispatchId
      dispatches.set(dispatchId, thread)
    }
    if (worker.startedAt) thread.startedAt = worker.startedAt
    thread.state =
      worker.state === 'waiting'
        ? 'waiting'
        : ['blocked', 'permission'].includes(worker.state)
          ? 'blocked'
          : 'working'
    if (agent && thread.agent !== agent) thread.model = null
    thread.agent = agent ?? thread.agent
    thread.model = worker.model ?? thread.model
    thread.effort = worker.effort ?? thread.effort
    if (bot?.environment) {
      // A marker or bot work list can contain just a display name.
      thread.workspaceId = worker.worktreeId ?? (space && space.id) ?? thread.workspaceId ?? workspace
    } else {
      thread.workspaceId ??= space ? space.id : (worker.worktreeId ?? localTreePath(workspace) ?? null)
    }
    thread.branch ??= space ? space.branch : (worker.branch ?? null)
    if (validTerminal(terminalId)) {
      thread.terminalId = terminalId
      terminals.set(terminalId, thread)
    }
    if (id !== homeChat) sessions.set(id, thread)
  }
  for (const agent of agents) {
    const { terminalId, sessionId, state: status } = agent
    if (status === 'done' || !validTerminal(terminalId)) continue
    const title = agent.task?.title || agent.title || agent.agent || 'Agent'
    const thread =
      terminals.get(terminalId) ||
      (sessionId && sessions.get(sessionId)) ||
      add(inferRole(title, agent.agent), {
        kind: 'worker',
        id: 'terminal:' + terminalId,
        title,
        agent: agent.agent,
        terminalId,
        state: status
      })
    thread.terminalId = terminalId
    if (agent.agent && thread.agent !== agent.agent) thread.model = null
    thread.agent = agent.agent ?? thread.agent
    thread.state = status
    terminals.set(terminalId, thread)
  }
  // Apply the configured fallback only after all live agent identities have been joined.
  for (const role of Object.keys(result) as Role[]) {
    const cfg = state.config.roles[role]
    for (const thread of result[role]) {
      if (thread.agent === cfg.agent) thread.model ??= cfg.model
    }
  }
  return result
}

let dispose: (() => void) | undefined

export default async function activate(orca: OrcaWorkerApi) {
  dispose = await install(orca, services)
}
export function deactivate() {
  dispose?.()
}

export async function install(orca: OrcaWorkerApi, deps: typeof services, home?: string) {
  const [initialLocale, saved] = await Promise.all([
    orca.storage.get('uiLocale').catch(() => null),
    orca.storage.get('modelDirectory').catch(() => null)
  ])
  let storedLocale = initialLocale
  let locale = normalizeLocale(storedLocale)
  let savingLocale = Promise.resolve()
  const models = cached(
    async () => {
      const list = await deps.loadModels()
      // Only store public model metadata, never sessions, Bot chats or secrets.
      const groups = list.map((m) => ({
        agent: m.agent,
        models: [{ id: m.model, label: m.label, efforts: m.efforts }]
      }))
      if (!demo) await orca.storage.set('modelDirectory', groups).catch(() => orca.log('无法缓存模型目录'))
      return list
    },
    parseModels(Array.isArray(saved) ? saved : [])
  )
  let rawBots = cached(deps.loadBots, [], 15000)
  const bots = async (refresh = false, onUpdate?: () => void) => {
    // A verification must never join a directory read started before the click.
    if (refresh) rawBots = cached(deps.loadBots, [], 15000)
    const { value, stale, revalidating } = await rawBots(refresh, onUpdate)
    return { value: value.map(withLocation), stale, ...(revalidating && { revalidating }) }
  }
  let disposed = false
  let syncTimer: ReturnType<typeof setTimeout> | undefined
  function revalidated() {
    remoteFrame = undefined
    if (disposed || demo || syncTimer) return
    syncTimer = setTimeout(() => {
      syncTimer = undefined
      if (!disposed && !demo) orca.panels.post('factory.updated', { revalidated: true })
    }, 16)
  }
  let progressTimer: ReturnType<typeof setTimeout> | undefined
  const activity = workerActivity(() => {
    if (disposed) return
    clearTimeout(progressTimer)
    progressTimer = setTimeout(() => {
      if (!disposed && !demo) orca.panels.post('factory.updated', { progress: true })
    }, 100)
  })
  const remote = remoteHosts(deps.queryCli, deps.listGhRepos)
  type Directory = Awaited<ReturnType<typeof bots>>
  let homeLookup: { name: string; id: string; runtime?: BotRuntime; read: ReturnType<typeof cached<string | null>> } | undefined
  function directoryBot(id: string, directory: Directory) {
    const matches = directory.value.filter((b) => b.id === id)
    if (directory.stale || matches.length !== 1) return
    const bot = matches[0]
    if (
      bot.isLocal
        ? directory.value.some((b) => b !== bot && b.name === bot.name)
        : !validEnvironment(bot.environment)
    )
      return
    return bot
  }
  function localBot(attached: AttachedBot, directory: Directory) {
    const bot = directoryBot(attached.botId, directory)
    if (bot?.isLocal && !attached.environment) return bot
  }
  function verifiedRemote(attached: AttachedBot, directory: Directory) {
    check(
      !demo && !directory.stale && attached.transport === 'remote-items' && attached.environment,
      '远端主机不可用，请刷新'
    )
    return remote(attached.botId, attached.environment, directory.value)
  }
  function binding(bot: Directory['value'][number], previous?: AttachedBot) {
    const { id: botId, name, agent, isLocal, environment, transport } = bot
    check(
      !previous || (previous.botId === botId && (previous.environment ?? null) === environment),
      '此工单库已绑定其他 Bot 或主机'
    )
    return { botId, name, agent: agent ?? null, isLocal, environment, transport }
  }
  function verifySelector(input: Input, environment: string | null) {
    check(input.environment === undefined || input.environment === environment, '远端主机不匹配，请刷新')
  }
  async function botWork(attached: AttachedBot, directory: Directory, refresh: boolean, deadline?: number) {
    const unavailable: BotRuntime = { items: [], workers: [], stale: true }
    const bot = localBot(attached, directory)
    if (!bot) return { runtime: unavailable, homeChat: null, revalidating: false }
    // Only pass the name from the local Bot directory, never the settings or RPC payload.
    if (homeLookup?.id !== bot.id || homeLookup.name !== bot.name) {
      homeLookup = {
        id: bot.id,
        name: bot.name,
        read: cached(() => deps.loadBotHomeSession(bot.name), null, 30000)
      }
    }
    // Keep the frame responsive on a slow CLI. The verified write path never uses this fallback.
    const entry = homeLookup
    const source = file
    let timer: ReturnType<typeof setTimeout> | undefined
    let deferred = false
    const read = Promise.all([
      deps.loadBotRuntime(bot.name, bot.id, refresh, revalidated).catch(() => unavailable),
      entry.read(refresh, revalidated)
    ]).then(([runtime, chat]) => {
      entry.runtime = runtime
      if (deferred && !disposed && !demo && homeLookup === entry && file === source)
        orca.panels.post('factory.updated', { items: true })
      return { runtime, homeChat: chat.stale ? null : chat.value, revalidating: chat.revalidating }
    })
    if (refresh) return read
    // Spend the first frame budget across directory + inventory, not once per
    // command. Never query a name from the ledger before verifying the directory.
    const budget = deadline && !entry.runtime ? Math.max(0, deadline - Date.now()) : 300
    const fallback = new Promise<Awaited<typeof read>>(resolve => {
      timer = setTimeout(() => {
        deferred = true
        resolve({ runtime: { ...(entry.runtime ?? unavailable), stale: true }, homeChat: null, revalidating: true })
      }, budget)
    })
    return Promise.race([read, fallback]).finally(() => clearTimeout(timer))
  }
  let demo: FactoryState | undefined
  const configuredFile = async () => statePath(String((await orca.settings.get('stateFile')) || ''))
  let file: string
  try {
    file = await configuredFile()
  } catch {
    orca.log('Relaypod 工单库路径无效，回退到默认路径')
    try {
      file = statePath()
    } catch {
      // An invalid environment override must not prevent the panel from starting.
      file = defaultStatePath()
    }
  }
  let lastNeeds = 0
  let lastHook = 0
  let pendingCreate = false
  let activeWrites = 0
  const current = () => demo ?? readState(file, activeWrites ? 'fresh' : 'snapshot')
  let focusedContext: FocusContext | null = null
  let lastContextKey: string | null | undefined
  let lastActiveIds = new Set<string>()
  let focusSource: 'event' | 'context' | 'active' | 'none' = 'none'
  let focusRevision = 0
  let followed: string | null = null
  function setFocus(context: FocusContext | null, source: 'event' | 'context' | 'active') {
    focusSource = context ? source : 'none'
    if (contextKey(context) === contextKey(focusedContext)) return
    focusedContext = context
    followed = null
    focusRevision++
  }
  // Only rank candidates when we have no authoritative selection. Activity
  // timestamps never override an event or distinguish an unchanged set of IDs.
  function activeWorkspace(spaces: Space[], directory: Directory) {
    let best: Space | undefined
    let bot = false
    for (const space of spaces) {
      const candidate = !!folderBot(space, directory.value, home)
      if (bot && !candidate) continue
      if (
        best &&
        bot === candidate &&
        (space.status?.lastActivityAt ?? 0) < (best.status?.lastActivityAt ?? 0)
      )
        continue
      best = space
      bot = candidate
    }
    return best
  }
  function activeFallback(rows: Space[], active: Space[], added: Space[], directory: Directory) {
    const id = focusedContext?.workspaceId
    if (!active.length || active.some((w) => w.id === id)) return
    // A cleared focus is explicit. Only a cold start can infer one from scratch.
    if (!focusedContext) return focusRevision === 0 ? activeWorkspace(active, directory) : undefined
    const listed = id && rows.some((w) => w.id === id)
    // An unlisted selection has no local active flag to hand off.
    if (!listed && focusSource !== 'active') return
    if (listed) {
      if (!lastActiveIds.has(id)) return
      // Only an unambiguous handoff from the selected row to a new one
      // can supersede an event/context. A surviving old Bot is not a handoff.
      if (focusSource !== 'active') return active.length === 1 && added.length === 1 ? added[0] : undefined
    }
    // On hosts with only active flags, a worktree may remain active throughout.
    return (
      activeWorkspace(added, directory) ??
      (active.length === 1 && active[0].kind === 'worktree' ? active[0] : undefined)
    )
  }
  function resolveFocusedBot(spaces: Space[], directory: Directory) {
    if (demo || !focusedContext) return null
    const bot = contextBot(focusedContext, spaces, directory.value, home)
    if (!bot) return null
    const { id, name, agent } = bot
    const server = withLocation(bot).environment
    const isLocal = localRecord(bot)
    let attached = false
    if (!directory.stale && directoryBot(id, directory)) {
      try {
        const target = server ? remoteTarget(id, home) : botStatePath(id, home)
        const matches = (b?: AttachedBot) => b?.botId === id && (b.environment ?? null) === (server ?? null)
        attached =
          matches(current().config.attachedBot) ||
          (existsSync(target) && matches(readState(target, activeWrites ? 'fresh' : 'snapshot').config.attachedBot))
      } catch {
        // An unreadable or invalid store must never replace the current board.
      }
    }
    return { id, name, agent: agent ?? null, attached, isLocal, serverName: server ?? null }
  }
  const getModels = async (refresh = false, selected?: JsonValue) => {
    if (demo) {
      const roles = Object.values(demoConfig().roles)
      const catalog = new Map(roles.map(({ agent, model, efforts }) =>
        [agent + '/' + model, { agent, model, label: model, efforts, defaults: defaultEfforts(efforts) }]))
      return { stale: false, models: [...catalog.values()] }
    }
    const attached = current().config.attachedBot
    const id = safeBotId(selected) ? selected : attached?.botId
    const directory = id && !demo ? await bots(refresh) : null
    const environment =
      id === attached?.botId
        ? attached?.environment
        : directory && id && directoryBot(id, directory)?.environment
    const result =
      environment && id && directory
        ? directoryBot(id, directory)?.environment === environment
          ? await remote(id, environment, directory.value).models(refresh)
          : { value: [], stale: true }
        : await models(refresh)
    return {
      stale: result.stale,
      models: result.value.map((m) => ({ ...m, defaults: defaultEfforts(m.efforts) }))
    }
  }
  const { inspectBotBootstrap, ensureWakeAutomation } = createBootstrapBridge(deps.queryCli)
  let bootstrapping = false
  async function bootstrapStatus(
    botId: string,
    directory: Directory,
    refresh: boolean,
    repoPath?: unknown,
    activeHook?: Promise<boolean>
  ) {
    const bot = directoryBot(botId, directory)
    const local = !!bot?.isLocal
    const configured =
      !!bot &&
      (await (activeHook ??
        orca.secrets.get(hookKey({ botId, environment: bot.environment })).then(Boolean, () => false)))
    if (bot?.environment) {
      const host = remote(botId, bot.environment, directory.value)
      const [status] = await Promise.all([
        host.inspectBotBootstrap(botId, false, configured, home, repoPath, refresh, locale),
        host.models(refresh)
      ])
      return status
    }
    return inspectBotBootstrap(botId, local, configured, home, repoPath, refresh, locale)
  }
  async function diagnostics(
    state: FactoryState, spaces: HostResult<'workspace.list'> | null, runtime: BotRuntime | null
  ) {
    // Remote Items are projections, not revision-locked local orders.
    if (demo || state.config.attachedBot?.environment) return []
    const workers = runtime ? (runtime.stale ? null : runtime.workers)
      : !state.config.attachedBot && state.orders.some(executionDispatch)
        ? await activeDispatches(deps.queryCli).catch(() => null) : null
    return reconcileDiagnostics(state, workers, spaces && !spaces.truncated ? spaces.workspaces : null)
  }
  let archive: { source: string; revision: number; demo: boolean; focus: number; locale: Locale
    token: string; orders: BoardOrder[] } | undefined
  let readiness: { source: string; revision: number; policyStatus: string; expires: number } | undefined
  // Scope the fast conditional reply to the exact frozen ledger and focus
  // that produced it. The background pass still checks host context, clocks,
  // policy and hooks. A push or explicit refresh always sees the new frame.
  let remoteFrame: {
    state: FactoryState; focus: number; locale: Locale; etag: string; expires: number; checking?: boolean
  } | undefined
  async function snapshot(input: Input, background = false): Promise<unknown> {
    const scoped = input.view === 'map' || input.view === 'loop' || input.view === 'config'
    const configView = !scoped || input.view === 'config'
    const started = Date.now()
    const deadline = configView ? undefined : started + 73
    const forceRuntime = input.refreshRuntime === true || input.refresh === true
    const refreshItems = input.refreshItems === true || forceRuntime
    if (input.demoMode === true && !demo) {
      check(!activeWrites && !bootstrapping, '正在保存，请稍后再进入演示')
      demo = demoState(Date.now(), locale)
    }
    const frame = remoteFrame
    if (!background && !configView && !demo && !activeWrites && !pendingCreate && !refreshItems &&
        !input.refreshGithub && !input.refreshBootstrap && !input.botId && frame &&
        frame.etag === input.ifNoneMatch && frame.focus === focusRevision && frame.locale === locale &&
        frame.expires <= started && frame.state === current()) {
      const hit = { unchanged: true, etag: frame.etag, revalidating: true }
      if (frame.checking) return hit
      frame.checking = true
      void snapshot(input, true).then(reply => {
        if (reply && typeof reply === 'object' && !('unchanged' in reply)) revalidated()
      }).catch(revalidated).finally(() => { frame.checking = false })
      return hit
    }
    // A frame already running in the background can await all expired reads,
    // compare the aggregate ETag once and publish a single coherent result.
    const swr = background || refreshItems ? undefined : revalidated
    const directoryRead = !demo ? bots(forceRuntime, swr) : undefined
    // On the first local frame the installed board is already known. Overlap
    // its directory-verified inventory with the host focus and agent probes.
    const initial = !demo && !configView && !refreshItems && !homeLookup && current().config.attachedBot
    const [selection, agents, early] = await Promise.all([
      syncFocus({ snapshot: true, refresh: forceRuntime, directoryRead }),
      orca.host.call('agents.list').catch(() => null),
      initial && !initial.environment ? directoryRead?.then(directory => {
        if (!disposed && !demo && !directory.stale && current().config.attachedBot === initial)
          return { directory, read: botWork(initial, directory, false, deadline) }
      }) : undefined
    ])
    if (!selection || selection.focus !== focusRevision) return background ? undefined : snapshot(input)
    const { focus, spaces, directory, focusedBot } = selection
    if (background && (disposed || frame?.focus !== focus || frame.locale !== locale)) {
      revalidated()
      return
    }
    const source = file
    const activeDemo = demo
    const ledgerState = current()
    let state = ledgerState
    const attached = state.config.attachedBot
    const env = attached?.environment
    const host =
      !demo && env && attached && directoryBot(attached.botId, directory)?.environment === env
        ? verifiedRemote(attached, directory)
        : null
    const bot = !demo && attached && localBot(attached, directory)
    const unavailable: GithubStatus = {
      connected: false,
      repoCandidates: [],
      managedAutomation: null,
      stale: true
    }
    const choices = directory.value.filter((b) => directoryBot(b.id, { ...directory, stale: false }))
    const selected =
      input.botId ??
      (focusedBot && !focusedBot.attached ? focusedBot.id : (attached?.botId ?? choices[0]?.id))
    // Use the newly resolved attachment, including immediately after observe → workflow.
    const includeGithub = !scoped || (configView && (input.includeGithub === true || input.refreshGithub === true) &&
      (demo || (attached?.mode === 'workflow' && selected === attached.botId)))
    const activeHook = demo
      ? Promise.resolve(false)
      : orca.secrets.get(hookKey(attached)).then(url => !!url && !!webhookUrl(url)).catch(() => false)
    const [bootstrap, hook, botData, githubStatus, live] = await Promise.all([
      configView && !demo && safeBotId(selected)
        ? bootstrapStatus(
            selected,
            directory,
            input.refreshBootstrap === true,
            input.repoPath,
            selected === attached?.botId ? activeHook : undefined
          )
        : null,
      activeHook,
      !demo && attached && !env
        ? early?.directory === directory && initial === attached
          ? early.read : botWork(attached, directory, refreshItems, deadline)
        : null,
      !includeGithub ? undefined : demo || input.demoMode === true
        ? demoGithubStatus
        : attached && (host || bot)
          ? (host ?? deps)
              .loadBotGithubStatus(
                attached.botId,
                bot ? bot.name : attached.name,
                state.config.githubIntake?.automationId,
                input.refreshGithub === true ? 'refresh' : 'snapshot'
              )
              .catch(() => unavailable)
          : attached ? unavailable : null,
      host?.read(forceRuntime, refreshItems, swr)
    ])
    if (background && (disposed || frame?.locale !== locale)) return
    if (source !== file || activeDemo !== demo || focus !== focusRevision) return background ? undefined : snapshot(input)
    const runtime = env
      ? (live?.runtime ?? { items: [], workers: [], stale: true })
      : (botData?.runtime ?? null)
    const folder = attached && !env && bot ? botFolder(attached, home) : undefined
    const terminals = demo || env ? [] : (agents?.agents ?? [])
    if (runtime && current().revision !== state.revision) return background ? undefined : snapshot(input)
    if (env) {
      const projected = projectLedger(state, live?.ledger.value ?? [], env, locale)
      if (
        attached?.mode === 'workflow' &&
        live &&
        !live.ledger.stale && !live.ledger.revalidating && !directory.revalidating &&
        projected.pending.length !== (state.pending?.length ?? 0)
      ) {
        try {
          check(source === remoteTarget(attached.botId, home), '远端配置路径不匹配')
          const saved = updateState(source, state.revision, (s) => ({
            ...s,
            revision: s.revision + 1,
            pending: projected.pending
          }))
          projected.revision = saved.revision
        } catch {
          // A concurrent config save may hold the lock. Reconcile again on the next poll.
          orca.log('远端已更新，待下次刷新清理本机指令')
        }
      }
      state = projected
    }
    const anomalies = await diagnostics(state, spaces, runtime)
    if (source !== file || activeDemo !== demo || focus !== focusRevision) return background ? undefined : snapshot(input)
    const capacity = concurrency(state, runtime?.stale ? [] : runtime?.workers)
    if (!env && runtime) state = projectLocalQuestions(state, runtime.items)
    const liveBotWork = env ? { items: [], workers: [], stale: runtime?.stale }
      : runtime ? untrackedWork(state, runtime) : null
    const counts = snapshotStats(state.orders)
    counts.needsYou += liveBotWork?.items.filter(i => i.status === 'needs_you').length ?? 0
    if ((attached && !demo) || input.demoMode === true) {
      if (!demo) projectedCounts = { source, revision: state.revision, counts }
      await updateBar(counts)
      if (source !== file || activeDemo !== demo || focus !== focusRevision) return background ? undefined : snapshot(input)
    }
    const { workspaces, orders } = associate(
      state,
      demo ? demoSpaces : env ? (live?.spaces ?? []) : (spaces?.workspaces ?? []),
      locale
    )
    const threads = roleThreads(state, { orders, workspaces }, terminals, runtime,
      botData?.homeChat ?? null, folder, !!demo, locale)
    const allThreads = Object.values(threads).flat()
    if (!demo && attached && (host || bot) && !runtime?.stale) {
      const scope = JSON.stringify([attached.botId, env])
      for (const t of allThreads) {
        if (t.kind !== 'worker' || t.state !== 'working' || !t.dispatchId) continue
        const detail = activity(scope, t.dispatchId, host ? host.queryActivity : deps.queryCli)
        if (detail) Object.assign(t, detail, { startedAt: t.startedAt ?? detail.startedAt })
      }
    }
    const create = !background && pendingCreate
    if (create) pendingCreate = false
    const { visible, archived, mergedTotal } = boardOrders(state, orders, scoped)
    const archiveToken = archived.length ? digest(archived) : undefined
    archive = archiveToken ? {
      source, revision: state.revision, demo: !!demo, focus, locale, token: archiveToken, orders: archived
    } : undefined
    const linked = new Set(orders.map(o => o.worktree?.workspaceId ?? o.worktreeId))
    const listed = workspaces.filter(w => env || w.active || w.managed || linked.has(w.id))
    if (bootstrap && bootstrap.botId === attached?.botId && !demo)
      readiness = { source, revision: state.revision, policyStatus: bootstrap.automation.policyStatus,
        expires: Date.now() + 15_000 }
    const summary = !demo && attached ? {
      workflowBound: attached.mode === 'workflow',
      policyStatus: readiness?.source === source && readiness.revision === state.revision &&
        readiness.expires > Date.now() ? readiness.policyStatus : null
    } : null
    const result = {
      locale,
      config: state.config,
      revision: state.revision,
      stateFile: file,
      orders: visible,
      mergedTotal,
      mergedTruncated: !!archiveToken,
      archiveToken,
      mergeQueue: state.mergeQueue,
      demo: !!demo,
      create,
      stats: counts,
      anomalies,
      concurrency: { ...capacity, runningWorkers: runningWorkers(allThreads) },
      liveBotWork,
      webhookConfigured: hook,
      githubStatus: scoped && githubStatus?.repoEntries &&
        githubStatus.repoCandidates.length === githubStatus.repoEntries.length &&
        githubStatus.repoEntries.every((entry, i) => entry.nameWithOwner === githubStatus.repoCandidates[i])
        ? { ...githubStatus, repoCandidates: undefined } : githubStatus,
      bootstrap: configView ? bootstrap : summary,
      workspaces: scoped && env ? listed.map(({ id, name, branch, hostId, status }) =>
        ({ id, name, branch, hostId, status: { state: status?.state } })) : listed,
      guide: configView && attached && !env ? botGuide(attached, source, home, folder ?? null, locale) : null,
      agents: terminals,
      roleThreads: threads,
      bots: configView ? (demo ? [] : choices) : focusedBot && !focusedBot.attached
        ? choices.filter(b => b.id === focusedBot.id) : undefined,
      focusRevision,
      focusedBot,
      focusProbe: {
        source: focusSource,
        hasWorkspaceId: !!focusedContext?.workspaceId,
        inWorkspaceList: !!spaces?.workspaces.some((w) => w.id === focusedContext?.workspaceId),
        hasBranch: !!focusedContext?.branch,
        displayName: probeName(focusedContext?.displayName)
      },
      botsStale: directory.stale,
      runtimePartial: env
        ? !!runtime?.stale
        : !demo && (!spaces || !agents || !!spaces.truncated || !!spaces.statusTruncated)
    }
    const etag = digest(scoped && env ? result : {
      ...result,
      workspaces: listed.map(w => w.active || !w.status ? w :
        { ...w, status: { ...w.status, lastActivityAt: undefined } })
    })
    remoteFrame = env && !configView && !demo
      ? { state: ledgerState, focus, locale, etag, expires: started + 4800 }
      : undefined
    // The transport hint must not invalidate the content ETag.
    const syncing = directory.revalidating || runtime?.revalidating || botData?.revalidating
    const hint = syncing ? { revalidating: true } : {}
    return !create && input.ifNoneMatch === etag
      ? { unchanged: true, etag, ...hint } : { ...result, etag, ...hint }
  }

  let projectedCounts: { source: string; revision: number; counts: ReturnType<typeof stats> } | undefined
  async function updateBar({ running, needsYou }: ReturnType<typeof stats>) {
    const prefix = demo ? msg(locale, 'demoPrefix') : 'Relaypod · '
    await orca.host
      .call('statusBar.update', {
        id: 'factory-status',
        text: prefix + msg(locale, 'bar', { running, needs: needsYou }),
        tone: needsYou ? 'warning' : running ? 'success' : 'neutral',
        tooltip: msg(locale, 'open')
      })
      .catch(() => {})
  }
  async function publish(notify = true, workspace = false) {
    try {
      const state = current()
      const counts =
        !demo && projectedCounts?.source === file && projectedCounts.revision === state.revision
          ? projectedCounts.counts
          : stats(state.orders)
      const { needsYou } = counts
      const target = workspace && !demo && followed === state.config.attachedBot?.botId
        ? state.config.attachedBot : null
      orca.panels.post('factory.updated', { revision: state.revision, demo: !!demo, ...counts,
        ...(workspace && { workspace: true }),
        ...(target && { botId: target.botId, environment: target.environment ?? null }) })
      const increased = needsYou > lastNeeds
      lastNeeds = needsYou
      await updateBar(counts)
      if (!demo && notify && increased) {
        await orca.host.call('notifications.show', {
          title: 'Relaypod',
          body: msg(locale, 'notification', { count: needsYou })
        })
      }
    } catch {
      orca.log('无法刷新 Relaypod 状态，请检查工单库和宿主权限')
    }
  }
  const onChange = () => {
    if (!disposed && !demo) void publish()
  }
  function watchLedger(path: string) {
    const fallback = () => {
      watchFile(path, { interval: 1200, persistent: false }, onChange)
      return () => unwatchFile(path, onChange)
    }
    try {
      const watcher = watch(dirname(path), { persistent: false }, (_, name) => {
        if (name === basename(path) && !disposed && path === file) onChange()
      })
      let close = () => watcher.close()
      watcher.once('error', () => {
        watcher.close()
        if (!disposed && path === file) close = fallback()
      })
      return () => close()
    } catch {
      return fallback()
    }
  }
  let stopWatching = watchLedger(file)
  function switchFile(path: string) {
    if (path === file) return
    stopWatching()
    file = path
    stopWatching = watchLedger(file)
  }
  // Serialize persisted switches. If a newer event arrives during settings.set,
  // restore the previous value before the next switch and never expose the stale file.
  let switching = Promise.resolve()
  let writingSetting = false
  function selectFile(target: string, focus: number, setting = target) {
    const next = switching.then(async () => {
      if (demo || focus !== focusRevision || file === target) return
      writingSetting = true
      try {
        await orca.settings.set('stateFile', setting)
        if (demo || focus !== focusRevision) await orca.settings.set('stateFile', file)
        else switchFile(target)
      } finally {
        writingSetting = false
      }
    })
    switching = next.catch(() => {})
    return next
  }
  async function syncFocus({
    eventRevision,
    refresh,
    directoryRead,
    snapshot
  }: {
    eventRevision?: number
    refresh?: boolean
    directoryRead?: Promise<Directory>
    snapshot?: boolean
  } = {}) {
    const revision = eventRevision ?? focusRevision
    const [spaces, rawContext] = await Promise.all([
      orca.host.call('workspace.list', { includeStatus: true }).catch(() => null),
      eventRevision === undefined ? orca.host.call('workspace.readContext').catch(() => undefined) : undefined
    ])
    if (revision !== focusRevision) return
    const rows: Space[] = spaces?.workspaces ?? []
    const context = rawContext === undefined ? null : normalizeContext(rawContext)
    const key = contextKey(context)
    // The first read after an early event establishes a baseline without replacing the event.
    const initialSelection = context !== null && (focusRevision === 0 || focusSource === 'active')
    const newContext =
      rawContext !== undefined && key !== lastContextKey && (lastContextKey !== undefined || initialSelection)
    const candidate = newContext ? context : focusedContext
    const space = rows.find((w) => w.id === candidate?.workspaceId)
    const unlisted = candidate !== null && !candidate.branch && !space
    const active = rows.filter((w) => w.active === true)
    const added = active.filter((w) => !lastActiveIds.has(w.id))
    const entering =
      added.some((w) => w.kind === 'folder') ||
      ((newContext || eventRevision !== undefined) && (space?.kind === 'folder' || unlisted))
    const directory =
      !demo && (snapshot || unlisted || rows.some((w) => w.kind === 'folder'))
        ? await (directoryRead && (!entering || refresh) ? directoryRead : bots(refresh || entering))
        : { value: [], stale: false }
    if (revision !== focusRevision) return
    if (eventRevision === undefined) {
      if (newContext) {
        setFocus(context, 'context')
      } else if (spaces && !spaces.truncated) {
        const next = activeFallback(rows, active, added, directory)
        if (next)
          setFocus(
            { workspaceId: next.id, displayName: next.name.trim(), branch: next.branch?.trim() ?? '' },
            'active'
          )
      }
      if (rawContext !== undefined) lastContextKey = key
    }
    if (spaces && !spaces.truncated) lastActiveIds = new Set(active.map((w) => w.id))
    const focus = focusRevision
    const focusedBot = resolveFocusedBot(rows, directory)
    if (focusedBot?.attached && followed !== focusedBot.id) {
      const { id } = focusedBot
      const attached = current().config.attachedBot
      if (attached?.botId !== id || (attached.environment ?? null) !== focusedBot.serverName) {
        try {
          await selectFile(focusedBot.serverName ? remoteTarget(id, home) : botStatePath(id, home), focus)
        } catch {
          orca.log('无法跟随当前 Bot，请核对工作区和工单库设置')
          return { spaces, directory, focus, focusedBot }
        }
        if (focus !== focusRevision) return
      }
      // Repeated terminal events must not undo a deliberate manual override.
      followed = id
    }
    return { spaces, directory, focus, focusedBot }
  }
  const subscription = orca.settings.onDidChange(async ({ key }) => {
    if (key !== 'stateFile' || writingSetting) return
    try {
      const source = file
      const target = await configuredFile()
      if (file !== source || file === target) return
      switchFile(target)
      await publish(false)
    } catch {
      orca.log('Relaypod 工单库路径无效，保留当前路径')
    }
  })

  async function changeLocale(next: Locale) {
    const changed = locale !== next
    if (!changed && storedLocale === next) return savingLocale
    locale = next
    if (changed && demo) demo = translateDemo(demo, next)
    storedLocale = next
    savingLocale = savingLocale.then(() => orca.storage.set('uiLocale', next)).catch(() => {
      if (storedLocale === next) storedLocale = null
      orca.log('Relaypod: could not persist UI locale')
    })
    if (!changed) return savingLocale
    const state = current()
    const counts = !demo && projectedCounts?.source === file && projectedCounts.revision === state.revision
      ? projectedCounts.counts : stats(state.orders)
    await Promise.all([savingLocale, updateBar(counts)])
  }
  function handle(name: string, fn: (input: Input) => unknown) {
    orca.panels.handle('factory.' + name, async (input) => {
      try {
        check(input == null || (typeof input === 'object' && !Array.isArray(input)), '请求格式无效')
        const { locale: requestedLocale, ...data } = (input ?? {}) as Input
        if (requestedLocale !== undefined) await changeLocale(normalizeLocale(requestedLocale))
        if (data.demoMode === true || (data.demo === true && !demo))
          check(['snapshot', 'remoteSkill.read', 'bots', 'models', 'demo.clear'].includes(name), '演示期间禁止写入真实数据')
        if (
          data.environment !== undefined &&
          !['bot.bootstrap.status', 'bot.bootstrap', 'bot.attach'].includes(name)
        ) {
          verifySelector(data, current().config.attachedBot?.environment ?? null)
        }
        const writing = ![
          'snapshot',
          'remoteSkill.read',
          'orders.archive',
          'bot.repos',
          'github.merges',
          'bots',
          'models',
          'bot.bootstrap.status',
          'demo.load',
          'demo.clear'
        ].includes(name)
        if (writing) activeWrites++
        try {
          const result = await fn(data)
          if (name === 'snapshot' && result && typeof result === 'object' && 'unchanged' in result)
            return result as JsonValue
          return jsonReply(result)
        } finally {
          if (writing) activeWrites--
        }
      } catch (error) {
        if (!(error instanceof Error) || error instanceof LocalizedError || locale === 'zh') throw error
        const message = uiError(locale, error.message)
        if (message === error.message) throw error
        throw new Error(message, { cause: error })
      }
    })
  }
  function guard(input: Input) {
    check(
      input.demo === !!demo &&
        input.revision === current().revision &&
        (input.sourceFile === undefined || input.sourceFile === file),
      '数据已切换或 revision 冲突，请刷新后重试'
    )
  }
  async function guardFocus(input: Input) {
    if (input.focusRevision === undefined) return
    const selection = await syncFocus({ refresh: true })
    check(
      selection?.spaces && !selection.directory.stale && input.focusRevision === focusRevision,
      '工作区已切换，请刷新后确认目标'
    )
  }
  function writable() {
    check(current().config.attachedBot?.mode !== 'observe', '只读观测模式，请先切换到完整工作流')
  }
  function mutate(input: Input, update: (s: FactoryState) => FactoryState) {
    guard(input)
    writable()
    if (demo) demo = update(demo)
    else updateState(file, Number(input.revision), update)
  }
  async function deliverRemote(input: Input, event?: FactoryEvent) {
    guard(input)
    writable()
    const source = file
    const before = current()
    const bot = before.config.attachedBot
    check(!demo && bot?.environment && source === remoteTarget(bot.botId, home), '请先接入远端工作流')
    const host = verifiedRemote(bot, await bots(true))
    let command: RemoteCommand
    const retry = before.pending?.find((p) => p.pendingAction.orderId === input.id)?.pendingAction
    if (event?.type === 'add') {
      let title = remoteText(event.title, 240)
      check(title, '请填写任务标题')
      if (input.repoId) {
        const candidates = await host.freshRepos()
        const repo = candidates.find((r) => r.id === input.repoId)
        check(
          repo &&
            /^[\p{L}\p{N}._ -]{1,80}$/u.test(repo.name) &&
            candidates.filter((r) => r.name === repo.name).length === 1,
          '请选择唯一且有效的远端仓库'
        )
        title = remoteText('[' + repo.name + '] ' + title, 240)
      }
      const [order] = transition(before, { ...event, title }).orders
      command = {
        source: 'relaypod',
        intent: 'create',
        orderId: event.id,
        title: order.title,
        difficulty: order.difficulty,
        highRisk: order.highRisk
      }
    } else {
      const items = await host.freshItems().catch(() => null)
      check(items, '无法核验远端工单，请刷新后再试')
      const live = projectLedger(before, items, bot.environment)
      if (!event) {
        check(
          retry &&
            (retry.intent !== 'resolve' ||
              live.orders.some((o) => o.id === retry.orderId && o.stage === 'needs-you')) &&
            live.pending.some((p) => p.pendingAction.orderId === input.id),
          '此指令已更新，请刷新'
        )
        command = retry
      } else {
        check(event.type === 'resolve' && !retry, '已有待同步裁决，请刷新')
        const order = live.orders.find((o) => o.id === event.id)
        check(
          order?.orcaItemNumber && order.needsYouCard?.options.some((o) => o.action === event.action),
          '远端决策已变化，请刷新'
        )
        const note = event.note ? remoteText(event.note, 300) : ''
        command = {
          source: 'relaypod',
          intent: 'resolve',
          orderId: event.id,
          itemNumber: order.orcaItemNumber,
          action: event.action,
          ...(note && { note })
        }
      }
    }
    const url = await orca.secrets.get(hookKey(bot)).catch(() => null)
    guard(input)
    check(!demo && file === source, 'Bot 已切换')
    if (event)
      updateState(source, before.revision, (s) => ({
        ...s,
        revision: s.revision + 1,
        pending: [...(s.pending ?? []), { pendingAction: command, at: event.at }]
      }))
    let message = msg(locale, 'submitted')
    let sent = false
    if (!url) message = msg(locale, 'missingUrl')
    else
      try {
        const response = await deps.trigger(webhookUrl(url), command)
        check(response.status >= 200 && response.status < 300, '发送失败')
        sent = true
      } catch {
        message = msg(locale, 'sendError')
      }
    await publish(false)
    return { id: command.orderId, pendingAction: command.intent, sent, message }
  }
  handle('order.retry', (input) => deliverRemote(input))
  async function apply(input: Input, event: FactoryEvent) {
    if (current().config.attachedBot?.environment) return deliverRemote(input, event)
    mutate(input, (s) => transition(s, event))
    await publish()
    return { id: event.id }
  }
  handle('snapshot', snapshot)
  handle('remoteSkill.read', readRemoteSkill)
  handle('bot.repos', async input => {
    guard(input)
    const bot = current().config.attachedBot
    check(!demo && bot?.environment, '远端主机不可用，请刷新')
    const host = verifiedRemote(bot, await bots())
    const repos = await host.repoChoices()
    guard(input)
    return { repos }
  })
  handle('orders.archive', input => {
    guard(input)
    check(!demo && archive && !archive.demo && archive.source === file &&
      archive.revision === input.revision && archive.focus === focusRevision &&
      archive.locale === locale && archive.token === input.archiveToken, '数据已切换或 revision 冲突，请刷新后重试')
    const offset = input.offset ?? 0
    const limit = input.limit ?? archive.orders.length
    check(typeof offset === 'number' && Number.isSafeInteger(offset) && offset >= 0 &&
      typeof limit === 'number' && Number.isSafeInteger(limit) && limit > 0, '请求格式无效')
    return { orders: archive.orders.slice(offset, offset + limit), total: archive.orders.length }
  })
  let prCache: { repo: string; read: ReturnType<typeof cached<number[]>> } | undefined
  handle('github.merges', async input => {
    guard(input)
    const repo = current().config.githubIntake?.repo
    check(validPrRepo(repo) && repo === input.repo, '请填写有效的 GitHub 仓库 owner/repo')
    if (demo) {
      const now = Date.now()
      const times = [0, 1, 3, 7, 24, 25, 62, 95, 121, 160, 206, 380, 529, 752, 986]
        .map(hours => now - hours * 3600000)
      return { prMergeWindows: deliveryWindows(times, now) }
    }
    if (prCache?.repo !== repo) {
      prCache = { repo, read: cached(() => deps.listMergedPrTimes(repo), [], 90_000) }
    }
    const result = await prCache.read(input.refresh === true)
    guard(input)
    return { prMergeWindows: result.stale ? null : deliveryWindows(result.value) }
  })
  handle('bots', async (input) => {
    if (demo || input.demoMode === true) return { bots: [], stale: false }
    const result = await bots(input.refresh === true)
    return {
      bots: demo ? [] : result.value.filter((b) => directoryBot(b.id, { ...result, stale: false })),
      stale: result.stale
    }
  })
  handle('bot.bootstrap.status', async (input) => {
    const { botId, repoPath } = input
    check(safeBotId(botId), 'Bot ID 无效')
    check(!demo, '演示期间不读取真实 Bot')
    const directory = await bots(true)
    verifySelector(input, directoryBot(botId, directory)?.environment ?? null)
    return bootstrapStatus(botId, directory, true, repoPath)
  })
  handle('bot.bootstrap', async (input) => {
    const { botId, preset, expectedRevision } = input
    check(!demo && !input.demo && !input.demoMode, '演示期间不能套用流水线')
    check(safeBotId(botId), 'Bot ID 无效')
    check(preset === 'semi-auto' || preset === 'auto', '请选择有效的流水线预设')
    check(!bootstrapping, '正在接入 Bot，请稍后重试')
    bootstrapping = true
    try {
      const directory = await bots(true)
      const bot = directoryBot(botId, directory)
      check(bot, '本机或远端 Bot 不可用，请刷新')
      verifySelector(input, bot.environment)
      const host = bot.environment ? remote(botId, bot.environment, directory.value) : null
      await guardFocus(input)
      if (input.sourceFile !== undefined) guard(input)
      const target = host ? remoteTarget(botId, home) : bootstrapTarget(botId, home).target
      const { revision } = readState(target, 'fresh')
      check(
        expectedRevision === undefined || expectedRevision === revision,
        '目标工单库 revision 冲突，请刷新'
      )
      // A fresh preset should only use advertised effort levels. Preserve all later user choices.
      const catalog = host && revision === 0 ? await host.freshModels().catch(() => null) : null
      if (catalog) {
        await guardFocus(input)
        if (input.sourceFile !== undefined) guard(input)
      }
      const saved = updateState(target, revision, (state) => {
        const previous = state.config.attachedBot
        const attachedBot: BotBinding = {
          ...binding(bot, previous),
          mode: 'workflow',
          chatId: previous?.chatId ?? null
        }
        const config = configure(
          state.config,
          {
            mode: preset,
            mergePolicy: preset === 'auto' ? 'auto-merge-after-review' : 'manual-pr',
            maxReviewRounds: 3
          },
          []
        )
        if (catalog) {
          for (const role of ['planner', 'developer', 'reviewer', 'acceptance'] as const) {
            const current = config.roles[role]
            const candidates = catalog.filter((m) => m.agent === current.agent)
            const live =
              candidates.find((m) => m.model === current.model) ??
              (candidates.length === 1 ? candidates[0] : null)
            if (!live) continue
            const effortMap = defaultEfforts(live.efforts)
            if (role === 'planner' || role === 'acceptance')
              effortMap.easy = effortMap.hard = effortMap.medium
            config.roles[role] = { agent: live.agent, model: live.model, efforts: live.efforts, effortMap }
          }
        }
        if (
          previous?.mode === 'workflow' &&
          previous.name === bot.name &&
          previous.agent === bot.agent &&
          state.config.mode === preset &&
          state.config.mergePolicy === config.mergePolicy &&
          state.config.maxReviewRounds === 3
        )
          return state
        return changeConfig(state, { ...config, attachedBot })
      })
      const focus = focusRevision
      await selectFile(target, focus)
      check(focus === focusRevision && file === target, '工作区已切换，工单库已保存，请返回目标 Bot 继续同步')
      const skillAction = host ? 'embedded' : installScheduler(botId, home)
      const automationAction = host
        ? await host.ensureWakeAutomation(botId, saved.config).catch(error => {
            throw new LocalizedError(error instanceof PolicySyncError
              ? error.localized(locale) : msg(locale, 'partial'))
          })
        : await ensureWakeAutomation(botId).catch((error: Error) => {
            throw new Error('已绑定工单库并同步 Skill。' + error.message)
          })
      const webhookConfigured = !!(await orca.secrets
        .get(hookKey({ botId, environment: bot.environment }))
        .catch(() => null))
      return {
        botId,
        revision: saved.revision,
        stateFile: target,
        skillAction,
        automationAction,
        webhookConfigured,
        nextStep: webhookConfigured ? null : 'paste_webhook_url'
      }
    } finally {
      bootstrapping = false
      await publish(false)
    }
  })
  handle('bot.attach', async (input) => {
    check(!demo && (input.mode === 'observe' || input.mode === 'workflow'), '请选择真实 Bot 和接入模式')
    const directory = await bots(true)
    const bot = safeBotId(input.botId) && directoryBot(input.botId, directory)
    check(bot && !directory.stale, '本机或远端 Bot 不可用，请刷新列表')
    verifySelector(input, bot.environment)
    await guardFocus(input)
    guard(input)
    const target = bot.environment ? remoteTarget(bot.id, home) : botStatePath(bot.id, home)
    const other = readState(target, 'fresh')
    const previous = other.config.attachedBot
    check(!previous || previous.botId === bot.id, '此工单库已绑定其他 Bot')
    const attachedBot: BotBinding = {
      ...binding(bot, previous),
      mode: input.mode,
      chatId: input.chatId === undefined ? (previous?.chatId ?? null) : (input.chatId as string | null)
    }
    updateState(target, target === file ? Number(input.revision) : other.revision, (s) => {
      const existing = s.config.attachedBot
      if (
        existing?.botId === attachedBot.botId &&
        existing.mode === attachedBot.mode &&
        (existing.chatId ?? null) === attachedBot.chatId &&
        existing.name === attachedBot.name &&
        (existing.agent ?? null) === attachedBot.agent
      )
        return s
      return { ...s, revision: s.revision + 1, config: { ...s.config, attachedBot } }
    })
    await selectFile(target, focusRevision)
    await publish(false)
    return {
      attachedBot,
      stateFile: target,
      guide: bot.environment ? null : botGuide(attachedBot, target, home, undefined, locale)
    }
  })
  handle('worktree.adopt', async (input) => {
    check(!demo, '演示期间不能纳管真实工作区')
    check(!current().config.attachedBot?.environment, '远端工作区仅供查看')
    const spaces = await orca.host.call('workspace.list', { includeStatus: true })
    const w = spaces.workspaces.find((w) => w.id === input.workspaceId)
    check(w && w.kind === 'worktree' && activeSpace(w), '请选择活跃的 Worktree')
    const id = randomUUID()
    mutate(input, (s) =>
      adoptWorktreeOrder(s, {
        id,
        at: new Date().toISOString(),
        workspaceId: w.id,
        title: w.name.slice(0, 240),
        name: w.name,
        branch: w.branch,
        path: w.path,
        hostId: w.hostId
      })
    )
    await publish()
    return { id }
  })
  handle('models', (input) => input.demoMode === true && !demo
    ? { models: [], stale: false } : getModels(input.refresh === true, input.botId))
  handle('github.save', async (input) => {
    check(!demo, '演示期间不能修改 GitHub 调度')
    writable()
    guard(input)
    const source = file
    const { attachedBot, githubIntake: previous } = current().config
    check(attachedBot, '请先接入 Bot')
    if (attachedBot.environment) check(source === remoteTarget(attachedBot.botId, home), '远端配置路径不匹配')
    const intake = {
      enabled: input.enabled,
      repo: input.repo,
      events: input.events,
      fromAuthor: input.fromAuthor ?? null,
      automationId: null
    }
    validateGithubIntake(intake)
    const directory = await bots(true)
    const bot = directoryBot(attachedBot.botId, directory)
    check(bot && bot.environment === (attachedBot.environment ?? null), '本机或远端 Bot 不可用，请刷新列表')
    const github = attachedBot.environment ? verifiedRemote(attachedBot, directory) : deps
    const status = await github.loadBotGithubStatus(bot.id, bot.name, previous?.automationId, 'save')
    check(!intake.enabled || status.connected === true, '当前 Bot 尚未连接 GitHub')
    guard(input)
    check(!demo && source === file, '工单库已切换，请刷新后重试')
    const folder = attachedBot.environment ? undefined : botFolder(attachedBot, home, true)
    const skillPath = folder
      ? botGuide(attachedBot, source, home, folder).target
      : 'skills/relaypod-scheduler/SKILL.md'
    let managedAutomation = status.managedAutomation
    const saved = await updateStateAsync(source, Number(input.revision), async (s) => {
      const active = s.config.attachedBot
      check(active?.botId === bot.id && active.mode === 'workflow', 'Bot 已切换，请刷新后重试')
      managedAutomation = await github.syncGithubAutomation({
        ...(attachedBot.environment && { remotePrompt: remotePolicy(s.config) }),
        botId: bot.id,
        botName: bot.name,
        skillPath,
        intake: { ...intake, automationId: managedAutomation?.id ?? null },
        managedAutomation
      })
      check(!intake.enabled || managedAutomation?.enabled === true, '未能启用 GitHub 调度')
      const githubIntake = { ...intake, automationId: managedAutomation?.id ?? null }
      return { ...s, revision: s.revision + 1, config: { ...s.config, githubIntake } }
    })
    await publish(false)
    return { revision: saved.revision, githubIntake: saved.config.githubIntake, managedAutomation }
  })
  handle('config.save', async (input) => {
    const catalog =
      input.config && typeof input.config === 'object' && 'roles' in input.config
        ? (await getModels(true)).models
        : []
    guard(input)
    const target = input.stateFile === undefined ? file : statePath(String(input.stateFile))
    const update = (s: FactoryState) =>
      changeConfig(s, configure(s.config, input.config as ConfigPatch, catalog))
    if (target !== file) {
      check(!demo, '演示期间不能切换工单库')
      const other = readState(target, 'fresh')
      // Existing projects keep their own configuration. Never overwrite another project's settings.
      if (
        other.revision === 0 &&
        !other.config.attachedBot &&
        current().config.attachedBot?.mode !== 'observe'
      ) {
        updateState(target, 0, update)
      }
      await selectFile(target, focusRevision, String(input.stateFile))
    } else if (current().config.attachedBot?.environment) {
      writable()
      const bot = current().config.attachedBot!
      check(target === remoteTarget(bot.botId, home), '远端配置路径不匹配')
      const host = verifiedRemote(bot, await bots(true))
      guard(input)
      check(target === file && !bootstrapping, '正在切换或接入 Bot，请稍后重试')
      await updateStateAsync(target, Number(input.revision), async (s) => {
        const next = update(s)
        await host.syncExistingPolicies(bot.botId, next.config)
        return next
      })
    } else mutate(input, update)
    await publish(false)
    return { revision: current().revision }
  })
  handle('order.create', (input) =>
    apply(input, {
      type: 'add',
      at: new Date().toISOString(),
      id: randomUUID(),
      title: input.title,
      difficulty: input.difficulty,
      highRisk: input.highRisk,
      tags: input.tags,
      eventId: input.eventId
    } as FactoryEvent)
  )
  handle('order.resolve', (input) =>
    apply(input, {
      type: 'resolve',
      at: new Date().toISOString(),
      id: input.id,
      action: input.action,
      note: input.note,
      eventId: input.eventId
    } as FactoryEvent)
  )
  handle('worker.steer', async (input) => {
    check(!demo && !input.demoMode, '演示期间禁止写入真实数据')
    writable()
    const { dispatchId } = input
    check(validDispatch(dispatchId) && Object.keys(input).every(k =>
      ['dispatchId', 'message', 'environment', 'demoMode', 'demo'].includes(k)), '纠偏指令无效')
    const message = steerText(input.message)
    const source = file
    const state = current()
    const bot = state.config.attachedBot
    check(bot, '无法确认 Worker 正在运行')
    const directory = await bots(true)
    const target = directoryBot(bot.botId, directory)
    const env = bot.environment ?? null
    check(target && target.environment === env && target.name === bot.name &&
      (!env || (validEnvironment(env) && input.environment === env)), '无法确认 Worker 正在运行')
    const runtime = env ? { workers: await verifiedRemote(bot, directory).freshWorkers().catch(() => []), stale: false }
      : await deps.loadBotRuntime(target.name, target.id, true)
    check(!runtime.stale && runtime.workers.some(w => w.dispatchId === dispatchId &&
      ['working', 'running', 'active'].includes(w.state)), '无法确认 Worker 正在运行')
    check(!demo && source === file && current().revision === state.revision &&
      current().config.attachedBot?.botId === bot.botId, '看板已切换，请刷新后重试')
    return sendSteer(dispatchId, message, env, deps.queryCli)
  })
  handle('order.reconcile', async (input) => {
    check(!demo && !input.demoMode, '演示期间禁止写入真实数据')
    writable()
    const { expectedRevision, action, id, kind } = input
    const source = file
    const state = current()
    const bot = state.config.attachedBot
    check(!bot?.environment && field(id) && (kind === 'stale_dispatch' || kind === 'missing_worktree') &&
      (action === 'planned' || action === 'needs-you' || action === 'complete' || action === 'cancel'), '异常已变化，请刷新后重试')
    check(expectedRevision === state.revision && (input.sourceFile === undefined || input.sourceFile === file),
      '数据已切换或 revision 冲突，请刷新后重试')
    const selection = await syncFocus({ snapshot: true, refresh: true })
    check(selection, '工作区已切换，请刷新后确认目标')
    const target = bot && localBot(bot, selection.directory)
    check(!bot || target, '无法确认 Worker 正在运行')
    const runtime = target ? await deps.loadBotRuntime(target.name, target.id, true) : null
    const anomalies = await diagnostics(state, selection.spaces, runtime)
    check(!demo && source === file && selection.focus === focusRevision &&
      anomalies.some(a => a.orderId === id && a.kind === kind), '异常已变化，请刷新后重试')
    const saved = updateState(source, expectedRevision, s =>
      transition(s, { type: 'reconcile', id, action, kind, at: new Date().toISOString() }))
    await publish()
    return { ok: true, revision: saved.revision }
  })
  async function focusRemote(
    attached: AttachedBot,
    input: Input,
    target: { dispatchId?: string | null; terminalId?: string | null; workspaceId?: string }
  ) {
    const environment = attached.environment
    check(validEnvironment(environment) && input.environment === environment, '远端主机不匹配，请刷新')
    const source = file
    const focus = focusRevision
    function stillCurrent() {
      check(!demo && source === file && focus === focusRevision, '看板已切换，请刷新后重试')
    }
    const host = verifiedRemote(attached, await bots())
    stillCurrent()
    let { dispatchId, terminalId } = target
    if (target.workspaceId) {
      // Use the same dispatch/Worktree association as Map, without probing every Worker.
      const { ledger, runtime, spaces } = await host.read(false)
      stillCurrent()
      const state = projectLedger(current(), ledger.value, environment, locale)
      const threads = roleThreads(state, associate(state, spaces, locale), [], runtime, null, undefined, false)
      const matches = Object.values(threads).flat().filter(t =>
        t.kind === 'worker' && t.workspaceId === target.workspaceId)
      if (runtime.stale || matches.length !== 1) throw new LocalizedError(msg(locale, 'remoteSpace'))
      dispatchId = matches[0].dispatchId
      terminalId = matches[0].terminalId
    } else if (terminalId) {
      // Only trust a panel-supplied handle when the paired Bot lists it for this dispatch.
      const listed = await host.workers()
      if (listed.stale || !listed.value.some(w =>
        w.terminalId === terminalId && (!dispatchId || w.dispatchId === dispatchId))) terminalId = null
    }
    async function attempt(handle: string) {
      stillCurrent()
      const result = await host.switchTerminal(handle).catch(() => null)
      return result?.navigated === true
    }
    if (terminalId && await attempt(terminalId)) return { switched: 'thread' }
    if (dispatchId) {
      stillCurrent()
      const worker = await host.worker(dispatchId)
      for (const handle of worker?.handles ?? []) {
        if (handle !== terminalId && await attempt(handle)) return { switched: 'thread' }
      }
    }
    throw new LocalizedError(msg(locale, 'remoteFocus'))
  }
  handle('worker.focus', async (input) => {
    const { terminalId, dispatchId, botChatId, workspaceId } = input
    check(!demo, '演示数据不支持跳转真实线程')
    check(
      Object.keys(input).every((k) =>
        ['terminalId', 'dispatchId', 'botChatId', 'workspaceId', 'environment'].includes(k)
      ) &&
        (terminalId == null || validTerminal(terminalId)) &&
        (dispatchId == null || validDispatch(dispatchId)) &&
        (botChatId == null || (validSession(botChatId) && !dispatchId)) &&
        (workspaceId == null || (field(workspaceId, 4096) && !/[\x00-\x1f]/.test(workspaceId))) &&
        (terminalId || dispatchId || botChatId || workspaceId),
      '线程跳转参数无效'
    )
    const source = file
    function stillCurrent() {
      check(!demo && source === file, '看板已切换，请刷新后重试')
    }
    const attached = current().config.attachedBot
    if (attached?.environment) {
      check(terminalId == null || validHandle(terminalId), '线程跳转参数无效')
      if (botChatId || (!dispatchId && !terminalId)) throw new LocalizedError(msg(locale, 'remoteFocus'))
      return focusRemote(attached, input, { dispatchId, terminalId })
    }
    // Never pass a panel-supplied handle directly to the CLI.
    let verifiedChat: string | null = null
    let fallback: string | null = null
    if (botChatId) {
      const bot = current().config.attachedBot
      const verified = bot && localBot(bot, await bots())
      check(bot && verified, '调度 Bot 不可用，请刷新后重试')
      fallback = botFolder(bot, home) ?? null
      verifiedChat = await deps.loadBotHomeSession(verified.name).catch(() => null)
      // If chat discovery is temporarily unavailable only use the verified Bot folder.
      check(verifiedChat === botChatId || (!verifiedChat && fallback), '调度主聊天不可用，请刷新后重试')
    }
    if (terminalId && (!botChatId || verifiedChat)) {
      const listed = await orca.host.call('agents.list').catch(() => null)
      let exists = listed?.agents.some((a) => a.terminalId === terminalId)
      if (!exists && workspaceId) {
        const spaces = await orca.host.call('workspace.list').catch(() => null)
        const space = findSpace(spaces?.workspaces ?? [], workspaceId)
        if (space) {
          const list = await orca.host.call('terminal.list', { workspaceId: space.id }).catch(() => null)
          exists = list?.terminals.some((t) => t.id === terminalId)
        }
      }
      if (exists) {
        stillCurrent()
        const focused = await orca.host.call('terminal.focus', { terminalId }).catch(() => null)
        if (focused?.focused === true) return { switched: 'thread' }
      }
    }
    const worker = dispatchId ? await deps.inspectWorkerHandle(dispatchId).catch(() => null) : null
    fallback ??= worker?.worktreeId ?? null
    const handles = verifiedChat ? ['orca_session_id:' + verifiedChat] : worker?.handles ?? []
    for (const handle of handles) {
      if (!validHandle(handle)) continue
      stillCurrent()
      const result = await deps.switchTerminal(handle).catch(() => null)
      if (result?.navigated === true) return { switched: 'thread' }
    }
    if (fallback || workspaceId) {
      const spaces = (await orca.host.call('workspace.list').catch(() => null))?.workspaces ?? []
      const tree = current().orders.find((o) => workspaceOf(o) === workspaceId)?.worktree
      const matched =
        (fallback && findSpace(spaces, fallback)) ||
        (!botChatId && workspaceId && findSpace(spaces, workspaceId, false, tree))
      if (matched) {
        stillCurrent()
        const result = await orca.host.call('workspace.open', { workspaceId: matched.id }).catch(() => null)
        if (result?.opened === true) {
          const reason = worker?.released
            ? 'released'
            : worker?.surface === 'background'
              ? 'background'
              : 'fallback'
          return { switched: 'workspace', reason, workspaceName: matched.name }
        }
      }
    }
    throw new Error('无法切换到此线程或工作区，请刷新看板后重试')
  })
  handle('order.openWorkspace', async (input) => {
    check(!demo && field(input.workspaceId, 4096) && !/[\x00-\x1f]/.test(input.workspaceId) &&
      Object.keys(input).every(k => ['workspaceId', 'environment'].includes(k)), '请指定真实工作区')
    const bot = current().config.attachedBot
    if (bot?.environment) return focusRemote(bot, input, { workspaceId: input.workspaceId })
    const source = file
    const result = await orca.host.call('workspace.list')
    check(source === file, '看板已切换')
    const id = input.workspaceId
    let workspace = result.workspaces.find((w) => w.id === id)
    if (!workspace) {
      const tree = current().orders.find((o) => workspaceOf(o) === id)?.worktree
      workspace = treeResolver(result.workspaces)(id, tree)
    }
    check(!demo && workspace, '工作区不存在')
    return orca.host.call('workspace.open', { workspaceId: workspace.id })
  })
  handle('demo.load', async () => {
    check(!activeWrites && !bootstrapping, '正在保存，请稍后再进入演示')
    demo = demoState(Date.now(), locale)
    await publish(false)
    return { demo: true }
  })
  handle('demo.clear', async () => {
    demo = undefined
    await publish(false)
    return { demo: false }
  })
  handle('webhook.save', async (input) => {
    check(!demo, '演示期间不修改 Webhook')
    if (input.sourceFile !== undefined) guard(input)
    writable()
    const bot = current().config.attachedBot
    const secret = hookKey(bot)
    if (bot?.environment) verifiedRemote(bot, await bots(true))
    const url = webhookUrl(input.url)
    const protection = await orca.host.call('secrets.protection')
    check(protection.status === 'os-keyring', '系统密钥环不可用')
    check(!demo && secret === hookKey(current().config.attachedBot), 'Bot 已切换')
    writable()
    await orca.secrets.set(secret, url)
    await publish(false)
    return { configured: true }
  })
  const answering = new Set<string>()
  handle('item.answer', async (input) => {
    const { itemNumber, questionEventId, botId, answers } = input
    const invalid = '答复内容无效，请检查每题的选择'
    check(!demo && input.demo === false && (input.demoMode === undefined || input.demoMode === false) &&
      Number.isSafeInteger(input.focusRevision) && input.sourceFile === file &&
      typeof itemNumber === 'number' && Number.isSafeInteger(itemNumber) && itemNumber > 0 &&
      validEvent(questionEventId) && safeBotId(botId) && Array.isArray(answers) &&
      Object.keys(input).every(k => ['demo', 'demoMode', 'sourceFile', 'revision', 'focusRevision',
        'environment', 'botId', 'itemNumber', 'questionEventId', 'answers'].includes(k)), invalid)
    guard(input)
    writable()
    const bot = current().config.attachedBot
    check(bot?.botId === botId && bot.mode === 'workflow', 'Bot 已切换，请刷新后重试')
    check(input.focusRevision === focusRevision, '工作区已切换，请刷新后确认目标')
    const key = JSON.stringify([hookKey(bot), itemNumber, questionEventId])
    check(!answering.has(key), '请稍后再试')
    answering.add(key)
    try {
      const url = await orca.secrets.get(hookKey(bot)).catch(() => null)
      check(url, '请先保存 Webhook')
      const target = webhookUrl(url)
      const directory = await bots(true)
      const stale = '原生问题已变化或无法核验，请刷新后重试'
      let question
      if (bot.environment) {
        check(file === remoteTarget(botId, home), stale)
        const rows = await verifiedRemote(bot, directory).freshItems().catch(() => [])
        const items = rows.filter(r => (r as { number?: number } | null)?.number === itemNumber)
        check(items.length === 1, stale)
        question = projectItem(items[0], bot.environment)?.nativeQuestion
      } else {
        const local = localBot(bot, directory)
        check(local, stale)
        const rows = await listBotItems(deps.queryCli, botId, local.name).catch(() => [])
        const items = rows.filter(r => (r as { number?: number } | null)?.number === itemNumber)
        check(items.length === 1, stale)
        question = projectItem(items[0], 'local')?.nativeQuestion
      }
      check(question?.eventId === questionEventId && question.itemNumber === itemNumber, stale)
      const command = answerCommand(question, answers)
      await guardFocus(input)
      guard(input)
      writable()
      check(!demo && hookKey(current().config.attachedBot) === hookKey(bot), 'Bot 已切换，请刷新后重试')
      const result = await deps.trigger(target, command).catch(() => null)
      check(result && result.status >= 200 && result.status < 300, '答复发送失败，请核对 Webhook 和原生卡片')
      return { sent: true }
    } finally {
      answering.delete(key)
    }
  })
  handle('webhook.test', async (input) => {
    check(
      !demo && (input.intent === 'wake' || input.intent === 'test' || input.intent === undefined),
      '不允许触发 Webhook'
    )
    writable()
    const secret = hookKey(current().config.attachedBot)
    if (input.sourceFile !== undefined) guard(input)
    const attached = current().config.attachedBot
    if (attached?.environment) verifiedRemote(attached, await bots(true))
    const url = await orca.secrets.get(secret)
    await guardFocus(input)
    check(!demo && secret === hookKey(current().config.attachedBot), 'Bot 已切换')
    writable()
    check(url, '请先保存 Webhook')
    check(Date.now() - lastHook >= 5000, '请稍后再试')
    lastHook = Date.now()
    return deps.trigger(webhookUrl(url), attached?.environment || input.intent === 'wake' ? 'wake' : 'test')
  })
  const open = async (create: boolean) => {
    pendingCreate = create
    if (demo) {
      orca.panels.post('factory.updated', { create })
      return 'Relaypod'
    }
    try {
      await deps.revealBoard()
    } catch {
      return msg(locale, 'sidebar')
    }
    orca.panels.post('factory.updated', { create })
    return create ? 'Relaypod · ' + msg(locale, 'new') : 'Relaypod'
  }
  orca.commands.register('factory.open', () => open(false))
  orca.commands.register('factory.create', () => open(true))
  orca.commands.register('factory.refresh', async () => {
    const directory = await getModels(true)
    orca.panels.post('factory.updated', { models: true })
    return directory.stale ? msg(locale, 'catalog') : msg(locale, 'models', { count: directory.models.length })
  })
  orca.events.on('agent.status.changed', () => publish())
  orca.events.on('workspace.changed', async ({ context }) => {
    const previous = focusRevision
    setFocus(normalizeContext(context), 'event')
    if (!demo && previous !== focusRevision) await syncFocus({ eventRevision: focusRevision })
    await publish(false, true)
  })
  // Subscribing also sends the initial workspace.changed. Retry if that delivery
  // superseded the first list read before startup finished.
  if (!(await syncFocus())) await syncFocus()
  await publish(false)
  // Yield to an immediate demo snapshot. A cold live read joins this same flight.
  const warmup = setTimeout(() => {
    if (!disposed && !demo) void bots().catch(() => {})
  }, 0)
  return () => {
    clearTimeout(warmup)
    clearTimeout(syncTimer)
    homeLookup = undefined
    disposed = true
    clearTimeout(progressTimer)
    stopWatching()
    subscription.dispose()
  }
}
