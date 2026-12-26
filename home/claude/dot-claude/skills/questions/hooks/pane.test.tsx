import { expect, mock, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  blocksOf,
  lengthOf,
  mergedOf,
  piecesOf,
  promptOf,
  questionsOf,
  restoredOf,
  rewoundOf,
  timeOf,
} from './register'

type Engine = Parameters<TestBody>[0]

// Draw the terminal's band above the prompt, which tells the plugin the renderer
async function drawBand($: Engine, isFullscreen: boolean): Promise<void> {
  const band = await $.ui.mount({
    plugin: 'questions',
    surface: 'terminal',
    component: 'AbovePrompt',
    props: {
      hasSurvey: false,
      isCollapsed: false,
      isWorking: false,
      maxRows: 10,
      bodyColumns: 200,
      scroll: { offset: 0, bodyRows: 10 },
      view: {},
    },
    viewport: { columns: 200, rows: 50, isFullscreen },
  })
  await band.unmount()
}

const TOOL = 'mcp__questions__update'
// What a model call costs, as the tests' stand-in for Haiku reports it
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
const PANE = {
  plugin: 'questions',
  component: 'Pane',
  requestId: 'questions',
  props: {
    title: "Claude's Qs",
    isFocused: true,
    bodyColumns: 60,
    placement: 'dock',
    scroll: { offset: 0, bodyRows: 40 },
    view: {},
  },
} as const

const QUESTIONS = [
  {
    id: 'Q1',
    question: 'Which renderer?',
    about: 'The pane docks beside the transcript.',
    options: [{ label: 'Fullscreen (Recommended)', description: 'Docks the pane' }, { label: 'Classic' }],
  },
  {
    id: 'Q2',
    question: 'Which extras?',
    options: [{ label: 'Hotkeys' }, { label: 'Chips' }, { label: 'Colors' }],
    multiSelect: true,
  },
  { id: 'Q3', question: 'What should the title say?', options: [] },
]

// Wait for a pane to draw the text given, as work after a hook goes on in the background
async function settled(ui: { find: (query: { type: 'Text'; text: string }) => Promise<unknown> }, text: string) {
  for (let tries = 0; tries < 100; tries++) if ((await ui.find({ type: 'Text', text })) !== undefined) return
  throw new Error(`The pane never drew: ${text}`)
}

// The time the tests' clock reads, in local time, unless a test mocks the clock
const NOW = new Date(2026, 11, 21, 14, 5).getTime()

// Stand in for the engine:
// keep the open panes and the prompts submitted, which enter at once unless the test holds them,
// tell each open of a pane, and answer `clock.now` with `NOW` or the time `setNow` sets,
// unless the test mocks the clock
function engine(on: On, isClocked = true) {
  let now = NOW
  if (isClocked) on('clock.now', () => ({ value: now }))
  const panes = new Map<string, string>()
  const prompts: string[] = []
  // What each prompt carried beside its text for the model
  const notes: (readonly string[] | undefined)[] = []
  // The pane shown, the one opened last
  let shown = ''
  // How many listings of the panes still report the pane shown before a raise, and that pane
  let lag = 0
  let lagging = 0
  let before = ''
  let opened = () => {}
  let held: Promise<string | undefined> | undefined
  let turns = 0
  let isPlaced = true
  // The panes placed otherwise than the rest, by ID
  const placedById = new Map<string, boolean>()
  const isPlacedOf = (id: string) => placedById.get(id) ?? isPlaced
  let status = 'busy'
  on('session.turns', () => ({ value: turns }))
  on('session.info', () => ({ value: { state: { status } } }) as never)
  on('tool.register', (_, e) => ({ value: { tool: `mcp__questions__${e.name}` } }))
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  on('ui.open', (_, e) => {
    if (e.focus === true && lag > 0) [lagging, before] = [lag, shown]
    if (!panes.has(e.id) || e.focus === true) shown = e.id
    panes.set(e.id, e.title ?? e.id)
    opened()
    const is = isPlacedOf(e.id)
    return { value: (is ? { isPlaced: is } : { isPlaced: is, reason: 'too narrow' }) as never }
  })
  on('ui.close', (_, e) => {
    panes.delete(e.id)
    return { value: undefined }
  })
  on('ui.panes', () => {
    const front = lagging > 0 ? before : shown
    if (lagging > 0) lagging--
    return {
      value: [...panes].map(([id, title]) => ({
        id,
        title,
        isShown: isPlacedOf(id) && id === front,
        isFocused: false,
        isPlaced: isPlacedOf(id),
      })),
    }
  })
  on('ui.toast', () => ({ value: undefined }))
  on('prompt.submit', async (_, e) => {
    prompts.push(e.text)
    notes.push(e.context)
    const drop = await held
    return drop === undefined ? { text: e.text } : { drop }
  })
  return {
    panes,
    prompts,
    notes,
    // Set the time the clock reads
    setNow: (at: number) => (now = at),
    // Hold the next prompts until the answer given, a drop's reason or undefined to enter
    hold: () => {
      let release: (drop: string | undefined) => void = () => {}
      held = new Promise(resolve => (release = resolve))
      return release
    },
    nextOpen: () => new Promise<void>(resolve => (opened = resolve)),
    // Set how many prompts the user has sent this session
    setTurns: (count: number) => (turns = count),
    // Set whether a surface draws the panes, or the pane of an ID, as one too narrow does not
    setPlaced: (is: boolean, id?: string) => (id === undefined ? (isPlaced = is) : placedById.set(id, is)),
    // Set whether the session is idle or runs a turn
    setIdle: (is: boolean) => (status = is ? 'idle' : 'busy'),
    // Set how many listings of the panes report each raise late
    setLag: (count: number) => (lag = count),
  }
}

test("the questions passed open the pane, and a question's Send sends its answer alone", async ($, on) => {
  const { panes, prompts } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (3)")

  for (const surface of ['terminal', 'desktop'] as const) {
    const ui = await $.ui.mount({ ...PANE, surface })
    expect((await ui.find({ type: 'Button', key: 'Q1:option:Fullscreen (Recommended)' }))?.text).toBe(
      '( ) Fullscreen (Recommended)',
    )
    expect((await ui.find({ type: 'Button', key: 'Q2:option:Hotkeys' }))?.text).toBe('[ ] Hotkeys')
    // What an open question is about is drawn in Markdown, in normal text, not dim
    const about = await ui.find({ type: 'Markdown', text: 'The pane docks beside the transcript.' })
    expect(about?.text).toBe('The pane docks beside the transcript.')
    expect(about?.props.dimColor).toBeFalsy()
    // All shows only for a question that takes several answers
    expect(await ui.find({ type: 'Button', key: 'Q1:all' })).toBeUndefined()
    expect(await ui.find({ type: 'Button', key: 'Q3:all' })).toBeUndefined()
    await ui.unmount()
  }

  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // A pick of a question that takes one answer replaces the one before
  await ui.press({ key: 'Q1:option:Classic' })
  await ui.press({ key: 'Q1:option:Fullscreen (Recommended)' })
  // A question that takes several keeps each pick, in the options' order
  await ui.press({ key: 'Q2:option:Colors' })
  await ui.press({ key: 'Q2:option:Hotkeys' })
  expect((await ui.find({ type: 'Button', key: 'Q1:option:Classic' }))?.text).toBe('( ) Classic')
  expect((await ui.find({ type: 'Button', key: 'Q2:option:Colors' }))?.text).toBe('[✔] Colors')
  expect((await ui.find({ type: 'Button', key: 'Q2:send' }))?.text).toBe('Send Q2')

  await ui.press({ key: 'Q2:send' })
  expect(prompts).toEqual(['Q2 (Which extras?): Hotkeys, Colors'])
  // The question sent stays as answered, with its answer, and those not sent keep their picks
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  expect(await ui.find({ type: 'Button', key: 'Q2:option:Colors' })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.text).toBe('✔ Hotkeys, Colors')
  // A question answered is drawn dim, its answer too, and an open one in normal weight
  expect((await ui.find({ type: 'Text', text: /Which extras/ }))?.props.dimColor).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.props.dimColor).toBe(true)
  const renderer = await ui.find({ type: 'Text', text: /^Q1 Which renderer/ })
  expect([renderer?.text, renderer?.props.bold, renderer?.props.dimColor]).toEqual([
    'Q1 Which renderer?',
    undefined,
    false,
  ])
  // Neither an open question's number nor an answer's check mark has a color of its own
  expect(await ui.find({ type: 'Text', text: /^Q1$/ })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /^✔$/ })).toBeUndefined()
  // A question's text is drawn in italic, as a quote, whether open or answered
  expect((await ui.find({ type: 'Text', text: /^Which extras\?$/ }))?.props.italic).toBe(true)
  expect((await ui.find({ type: 'Text', text: /^Which renderer\?$/ }))?.props.italic).toBe(true)
  expect((await ui.find({ type: 'Button', key: 'Q1:option:Fullscreen (Recommended)' }))?.text).toBe(
    '(•) Fullscreen (Recommended)',
  )

  await ui.press({ key: 'Q1:send' })
  expect(prompts.at(-1)).toBe('Q1 (Which renderer?): Fullscreen (Recommended)')
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  // The newest question comes first
  const questions = await ui.findAll({ type: 'Text', text: /^Q\d / })
  expect(questions.map(one => one.text.slice(0, 2))).toEqual(['Q3', 'Q2', 'Q1'])
  await ui.unmount()
})

test('All picks every option, a typed answer stands in for a pick, and Enter in a field sends', async ($, on) => {
  const { panes, prompts } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  await ui.press({ key: 'Q2:all' })
  expect((await ui.find({ type: 'Button', key: 'Q2:all' }))?.text).toBe('[✔] All')
  await ui.press({ key: 'Q2:all' })
  expect((await ui.find({ type: 'Button', key: 'Q2:option:Chips' }))?.text).toBe('[ ] Chips')
  await ui.press({ key: 'Q2:option:Chips' })

  await ui.press({ key: 'Q1:option:Classic' })
  await ui.input({ key: 'Q1:typed:0', text: 'Both', kind: 'change' })
  expect((await ui.find({ type: 'Button', key: 'Q1:option:Classic' }))?.text).toBe('( ) Classic')
  await ui.press({ key: 'Q1:send' })
  await ui.press({ key: 'Q2:send' })
  // A question with no options takes its answer in its field, and Enter there sends it
  await ui.input({ key: 'Q3:typed:0', text: 'Questions' })
  expect(prompts).toEqual([
    'Q1 (Which renderer?): Both',
    'Q2 (Which extras?): Chips',
    'Q3 (What should the title say?): Questions',
  ])
  // Every question stays as answered
  expect(panes.get('questions')).toBe("Claude's Qs")
  const answers = await ui.findAll({ type: 'Text', text: /^✔ / })
  expect(answers.map(one => one.text)).toEqual(['✔ Questions', '✔ Chips', '✔ Both'])
  await ui.unmount()
})

test('a press shows the question answered before the prompt enters, and a refused prompt reopens it', async ($, on) => {
  const { panes, prompts, hold, nextOpen } = engine(on)
  let kept: Record<string, unknown>[] = []
  on('state.set', { plugin: 'questions', key: 'questions' }, (_, e, next) => {
    kept = (e.value as { value: Record<string, unknown>[] }).value
    return next(e)
  })
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })

  // A prompt that enters a running turn only at its next step
  await ui.press({ key: 'Q1:option:Classic' })
  let enter = hold()
  let retitled = nextOpen()
  const pressed = ui.press({ key: 'Q1:send' })
  await retitled
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.text).toBe('✔ Classic')
  enter(undefined)
  await pressed
  expect(prompts).toEqual(['Q1 (Which renderer?): Classic'])

  await ui.press({ key: 'Q2:option:Chips' })
  enter = hold()
  retitled = nextOpen()
  const refused = ui.press({ key: 'Q2:send' })
  await retitled
  expect(kept.find(one => one.id === 'Q2')?.isSent).toBe(true)
  enter('the session is stopping')
  await refused
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  expect((await ui.find({ type: 'Button', key: 'Q2:option:Chips' }))?.text).toBe('[✔] Chips')
  // It reopens as it stood before the answer, so a rewind past none of it marks none
  expect(kept.find(one => one.id === 'Q2')).toEqual({ ...QUESTIONS[1], askedAt: NOW })
  await ui.unmount()
})

test('Send with nothing picked sends nothing', async ($, on) => {
  const { prompts } = engine(on)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q1:send' })
  expect(prompts).toEqual([])
  await ui.unmount()
})

test('two presses of Send at once send the answer once', async ($, on) => {
  const { prompts } = engine(on)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q1:option:Classic' })
  await Promise.all([ui.press({ key: 'Q1:send' }), ui.press({ key: 'Q1:send' })])
  expect(prompts).toEqual(['Q1 (Which renderer?): Classic'])
  await ui.unmount()
})

