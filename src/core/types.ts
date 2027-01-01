export const roles = ['scheduler', 'planner', 'developer', 'reviewer', 'acceptance'] as const
export const levels = ['easy', 'medium', 'hard'] as const
export const stages = ['planned', 'building', 'proving', 'needs-you', 'merged', 'canceled'] as const
export type Role = (typeof roles)[number]
export type Difficulty = (typeof levels)[number]
export type Stage = (typeof stages)[number]
export type Mode = 'semi-auto' | 'auto'
export type MergePolicy = 'manual-pr' | 'auto-merge-after-review'
export type DifficultyEffortMap = Record<Difficulty, string | null>
export type Model = { agent: string; model: string; label: string; efforts: string[] }
export type RoleModelConfig = Pick<Model, 'agent' | 'model'> & {
  efforts: string[]
  effortMap: DifficultyEffortMap
  // Audit-only. Never pass these unsupported requests to a worker.
  downgradedRequests?: Partial<Record<Difficulty, string>>
}
export type BotLocation = {
  isLocal: boolean
  environment: string | null
  transport: 'local-file' | 'remote-items'
}
export type NativeQuestion = {
  itemNumber: number
  itemVersion: number | null
  eventId: string
  askedAt: string
  gist: string
  text: string
  decisions: {
    question: string
    multi: boolean
    replies: { label: string; detail: string; recommended: boolean }[]
  }[]
  links: { kind: string; title: string; state: string; ref: string }[]
}
export type AnswerCommand = {
  source: 'relaypod'
  intent: 'answer'
  itemNumber: number
  questionEventId: string
  note: string
}
export type RemoteCommand =
  | {
      source: 'relaypod'
      intent: 'create'
      orderId: string
      title: string
      difficulty: Difficulty
      highRisk: boolean
    }
  | {
      source: 'relaypod'
      intent: 'resolve'
      orderId: string
      itemNumber: number
      action: NeedsYouOption['action']
      note?: string
    }
export type PendingCommand = { pendingAction: RemoteCommand; at: string }
export type AttachedBot = Partial<BotLocation> & {
  botId: string
  name: string
  agent?: string | null
  mode: 'observe' | 'workflow'
  chatId?: string | null
}
export type BotBinding = AttachedBot & BotLocation
export type Worktree = {
  workspaceId?: string | null
  name?: string | null
  branch?: string | null
  path?: string | null
  hostId?: string | null
  adopted?: boolean
}
export type GithubIntakeEvent = 'issue_opened' | 'pr_opened'
export interface GithubIntakeConfig {
  enabled: boolean
  repo: string
  events: GithubIntakeEvent[]
  fromAuthor: string | null
  automationId: string | null
}
export const failureKinds = ['transient_retryable', 'review_rejected', 'hard_blocker', 'warning_degrade'] as const
export type FailureKind = (typeof failureKinds)[number]
export type ReconcileAnomaly = {
  orderId: string
  kind: 'stale_dispatch' | 'missing_worktree'
}
export type FactoryConfig = {
  attachedBot?: AttachedBot
  githubIntake?: GithubIntakeConfig
  mode: Mode
  mergePolicy: MergePolicy
  maxReviewRounds: number
  maxConcurrency: number
  maxAutoRetries: number
  roles: Record<Role, RoleModelConfig>
}
export type EffortRoute = {
  requested: string | null
  resolved: string | null
  reason: 'supported' | 'unsupported' | 'fallback' | 'omitted'
}
export type StageRecord = {
  at: string
  stage: Stage
  role: Role | 'owner'
  summary: string
  failureKind?: FailureKind
  action:
    | 'bind'
    | 'fail'
    | 'reconcile'
    | 'adopt'
    | 'create'
    | 'start'
    | 'submit'
    | 'pass'
    | 'reject'
    | 'link-item'
    | 'approve'
    | 'rework'
    | 'cancel'
    | 'merge'
  candidateSha?: string
  orcaItemNumber?: number
  dispatchId?: string
  worktreeId?: string
  difficulty?: Difficulty
  agent?: string
  model?: string
  effort?: EffortRoute
  eventId?: string
}
export type ReviewRoundRecord = {
  at: string
  round: number
  role: 'reviewer' | 'acceptance'
  verdict: 'pass' | 'reject'
  candidateSha: string
  summary: string
  feedback: string[]
  dispatchId?: string
  eventId?: string
  path?: 'A' | 'B'
}
export interface NeedsYouOption {
  action: 'approve' | 'rework' | 'cancel'
  label: string
  detail?: string | null
  recommended?: boolean
}
export interface NeedsYouCard {
  context: string
  question: string
  options: NeedsYouOption[]
  orcaItemNumber?: number | null
}
export type MergeWindows = Record<'today' | '7d' | '30d' | 'all', {
  total: number
  buckets: { label: string; count: number }[]
}>
export type WorkOrder = {
  mergedAt?: string
  id: string
  title: string
  tags: string[]
  highRisk: boolean
  difficulty: Difficulty
  stage: Stage
  createdAt: string
  updatedAt: string
  history: StageRecord[]
  reviews: ReviewRoundRecord[]
  autoRetries?: number
  lastFailure?: { at: string; kind: FailureKind; summary: string; recoverable: boolean } | null
  resumeStage?: 'planned' | 'building' | 'proving'
  consecutiveRejects: number
  circuitBroken: boolean
  needsYouReason?: 'high-risk' | 'manual-pr' | 'circuit-broken' | 'retry-limit' | 'blocker' | 'takeover' | ReconcileAnomaly['kind']
  needsYouCard?: NeedsYouCard
  nativeQuestion?: NativeQuestion
  retryPath?: 'A' | 'B' | null
  suggestedDifficulty?: Difficulty | null
  requestedEffort?: string | null
  resolvedEffort?: string | null
  worktreeId?: string
  worktree?: Worktree
  dispatchId?: string
  candidateSha?: string
  reviewedSha?: string
  approvedSha?: string
  ownerApprovedSha?: string
  cancelledAt?: string
  remoteStage?: string
  remoteRound?: number
  remoteMax?: number
  orcaItemNumber?: number
  pendingAction?: RemoteCommand['intent']
}
export type MergeQueueEntry = { orderId: string; approvedSha: string; enqueuedAt: string; manual: boolean }
export type FactoryState = {
  schemaVersion: 1
  revision: number
  config: FactoryConfig
  orders: WorkOrder[]
  mergeQueue: MergeQueueEntry[]
  processedEventIds: string[]
  pending?: PendingCommand[]
}

export type BootstrapAutomation = {
  policyStatus: 'missing' | 'outdated' | 'current'
  exists: boolean
  automationId: string | null
  hookId: string | null
  state: string | null
}
export type BotBootstrap = {
  environment?: string | null
  botId: string
  isLocal: boolean
  reason: string | null
  revision: number | null
  workflowBound: boolean
  preset: Mode
  skillStatus: 'missing' | 'outdated' | 'current' | 'unavailable'
  automation: BootstrapAutomation
  webhookConfigured: boolean
  repoCandidates: { id: string; name: string; path: string }[]
  reposStale: boolean
  gitReady: boolean | null
}

export function validEnvironment(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 128 &&
    value === value.trim() &&
    value.toLowerCase() !== 'local' &&
    !/^-|[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)
  )
}
