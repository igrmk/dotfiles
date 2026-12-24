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
      finding('XTY2', 'fixed', 'security', 'minor'),
    ),
  )
  expect(counts).toEqual({
    statuses: { open: { A: 1 }, fixed: { A: 1, B: 1, XTY: 1 }, question: { B: 1 }, declined: { XTY: 1 } },
    severities: { critical: { A: 1 }, minor: { A: 1, B: 1, XTY: 1 }, major: { B: 1, XTY: 1 } },
    categories: {
      correctness: { A: 1 }, docs: { A: 1, B: 1 }, style: { B: 1 }, robustness: { XTY: 1 },
      security: { XTY: 1 },
    },
    uncounted: [],
    ratedAs: { A1: 'critical', A2: 'minor', B1: 'major', B2: 'minor', XTY1: 'major', XTY2: 'minor' },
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
    'A1 has no `- Status:` field under the heading',
    'A2 has the status "pending"',
    'A3 has no `- Severity:` field of the list',
    'A4 has no `- Category:` field of the list',
  ])
})

test('countsOf counts a status after a blank line under the heading, as Markdown draws none', () => {
  const counts = countsOf(file('### A1. Spaced\n\n- Status: open\n- Category: docs\n- Severity: minor'))
  expect(counts.statuses).toEqual({ open: { A: 1 } })
  expect(counts.uncounted).toEqual([])
})

test('countsOf counts no status below a line of other blanks than spaces, tabs and a return, as set-fields', () => {
  const below = (line: string) => countsOf(file(`### A1. Spaced\n${line}\n- Status: open\n- Category: docs\n- Severity: minor`))
  for (const line of [' ', '\t', '\r', ' \t\r']) expect(below(line).statuses).toEqual({ open: { A: 1 } })
  for (const line of ['\x1c', '\x85', '\xa0', '\u2028', '  Text', ' \xa0', '\t\xa0\t']) {
    expect(below(line).statuses).toEqual({})
  }
})

// The statuses that a file with one finding of these lines counts
const statusesOf = (heading: string, ...lines: string[]) =>
  countsOf(file([`### ${heading}`, ...lines].join('\n'))).statuses

test('countsOf takes no line of a comment for an MR for its field, as set-fields', () => {
  for (const heading of ['A1. f.py:5', 'A1. `f.py:5`', 'A1. docs/Some Page.md:5', 'A1. The whole MR']) {
    for (const line of ['- Rename: say what it holds', '- Path: where it went', '- Status: fixed', 'Text']) {
      expect(statusesOf(heading, '- Status: posted', '', line, '- Status: open')).toEqual({ posted: { A: 1 } })
    }
    // A comment that lacks its status, and one whose text stands above it
    expect(statusesOf(heading, 'Text', '- Status: fixed')).toEqual({})
    for (const line of ['- Rename: say what it holds', '- round: 5', '-  Round: 5']) {
      expect(statusesOf(heading, line, '- Status: fixed')).toEqual({})
    }
    // Its round and its marks, which a review file with reviewers gives it
    for (const line of ['- Round: 5', '- Judgment call: yes', '- Confidence: plausible']) {
      expect(statusesOf(heading, line, '- Status: fixed', '', '- Move it down')).toEqual({ fixed: { A: 1 } })
    }
  }
})

test("countsOf reads a finding's fields past the lines indented under them, as set-fields", () => {
  // A wrapped line, and a fence indented in a field, with an empty line in it
  const quoted = ['  ```', '  a', '', '- Status: fixed', '  ```']
  const fence = ['  ```', '  a', '', '  ### B9. b', '  ```']
  for (const under of [['  second'], ['\tsecond', '    third'], fence]) {
    expect(statusesOf('A1. A summary', '- Progress: first', ...under, '- Status: open')).toEqual({ open: { A: 1 } })
  }
  // The line indented less ends that fence, as it ends the list item that holds it
  expect(statusesOf('A1. A summary', '- Progress: first', ...quoted)).toEqual({ fixed: { A: 1 } })
  // A fence at a line's start ends the fields
  expect(statusesOf('A1. A summary', '- Progress: first', '```', 'a', '```', '- Status: open')).toEqual({})
})

