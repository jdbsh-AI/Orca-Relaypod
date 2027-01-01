import { msg as label, type Locale } from '../../src/i18n.ts'
import type { Difficulty, FactoryState } from '../../src/core/types.ts'
import type { HostResult } from 'orca/host'
import { adoptWorktreeOrder, defaultNeedsYouCard, initialState, transition } from '../../src/core/state-machine.ts'
import type { FactoryEvent } from '../../src/core/state-machine.ts'
import { defaultConfig, roleConfig } from '../../src/core/effort-router.ts'

export const demoSpaces: HostResult<'workspace.list'>['workspaces'] = [
  ['5019', 'sidebar', 'feature/drag', 'local'],
  ['new', 'shortcuts', 'fix/keys', 'ssh:studio'],
  ['5016', 'scroll', 'fix/scroll', 'local']
].map(([id, name, branch, hostId]) => ({
  id: 'demo-' + id,
  kind: 'worktree',
  name,
  branch,
  hostId,
  project: 'Relaypod',
  path: '/demo/' + name,
  status: { state: id === '5016' ? 'done' : 'working', terminalCount: 1, unread: false, lastActivityAt: null }
}))

export function demoConfig() {
  const config = defaultConfig()
  config.maxConcurrency = 5
  config.githubIntake = { repo: 'demo/board', enabled: false, events: ['issue_opened', 'pr_opened'],
    automationId: null, fromAuthor: null }
  config.mergePolicy = 'auto-merge-after-review'
  config.roles.developer = roleConfig({
    agent: 'antigravity',
    model: 'gemini-4-neon',
    efforts: ['low', 'medium', 'high', 'xhigh']
  })
  return config
}

const samples = {
  expiry: ["仅调整过期提示文案", "Only the expiry message changed.", "期限切れの文言のみ変更しました。"],
  passed: ["审查通过，等待验收", "Review passed. Awaiting acceptance.", "レビュー通過。検収待ちです。"],
  regression: ["登录与超时回归用例通过", "Login and timeout regression tests passed.", "ログインとタイムアウトの回帰テストに合格しました。"],
  tests: ["回归用例已通过", "Regression tests passed.", "回帰テストに合格しました。"],
  draftLost: ["切换分支后仍会丢失草稿", "Drafts are still lost when switching branches.", "ブランチを切り替えると下書きが消えます。"],
  task5010: ["修复空列表提示", "Fix the empty list message", "空のリストの案内を修正"],
  task5011: ["保留上次工作区", "Restore the last workspace", "前回のワークスペースを復元"],
  task5012: ["优化日志搜索", "Improve log search", "ログ検索を改善"],
  task5013: ["统一图标尺寸", "Standardize icon sizes", "アイコンのサイズを統一"],
  task5014: ["浅色主题对比度", "Improve light theme contrast", "ライトテーマのコントラストを改善"],
  task5015: ["添加快捷键提示", "Add shortcut hints", "ショートカットのヒントを追加"],
  task5016: ["修复滚动位置", "Fix scroll position", "スクロール位置を修正"],
  task5017: ["跨分支保留编辑器草稿", "Keep editor drafts across branches", "ブランチ切り替え時に下書きを保持"],
  task5018: ["调整登录会话过期提示", "Update the session expiry message", "セッション期限切れの案内を更新"],
  task5019: ["侧栏拖拽时保持选中项", "Keep the selection while dragging in the sidebar", "サイドバーのドラッグ中も選択を維持"],
  task5020: ["补齐导出文件名后缀", "Add missing file extensions on export", "エクスポート時に拡張子を補う"],
  task5021: ["深色主题下的代码高亮", "Highlight code in dark mode", "ダークモードのコード強調表示"],
  task5022: ["修复标签页重复打开", "Prevent duplicate tabs", "タブの重複を防止"],
  demoQuestion: ["选择下一轮测试范围", "Choose the next test scope", "次のテスト範囲を選択"],
  demoGist: ["搜索功能已通过初审。请确认发布前还要覆盖哪些场景。", "Search passed the initial review. Which scenarios should we test before release?", "検索機能の初回レビューが完了しました。リリース前に確認する項目を選んでください。"],
  demoScope: ["需要验证哪些操作？", "What should we verify?", "どの操作を確認しますか？"],
  demoKeys: ["键盘导航", "Keyboard navigation", "キーボード操作"],
  demoDetail: ["用方向键切换结果，回车打开", "Move with arrow keys and open with Enter", "矢印キーで移動し、Enter で開く"],
  demoFilter: ["组合筛选", "Combined filters", "複数条件の絞り込み"],
  demoEmpty: ["空结果提示", "No results message", "検索結果がない場合の表示"],
  demoTheme: ["深色模式", "Dark mode", "ダークモード"],
  task5023: ["整理键盘导航路径", "Improve keyboard navigation", "キーボード操作の順序を整理"],
}
const msg = (locale: Locale, key: keyof typeof samples) => samples[key][{ zh: 0, en: 1, ja: 2 }[locale]]

