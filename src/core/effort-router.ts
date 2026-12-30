import { levels, roles } from './types.ts'
import type {
  Difficulty,
  DifficultyEffortMap,
  EffortRoute,
  FactoryConfig,
  Model,
  RoleModelConfig
} from './types.ts'

export function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message)
}

export function field(value: unknown, max = 256): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= max
}

function token(value: unknown): value is string {
  return field(value, 64) && /^[a-zA-Z0-9][\w.-]*$/.test(value)
}

export function parseModels(input: unknown): Model[] {
  const data = typeof input === 'string' ? JSON.parse(input) : input
  const result = data?.result ?? data
  const catalog: Model[] = []
  for (const group of Array.isArray(result) ? result : [result]) {
    if (!token(group?.agent) || !Array.isArray(group.models)) continue
    for (const item of group.models) {
      if (!field(item?.id)) continue
      const values: string[] = Array.isArray(item.efforts)
        ? item.efforts
            .map((e: unknown) => (typeof e === 'string' ? e : (e as { value?: unknown })?.value))
            .filter(token)
        : []
      catalog.push({
        agent: group.agent,
        model: item.id,
        label: field(item.label) ? item.label : item.id,
        efforts: [...new Set(values)]
      })
    }
  }
  return catalog
}

// Avoid silently opting into persistent, ultra or provider-specific modes.
export function defaultEfforts(efforts: string[]): DifficultyEffortMap {
  const ranked = ['minimal', 'low', 'medium', 'high', 'xhigh'].filter((v) => efforts.includes(v))
  const pick = (...preferences: string[]) => preferences.find((v) => ranked.includes(v)) ?? null
  return {
    easy: pick('low', 'minimal', 'medium', 'high', 'xhigh'),
    medium: pick('medium', 'low', 'high', 'minimal', 'xhigh'),
    hard: pick('xhigh', 'high', 'medium', 'low', 'minimal')
  }
}

export function resolveEffort(
  config: RoleModelConfig,
  difficulty: Difficulty,
  requested = config.downgradedRequests?.[difficulty] ?? config.effortMap[difficulty]
): EffortRoute {
  check(levels.includes(difficulty), '难度无效')
  if (!config.efforts.length) return { requested, resolved: null, reason: 'unsupported' }
  if (requested === null) return { requested, resolved: null, reason: 'omitted' }
  if (token(requested) && config.efforts.includes(requested))
    return { requested, resolved: requested, reason: 'supported' }
  return { requested, resolved: defaultEfforts(config.efforts)[difficulty], reason: 'fallback' }
}

export function roleConfig(
  model: Pick<Model, 'agent' | 'model' | 'efforts'>,
  overrides: Partial<DifficultyEffortMap> = {}
): RoleModelConfig {
  const { agent, model: id, efforts } = model
  check(token(agent) && field(id) && Array.isArray(efforts) && efforts.every(token), '模型目录无效')
  const effortMap = defaultEfforts(efforts)
  const config: RoleModelConfig = { agent, model: id, efforts: [...efforts], effortMap }
  check(overrides && Object.keys(overrides).every((key) => Object.hasOwn(effortMap, key)), '映射难度无效')
  for (const level of levels) {
    const value = overrides[level]
    if (value === undefined) continue
    check(value === null || field(value, 64), 'effort 无效')
    if (value !== null && !efforts.includes(value)) {
      config.downgradedRequests ??= {}
      config.downgradedRequests[level] = value
    } else effortMap[level] = value
  }
  return config
}

export function defaultConfig(): FactoryConfig {
  const configs = {} as FactoryConfig['roles']
  for (const role of roles) {
    configs[role] = roleConfig({
      agent: 'codex',
      model: 'gpt-6.3-astra',
      efforts: ['low', 'medium', 'high', 'xhigh']
    })
    if (role !== 'developer' && role !== 'reviewer') {
      const fixed = configs[role].effortMap.medium
      configs[role].effortMap = { easy: fixed, medium: fixed, hard: fixed }
    }
  }
  return { mode: 'semi-auto', mergePolicy: 'manual-pr', maxReviewRounds: 3, maxConcurrency: 2, maxAutoRetries: 1, roles: configs }
}

export type ConfigPatch = Partial<Omit<FactoryConfig, 'roles' | 'attachedBot' | 'githubIntake'>> & {
  roles?: Partial<
    Record<
      (typeof roles)[number],
      Partial<Omit<RoleModelConfig, 'effortMap'>> & { effortMap?: Partial<DifficultyEffortMap> }
    >
  >
}

export function configure(base: FactoryConfig, patch: ConfigPatch, catalog: Model[] = []): FactoryConfig {
  check(
    patch &&
      typeof patch === 'object' &&
      !Array.isArray(patch) &&
      Object.keys(patch).every((k) => ['mode', 'mergePolicy', 'maxReviewRounds', 'maxConcurrency', 'maxAutoRetries', 'roles'].includes(k)),
    '未知配置项'
  )
  check(
    patch.roles === undefined ||
      (patch.roles && typeof patch.roles === 'object' && !Array.isArray(patch.roles)),
    '角色配置无效'
  )
  const next = { ...base, ...patch, roles: { ...base.roles } }
  check(['semi-auto', 'auto'].includes(next.mode), '调度模式无效')
  check(['manual-pr', 'auto-merge-after-review'].includes(next.mergePolicy), '合并策略无效')
  check(
    Number.isInteger(next.maxReviewRounds) && next.maxReviewRounds >= 1 && next.maxReviewRounds <= 10,
    '审查上限必须是 1~10 的整数'
  )
  check(Number.isInteger(next.maxConcurrency) && next.maxConcurrency >= 1 && next.maxConcurrency <= 6,
    '最大并行数必须是 1~6 的整数')
  check(Number.isInteger(next.maxAutoRetries) && next.maxAutoRetries >= 0 && next.maxAutoRetries <= 3,
    '自动重试上限必须是 0~3 的整数')
  for (const [key, value] of Object.entries(patch.roles ?? {})) {
    check(Object.hasOwn(base.roles, key) && value && typeof value === 'object', '角色无效')
    const role = key as keyof FactoryConfig['roles']
    const previous = base.roles[role]
    const { agent, model } = { ...previous, ...value }
    const changed = agent !== previous.agent || model !== previous.model
    const live = catalog.find((m) => m.agent === agent && m.model === model)
    check(live || !changed, '请刷新目录并选择可用的 Agent 和模型')
    const selected = live ?? previous
    const configured = roleConfig(selected, {
      ...(changed ? {} : previous.effortMap),
      ...value.effortMap
    })
    // A provider adding a once-rejected tier must not silently opt this role into it.
    if (!changed) {
      for (const level of levels) {
        const old = previous.downgradedRequests?.[level]
        if (old && value.effortMap?.[level] === undefined && !selected.efforts.includes(old)) {
          configured.downgradedRequests ??= {}
          configured.downgradedRequests[level] = old
        }
      }
    }
    next.roles[role] = configured
  }
  return next
}
