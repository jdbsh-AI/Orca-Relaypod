import {
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { check, configure, defaultConfig, field, resolveEffort, roleConfig } from './effort-router.ts'
import { defaultNeedsYouCard, executing, executionDispatch, initialState, localTreePath, validateTree, workspaceOf } from './state-machine.ts'
import { validatePending } from '../remote-ledger.ts'
import { failureKinds, levels, roles, stages, validEnvironment } from './types.ts'
import type { FactoryState, GithubIntakeConfig, MergeWindows, NeedsYouCard, ReconcileAnomaly, WorkOrder, Worktree } from './types.ts'

export function defaultStatePath(): string {
  return join(homedir(), '.relaypod', 'state.json')
}

export function safeBotId(id: unknown): id is string {
  return field(id, 128) && /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(id)
}

export function botStatePath(id: string, home = homedir()): string {
  check(safeBotId(id), 'Bot ID 无效')
  return join(home, '.relaypod', 'bots', id + '.json')
}

export function statePath(setting?: string): string {
  const file =
    setting || process.env.RELAYPOD_STATE_FILE || process.env.ORCA_FACTORY_STATE_FILE || defaultStatePath()
  check(isAbsolute(file) && file.endsWith('.json') && !file.includes('\0'), '工单库须为 .json 绝对路径')
  return file
}

export function validGithubRepo(value: unknown): value is string {
  return field(value) && /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(value)
}

export function validateGithubIntake(value: unknown): asserts value is GithubIntakeConfig {
  check(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((key) =>
        ['enabled', 'repo', 'events', 'fromAuthor', 'automationId'].includes(key)
      ),
    'GitHub 调度配置无效'
  )
  const { enabled, repo, events, fromAuthor, automationId } = value as GithubIntakeConfig
  check(typeof enabled === 'boolean', 'GitHub 调度开关无效')
  check((!enabled && repo === '') || validGithubRepo(repo), '请填写有效的 GitHub 仓库 owner/repo')
  check(
    Array.isArray(events) &&
      events.length > 0 &&
      events.length <= 2 &&
      new Set(events).size === events.length &&
      events.every((event) => event === 'issue_opened' || event === 'pr_opened'),
    '请选择新 Issue 或新 PR'
  )
  check(
    fromAuthor === null ||
      (field(fromAuthor) && /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/.test(fromAuthor)),
    'GitHub 作者用户名无效'
  )
  check(automationId === null || safeBotId(automationId), '自动化 ID 无效')
}

const validItem = (n: number) => Number.isSafeInteger(n) && n > 0
const singleLine = (value: string, max: number) =>
  field(value, max) && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(value) && value === value.trim()

function validateCard(card: NeedsYouCard, count: number) {
  check(
    card &&
      typeof card === 'object' &&
      !Array.isArray(card) &&
      Object.keys(card).every((k) => ['context', 'question', 'options', 'orcaItemNumber'].includes(k)) &&
      field(card.context, 2000) &&
      !card.context.includes('\0') &&
      singleLine(card.question, 140) &&
      (card.orcaItemNumber == null || validItem(card.orcaItemNumber)) &&
      Array.isArray(card.options) &&
      card.options.length === count,
    '决策卡无效'
  )
  for (const option of card.options) {
    check(
      option &&
        typeof option === 'object' &&
        !Array.isArray(option) &&
        Object.keys(option).every((k) => ['action', 'label', 'detail', 'recommended'].includes(k)) &&
        ['approve', 'rework', 'cancel'].includes(option.action) &&
        singleLine(option.label, 80) &&
        !option.label.includes('|') &&
        (option.detail == null || (singleLine(option.detail, 200) && !option.detail.includes('|'))) &&
        (option.recommended === undefined || typeof option.recommended === 'boolean'),
      '决策选项无效'
    )
  }
  check(
    new Set(card.options.map((o) => o.action)).size === card.options.length &&
      new Set(card.options.map((o) => o.label)).size === card.options.length &&
      card.options.filter((o) => o.recommended).length <= 1,
    '决策选项重复'
  )
}

function validate(s: FactoryState) {
  check(
    s?.schemaVersion === 1 &&
      Number.isSafeInteger(s.revision) &&
      s.revision >= 0 &&
      Array.isArray(s.orders) &&
      Array.isArray(s.mergeQueue) &&
      Array.isArray(s.processedEventIds),
    '工单库格式无效'
  )
  const { config } = s
  check(config?.mode && config.mergePolicy && config.maxReviewRounds && config.roles, '工单配置不完整')
  // Only absent v1 fields receive defaults. Reject null, numeric strings and out-of-range values.
  if (!Object.hasOwn(config, 'maxConcurrency')) config.maxConcurrency = 2
  if (!Object.hasOwn(config, 'maxAutoRetries')) config.maxAutoRetries = 1
  const { attachedBot, githubIntake, ...policy } = config
  if (githubIntake !== undefined) validateGithubIntake(githubIntake)
  if (attachedBot?.transport === 'remote-items') {
    check(
      attachedBot.isLocal === false &&
        validEnvironment(attachedBot.environment) &&
        !s.orders.length &&
        !s.mergeQueue.length &&
        !s.processedEventIds.length,
      '远端绑定或指令镜像无效'
    )
    validatePending(s.pending ?? [])
  } else
    check(
      !s.pending &&
        attachedBot?.isLocal !== false &&
        attachedBot?.environment == null &&
        (!attachedBot?.transport || attachedBot.transport === 'local-file'),
      '本机绑定无效'
    )
  if (attachedBot !== undefined) {
    check(
      attachedBot &&
        safeBotId(attachedBot.botId) &&
        field(attachedBot.name) &&
        (attachedBot.mode === 'observe' || attachedBot.mode === 'workflow') &&
        (attachedBot.agent == null || field(attachedBot.agent)) &&
        (attachedBot.chatId == null || field(attachedBot.chatId)),
      'Bot 接入配置无效'
    )
  }
  configure(
    defaultConfig(),
    policy,
    Object.values(config.roles).map((r) => ({ ...r, label: r.model }))
  )
  for (const role of roles) {
    const model = config.roles[role]
    check(
      model?.effortMap && levels.every((level) => Object.hasOwn(model.effortMap, level)),
      '模型配置不完整'
    )
    roleConfig(model, model.effortMap)
  }
  const items = new Set<number>()
  for (const o of s.orders) {
    check(
      stages.includes(o.stage) && (o.stage !== 'canceled' || !!o.cancelledAt) &&
        levels.includes(o.difficulty) &&
        Number.isSafeInteger(o.consecutiveRejects) &&
        o.consecutiveRejects >= 0 &&
        (o.retryPath == null || o.retryPath === 'A' || o.retryPath === 'B') &&
        (o.suggestedDifficulty == null || levels.includes(o.suggestedDifficulty)) &&
        Array.isArray(o.reviews) &&
        Array.isArray(o.history) &&
        o.history.length > 0 &&
        typeof o.highRisk === 'boolean',
      '工单记录无效'
    )
    check(o.autoRetries === undefined || (Number.isInteger(o.autoRetries) && o.autoRetries >= 0 &&
      o.autoRetries <= 3), '重试次数无效')
    const failure = o.lastFailure
    check(failure == null || (failureKinds.includes(failure.kind) && field(failure.at) &&
      Number.isFinite(Date.parse(failure.at)) && field(failure.summary, 2000) &&
      typeof failure.recoverable === 'boolean'), '故障记录无效')
    if (o.resumeStage !== undefined)
      check(o.stage === 'needs-you' && ['planned', 'building', 'proving'].includes(o.resumeStage) &&
        ['retry-limit', 'blocker', 'takeover', 'stale_dispatch', 'missing_worktree'].includes(o.needsYouReason ?? ''),
        '恢复阶段无效')
    if (o.worktree !== undefined) {
      validateTree(o.worktree)
      check(
        !o.worktree.workspaceId || !o.worktreeId || o.worktree.workspaceId === o.worktreeId,
        '工作区编号冲突'
      )
    }
    for (const step of o.history) {
      check(step.orcaItemNumber === undefined || validItem(step.orcaItemNumber), '历史 Item 编号无效')
    }
    if (o.needsYouCard !== undefined) {
      check(o.stage === 'needs-you' && !o.cancelledAt, '工单已无待处理决策')
      validateCard(o.needsYouCard, o.resumeStage && o.needsYouReason !== 'retry-limit' ? 2 : 3)
      if (o.resumeStage) check(o.needsYouCard.options.some(o => o.action === 'approve') &&
        o.needsYouCard.options.some(o => o.action === 'cancel'), '决策选项无效')
      const item = o.needsYouCard.orcaItemNumber
      if (item != null) {
        check(!items.has(item), 'Item 已绑定其他决策')
        items.add(item)
      }
    }
    check(!o.circuitBroken || o.stage === 'needs-you', '熔断状态无效')
  }
  const queued = new Set<string>()
  for (const entry of s.mergeQueue) {
    const o = s.orders.find((o) => o.id === entry.orderId)
    check(
      !queued.has(entry.orderId) &&
        o &&
        !o.cancelledAt &&
        o.stage === 'proving' &&
        o.approvedSha &&
        o.approvedSha === o.reviewedSha &&
        o.approvedSha === entry.approvedSha &&
        typeof entry.manual === 'boolean' &&
        (!o.highRisk || entry.manual) &&
        (!entry.manual || o.ownerApprovedSha === o.approvedSha),
      '合并队列无效'
    )
    queued.add(entry.orderId)
  }
  return s
}

// Only display reads share validated state. The revision check under the lock always
// decodes the file again and hands the updater its own mutable copy.
type StateMemo = { mtimeMs: number; size: number; ino: number; state: FactoryState; json?: string }
const recentStates = new Map<string, StateMemo>()

function freezeSnapshot(value: unknown) {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return
  for (const child of Object.values(value)) freezeSnapshot(child)
  Object.freeze(value)
}

export function readState(file = statePath(), mode: 'copy' | 'snapshot' | 'fresh' = 'copy'): FactoryState {
  try {
    const { mtimeMs, size, ino } = statSync(file)
    let entry = recentStates.get(file)
    if (mode === 'fresh' || !entry || entry.mtimeMs !== mtimeMs || entry.size !== size || entry.ino !== ino) {
      const state = validate(JSON.parse(readFileSync(file, 'utf8')))
      // Older schema-v1 ledgers have no card. Materialize it without a write or revision bump.
      for (const order of state.orders) {
        if (order.stage === 'needs-you' && !order.cancelledAt) order.needsYouCard ??= defaultNeedsYouCard(order)
      }
      if (mode === 'fresh') return state
      entry = { mtimeMs, size, ino, state }
      if (recentStates.size >= 8) recentStates.delete(recentStates.keys().next().value!)
      recentStates.set(file, entry)
    }
    if (mode === 'snapshot') {
      freezeSnapshot(entry.state)
      return entry.state
    }
    // Non-panel callers keep the original independent, mutable return contract.
    return JSON.parse(entry.json ??= JSON.stringify(entry.state))
  } catch (err) {
    recentStates.delete(file)
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return initialState()
    throw new Error('无法读取工单库，请核对文件格式及权限', { cause: err })
  }
}

function lockState(file: string, expected: number) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 })
  const lock = file + '.lock'
  let fd: number
  try {
    fd = openSync(lock, 'wx', 0o600)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('工单库正在写入，请刷新后重试')
    throw err
  }
  const release = () => {
    closeSync(fd)
    unlinkSync(lock)
  }
  try {
    writeFileSync(fd, String(process.pid))
    const previous = readState(file, 'fresh')
    if (previous.revision !== expected)
      throw Object.assign(new Error('revision 冲突，请刷新后重试'), { code: 'conflict' })
    return { previous, release }
  } catch (err) {
    release()
    throw err
  }
}

