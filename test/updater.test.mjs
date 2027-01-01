import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { createUpdater, newer, releaseTag } from '../src/updater.ts'
import { updateRelaypod } from '../src/bridge.ts'

const { version } = JSON.parse(readFileSync('orca-plugin.json', 'utf8'))
const repository = 'https://github.com/jdbsh-AI/Orca-Relaypod'
const pluginKey = 'jdbsh-ai.relaypod'
const hash = 'f'.repeat(64)
const root = '/plugins/' + pluginKey + '/' + hash
const market = { pluginKey, repository, isDev: false, version,
  source: { kind: 'marketplace', contentHash: hash, marketplace: {
    reference: 'https://github.com/stablyai/orca-community-plugins.git' } } }
const git = { ...market, source: { kind: 'git', url: repository + '.git' } }
const dev = { pluginKey: 'local.relaypod', repository, isDev: true }
const indexed = { state: 'listed', ref: 'refs/tags/jdbsh-ai/orca-relaypod/999.10.0' }
const catalog = entry => ({ repos: { 'jdbsh-ai/orca-relaypod': entry } })
const latest = { tag_name: 'v999.4.0', draft: false, prerelease: false }

function harness(plugins = [market], directory = root) {
  const calls = [], writes = [], cache = new Map()
  let scans = 0
  const mock = {
    plugins, time: Date.now(), data: catalog(indexed), result: { exit: 0 }, calls, writes,
    get scans() { return scans },
    create: () => createUpdater({
      root: directory, now: () => mock.time,
      storage: { get: async key => cache.get(key), set: async (k, v) => cache.set(k, v) },
      list: async () => { scans++; return mock.plugins },
      request: async (url, init) => {
        calls.push([url, init])
        if (mock.data instanceof Error) throw mock.data
        return mock.data ? Response.json(mock.data, { headers: { etag: '"catalog"' } })
          : new Response(null, { status: 304 })
      },
      update: async key => { writes.push(key); return mock.result }
    })
  }
  return mock
}

test('stable tags and numeric SemVer only, never a draft, prerelease or unrelated index ref', () => {
  assert.ok(newer('1.10.0', '1.9.9'))
  assert.ok(newer('2.0.0', '1.99.99'))
  for (const v of ['1.4.0', '1.2.9', '1.5.0-beta', '2.0', '01.4.0', 'v2.0.0', '1.4.1\n'])
    assert.equal(newer(v, '1.4.0'), false)
  for (const bad of [{ state: 'pending' }, { ref: 'refs/tags/jdbsh-ai/orca-relaypod/2.0.0-beta' },
    { ref: 'refs/tags/other/2.0.0' }, { ref: indexed.ref + '/x' }, { ref: '1.5.0' }])
    assert.equal(releaseTag('marketplace', catalog({ ...indexed, ...bad })), null)
  for (const bad of [{ draft: true }, { prerelease: true }, { tag_name: 'v2.0.0-rc.1' },
    { tag_name: 'release/v2.0.0' }, { tag_name: ['v2.0.0'] }])
    assert.equal(releaseTag('git', { ...latest, ...bad }), null)
  assert.equal(releaseTag('git', { tag_name: '1.4.0' }), '1.4.0')
})

test('marketplace uses indexed tag, persistent six-hour TTL, forced conditional 304 and one in-flight check', async () => {
  const h = harness([dev, market])
  const u = h.create()
  assert.equal(h.scans, 0)
  const [a, b] = await Promise.all([u.check(), u.check()])
  assert.deepEqual(a, b)
  assert.equal(a.currentVersion, version)
  assert.equal(a.latestVersion, '999.10.0')
  assert.equal(a.status, 'available')
  assert.equal(a.installKind, 'marketplace')
  assert.equal(h.calls[0][0], 'https://raw.githubusercontent.com/stablyai/orca-community-plugins/main/status.json')
  await u.check()
  assert.equal(h.scans, 1)
  h.time += 6 * 3600000 - 1
  await h.create().check()
  assert.equal(h.calls.length, 1)
  h.data = null
  h.time++
  assert.equal((await u.check()).latestVersion, '999.10.0')
  assert.equal(h.calls.length, 2)
  await u.check(true)
  assert.equal(h.calls.length, 3)
  assert.equal(new Headers(h.calls.at(-1)[1].headers).get('if-none-match'), '"catalog"')
  h.plugins = [git]
  h.data = latest
  const release = await u.check(true)
  assert.equal(release.releaseUrl, repository + '/releases/tag/v999.4.0')
  const [url, init] = h.calls.at(-1)
  assert.equal(url, 'https://api.github.com/repos/jdbsh-AI/Orca-Relaypod/releases/latest')
  const headers = new Headers(init.headers)
  assert.equal(headers.get('user-agent'), 'Orca-Relaypod')
  assert.equal(headers.get('accept'), 'application/vnd.github+json')
  assert.equal(headers.has('if-none-match'), false)
  h.data = null
  assert.equal((await u.check(true)).latestVersion, '999.4.0')
  assert.equal(new Headers(h.calls.at(-1)[1].headers).get('if-none-match'), '"catalog"')
})

