import type { HostResult } from 'orca/host'
import {
  cached,
  createGithubBridge,
  inspectWorkerHandle,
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

function remoteHost(bot: BotDirectoryItem, query: ReturnType<typeof pairedQuery>, gh: typeof listGhRepos) {
  const { id, environment } = bot
  check(validEnvironment(environment), '远端主机无效')
  const items = cached(
    async () => {
      const rows: unknown[] = []
      let cursor: unknown
      const visited = new Set<string>()
      const end = Date.now() + 3000
      do {
        check(Date.now() < end && rows.length < 5000, '远端工单清单不完整')
        const { result } = await query(
          [
            'bot',
            'item',
            'list',
            '--bot',
            id,
            '--all',
            ...(field(cursor, 1024) ? ['--cursor', cursor] : []),
            '--json'
          ],
          Math.max(1, end - Date.now())
        )
        check(
          Array.isArray(result?.items) &&
            (!result.botId || result.botId === id) &&
            (!result.botName || result.botName === bot.name),
          '远端 Item 目录无效'
        )
        rows.push(...result.items)
        const next = result.nextCursor
        check(
          !next
            ? !result.hasMore && !result.truncated
            : field(next, 1024) && !/^-|[\x00-\x1f]/.test(next) && next !== cursor,
          '远端分页信息无效'
        )
        if (next) {
          check(!visited.has(next) && visited.size < 100, '远端分页异常')
          visited.add(next)
        }
        cursor = next
      } while (cursor)
      return rows
    },
    [],
    4000
  )
  const workers = cached(
    async () => {
      const { result } = await query(['bot', 'work', 'list', '--bot', id, '--json'], 2500)
      const records = result?.items ?? result?.workers
      check(
        Array.isArray(records) && !result.truncated && !result.nextCursor && !result.hasMore &&
          (!result.botId || result.botId === id) &&
          (!result.botName || result.botName === bot.name),
        '远端 Worker 目录无效'
      )
      return (records as Row[]).flatMap((r) => (r && parseWorker(r)) || [])
    },
    [],
    4000
  )
  const spaces = cached(
    async () => {
      const { result } = await query(['worktree', 'ps', '--json'], 2500)
      const rows = result?.worktrees ?? result?.workspaces ?? result?.rows ?? result?.items ?? result
      check(Array.isArray(rows), '远端 Worktree 清单无效')
      return rows.flatMap((r) => parseSpace(r, environment))
    },
    [],
    4000
  )
  const models = cached(async () => {
    const catalog = parseModels(await query(['agent', 'models', '--json'], 2500))
    check(catalog.length, '远端模型目录为空')
    return catalog
  }, [])
  async function read(refresh: boolean) {
    const [ledger, work, trees] = await Promise.all([items(refresh), workers(refresh), spaces(refresh)])
    const runtime: BotRuntime = {
      items: [],
      workers: work.value,
      stale: ledger.stale || work.stale || trees.stale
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
      handles.set(dispatchId, get)
    }
    const result = await get()
    return result.stale ? null : result.value
  }
  const bootstrap = createBootstrapBridge(query, environment)
  const github = createGithubBridge(query, bot, gh)
  return {
    read,
    items,
    models,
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
  const buckets = new Map<string, ReturnType<typeof remoteHost>>()
  return (id: string, environment: string, directory: Awaited<ReturnType<typeof loadBots>>) => {
    const cli = pairedQuery(id, environment, directory, query)
    const bot = withLocation(directory.find((b) => b.id === id)!)
    const key = JSON.stringify([id, environment, bot.name, !!bot.githubLinked])
    let bucket = buckets.get(key)
    if (!bucket) {
      bucket = remoteHost(bot, cli, gh)
      buckets.set(key, bucket)
    }
    return bucket
  }
}