test("fieldsOf ends a finding's fields at an empty line, but for a field that goes on below it", () => {
  const labelsOf = (...lines: string[]) =>
    fieldsOf(['### A1. A summary', ...lines].join('\n')).split('\n').map(line => /^- ([^:]+):/.exec(line)?.[1])
  const table = ['', '  | a |', '  |---|', '', '  Text', '']
  for (const own of ['Path', 'Details', 'Failure']) {
    for (const next of ['Status', 'Progress', 'Failure', 'Fix']) {
      expect(labelsOf(`- ${own}: a`, ...table, `- ${next}: b`, '- Round: 3')).toEqual([own, next, 'Round'])
      // Also one after it, but only right below such a field
      expect(labelsOf(`- ${own}: a`, `- ${next}: b`, ...table, '- Round: 3')).toEqual([own, next, 'Round'])
      expect(labelsOf(`- ${own}: a`, ...table, `- ${next}: b`, '', '- Round: 3')).toEqual([own, next])
      expect(labelsOf(`- ${own}: a`, '', `- ${next}: b`)).toEqual([own])
    }
  }
  // The text of a comment for an MR may be indented
  expect(labelsOf('- Status: open', '- Round: 3', ...table, '- Fix: b')).toEqual(['Status', 'Round'])
})

test('countsOf names the rating that a finding lacks though its summary ends in an anchor', () => {
  const crash = '### A1. Crash at f.py:5\n- Status: open'
  for (const [fields, lack] of [
    ['- Category: docs\n- Severity: none', 'Severity'],
    ['- Category: docs',                   'Severity'],
    ['- Severity: minor',                  'Category'],
  ]) {
    expect(countsOf(file(`${crash}\n${fields}`)).uncounted).toEqual([`A1 has no \`- ${lack}:\` field of the list`])
  }
  // One with neither field reads as a comment, in a CRLF file too
  const comment = file('### A1. f.py:5\n- Status: open\n\nMove it down')
  for (const text of [comment, comment.replaceAll('\n', '\r\n')]) expect(countsOf(text).uncounted).toEqual([])
})

test('countsOf reads a status below each outcome field', () => {
  for (const label of ['Declined', 'Disputed', 'Accepted', 'Progress', 'Fix']) {
    expect(statusesOf('A1. A summary', `- ${label}: No`, '- Status: declined')).toEqual({ declined: { A: 1 } })
  }
})

test('countsOf and newFindingsOf read no rating quoted in a finding\'s details', () => {
  const details = '- Details: It says\n\n- Category: security\n- Severity: critical'
  const counts = countsOf(file(`### A1. Quoted\n- Status: open\n${details}`))
  expect([counts.categories, counts.severities]).toEqual([{}, {}])
  // The heading's rating stays the one of a result's finding
  expect(newFindingsOf(result(`### A1. Quoted (docs, minor)\n${details}`), undefined, 'A').found).toEqual({ minor: 1 })
})

test('countsOf reads no status quoted in a finding\'s details', () => {
  for (const above of ['', '- Fix: b\n']) {
    const block = `### A1. Quoted\n- Category: docs\n- Severity: minor\n- Details: It says\n\n${above}- Status: open`
    const lack = 'has no `- Status:` field under the heading'
    expect(countsOf(file(block)).uncounted).toEqual([`A1 ${lack}`])
    // Nor in those of one with no letter in its ID
    expect(countsOf(file(block.replace('A1', '1'))).uncounted).toEqual(expect.arrayContaining([`1 ${lack}`]))
  }
})

test('countsOf names the first three findings of a lack and how many more have it', () => {
  const ids = ['A1', 'A2', 'A3', 'A4', 'A5']
  const counts = countsOf(file(...ids.map(id => `### ${id}. No status\n- Category: docs\n- Severity: minor`)))
  expect(counts.uncounted).toEqual(['A1, A2, A3 and 2 more have no `- Status:` field under the heading'])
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
  expect(counts.uncounted).toEqual(['A9 has the heading in a code fence'])
})

test("countsOf takes a finding's heading only with a space after its number's period, and names one with none", () => {
  const unspaced = finding('A2', 'open', 'docs', 'minor').replace('### A2. ', '### A2.')
  const counts = countsOf(file(finding('A1', 'open', 'docs', 'minor'), unspaced))
  expect(counts.statuses).toEqual({ open: { A: 1 } })
  expect(counts.uncounted).toEqual([])
  const heading = unspaced.split('\n')[0]
  expect(counts.unnamed).toBe(`\`${heading}\` names no finding, so set-fields edits nothing in the review file`)
})