function commitState(file: string, previous: FactoryState, next: FactoryState) {
  if (next === previous && existsSync(file)) return previous
  check(next === previous || next.revision === previous.revision + 1, 'revision 必须递增一次')
  validate(next)
  const tmp = file + '.' + randomUUID() + '.tmp'
  const output = openSync(tmp, 'wx', 0o600)
  try {
    try {
      writeFileSync(output, JSON.stringify(next) + '\n')
      fsyncSync(output)
    } finally {
      closeSync(output)
    }
    renameSync(tmp, file)
    recentStates.delete(file)
  } catch (err) {
    if (existsSync(tmp)) unlinkSync(tmp)
    throw err
  }
  return next
}

export function updateState(
  file: string,
  expected: number,
  update: (s: FactoryState) => FactoryState
): FactoryState {
  const { previous, release } = lockState(file, expected)
  try {
    return commitState(file, previous, update(previous))
  } finally {
    release()
  }
}

// Serialize a remote edit with its local revision check and atomic rename.
export async function updateStateAsync(
  file: string,
  expected: number,
  update: (s: FactoryState) => Promise<FactoryState>
): Promise<FactoryState> {
  const { previous, release } = lockState(file, expected)
  try {
    return commitState(file, previous, await update(previous))
  } finally {
    release()
  }
}

