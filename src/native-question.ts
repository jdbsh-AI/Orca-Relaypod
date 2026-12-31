import type { AnswerCommand, NativeQuestion } from './core/types.ts'
import { check } from './core/effort-router.ts'
import { dictionaries } from './i18n.ts'

type Row = Record<string, unknown>
const row = (v: unknown): Row => v && typeof v === 'object' && !Array.isArray(v) ? v as Row : {}
const text = (v: unknown) => typeof v === 'string' ? v.trim() : ''
const list = (v: unknown) => Array.isArray(v) ? v.map(row) : []
const clean = (v: string) => v.replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, ' ').trim()
export const validEvent = (v: unknown): v is string =>
  typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,127}$/.test(v)

// Recognize the scheduler's actual templates, never infer actions from option count.
function fixed(decisions: NativeQuestion['decisions']) {
  if (decisions.length !== 1 || decisions[0].multi) return false
  const labels = decisions[0].replies.map(r => r.label).sort()
  return Object.values(dictionaries).some(d => [
    [d.approve, d.rework, d.cancel], [d.release, d.rework, d.cancel],
    [d.reset, d.rework, d.cancel], [d.retryOnce, d.takeOver, d.cancel], [d.fixedContinue, d.cancel]
  ].some(group => labels.length === group.length && group.sort().every((s, i) => labels[i] === s)))
}

export function nativeQuestion(item: Row, itemNumber: number): NativeQuestion | undefined {
  const q = row(item.question)
  const gist = text(q.gist)
  const fallback = text(q.text)
  const decisions = list(q.decisions).map(d => ({
    question: text(d.question),
    multi: d.multi === true,
    replies: list(d.replies).map(r => ({
      label: text(r.label),
      detail: text(r.detail) || text(r.description),
      recommended: r.recommended === true
    }))
  }))
  if ((!decisions.length && !gist && !fallback) || fixed(decisions)) return
  const links = list(item.links).map(l => ({
    kind: text(l.kind), title: text(l.title) || text(row(l.pr).title) || text(l.ref) || text(l.kind),
    state: text(l.state) || text(row(l.latest).state) || text(row(l.pr).state), ref: text(l.ref)
  }))
  const at = row(q.asked).at ?? item.lastActivityAt
  const invalid = decisions.some(d => d.replies.some(r => !r.label))
  return {
    itemNumber, itemVersion: Number.isSafeInteger(item.version) ? Number(item.version) : null,
    eventId: !invalid && validEvent(q.eventId) ? q.eventId : '',
    askedAt: typeof at === 'number' && Math.abs(at) <= 8640000000000000
      ? new Date(at).toISOString() : text(at),
    gist, text: fallback, decisions, links
  }
}

// Choices are 1-based. Only the freshly read Item supplies option labels.
// Reserve space for every selection before sharing the remaining budget among comments.
export function answerCommand(q: NativeQuestion, answers: unknown): AnswerCommand {
  const invalid = '答复内容无效，请检查每题的选择'
  const questions = q.decisions.length ? q.decisions : [{ multi: false, replies: [] }]
  check(validEvent(q.eventId) && Array.isArray(answers) && answers.length === questions.length, invalid)
  const parts = questions.map((d, i) => {
    const a = row(answers[i])
    const picks = a.choices
    check(Object.keys(a).every(k => k === 'choices' || k === 'text') &&
      typeof a.text === 'string' && a.text.length <= 16384 &&
      Array.isArray(picks) && picks.length <= (d.multi ? d.replies.length : 1) &&
      new Set(picks).size === picks.length, invalid)
    const labels = picks.map(n => {
      check(Number.isSafeInteger(n) && n > 0 && n <= d.replies.length, invalid)
      const label = clean(d.replies[n - 1].label)
      check(label, invalid)
      return n + '. ' + JSON.stringify(label)
    })
    const comment = clean(a.text)
    check(labels.length || comment, invalid)
    return {
      prefix: ' | Q' + (i + 1) + ' ' + labels.join(', ') + (labels.length && comment ? ' + ' : ''),
      comment, quoted: comment ? JSON.stringify(comment) : ''
    }
  })
  const header = '[item:#' + q.itemNumber + ' event:' + q.eventId + ']'
  let remaining = 2000 - header.length - parts.reduce((n, p) => n + p.prefix.length, 0)
  check(remaining >= 0, invalid)
  // Short answers keep their full text. Never silently drop a later question.
  const comments = parts.filter(p => p.comment).sort((a, b) => a.quoted.length - b.quoted.length)
  for (const [i, part] of comments.entries()) {
    const budget = Math.floor(remaining / (comments.length - i))
    if (part.quoted.length > budget) {
      let prefix = ''
      let used = 3 // Quotes and ellipsis. Count escapes and don't split a surrogate pair.
      for (const char of part.comment) {
        used += JSON.stringify(char).length - 2
        if (used > budget) break
        prefix += char
      }
      check(prefix, invalid)
      part.quoted = JSON.stringify(prefix + '…')
    }
    remaining -= part.quoted.length
  }
  return {
    source: 'relaypod', intent: 'answer', itemNumber: q.itemNumber, questionEventId: q.eventId,
    note: header + parts.map(p => p.prefix + p.quoted).join('')
  }
}