test('countsOf reads a CRLF file as the findings and set-fields scripts do, its fences included', () => {
  const quoting = `${finding('A1', 'open', 'docs', 'minor')}\n\n\`\`\`\n### A9. Only quoted\n\`\`\``
  const counts = countsOf(file(quoting, finding('A2', 'fixed', 'docs', 'minor')).replaceAll('\n', '\r\n'))
  expect(counts.statuses).toEqual({ open: { A: 1 }, fixed: { A: 1 } })
  expect(counts.uncounted).toEqual(['A9 has the heading in a code fence'])
})

test('countsOf starts a finding only at a line that a `\\n` begins, not after a lone `\\r`', () => {
  const lone = `${finding('A1', 'open', 'docs', 'minor')}\r### A3.No space\r### B9. After a lone return`
  const counts = countsOf(file(lone))
  expect(counts.statuses).toEqual({ open: { A: 1 } })
  expect([counts.uncounted, counts.unnamed]).toEqual([[], undefined])
})

test('countsOf reads a field only at a line that a `\\n` begins, not after a lone `\\r` or a separator', () => {
  for (const separator of ['\r', '\u2028', '\u2029']) {
    // A1's Details line quotes a category and a severity, and A2's a status, after the separator
    const quoting = [
      '### A1. A summary',
      '- Status: open',
      `- Details: see${separator}- Category: correctness${separator}- Severity: major`,
      '- Category: docs',
      '- Severity: minor',
    ].join('\n')
    const quoted = ['### A2. Another', '- Category: docs', '- Severity: minor']
    quoted.push(`- Details: see${separator}- Status: fixed`)
    const counts = countsOf(file(quoting, quoted.join('\n')))
    expect([counts.statuses, counts.categories, counts.severities]).toEqual([
      { open: { A: 1 } },
      { docs: { A: 1 } },
      { minor: { A: 1 } },
    ])
    expect(counts.uncounted).toEqual(['A2 has no `- Status:` field under the heading'])
  }
})

test('countsOf takes a category or a severity only on a line that a `\\n` ends, not a lone `\\r` or a separator', () => {
  for (const separator of ['\r', '\u2028', '\u2029']) {
    const fields = finding('A1', 'open', 'docs', 'minor')
      .replace('- Category: docs', `- Category: docs${separator}more`)
      .replace('- Severity: minor', `- Severity: minor${separator}more`)
    const counts = countsOf(file(fields))
    expect([counts.statuses, counts.categories, counts.severities]).toEqual([{ open: { A: 1 } }, {}, {}])
  }
})

test('countsOf reads a status up to the `\\n` that ends its line, as set-fields does, past a lone `\\r` or a separator', () => {
  for (const [separator, shown] of [['\r', '\\r'], ['\u2028', '\\u2028'], ['\u2029', '\\u2029']]) {
    const joined = finding('A1', 'open', 'docs', 'minor').replace('- Status: open', `- Status: open${separator}fixed`)
    const counts = countsOf(file(joined))
    expect(counts.statuses).toEqual({})
    expect(counts.uncounted).toEqual([`A1 has the status "open${shown}fixed"`])
  }
})

test('countsOf names a heading with no space after its period by its text, though a counted finding has its ID', () => {
  const typo = '### A1.Typo of a second heading\n- Status: open'
  const counts = countsOf(file(finding('A1', 'open', 'docs', 'minor'), typo))
  expect(counts.uncounted).toEqual([])
  expect(counts.unnamed).toBe(
    '`### A1.Typo of a second heading` names no finding, so set-fields edits nothing in the review file',
  )
})

test('countsOf takes spaces and tabs alone for the indent of a fence, as the scripts do', () => {
  // A line that a byte order mark begins opens no fence, so the fence after it never closes
  const fence = '```'
  const [a1, a9] = [finding('A1', 'open', 'docs', 'minor'), finding('A9', 'open', 'docs', 'minor')]
  const counts = countsOf(file(a1, `\uFEFF${fence}`, a9, fence))
  expect(counts.statuses).toEqual({ open: { A: 2 } })
  expect(counts.uncounted).toEqual([])
})

