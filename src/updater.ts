import { readFile } from 'node:fs/promises'
import { basename, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { type PluginUpdateExit, relaypodKey, updateRelaypod } from './bridge.ts'

const releases = 'https://github.com/jdbsh-AI/Orca-Relaypod/releases'
const endpoints = {
  marketplace: 'https://raw.githubusercontent.com/stablyai/orca-community-plugins/main/status.json',
  git: 'https://api.github.com/repos/jdbsh-AI/Orca-Relaypod/releases/latest'
}
const ttl = 6 * 3600_000
const stable = (s: unknown): s is string =>
  typeof s === 'string' && s.length <= 64 && /^(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}$/.test(s)

export function newer(latest: string, current: string) {
  if (!stable(latest) || !stable(current)) return false
  const parts = current.split('.')
  for (const [i, part] of latest.split('.').entries()) {
    if (part !== parts[i]) return BigInt(part) > BigInt(parts[i])
  }
  return false
}

type Channel = keyof typeof endpoints
type Kind = Channel | 'dev' | 'folder' | 'unsupported'
type Target = { installKind: Kind; pluginKey: string | null }
const unknownTarget: Target = { installKind: 'unsupported', pluginKey: null }
type Row = {
  id?: string; pluginKey?: string; repository?: string; version?: string; isDev?: boolean
  source?: { kind?: string; contentHash?: string; url?: string; marketplace?: { reference?: string } }
}

function repo(value: unknown, name: string) {
  if (typeof value !== 'string') return false
  const path = value.toLowerCase().replace(/^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/, '')
  return path.replace(/\/$/, '').replace(/\.git$/, '') === name
}

// Orca installs into plugins/<pluginKey>/<contentHash>. A checkout outside
// that tree cannot authorize updates to a different copy on the same host.
function identify(rows: Row[], root: string, version: string): Target {
  const parent = dirname(root)
  const installed = basename(dirname(parent)) === 'plugins' && /^[a-f0-9]{64}$/.test(basename(root))
  const candidates = rows.filter(row => relaypodKey(row?.pluginKey) &&
    (installed ? row.pluginKey === basename(parent) : row.isDev === true))
  if (candidates.length !== 1) return unknownTarget
  const { id, repository, pluginKey, source, isDev, version: listed } = candidates[0]
  const own = 'jdbsh-ai/orca-relaypod'
  if (!pluginKey || (id && id !== 'relaypod') || (repository && !repo(repository, own)) ||
      (listed && listed !== version)) return unknownTarget
  if (!installed) return { installKind: 'dev', pluginKey }
  if (isDev !== false) return unknownTarget
  if (source?.contentHash && source.contentHash !== basename(root)) return unknownTarget
  if (source?.kind === 'folder') return { installKind: 'folder', pluginKey }
  if (source?.kind === 'git' && repo(source.url, own)) return { installKind: 'git', pluginKey }
  if (source?.kind === 'marketplace' && repo(source.marketplace?.reference, 'stablyai/orca-community-plugins') &&
      repo(repository, own)) return { installKind: 'marketplace', pluginKey }
  return unknownTarget
}

type Release = { tag_name?: string; draft?: boolean; prerelease?: boolean
  repos?: Record<string, { state?: string; ref?: string }> }

export function releaseTag(channel: Channel, data: Release): string | null {
  const entry = data?.repos?.['jdbsh-ai/orca-relaypod']
  const tag = channel === 'marketplace'
    ? entry?.state === 'listed' && typeof entry.ref === 'string' &&
      /^refs\/tags\/jdbsh-ai\/orca-relaypod\/(\d+\.\d+\.\d+)$/.exec(entry.ref)?.[1]
    : !data?.draft && !data?.prerelease && typeof data?.tag_name === 'string' &&
      /^v?(\d+\.\d+\.\d+)$/.exec(data.tag_name)?.[1]
  return stable(tag) ? tag : null
}

type Cache = { latestVersion: string; etag: string | null; checkedAt: number; prefix: string }
type Result = Target & {
  currentVersion: string; latestVersion: string | null; available: boolean; checkedAt: number | null
  releaseUrl: string; status: 'dev' | 'unsupported' | 'error' | 'available' | 'up-to-date'
}

function approval(key: string, error: PluginUpdateExit['error']) {
  const command = error?.data?.approveCommand ?? error?.approveCommand
  const prefix = 'orca plugin update ' + key + ' --approve '
  return typeof command === 'string' && command.startsWith(prefix) &&
    /^(?:ap1-|sha256:)[a-zA-Z0-9_-]{16,128}$/.test(command.slice(prefix.length)) ? command : null
}

type Options = {
  storage: Pick<OrcaWorkerApi['storage'], 'get' | 'set'>
  list: () => Promise<Row[]>
  request?: typeof fetch
  update?: typeof updateRelaypod
  root?: string
  now?: () => number
}

export function createUpdater({ storage, list, request = fetch, update = updateRelaypod,
  root = fileURLToPath(new URL('../', import.meta.url)), now = Date.now }: Options) {
  let currentVersion = ''
  let target = unknownTarget
  let expires = 0
  let last: Result | undefined
  let flight: Promise<Result> | undefined
  let forced = false
  let applying = false

  async function locate(force: boolean) {
    if (!currentVersion) {
      const manifest = JSON.parse(await readFile(new URL('../orca-plugin.json', import.meta.url), 'utf8'))
      if (manifest.id !== 'relaypod' || !stable(manifest.version)) throw Error()
      currentVersion = manifest.version
    }
    if (force || now() >= expires) {
      target = identify(await list(), root, currentVersion)
      expires = now() + 600_000
    }
    return target
  }

  async function inspect(force: boolean): Promise<Result> {
    let match = unknownTarget
    const base = () => ({ ...match, currentVersion, latestVersion: null, available: false,
      checkedAt: null, releaseUrl: releases })
    try {
      match = await locate(force)
      const kind = match.installKind
      const manual = kind === 'dev' || kind === 'folder'
      if (kind === 'unsupported' || (manual && !force))
        return { ...base(), status: kind === 'dev' ? 'dev' : 'unsupported' }
      const channel = kind === 'marketplace' ? kind : 'git'
      const key = 'updates-' + kind
      const saved = await storage.get(key).catch(() => null) as Cache | null
      let cache = saved && stable(saved.latestVersion) && (saved.prefix === 'v' || saved.prefix === '') &&
        Number.isSafeInteger(saved.checkedAt) && saved.checkedAt <= now() ? saved : null
      if (force || !cache || now() - cache.checkedAt >= ttl) {
        const headers = new Headers({ 'User-Agent': 'Orca-Relaypod' })
        if (channel === 'git') headers.set('Accept', 'application/vnd.github+json')
        if (typeof cache?.etag === 'string' && cache.etag.length <= 512)
          headers.set('If-None-Match', cache.etag)
        const res = await request(endpoints[channel], { headers, signal: AbortSignal.timeout(5000), redirect: 'error' })
        if (res.status === 304 && cache && headers.has('If-None-Match')) {
          cache = { ...cache, checkedAt: now() }
        } else {
          if (!res.ok) throw Error()
          const data = await res.json()
          const latestVersion = releaseTag(channel, data)
          if (!latestVersion) throw Error()
          const prefix = channel === 'marketplace' || data.tag_name.startsWith('v') ? 'v' : ''
          cache = { latestVersion, prefix, etag: res.headers.get('etag'), checkedAt: now() }
        }
        await storage.set(key, cache).catch(() => {})
      }
      const { latestVersion, checkedAt, prefix } = cache
      const available = !manual && newer(latestVersion, currentVersion)
      return { ...base(), latestVersion, checkedAt, available, releaseUrl: releases + '/tag/' + prefix + latestVersion,
        status: manual ? kind === 'dev' ? 'dev' : 'unsupported' : available ? 'available' : 'up-to-date' }
    } catch {
      return { ...base(), status: 'error' }
    }
  }

  function check(force = false): Promise<Result> {
    if (applying && last) return Promise.resolve(last)
    // A manual request arriving during a cache read must still reach the network.
    if (flight) return force && !forced ? flight.then(() => check(true)) : flight
    forced = force
    flight = inspect(force).then(result => last = result).finally(() => { flight = undefined })
    return flight
  }

  async function apply() {
    const failed = { ok: false, status: 'update_failed', releaseUrl: last?.releaseUrl ?? releases }
    if (applying || flight || !last?.available || last.checkedAt === null || now() - last.checkedAt >= ttl) return failed
    applying = true
    try {
      const { pluginKey, installKind } = await locate(true)
      if (!relaypodKey(pluginKey) || pluginKey !== last.pluginKey || installKind !== last.installKind ||
          (installKind !== 'git' && installKind !== 'marketplace')) return failed
      const { exit, error } = await update(pluginKey)
      if (exit === 0 && !error) {
        const version = last.latestVersion
        last = undefined
        return { ok: true, status: 'updated', version }
      }
      if (exit === 3 || error?.code === 'approval_required' || error?.code === 'approval_stale')
        return { ok: false, status: 'approval_required', approveCommand: approval(pluginKey, error) }
      if (error?.code === 'git_auth_failed' || error?.code === 'network_error')
        return { ...failed, status: error.code }
      return failed
    } catch {
      return failed
    } finally {
      applying = false
    }
  }
  return { check, apply }
}