test('dev and folder only fetch GitHub on explicit check, never update', async () => {
  for (const [row, path, kind] of [[dev, '/checkout', 'dev'],
    [{ ...market, source: { kind: 'folder' } }, root, 'folder']]) {
    const h = harness([row, ...(kind === 'dev' ? [market] : [dev])], path)
    const u = h.create()
    assert.equal((await u.check()).installKind, kind)
    assert.equal(h.calls.length, 0)
    h.data = latest
    const result = await u.check(true)
    assert.equal(result.latestVersion, '999.4.0')
    assert.equal(result.available, false)
    assert.equal((await u.apply()).ok, false)
    assert.deepEqual(h.writes, [])
  }
})

test('ambiguous, unrelated, unsupported or replaced targets cannot update', async () => {
  for (const plugins of [[market, market], [market, { ...dev, pluginKey }], [dev], [{ ...market, pluginKey: 'other.relaypod' }],
    [{ ...market, repository: 'https://github.com/example/other' }],
    [{ ...git, source: { kind: 'git', url: repository + '-fake' } }],
    [{ ...market, source: { kind: 'bundled' } }], [{ ...market, source: { kind: 'marketplace' } }],
    [{ ...market, source: { ...market.source, contentHash: '0'.repeat(64) } }]]) {
    const h = harness(plugins)
    const u = h.create()
    assert.equal((await u.check(true)).available, false)
    assert.equal((await u.apply()).ok, false)
    assert.deepEqual(h.calls, [])
    assert.deepEqual(h.writes, [])
  }
  const h = harness()
  const u = h.create()
  await u.check()
  h.plugins = [git]
  assert.equal((await u.apply()).ok, false)
  assert.deepEqual(h.writes, [])
})

test('only a verified available version can update, with safe approvals and failures', async () => {
  const h = harness()
  const u = h.create()
  assert.equal((await u.apply()).ok, false)
  assert.equal(h.writes.length, 0)
  await u.check()
  const command = 'orca plugin update ' + pluginKey + ' --approve ap1-' + 'a'.repeat(43)
  h.result = { exit: 3, error: { data: { approveCommand: command }, message: 'private' } }
  assert.deepEqual(await u.apply(), { ok: false, status: 'approval_required', approveCommand: command })
  for (const code of ['approval_required', 'approval_stale']) {
    h.result = { exit: 1, error: { code, data: { approveCommand: command + '; echo private' } } }
    assert.deepEqual(await u.apply(), { ok: false, status: 'approval_required', approveCommand: null })
  }
  for (const code of ['git_auth_failed', 'network_error', 'private']) {
    h.result = { exit: 1, error: { code, message: 'private' } }
    const reply = await u.apply()
    assert.equal(reply.status, code === 'private' ? 'update_failed' : code)
    assert.doesNotMatch(JSON.stringify(reply), /private/)
  }
  h.result = { exit: 0 }
  assert.deepEqual(await u.apply(), { ok: true, status: 'updated', version: '999.10.0' })
  assert.ok(h.writes.every(key => key === pluginKey))
  assert.equal((await u.apply()).ok, false)
})

test('CLI bridge is shell-free, local and only accepts Relaypod keys', async () => {
  const calls = []
  const run = async (...args) => { calls.push(args); throw { code: 3, stdout: '{"error":{"code":"approval_required"}}', stderr: 'private' } }
  for (const key of ['--all', 'local.notes', 'x.relaypod;id', 'x.relaypod\n', '-x.relaypod'])
    await assert.rejects(updateRelaypod(key, run))
  assert.equal(calls.length, 0)
  const result = await updateRelaypod(pluginKey, run)
  assert.equal(result.exit, 3)
  assert.equal(result.error.code, 'approval_required')
  assert.doesNotMatch(JSON.stringify(result), /private/)
  const [, args, options] = calls[0]
  assert.deepEqual(args, ['plugin', 'update', pluginKey, '--json'])
  assert.equal(options.shell, false)
  assert.equal(options.timeout, 60000)
  assert.equal(options.env.ORCA_ENVIRONMENT, undefined)
})

test('invalid or failed checks are private and disable apply', async () => {
  const h = harness([git])
  const u = h.create()
  for (const data of [latest, { tag_name: 'v1.2.0' }, { draft: true, tag_name: 'v9.0.0' }, new Error('private')]) {
    h.data = data
    const reply = await u.check(true)
    assert.equal(reply.status, data === latest ? 'available' : data.tag_name === 'v1.2.0' ? 'up-to-date' : 'error')
    assert.doesNotMatch(JSON.stringify(reply), /private/)
  }
  assert.equal((await u.apply()).ok, false)
})

test('no runtime fixture, legacy mode handlers or frame entry points', () => {
  assert.ok(!existsSync('src/demo.ts'))
  for (const file of ['worker.ts', 'panel/app.js', 'panel/i18n.js', 'src/i18n.ts', 'panel/styles.css'])
    assert.doesNotMatch(readFileSync(file, 'utf8'), /demo|演示|デモ|task50\d\d/i)
})

test('force during a warm read still revalidates and expired results cannot be applied', async () => {
  const h = harness()
  const u = h.create()
  await u.check()
  h.data = null
  await Promise.all([u.check(), u.check(true), u.check(true)])
  assert.equal(h.calls.length, 2)
  h.time += 6 * 3600000
  assert.equal((await u.apply()).ok, false)
  assert.deepEqual(h.writes, [])
})

test('concurrent clicks cannot start a second update', async () => {
  const h = harness()
  const u = h.create()
  await u.check()
  const replies = await Promise.all([u.apply(), u.apply()])
  assert.deepEqual(replies.map(r => r.ok), [true, false])
  assert.deepEqual(h.writes, [pluginKey])
})