test('countsOf names every level-3 heading outside fenced code that set-fields takes for no finding', () => {
  for (const end of ['\n', '\r\n']) {
    const headings = [
      finding('A1', 'open', 'docs', 'minor'),
      '### Notes',
      // A heading that holds the ID of a counted finding
      '### A1 Missing period',
      '### A3.',
      '### 12.x',
      // A finding for set-fields alone, with no letter in its ID, and headings of other levels
      '### 12. Numbered',
      '#### Deeper',
      '```\n### Quoted notes\n```',
      // Headings named already
      '### Notes',
      '### 12. Numbered again',
      finding('B2', 'open', 'docs', 'minor'),
    ]
    const counts = countsOf(file(...headings).replaceAll('\n', end))
    expect(counts.statuses).toEqual({ open: { A: 1, B: 1 } })
    // A heading that names no finding is named apart, by its text:
    // one with no ID leaves no finding out, and one whose ID is written wrong leaves its own out,
    // which its text shows.
    // One that names a finding with no letter in its ID leaves it out of the counts
    expect(counts.uncounted).toEqual(['12 has no letter in the ID', '12 has no `- Status:` field under the heading'])
    expect(counts.unnamed).toBe(
      '`### Notes`, `### A1 Missing period`, `### A3.` and 1 more name no finding, ' +
        'so set-fields edits nothing in the review file',
    )
  }
})

test("countsOf ends a fence only at a mark with spaces, tabs or a `\\r` alone after it, as the scripts do", () => {
  for (const other of ['\x1c', '\x85', '\u00A0', '\uFEFF']) {
    // The fence in A1's Details goes on past a mark with another blank after it, to the bare mark
    const quoting = `${finding('A1', 'open', 'docs', 'minor')}\n\n\`\`\`\n\`\`\`${other}\n### A9. Quoted\n\`\`\``
    const counts = countsOf(file(quoting, finding('B2', 'open', 'docs', 'minor')))
    expect(counts.statuses).toEqual({ open: { A: 1, B: 1 } })
    expect(counts.uncounted).toEqual(['A9 has the heading in a code fence'])
  }
  for (const blank of [' ', '\t', '\r']) {
    const quoting = `${finding('A1', 'open', 'docs', 'minor')}\n\n\`\`\`\n### A9. Quoted\n\`\`\`${blank}`
    const counts = countsOf(file(quoting, finding('B2', 'open', 'docs', 'minor')))
    expect(counts.statuses).toEqual({ open: { A: 1, B: 1 } })
    expect(counts.uncounted).toEqual(['A9 has the heading in a code fence'])
  }
})

// A finding whose Fix holds an indented fence, which a line of its own ends where it is not blank,
// as one at a smaller indent,
// so that a bare fence then opens a fence that quotes the heading of A9 after it
const indentedBefore = (line: string) =>
  [finding('A1', 'open', 'docs', 'minor'), '- Fix: Write it as', '  ```', '  code', line]
    .concat('```', '### A9. Quoted', '```')
    .join('\n')

test('countsOf takes spaces, tabs and a `\\r` alone for blanks where an indented fence ends, as the scripts do', () => {
  for (const other of ['\x1c', '\x85', '\u00A0', '\uFEFF']) {
    const counts = countsOf(file(indentedBefore(other), finding('B2', 'open', 'docs', 'minor')))
    expect(counts.statuses).toEqual({ open: { A: 1, B: 1 } })
    expect(counts.uncounted).toEqual(['A9 has the heading in a code fence'])
  }
})

test("countsOf takes spaces and tabs alone for a line's indent where an indented fence ends, as the scripts do", () => {
  for (const other of ['\x1c', '\u00A0', '\uFEFF']) {
    const counts = countsOf(file(indentedBefore(`${other}${other}y`), finding('B2', 'open', 'docs', 'minor')))
    expect(counts.statuses).toEqual({ open: { A: 1, B: 1 } })
    expect(counts.uncounted).toEqual(['A9 has the heading in a code fence'])
  }
})

test('countsOf names the status a finding with no letter in its ID lacks, as set-fields refuses every edit for it', () => {
  for (const [fields, lacks] of [
    ['Some text', ['12 has no letter in the ID', '12 has no `- Status:` field under the heading']],
    ['- Status: maybe', ['12 has no letter in the ID', '12 has the status "maybe"']],
    ['- Status: open', ['12 has no letter in the ID']],
  ] as const) {
    const numbered = `### 12. Numbered\n${fields}`
    const findings = [finding('A1', 'open', 'docs', 'minor'), numbered, finding('B2', 'open', 'docs', 'minor')]
    const counts = countsOf(file(...findings))
    expect(counts.statuses).toEqual({ open: { A: 1, B: 1 } })
    expect(counts.uncounted).toEqual(lacks)
  }
})

test('countsOf names the lack of any heading of an ID given twice, and an ID once for a lack', () => {
  for (const id of ['12', 'A5']) {
    const counts = countsOf(file(`### ${id}. First\n- Status: open`, `### ${id}. Second`, `### ${id}. Third`))
    expect(counts.uncounted.filter(lack => lack.includes('Status'))).toEqual([
      `${id} has no \`- Status:\` field under the heading`,
    ])
    expect(counts.uncounted.filter(lack => lack.includes(`${id}, ${id}`))).toEqual([])
  }
})

