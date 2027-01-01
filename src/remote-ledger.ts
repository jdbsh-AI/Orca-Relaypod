import { msg, type Locale } from './i18n.ts'
import { createHash } from 'node:crypto'
import { check, field } from './core/effort-router.ts'
import { nativeQuestion } from './native-question.ts'
import type { BotRuntime } from './bridge.ts'
import type {
  AnswerCommand,
  Difficulty,
  FactoryState,
  NeedsYouCard,
  NeedsYouOption,
  PendingCommand,
  RemoteCommand,
  Stage,
  WorkOrder
} from './core/types.ts'

type Row = Record<string, unknown>
const native = new Map([
  ['planned', 'planned'],
  ['in_progress', 'building'],
  ['waiting', 'building'],
  ['needs_you', 'needs_you'],
  ['done', 'merged'],
  ['canceled', 'cancelled'],
  ['cancelled', 'cancelled']
])
const lanes: Record<string, Stage> = {
  planned: 'planned',
  building: 'building',
  reviewing: 'proving',
  verifying: 'proving',
  merging: 'proving',
  needs_you: 'needs-you',
  merged: 'merged',
  cancelled: 'planned'
}
const single = (value: unknown, size: number) =>
  typeof value === 'string'
    ? value
        .slice(0, size)
        .replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ')
        .trim()
    : ''
const row = (value: unknown): Row =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Row) : {}
const lines = (value: unknown) => (typeof value === 'string' ? value.slice(-16384).split(/\r?\n/) : [])
const uuid = '[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}'
const commandId = new RegExp('^' + uuid + '$')
const correlation = new RegExp('^\\[relaypod-order:(' + uuid + ')\\]$')
const dispatch = (v: unknown): v is string => field(v) && /^ctx_[\w-]+$/.test(v)

export function parseRemoteMarker(value: unknown) {
  const line = lines(value)
    .reverse()
    .find((line) => line.startsWith('[relaypod:v1 '))
  if (!line || line.length > 384) return
  const match =
    /^\[relaypod:v1 stage=(planned|building|reviewing|verifying|needs_you|merging|merged|cancelled) difficulty=(easy|medium|hard) round=(0|[1-9]|10)\/([1-9]|10) highRisk=([01])(?: sha=([a-fA-F0-9]{7,40}|[a-fA-F0-9]{64}))?(?: worktree=([\p{L}\p{N}_][\p{L}\p{N}_.\/-]{0,95}))?\]$/u.exec(
      line
    )
  if (!match || +match[3] > +match[4] || match[7]?.includes('..')) return
  return {
    stage: match[1],
    difficulty: match[2] as Difficulty,
    round: +match[3],
    max: +match[4],
    highRisk: match[5] === '1',
    sha: match[6],
    worktree: match[7]
  }
}

function date(value: unknown) {
  const time =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.length <= 40
        ? Date.parse(value)
        : NaN
  return new Date(Number.isFinite(time) && time > 0 && time <= 8640000000000000 ? time : 0).toISOString()
}
const actions = ['approve', 'rework', 'cancel'] as const
function card(item: Row, number: number, locale: Locale = 'zh'): NeedsYouCard {
  const prompt = row(item.needsYouCard ?? item.needsYou ?? item.latestComment ?? item)
  const questions = prompt.questions ?? item.questions
  const q = Array.isArray(questions)
    ? row(questions[0])
    : typeof prompt.question === 'object'
      ? row(prompt.question)
      : prompt
  const context = single(
    prompt.context ?? prompt.text ?? item.context ?? item.latestComment ?? item.description,
    1500
  )
  const options: NeedsYouOption[] = []
  const details: string[] = []
  if (Array.isArray(q.options))
    for (const entry of q.options.slice(0, 10)) {
      const option = row(entry)
      const label = single(option.label ?? entry, 80)
      const detail = single(option.detail ?? option.description, 200)
      const action = actions.find((a) => a === option.action)
      if (label) details.push([label, detail].filter(Boolean).join(' · '))
      if (action && label && !options.some((o) => o.action === action))
        options.push({ action, label, detail, recommended: option.recommended === true })
    }
  // Native quick replies can mean anything. Never infer approval by position.
  const explicit = options.length > 0 && options.length === details.length
  if (Array.isArray(questions))
    for (const other of questions.slice(1, 5)) {
      const entry = row(other)
      details.push(single(entry.question, 140))
      if (Array.isArray(entry.options))
        for (const option of entry.options.slice(0, 6)) {
          details.push(
            [single(row(option).label ?? option, 80), single(row(option).detail, 200)]
              .filter(Boolean)
              .join(' · ')
          )
        }
    }
  return {
    orcaItemNumber: number,
    question: single(q.question ?? q.ask ?? item.question, 140) || msg(locale, 'remoteQuestion'),
    context: [context, ...(explicit ? details.slice(options.length) : details)]
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000),
    options: explicit
      ? options
      : actions.map((action, i) => ({ action, label: [msg(locale, 'approve'), msg(locale, 'rework'), msg(locale, 'cancel')][i] }))
  }
}