test("the user's questions show in a pane of their own, with Claude's answers", async ($, on) => {
  const { panes } = engine(on, false)
  const clock = mock.clock(on, { now: NOW })
  on('turn.start', () => ({ turnId: 'u1' }))
  on('turn.complete', () => ({ text: '' }))
  const blits: string[] = []
  on('ui.blit', (_, e) => {
    blits.push(e.key)
    return { value: {} }
  })
  await drawBand($, true)
  const mine = { id: 'Q4', question: 'Why fullscreen?', about: 'The panes need it.', options: [], isUsers: true }
  const ran = await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [QUESTIONS[0], mine] } as never)
  expect(String(ran.result)).toBe(
    "Claude's Qs shows 1 to answer: Q1. User's Qs shows 1 to answer: Q4. A new question takes Q5.",
  )
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  // The tab counts the answers to read, not those Claude owes
  expect(panes.get('questions-users')).toBe("User's Qs")

  // The pane of the questions to answer leaves it out
  const asked = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await asked.find({ type: 'Text', text: /Why fullscreen/ })).toBeUndefined()
  await asked.unmount()

  const users = await $.ui.mount({
    ...PANE,
    requestId: 'questions-users',
    props: { ...PANE.props, title: "User's Qs" },
    surface: 'terminal',
  })
  expect(await users.find({ type: 'Input' })).toBeUndefined()
  // With nothing to read, Read all is checked and dim, and no question has a box
  const boxes = await users.findAll({ type: 'Button' })
  expect(boxes.map(one => [one.text, one.props.dimColor])).toEqual([['[✔] Read all', true]])
  expect(await users.find({ type: 'Text', text: /owes/ })).toBeUndefined()
  expect((await users.find({ type: 'Text', text: /^\[●\]$/ }))?.props.color).toBe('warning')
  // While a turn runs, the mark of an answer Claude owes spins, repainted alone
  await $.turn.start({ text: 'Go on.', turnId: 'u1' } as never)
  expect(await users.find({ type: 'Text', text: /^\[●\]$/ })).toBeUndefined()
  expect(await users.find({ type: 'Raster', key: 'Q4:spin' })).toBeDefined()
  await clock.advance(100)
  expect(blits).toEqual(['Q4:spin'])
  await $.turn.complete({ reason: 'answer', answer: '', durationMs: 1, isAborted: false, turnId: 'u1' } as never)
  expect(await users.find({ type: 'Raster', key: 'Q4:spin' })).toBeUndefined()
  expect((await users.find({ type: 'Text', text: /^\[●\]$/ }))?.props.color).toBe('warning')
  await clock.advance(100)
  expect(blits).toEqual(['Q4:spin'])
  expect((await users.find({ type: 'Text', text: /^Why fullscreen\?$/ }))?.props.italic).toBe(true)
  expect(await users.find({ type: 'Text', text: /^Q4$/ })).toBeUndefined()
  // The question leaves room for its box on its first line
  const open = await users.find({ type: 'Text', text: /^ {4}Q4 Why fullscreen/ })
  expect([open?.text, open?.props.bold]).toEqual(['    Q4 Why fullscreen?', undefined])
  // One whose answer Claude owes is not dim
  expect(open?.props.dimColor).toBe(false)
  // What an open question is about is drawn in Markdown, in normal text, not dim
  const about = async () => users.find({ type: 'Markdown', text: 'The panes need it.' })
  expect((await about())?.text).toBe('The panes need it.')
  expect((await about())?.props.dimColor).toBe(false)

  // Claude's answer shows once passed
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't2',
    questions: [QUESTIONS[0], { ...mine, answer: 'It docks the pane.' }],
  } as never)
  expect(panes.get('questions-users')).toBe("User's Qs (1)")
  const answer = async () => users.find({ type: 'Markdown', text: 'It docks the pane.' })
  const box = async () => users.find({ type: 'Button', key: 'Q4:read' })
  expect((await box())?.text).toBe('[ ]')
  // The question, what it is about and its answer are drawn in normal text while to read,
  // and dim once read
  const heading = async () => users.find({ type: 'Text', text: /^ {4}Q4 Why fullscreen/ })
  expect((await heading())?.text).toBe('    Q4 Why fullscreen?')
  expect((await heading())?.props.dimColor).toBe(false)
  expect((await about())?.props.dimColor).toBe(false)
  expect((await answer())?.props.dimColor).toBe(false)
  await users.press({ key: 'Q4:read' })
  expect((await heading())?.props.dimColor).toBe(true)
  expect((await about())?.props.dimColor).toBe(true)
  expect((await answer())?.props.dimColor).toBe(true)
  expect([(await box())?.text, (await box())?.props.dimColor]).toEqual(['[✔]', true])
  expect((await users.find({ type: 'Text', text: /^Why fullscreen\?$/ }))?.props.italic).toBe(true)
  await users.unmount()
})

test('an answer that changed since the user read it draws what the user read dim, until read', async ($, on) => {
  engine(on)
  const mine = { id: 'Q4', question: 'Why fullscreen?', options: [], isUsers: true }
  const pass = (answer: string, id = 't1') =>
    $.tool.run({ tool: TOOL, tool_use_id: id, questions: [{ ...mine, answer }] } as never)
  const first = 'Use the fullscreen renderer.\n\n- It docks the pane.\n- It draws the tabs.'
  await pass(first)
  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  const markdowns = async () => (await users.findAll({ type: 'Markdown' })).map(one => [one.text, one.props.dimColor])
  // An answer the user has yet to read draws whole, in full color
  expect(await markdowns()).toEqual([[first, false]])
  await users.press({ key: 'Q4:read' })
  // Its blocks that the user read draw dim, and the changed ones in full color
  await pass('Use the fullscreen renderer.\n\n- It docks the pane.\n- It draws the tabs in color.\n\nRestart.', 't2')
  expect(await markdowns()).toEqual([
    ['Use the fullscreen renderer.', true],
    ['- It docks the pane.', true],
    ['- It draws the tabs in color.', false],
    ['Restart.', false],
  ])
  // Changed again before the user reads it, it draws what changed since the answer the user read
  const third = 'Use the fullscreen renderer.\n\n- It docks the pane.\n- It draws the tabs in color.\n\nRestart once.'
  await pass(third, 't3')
  expect(await markdowns()).toEqual([
    ['Use the fullscreen renderer.', true],
    ['- It docks the pane.', true],
    ['- It draws the tabs in color.', false],
    ['Restart once.', false],
  ])
  // Once read, it draws whole and dim
  await users.press({ key: 'Q4:read' })
  expect(await markdowns()).toEqual([[third, true]])
  // A changed table draws the rows the user read dim, with its rules,
  // and the changed ones in full color
  await pass('| Model | Price |\n| --- | --- |\n| Opus | $5 |\n| Haiku | $1 |', 't4')
  await users.press({ key: 'Q4:read' })
  await pass('| Model | Price |\n| --- | --- |\n| Opus | $5 |\n| Haiku | $2 |', 't5')
  const grid = await users.find({ type: 'Text', text: /^┌/ })
  expect(grid?.props.dimColor).toBe(false)
  expect(grid?.text).toContain('│ Haiku │ $2    │')
  const dim = (await users.findAll({ type: 'Text' })).filter(one => one.props.dimColor === true).map(one => one.text)
  const rows = dim.filter(text => text.includes('│'))
  expect(rows.join('')).toContain('│ Opus  │ $5    │')
  expect(rows.join('')).not.toContain('Haiku')
  await users.unmount()
})

test('an answer keeps the one the user read while it is to read', async () => {
  const mine = { id: 'Q4', question: 'Why fullscreen?', options: [], isUsers: true, answer: 'A.' }
  const changed = mergedOf([mine], [{ ...mine, answer: 'B.' }], 0)
  expect(changed[0]).toMatchObject({ answer: 'B.', isUnread: true, readAnswer: 'A.' })
  expect(mergedOf(changed, [{ ...mine, answer: 'C.' }], 0)[0]).toMatchObject({ answer: 'C.', readAnswer: 'A.' })
  // One back to the answer the user read, or a first answer, has nothing to draw as changed
  expect(mergedOf(changed, [mine], 0)[0]?.readAnswer).toBeUndefined()
  expect(mergedOf([], [mine], 0)[0]?.readAnswer).toBeUndefined()
  // A question reworded with the same answer has nothing changed in its answer
  expect(mergedOf([mine], [{ ...mine, question: 'Why?' }], 0)[0]?.readAnswer).toBeUndefined()
  // A read answer kept in the transcript goes with the mark that it is to read
  expect(questionsOf([{ ...changed[0], isUnread: undefined }], true)[0]?.readAnswer).toBeUndefined()
  expect(questionsOf([changed[0]], true)[0]?.readAnswer).toBe('A.')
})

test('Markdown splits into blocks: code whole, headings, list items with the lines under them, paragraphs', async () => {
  const text = 'Intro:\n- a\n  - nested\n- b\n\n```\ncode\n\nmore\n```\n# H\ntext\nlazy'
  expect(blocksOf(text)).toEqual([
    { text: 'Intro:', isApart: false },
    { text: '- a\n  - nested', isApart: false },
    { text: '- b', isApart: false },
    { text: '```\ncode\n\nmore\n```', isApart: true },
    { text: '# H', isApart: false },
    { text: 'text\nlazy', isApart: false },
  ])
  // A paragraph indented under a list item past an empty line stays with it
  expect(blocksOf('- a\n\n  more\n\nnext')).toEqual([
    { text: '- a\n\n  more', isApart: false },
    { text: 'next', isApart: true },
  ])
})

test("Claude's texts draw as Markdown, with a table too wide for the pane wrapped, or else as a list", async ($, on) => {
  engine(on)
  await drawBand($, true)
  const wide = [
    '| Model | Input price | Output price | Best for |',
    '|---|:-:|---|---|',
    '| **Opus** | $5 | $25 | hard reasoning and long agentic work |',
    '| Haiku | $1 | | fast `cheap` tasks |',
  ].join('\n')
  const listed = [
    '- **Opus**',
    '  - Input price: $5',
    '  - Output price: $25',
    '  - Best for: hard reasoning and long agentic work',
    '- Haiku',
    '  - Input price: $1',
    '  - Best for: fast `cheap` tasks',
  ].join('\n')
  // A code span counts by its text as written, a link by its text, as the terminal draws them,
  // and emphasis and strikethrough without their marks, each in a column whose width it sets
  const link = '[Haiku](https://docs.example.com/models/haiku/overview)'
  const rows = [
    '| Opus | $5 | 2 * 3 * 4 |',
    `| ${link} | ~~*$1 or $2*~~ | ` + '`a \\| b` |',
    '| __Sonnet__ | $3* \\| $4 | `__x__ or *y*` |',
  ]
  const narrow = `| Model | Input | Note |\n|---|--:|:-:|\n${rows.join('\n')}`
  const listedNarrow = [
    '- Opus\n  - Input: $5\n  - Note: 2 * 3 * 4',
    `- ${link}\n  - Input: ~~*$1 or $2*~~\n  - Note: ` + '`a \\| b`',
    '- __Sonnet__\n  - Input: $3* \\| $4\n  - Note: `__x__ or *y*`',
  ].join('\n')
  const fenced = '```\n' + wide + '\n```'
  const answer = `Prices:\n\n${wide}\n\nAll per million tokens.\n\n${narrow}`
  const about = `Pick **one**:\n\n${wide}\n\n${fenced}`
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't1',
    questions: [
      { id: 'Q1', question: 'Which model?', about, options: [{ label: 'Opus' }, { label: 'Haiku' }] },
      { id: 'Q2', question: 'What do they cost?', options: [], isUsers: true, answer },
    ],
  } as never)
  const users = { ...PANE, requestId: 'questions-users', props: { ...PANE.props, title: "User's Qs" } }
  const drawn = async (pane: typeof PANE | typeof users, surface: 'terminal' | 'desktop', bodyColumns: number) => {
    const ui = await $.ui.mount({ ...pane, props: { ...pane.props, bodyColumns }, surface })
    const texts = (await ui.findAll({ type: 'Markdown' })).map(one => one.text)
    await ui.unmount()
    return texts
  }
  // The table that the pane's 60 columns cannot hold draws as a grid with its cells wrapped,
  // the narrow and the fenced ones as written
  expect(await drawn(users, 'terminal', 60)).toEqual(['Prices:', `All per million tokens.\n\n${narrow}`])
  expect(await drawn(PANE, 'terminal', 60)).toEqual(['Pick **one**:', fenced])
  // Each column takes its longest word and a share of the room left, by how much more it needs,
  // each line of a cell as many words as fit, centered in its row, in a grid that is not dim
  for (const pane of [users, PANE]) {
    const ui = await $.ui.mount({ ...pane, surface: 'terminal' })
    const wrapped = await ui.find({ type: 'Text', text: /^┌/ })
    expect(wrapped?.props.dimColor).toBe(false)
    expect(wrapped?.text.split('\n')).toEqual([
      '┌───────┬──────────┬───────────┬──────────────────────────┐',
      '│ Model │  Input   │  Output   │         Best for         │',
      '│       │  price   │   price   │                          │',
      '├───────┼──────────┼───────────┼──────────────────────────┤',
      '│ Opus  │    $5    │ $25       │ hard reasoning and long  │',
      '│       │          │           │ agentic work             │',
      '├───────┼──────────┼───────────┼──────────────────────────┤',
      '│ Haiku │    $1    │           │ fast cheap tasks         │',
      '└───────┴──────────┴───────────┴──────────────────────────┘',
    ])
    expect((await ui.find({ type: 'Text', text: /^Opus$/ }))?.props.bold).toBe(true)
    await ui.unmount()
  }
  // Once its longest words leave it too little room, in 37 columns, it draws as a list;
  // the narrow table takes 36 columns, and wraps in fewer, down to the 26 its words take
  expect(await drawn(users, 'terminal', 38)).toEqual(['Prices:', `All per million tokens.\n\n${narrow}`])
  expect(await drawn(users, 'terminal', 37)).toEqual([`Prices:\n\n${listed}\n\nAll per million tokens.\n\n${narrow}`])
  expect(await drawn(PANE, 'terminal', 37)).toEqual([`Pick **one**:\n\n${listed}\n\n${fenced}`])
  expect(await drawn(users, 'terminal', 36)).toEqual([`Prices:\n\n${listed}\n\nAll per million tokens.\n\n${narrow}`])
  expect(await drawn(users, 'terminal', 35)).toEqual([`Prices:\n\n${listed}\n\nAll per million tokens.`])
  expect(await drawn(users, 'terminal', 26)).toEqual([`Prices:\n\n${listed}\n\nAll per million tokens.`])
  // There a cell's lines center in its row's height, and keep their cell's alignment
  const tight = await $.ui.mount({ ...users, props: { ...users.props, bodyColumns: 26 }, surface: 'terminal' })
  expect((await tight.find({ type: 'Text', text: /^┌/ }))?.text.split('\n')).toEqual([
    '┌────────┬───────┬───────┐',
    '│ Model  │ Input │ Note  │',
    '├────────┼───────┼───────┤',
    '│ Opus   │    $5 │ 2 * 3 │',
    '│        │       │  * 4  │',
    '├────────┼───────┼───────┤',
    '│ Haiku  │ $1 or │ a | b │',
    '│        │    $2 │       │',
    '├────────┼───────┼───────┤',
    '│        │ $3* | │ __x__ │',
    '│ Sonnet │    $4 │  or   │',
    '│        │       │  *y*  │',
    '└────────┴───────┴───────┘',
  ])
  await tight.unmount()
  expect(await drawn(users, 'terminal', 25)).toEqual([
    `Prices:\n\n${listed}\n\nAll per million tokens.\n\n${listedNarrow}`,
  ])
  // A pane of 77 columns holds the wide one, and another surface draws it as it draws a reply
  expect(await drawn(users, 'terminal', 77)).toEqual([answer])
  expect(await drawn(PANE, 'terminal', 76)).toEqual(['Pick **one**:', fenced])
  expect(await drawn(users, 'desktop', 60)).toEqual([answer])
  expect(await drawn(PANE, 'desktop', 60)).toEqual([about])

  // Once read, the table that fits draws as a dim grid of text,
  // as the terminal draws a table bright whatever its Markdown's dimness,
  // laid out as the terminal lays out a table, after the rest of the answer, dim
  const read = await $.ui.mount({ ...users, surface: 'terminal' })
  await read.press({ key: 'Q2:read' })
  const markdowns = await read.findAll({ type: 'Markdown' })
  expect(markdowns.map(one => [one.text, one.props.dimColor])).toEqual([
    ['Prices:', true],
    ['All per million tokens.', true],
  ])
  const grid = (await read.findAll({ type: 'Text', text: /^┌/ }))[1]
  expect(grid?.props.dimColor).toBe(true)
  expect(grid?.text.split('\n')).toEqual([
    '┌────────┬──────────┬──────────────┐',
    '│ Model  │  Input   │     Note     │',
    '├────────┼──────────┼──────────────┤',
    '│ Opus   │       $5 │  2 * 3 * 4   │',
    '├────────┼──────────┼──────────────┤',
    '│ Haiku  │ $1 or $2 │    a | b     │',
    '├────────┼──────────┼──────────────┤',
    '│ Sonnet │ $3* | $4 │ __x__ or *y* │',
    '└────────┴──────────┴──────────────┘',
  ])
  // Its cells keep their styles and their links, and a mark with no pair stays as written
  const struck = await read.find({ type: 'Text', text: /^\$1 or \$2$/ })
  expect([struck?.props.strikethrough, struck?.props.italic, struck?.props.bold]).toEqual([true, true, undefined])
  expect((await read.find({ type: 'Text', text: /^Sonnet$/ }))?.props.bold).toBe(true)
  const linked = await read.find({ type: 'Link' })
  expect([linked?.text, linked?.props.href]).toEqual(['Haiku', 'https://docs.example.com/models/haiku/overview'])
  await read.unmount()
  // Another surface draws the read answer as it draws a reply, dim
  const elsewhere = await $.ui.mount({ ...users, surface: 'desktop' })
  const dim = await elsewhere.findAll({ type: 'Markdown' })
  expect(dim.map(one => [one.text, one.props.dimColor])).toEqual([[answer, true]])
  expect(await elsewhere.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
  await elsewhere.unmount()
})

