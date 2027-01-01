import type { HostResult } from 'orca/host'
import {
  cached,
  createGithubBridge,
  createHostInventory,
  inspectWorkerHandle,
  listBotItems,
  listGhRepos,
  pairedQuery,
  parseWorker,
  switchTerminal,
  validEnvironment,
  withLocation
} from './bridge.ts'
import type { BotDirectoryItem, BotRuntime, loadBots, queryLocalCli } from './bridge.ts'
import { createBootstrapBridge } from './bootstrap.ts'
import { check, field, parseModels } from './core/effort-router.ts'

type Space = HostResult<'workspace.list'>['workspaces'][number]
type Row = Record<string, unknown>

function parseSpace(value: Row, environment: string): Space[] {
  if (!value) return []
  const row = ((typeof value.worktree === 'object' && value.worktree) || value) as Row
  const id = row.id ?? row.worktreeId ?? row.workspaceId
  const name =
    row.name ?? row.displayName ?? row.worktreeName ?? row.workspaceName ?? row.worktree ?? row.branch
  if (!field(id, 4096) || !field(name)) return []
  const state = (value.status as Row)?.state ?? value.status ?? value.state
  return [
    {
      id,
      name,
      kind: 'worktree',
      path: field(row.path, 4096) ? row.path : '',
      branch: field(row.branch) ? row.branch : null,
      hostId: environment,
      status: {
        state:
          state === 'working' || state === 'running'
            ? 'working'
            : state === 'permission'
              ? 'permission'
              : state === 'active' || value.active === true
                ? 'active'
                : 'inactive',
        unread: false,
        terminalCount: 0,
        lastActivityAt: null
      }
    }
  ]
}

function remoteHost(
  bot: BotDirectoryItem,
  query: ReturnType<typeof pairedQuery>,
  gh: typeof listGhRepos,
  inventory: ReturnType<typeof createHostInventory>
) {
  const { id, environment } = bot
  check(validEnvironment(environment), '远端主机无效')
  const freshItems = () => listBotItems(query, id, bot.name, true)
  const items = cached(freshItems, [], 4800)
  async function freshWorkers() {
    const { result } = await query(['bot', 'work', 'list', '--bot', id, '--json'], 2500)
    const records = result?.items ?? result?.workers
    check(
      Array.isArray(records) && !result.stale && !result.truncated && !result.nextCursor && !result.hasMore &&
        (!result.botId || result.botId === id) &&
        (!result.botName || result.botName === bot.name),
      '远端 Worker 目录无效'
    )
    return (records as Row[]).flatMap((r) => (r && parseWorker(r)) || [])
  }
  const workers = cached(freshWorkers, [], 4800)
  const spaces = cached(
    async () => {
      const { result } = await query(['worktree', 'ps', '--json'], 2500)
      const rows = result?.worktrees ?? result?.workspaces ?? result?.rows ?? result?.items ?? result
      check(!result?.stale && Array.isArray(rows), '远端 Worktree 清单无效')
      return rows.flatMap((r) => parseSpace(r, environment))
    },
    [],
    4800
  )
  async function loadModels() {
    const catalog = parseModels(await query(['agent', 'models', '--json'], 2500))
    check(catalog.length, '远端模型目录为空')
    return catalog
  }
  const models = cached(loadModels, [])
  async function read(refresh: boolean, refreshItems = false, onUpdate?: () => void) {
    const swr = refresh || refreshItems ? undefined : onUpdate
    const [ledger, work, trees] = await Promise.all([
      items(refresh || refreshItems, swr), workers(refresh, swr), spaces(refresh, swr)
    ])
    const runtime: BotRuntime = {
      items: [],
      workers: work.value,
      stale: ledger.stale || work.stale || trees.stale,
      ...((ledger.revalidating || work.revalidating || trees.revalidating) && { revalidating: true })
    }
    return { ledger, runtime, spaces: trees.value }
  }
  const handles = new Map<
    string,
    ReturnType<typeof cached<Awaited<ReturnType<typeof inspectWorkerHandle>> | null>>
  >()
  async function worker(dispatchId: string) {
    let get = handles.get(dispatchId)
    if (!get) {
      get = cached(() => inspectWorkerHandle(dispatchId, query), null, 4000)
      if (handles.size >= 64) handles.delete(handles.keys().next().value!)
      handles.set(dispatchId, get)
    }
    const result = await get()
    return result.stale ? null : result.value
  }
  const bootstrap = createBootstrapBridge(query, environment, inventory)
  const github = createGithubBridge(query, bot, gh, inventory)
  return {
    read,
    items,
    freshItems,
    freshWorkers,
    queryActivity: query,
    models,
    freshModels: loadModels,
    worker,
    workers,
    switchTerminal: (handle: string) => switchTerminal(handle, query),
    ...bootstrap,
    ...github,
    ensureWakeAutomation: (...args: Parameters<typeof bootstrap.ensureWakeAutomation>) =>
      bootstrap.ensureWakeAutomation(...args).finally(github.invalidateGithub),
    syncGithubAutomation: (params: Parameters<typeof github.syncGithubAutomation>[0]) =>
      github.syncGithubAutomation(params).finally(bootstrap.invalidatePolicies)
  }
}

export function remoteHosts(query: typeof queryLocalCli, gh = listGhRepos) {
  const inventories = new Map<string, ReturnType<typeof createHostInventory>>()
  const buckets = new Map<string, ReturnType<typeof remoteHost>>()
  return (id: string, environment: string, directory: Awaited<ReturnType<typeof loadBots>>) => {
    const cli = pairedQuery(id, environment, directory, query)
    const bot = withLocation(directory.find((b) => b.id === id)!)
    const key = JSON.stringify([id, environment, bot.name, !!bot.githubLinked])
    let bucket = buckets.get(key)
    if (!bucket) {
      const inventory = inventories.get(environment) ?? createHostInventory(cli)
      inventories.set(environment, inventory)
      bucket = remoteHost(bot, cli, gh, inventory)
      buckets.set(key, bucket)
    }
    return bucket
  }
}