export function projectItem(value: unknown, environment: string, locale: Locale = 'zh'): WorkOrder | undefined {
  const item = row(value)
  const { number } = item
  const status = native.get(single(item.status, 32).toLowerCase().replace(/[ -]/g, '_'))
  const title = single(item.title, status === 'needs_you' ? 4096 : 240)
  if (!status || typeof number !== 'number' || !Number.isSafeInteger(number) || number < 1 || !title) return
  const marker =
    parseRemoteMarker(
      row(item.latestStatus).text ??
        item.latestStatus ??
        item.statusNote ??
        row(item.latestComment).text ??
        item.latestComment
    ) ?? parseRemoteMarker(item.description)
  // Native owner actions can supersede an older marker before the next scheduler run.
  const stageName =
    ['needs_you', 'merged', 'cancelled'].includes(status) ||
    (marker?.stage === 'needs_you' && status === 'building')
      ? status
      : (marker?.stage ?? status)
  const stage = lanes[stageName]
  const updatedAt = date(
    item.completedAt ?? item.closedAt ?? item.doneAt ?? item.lastActivityAt ?? item.updatedAt ?? item.createdAt
  )
  const mergedAt = stage === 'merged' ? date(item.mergedAt) : null
  const question = status === 'needs_you' ? nativeQuestion(item, number) : undefined
  const decision = stage === 'needs-you' && !question ? card(item, number) : undefined
  const version = createHash('sha256')
    .update(
      JSON.stringify([
        Number.isSafeInteger(item.version) ? item.version : null,
        updatedAt,
        title,
        marker?.sha,
        marker?.highRisk,
        question ?? decision
      ])
    )
    .digest('hex')
    .slice(0, 16)
  const dispatchIds = [
    item.dispatchId,
    ...(Array.isArray(item.links)
      ? item.links
          .map(row)
          .filter((l) => l.kind === 'dispatch')
          .map((l) => l.ref)
      : [])
  ].filter(dispatch)
  const tree = marker?.worktree
  return {
    id: 'item-' + number + (decision || question ? '-' + version : ''),
    title,
    stage,
    remoteStage: stageName,
    ...(mergedAt && Date.parse(mergedAt) > 0 && { mergedAt }),
    orcaItemNumber: number,
    createdAt: date(item.createdAt ?? updatedAt),
    updatedAt,
    tags: [],
    highRisk: marker?.highRisk ?? false,
    difficulty: marker?.difficulty ?? 'medium',
    consecutiveRejects: marker?.round ?? 0,
    remoteRound: marker?.round,
    remoteMax: marker?.max,
    circuitBroken: !!decision && !!marker && marker.round >= marker.max,
    history: [
      {
        at: updatedAt,
        role: 'scheduler',
        action: 'link-item',
        stage,
        orcaItemNumber: number,
        summary: 'Orca Item'
      }
    ],
    reviews: [],
    dispatchId: dispatchIds.at(-1),
    candidateSha: marker?.sha,
    ...(tree && { worktreeId: tree, worktree: { name: tree, workspaceId: tree, hostId: environment } }),
    ...(stageName === 'cancelled' && { cancelledAt: updatedAt }),
    ...(question && { nativeQuestion: question }),
    // Hash the original fallback above, independent of the language used for display.
    ...(decision && { needsYouCard: locale === 'zh' ? decision : card(item, number, locale) })
  }
}

export function linkedNumber(order: WorkOrder) {
  return order.orcaItemNumber ?? order.needsYouCard?.orcaItemNumber ?? order.history.at(-1)?.orcaItemNumber
}

// Snapshot only. Native questions never enter the persisted ledger or its state machine.
export function projectLocalQuestions(state: FactoryState, items: BotRuntime['items']) {
  const remaining = new Map(items.map(i => [i.number, i]))
  const recorded = new Set<string>()
  const orders = state.orders.map(order => {
    for (const record of [order, ...order.history, ...order.reviews])
      if (record.dispatchId) recorded.add(record.dispatchId)
    const item = remaining.get(linkedNumber(order) ?? 0)
    if (!item) return order
    remaining.delete(item.number)
    if (!item.nativeQuestion || item.status !== 'needs_you' || order.cancelledAt || order.stage === 'merged') return order
    return { ...order, stage: 'needs-you' as const, orcaItemNumber: item.number,
      nativeQuestion: item.nativeQuestion, needsYouCard: undefined }
  })
  // A later merge or reset can move the link out of the final history entry.
  for (const order of state.orders)
    for (const step of order.history) if (step.orcaItemNumber) remaining.delete(step.orcaItemNumber)
  for (const item of remaining.values()) {
    const question = item.status === 'needs_you' && item.nativeQuestion
    if (!question && (!['in_progress', 'waiting', 'done'].includes(item.status) ||
      item.dispatchIds.some(id => recorded.has(id)))) continue
    const at = date(item.updatedAt ?? item.nativeQuestion?.askedAt)
    const done = item.status === 'done'
    orders.push({
      id: 'native-' + item.number, orcaItemNumber: item.number, title: item.title,
      stage: question ? 'needs-you' : done ? 'merged' : 'building',
      remoteStage: item.status, dispatchId: item.dispatchIds.at(-1),
      ...(done && { mergedAt: at }), nativeQuestion: item.nativeQuestion, tags: [], difficulty: 'medium',
      createdAt: at, updatedAt: at, history: [], reviews: [], consecutiveRejects: 0,
      highRisk: false, circuitBroken: false
    })
  }
  return { ...state, orders }
}