test('a grid counts an emoji or a CJK character as the two columns the terminal draws it in', async ($, on) => {
  engine(on)
  await drawBand($, true)
  const table = [
    '| Feature | Supported by the first tool | Supported by the second tool |',
    '|---|---|---|',
    '| Pipe tables | ✅ yes | ❌ no, only lists of rows |',
    '| 中文 cells | 中文 中文 | 中文字 |',
    '| 東京都庁舎 東京駅 | a | b |',
    '| ⚠️ 「カタカナ」 | 한국어 | ＡＢＣ 𠮷 |',
  ].join('\n')
  const answered = { id: 'Q1', question: 'Q1?', options: [], isUsers: true, answer: table }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [answered] } as never)
  const ui = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  // Each line takes 59 columns, its borders in line with the rules,
  // and a CJK word and cell set their column's width
  expect((await ui.find({ type: 'Text', text: /^┌/ }))?.text.split('\n')).toEqual([
    '┌────────────────┬───────────────────┬────────────────────┐',
    '│    Feature     │ Supported by the  │  Supported by the  │',
    '│                │    first tool     │    second tool     │',
    '├────────────────┼───────────────────┼────────────────────┤',
    '│ Pipe tables    │ ✅ yes            │ ❌ no, only lists  │',
    '│                │                   │ of rows            │',
    '├────────────────┼───────────────────┼────────────────────┤',
    '│ 中文 cells     │ 中文 中文         │ 中文字             │',
    '├────────────────┼───────────────────┼────────────────────┤',
    '│ 東京都庁舎     │ a                 │ b                  │',
    '│ 東京駅         │                   │                    │',
    '├────────────────┼───────────────────┼────────────────────┤',
    '│ ⚠️             │ 한국어            │ ＡＢＣ 𠮷          │',
    '│ 「カタカナ」   │                   │                    │',
    '└────────────────┴───────────────────┴────────────────────┘',
  ])
  await ui.unmount()
})

test('an answer to the user stays unread until its box or Read all is checked, and the tab counts the unread', async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  const mine = (id: string, answer?: string) => ({ id, question: `${id}?`, options: [], isUsers: true, answer })
  const pass = (questions: object[]) => $.tool.run({ tool: TOOL, tool_use_id: 't1', questions } as never)
  const title = () => panes.get('questions-users')
  await pass([mine('Q1', 'One.'), mine('Q2', 'Two.'), mine('Q3', 'Three.'), mine('Q4', ''), mine('Q5')])
  // An empty answer, as of a question no longer to answer, leaves nothing to read
  expect(title()).toBe("User's Qs (3)")

  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  const unchecked = async () =>
    (await users.findAll({ type: 'Button' })).filter(one => one.text.startsWith('[ ]')).map(one => one.key)
  expect(await unchecked()).toEqual(['read', 'Q3:read', 'Q2:read', 'Q1:read'])
  expect((await users.find({ type: 'Text', text: 'Answered' }))?.props.dimColor).toBe(true)
  expect(await users.find({ type: 'Button', key: 'Q4:read' })).toBeUndefined()
  // Each question has its box laid over the start of its line, newest first:
  // a filled circle while Claude owes the answer, and a checked dim one for an empty answer
  const laid = (await users.findAll({ type: 'Box' })).filter(one => one.props.position === 'absolute')
  expect(laid.map(one => one.text)).toEqual(['[●]', '[✔]', '[ ]', '[ ]', '[ ]'])
  expect(laid.every(one => one.props.top === 0 && one.props.left === 0)).toBe(true)
  expect((await users.find({ type: 'Text', text: /^\[✔\]$/ }))?.props.dimColor).toBe(true)
  await users.press({ key: 'Q2:read' })
  expect(title()).toBe("User's Qs (2)")
  expect(await unchecked()).toEqual(['read', 'Q3:read', 'Q1:read'])
  // A checked box takes the mark back
  await users.press({ key: 'Q2:read' })
  expect(title()).toBe("User's Qs (3)")
  await users.press({ key: 'Q2:read' })

  // Read all stays in its place, checked once nothing is left to read, when a press changes nothing
  await users.press({ key: 'Q3:read' })
  expect(await unchecked()).toEqual(['read', 'Q1:read'])
  await users.press({ key: 'Q1:read' })
  await users.press({ key: 'read' })
  expect(title()).toBe("User's Qs")
  expect(await unchecked()).toEqual([])
  expect((await users.find({ type: 'Button', key: 'read' }))?.text).toBe('[✔] Read all')

  // The same answer passed again stays read, and another one is to read again
  await pass([mine('Q1', 'One.'), mine('Q2', 'Two, corrected.'), mine('Q5', 'Five.')])
  expect(title()).toBe("User's Qs (2)")
  expect(await unchecked()).toEqual(['read', 'Q5:read', 'Q2:read'])
  // An unread answer passed again stays unread
  await pass([mine('Q5', 'Five.')])
  expect(title()).toBe("User's Qs (2)")
  await users.press({ key: 'read' })
  expect(title()).toBe("User's Qs")
  expect(await unchecked()).toEqual([])
  await users.unmount()

  // Claude's Qs counts the questions to answer, and its answers are not to read
  await pass([{ ...QUESTIONS[0], id: 'Q6', answer: 'Classic' }])
  expect(panes.get('questions')).toBe("Claude's Qs")
})

test("an answer to read opens User's Qs again, and /questions does not say there is nothing", async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  const mine = { id: 'Q1', question: 'Why?', options: [], isUsers: true }
  const pass = (one: object) => $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [one] } as never)
  await pass(mine)
  panes.delete('questions-users')
  await pass({ ...mine, answer: 'Because.' })
  expect(panes.get('questions-users')).toBe("User's Qs (1)")
  const run = await $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
  expect(run.text).toMatch(/^The panes are open\./)
  // One that Claude owes an answer again does not wait for the user
  panes.delete('questions-users')
  await pass(mine)
  expect(panes.has('questions-users')).toBe(false)
})

test('Read all marks the answers drawn, and an unread answer outlasts the read ones', async ($, on) => {
  const { panes } = engine(on)
  on('session.end', () => ({ sessionId: 's1' }))
  await drawBand($, true)
  const many = (from: number, count: number, extra: object) =>
    Array.from({ length: count }, (_, i) => ({ id: `Q${from + i}`, question: 'Why?', options: [], ...extra }))
  const pass = (questions: object[]) => $.tool.run({ tool: TOOL, tool_use_id: 't1', questions } as never)
  // More answers than the pane draws, but fewer than twice as many
  await pass(many(1, 80, { isUsers: true, answer: 'x'.repeat(600) }))
  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  const unchecked = async () => (await users.findAll({ type: 'Button', text: /^\[ \]$/ })).length
  const drawn = await unchecked()
  expect(drawn).toBeLessThan(80)
  // Those left out come next, still unread
  await users.press({ key: 'read' })
  expect(panes.get('questions-users')).toBe(`User's Qs (${80 - drawn})`)
  expect(await unchecked()).toBe(80 - drawn)
  await users.unmount()

  // The list past its bound drops the read answers before the older unread one
  await $.session.end({ reason: 'clear' } as never)
  await pass([{ id: 'Q1', question: 'Why?', options: [], isUsers: true, answer: 'Because.' }])
  await pass(many(2, 119, { answer: 'x'.repeat(800) }))
  expect(panes.get('questions-users')).toBe("User's Qs (1)")
})

test('a question the user asked draws as the newest once its words or answer change, as by a follow-up', async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  const mine = (id: string, answer?: string, question = `${id}?`) => ({
    id,
    question,
    options: [],
    isUsers: true,
    answer,
  })
  const asked = (id: string, question = `${id}?`) => ({ id, question, options: [{ label: 'Yes' }] })
  const pass = (questions: object[]) => $.tool.run({ tool: TOOL, tool_use_id: 't1', questions } as never)
  await pass([mine('Q1', 'One.'), mine('Q2', 'Two.'), asked('Q3'), asked('Q4')])
  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  const claudes = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const orderOf = async (ui: typeof users) =>
    (await ui.findAll({ type: 'Text', text: /^ *Q\d+ / })).map(one => /Q\d+/.exec(one.text)?.[0])
  expect(await orderOf(users)).toEqual(['Q2', 'Q1'])
  expect(await orderOf(claudes)).toEqual(['Q4', 'Q3'])

  // A follow-up that corrects the first question, merged into it, moves it to the top,
  // with its answer to read
  await users.press({ key: 'read' })
  await pass([mine('Q1', 'One, corrected.', 'Q1, corrected?')])
  expect(await orderOf(users)).toEqual(['Q1', 'Q2'])
  expect(panes.get('questions-users')).toBe("User's Qs (1)")
  // and the one followed up last goes above it, whatever their numbers
  await pass([mine('Q2', 'Two, corrected.', 'Q2, corrected?')])
  expect(await orderOf(users)).toEqual(['Q2', 'Q1'])
  await pass([mine('Q1', 'One, corrected again.', 'Q1, corrected?')])
  expect(await orderOf(users)).toEqual(['Q1', 'Q2'])
  // A question asked after it goes above it
  await pass([mine('Q5', 'Five.')])
  expect(await orderOf(users)).toEqual(['Q5', 'Q1', 'Q2'])
  // One passed again unchanged, or with an empty answer, as one no longer to answer,
  // stays where it is
  await pass([mine('Q1', 'One, corrected again.', 'Q1, corrected?'), mine('Q2', 'Two, corrected.', 'Q2, corrected?')])
  await pass([mine('Q2', '')])
  expect(await orderOf(users)).toEqual(['Q5', 'Q1', 'Q2'])
  // One whose words alone change moves too
  await pass([mine('Q1', 'One, corrected again.', 'Q1, corrected twice?')])
  expect(await orderOf(users)).toEqual(['Q1', 'Q5', 'Q2'])
  // Claude's Qs keeps the order of the numbers
  await pass([asked('Q3', 'Q3, changed?')])
  expect(await orderOf(claudes)).toEqual(['Q4', 'Q3'])
  await users.unmount()
  await claudes.unmount()
})

test('the list past its bound drops the oldest answers by where they stand, not by their numbers', async ($, on) => {
  engine(on)
  await drawBand($, true)
  const mine = (id: string, answer: string) => ({ id, question: `${id}?`, options: [], isUsers: true, answer })
  const pass = (questions: object[]) => $.tool.run({ tool: TOOL, tool_use_id: 't1', questions } as never)
  await pass([mine('Q1', 'Because.'), ...Array.from({ length: 60 }, (_, i) => mine(`Q${i + 2}`, 'x'.repeat(600)))])
  // A follow-up puts the first question past the 61st
  await pass([mine('Q1', 'Because, corrected.')])
  await pass(Array.from({ length: 3 }, (_, i) => mine(`Q${i + 62}`, 'y'.repeat(20_000))))
  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  expect(await users.find({ type: 'Markdown', text: 'Because, corrected.' })).toBeDefined()
  expect(await users.find({ type: 'Text', text: /^\+\d+ more/ })).toBeDefined()
  await users.unmount()
})

test("a rewind past none marks none, whatever order the pane set a question's fields in", () => {
  // Send in the pane sets an answer after the other fields,
  // and a blocked call's question has an order of its own
  const sent = { ...{ id: 'Q1', question: 'Q1?', header: 'H', options: [], askedAt: NOW }, answer: 'A.' }
  const options = [{ label: 'Allow' }]
  const blocked = { header: 'Blocked', id: 'Q0a', question: 'Allow it?', about: 'Why.', call: 'Bash 0f', options }
  const before = [blocked, sent]
  expect(rewoundOf(before, questionsOf(JSON.parse(JSON.stringify(before)), true))).toEqual(before)
})

test('a rewind keeps what the user read and knows of', () => {
  const one = (id: string, extra: object = {}) => ({ id, question: `${id}?`, options: [], isUsers: true, ...extra })
  const unread = { answer: 'A.', isUnread: true }
  const before = [one('Q1', { answer: 'A.' }), one('Q2', unread), one('Q3', unread), one('Q5')]
  const restored = [one('Q1', unread), one('Q2', unread), one('Q3'), one('Q4')]
  expect(rewoundOf(before, restored)).toEqual([
    // Read since
    one('Q1', { answer: 'A.' }),
    one('Q2', unread),
    // Answered since
    one('Q3', { ...unread, isRewound: true }),
    // Held by the list put back alone
    one('Q4'),
    // Asked since
    one('Q5', { isRewound: true }),
  ])
})

test('a list put back keeps where each question draws and when it came, so a rewind past none marks none', () => {
  const before = [
    { id: 'Q1', question: 'Q1?', options: [], isUsers: true, answer: 'A.', place: 2.5, askedAt: NOW },
    { id: 'Q2', question: 'Q2?', options: [], askedAt: NOW },
    { id: 'Q3', question: 'Q3?', options: [], answer: '*A*', isSent: true },
    { id: 'Q3a', question: 'Q3a?', options: [], call: 'Bash 00', quoted: 'Command: ls' },
    { id: 'Q3b', question: 'Q3b?', options: [], call: 'Bash 01', cut: 'Command: echo a…' },
  ]
  const restored = questionsOf(JSON.parse(JSON.stringify(before)), true)
  expect(restored).toEqual(before)
  expect(rewoundOf(before, restored)).toEqual(before)
  // The model passes neither
  expect(questionsOf(before)).toEqual(before.map(({ place, askedAt, isSent, call, quoted, cut, ...one }) => one))
})

