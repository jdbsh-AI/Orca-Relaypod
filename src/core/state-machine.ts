import { msg, type Locale } from '../i18n.ts'
import { levels } from './types.ts'
import type {
  Difficulty,
  FactoryConfig,
  FailureKind,
  ReconcileAnomaly,
  FactoryState,
  NeedsYouCard,
  ReviewRoundRecord,
  StageRecord,
  WorkOrder,
  Worktree
} from './types.ts'
import { check, defaultConfig, field, resolveEffort } from './effort-router.ts'

export function initialState(config = defaultConfig()): FactoryState {
  return { schemaVersion: 1, revision: 0, config, orders: [], mergeQueue: [], processedEventIds: [] }
}

type Meta = { at: string; id: string; eventId?: string }
type Review = Meta & {
  type: 'review' | 'accept'
  sha?: string
  verdict: 'pass' | 'reject'
  summary: string
  feedback?: string[]
  dispatchId?: string
  escalate?: boolean
}
type Adoption = Meta &
  Omit<Worktree, 'adopted'> & {
    workspaceId: string
    title: string
    difficulty?: Difficulty
    highRisk?: boolean
    tags?: string[]
  }

export function workspaceOf(order: WorkOrder) {
  return order.worktree?.workspaceId ?? order.worktreeId
}

export function activeOrder(order: WorkOrder) {
  return !order.cancelledAt && order.stage !== 'merged'
}

export function executing(order: WorkOrder) {
  return activeOrder(order) && (order.stage === 'building' || order.stage === 'proving') &&
    !order.approvedSha && !order.retryPath
}

// Schema-v1 kept the developer ID through review. A submission already acknowledged that dispatch.
export function executionDispatch(order: WorkOrder) {
  if (!order.dispatchId || !executing(order)) return undefined
  if (order.stage === 'proving' && !order.remoteStage && order.history.some(h =>
    h.role === 'developer' && h.dispatchId === order.dispatchId)) return undefined
  return order.dispatchId
}

export function extractWorktreePath(worktreeId?: string | null, explicitPath?: string | null) {
  const path =
    typeof explicitPath === 'string' && explicitPath.startsWith('/')
      ? explicitPath
      : typeof worktreeId === 'string' && worktreeId.replace(/^[^/]+::(?=\/)/, '')
  if (!path || !path.startsWith('/')) return undefined
  return path.replace(/\/+$/, '') || '/'
}

export function localTreePath(id?: string | null, tree?: Worktree) {
  if (tree?.hostId && tree.hostId !== 'local') return undefined
  return extractWorktreePath(id, tree?.path)
}

function matchesTree(order: WorkOrder, workspaceId: string, tree?: Worktree) {
  const id = workspaceOf(order)
  const path = localTreePath(workspaceId, tree)
  return id === workspaceId || (!!path && path === localTreePath(id, order.worktree))
}

function requireFreeTree(state: FactoryState, workspaceId: string, id: string, tree?: Worktree) {
  check(field(workspaceId, 4096) && workspaceId === workspaceId.trim(), '工作区编号无效')
  check(
    !state.orders.some((o) => o.id !== id && activeOrder(o) && matchesTree(o, workspaceId, tree)),
    '此 Worktree 已被活跃工单纳管'
  )
}

export function validateTree(tree: Worktree) {
  check(
    tree &&
      typeof tree === 'object' &&
      !Array.isArray(tree) &&
      [tree.workspaceId, tree.name, tree.branch, tree.path, tree.hostId].every(
        (v) => v == null || field(v, 4096)
      ) &&
      (tree.adopted === undefined || typeof tree.adopted === 'boolean'),
    'Worktree 信息无效'
  )
}

export function adoptWorktreeOrder(state: FactoryState, input: Adoption): FactoryState {
  return transition(state, { ...input, type: 'adopt' })
}

