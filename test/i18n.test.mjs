import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { dictionaries, normalizeLocale, uiError } from '../src/i18n.ts'
import { defaultNeedsYouCard } from '../src/core/state-machine.ts'
import { projectItem } from '../src/remote-ledger.ts'
import { demoState, translateDemo } from './fixtures/board.ts'
import { botGuide } from '../src/bridge.ts'

const frame = runInNewContext(
  readFileSync(new URL('../panel/i18n.js', import.meta.url), 'utf8') + '\nRelaypodI18n',
  { URLSearchParams }
)

test('frame and worker accept only supported BCP-47 languages and underscore variants', () => {
  for (const [expected, inputs] of Object.entries({
    zh: ['zh', 'zh-CN', 'zh-Hans', 'zh-TW', 'zh-HK', 'zh_CN', 'ZH-Hant-TW'],
    ja: ['ja', 'ja-JP', 'ja_JP', 'JA'],
    en: ['en', 'en-US', 'en-GB', 'fr-FR', 'ko-KR', 'es', 'de', 'cmn', 'japanese', 'zh-', 'ja--JP',
      'ja-<img>', ' zh ', '', undefined, null, 123, ['zh'], { toString: () => 'ja' }]
  })) {
    for (const input of inputs) {
      assert.equal(frame.normalizeLocale(input), expected)
      assert.equal(normalizeLocale(input), expected)
    }
  }
})

test('the host wins even if unsupported, then URL, document, navigator and English', () => {
  const resolve = frame.resolveLocale
  assert.equal(resolve('ja', '?locale=zh', 'zh', 'en'), 'ja')
  for (const host of ['fr-FR', '', null, 123]) assert.equal(resolve(host, '?locale=zh', 'ja', 'ja'), 'en')
  assert.equal(resolve(undefined, '?locale=zh_CN', 'ja', 'en'), 'zh')
  assert.equal(resolve(undefined, '?locale=fr', 'ja', 'zh'), 'en')
  assert.equal(resolve(undefined, '', 'ja', 'zh'), 'ja')
  assert.equal(resolve(undefined, '', '', 'zh-Hans'), 'zh')
  assert.equal(resolve(), 'en')
})

for (const [name, catalog] of Object.entries({ frame: frame.dictionaries, worker: dictionaries })) {
  test(name + ' has complete, nonempty translations with identical placeholders and no Han in English', () => {
    const keys = Object.keys(catalog.zh).sort()
    const slots = s => s.match(/\{\w+\}/g)?.sort() ?? []
    assert.ok(keys.length > 100)
    for (const lang of ['zh', 'en', 'ja']) {
      assert.deepEqual(Object.keys(catalog[lang]).sort(), keys)
      for (const key of keys) {
        const value = catalog[lang][key]
        assert.equal(typeof value, 'string', lang + '.' + key)
        assert.ok(value.trim(), lang + '.' + key)
        assert.deepEqual(slots(value), slots(catalog.zh[key]), lang + '.' + key)
        if (lang === 'en') assert.doesNotMatch(value, /\p{Script=Han}/u, key)
      }
    }
  })
}

test('frame markup and scripts keep Chinese copy in the catalog', () => {
  for (const name of ['app.js', 'index.html'])
    assert.doesNotMatch(readFileSync(new URL('../panel/' + name, import.meta.url), 'utf8'), /\p{Script=Han}/u)
})

test('default cards cover high risk, manual delivery and the retry limit, preserving review evidence', () => {
  for (const lang of ['en', 'ja', 'zh']) {
    const { orders } = demoState(Date.now(), lang)
    const risk = orders.find(o => o.id === '5018')
    const paused = orders.find(o => o.id === '5017')
    for (const [order, key] of [[risk, 'riskQuestion'], [paused, 'breakQuestion'], [{ ...risk, highRisk: false }, 'releaseQuestion']]) {
      const card = defaultNeedsYouCard(order, lang)
      assert.equal(card.question, dictionaries[lang][key].replace('{rounds}', '3'))
      assert.ok(card.context.includes(order.reviews.at(-1).summary))
      assert.ok(card.options.every(o => o.label && o.detail))
      if (lang === 'en') assert.doesNotMatch(JSON.stringify(card), /\p{Script=Han}/u)
    }
    const guide = botGuide({ botId: 'example', mode: 'workflow' }, '/tmp/test.json', undefined, null, lang)
    assert.ok(guide.steps.includes(dictionaries[lang].guideWorkflow))
    assert.ok(guide.steps.includes(guide.cli))
    assert.equal(uiError(lang, 'Webhook 地址无效'), dictionaries[lang].invalidUrl)
  }
})