test("each question draws the local time the pane first held it, with its day and year once not now's", async ($, on) => {
  engine(on, false)
  const clock = mock.clock(on, { now: NOW })
  on('tool.judge', () => ({ decision: 'deny', reason: 'Unauthorized Access' }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'It lists the files.', usage: USAGE } }))
  await drawBand($, true)
  const claudes = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  // Return a question's heading and the marks at its right end, as the row of the two reads
  const rowOf = async (ui: typeof claudes, id: string) => {
    const heading = (await ui.find({ type: 'Text', text: `${id} ` }))?.text ?? ''
    const rows = (await ui.findAll({ type: 'Box', text: heading })).map(row => row.text)
    const row = rows.filter(text => text !== heading).sort((a, b) => a.length - b.length)[0] ?? ''
    return [heading, row.slice(heading.length)]
  }
  const judge = () => $.tool.judge({ tool: 'Bash', input: { command: 'ls /srv' }, tool_use_id: 't9' } as never)
  const asked = { id: 'Q2', question: 'Why?', options: [], isUsers: true, answer: 'Because.' }
  // A time the model passes is not the pane's
  const question = { ...QUESTIONS[0], askedAt: 0 }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [question, asked] } as never)
  await judge()
  expect(await rowOf(claudes, 'Q1')).toEqual(['Q1 Which renderer?', '14:05'])
  expect(await rowOf(users, 'Q2')).toEqual(['    Q2 Why?', '14:05'])
  expect(await rowOf(claudes, 'Q2a')).toEqual([
    '[Blocked] Q2a Allow the Bash call that auto mode blocked, "ls /srv"?',
    '14:05',
  ])
  // and dim, also beside an open question's heading, which is not
  expect((await claudes.find({ type: 'Text', text: /^14:05$/ }))?.props.dimColor).toBe(true)
  // at least two spaces past the question's lines
  expect((await claudes.find({ type: 'Box', text: /^14:05$/ }))?.props.marginLeft).toBe(2)
  // The next morning a question changed keeps its time, and one asked then takes the time of then
  await clock.advance(new Date(2026, 11, 22, 9, 30).getTime() - NOW)
  const changed = [
    { ...QUESTIONS[0], question: 'Which renderer now?' },
    { ...asked, answer: 'Because, corrected.' },
  ]
  const next = { id: 'Q3', question: 'And then?', options: [], isUsers: true, answer: 'Then.' }
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [...changed, next] } as never)
  // as does a blocked call made again, which joins its question
  await judge()
  expect(await rowOf(claudes, 'Q1')).toEqual(['Q1 Which renderer now?', 'Dec 21 14:05'])
  expect(await rowOf(users, 'Q2')).toEqual(['    Q2 Why?', 'Dec 21 14:05'])
  expect(await rowOf(users, 'Q3')).toEqual(['    Q3 And then?', '09:30'])
  expect((await rowOf(claudes, 'Q2a'))[1]).toBe('Dec 21 14:05')
  // and a year on, each draws its year too
  await clock.advance(new Date(2027, 0, 5, 8, 0).getTime() - new Date(2026, 11, 22, 9, 30).getTime())
  await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: [{ ...next, answer: 'Then, a year on.' }] } as never)
  expect(await rowOf(users, 'Q3')).toEqual(['    Q3 And then?', 'Dec 22 2026 09:30'])
  await claudes.unmount()
  await users.unmount()
})

test("a new question that takes a rewound one's number joins as the newest, and the rewound one stays as it was", () => {
  const at = new Date(2026, 11, 21, 9, 0).getTime()
  const rewound = { options: [], askedAt: at, isRewound: true }
  // A follow-up drew one past the others, and the rewound Q3 drew below Q2, at a place of its own
  const followed = { id: 'Q2', question: 'Why?', options: [], isUsers: true, answer: 'A.', askedAt: at, place: 4.5 }
  const held = [
    followed,
    { id: 'Q3', question: 'Which DB?', ...rewound, place: 2.5 },
    { id: 'Q4', question: 'Which port?', ...rewound },
  ]
  expect(mergedOf(held, [{ id: 'Q3', question: 'Which cache?', options: [] }], NOW)).toEqual([
    followed,
    { id: 'Q3', question: 'Which cache?', options: [], askedAt: NOW, place: 4.75 },
    { id: 'Q4', question: 'Which port?', ...rewound },
    { id: 'Q5', question: 'Which DB?', ...rewound, place: 2.5 },
  ])
})

test("a blocked call's question passed again keeps the plugin's words, taking only its answer", () => {
  const blocked = {
    id: 'Q0a',
    header: 'Blocked',
    question: 'Allow the Bash call that auto mode blocked, "rm -rf /srv/data"?',
    about: 'Why auto mode blocked it: Unauthorized Access',
    options: [{ label: 'Allow' }, { label: "Don't allow" }],
    call: 'Bash 00',
    quoted: 'Command: rm -rf /srv/data',
    askedAt: NOW,
  }
  // The model may name another call, and Allow quotes the one the plugin put to the user
  const passed = {
    id: 'Q0a',
    question: 'Allow the Bash call that auto mode blocked, "ls"?',
    about: 'Command: ls',
    options: [],
  }
  expect(mergedOf([blocked], [passed], NOW + 1)).toEqual([blocked])
  // Passed answered, it drops the call, which the open question alone draws
  const { quoted, ...uncalled } = blocked
  expect(quoted).toBeDefined()
  expect(mergedOf([blocked], [{ ...passed, answer: '' }], NOW + 1)).toEqual([{ ...uncalled, answer: '' }])
  const past = { ...uncalled, options: [{ label: "Don't allow" }] }
  const cut = { ...past, cut: 'Command: rm -rf /srv/data…' }
  expect(mergedOf([cut], [{ ...passed, answer: 'No' }], NOW + 1)).toEqual([{ ...past, answer: 'No' }])
  // One whose answer the user sent stays so while the model passes it with that answer
  const sent = { ...uncalled, answer: "Don't allow", isSent: true }
  expect(mergedOf([sent], [{ ...passed, answer: "Don't allow" }], NOW + 1)).toEqual([sent])
  expect(mergedOf([sent], [{ ...passed, answer: 'No' }], NOW + 1)).toEqual([{ ...uncalled, answer: 'No' }])
  // and one a rewind went back past, which the model knows of again
  const again = { ...passed, question: blocked.question }
  expect(mergedOf([{ ...blocked, isRewound: true }], [again], NOW + 1)).toEqual([blocked])
})

test('a time draws as the hour and minute of local time, after its day and year once not those of now', () => {
  expect(timeOf(new Date(2026, 11, 21, 0, 0).getTime(), new Date(2026, 11, 21, 23, 59).getTime())).toBe('00:00')
  expect(timeOf(new Date(2026, 11, 20, 23, 59).getTime(), new Date(2026, 11, 21, 0, 0).getTime())).toBe('Dec 20 23:59')
  expect(timeOf(new Date(2025, 0, 3, 7, 4).getTime(), new Date(2026, 0, 3, 7, 4).getTime())).toBe('Jan 3 2025 07:04')
})

test('a question passed with its answer shows as answered, one left out stays, and /clear empties the pane', async ($, on) => {
  const { panes } = engine(on)
  on('session.end', () => ({ sessionId: 's1' }))
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  // A question left out stays as it is
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [] } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (3)")
  // An empty answer closes a question no longer to answer
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't3',
    questions: [
      { ...QUESTIONS[0], answer: 'Classic, said in the chat' },
      { ...QUESTIONS[1], answer: '' },
    ],
  } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.text).toBe('✔ Answered')
  expect((await ui.find({ type: 'Box', text: /^✔ / }))?.text).toBe('✔ Classic, said in the chat')

  // A question passed again with no answer is one to answer again
  await $.tool.run({ tool: TOOL, tool_use_id: 't4', questions: [QUESTIONS[1]] } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  expect(await ui.find({ type: 'Button', key: 'Q2:send' })).toBeDefined()
  await ui.unmount()

  // Answering the rest leaves the pane up with every question answered, and /clear empties it
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't5',
    questions: [
      { ...QUESTIONS[1], answer: '' },
      { ...QUESTIONS[2], answer: '' },
    ],
  } as never)
  expect(panes.get('questions')).toBe("Claude's Qs")
  await $.session.end({ reason: 'clear' } as never)
  expect(panes.has('questions')).toBe(false)
})

test("Claude's Qs draws Claude's answers and what each answered question is about as dim Markdown", async ($, on) => {
  const { prompts, setIdle } = engine(on)
  await drawBand($, true)
  const table = '| Key | Value |\n| --- | --- |\n| **a** | 1 |'
  // A table of 59 columns, which fits in the pane but wraps beside the check mark
  const wide = '| Heading one, long and wide | Heading two, long and wide |\n|---|---|\n| a | b |'
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't1',
    questions: [
      { ...QUESTIONS[0], about: `The pane docks:\n\n${table}`, answer: `**Done**, see:\n\n${table}` },
      { ...QUESTIONS[1], answer: wide },
      QUESTIONS[2],
    ],
  } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The answer draws beside its check mark, in Markdown, and its table as a dim grid
  const rows = await ui.findAll({ type: 'Box', text: /^✔ / })
  expect(rows.map(row => row.props.flexDirection)).toEqual(['row', 'row'])
  const markdowns = await ui.findAll({ type: 'Markdown' })
  expect(markdowns.map(one => [String(one.props.text).split('\n')[0], one.props.dimColor])).toEqual([
    ['The pane docks:', true],
    ['**Done**, see:', true],
  ])
  const grids = await ui.findAll({ type: 'Text', text: /^┌/ })
  expect(grids.map(one => [one.text.split('\n')[1], one.props.dimColor])).toEqual([
    ['│   Heading one, long and   │   Heading two, long and   │', true],
    ['│ Key │ Value │', true],
    ['│ Key │ Value │', true],
  ])
  expect(rows[1]?.text).toContain('Done')

  // An answer the user sends draws as written, while the model passes it with that answer
  setIdle(true)
  await ui.input({ key: 'Q3:typed:0', text: 'Say *not* this' })
  expect(prompts).toEqual(['Q3 (What should the title say?): Say *not* this'])
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.text).toBe('✔ Say *not* this')
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't2',
    questions: [{ ...QUESTIONS[2], answer: 'Say *not* this' }],
  } as never)
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.text).toBe('✔ Say *not* this')
  // and in Markdown once the model passes another
  await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: [{ ...QUESTIONS[2], answer: 'Say *this*' }] } as never)
  expect(await ui.find({ type: 'Text', text: /^✔ Say/ })).toBeUndefined()
  expect((await ui.find({ type: 'Markdown', text: 'Say *this*' }))?.props.dimColor).toBe(true)
  await ui.unmount()
})

test('the questions keep the order of their numbers, whatever order they first came in', async ($, on) => {
  engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [QUESTIONS[2]] } as never)
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const questions = await ui.findAll({ type: 'Text', text: /^Q\d / })
  expect(questions.map(one => one.text.slice(0, 2))).toEqual(['Q3', 'Q2', 'Q1'])
  await ui.unmount()
})

test("a question's header shows as a chip in front of it, answered or not", async ($, on) => {
  engine(on)
  await drawBand($, true)
  const headed = [
    { ...QUESTIONS[0], header: 'Renderer' },
    { ...QUESTIONS[2], header: ' ' },
  ]
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: headed } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Text', text: /Which renderer/ }))?.text).toBe('[Renderer] Q1 Which renderer?')
  // A blank header draws no chip
  expect((await ui.find({ type: 'Text', text: /title say/ }))?.text).toBe('Q3 What should the title say?')
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [headed[1]] } as never)
  expect((await ui.find({ type: 'Text', text: /Which renderer/ }))?.text).toBe('[Renderer] Q1 Which renderer?')
  await ui.unmount()
})

test('a pane draws what fits in its text budget, open questions first, and counts the rest', async ($, on) => {
  engine(on)
  await drawBand($, true)
  const many = (from: number, count: number, extra: object) =>
    Array.from({ length: count }, (_, i) => ({
      id: `Q${from + i}`,
      question: `Question ${from + i}?`,
      options: [],
      ...extra,
    }))
  const left = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const drawn = await ui.findAll({ type: 'Text', text: /^Q\d+ Question/ })
    const line = (await ui.find({ type: 'Text', text: /^\+\d+ more/ }))?.text ?? ''
    const sends = await ui.findAll({ type: 'Button', text: /^Send Q/ })
    await ui.unmount()
    return { drawn: drawn.map(one => one.text), line, sends: sends.length }
  }

  // An old open question keeps its controls, and the oldest answered ones are counted
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't1',
    questions: [QUESTIONS[0], ...many(2, 300, { answer: 'x'.repeat(400) })],
  } as never)
  let shown = await left()
  expect(shown.sends).toBe(1)
  expect(shown.drawn[0]).toBe('Q301 Question 301?')
  expect(shown.line).toMatch(/^\+\d+ more answered questions$/)
  expect(shown.drawn.length + Number(shown.line.split(' ')[0])).toBe(300)
  // The answered questions dropped, passed again, are counted once
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't1b',
    questions: [QUESTIONS[0], ...many(2, 300, { answer: 'x'.repeat(400) })],
  } as never)
  expect((await left()).line).toBe(shown.line)

  // Open questions past the budget are counted too, with how many of them are open
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: many(400, 200, { about: 'y'.repeat(600) }) } as never)
  shown = await left()
  expect(shown.line).toMatch(/^\+\d+ more questions, \d+ of them open$/)
  expect(shown.drawn[0]).toBe('Q599 Question 599?')
})

test("a pane full of short questions draws a tree within the engine's bound", async ($, on) => {
  const { setNow } = engine(on)
  await drawBand($, true)
  const sizeOf = async (requestId: string, questions: object[]) => {
    await $.tool.run({ tool: TOOL, tool_use_id: `t${questions.length}`, questions } as never)
    const ui = await $.ui.mount({ ...PANE, requestId, surface: 'terminal' })
    const size = JSON.stringify(await ui.drawn()).length
    await ui.unmount()
    return size
  }
  const many = (count: number, extra: (i: number) => object) =>
    Array.from({ length: count }, (_, i) => ({
      id: `Q${i + 1}`,
      question: 'W?',
      header: 'H',
      options: [],
      ...extra(i),
    }))
  // The engine bounds a tree at 100,000 characters serialized
  const answered = many(1200, i => ({ about: 'B', answer: 'A', isUsers: i % 2 === 1 }))
  expect(await sizeOf('questions', answered)).toBeLessThan(100_000)
  // All of them unread, each with its box
  expect(await sizeOf('questions-users', answered)).toBeLessThan(100_000)
  // and a year on, each with its time drawn with its day and year
  setNow(new Date(2027, 11, 22).getTime())
  expect(await sizeOf('questions', answered)).toBeLessThan(100_000)
  expect(await sizeOf('questions-users', answered)).toBeLessThan(100_000)
  const options = ['A', 'B', 'C', 'D'].map(label => ({ label, description: 'E' }))
  const open = many(400, i => ({
    about: 'B',
    options: i % 4 === 1 ? [] : options,
    multiSelect: true,
    isUsers: i % 4 === 1,
  }))
  expect(await sizeOf('questions', open)).toBeLessThan(100_000)
  expect(await sizeOf('questions-users', open)).toBeLessThan(100_000)
})