export type FactoryEvent =
  | (Adoption & { type: 'adopt' })
  | (Meta & { type: 'add'; title: string; difficulty?: Difficulty; tags?: string[]; highRisk?: boolean })
  | (Meta & {
      type: 'start'
      difficulty?: Difficulty
      worktreeId?: string
      dispatchId?: string
      sha?: string
      effort?: string
    })
  | (Meta & { type: 'bind'; dispatchId: string })
  | (Meta & { type: 'fail'; kind: Exclude<FailureKind, 'review_rejected'>; summary: string })
  | (Meta & { type: 'reconcile'; kind: ReconcileAnomaly['kind']; action: 'needs-you' | 'planned' | 'complete' | 'cancel' })
  | (Meta & { type: 'submit'; sha: string })
  | Review
  | (Meta & { type: 'link-item'; item: number })
  | (Meta & { type: 'resolve'; action: 'approve' | 'rework' | 'cancel'; note?: string })
  | (Meta & { type: 'merge'; headSha: string })

function sha(value: unknown): string {
  check(field(value) && /^[\da-f]{7,64}$/i.test(value), '需要候选提交 SHA（7~64 位十六进制）')
  return value.toLowerCase()
}

function enqueue(state: FactoryState, order: WorkOrder, at: string, manual: boolean) {
  check(order.approvedSha && order.approvedSha === order.reviewedSha, '审查和验收尚未通过')
  order.stage = 'proving'
  state.mergeQueue.push({ orderId: order.id, approvedSha: order.approvedSha, enqueuedAt: at, manual })
}

function reopen(order: WorkOrder) {
  order.stage = 'building'
  delete order.candidateSha
  delete order.reviewedSha
  delete order.approvedSha
  delete order.ownerApprovedSha
}

export function defaultNeedsYouCard(order: WorkOrder, locale: Locale = 'zh'): NeedsYouCard {
  const sha = order.approvedSha ?? order.candidateSha
  const rounds = order.consecutiveRejects
  const brief = (value: string) => {
    const text = value.replace(/[\x00-\x1f\u2028\u2029]+/g, ' ').trim()
    return text.length > 240 ? text.slice(0, 239).replace(/[\ud800-\udbff]$/, '') + '…' : text
  }
  if (order.resumeStage) {
    const reason = order.needsYouReason
    const retry = reason === 'retry-limit'
    const anomaly = reason === 'stale_dispatch' || reason === 'missing_worktree'
    const context = anomaly ? msg(locale, reason) : brief(order.lastFailure?.summary ?? '')
    const options: NeedsYouCard['options'] = [
      { action: 'approve', label: msg(locale, retry ? 'retryOnce' : 'fixedContinue') }
    ]
    if (retry) options.push({ action: 'rework', label: msg(locale, 'takeOver') })
    options.push({ action: 'cancel', label: msg(locale, 'cancel'), detail: msg(locale, 'breakCancel') })
    return {
      context,
      question: msg(locale, retry ? 'retryQuestion' : reason === 'takeover' ? 'ownerQuestion' : 'blockedQuestion'),
      options
    }
  }
  const context = [
    order.circuitBroken ? msg(locale, 'paused', { rounds }) : msg(locale, 'manual'),
    order.highRisk &&
      (order.tags?.length ? msg(locale, 'riskTag') + brief(order.tags.join(locale === 'en' ? ', ' : '、')) : msg(locale, 'risk')),
    sha && 'SHA ' + sha.slice(0, 10),
    ...order.reviews
      .slice(-2)
      .filter((r) => r.candidateSha === sha)
      .map(
        (r) =>
          msg(locale, r.role === 'reviewer'
            ? (r.verdict === 'pass' ? 'reviewPass' : 'reviewFail')
            : (r.verdict === 'pass' ? 'acceptPass' : 'acceptFail')) +
          ' · ' +
          brief(r.summary)
      )
  ]
    .filter(Boolean)
    .join('\n')
  if (order.circuitBroken) {
    return {
      context,
      question: msg(locale, 'breakQuestion', { rounds }),
      options: [
        {
          action: 'rework',
          label: msg(locale, 'rework'),
          detail: msg(locale, 'breakRework'),
          recommended: true
        },
        { action: 'approve', label: msg(locale, 'reset'), detail: msg(locale, 'breakReset') },
        { action: 'cancel', label: msg(locale, 'cancel'), detail: msg(locale, 'breakCancel') }
      ]
    }
  }
  return {
    context,
    question: order.highRisk
      ? msg(locale, 'riskQuestion')
      : msg(locale, 'releaseQuestion'),
    options: [
      {
        action: 'approve',
        label: msg(locale, 'release'),
        detail: msg(locale, 'releaseHint'),
        recommended: true
      },
      { action: 'rework', label: msg(locale, 'rework'), detail: msg(locale, 'reworkHint') },
      { action: 'cancel', label: msg(locale, 'cancel'), detail: msg(locale, 'cancelHint') }
    ]
  }
}