test('countsOf names an odd status in quotes with what does not show escaped, as set-fields, and an empty one as such', () => {
  for (const [status, lack] of [
    ['', 'an empty `- Status:` field'],
    [' \t', 'an empty `- Status:` field'],
    [' may be', 'the status "may be"'],
    [" don't", `the status "don't"`],
    [' "don\'t"', `the status "\\"don't\\""`],
    [' a\\b\tc\rd', 'the status "a\\\\b\\tc\\rd"'],
    [' \u00e9\u200b\u{1F600}\x7f', 'the status "\\u00e9\\u200b\\ud83d\\ude00\\u007f"'],
    [' \u00a0', 'the status "\\u00a0"'],
    // A name that every object has is no status of the list
    [' constructor', 'the status "constructor"'],
  ] as const) {
    const odd = finding('A1', 'open', 'docs', 'minor').replace('- Status: open', `- Status:${status}`)
    expect(countsOf(file(odd)).uncounted).toEqual([`A1 has ${lack}`])
  }
})

test('countsOf takes spaces, tabs and `\\r` alone for blanks at the ends of a category and a severity, as of a status', () => {
  for (const blank of ['', '\t', '  ', '\r']) {
    const rated = finding('A1', 'open', 'docs', 'minor').replaceAll(/^- (\w+): /gm, `- $1:${blank}`)
    const counts = countsOf(file(rated))
    expect(counts.uncounted).toEqual([])
    expect([counts.severities, counts.categories]).toEqual([{ minor: { A: 1 } }, { docs: { A: 1 } }])
  }
  for (const [end, isBlank] of [[' \t\r', true], ['\u00A0', false], ['\uFEFF', false]] as const) {
    for (const ends of [`$1$2${end}`, `$1${end}$2`]) {
      const rated = finding('A1', 'open', 'docs', 'minor').replaceAll(/^(- (?:Category|Severity): )(.*)/gm, ends)
      expect(countsOf(file(rated)).uncounted).toEqual(
        isBlank ? [] : ['A1 has no `- Severity:` field of the list', 'A1 has no `- Category:` field of the list'],
      )
    }
  }
})

test('countsOf takes a line of spaces, tabs or a `\\r` for a blank in an indented fence, as the scripts do', () => {
  // So the indented fence goes on past it to the bare mark, which closes it,
  // and A9's heading counts
  const lf = file(indentedBefore(''), finding('B2', 'open', 'docs', 'minor'))
  const counts = countsOf(lf)
  expect(counts.uncounted).not.toContain('A9 has the heading in a code fence')
  for (const blank of [' ', '\t']) {
    expect(countsOf(file(indentedBefore(blank), finding('B2', 'open', 'docs', 'minor')))).toEqual(counts)
  }
  expect(countsOf(lf.replaceAll('\n', '\r\n'))).toEqual(counts)
})

test('countsOf takes a heading indented in a field for no heading at all', () => {
  const quoting = finding('A1', 'fixed', 'docs', 'minor', '- Fix: Write it as\n  ### A9. Only quoted\n  ### Notes')
  const counts = countsOf(file(quoting))
  expect([counts.uncounted, counts.unnamed]).toEqual([[], undefined])
})