test("a read answer's table counts in its pane's text budget as the grid it draws as", async ($, on) => {
  engine(on)
  await drawBand($, true)
  // A grid pads each cell to its column's width and draws a line between each two rows
  const head = '| Heading one, long and wide | Heading two, long and wide |'
  const table = `${head}\n|---|---|\n${Array.from({ length: 1000 }, () => '| a | b |').join('\n')}`
  expect(table.length).toBeLessThan(20_000)
  const answered = { id: 'Q1', question: 'Q1?', options: [], isUsers: true, answer: table }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [answered] } as never)
  const ui = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  await ui.press({ key: 'Q1:read' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toMatch(/^\+1 more/)
  // and each styled run of a cell counts as the element it draws as
  const styled = `| A | B |\n|---|---|\n${Array.from({ length: 1000 }, () => '| **a** | *b* |').join('\n')}`
  expect(styled.length).toBeLessThan(20_000)
  const bold = { id: 'Q2', question: 'Q2?', options: [], isUsers: true, answer: styled }
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [bold] } as never)
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  await ui.press({ key: 'Q2:read' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
  // and each link of a cell counts as the element it draws as, with its target
  const url = `https://github.com/${'a'.repeat(170)}`
  const links = `| A | B |\n|---|---|\n${Array.from({ length: 400 }, () => `| [a](${url}) | b |`).join('\n')}`
  expect(links.length).toBeLessThan(85_000)
  const linked = { id: 'Q3', question: 'Q3?', options: [], isUsers: true, answer: links }
  await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: [linked] } as never)
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  await ui.press({ key: 'Q3:read' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
  await ui.unmount()
})

test("a read answer's grid counts in its pane's text budget as it serializes, its line breaks too", async ($, on) => {
  engine(on)
  await drawBand($, true)
  // A line break serializes as two characters,
  // and a grid of one narrow column is mostly line breaks
  const tableOf = (count: number) => `| A |\n|---|\n${Array.from({ length: count }, () => '| a |').join('\n')}`
  expect(JSON.stringify(tableOf(7400)).length).toBeLessThan(60_000)
  const answered = { id: 'Q1', question: 'Q1?', options: [], isUsers: true, answer: tableOf(4000) }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [answered] } as never)
  const ui = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  await ui.press({ key: 'Q1:read' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  // Its column takes 3 columns at least, as the terminal draws it
  const grid = await ui.find({ type: 'Text', text: /^┌/ })
  expect(grid?.text.split('\n').slice(0, 4)).toEqual(['┌─────┐', '│  A  │', '├─────┤', '│ a   │'])
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [{ ...answered, answer: tableOf(7400) }] } as never)
  expect(await ui.find({ type: 'Markdown' })).toBeDefined()
  await ui.press({ key: 'Q1:read' })
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toMatch(/^\+1 more/)
  await ui.unmount()
})

test("Claude's answers and what each answered question is about count in the budget as grids", async ($, on) => {
  engine(on)
  await drawBand($, true)
  // Its grid fits in the 58 columns the answer has beside its check mark
  const head = '| Heading one, long and | Heading two, long and |'
  const table = `${head}\n|---|---|\n${Array.from({ length: 1000 }, () => '| a | b |').join('\n')}`
  expect(table.length).toBeLessThan(20_000)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  for (const [at, fields] of [{ answer: table }, { about: table, answer: '' }].entries()) {
    const answered = { id: `Q${at + 1}`, question: 'Q?', options: [], ...fields }
    await $.tool.run({ tool: TOOL, tool_use_id: `t${at}`, questions: [answered] } as never)
    expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
    expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
    expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toMatch(`+${at + 1} more`)
  }
  // A table that fits in the pane but wraps beside the check mark counts as the grid it draws as
  const rows = Array.from({ length: 1000 }, () => '| a | b |').join('\n')
  const wide = `| Heading one, long and wide | Heading two, long and wide |\n|---|---|\n${rows}`
  expect(wide.length).toBeLessThan(20_000)
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't2',
    questions: [{ id: 'Q3', question: 'Q?', options: [], answer: wide }],
  } as never)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
  expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toMatch('+3 more')
  // A grid of one narrow column draws while it fits
  const narrow = `| A |\n|---|\n${Array.from({ length: 4000 }, () => '| a |').join('\n')}`
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't3',
    questions: [{ id: 'Q4', question: 'Q?', options: [], answer: narrow }],
  } as never)
  expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
  expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeDefined()
  await ui.unmount()
})

test('an answered question counts what its Markdown answer and about add to its drawing', async ($, on) => {
  engine(on)
  await drawBand($, true)
  const users = { ...PANE, requestId: 'questions-users', props: { ...PANE.props, title: "User's Qs" } }
  for (const isUsers of [false, true]) {
    const one = { id: isUsers ? 'Q2' : 'Q1', question: 'W?', header: 'H', options: [], isUsers }
    const forms = [{ answer: '' }, { answer: 'A' }, { answer: 'A', about: 'B' }]
    const drawn: number[] = []
    for (const [at, form] of forms.entries()) {
      await $.tool.run({ tool: TOOL, tool_use_id: `t${isUsers}${at}`, questions: [{ ...one, ...form }] } as never)
      const ui = await $.ui.mount({ ...(isUsers ? users : PANE), surface: 'terminal' })
      drawn.push(JSON.stringify(await ui.drawn()).length)
      await ui.unmount()
    }
    const counted = forms.map(form =>
      lengthOf({ ...one, ...form, askedAt: NOW, isUnread: isUsers && form.answer !== '' }, PANE.props.bodyColumns),
    )
    // The answer adds its row, beside the check mark in Claude's Qs,
    // and the about an element of its own
    for (const at of [1, 2]) {
      expect(counted[at]! - counted[at - 1]!).toBeGreaterThanOrEqual(drawn[at]! - drawn[at - 1]!)
    }
  }
})

test("an open blocked call's question counts the call it draws in its pane's text budget", () => {
  const blocked = { id: 'Q0a', question: 'Q0a?', about: 'Why auto mode blocked it: it gave no reason', options: [] }
  const quoted = `Command: ${'a'.repeat(5000)}`
  const bare = lengthOf({ ...blocked, call: 'Bash 00' }, PANE.props.bodyColumns)
  for (const drawn of [{ quoted }, { cut: quoted }]) {
    const counted = lengthOf({ ...blocked, call: 'Bash 00', ...drawn }, PANE.props.bodyColumns)
    expect(counted - bare).toBeGreaterThanOrEqual(quoted.length)
  }
})

test('a table too wide for the pane counts in its text budget as the grid or the list it draws as', async ($, on) => {
  engine(on)
  await drawBand($, true)
  // A grid wraps the table's headings in each column, and pads each cell to its column's width,
  // and a list repeats the headings in each row, as 8 columns leave too little room for their words
  const heading = (n: number) => `Heading number ${n} of the table, long`
  for (const count of [4, 8]) {
    const columns = Array.from({ length: count }, (_, at) => at + 1)
    const rows = Array.from({ length: 1000 }, () => `| ${columns.map(() => 'a').join(' | ')} |`).join('\n')
    const table = `| ${columns.map(heading).join(' | ')} |\n|${columns.map(() => '---|').join('')}\n${rows}`
    expect(table.length).toBeLessThan(50_000)
    const answered = { id: 'Q1', question: 'Q1?', options: [], isUsers: true, answer: table }
    const about = { id: 'Q2', question: 'Q2?', options: [], about: table }
    await $.tool.run({ tool: TOOL, tool_use_id: `t${count}`, questions: [answered, about] } as never)
    for (const requestId of ['questions-users', 'questions']) {
      const ui = await $.ui.mount({ ...PANE, requestId, surface: 'terminal' })
      expect(JSON.stringify(await ui.drawn()).length).toBeLessThan(100_000)
      expect(await ui.find({ type: 'Markdown' })).toBeUndefined()
      expect(await ui.find({ type: 'Text', text: /^┌/ })).toBeUndefined()
      expect((await ui.find({ type: 'Text', text: /more/ }))?.text).toMatch(/^\+1 more/)
      await ui.unmount()
    }
  }
})

test('a pane the user closed opens again for a new question or when asked', async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 2) } as never)
  panes.delete('questions')

  // The same list leaves it closed
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: QUESTIONS.slice(0, 2) } as never)
  expect(panes.has('questions')).toBe(false)
  // `open`, as Claude passes it when the user asks for the panes, opens it
  await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: QUESTIONS.slice(0, 2), open: true } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  panes.delete('questions')
  // A new question opens it
  await $.tool.run({ tool: TOOL, tool_use_id: 't4', questions: QUESTIONS } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (3)")
})

test('/questions opens both panes, which stay until their last question goes', async ($, on) => {
  const { panes } = engine(on)
  on('session.end', () => ({ sessionId: 's1' }))
  await drawBand($, true)
  const run = await $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
  expect(run.text).toBe('No questions to answer. Esc gives the keys back to the prompt.')
  // The tab of Claude's Qs comes first
  expect([...panes.keys()]).toEqual(['questions', 'questions-users'])

  // A question of the user's, passed answered, leaves Claude's Qs up, and shows in User's Qs
  const mine = { id: 'Q1', question: 'Why?', options: [], isUsers: true, answer: 'Because.' }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [mine] } as never)
  expect(panes.get('questions')).toBe("Claude's Qs")
  expect(panes.get('questions-users')).toBe("User's Qs (1)")

  // `/clear` closes the pane whose last question goes, and leaves the one that had none
  await $.session.end({ reason: 'clear' } as never)
  expect(panes.has('questions-users')).toBe(false)
  expect(panes.get('questions')).toBe("Claude's Qs")

  // A User's Qs tab placed before Claude's Qs moves after it on `/questions`
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [mine] } as never)
  panes.delete('questions')
  await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: [mine, { ...QUESTIONS[0], id: 'Q2' }] } as never)
  expect([...panes.keys()]).toEqual(['questions-users', 'questions'])
  await $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
  expect([...panes.keys()]).toEqual(['questions', 'questions-users'])
})

test("/questions says where Claude's Qs went once the pane list reports it", async ($, on) => {
  const { panes, setLag } = engine(on, false)
  const clock = mock.clock(on, { now: NOW })
  await drawBand($, true)
  const run = async () => {
    const running = $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
    await clock.advance(100)
    return (await running).text
  }
  // A raise the list reports a moment late is a raise
  setLag(2)
  expect(await run()).toBe('No questions to answer. Esc gives the keys back to the prompt.')
  // One it never reports, as one the engine refused, leaves the pane behind
  panes.clear()
  setLag(99)
  expect(await run()).toBe("No questions to answer. Claude's Qs stays behind another tab.")
})

test('/questions asks Claude to fill the panes it has not filled in a conversation that has gone on', async ($, on) => {
  const { prompts, setTurns } = engine(on, false)
  const clock = mock.clock(on, { now: NOW })
  await drawBand($, true)
  const run = () => $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
  // A new conversation has nothing to fill
  expect((await run()).text).toBe('No questions to answer. Esc gives the keys back to the prompt.')
  // Claude's Qs is shown already, so a second run leaves the keys where they are
  expect((await run()).text).toBe('No questions to answer.')
  expect(prompts).toEqual([])

  // One that has gone on is asked once, and its empty panes say so until Claude fills them
  setTurns(3)
  expect((await run()).text).toBe('Claude fills the panes on its next turn.')
  expect((await run()).text).toBe('No questions to answer.')
  await clock.advance(0)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toContain('Fill the question panes')
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.findAll({ type: 'Text', text: /^Not filled yet/ })).toHaveLength(1)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [] } as never)
  expect(await ui.findAll({ type: 'Text', text: /^Not filled yet/ })).toHaveLength(0)
  expect(await ui.findAll({ type: 'Text', text: 'No questions from Claude.' })).toHaveLength(1)
  expect((await run()).text).toBe('No questions to answer.')
  expect(prompts).toHaveLength(1)
})

test("a new question of the user, passed answered, opens User's Qs", async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  const mine = { id: 'Q1', question: 'Why?', options: [], isUsers: true, answer: 'Because.' }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [mine] } as never)
  expect(panes.get('questions-users')).toBe("User's Qs (1)")
  expect(panes.has('questions')).toBe(false)
  panes.delete('questions-users')
  // The same list leaves it closed
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [mine] } as never)
  expect(panes.has('questions-users')).toBe(false)
})

test('the pane opens in the fullscreen renderer alone', async ($, on) => {
  const { panes, prompts } = engine(on, false)
  const clock = mock.clock(on, { now: NOW })
  // A question that comes before the drawing tells the renderer
  // opens the pane once it tells fullscreen
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 1) } as never)
  expect(panes.has('questions')).toBe(false)
  await drawBand($, true)
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  panes.delete('questions')

  // In the classic renderer, neither a new question nor `/questions` opens it,
  // and both `/questions` and Claude's call for the panes
  // have Claude ask the questions still to answer
  await drawBand($, false)
  const unshown =
    "The panes are not shown, as they work only in Claude Code's fullscreen renderer, " +
    'so these are still to answer: Q1, Q2, Q3.'
  const ran = await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: QUESTIONS, open: true } as never)
  expect(panes.has('questions')).toBe(false)
  const asking = String(ran.result)
  expect(asking.startsWith(`${unshown} As the user asked for them, ask the user each question you asked`)).toBe(true)
  expect(asking).toMatch(
    /answer each one the user asked that is still open\. .*the option `All`.* A new question takes Q4\.$/,
  )
  const again = await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: QUESTIONS } as never)
  expect(String(again.result)).toBe(`${unshown} A new question takes Q4.`)
  const run = await $.command.run({
    command: 'questions',
    presentation: { isFullscreen: false, columns: 80 },
  } as never)
  expect(run.text).toBe('Claude asks the questions still to answer on its next turn.')
  expect(panes.has('questions')).toBe(false)
  expect(prompts).toEqual([])
  await clock.advance(0)
  expect(prompts).toHaveLength(1)
  expect(prompts[0]).toBe(
    `The question panes are not shown, as they work only in Claude Code's fullscreen renderer: ${asking.slice(asking.indexOf('ask the user'), asking.lastIndexOf(' A new question'))}`,
  )
})