export function stats(orders: WorkOrder[]) {
  const counts = { running: 0, needsYou: 0, merged: 0, planned: 0 }
  for (const o of orders) {
    if (o.cancelledAt) continue
    if (o.stage === 'needs-you') counts.needsYou++
    else if (o.stage === 'merged' || o.stage === 'planned') counts[o.stage]++
    else counts.running++
  }
  return counts
}

// Count the same deduplicated threads the Map renders. Slot reservations stay independent.
export function runningWorkers(threads: { kind: string; state: string }[]) {
  return threads.filter(t => t.kind === 'worker' && t.state === 'working').length
}

type WorkerObservation = { dispatchId?: string | null; state: string }
export const liveWorkerStates = ['working', 'running', 'active', 'waiting', 'blocked', 'permission']

// Reserve one slot per executing order, including an in-flight handoff. A Bot may
// also have live work outside the ledger. Count each known dispatch only once.
export function concurrency(state: FactoryState, workers: WorkerObservation[] = []) {
  const limit = state.config.maxConcurrency
  const orders = state.orders.filter(executing)
  const seen = new Set(orders.map(executionDispatch).filter(Boolean))
  let active = orders.length
  for (const { dispatchId, state } of workers) {
    if (!liveWorkerStates.includes(state) || (dispatchId && seen.has(dispatchId))) continue
    if (dispatchId) seen.add(dispatchId)
    active++
  }
  return { limit, active, available: Math.max(0, limit - active) }
}