test('countsOf names whole a heading whose ID has a small letter or no number, or that holds a separator', () => {
  for (const heading of ['### a3. Small', '### A. No number', '### Notes\u2028and more']) {
    const { unnamed } = countsOf(file(finding('A1', 'open', 'docs', 'minor'), heading))
    expect(unnamed).toBe(`\`${heading}\` names no finding, so set-fields edits nothing in the review file`)
  }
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

test('assessedIn keeps the counts when the unrated findings it names are fewer than those counted', () => {
  // A stats file, as edited by hand, names two unrated findings but counts three
  const counts = { minor: 1, unrated: 3 }
  expect(assessedIn(counts, ['A7', 'A8'], { A7: 'major', A8: 'minor' })).toEqual(counts)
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

test('countsOf reads a `- Severity:` field with a comma tail up to its `\\n`, past a lone `\\r` or a separator', () => {
  for (const tail of ['\r- Round: 1', '\u2028more']) {
    const severity = `- Severity: minor, a call${tail}`
    const rated = finding('A1', 'open', 'docs', 'minor').replace('- Severity: minor', severity)
    expect(countsOf(file(rated)).severities).toEqual({ minor: { A: 1 } })
  }
})

test('lacksNotice names what the review file leaves out and asks for the fix', () => {
  expect(lacksNotice(['A1 has status pending', 'B2 has no `- Severity:` field of the list'])).toBe(
    "The review file leaves findings out of the Autoreview Findings pane's counts: " +
      'A1 has status pending; B2 has no `- Severity:` field of the list. ' +
      'Fix the review file per the review-file skill.',
  )
})

test('countsOf names the first three headings that name no finding and how many more there are', () => {
  const headings = ['### Notes', '### Ideas', '### Links', '### Later', '### Done']
  const counts = countsOf(file(...headings, finding('A1', 'open', 'docs', 'minor')))
  expect(counts.unnamed).toBe(
    '`### Notes`, `### Ideas`, `### Links` and 2 more name no finding, so set-fields edits nothing in the review file',
  )
})

test('lacksNotice names the headings that name no finding apart from what the file leaves out', () => {
  const unnamed = countsOf(file('### Notes', '### More notes', finding('A1', 'open', 'docs', 'minor'))).unnamed
  const said = '`### Notes`, `### More notes` name no finding, so set-fields edits nothing in the review file. '
  expect(lacksNotice([], unnamed)).toBe(`${said}Fix the review file per the review-file skill.`)
  expect(lacksNotice(['A1 has status pending'], unnamed)).toBe(
    "The review file leaves findings out of the Autoreview Findings pane's counts: A1 has status pending. " +
      `${said}Fix the review file per the review-file skill.`,
  )
})

test('countsOf reads a status as all that follows the colon, with spaces, tabs and `\\r` alone off its ends, as set-fields', () => {
  for (const [line, status] of [
    ['- Status:open', 'open'],
    ['- Status: \topen \t', 'open'],
    ['- Status:\ropen\r', 'open'],
    ['- Status: open\x85', 'open\\u0085'],
    ['- Status: open\x1c', 'open\\u001c'],
    ['- Status: open\u00A0', 'open\\u00a0'],
    ['- Status: open\uFEFF', 'open\\ufeff'],
    ['- Status: \uFEFFopen', '\\ufeffopen'],
    ['- Status: \u00A0open', '\\u00a0open'],
  ] as const) {
    const counts = countsOf(file(finding('A1', 'open', 'docs', 'minor').replace('- Status: open', line)))
    expect(counts.uncounted).toEqual(status === 'open' ? [] : [`A1 has the status "${status}"`])
  }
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

test('countsOf takes an anchor whose path has spaces for a comment in any file', () => {
  for (const heading of ['docs/Some Page.md:3', '`docs/Some Page.md:3`']) {
    const comment = `### A1. ${heading}\n- Status: open\n\nThis page is out of date.`
    for (const status of ['open', 'posted', 'fixed', 'declined']) {
      expect(countsOf(`# Review\n\n${comment.replace('open', status)}\n`).uncounted).toEqual([])
    }
  }
  // As is a posted finding with a summary, and no other
  const summed = '### A1. One\n- Status: open\n'
  expect(countsOf(`# Review\n\n${summed.replace('open', 'posted')}`).uncounted).toEqual([])
  expect(countsOf(`# Review\n\n${summed}`).uncounted).toHaveLength(2)
})

test('countsOf gives the same key for the same lacks and headings in another order', () => {
  const blocks = ['### A1. One\n- Status: open', '### G2. Two\n- Status: odd', '### B3. Three\n- Status: open', '### Notes', '### Ideas']
  const keyOf = (all: string[]) => countsOf(`# Review\n\n${all.join('\n\n')}\n`).lacksKey
  expect(keyOf(blocks)).toMatch('G2')
  expect(keyOf([...blocks].reverse())).toBe(keyOf(blocks))
  expect(keyOf(blocks.slice(1))).not.toBe(keyOf(blocks))
})

test('countsOf tells a review of comments for an MR by its header alone', () => {
  const human = 'Each open finding is one comment to paste on its\nanchor line.'
  const finding = `### A1. One\n- Status: open\n- Details: ${human}`
  expect(countsOf(`# Review\n\n${human}\n\n${finding}\n`).isHumanReview).toBe(true)
  expect(countsOf(`# Review\n\n${finding}\n`).isHumanReview).toBeUndefined()
  // Also before its first finding
  expect(countsOf(`# Review\n\n${human}\n`).isHumanReview).toBe(true)
})