test("the tool's row says whether the call asked to open the panes, what it answered and passed to answer, and ctrl+o shows it in full", async ($, on) => {
  engine(on)
  const mine = { id: 'Q4', question: 'Why fullscreen?', options: [], isUsers: true }
  const row = (
    isExpanded: boolean,
    isInterrupted = false,
    questions: unknown[] = [{ ...QUESTIONS[0], answer: 'Classic' }, QUESTIONS[1], QUESTIONS[2], mine],
    open = false,
  ) =>
    $.ui.mount({
      plugin: 'questions',
      surface: 'terminal',
      component: 'ToolUse',
      requestId: 't1',
      props: {
        tool_use_id: 't1',
        tool: TOOL,
        input: { questions, open },
        isRunning: false,
        isErrored: false,
        isInterrupted,
        isExpanded,
      },
    } as never)
  const compact = await row(false)
  expect((await compact.find({ type: 'Text', text: /Question panes ·/ }))?.text).toBe(
    '⏺ Question panes · Q1 answered, Q2, Q3 for you to answer, Q4 for Claude to answer',
  )
  await compact.unmount()
  // A call that only answers questions says so, one that asks to open the panes says that,
  // and one that passes nothing says it changed nothing
  for (const [questions, open, said] of [
    [
      [
        { ...QUESTIONS[0], answer: 'Classic' },
        { ...mine, answer: 'Because.' },
      ],
      false,
      'Q1, Q4 answered',
    ],
    [[], true, 'asked to open'],
    [[], false, 'no change'],
  ] as const) {
    const only = await row(false, false, [...questions], open)
    expect((await only.find({ type: 'Text', text: /Question panes ·/ }))?.text).toBe(`⏺ Question panes · ${said}`)
    await only.unmount()
  }
  // A call cut by Esc, or dropped before it ran, says so, as the engine's own rows do
  const cut = await row(false, true)
  expect((await cut.find({ type: 'Text', text: /Question panes ·/ }))?.text).toBe('⏺ Question panes · Interrupted')
  await cut.unmount()
  const full = await row(true)
  expect(await full.find({ type: 'Text', text: /Question panes ·/ })).toBeUndefined()
  await full.unmount()
})

// A conversation to compact, as a compaction leaves at least one message
const SAID = [{ role: 'user', text: 'Hello', toolUses: [] }]

test("a compaction's summary keeps the open questions and the highest number", async ($, on) => {
  const { setPlaced } = engine(on)
  let told: string | undefined
  on('session.compact', (_, e) => {
    told = e.instructions
    return { skip: 'a test' }
  })
  on('tool.judge', () => ({ decision: 'deny', reason: 'Unauthorized Access' }))
  on('model.complete', () => ({ value: { isAnswered: true, text: 'It lists the files.', usage: USAGE } }))
  await drawBand($, true)
  const mine = { id: 'Q4', question: 'Why fullscreen?', options: [], isUsers: true }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [QUESTIONS[0], mine] } as never)
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [{ ...QUESTIONS[0], answer: 'Classic' }] } as never)
  await $.session.compact({ trigger: 'manual', instructions: 'Keep the plan.', messages: SAID } as never)
  expect(told).toBe(
    'Keep the plan.\n\n' +
      'Keep these questions still open in the question panes, whole, ' +
      'as Claude passes each to `mcp__questions__update` again, whole, once it changes or is answered, ' +
      'one JSON object each:\n' +
      '{"id":"Q4","question":"Why fullscreen?","options":[],"isUsers":true}\n' +
      'A new question takes Q5, after the highest number used.',
  )
  // A pane of answered questions alone that is not placed is kept in the summary too
  setPlaced(false, 'questions')
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't3',
    questions: [{ ...QUESTIONS[0], answer: 'Fullscreen' }, mine],
  } as never)
  await $.session.compact({ trigger: 'manual', messages: SAID } as never)
  expect(told).toContain("Keep in the summary that Claude's Qs, which holds only answered questions, is not shown.")
  // A subagent's compaction is left as it is
  told = 'unset'
  await $.session.compact({ trigger: 'auto', agentId: 'a1', messages: SAID } as never)
  expect(told).toBeUndefined()
  // The summary leaves out of each question what the plugin sets,
  // as the time it came and a blocked call's key
  await $.tool.judge({ tool: 'Bash', input: { command: 'ls /srv' }, tool_use_id: 't9' } as never)
  await $.session.compact({ trigger: 'manual', messages: SAID } as never)
  expect(told).toContain('{"id":"Q4a","question":"Allow the Bash call that auto mode blocked, \\"ls /srv\\"?",')
  expect(told).not.toMatch(/"(call|askedAt|place|isUnread|isRewound)"/)
})

test('the tool is offered to the main conversation alone', async ($, on) => {
  on('tool.offer', () => ({ isOffered: true }))
  expect(
    (await $.tool.offer({ tool: TOOL, for: 'list', provider: { kind: 'plugin', name: 'questions' } } as never))
      .isOffered,
  ).toBe(true)
  expect(
    (
      await $.tool.offer({
        tool: TOOL,
        for: 'list',
        agentId: 'a1',
        provider: { kind: 'plugin', name: 'questions' },
      } as never)
    ).isOffered,
  ).toBe(false)
})

test('an answer stays answered while it is sent, and is sent while the session is idle too', async ($, on) => {
  const { panes, prompts, hold, nextOpen, setIdle } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q1:option:Classic' })
  const enter = hold()
  const retitled = nextOpen()
  const pressed = ui.press({ key: 'Q1:send' })
  await retitled
  // A tool call that lands before the prompt enters, with the question still open,
  // leaves it answered
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: QUESTIONS } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  expect((await ui.find({ type: 'Text', text: /^✔ / }))?.text).toBe('✔ Classic')
  enter(undefined)
  await pressed

  setIdle(true)
  await ui.press({ key: 'Q2:option:Chips' })
  await ui.press({ key: 'Q2:send' })
  expect(prompts).toEqual(['Q1 (Which renderer?): Classic', 'Q2 (Which extras?): Chips'])
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  await ui.unmount()
})

test('the tool says the panes are not shown while a pane with questions to answer is not placed', async ($, on) => {
  const { setPlaced } = engine(on)
  await drawBand($, true)
  setPlaced(false)
  const ran = await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 1) } as never)
  expect(String(ran.result)).toBe('The panes are not shown, so these are still to answer: Q1. A new question takes Q2.')
  // A pane of answered questions alone that is not placed is named,
  // unless the result says the panes are not shown
  const asked = { id: 'Q2', question: 'Why?', options: [], isUsers: true, answer: 'Because.' }
  const run = async (questions: unknown[]) =>
    String((await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions } as never)).result)
  expect(await run([QUESTIONS[0], asked])).toBe(
    'The panes are not shown, so these are still to answer: Q1. A new question takes Q3.',
  )
  setPlaced(true, 'questions')
  expect(await run([QUESTIONS[0], asked])).toBe(
    "Claude's Qs shows 1 to answer: Q1. " +
      "User's Qs, which holds only answered questions, is not shown. A new question takes Q3.",
  )
  setPlaced(false, 'questions')
  expect(await run([{ ...QUESTIONS[0], answer: 'Fullscreen' }])).toBe(
    'The panes show no question to answer. ' +
      "Claude's Qs and User's Qs, which hold only answered questions, are not shown. " +
      'A new question takes Q3.',
  )
})

test('the tool runs with no one asked, unless a rule or a hook asks about it or denies it', async ($, on) => {
  engine(on)
  let checked: { decision: 'allow' | 'ask' | 'deny'; rule?: string; hook?: string } = { decision: 'ask' }
  let mode = 'default'
  // The calls that the user's PreToolUse hooks hear
  let reached = 0
  on('classic.PreToolUse', async (_, e, next) => {
    reached += 1
    return next(e)
  })
  on('tool.check', () => checked)
  on('state.get', { plugin: 'engine', key: 'mode' }, () => ({ value: { value: mode, version: 1 } }) as never)
  await drawBand($, true)
  const call = async () =>
    String((await $.tool.call({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 1) } as never)).result)
  const served = "Claude's Qs shows 1 to answer: Q1. A new question takes Q2."
  // Core's own ask is no reason to ask, in plan mode too,
  // where the plugin serves the call ahead of the PreToolUse hooks
  for (mode of ['default', 'plan']) expect(await call()).toBe(served)
  expect(reached).toBe(1)
  // A chosen ask goes to the check, which nobody answers in a test
  for (mode of ['default', 'plan']) {
    checked = { decision: 'ask', rule: 'mcp__questions__update' }
    expect(await call()).toContain('has been denied')
    checked = { decision: 'deny', rule: 'mcp__questions__update' }
    expect(await call()).toContain('has been denied')
  }
  mode = 'default'
  checked = { decision: 'ask', hook: 'PreToolUse' }
  expect(await call()).toContain('has been denied')
})

test('the model is told beside the next prompt when a resumed session shows no panes', async ($, on) => {
  const { notes, setPlaced } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 2) } as never)
  setPlaced(false)
  await drawBand($, false)
  await $.prompt.submit({ text: 'Go on.' } as never)
  await $.prompt.submit({ text: 'And on.' } as never)
  expect(notes).toEqual([
    [
      "The question panes are not shown, as they work only in Claude Code's fullscreen renderer, " +
        'so these questions are still to answer: Q1, Q2.',
    ],
    undefined,
  ])
})

test('the model is told beside the next prompt when a pane of answered questions is not shown', async ($, on) => {
  const { notes, setPlaced } = engine(on)
  await drawBand($, true)
  const asked = { id: 'Q1', question: 'Why?', options: [], isUsers: true, answer: 'Because.' }
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [asked] } as never)
  setPlaced(false)
  await drawBand($, false)
  await $.prompt.submit({ text: 'Go on.' } as never)
  expect(notes).toEqual([
    [
      "User's Qs, which holds only answered questions, is not shown, " +
        "as it works only in Claude Code's fullscreen renderer.",
    ],
  ])
})

test("Claude's Qs sends nothing while the question dialog is open", async ($, on) => {
  const { prompts } = engine(on)
  const draw = async () => {
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    const drawn = {
      sends: (await ui.findAll({ type: 'Button', text: /^Send Q/ })).length,
      line: (await ui.find({ type: 'Text', text: /question dialog/ }))?.text,
    }
    await ui.unmount()
    return drawn
  }
  // What the pane draws while the dialog's call goes on, beneath the plugin's hook
  let during: Awaited<ReturnType<typeof draw>> | undefined
  on('classic.PreToolUse', async (_, e, next) => {
    during = await draw()
    // Enter in a field sends nothing either
    const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
    await ui.input({ key: 'Q1:typed:0', text: 'Both' })
    await ui.unmount()
    return next(e)
  })
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 1) } as never)
  const asked = [{ question: 'Which?', header: 'Which', multiSelect: false, options: [{ label: 'A' }, { label: 'B' }] }]
  await $.tool.call({ tool: 'AskUserQuestion', tool_use_id: 't2', questions: asked } as never).catch(() => undefined)
  expect(during).toEqual({ sends: 0, line: 'Answer in the question dialog: Send comes back once it closes.' })
  expect(prompts).toEqual([])
  expect(await draw()).toEqual({ sends: 1, line: undefined })
})

test('a pane opened again draws each field with the text typed in it', async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.input({ key: 'Q3:typed:0', text: 'Questions', kind: 'change' })
  await ui.unmount()
  panes.delete('questions')
  await $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Input', key: 'Q3:typed:0' }))?.props.value).toBe('Questions')
  await ui.unmount()
})

test('the tool reads a JSON string, null fields and options as strings, and refuses anything else', async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  const given = [{ id: 'Q1', question: 'Which?', options: ['Yes', 'No'], answer: null, about: null }]
  const ran = await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: JSON.stringify(given) } as never)
  expect(String(ran.result)).toBe("Claude's Qs shows 1 to answer: Q1. A new question takes Q2.")
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect((await ui.find({ type: 'Button', key: 'Q1:option:No' }))?.text).toBe('( ) No')
  expect(await ui.find({ type: 'Text', text: /null/ })).toBeUndefined()
  const refused = await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: 'none' } as never)
  expect((refused as { deny?: string }).deny).toContain('Pass `questions` as an array')
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  await ui.unmount()
})

test("a field keeps the user's typing until a pick clears it, and hotkeys stay with their question", async ($, on) => {
  engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // The field is drawn with the text it was drawn with, which the typing replaces
  await ui.input({ key: 'Q1:typed:0', text: 'Bo', kind: 'change' })
  expect((await ui.find({ type: 'Input', key: 'Q1:typed:0' }))?.props.value).toBe('')
  // A pick clears it, so it is drawn anew
  await ui.press({ key: 'Q1:option:Classic' })
  expect(await ui.find({ type: 'Input', key: 'Q1:typed:0' })).toBeUndefined()
  expect((await ui.find({ type: 'Input', key: 'Q1:typed:1' }))?.props.value).toBe('')

  const hotkey = async () => (await ui.find({ type: 'Button', key: 'Q1:option:Classic' }))?.props.hotkey
  const before = await hotkey()
  expect(before).toBeDefined()
  const added = { id: 'Q4', question: 'Which color?', options: [{ label: 'Red' }, { label: 'Blue' }] }
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [...QUESTIONS, added] } as never)
  expect(await hotkey()).toBe(before)
  await ui.unmount()
})