// null means unknown (failed, stale or partial inventory), never an empty host.
export function reconcileDiagnostics(
  state: FactoryState,
  liveWorkers: WorkerObservation[] | null,
  workspaces: (Worktree & { id?: string; kind?: string })[] | null
): ReconcileAnomaly[] {
  const anomalies: ReconcileAnomaly[] = []
  const live = new Set(liveWorkers?.filter(w => liveWorkerStates.includes(w.state)).map(w => w.dispatchId))
  const local = workspaces?.filter(w => (!w.kind || w.kind === 'worktree') && (!w.hostId || w.hostId === 'local'))
  for (const order of state.orders) {
    if (order.cancelledAt || !['building', 'proving'].includes(order.stage)) continue
    const dispatch = executionDispatch(order)
    if (dispatch && liveWorkers && !live.has(dispatch))
      anomalies.push({ orderId: order.id, kind: 'stale_dispatch' })
    const id = workspaceOf(order)
    const path = localTreePath(id, order.worktree)
    if (path && local && !local.some(w => (id && (w.id ?? w.workspaceId) === id) ||
      localTreePath(w.id ?? w.workspaceId, w) === path))
      anomalies.push({ orderId: order.id, kind: 'missing_worktree' })
  }
  return anomalies
}

export function buildMiseSnapshot(state: FactoryState, runtimeSummary: Record<string, unknown> = {}) {
  const routes = Object.fromEntries(
    roles.map((role) => [
      role,
      Object.fromEntries(levels.map((level) => [level, resolveEffort(state.config.roles[role], level)]))
    ])
  )
  return {
    revision: state.revision,
    config: state.config,
    routes,
    concurrency: concurrency(state),
    stats: stats(state.orders),
    runtime: runtimeSummary,
    mergeQueue: state.mergeQueue,
    orders: state.orders
      .filter((o) => !o.cancelledAt && o.stage !== 'merged')
      .map(({ history, reviews, ...order }) => ({
        ...order,
        lastReview: reviews.at(-1),
        lastAction: history.at(-1)
      }))
  }
}

