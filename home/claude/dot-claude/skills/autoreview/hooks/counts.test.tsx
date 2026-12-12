import { expect, test } from 'claude-code/testing'
import { assessedIn, countsOf, fieldsOf, lacksNotice, lacksStep, newFindingsOf } from './register'

// A review file's findings, as the review-file skill lays them out, under its header
const file = (...findings: string[]) => `# Review of the work\n\n## Status\n\nNothing left.\n\n## Findings\n\n${findings.join('\n\n')}\n`
// A finding as the review-file skill lays it out, given its severity as a reply gives it,
// as `minor, judgment call`, with its marks in fields of their own
const finding = (id: string, status: string, category: string, severity: string, more = '') =>
  [
    `### ${id}. A summary of ${id}`,
    `- Status: ${status}`,
    `- Category: ${category}`,
    `- Severity: ${severity.split(', ')[0]}`,
    ...(severity.includes('judgment call') ? ['- Judgment call: yes'] : []),
    ...(severity.includes('plausible') ? ['- Confidence: plausible'] : []),
    '- Path: home/a.ts:1',
    ...(more === '' ? [] : [more]),
    '- Details: What is wrong.',
  ].join('\n')

test('countsOf counts the findings by status, severity and category, each by letter', () => {
  const counts = countsOf(
    file(
      finding('A1', 'open', 'correctness', 'critical'),
      finding('A2', 'fixed', 'docs', 'minor, judgment call'),
      finding('B1', 'fixed', 'docs', 'major'),
      finding('B2', 'question', 'style', 'minor, plausible'),
      finding('XTY1', 'declined', 'robustness', 'major'),
    ),
  )
  expect(counts).toEqual({
    statuses: { open: { A: 1 }, fixed: { A: 1, B: 1 }, question: { B: 1 }, declined: { XTY: 1 } },
    severities: { critical: { A: 1 }, minor: { A: 1, B: 1 }, major: { B: 1, XTY: 1 } },
    categories: { correctness: { A: 1 }, docs: { A: 1, B: 1 }, style: { B: 1 }, robustness: { XTY: 1 } },
    uncounted: [],
    ratedAs: { A1: 'critical', A2: 'minor', B1: 'major', B2: 'minor', XTY1: 'major' },
  })
})

test('countsOf reads the category and severity at the end of the heading of an older file', () => {
  const older = '### A1. A summary (correctness, major, judgment call)\n- Status: Fixed\n- Path: home/a.ts:1'
  expect(countsOf(file(older))).toEqual({
    statuses: { fixed: { A: 1 } },
    severities: { major: { A: 1 } },
    categories: { correctness: { A: 1 } },
    uncounted: [],
    ratedAs: { A1: 'major' },
  })
})

test('countsOf counts an older file\'s severity with a mark after it in its field', () => {
  const older = '### A1. A summary\n- Status: fixed\n- Category: style\n- Severity: minor, judgment call\n- Path: home/a.ts:1'
  const counts = countsOf(file(older))
  expect(counts.severities).toEqual({ minor: { A: 1 } })
  expect(counts.uncounted).toEqual([])
})

test('fieldsOf reads the fields after a mark\'s field, whose label holds a space', () => {
  // Laid out as the review-file skill gives a reviewer's finding, its round right after its marks
  const block = [
    '### A1. A summary', '- Status: fixed', '- Category: style', '- Severity: minor', '- Judgment call: yes',
    '- Confidence: plausible', '- Round: 3', '- Path: home/a.ts:1', '- Details: What is wrong.',
  ].join('\n')
  expect(fieldsOf(block).split('\n').map(line => line.split(':')[0])).toEqual([
    '- Status', '- Category', '- Severity', '- Judgment call', '- Confidence', '- Round', '- Path', '- Details',
  ])
})