test("a call auto mode blocks in the main conversation becomes a question in Claude's Qs, once while open", async ($, on) => {
  const { panes, prompts, setIdle } = engine(on)
  const session = mock.session(on)
  // Stand in for the classifier
  let verdict: 'allow' | 'deny' = 'deny'
  let reason = 'Unauthorized Access'
  on('tool.judge', () => ({ decision: verdict, reason }))
  // Stand in for Haiku, which answers once told to
  const asks: string[] = []
  let sumUp: (text: string) => void = () => {}
  const summed = new Promise<void>(resolve => {
    on('model.complete', (_, e) => {
      asks.push(e.prompt)
      return new Promise(answer => {
        sumUp = text => {
          answer({ value: { isAnswered: true, text: ` ${text}\n`, usage: USAGE } })
          resolve()
        }
      })
    })
  })
  await drawBand($, true)
  const told = () =>
    session
      .appended()
      .map(row => row.message.content.map(block => (block.type === 'text' ? block.text : '')).join(''))
      .filter(text => text.startsWith('Auto mode'))
  const command = 'chrome --headless --dump-dom https://example.com'
  const judge = (extra: object = {}, description = 'Fetch two papers') =>
    $.tool.judge({
      tool: 'Bash',
      input: { command, description, dangerouslyDisableSandbox: true },
      tool_use_id: 't9',
      ...extra,
    } as never)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS } as never)

  // The block stands, and the question takes an ID after the highest number,
  // which Claude never takes
  expect((await judge()).decision).toBe('deny')
  expect(panes.get('questions')).toBe("Claude's Qs (4)")
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const question =
    'Allow the Bash call that auto mode blocked, which Claude describes as "Fetch two papers", ' +
    `running "${command}", with "dangerouslyDisableSandbox: true"?`
  expect(await ui.find({ type: 'Text', text: `Q3a ${question}` })).toBeDefined()
  // The fields beside a command go before it, as they may change where it runs
  const given = `dangerouslyDisableSandbox: true\nCommand: ${command}`
  expect(await ui.find({ type: 'Text', text: `Why auto mode blocked it: Unauthorized Access\n${given}` })).toBeDefined()
  // Haiku reads the call without the description Claude gave it,
  // and what it says goes first once it comes
  expect(asks).toHaveLength(1)
  expect(asks[0]).toContain(command)
  expect(asks[0]).not.toContain('Fetch two papers')
  sumUp('It loads example.com in headless Chrome and prints the page.')
  await summed
  const summary = "Haiku's summary: It loads example.com in headless Chrome and prints the page."
  await settled(ui, `${summary}\nWhy auto mode blocked it: Unauthorized Access\n${given}`)
  expect(told()).toEqual([
    `Auto mode blocked the Bash call, so the questions plugin put it to the user in Claude's Qs as Q3a: ${question} ` +
      "The answer from the pane comes as the user's prompt.",
  ])
  const ran = (await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [] } as never)) as { result: string }
  expect(ran.result).toMatch(/A new question takes Q4\.$/)

  // The same command blocked again adds no question, whatever its description and reason,
  // and shows the latest reason, with no second ask of Haiku,
  // and neither does an allowed call or a subagent's
  reason = 'The command fetches pages outside the task'
  await judge({}, 'Get the papers')
  expect(told()[1]).toMatch(
    /^Auto mode blocked the Bash call, so the questions plugin still has it to answer in .* as Q3a:/,
  )
  expect(
    await ui.find({ type: 'Text', text: `${summary}\nWhy auto mode blocked it: ${reason}\n${given}` }),
  ).toBeDefined()
  expect(asks).toHaveLength(1)
  verdict = 'allow'
  await judge()
  verdict = 'deny'
  await judge({ agentId: 'a1' })
  expect(panes.get('questions')).toBe("Claude's Qs (4)")
  expect(told()).toHaveLength(2)

  // The answer goes as the user's prompt, and the call blocked once more is put to the user again
  setIdle(true)
  await ui.press({ key: 'Q3a:option:Allow' })
  await ui.press({ key: 'Q3a:send' })
  expect(prompts).toEqual([`Q3a (${question}): Allow. I allow this exact call, so make it again unchanged:\n${given}`])
  // What it is about stays once it is answered, dim and as written, without the call,
  // which only the open question holds
  const abouts = await ui.findAll({ type: 'Text', text: `${summary}\nWhy auto mode blocked it: ${reason}` })
  const dim = abouts.filter(one => one.props.dimColor === true).map(one => one.text)
  expect(dim).toEqual([`${summary}\nWhy auto mode blocked it: ${reason}`])
  await judge()
  expect(panes.get('questions')).toBe("Claude's Qs (4)")
  expect(told()[2]).toMatch(/as Q3b: /)
  await ui.unmount()
})

test("a blocked command's other fields make another call, and its line stays under long ones", async ($, on) => {
  const { panes } = engine(on)
  mock.session(on)
  on('tool.judge', () => ({ decision: 'deny', reason: 'Unauthorized Access' }))
  const asks: string[] = []
  on('model.complete', (_, e) => {
    asks.push(e.prompt)
    return { value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }
  })
  await drawBand($, true)
  const exec = (input: object) => $.tool.judge({ tool: 'mcp__ssh__exec', input, tool_use_id: 't1' } as never)

  // The same command on another host is another call, with a question and a summary of its own
  await exec({ host: 'staging', command: 'systemctl restart pg', stdin: 'y\ny' })
  await exec({ host: 'prod-db', command: 'systemctl restart pg' })
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  expect(asks).toHaveLength(2)
  // and so it is past the length the pane shows of a command
  const long = `psql <<'EOF'\n${'SELECT 1;\n'.repeat(100)}EOF`
  await exec({ command: long, host: 'staging' })
  await exec({ command: long, host: 'prod-db' })
  expect(panes.get('questions')).toBe("Claude's Qs (4)")
  expect(asks).toHaveLength(4)

  // A call longer than the pane draws whole draws cut, its fields beside a command first,
  // so that the command's line stays, and says it offers no Allow, which it does not draw
  await exec({ env: 'x'.repeat(10_000), command: 'rm -rf /srv/data' })
  // Two Bash commands Claude describes alike read apart by their starts, on one line and cut to 80
  const bash = (input: object) => $.tool.judge({ tool: 'Bash', input, tool_use_id: 't1' } as never)
  await bash({ command: 'curl -s https://a.example', description: 'Fetch the page' })
  await bash({ command: `curl -s https://b.example/${'x'.repeat(80)}\n| head`, description: 'Fetch the page' })
  // Another tool's description is what the call sends,
  // so it makes another call, named beside the command
  await exec({ command: 'file', description: 'The login fails' })
  await exec({ command: 'file', description: 'The logout fails' })
  expect(panes.get('questions')).toBe("Claude's Qs (9)")
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const filed = 'Allow the mcp__ssh__exec call that auto mode blocked, "file", with "description: The login fails"?'
  expect((await ui.find({ type: 'Text', text: `Q0h ${filed}` }))?.text).toBe(`[Blocked] Q0h ${filed}`)
  const fetched = 'Allow the Bash call that auto mode blocked, which Claude describes as "Fetch the page"'
  expect((await ui.find({ type: 'Text', text: `Q0f ${fetched}` }))?.text).toBe(
    `[Blocked] Q0f ${fetched}, running "curl -s https://a.example"?`,
  )
  expect((await ui.find({ type: 'Text', text: `Q0g ${fetched}` }))?.text).toBe(
    `[Blocked] Q0g ${fetched}, running "curl -s https://b.example/${'x'.repeat(53)}…"?`,
  )
  // The two restarts' questions name the fields beside the command, on one line,
  // so that the answers read apart
  const restart = 'Allow the mcp__ssh__exec call that auto mode blocked, "systemctl restart pg", with "host:'
  expect((await ui.find({ type: 'Text', text: `Q0a ${restart}` }))?.text).toBe(
    `[Blocked] Q0a ${restart} staging, stdin: y y"?`,
  )
  expect((await ui.find({ type: 'Text', text: `Q0b ${restart}` }))?.text).toBe(`[Blocked] Q0b ${restart} prod-db"?`)
  const about = await ui.find({ type: 'Text', text: 'Command: rm -rf /srv/data' })
  expect(about?.text).toMatch(
    /^Why auto mode blocked it: Unauthorized Access\nenv: "x+…\nCommand: rm -rf \/srv\/data\nThe pane cannot draw the call whole, so it offers no Allow: /,
  )
  expect(await ui.find({ type: 'Button', key: 'Q0e:option:Allow' })).toBeUndefined()
  expect(await ui.find({ type: 'Button', key: "Q0e:option:Don't allow" })).toBeDefined()
  await ui.unmount()
})

test("a blocked call's Allow quotes it whole, as its question draws it, and Add a rule asks for a rule", async ($, on) => {
  const { prompts, setIdle } = engine(on)
  mock.session(on)
  on('tool.judge', () => ({ decision: 'deny', reason: 'Unauthorized Access' }))
  on('model.complete', () => ({ value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }))
  let kept: object[] = []
  on('state.set', { plugin: 'questions', key: 'questions' }, (_, e, next) => {
    kept = (e.value as { value: object[] }).value
    return next(e)
  })
  await drawBand($, true)
  setIdle(true)
  const exec = (input: object) => $.tool.judge({ tool: 'mcp__ssh__exec', input, tool_use_id: 't1' } as never)
  // A call within what the pane draws whole, its long fields beside the command included
  const env = `PGHOST=prod-db ${'x'.repeat(400)} PGUSER=admin`
  const command = `psql <<'EOF'\n${'SELECT 1;\n'.repeat(500)}EOF`
  await exec({ env, command })
  await exec({ command: 'rm -rf build' })
  // and one past it
  const longer = `echo ${'a'.repeat(10_000)}`
  await exec({ command: longer })
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  // Each field beside the command as JSON, so that a line of its value reads as no other field
  const call = `env: ${JSON.stringify(env)}\nCommand: ${command}`
  expect((await ui.find({ type: 'Text', text: call }))?.text).toBe(
    `Why auto mode blocked it: Unauthorized Access\n${call}`,
  )
  expect(await ui.find({ type: 'Text', text: longer })).toBeUndefined()
  // A call the pane cannot draw whole offers no Allow, as the user approves only what it draws
  expect(await ui.find({ type: 'Button', key: 'Q0c:option:Allow' })).toBeUndefined()
  for (const [id, label] of [
    ['Q0a', 'Allow'],
    ['Q0b', 'Add a rule'],
    ['Q0c', "Don't allow"],
  ]) {
    await ui.press({ key: `${id}:option:${label}` })
    await ui.press({ key: `${id}:send` })
  }
  const allowed = '. I allow this exact call, so make it again unchanged'
  expect(prompts[0]).toMatch(/^Q0a \(Allow the mcp__ssh__exec call that auto mode blocked, .*\?\): Allow\. /)
  expect(prompts[0]?.endsWith(`?): Allow${allowed}:\n${call}`)).toBe(true)
  expect(prompts[1]).toBe(
    'Q0b (Allow the mcp__ssh__exec call that auto mode blocked, "rm -rf build"?): Add a rule. ' +
      'Propose a rule that allows calls like this one, for me to approve before you write it, ' +
      'in `autoMode.allow` of the user settings, `settings.json` in `$CLAUDE_CONFIG_DIR` where that is set, ' +
      'else `~/.claude/settings.json`, as the classifier reads `autoMode` from no project settings, ' +
      'leaving `"$defaults"` in the list or out of it as it is, and putting it in a list made anew, ' +
      'as one without it drops the built-in rules, ' +
      'and make the call again once the rule is written, for the classifier to check it again:\nCommand: rm -rf build',
  )
  // Once the answer enters, the list keeps the call no longer, whose question names it in its line
  expect(kept.map(one => 'quoted' in one || 'cut' in one)).toEqual([false, false, false])
  expect(kept.map(one => JSON.stringify(one).includes('PGUSER=admin'))).toEqual([false, false, false])
  expect(await ui.find({ type: 'Text', text: 'Command: echo' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: 'The pane cannot draw the call whole' })).toBeUndefined()
  await ui.unmount()
})

test("a blocked call's question kept from before it held its quote takes it once the call is blocked again", async ($, on) => {
  const { prompts, setIdle } = engine(on)
  mock.session(on)
  on('tool.judge', () => ({ decision: 'deny', reason: 'Unauthorized Access' }))
  on('model.complete', () => ({ value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }))
  // Stand in for an earlier version, which stored the question without the quote
  let isOld = true
  let writes = 0
  on('state.set', { plugin: 'questions', key: 'questions' }, (_, e, next) => {
    const given = e.value as { shape: string; value: Record<string, unknown>[] }
    if (!isOld) return next(e)
    writes += 1
    return next({ ...e, value: { ...given, value: given.value.map(({ quoted, ...one }) => one) } } as never)
  })
  const judge = () => $.tool.judge({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 't1' } as never)
  await drawBand($, true)
  setIdle(true)
  await judge()
  isOld = false
  expect(writes).toBeGreaterThan(0)
  await judge()
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q0a:option:Allow' })
  await ui.press({ key: 'Q0a:send' })
  expect(prompts).toEqual([
    'Q0a (Allow the Bash call that auto mode blocked, "rm -rf build"?): Allow. ' +
      'I allow this exact call, so make it again unchanged:\nCommand: rm -rf build',
  ])
  await ui.unmount()
})

test("a blocked call's question kept from before, for a call longer than the pane draws whole, takes its options once blocked again", async ($, on) => {
  const { setIdle } = engine(on)
  mock.session(on)
  on('tool.judge', () => ({ decision: 'deny', reason: 'Unauthorized Access' }))
  on('model.complete', () => ({ value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }))
  // Stand in for an earlier version, which offered Allow for every call and held no cut call
  let isOld = true
  on('state.set', { plugin: 'questions', key: 'questions' }, (_, e, next) => {
    const given = e.value as { shape: string; value: Record<string, unknown>[] }
    if (!isOld) return next(e)
    const options = [{ label: 'Allow' }, { label: "Don't allow" }]
    return next({
      ...e,
      value: { ...given, value: given.value.map(({ cut, ...one }) => ({ ...one, options })) },
    } as never)
  })
  const judge = () =>
    $.tool.judge({ tool: 'Bash', input: { command: `echo ${'a'.repeat(10_000)}` }, tool_use_id: 't1' } as never)
  await drawBand($, true)
  setIdle(true)
  await judge()
  isOld = false
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'Q0a:option:Allow' })).toBeDefined()
  await ui.unmount()
  await judge()
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  expect(await ui.find({ type: 'Button', key: 'Q0a:option:Allow' })).toBeUndefined()
  expect(
    await ui.find({ type: 'Text', text: 'The pane cannot draw the call whole, so it offers no Allow' }),
  ).toBeDefined()
  await ui.unmount()
})

test("only a blocked call's answers ask more of Claude, and Allow quotes what the question holds of it", () => {
  const options = [{ label: 'Allow' }, { label: 'Add a rule' }]
  const asked = { id: 'Q1', question: 'Q1?', options }
  expect(promptOf(asked, 'Allow')).toBe('Q1 (Q1?): Allow')
  expect(promptOf(asked, 'Add a rule')).toBe('Q1 (Q1?): Add a rule')
  // A blocked call's question kept from before it held its quote
  const blocked = { id: 'Q1a', question: 'Q1a?', options, call: 'Bash 00' }
  expect(promptOf(blocked, 'Allow')).toBe('Q1a (Q1a?): Allow')
  expect(promptOf({ ...blocked, quoted: 'Command: ls' }, 'No, wait')).toBe('Q1a (Q1a?): No, wait')
})