test('switching demo languages updates its history and keeps the original chronology', () => {
  const now = Date.parse('2026-12-30T00:00:00Z')
  const zh = demoState(now, 'zh')
  const en = translateDemo(zh, 'en')
  assert.doesNotMatch(JSON.stringify(en), /\p{Script=Han}/u)
  assert.deepEqual(en, demoState(now, 'en'))
  const ja = translateDemo(en, 'ja')
  assert.deepEqual(ja, demoState(now, 'ja'))
  assert.deepEqual(translateDemo(ja, 'zh'), zh)
})

test('remote fallback translation never changes order identity or replaces native text', () => {
  const item = { number: 3, title: 'User text', status: 'needs_you', updatedAt: '2026-12-01' }
  const id = projectItem(item, 'Host').id
  for (const lang of ['zh', 'en', 'ja']) {
    const order = projectItem(item, 'Host', lang)
    assert.equal(order.id, id)
    assert.equal(order.needsYouCard.question, dictionaries[lang].remoteQuestion)
    assert.equal(order.needsYouCard.options[0].label, dictionaries[lang].approve)
    const options = [{ action: 'approve', label: '原文 <img>', detail: 'User text', recommended: true }]
    const question = '確認 <img>?'
    const card = projectItem({ ...item, options, question }, 'Host', lang).needsYouCard
    assert.equal(card.question, question)
    assert.deepEqual(card.options, options)
  }
})

test('recovery cards preserve the failure and localize each permitted action in every language', () => {
  for (const lang of ['en', 'zh', 'ja']) {
    const text = dictionaries[lang]
    for (const needsYouReason of ['retry-limit', 'blocker', 'takeover', 'missing_worktree', 'stale_dispatch']) {
      const card = defaultNeedsYouCard({ resumeStage: 'proving', needsYouReason,
        lastFailure: { summary: 'timeout' } }, lang)
      assert.equal(card.context, text[needsYouReason] ?? 'timeout')
      assert.deepEqual(card.options.map(option => option.label), needsYouReason === 'retry-limit'
        ? [text.retryOnce, text.takeOver, text.cancel] : [text.fixedContinue, text.cancel])
      if (lang === 'en') assert.doesNotMatch(JSON.stringify(card), /\p{Script=Han}/u)
    }
    for (const key of ['maxConcurrency', 'maxAutoRetries', 'quota', 'steer', 'steerSent',
      'reconcileTitle', 'missing_worktree', 'stale_dispatch', 'freezeOrder', 'resetOrder'])
      assert.ok(frame.dictionaries[lang][key])
  }
})

test('configuration, recovery, activity and delivery controls are translated in every locale', () => {
  for (const lang of ['zh', 'en', 'ja']) {
    const labels = frame.dictionaries[lang]
    for (const key of ['expandAll', 'collapseAll', 'newPolicy', 'roleCount', 'ruleSummary',
      'filterRepos', 'workspaceRepos', 'copyRule', 'completeOrder', 'archived', 'elapsed', 'stalled',
      'heatTasks', 'heatPrScope', 'prUnavailable']) assert.ok(labels[key], lang + '.' + key)
    const guide = botGuide({ botId: 'example', name: 'Studio', mode: 'workflow' },
      'example.json', undefined, null, lang)
    assert.match(guide.steps, /Automations.*Relaypod 调度唤醒.*Bot · Studio.*Copy URL/)
    assert.equal(frame.wakeName, 'Relaypod 调度唤醒')
  }
})