export function demoState(now = Date.now(), locale: Locale = 'zh'): FactoryState {
  let state = initialState(demoConfig())
  const at = (days: number) => new Date(now - days * 86400000).toISOString()
  function create(id: string, title: string, difficulty: Difficulty, days = 0, highRisk = false) {
    const time = at(days)
    const apply = (event: FactoryEvent) => {
      state = transition(state, event)
    }
    apply({ id, at: time, type: 'add', title, difficulty, highRisk })
    const sha = 'e300' + id + 'ac'
    const start = (round = 0) =>
      apply({ id, at: time, type: 'start', worktreeId: 'demo-' + id, dispatchId: id + '-' + round })
    const pass = () =>
      apply({
        id,
        at: time,
        type: 'review',
        sha,
        verdict: 'pass',
        summary: highRisk ? msg(locale, 'expiry') : msg(locale, 'passed')
      })
    const accept = () =>
      apply({
        id,
        at: time,
        type: 'accept',
        sha,
        verdict: 'pass',
        summary: highRisk ? msg(locale, 'regression') : msg(locale, 'tests')
      })
    const merge = () => apply({ id, at: time, type: 'merge', headSha: sha })
    const reject = (round: number) =>
      apply({
        id,
        at: time,
        type: 'review',
        sha: sha + round,
        verdict: 'reject',
        summary: msg(locale, 'draftLost')
      })
    return { start, pass, accept, merge, reject }
  }
  const titles = [
    msg(locale, 'task5010'),
    msg(locale, 'task5011'),
    msg(locale, 'task5012'),
    msg(locale, 'task5013'),
    msg(locale, 'task5014'),
    msg(locale, 'task5015'),
    msg(locale, 'task5016')
  ]
  titles.forEach((title, i) => {
    const item = create(String(5010 + i), title, 'easy', [45, 14, 6, 3, 1, 0, 0][i])
    item.start()
    item.pass()
    item.accept()
    item.merge()
  })
  const broken = create('5017', msg(locale, 'task5017'), 'medium')
  for (let i = 1; i <= 3; i++) {
    broken.start(i)
    broken.reject(i)
  }
  const risk = create('5018', msg(locale, 'task5018'), 'hard', 0, true)
  risk.start()
  risk.pass()
  risk.accept()
  state = adoptWorktreeOrder(state, {
    id: '5019',
    title: msg(locale, 'task5019'),
    difficulty: 'hard',
    workspaceId: 'demo-5019',
    at: at(0)
  })
  create('5020', msg(locale, 'task5020'), 'easy').start()
  const proof = create('5021', msg(locale, 'task5021'), 'medium')
  proof.start()
  proof.pass()
  const review = create('5022', msg(locale, 'task5022'), 'medium')
  review.start()
  state = transition(state, { id: '5022', at: at(0), type: 'submit', sha: 'e3005022ac' })
  create('5023', msg(locale, 'task5023'), 'medium')
  state.orders.push({
    id: '5024', title: msg(locale, 'demoQuestion'), stage: 'needs-you', orcaItemNumber: 5024,
    tags: [], difficulty: 'medium', highRisk: false, createdAt: at(0), updatedAt: at(0),
    history: [], reviews: [], consecutiveRejects: 0, circuitBroken: false,
    nativeQuestion: {
      itemNumber: 5024, itemVersion: 1, eventId: 'demo-event', askedAt: at(0),
      gist: msg(locale, 'demoGist'), text: '',
      links: [
        { kind: 'dispatch', title: msg(locale, 'task5012'), ref: '', state: 'completed' },
        { kind: 'pr', title: 'PR #24', ref: '', state: 'open' },
        { kind: 'dispatch', title: msg(locale, 'task5023'), ref: '', state: 'working' }
      ],
      decisions: [{
        question: msg(locale, 'demoScope'), multi: true,
        replies: (['demoKeys', 'demoFilter', 'demoEmpty', 'demoTheme'] as const).map((key, i) => ({
          label: msg(locale, key), detail: i ? '' : msg(locale, 'demoDetail'), recommended: i === 0
        }))
      }]
    }
  })
  // The state machine stores the legacy Chinese defaults. The demo is memory-only.
  for (const order of state.orders) {
    if (order.needsYouCard) order.needsYouCard = defaultNeedsYouCard(order, locale)
    for (const entry of order.history) {
      const action = entry.action
      if (action === 'adopt' || action === 'start' || action === 'submit' || action === 'merge')
        entry.summary = label(locale, action)
    }
  }
  return state
}

// Only the seeded tasks change language. Keep user-created tasks, notes and decisions intact.
export function translateDemo(state: FactoryState, locale: Locale) {
  const seed = demoState(Date.now(), locale)
  const byId = new Map(seed.orders.map(order => [order.id, order]))
  return {
    ...state,
    orders: state.orders.map(order => {
      const sample = byId.get(order.id)
      if (!sample) return order
      const translated = {
        ...order,
        title: sample.title,
        ...(order.lastFailure?.kind === 'review_rejected' && { lastFailure: { ...order.lastFailure, summary: sample.lastFailure!.summary } }),
        history: order.history.map((entry, index) => {
          const initial = sample.history[index]
          return initial?.action === entry.action ? { ...entry, summary: initial.summary } : entry
        }),
        reviews: order.reviews.map((review, index) => {
          const initial = sample.reviews[index]
          return initial ? { ...review, summary: initial.summary, feedback: initial.feedback } : review
        })
      }
      if (order.nativeQuestion && sample.nativeQuestion)
        translated.nativeQuestion = { ...sample.nativeQuestion, askedAt: order.nativeQuestion.askedAt }
      if (order.needsYouCard && sample.needsYouCard)
        translated.needsYouCard = sample.needsYouCard
      return translated
    })
  }
}