export function projectLedger(state: FactoryState, items: unknown[], environment: string, locale: Locale = 'zh') {
  const byNumber = new Map<number, WorkOrder>()
  const confirmed = new Set<string>()
  for (const item of items) {
    const order = projectItem(item, environment, locale)
    if (!order || byNumber.has(order.orcaItemNumber!)) continue
    byNumber.set(order.orcaItemNumber!, order)
    for (const line of lines(row(item).description)) {
      const id = correlation.exec(line)?.[1]
      if (id) confirmed.add(id)
    }
  }
  const orders = [...byNumber.values()]
  const pending = (state.pending ?? []).filter(({ pendingAction: cmd, at }) => {
    if (cmd.intent === 'resolve') {
      const order = byNumber.get(cmd.itemNumber)
      if (order && (order.stage !== 'needs-you' || order.id !== cmd.orderId)) return false
      if (order) order.pendingAction = 'resolve'
    } else {
      if (confirmed.has(cmd.orderId)) return false
      orders.unshift({
        id: cmd.orderId,
        title: cmd.title,
        difficulty: cmd.difficulty,
        highRisk: cmd.highRisk,
        pendingAction: 'create',
        stage: 'planned',
        tags: [],
        history: [],
        reviews: [],
        createdAt: at,
        updatedAt: at,
        consecutiveRejects: 0,
        circuitBroken: false
      })
    }
    return true
  })
  return { ...state, orders, pending }
}

// Only construct allowlisted fields, including on retry from disk.
export function remoteText(value: unknown, length: number) {
  check(
    typeof value === 'string' &&
      value.length <= 2000 &&
      !/[\x00-\x1f\x7f-\x9f\u2028\u2029]|(?:https?|file):\/\/|~\/|(?:^|[^\w])\/(?:[\w.-]+\/)|[A-Za-z]:\\|(?:token|secret|password|api[_-]?key)\s*[:=]|bearer\s+|(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA)[\w-]{6,}|-----BEGIN |[\w+-]{40,}|\[relaypod(?:-order:|:v\d+\b|\s)/i.test(
        value
      ),
    '请移除密钥、路径、链接或控制字符'
  )
  return single(value, length)
}
export function validatePending(entries: PendingCommand[]) {
  check(Array.isArray(entries) && entries.length <= 100, '待同步指令过多或无效')
  for (const { pendingAction: c, at } of entries) {
    check(field(at, 40) && c?.source === 'relaypod' && field(c.orderId, 80), '待同步指令无效')
    if (c.intent === 'create')
      check(
        commandId.test(c.orderId) &&
          field(c.title, 240) &&
          remoteText(c.title, 240) === c.title &&
          typeof c.highRisk === 'boolean' &&
          ['easy', 'medium', 'hard'].includes(c.difficulty),
        '待建单无效'
      )
    else
      check(
        c.intent === 'resolve' &&
          Number.isSafeInteger(c.itemNumber) &&
          c.itemNumber > 0 &&
          new RegExp('^item-' + c.itemNumber + '-[a-f0-9]{16}$').test(c.orderId) &&
          actions.includes(c.action) &&
          (c.note === undefined || remoteText(c.note, 300) === c.note),
        '待裁决无效'
      )
  }
}
export function webhookBody(command: RemoteCommand | AnswerCommand) {
  if (command.intent === 'answer') {
    const { itemNumber, questionEventId, note } = command
    return { source: 'relaypod', intent: 'answer', itemNumber, questionEventId, note }
  }
  const { intent, orderId } = command
  const source = 'relaypod'
  return intent === 'create'
    ? {
        source,
        intent,
        orderId,
        title: command.title,
        difficulty: command.difficulty,
        highRisk: command.highRisk
      }
    : {
        source,
        intent,
        orderId,
        itemNumber: command.itemNumber,
        action: command.action,
        ...(command.note && { note: command.note })
      }
}