test('countsOf names what each finding lacks and counts it only where it can', () => {
  const counts = countsOf(
    file(
      '### A1. No status\n- Category: docs\n- Severity: minor',
      finding('A2', 'Pending', 'docs', 'minor'),
      finding('A3', 'open', 'docs', 'severe'),
      finding('A4', 'open', 'naming', 'minor'),
    ),
  )
  expect(counts.statuses).toEqual({ open: { A: 2 } })
  expect(counts.severities).toEqual({ minor: { A: 1 } })
  expect(counts.categories).toEqual({ docs: { A: 1 } })
  expect(counts.uncounted).toEqual([
    'A1 has no `- Status:` field under its heading',
    'A2 has status pending',
    'A3 has no `- Severity:` field of the list',
    'A4 has no `- Category:` field of the list',
  ])
})

test('countsOf counts a status after a blank line under the heading, as Markdown draws none', () => {
  const counts = countsOf(file('### A1. Spaced\n\n- Status: open\n- Category: docs\n- Severity: minor'))
  expect(counts.statuses).toEqual({ open: { A: 1 } })
  expect(counts.uncounted).toEqual([])
})

test('countsOf reads no status quoted in a finding\'s details', () => {
  const counts = countsOf(file('### A1. Quoted\n- Category: docs\n- Severity: minor\n- Details: It says\n\n- Status: open'))
  expect(counts.uncounted).toEqual(['A1 has no `- Status:` field under its heading'])
})

test('countsOf names the first three findings of a lack and how many more have it', () => {
  const ids = ['A1', 'A2', 'A3', 'A4', 'A5']
  const counts = countsOf(file(...ids.map(id => `### ${id}. No status\n- Category: docs\n- Severity: minor`)))
  expect(counts.uncounted).toEqual(['A1, A2, A3 and 2 more have no `- Status:` field under its heading'])
})

test('countsOf counts a comment for an MR by its status alone, as it has no rating', () => {
  const comment = '### A1. `home/a.ts:12`\n- Status: posted\n\nThis call can throw.'
  expect(countsOf(file(comment))).toEqual({
    statuses: { posted: { A: 1 } },
    severities: {},
    categories: {},
    uncounted: [],
    ratedAs: {},
  })
})

test('countsOf counts no heading quoted in a code fence, and names one that counts nowhere else', () => {
  // A fence at a line's start, as an MR comment's suggestion block,
  // quoting a counted finding's heading and one that the file has nowhere else
  const quoting = `${finding('A1', 'fixed', 'docs', 'minor')}\n\n\`\`\`\n### A2. A summary of A2\n### A9. Only quoted\n\`\`\``
  const counts = countsOf(file(quoting, finding('A2', 'open', 'docs', 'minor')))
  expect(counts.statuses).toEqual({ fixed: { A: 1 }, open: { A: 1 } })
  expect(counts.uncounted).toEqual(['A9 has its heading in a code fence'])
})

test('countsOf takes a heading indented in a field for no heading at all', () => {
  const quoting = finding('A1', 'fixed', 'docs', 'minor', '- Fix: Write it as\n  ### A9. Only quoted')
  expect(countsOf(file(quoting)).uncounted).toEqual([])
})

// A reviewer's result, opening with its result line, then its findings
const result = (...findings: string[]) => `Result for snapshot c95922fd.\n\nThe fixes hold.\n\n${findings.join('\n\n')}\n`

test('newFindingsOf counts the new findings of its own letter by severity, and moves its last finding on', () => {
  const { found, last, given } = newFindingsOf(
    result(
      finding('A7', 'open', 'docs', 'minor'),
      finding('A8', 'open', 'correctness', 'major'),
      finding('A9', 'open', 'docs', 'minor, judgment call'),
      // Older than A's last finding, so not new
      finding('A5', 'open', 'docs', 'critical'),
      // Another reviewer's, so not A's
      finding('B12', 'open', 'docs', 'critical'),
      // An outside finding, of no reviewer's letter
      finding('XTY3', 'open', 'docs', 'critical'),
    ),
    6,
    'A',
  )
  expect(found).toEqual({ minor: 2, major: 1 })
  expect(last).toBe(9)
  expect(given).toBe(6)
})

test('newFindingsOf counts a new finding with no severity of the list as unrated, and gives its ID', () => {
  const body = result(finding('A7', 'open', 'docs', 'severe'), '### A8. No fields', finding('A9', 'open', 'docs', 'minor'))
  const { found, unrated } = newFindingsOf(body, undefined, 'A')
  expect(found).toEqual({ unrated: 2, minor: 1 })
  expect(unrated).toEqual(['A7', 'A8'])
})