function recordReviewReject(
  order: WorkOrder,
  record: ReviewRoundRecord,
  config: FactoryConfig,
  escalate: boolean
) {
  const repeated = order.reviews.some(
    (r) =>
      r.verdict === 'reject' &&
      (r.summary === record.summary || r.feedback.some((item) => record.feedback.includes(item)))
  )
  record.path = repeated || escalate ? 'B' : 'A'
  order.lastFailure = { at: record.at, kind: 'review_rejected', summary: record.summary, recoverable: true }
  order.consecutiveRejects++
  if (order.consecutiveRejects >= config.maxReviewRounds) {
    order.stage = 'needs-you'
    order.needsYouReason = 'circuit-broken'
    order.circuitBroken = true
    return
  }
  order.retryPath = record.path
  order.suggestedDifficulty =
    record.path === 'B'
      ? levels[Math.min(levels.indexOf(order.difficulty) + 1, levels.length - 1)]
      : order.difficulty
  reopen(order)
}

// One transition, one revision. Only the affected order and the queue can change.
export function transition(state: FactoryState, event: FactoryEvent): FactoryState {
  const { id, at, eventId } = event
  check(field(id) && field(at) && Number.isFinite(Date.parse(at)), '工单编号或时间无效')
  if (eventId !== undefined) {
    check(field(eventId), '事件编号无效')
    if (state.processedEventIds.includes(eventId)) return state
  }
  const next = {
    ...state,
    revision: state.revision + 1,
    orders: [...state.orders],
    mergeQueue: [...state.mergeQueue],
    processedEventIds: eventId ? [...state.processedEventIds, eventId] : state.processedEventIds
  }
  const index = state.orders.findIndex((o) => o.id === id)
  if (event.type === 'add' || event.type === 'adopt') {
    const { difficulty = 'medium', tags = [], title } = event
    check(index < 0 && field(title, 240) && levels.includes(difficulty), '标题、编号或难度无效')
    check(Array.isArray(tags) && tags.every((tag) => field(tag, 50)), '标签无效')
    check(event.highRisk === undefined || typeof event.highRisk === 'boolean', '高危标记无效')
    const normalized = tags.map((t) => t.trim().toLowerCase())
    next.orders.push({
      id,
      title: title.trim(),
      tags: normalized,
      difficulty,
      stage: 'planned',
      highRisk:
        !!event.highRisk ||
        normalized.some((t) => ['auth', 'billing', 'migration', 'migrations', 'high-risk'].includes(t)),
      createdAt: at,
      updatedAt: at,
      history: [{ at, role: 'scheduler', stage: 'planned', action: 'create', summary: title, eventId }],
      reviews: [],
      consecutiveRejects: 0,
      circuitBroken: false
    })
    if (event.type === 'adopt') {
      const { workspaceId, name, branch, path, hostId } = event
      requireFreeTree(state, workspaceId, id, event)
      const order = next.orders[next.orders.length - 1]
      order.worktreeId = workspaceId
      order.worktree = { workspaceId, name, branch, path, hostId, adopted: true }
      validateTree(order.worktree)
      order.stage = 'building'
      order.history[0] = {
        at,
        role: 'scheduler',
        stage: 'building',
        action: 'adopt',
        summary: '纳管已有 Worktree',
        eventId,
        worktreeId: workspaceId,
        difficulty
      }
    }
    return next
  }
  check(index >= 0, '工单不存在')
  const order = (next.orders[index] = structuredClone(state.orders[index]))
  const { config } = state
  const log = (
    role: StageRecord['role'],
    action: StageRecord['action'],
    summary: string,
    extra: Partial<StageRecord> = {}
  ) => {
    order.updatedAt = at
    order.history.push({ at, role, stage: order.stage, action, summary, eventId, ...extra })
  }
  const requireSlot = () => check(state.orders.filter(executing).length < config.maxConcurrency,
    '已达到并行上限')
  const role = event.type === 'accept' ? 'acceptance' : 'reviewer'
  if (event.type === 'review' || event.type === 'accept') {
    const candidate = event.sha ?? order.candidateSha
    if (candidate && order.reviews.some((r) => r.role === role && r.candidateSha === sha(candidate)))
      return state
  }
  check(!order.cancelledAt && order.stage !== 'merged', '该工单已结束')
  check(
    order.stage !== 'needs-you' || event.type === 'resolve' || event.type === 'link-item',
    '已冻结，等待人工裁决'
  )
  const submit = (value: string) => {
    check(order.stage === 'building' && !order.retryPath, '请先启动本轮开发')
    check(!order.reviews.some((r) => r.candidateSha === value), '重修必须提交新的 SHA')
    order.stage = 'proving'
    order.autoRetries = 0
    delete order.dispatchId
    order.candidateSha = value
    log('developer', 'submit', '提交独立审查', { candidateSha: value })
  }

  switch (event.type) {
    case 'reconcile': {
      check((order.stage === 'building' || order.stage === 'proving') &&
        (event.kind === 'missing_worktree' || (event.kind === 'stale_dispatch' && executionDispatch(order))) &&
        ['planned', 'needs-you', 'complete', 'cancel'].includes(event.action), '对账操作无效')
      const previous = { dispatchId: order.dispatchId, worktreeId: workspaceOf(order), candidateSha: order.candidateSha }
      // A missing tree invalidates queued delivery. Keep the verdicts as history,
      // but require a fresh candidate and independent checks before readmission.
      if (order.approvedSha) {
        next.mergeQueue = next.mergeQueue.filter(entry => entry.orderId !== id)
        reopen(order)
        order.retryPath = 'A'
      }
      if (event.action === 'complete' || event.action === 'cancel') {
        // Owner archival is a ledger operation only. Never issue a merge or a new approval.
        delete order.dispatchId
        delete order.retryPath
        if (event.action === 'complete') {
          order.stage = 'merged'
          order.mergedAt = at
        } else {
          order.stage = 'canceled'
          order.cancelledAt = at
        }
      } else if (event.action === 'planned') {
        reopen(order)
        order.stage = 'planned'
        order.autoRetries = 0
        delete order.worktree
        delete order.worktreeId
        delete order.dispatchId
        delete order.retryPath
        delete order.suggestedDifficulty
        delete order.requestedEffort
        delete order.resolvedEffort
      } else {
        order.resumeStage = order.stage
        order.stage = 'needs-you'
        order.needsYouReason = event.kind
        order.needsYouCard = defaultNeedsYouCard(order)
      }
      log('owner', 'reconcile', event.kind, previous)
      break
    }
    case 'bind': {
      check((order.stage === 'building' || order.stage === 'proving') && !order.approvedSha &&
        !order.retryPath && field(event.dispatchId), '派单参数无效')
      const role = order.stage === 'building' ? 'developer' : order.reviewedSha ? 'acceptance' : 'reviewer'
      check(!order.history.some(h => h.dispatchId === event.dispatchId), '须由独立派单审查或验收')
      order.dispatchId = event.dispatchId
      log(role, 'bind', role, { dispatchId: event.dispatchId })
      break
    }
    case 'fail': {
      check(['transient_retryable', 'hard_blocker', 'warning_degrade'].includes(event.kind) &&
        field(event.summary, 2000) && !event.summary.includes('\0'), '故障类型或摘要无效')
      const { kind } = event
      const summary = event.summary.trim()
      const retry = kind === 'transient_retryable'
      order.lastFailure = { at, kind, summary, recoverable: retry }
      if (kind !== 'warning_degrade') {
        check((order.stage === 'planned' || order.stage === 'building' || order.stage === 'proving') &&
          !order.approvedSha, '当前阶段无法重试')
        if (retry && (order.autoRetries ?? 0) < config.maxAutoRetries) {
          order.autoRetries = (order.autoRetries ?? 0) + 1
        } else {
          order.resumeStage = order.stage
          order.stage = 'needs-you'
          order.needsYouReason = retry ? 'retry-limit' : 'blocker'
          order.needsYouCard = defaultNeedsYouCard(order)
        }
      }
      log('scheduler', 'fail', summary, { dispatchId: order.dispatchId, failureKind: kind })
      break
    }
    case 'start': {
      check(
        order.stage === 'planned' || (order.stage === 'building' && !!order.retryPath),
        '无法重复启动开发'
      )
      requireSlot()
      const difficulty = event.difficulty ?? order.suggestedDifficulty ?? order.difficulty
      check(levels.includes(difficulty), '难度无效')
      for (const value of [event.dispatchId, event.effort]) {
        check(value === undefined || field(value, 1024), '派单参数无效')
      }
      const workspaceId = workspaceOf(order)
      if (event.worktreeId !== undefined) {
        check(!workspaceId || matchesTree(order, event.worktreeId), '重修须沿用工作区')
        requireFreeTree(state, event.worktreeId, id)
      }
      const priorDeveloper = [...order.history].reverse().find(h => h.role === 'developer' && h.dispatchId)?.dispatchId
      if (order.retryPath === 'B' && priorDeveloper)
        check(event.dispatchId && event.dispatchId !== priorDeveloper, '升档须新派单')
      const model = config.roles.developer
      const effort = resolveEffort(model, difficulty, event.effort)
      if (order.stage === 'planned') order.autoRetries = 0
      order.stage = 'building'
      order.difficulty = difficulty
      order.requestedEffort = effort.requested
      order.resolvedEffort = effort.resolved
      order.worktreeId = event.worktreeId ?? workspaceId
      if (order.worktreeId) order.worktree = { ...order.worktree, workspaceId: order.worktreeId }
      order.dispatchId = event.dispatchId ?? (order.retryPath ? priorDeveloper : undefined)
      if (event.sha) order.candidateSha = sha(event.sha)
      delete order.retryPath
      delete order.suggestedDifficulty
      log('developer', 'start', '开发中', {
        difficulty,
        effort,
        agent: model.agent,
        model: model.model,
        worktreeId: order.worktreeId,
        dispatchId: order.dispatchId,
        candidateSha: order.candidateSha
      })
      break
    }
    case 'submit':
      submit(sha(event.sha))
      break
    case 'review':
    case 'accept': {
      const candidate = sha(event.sha ?? order.candidateSha)
      if (event.type === 'review' && order.stage === 'building') {
        check(!order.candidateSha || order.candidateSha === candidate, '候选 SHA 已变化，请先重新提交')
        submit(candidate)
      }
      check(
        order.stage === 'proving' && candidate === order.candidateSha && !order.approvedSha,
        '候选 SHA 已变化或阶段无效'
      )
      check(
        event.type === 'review' ? !order.reviewedSha : order.reviewedSha === candidate,
        '请先完成独立审查'
      )
      check(['pass', 'reject'].includes(event.verdict) && field(event.summary, 2000), '须提供结论与摘要')
      check(
        event.dispatchId === undefined ||
          (field(event.dispatchId) &&
            !order.history.some((h) => h.role === 'developer' && h.dispatchId === event.dispatchId) &&
            !order.reviews.some((r) => r.candidateSha === candidate && r.dispatchId === event.dispatchId)),
        '须由独立派单审查或验收'
      )
      if (order.dispatchId && order.history.some(h => h.action === 'bind' && h.dispatchId === order.dispatchId))
        check(event.dispatchId === order.dispatchId, 'Worker 派单不匹配')
      delete order.dispatchId
      order.autoRetries = 0
      const feedback = event.feedback ?? [event.summary]
      check(
        Array.isArray(feedback) && feedback.length <= 50 && feedback.every((f) => field(f, 2000)),
        '反馈无效'
      )
      const record: ReviewRoundRecord = {
        at,
        round: order.consecutiveRejects + 1,
        candidateSha: candidate,
        eventId,
        dispatchId: event.dispatchId,
        role,
        verdict: event.verdict,
        summary: event.summary.trim(),
        feedback: [...feedback]
      }
      if (event.verdict === 'reject') {
        recordReviewReject(order, record, config, !!event.escalate)
      } else if (role === 'reviewer') {
        order.reviewedSha = candidate
      } else {
        order.approvedSha = candidate
        order.consecutiveRejects = 0
        if (order.highRisk || config.mergePolicy === 'manual-pr') {
          order.stage = 'needs-you'
          order.needsYouReason = order.highRisk ? 'high-risk' : 'manual-pr'
        } else enqueue(next, order, at, false)
      }
      order.reviews.push(record)
      if (order.needsYouReason) order.needsYouCard = defaultNeedsYouCard(order)
      const model = config.roles[role]
      log(role, event.verdict, record.summary, {
        candidateSha: candidate,
        ...(event.verdict === 'reject' && { failureKind: 'review_rejected' }),
        dispatchId: event.dispatchId,
        difficulty: order.difficulty,
        agent: model.agent,
        model: model.model,
        effort: resolveEffort(model, order.difficulty)
      })
      break
    }
    case 'link-item': {
      check(order.stage === 'needs-you', '当前无需审批')
      check(Number.isSafeInteger(event.item) && event.item > 0, 'Item 编号无效')
      const card = (order.needsYouCard ??= defaultNeedsYouCard(order))
      if (card.orcaItemNumber === event.item) return state
      check(card.orcaItemNumber == null, '当前决策已绑定其他 Item')
      check(!state.orders.some((o) => o.needsYouCard?.orcaItemNumber === event.item), 'Item 已绑定其他决策')
      card.orcaItemNumber = event.item
      log('scheduler', 'link-item', '已同步 Orca Item #' + event.item, { orcaItemNumber: event.item })
      break
    }
    case 'resolve': {
      check(order.stage === 'needs-you', '当前无需审批')
      check(['approve', 'rework', 'cancel'].includes(event.action), '裁决无效')
      check(event.note === undefined || field(event.note, 2000), '裁决说明无效')
      if (event.action === 'cancel') {
        order.cancelledAt = at
      } else if (order.resumeStage) {
        check(order.needsYouCard?.options.some(o => o.action === event.action), '裁决无效')
        if (event.action === 'rework') {
          check(order.needsYouReason === 'retry-limit', '裁决无效')
          const orcaItemNumber = order.needsYouCard?.orcaItemNumber ?? undefined
          order.needsYouReason = 'takeover'
          order.needsYouCard = defaultNeedsYouCard(order)
          log('owner', 'rework', event.note ?? 'takeover', { orcaItemNumber })
          break
        }
        if (!order.retryPath && order.resumeStage !== 'planned') requireSlot()
        order.stage = order.resumeStage
        if (!order.retryPath) delete order.dispatchId
      } else if (event.action === 'rework' || order.circuitBroken) {
        reopen(order)
        order.consecutiveRejects = 0
        order.retryPath = 'A'
      } else {
        order.ownerApprovedSha = order.approvedSha
        enqueue(next, order, at, true)
      }
      delete order.resumeStage
      order.circuitBroken = false
      delete order.needsYouReason
      const item = order.needsYouCard?.orcaItemNumber
      delete order.needsYouCard
      log('owner', event.action, event.note ?? event.action, item ? { orcaItemNumber: item } : {})
      break
    }
    case 'merge': {
      const entry = next.mergeQueue[0]
      check(entry?.orderId === id, '只能合并队首工单')
      check(
        order.stage === 'proving' &&
          entry.approvedSha === order.approvedSha &&
          order.reviewedSha === order.approvedSha &&
          order.candidateSha === order.approvedSha &&
          sha(event.headSha) === order.approvedSha,
        'HEAD 与批准的 SHA 不符'
      )
      check(
        !(entry.manual || order.highRisk || config.mergePolicy === 'manual-pr') ||
          order.ownerApprovedSha === order.approvedSha,
        '必须取得人工审批'
      )
      next.mergeQueue.shift()
      order.stage = 'merged'
      order.mergedAt = at
      log(entry.manual ? 'owner' : 'scheduler', 'merge', '已验证交付', { candidateSha: order.approvedSha })
      break
    }
    default:
      throw new Error('未知事件')
  }
  return next
}

export function changeConfig(state: FactoryState, config: FactoryConfig): FactoryState {
  // Tightening the policy also gates previously queued automatic work.
  const next = { ...state, config, revision: state.revision + 1 }
  if (config.mergePolicy === 'manual-pr') {
    const gated = new Set(state.mergeQueue.filter((e) => !e.manual).map((e) => e.orderId))
    next.mergeQueue = state.mergeQueue.filter((e) => e.manual)
    next.orders = state.orders.map((o) =>
      gated.has(o.id)
        ? { ...o, stage: 'needs-you', needsYouReason: 'manual-pr', needsYouCard: defaultNeedsYouCard(o) }
        : o
    )
  }
  return next
}