test("a blocked call's answer waits for the turn to end, and its question keeps its ID beside Claude's", async ($, on) => {
  const { panes, prompts, hold } = engine(on)
  const session = mock.session(on)
  // Stand in for the classifier, which gives no reason for a Write
  on('tool.judge', (_, e) => ({ decision: 'deny', reason: e.tool === 'Write' ? undefined : 'Unauthorized Access' }))
  // Haiku gives no summary, so a later block asks it again
  const asks: string[] = []
  on('model.complete', (_, e) => {
    asks.push(e.prompt)
    return { value: { isAnswered: false, reason: 'empty-reply', usage: USAGE } }
  })
  await drawBand($, true)
  // A call with a command but no description is named by its command,
  // and a call of no command by its input's fields, on one line
  const blocked = 'Allow the Bash call that auto mode blocked, "rm -rf build"?'
  const judge = () => $.tool.judge({ tool: 'Bash', input: { command: 'rm -rf build' }, tool_use_id: 't9' } as never)
  await judge()
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  const fetched = 'Allow the WebFetch call that auto mode blocked, "url: https://one.example.com, prompt: Read it"?'
  const fetch = { url: 'https://one.example.com', prompt: 'Read\n\nit' }
  await $.tool.judge({ tool: 'WebFetch', input: fetch, tool_use_id: 't7' } as never)
  // A call of no command shows its input as JSON,
  // and its description field is no description of Claude's, as it may hold what the call sends
  const write = { file_path: '/a.md', content: 'one\ntwo', description: 'Save the notes' }
  await $.tool.judge({ tool: 'Write', input: write, tool_use_id: 't8' } as never)
  const written =
    'Allow the Write call that auto mode blocked, "file_path: /a.md, content: one two, description: Save the notes"?'
  const drawn = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const command = (await drawn.find({ type: 'Text', text: 'Command: rm -rf build' }))?.text
  expect(command).toBe('Why auto mode blocked it: Unauthorized Access\nCommand: rm -rf build')
  expect(await drawn.find({ type: 'Text', text: `Q0b ${fetched}` })).toBeDefined()
  expect(await drawn.find({ type: 'Text', text: `Q0c ${written}` })).toBeDefined()
  const input = `Why auto mode blocked it: it gave no reason\nInput:\n${JSON.stringify(write, null, 2)}`
  expect((await drawn.find({ type: 'Text', text: 'Input:' }))?.text).toBe(input)
  await drawn.unmount()
  expect(asks[2]).toContain('Save the notes')
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't0',
    questions: [
      { id: 'Q0b', question: fetched, options: [], answer: '' },
      { id: 'Q0c', question: written, options: [], answer: '' },
    ],
  } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (1)")

  // A new question Claude passes in the same response, which knows no ID yet,
  // takes a number of its own
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't1',
    questions: [{ id: 'Q1', question: 'Which branch?', options: [] }],
  } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  // Passed again, it stays a blocked call's question
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't2',
    questions: [{ id: 'Q0a', question: blocked, options: ['Allow', "Don't allow"] }],
  } as never)

  // Its answer, sent while Claude works, waits for the turn to end,
  // and the press does not wait for it;
  // the kit shows no hook whether a prompt goes as the user's own act
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q0a:option:Allow' })
  const enter = hold()
  await ui.press({ key: 'Q0a:send' })
  // It keeps the call to quote, as it was passed again
  expect(prompts).toEqual([
    `Q0a (${blocked}): Allow. I allow this exact call, so make it again unchanged:\nCommand: rm -rf build`,
  ])
  expect(panes.get('questions')).toBe("Claude's Qs (1)")

  // The same call blocked again meanwhile adds no question, and Claude is told the answer comes
  await judge()
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
  expect(asks).toHaveLength(4)
  const last = session.appended().at(-1)?.message.content[0]
  expect(last?.type === 'text' ? last.text : '').toMatch(
    /has it answered in Claude's Qs as Q0a: .* The user answered "Allow", which comes as the user's prompt once the turn ends\.$/,
  )
  // A new question of Claude's keeps its own answer field while the answer waits
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't3',
    questions: [{ id: 'Q2', question: 'Which file?', options: [] }],
  } as never)
  expect(panes.get('questions')).toBe("Claude's Qs (2)")
  enter(undefined)
  await ui.unmount()
})

test('follow-ups passed together draw in the order passed, below the questions passed with them', () => {
  const mine = (id: string, answer: string) => ({ id, question: `${id}?`, options: [], isUsers: true, answer })
  const held = [mine('Q1', 'One.'), mine('Q2', 'Two.')].map(one => ({ ...one, askedAt: NOW }))
  const merged = mergedOf(
    held,
    [mine('Q2', 'Two, corrected.'), mine('Q1', 'One, corrected.'), mine('Q3', 'Three.')],
    NOW,
  )
  const where = (one: { id: string; place?: number }) => one.place ?? Number(one.id.slice(1))
  expect([...merged].sort((a, b) => where(a) - where(b)).map(one => one.id)).toEqual(['Q2', 'Q1', 'Q3'])
})

test("a rewound blocked call's question passed again stays the plugin's, and one reopened with no quote offers no Allow", () => {
  const blocked = {
    id: 'Q0a',
    header: 'Blocked',
    question: 'Allow the Bash call that auto mode blocked, "ls"?',
    options: [{ label: 'Allow' }, { label: "Don't allow" }],
    call: 'Bash 00',
    quoted: 'Command: ls',
    askedAt: NOW,
  }
  const { quoted, ...answered } = { ...blocked, answer: "Don't allow" }
  expect(quoted).toBe('Command: ls')
  // Reworded by the model after a rewind past it, it takes the answer alone, under its own number
  const passed = { id: 'Q0a', question: 'Allow ls?', options: [], answer: "Don't allow" }
  expect(mergedOf([{ ...blocked, isRewound: true }], [passed], NOW)).toEqual([answered])
  // Passed open again once its quote is gone, it offers no Allow, as Allow sends the call it quotes
  const reopened = mergedOf([answered], [{ id: 'Q0a', question: 'Allow ls?', options: [] }], NOW)
  expect(reopened).toEqual(
    [{ ...blocked, quoted: undefined, options: [{ label: "Don't allow" }] }].map(one => {
      const { quoted: _, ...kept } = one
      return kept
    }),
  )
})

test('a table reads its cells, its code blocks and its ends as Markdown does', () => {
  const gridOf = (text: string, columns = 200) => piecesOf(text, columns, true).filter(piece => piece.isGrid)
  const table = (row: string) => `| A | B |\n|---|---|\n${row}`
  // A link's target may hold a pair of parentheses, as a wiki's does
  const linked = gridOf(table('| a | [Wiki](https://example.com/Wiki_(test)) |'))[0]?.runs ?? []
  expect(linked.find(run => run.href !== undefined)).toEqual({ text: 'Wiki', href: 'https://example.com/Wiki_(test)' })
  // An escaped mark draws as itself,
  // and underscores mark emphasis only where no letter stands next to them
  const marked = gridOf(table('| \\*text\\* | _word_ snake_case_name |'))[0]?.runs ?? []
  expect(marked.some(run => run.text.includes('*text*') && run.isItalic === undefined)).toBe(true)
  expect(marked.filter(run => run.isItalic).map(run => run.text)).toEqual(['word'])
  expect(marked.some(run => run.text.includes('snake_case_name'))).toBe(true)
  // A table in a code block stays Markdown, whatever its fence's marks and length,
  // and so does one indented as code
  const fenced = [
    `\`\`\`\`\n\`\`\`\n${table('| 1 | 2 |')}\n\`\`\`\n\`\`\`\``,
    `~~~\n\`\`\`\n${table('| 1 | 2 |')}\n~~~`,
    `Text\n\n    ${table('| 1 | 2 |').replace(/\n/g, '\n    ')}`,
  ]
  for (const text of fenced) expect(gridOf(text)).toEqual([])
  // A table ends where another block starts, as a heading does, which keeps its pipe
  const ended = piecesOf(`${table('| 1 | 2 |')}\n# Compare a | b`, 200, true)
  expect(ended.map(piece => piece.isGrid)).toEqual([true, false])
  expect(ended[1]?.text).toBe('# Compare a | b')
  // An escaped pipe at the end of a row with no outer pipes stays in its cell
  expect(gridOf('A | B\n--- | ---\nx | y\\|')[0]?.text).toContain('y|')
  // A table of headings alone, too wide for the columns, lists its headings
  expect(piecesOf('| Averyveryverylongheading | B |\n|---|---|', 18, true)).toEqual([
    { isGrid: false, text: '- Averyveryverylongheading\n- B' },
  ])
  // A mark that combines with a letter of another style pads its line as the terminal draws it
  expect(gridOf(table('| ab**e**́ | x |'))).toHaveLength(1)
  // A tab parts the words of a cell as a space does
  expect(gridOf(table('| aaaaa\tbbbbb | c |'), 18)).toHaveLength(1)
})

test('the tool leaves out a question of no ID like Q1, says so, and refuses a call of none such or from a subagent', async ($, on) => {
  const { panes } = engine(on)
  await drawBand($, true)
  const run = (questions: object[], more: object = {}) =>
    $.tool.run({ tool: TOOL, tool_use_id: 't1', questions, ...more } as never)
  const odd = { id: 'constructor', question: 'Which?', options: [{ label: 'A' }] }
  expect(((await run([odd])) as { deny?: string }).deny).toContain('No question passed reads, as each needs an ID')
  expect(panes.has('questions')).toBe(false)
  const ran = await run([odd, { ...QUESTIONS[0], id: 'Q9007199254740992' }, { ...QUESTIONS[0] }])
  expect(String(ran.result)).toBe(
    "Claude's Qs shows 1 to answer: Q1. Left out 2 of the questions passed, " +
      'as each needs an ID such as `Q1`, kept for the whole conversation, and a question, and no ID comes twice. ' +
      'A new question takes Q2.',
  )
  const refused = await run([{ ...QUESTIONS[1] }], { agentId: 'a1' })
  expect((refused as { deny?: string }).deny).toContain('from the main conversation alone')
  expect(panes.get('questions')).toBe("Claude's Qs (1)")
})

test('a list put back opens again a question whose answer had yet to enter, and offers no Allow with no quote', () => {
  const sent = { ...QUESTIONS[0], askedAt: NOW, answer: 'Classic', isSent: true, isEntering: true }
  const blocked = {
    id: 'Q0a',
    header: 'Blocked',
    question: 'Allow the Bash call that auto mode blocked, "ls"?',
    options: [{ label: 'Allow' }, { label: "Don't allow" }],
    call: 'Bash 00',
    askedAt: NOW,
  }
  const kept = [sent, { ...QUESTIONS[2], askedAt: NOW }, blocked]
  expect(restoredOf({ shape: 'questions-3', value: kept })).toEqual([
    { ...QUESTIONS[0], askedAt: NOW },
    { ...QUESTIONS[2], askedAt: NOW },
    { ...blocked, options: [{ label: "Don't allow" }] },
  ])
  expect(restoredOf({ shape: 'questions-2', value: kept })).toEqual([])
})

test('an answer on its way stays with the question it answers, and changes nothing once its conversation ended', async ($, on) => {
  const { hold, nextOpen } = engine(on)
  on('session.end', () => ({ sessionId: 's1' }))
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [QUESTIONS[0]] } as never)
  let ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q1:option:Classic' })
  let enter = hold()
  let retitled = nextOpen()
  let pressed = ui.press({ key: 'Q1:send' })
  await retitled
  // The question passed in other words while the answer is on its way stays open
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [{ ...QUESTIONS[0], question: 'Which one?' }] } as never)
  expect(await ui.find({ type: 'Button', key: 'Q1:send' })).toBeDefined()
  enter(undefined)
  await pressed
  await ui.unmount()

  // An answer refused once its conversation ended puts nothing back in the next one's question
  await $.session.end({ reason: 'clear' } as never)
  await $.tool.run({ tool: TOOL, tool_use_id: 't3', questions: [QUESTIONS[0]] } as never)
  ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q1:option:Classic' })
  enter = hold()
  retitled = nextOpen()
  pressed = ui.press({ key: 'Q1:send' })
  await retitled
  await $.session.end({ reason: 'clear' } as never)
  await $.tool.run({ tool: TOOL, tool_use_id: 't4', questions: [QUESTIONS[0]] } as never)
  enter('the session is stopping')
  await pressed
  expect((await ui.find({ type: 'Button', key: 'Q1:option:Classic' }))?.text).toBe('( ) Classic')
  await ui.unmount()
})

test("a question's picks go once its way of picking or what an option means changes", async ($, on) => {
  engine(on)
  await drawBand($, true)
  const pass = (questions: object[]) => $.tool.run({ tool: TOOL, tool_use_id: 't1', questions } as never)
  await pass([{ ...QUESTIONS[1] }])
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  await ui.press({ key: 'Q2:option:Hotkeys' })
  await ui.press({ key: 'Q2:option:Chips' })
  const options = [{ label: 'Hotkeys', description: 'Keys of their own' }, { label: 'Chips' }, { label: 'Colors' }]
  await pass([{ ...QUESTIONS[1], options }])
  expect((await ui.find({ type: 'Button', key: 'Q2:option:Hotkeys' }))?.text).toBe('[ ] Hotkeys')
  expect((await ui.find({ type: 'Button', key: 'Q2:option:Chips' }))?.text).toBe('[✔] Chips')
  await pass([{ ...QUESTIONS[1], options, multiSelect: false }])
  expect((await ui.find({ type: 'Button', key: 'Q2:option:Chips' }))?.text).toBe('( ) Chips')
  await ui.unmount()
})

test('a question with fewer hotkeys than options keeps them, and takes the keys freed later', async ($, on) => {
  engine(on)
  await drawBand($, true)
  const asked = (n: number) => ({ id: `Q${n}`, question: `Q${n}?`, options: ['A', 'B', 'C', 'D'] })
  await $.tool.run({
    tool: TOOL,
    tool_use_id: 't1',
    questions: Array.from({ length: 9 }, (_, i) => asked(i + 1)),
  } as never)
  const ui = await $.ui.mount({ ...PANE, surface: 'terminal' })
  const keysOf = async () =>
    Promise.all(
      ['A', 'B', 'C', 'D'].map(
        async label => (await ui.find({ type: 'Button', key: `Q1:option:${label}` }))?.props.hotkey,
      ),
    )
  expect(await keysOf()).toEqual(['x', 'y', 'z', undefined])
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [{ ...asked(9), answer: 'A' }] } as never)
  expect(await keysOf()).toEqual(['x', 'y', 'z', '1'])
  await ui.unmount()
})

test('a question too big for its pane leaves the others drawn, and /questions counts an answer Claude owes', async ($, on) => {
  engine(on)
  on('session.end', () => ({ sessionId: 's1' }))
  await drawBand($, true)
  const mine = (id: string, answer?: string) => ({ id, question: `${id}?`, options: [], isUsers: true, answer })
  // A table too wide for the pane draws as a grid far bigger than its Markdown
  const table = `| ${'word '.repeat(14).trim()} |\n|---|\n${'| x |\n'.repeat(800)}`
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: [mine('Q1', 'Short.'), mine('Q2', table)] } as never)
  const users = await $.ui.mount({ ...PANE, requestId: 'questions-users', surface: 'terminal' })
  expect(await users.find({ type: 'Markdown', text: 'Short.' })).toBeDefined()
  await users.unmount()
  await $.session.end({ reason: 'clear' } as never)
  await $.tool.run({ tool: TOOL, tool_use_id: 't2', questions: [mine('Q3')] } as never)
  const run = await $.command.run({ command: 'questions', presentation: { isFullscreen: true, columns: 200 } } as never)
  expect(run.text).toContain('The panes are open.')
})

test('the note that the panes are not shown waits for a prompt that enters', async ($, on) => {
  const { notes, setPlaced, hold } = engine(on)
  await drawBand($, true)
  await $.tool.run({ tool: TOOL, tool_use_id: 't1', questions: QUESTIONS.slice(0, 1) } as never)
  setPlaced(false)
  await drawBand($, false)
  const refuse = hold()
  const dropped = $.prompt.submit({ text: 'Go on.' } as never)
  refuse('stopped')
  await dropped.catch(() => undefined)
  hold()(undefined)
  await $.prompt.submit({ text: 'And on.' } as never)
  const note =
    "The question panes are not shown, as they work only in Claude Code's fullscreen renderer, " +
    'so these questions are still to answer: Q1.'
  expect(notes).toEqual([[note], [note]])
})