test('assessedIn counts the unrated findings under the severities the review file gives them', () => {
  const counts = { minor: 1, unrated: 2 }
  expect(assessedIn(counts, ['A7', 'A8'], { A7: 'major', A8: 'minor' })).toEqual({ minor: 2, major: 1 })
})

test('assessedIn keeps the counts while the review file gives an unrated finding no severity', () => {
  const counts = { minor: 1, unrated: 2 }
  expect(assessedIn(counts, ['A7', 'A8'], { A7: 'major' })).toEqual(counts)
  // Counts kept from before the IDs were kept name none
  expect(assessedIn(counts, undefined, { A7: 'major', A8: 'minor' })).toEqual(counts)
})

test('newFindingsOf counts a finding once however often the result heads it', () => {
  const twice = result(finding('A7', 'open', 'docs', 'minor'), finding('A7', 'open', 'docs', 'minor'))
  expect(newFindingsOf(twice, 6, 'A').found).toEqual({ minor: 1 })
})

test('newFindingsOf reads a heading of two hashes or a colon, and none in a code fence', () => {
  const { found } = newFindingsOf(
    result('## A7: Two hashes (docs, minor)', '### A8. A period (style, major)', '```\n### A9. Quoted (docs, critical)\n```'),
    undefined,
    'A',
  )
  expect(found).toEqual({ minor: 1, major: 1 })
})

test('newFindingsOf reads a severity with a mark after it at a heading\'s end', () => {
  const { found } = newFindingsOf(
    result('## A7. A rewording (style, minor, judgment call)', '## A8. A race (correctness, major, plausible)'),
    undefined,
    'A',
  )
  expect(found).toEqual({ minor: 1, major: 1 })
})

test('newFindingsOf counts nothing as new for a session with no letter', () => {
  const { found, last } = newFindingsOf(result(finding('A7', 'open', 'docs', 'minor')), undefined, undefined)
  expect(found).toEqual({})
  expect(last).toBeUndefined()
})

test('newFindingsOf counts a finding numbered as its last finding as no new one', () => {
  expect(newFindingsOf(result(finding('A6', 'open', 'docs', 'minor')), 6, 'A').found).toEqual({})
})

test('lacksNotice names what the review file leaves out and asks for the fix', () => {
  expect(lacksNotice(['A1 has status pending', 'B2 has no `- Severity:` field of the list'])).toBe(
    "The review file leaves findings out of the Autoreview Findings pane's counts: " +
      'A1 has status pending; B2 has no `- Severity:` field of the list. ' +
      'Fix the review file per the review-file skill.',
  )
})

// The stretch of what the review file leaves out, and whether its message is due,
// a minute being LACKS_MS
const M = 60000
test('lacksStep starts a stretch at a new key, and its message is due once it stood a minute', () => {
  const started = lacksStep(undefined, 'k', 0, false, undefined)
  expect(started).toEqual({ since: { key: 'k', at: 0 }, isDue: false })
  expect(lacksStep(started.since, 'k', M - 1, false, undefined).isDue).toBe(false)
  expect(lacksStep(started.since, 'k', M, false, undefined)).toEqual({ since: { key: 'k', at: 0 }, isDue: true })
})

test('lacksStep starts anew at another key, and ends with none or in a turn', () => {
  const since = { key: 'k', at: 0 }
  expect(lacksStep(since, 'j', 2 * M, false, undefined)).toEqual({ since: { key: 'j', at: 2 * M }, isDue: false })
  expect(lacksStep(since, undefined, 2 * M, false, undefined)).toEqual({ since: undefined, isDue: false })
  expect(lacksStep(since, 'k', 2 * M, true, undefined)).toEqual({ since: undefined, isDue: false })
})

test('lacksStep tells a key once', () => {
  expect(lacksStep({ key: 'k', at: 0 }, 'k', 2 * M, false, 'k').isDue).toBe(false)
  expect(lacksStep({ key: 'k', at: 0 }, 'k', 2 * M, false, 'j').isDue).toBe(true)
})