// Map local calendar dates to consecutive integers, even across 23/25-hour DST days.
const dayNumber = (date: Date) =>
  Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000
const dayLabel = (day: number) => new Date(day * 86400000).toISOString().slice(0, 10)

// Remote Items use epoch zero when no usable timestamp is available.
const validMergeTime = (time: number) => Number.isFinite(time) && time > 0

export function mergeTime(order: WorkOrder) {
  const explicit = Date.parse(order.mergedAt ?? '')
  if (validMergeTime(explicit)) return explicit
  for (let i = (order.history?.length ?? 0) - 1; i >= 0; i--) {
    const step = order.history[i]
    if (step.stage !== 'merged') continue
    const time = Date.parse(step.at)
    if (validMergeTime(time)) return time
  }
  const updated = Date.parse(order.updatedAt)
  return validMergeTime(updated) ? updated : NaN
}

// Keep the CLI and status bar on the compact stats() contract.
export function snapshotStats(orders: WorkOrder[], now = Date.now()) {
  const visible = orders.filter(o => o.pendingAction !== 'create')
  const mergeWindows = deliveryWindows(visible.filter(o => !o.cancelledAt && o.stage === 'merged').map(mergeTime), now)
  const week = mergeWindows['7d']
  return {
    ...stats(visible), mergeWindows, merged7d: week.total,
    daily: week.buckets.map(({ label, count }) => ({ date: label, count }))
  }
}

export function deliveryWindows(times: number[], now = Date.now()): MergeWindows {
  const today = dayNumber(new Date(now))
  const merges: { day: number; hour: number }[] = []
  let first = today
  for (const time of times) {
    // stats.merged counts statuses. Window totals count only dated merges in their buckets.
    if (!validMergeTime(time) || time > now) continue
    const date = new Date(time)
    const day = dayNumber(date)
    first = Math.min(first, day)
    merges.push({ day, hour: date.getHours() })
  }

  function calendar(days: number, size: number) {
    const start = today - days + 1
    const buckets = Array.from({ length: Math.ceil(days / size) }, (_, i) => {
      const from = start + i * size
      const to = Math.min(today, from + size - 1)
      const label = from === to ? dayLabel(from) : dayLabel(from) + ' – ' + dayLabel(to)
      return { label, count: 0 }
    })
    let total = 0
    for (const { day } of merges) {
      if (day < start) continue
      buckets[Math.floor((day - start) / size)].count++
      total++
    }
    return { total, buckets }
  }

  const hour = (n: number) => String(n).padStart(2, '0')
  const buckets = Array.from({ length: 6 }, (_, i) => ({
    label: hour(i * 4) + '–' + hour(i * 4 + 4), count: 0
  }))
  let total = 0
  for (const merge of merges) {
    if (merge.day !== today) continue
    buckets[Math.floor(merge.hour / 4)].count++
    total++
  }
  const span = today - first + 1
  // Twelve weeks for short histories. Widen all twelve intervals together
  // for longer histories so the oldest merge stays in the all-time total.
  const size = Math.max(7, Math.ceil(span / 12))
  return {
    today: { total, buckets },
    '7d': calendar(7, 1),
    '30d': calendar(30, 1),
    all: calendar(12 * size, size)
  }
}
