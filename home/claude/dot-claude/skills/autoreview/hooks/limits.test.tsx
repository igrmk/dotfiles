import { expect, test } from 'claude-code/testing'
import { checkCodexLimit, checkLimits, forgetEnded } from './register'
import type { CodexLimitFile, LimitFile, LimitIo } from './register'

// The usage limits' notices against a store and a prompt of the test's own,
// with every notice entering unless told otherwise
const now = Date.parse('2026-12-06T12:00:00Z')
const HOUR = 3600000
const path = '/repo/.claude/reviews/work.review'

function fake(isEntering = true) {
  const store = new Map<string, string>()
  const sent: string[] = []
  // The time as a notice settles, that of the check unless told otherwise
  const clock = { at: now, lag: 0 }
  const io: LimitIo = {
    get: async key => store.get(key),
    set: async (key, value) => void store.set(key, value),
    submit: async text => {
      sent.push(text)
      return isEntering
    },
    log: () => undefined,
    now: async () => clock.at + clock.lag,
    telling: new Set(),
    retryAt: new Map(),
  }
  // Check the limits at a time, and wait for the notices it sent to settle
  const check = async (file: Partial<LimitFile>, windows: Parameters<typeof checkLimits>[2], at = now) => {
    clock.at = at
    await Promise.all(await checkLimits(io, { path, isPaused: false, ...file }, windows, at))
  }
  return { io, store, sent, check, clock }
}

const week = (percentUsed: number, resetsAt = now + 72 * HOUR) => ({ kind: 'seven_day', percentUsed, resetsAt })
const fiveHour = (percentUsed: number, resetsAt = now + HOUR) => ({ kind: 'five_hour', percentUsed, resetsAt })
// The windows end as those readings give it, unless told otherwise
const pause = (
  name: string,
  percent: number,
  limit: number,
  end = name === 'weekly' ? '2026-12-09T12:00:00Z' : '2026-12-06T13:00:00Z',
) =>
  `The plan's ${name} usage is at ${percent}%, at the review's ${name} limit of ${limit}% until ${end}: ` +
  'pause the review, per the autoreview skill.'
const ANEW =
  'The 5-hour window whose limit paused the review has started anew: resume the review, per the autoreview skill.'

// Wait for what a check does before its notice enters, or fail
async function until(isDone: () => boolean) {
  for (let i = 0; !isDone(); i++) {
    if (i === 1000) throw new Error('it never came')
    await Promise.resolve()
  }
}

test('a window that reaches its share tells this session once', async () => {
  const { sent, check } = fake()
  await check({ weekLimit: 80 }, [week(81), fiveHour(99)])
  await check({ weekLimit: 80 }, [week(82), fiveHour(99)], now + 1000)
  expect(sent).toEqual([pause('weekly', 81, 80)])
})

test('a window whose resets are given a little apart around the hour tells this session once', async () => {
  const { sent, check } = fake()
  for (const off of [1, -1, -900]) await check({ fiveHourLimit: 90 }, [fiveHour(95, now + HOUR + off)])
  expect(sent).toEqual([pause('5-hour', 95, 90)])
})

test('a window whose reset no reading gives tells this session with no end', async () => {
  const { sent, check } = fake()
  await check({ fiveHourLimit: 0 }, [{ kind: 'five_hour', percentUsed: 0 }])
  expect(sent).toEqual([pause('5-hour', 0, 0).replace(/ until .*Z/, '')])
})

test('a window under its share, or with none, tells nothing', async () => {
  const { sent, check } = fake()
  await check({ weekLimit: 80 }, [week(79), fiveHour(99)])
  expect(sent).toEqual([])
})

test('a notice that did not enter goes again a minute later', async () => {
  const { sent, check } = fake(false)
  await check({ weekLimit: 80 }, [week(81)])
  await check({ weekLimit: 80 }, [week(81)], now + 30000)
  expect(sent).toHaveLength(1)
  await check({ weekLimit: 80 }, [week(81)], now + 61000)
  expect(sent).toHaveLength(2)
})

test('a limit reached while the user has the review paused is kept as told, so their resume holds', async () => {
  const { sent, check } = fake()
  await check({ weekLimit: 80, isPaused: true }, [week(85)])
  // The user resumes the review past the limit
  await check({ weekLimit: 80 }, [week(85)], now + 1000)
  expect(sent).toEqual([])
  // A share set anew tells it
  await check({ weekLimit: 84 }, [week(85)], now + 2000)
  expect(sent).toEqual([pause('weekly', 85, 84)])
})

test('a pause at the 5-hour limit resumes once, when its window starts anew', async () => {
  const { sent, check } = fake()
  await check({ fiveHourLimit: 90 }, [fiveHour(92)])
  const paused = { fiveHourLimit: 90, isPaused: true, pausedWindow: 'five_hour' }
  await check(paused, [fiveHour(95)], now + 1000)
  expect(sent).toEqual([pause('5-hour', 92, 90)])
  await check(paused, [fiveHour(2, now + 6 * HOUR)], now + 2 * HOUR)
  await check(paused, [fiveHour(3, now + 6 * HOUR)], now + 2 * HOUR + 1000)
  expect(sent).toEqual([pause('5-hour', 92, 90), ANEW])
})

test('a 5-hour pause resumes once its share is raised above the usage, or taken out', async () => {
  for (const [limit, text] of [
    [95, "The plan's 5-hour usage is at 92%, under the review's 5-hour limit of 95%: resume the review, per the autoreview skill."],
    [undefined, "The review's 5-hour limit is off: resume the review, per the autoreview skill."],
  ] as const) {
    const { sent, check } = fake()
    await check({ fiveHourLimit: 90 }, [fiveHour(92)])
    await check({ fiveHourLimit: limit, isPaused: true, pausedWindow: 'five_hour' }, [fiveHour(92)], now + 1000)
    expect(sent).toEqual([pause('5-hour', 92, 90), text])
  }
})

test('a reading under the share a 5-hour pause was told at resumes nothing while the share stands', async () => {
  const { sent, check } = fake()
  await check({ fiveHourLimit: 90 }, [fiveHour(92)])
  // A reading measured late, before the usage reached the share
  await check({ fiveHourLimit: 90, isPaused: true, pausedWindow: 'five_hour' }, [fiveHour(85)], now + 1000)
  expect(sent).toEqual([pause('5-hour', 92, 90)])
})

test('a 5-hour pause that took the weekly pause\'s place tells the weekly pause again at its reset', async () => {
  // Both limits are reached at once, and the session applies the 5-hour notice last,
  // so the review stays paused at the 5-hour limit while the week is at its limit too
  const { sent, check } = fake()
  const limits = { weekLimit: 80, fiveHourLimit: 90 }
  await check(limits, [week(85), fiveHour(95)])
  expect(sent).toEqual([pause('weekly', 85, 80), pause('5-hour', 95, 90)])
  const paused = { ...limits, isPaused: true, pausedWindow: 'five_hour' }
  await check(paused, [week(85), fiveHour(96)], now + 1000)
  // The 5-hour window starts anew while the week stays at its limit
  await check(paused, [week(86), fiveHour(2, now + 6 * HOUR)], now + 2 * HOUR)
  await check(paused, [week(86), fiveHour(3, now + 6 * HOUR)], now + 2 * HOUR + 1000)
  expect(sent).toEqual([pause('weekly', 85, 80), pause('5-hour', 95, 90), pause('weekly', 86, 80)])
})

test('a window that reaches its limit during the other window\'s pause tells its notice all the same', async () => {
  // The session then sets `paused` to that window's, or to `"user"` with `pausedBy`,
  // per the skill's "Usage limits" section
  const { sent, check } = fake()
  await check({ fiveHourLimit: 90 }, [week(50), fiveHour(95)])
  const paused = { weekLimit: 80, fiveHourLimit: 90, isPaused: true, pausedWindow: 'five_hour' }
  await check(paused, [week(85), fiveHour(96)], now + 1000)
  expect(sent).toEqual([pause('5-hour', 95, 90), pause('weekly', 85, 80)])
})

test('a window reached while the other\'s notice has entered, before its pause is written, takes its place', async () => {
  // The session has the 5-hour notice but has not yet written its pause
  // when the week reaches its limit
  const { store, check } = fake()
  const limits = { weekLimit: 80, fiveHourLimit: 90 }
  await check(limits, [week(50), fiveHour(95)])
  await check(limits, [week(85), fiveHour(96)], now + 1000)
  expect(store.get(`seven_dayTookFrom:${path}`)).toBe(`five_hour:80:${Math.round((now + 72 * HOUR) / HOUR)}`)
})

test('a poll that finds the review paused ends the link of the notice that paused it', async () => {
  // The user then resumes the review past the 5-hour limit, and the week reaches its own,
  // whose notice so takes no pause's place
  const { store, sent, check } = fake()
  const limits = { weekLimit: 80, fiveHourLimit: 90 }
  await check(limits, [week(50), fiveHour(95)])
  await check({ ...limits, isPaused: true, pausedWindow: 'five_hour' }, [week(50), fiveHour(95)], now + 1000)
  await check(limits, [week(85), fiveHour(96)], now + 2000)
  expect(sent).toEqual([pause('5-hour', 95, 90), pause('weekly', 85, 80)])
  expect(store.get(`seven_dayTookFrom:${path}`)).toBe('')
})

test('a limit kept during the user\'s pause, which the user resumed past, stays past at a later 5-hour reset', async () => {
  const { sent, check } = fake()
  const limits = { weekLimit: 80, fiveHourLimit: 90 }
  await check({ ...limits, isPaused: true }, [week(85), fiveHour(50)])
  // The user resumes the review past the weekly limit, and later the 5-hour limit pauses it
  await check(limits, [week(85), fiveHour(50)], now + 1000)
  await check(limits, [week(85), fiveHour(95)], now + 2000)
  const paused = { ...limits, isPaused: true, pausedWindow: 'five_hour' }
  await check(paused, [week(85), fiveHour(96)], now + 3000)
  await check(paused, [week(85), fiveHour(2, now + 6 * HOUR)], now + 2 * HOUR)
  expect(sent).toEqual([pause('5-hour', 95, 90), ANEW])
})

// What the end of a review calls
const ENGINE = {
  store: { delete: async () => ({ isDeleted: true, version: 0 }) },
  process: { run: async () => ({ exitCode: 0 }) },
} as unknown as Parameters<typeof forgetEnded>[0]

test('a notice that enters after the review ended stores none of its keys', async () => {
  const { io, store, check } = fake()
  let enter: (() => void) | undefined
  io.submit = () => new Promise(resolve => (enter = () => resolve(true)))
  const checked = check({ weekLimit: 80 }, [week(81)])
  await until(() => enter !== undefined)
  await forgetEnded(ENGINE, path)
  enter?.()
  await checked
  expect([...store.keys()].filter(key => key.includes('LimitTold'))).toEqual([])
})

test('a limit set back after a change under a resumed review tells its notice again', async () => {
  for (const between of [90, undefined]) {
    const { sent, check } = fake()
    await check({ weekLimit: 80 }, [week(82)])
    await check({ weekLimit: 80, isPaused: true }, [week(82)], now + 1000)
    // The user resumes the review past the limit, which holds while the limit stands
    await check({ weekLimit: 80 }, [week(82)], now + 2000)
    expect(sent).toHaveLength(1)
    await check({ weekLimit: between }, [week(82)], now + 3000)
    await check({ weekLimit: 80 }, [week(82)], now + 4000)
    expect(sent).toEqual([pause('weekly', 82, 80), pause('weekly', 82, 80)])
  }
})

test('a limit taken out resumes the review with no reading of its window', async () => {
  const { sent, check } = fake()
  await check({ weekLimit: 80 }, [week(82)])
  for (const at of [1000, 2000]) await check({ isPaused: true, pausedWindow: 'seven_day' }, [], now + at)
  expect(sent.slice(1)).toEqual(["The review's weekly limit is off: resume the review, per the autoreview skill."])
})

test('a notice whose submission fails goes again a minute later', async () => {
  const { io, sent, check } = fake()
  io.submit = async text => {
    sent.push(text)
    throw new Error('refused')
  }
  for (const [at, count] of [[0, 1], [3000, 1], [61000, 2]] as const) {
    await check({ weekLimit: 80 }, [week(81)], now + at)
    expect(sent).toHaveLength(count)
  }
})

test('a notice that takes long to be refused goes again a minute after that', async () => {
  for (const isFailing of [false, true]) {
    const { io, sent, check, clock } = fake()
    io.submit = async text => {
      sent.push(text)
      if (isFailing) throw new Error('refused')
      return false
    }
    // Refused 61 seconds after it was sent
    clock.lag = 61000
    for (const [at, count] of [[0, 1], [62000, 1], [120000, 1], [122000, 2]] as const) {
      await check({ weekLimit: 80 }, [week(81)], now + at)
      expect(sent).toHaveLength(count)
    }
  }
})

test("a limit set back after a change during the other window's pause tells its notice again", async () => {
  const { sent, check } = fake()
  await check({ weekLimit: 80 }, [week(82)])
  await check({ weekLimit: 80, isPaused: true }, [week(82)], now + 1000)
  // The user resumes the review past the limit, and the 5-hour limit pauses it
  await check({ weekLimit: 80, fiveHourLimit: 90 }, [week(82), fiveHour(92)], now + 2000)
  const paused = { fiveHourLimit: 90, isPaused: true, pausedWindow: 'five_hour' }
  const readings = [week(82), fiveHour(92)]
  await check({ ...paused, weekLimit: 80 }, readings, now + 3000)
  expect(sent).toEqual([pause('weekly', 82, 80), pause('5-hour', 92, 90)])
  await check({ ...paused, weekLimit: 90 }, readings, now + 4000)
  await check({ ...paused, weekLimit: 80 }, readings, now + 5000)
  expect(sent.slice(2)).toEqual([pause('weekly', 82, 80)])
})

// The limit of Codex's plan at 66%, off autoresume, while the review runs with a Codex reviewer
// and another, but for what a check says of the settings file then
const A = { name: 'rw-a' }
const G = { name: 'rw-g', isCodex: true }
const H = { name: 'rw-h', isCodex: true }
const RESET = now + 72 * HOUR
const NEXT_WEEK = now + 80 * HOUR
const NEXT_RESET = now + 240 * HOUR
type Entry = CodexLimitFile['settingsReviewers'][number]
const byUser = (one: Entry) => ({ ...one, paused: true })
// One paused at the limit, and one that the user then resumed
const past = (one: Entry, limitEnd = '2026-12-09T12:00:00Z') => ({ ...one, limitEnd })
const atLimit = (one: Entry) => ({ ...past(one), paused: true, isAtLimit: true })
const RUNS = { settingsReviewers: [A, G] }
const BOTH = { settingsReviewers: [A, G, H] }
const HELD = { settingsReviewers: [A, atLimit(G)] }
const AUTO = { autoresume: { codex: true } }
const LIFTS = { ...HELD, ...AUTO }
function fakeCodex(isEntering = true) {
  const { io, sent, clock } = fake(isEntering)
  const off = { path, isPaused: false, codexLimit: 66, autoresume: { codex: false }, ...RUNS }
  // Check a reading at a time, its week resetting in three days unless told otherwise
  const check = async (
    file: Partial<CodexLimitFile>,
    percentUsed: number | null,
    at = now,
    resetsAt = RESET,
  ) => {
    clock.at = at
    const week = percentUsed === null ? null : { percentUsed, resetsAt }
    await Promise.all(await checkCodexLimit(io, { ...off, ...file }, week, at))
  }
  return { io, sent, check }
}
const codexPause = (percent: number, limit = 66, names = 'rw-g', end = '2026-12-09T12:00:00Z') =>
  `The weekly usage of Codex's plan is at ${percent}%, at the review's Codex limit of ${limit}% ` +
  `until ${end}: pause ${names}, per the autoreview skill.`
const codexUnder = (percent: number, limit = 66, names = 'rw-g') =>
  `The weekly usage of Codex's plan is at ${percent}%, ` +
  `under the review's Codex limit of ${limit}%: have ${names} go on, per the autoreview skill.`
const CODEX_OFF = "The review's Codex limit is off: have rw-g go on, per the autoreview skill."

test("the week of Codex's plan that reaches its share tells this session, and again an hour later", async () => {
  const { sent, check } = fakeCodex()
  await check({}, null)
  await check({}, 65)
  expect(sent).toEqual([])
  await check({}, 66)
  for (const at of [0, HOUR - 1]) await check({}, 70, now + at)
  expect(sent).toEqual([codexPause(66)])
  await check({}, 71, now + HOUR)
  expect(sent.slice(1)).toEqual([codexPause(71)])
  // The last reading of a week that has ended counts for nothing
  await check({}, 72, NEXT_WEEK)
  await check({}, 67, NEXT_WEEK, NEXT_RESET)
  expect(sent.slice(2)).toEqual([codexPause(67, 66, 'rw-g', '2026-12-16T12:00:00Z')])
})

test("a pause at Codex's limit gives the last full second of its week", async () => {
  for (const [resetsAt, end] of [
    [RESET + 999, '2026-12-09T12:00:00Z'],
    [RESET - 1,   '2026-12-09T11:59:59Z'],
  ] as const) {
    const { sent, check } = fakeCodex()
    await check({}, 70, now, resetsAt)
    expect(sent).toEqual([codexPause(70, 66, 'rw-g', end)])
  }
})

for (const [name, file] of [
  ['a review with no Codex reviewer', { settingsReviewers: [A] }],
  ['no limit',                        { codexLimit: undefined }],
] as [string, Partial<CodexLimitFile>][]) {
  test(`the usage of Codex's plan tells nothing with ${name}, until there is one`, async () => {
    const { sent, check } = fakeCodex()
    await check(file, 99)
    expect(sent).toEqual([])
    await check({}, 99)
    expect(sent).toEqual([codexPause(99)])
  })
}

test("no notice of Codex's limit goes while one is on its way", async () => {
  const { io, sent, check } = fakeCodex()
  const enters: (() => void)[] = []
  io.submit = text => new Promise(resolve => (sent.push(text), enters.push(() => resolve(true))))
  const first = check({}, 70)
  await until(() => enters.length === 1)
  await check(BOTH, 70)
  expect(sent).toEqual([codexPause(70)])
  enters[0]?.()
  await first
  // One that means others then goes at once
  const second = check(BOTH, 71)
  await until(() => enters.length === 2)
  expect(sent.slice(1)).toEqual([codexPause(71, 66, 'rw-g, rw-h')])
  enters[1]?.()
  await second
})

// A notice of Codex's limit waits, is checked at the time given, then enters,
// and the next check comes two hours after that one.
// It goes again an hour after that next check,
// or at once when the one before found it no longer due, or its week over
const LATER = now + 2 * HOUR
const EARLY_RESET = LATER + 168 * HOUR
const NOT_G = { settingsReviewers: [A] }
const BY_USER = { settingsReviewers: [A, byUser(G)] }
for (const [name, first, file, percent, at, resetsAt, isAtOnce, end] of [
  ['an hour after it is found entered',  {},    {},      72,   LATER,     RESET,       false, '2026-12-09T12:00:00Z'],
  ['at once, its reviewer paused then',  {},    BY_USER, 72,   LATER,     RESET,       true,  '2026-12-09T12:00:00Z'],
  ['at once, its reviewer dropped then', {},    NOT_G,   null, LATER,     RESET,       true,  '2026-12-09T12:00:00Z'],
  ['at once, its week over then',        {},    {},      72,   NEXT_WEEK, NEXT_RESET,  true,  '2026-12-16T12:00:00Z'],
  ['at once, its week cut short then',   {},    {},      72,   LATER,     EARLY_RESET, true,  '2026-12-13T14:00:00Z'],
  ['at once, autoresume off then',       LIFTS, HELD,    60,   LATER,     RESET,       true,  undefined],
] as [string, Partial<CodexLimitFile>, Partial<CodexLimitFile>, number | null, number, number, boolean, string?][]) {
  test(`a notice of Codex's limit that waited goes again ${name}`, async () => {
    const { io, sent, check } = fakeCodex()
    const { submit } = io
    let enter: (() => void) | undefined
    io.submit = text => new Promise(resolve => (sent.push(text), (enter = () => resolve(true))))
    const sending = check(first, first === LIFTS ? 60 : 70)
    await until(() => enter !== undefined)
    await check(file, percent, at, resetsAt)
    enter?.()
    await sending
    io.submit = submit
    const last = first === LIFTS ? 61 : 73
    const next = at + 2 * HOUR
    for (const later of [0, HOUR - 1]) await check(first, last, next + later, resetsAt)
    expect(sent).toHaveLength(isAtOnce ? 2 : 1)
    await check(first, last, next + HOUR, resetsAt)
    expect(sent.slice(1)).toEqual([end === undefined ? codexUnder(last) : codexPause(last, 66, 'rw-g', end)])
  })
}

test("a pause at Codex's limit goes again an hour after it is found entered, or at once in a week begun early", async () => {
  const { sent, check } = fakeCodex()
  // Found entered a minute after each sending, the week's end varying by seconds
  for (const [minutes, percent, off] of [
    [0,  70, 0],
    [1,  70, 2000],
    [31, 70, -2000],
    [60, 70, 2000],
    [61, 71, 2000],
    [62, 71, -2000],
  ] as const) await check({}, percent, now + (minutes * HOUR) / 60, RESET + off)
  expect(sent).toEqual([codexPause(70), codexPause(71, 66, 'rw-g', '2026-12-09T12:00:02Z')])
  await check({}, 72, LATER, EARLY_RESET)
  expect(sent.slice(2)).toEqual([codexPause(72, 66, 'rw-g', '2026-12-13T14:00:00Z')])
})

test("a notice of Codex's limit that did not enter goes again a minute later, for those it then means", async () => {
  const { sent, check } = fakeCodex(false)
  await check(BOTH, 70)
  await check(BOTH, 70, now + 30000)
  expect(sent).toEqual([codexPause(70, 66, 'rw-g, rw-h')])
  await check(BOTH, 71, now + 61000)
  await check({ settingsReviewers: [A, byUser(G), H] }, 72, now + 90000)
  expect(sent.slice(1)).toEqual([codexPause(71, 66, 'rw-g, rw-h')])
  await check({ settingsReviewers: [A, byUser(G), H] }, 72, now + 122000)
  expect(sent.slice(2)).toEqual([codexPause(72, 66, 'rw-h')])
})

test("a Codex reviewer that the user resumed past Codex's limit runs on until its week ends", async () => {
  const { sent, check } = fakeCodex()
  const resumed = { settingsReviewers: [A, past(G)] }
  for (const [percent, at, resetsAt] of [
    [70, now,          RESET],
    [98, RESET - HOUR, RESET + 59000],
    [99, RESET - HOUR, RESET - 59000],
    [99, RESET,        RESET + 1000],
  ] as const) await check(resumed, percent, at, resetsAt)
  expect(sent).toEqual([])
  // Also when the new week begins early
  const early = fakeCodex()
  await early.check(resumed, 98, RESET - 2 * HOUR)
  await early.check(resumed, 67, RESET - HOUR, NEXT_RESET - HOUR)
  expect(early.sent).toEqual([codexPause(67, 66, 'rw-g', '2026-12-16T11:00:00Z')])
})

test("a Codex reviewer is told of at Codex's limit beside one resumed past it, or with no end of that week", async () => {
  const others = ['Thursday', '2027', '2026-12-09T11:59:00Z', '2026-12-09T12:01:00Z'].map(end => [A, past(G, end)])
  for (const settingsReviewers of [[A, past(H), G], ...others]) {
    const { sent, check } = fakeCodex()
    await check({ settingsReviewers }, 70)
    expect(sent).toEqual([codexPause(70)])
  }
})

test("Codex's limit reached in a pause of the review is told once it runs, but not of one paused then", async () => {
  const { sent, check } = fakeCodex()
  await check({ isPaused: true, settingsReviewers: [A, atLimit(G), H] }, 70)
  expect(sent).toEqual([])
  await check({ settingsReviewers: [A, past(G), H] }, 70)
  expect(sent).toEqual([codexPause(70, 66, 'rw-h')])
})

// What lifts a pause at Codex's limit with autoresume on, by the settings file and the reading then
for (const [name, file, percent, at, resetsAt, text] of [
  ['as its week ends',                 {},                        70,   NEXT_WEEK, undefined,   codexUnder(0)],
  ['as a reading of a new week comes', {},                        1,    NEXT_WEEK, NEXT_RESET,  codexUnder(1)],
  ['as a new week begins early',       {},                        0,    LATER,     EARLY_RESET, codexUnder(0)],
  ['at a share above the usage',       { codexLimit: 80 },        70,   now,       undefined,   codexUnder(70, 80)],
  ['at a reading under the share',     {},                        60,   now,       undefined,   codexUnder(60)],
  ['with the share taken out',         { codexLimit: undefined }, 70,   now,       undefined,   CODEX_OFF],
  ['so too with no reading',           { codexLimit: undefined }, null, now,       undefined,   CODEX_OFF],
] as [string, Partial<CodexLimitFile>, number | null, number, number | undefined, string][]) {
  test(`a pause at Codex's limit lifts once ${name}, with autoresume on and the review running`, async () => {
    const { sent, check } = fakeCodex()
    await check({}, 70)
    await check({ ...HELD, ...file }, percent, at, resetsAt)
    await check({ ...LIFTS, ...file, isPaused: true }, percent, at, resetsAt)
    expect(sent).toEqual([codexPause(70)])
    await check({ ...LIFTS, ...file }, percent, at, resetsAt)
    // Also past a pause of the review, once
    await check({ ...LIFTS, ...file, isPaused: true }, percent, at, resetsAt)
    await check({ ...LIFTS, ...file }, percent, at, resetsAt)
    expect(sent.slice(1)).toEqual([text])
    // The share set back, or the usage back at it, tells the pause again, and it lifts in turn
    const weekEnd = at < RESET ? (resetsAt ?? RESET) : NEXT_RESET
    await check({}, 75, at, weekEnd)
    await check(LIFTS, 60, at, weekEnd)
    const end = new Date(weekEnd).toISOString().replace('.000', '')
    expect(sent.slice(2)).toEqual([codexPause(75, 66, 'rw-g', end), codexUnder(60)])
  })
}

// What leaves such a pause as it is
for (const [name, file, percent, at, resetsAt] of [
  ['a share raised to under the usage',     { codexLimit: 69 },                    70,   now,       undefined],
  ['a new week that has reached the share', {},                                    67,   NEXT_WEEK, NEXT_RESET],
  ['no reading',                            {},                                    null, now,       undefined],
  ['a new week, when the user paused them', { settingsReviewers: [A, byUser(G)] }, 1,    NEXT_WEEK, NEXT_RESET],
] as [string, Partial<CodexLimitFile>, number | null, number, number | undefined][]) {
  test(`a pause at Codex's limit stays with ${name}`, async () => {
    const { sent, check } = fakeCodex()
    await check({}, 70)
    await check({ ...LIFTS, ...file }, percent, at, resetsAt)
    expect(sent).toEqual([codexPause(70)])
  })
}

test("the notice that lifts a pause at Codex's limit goes again once it was no longer due", async () => {
  // With autoresume off, also with no reading, or the usage at the limit,
  // and in a pause of the review alike
  for (const [file, percent] of [
    [HELD,                        60],
    [HELD,                        null],
    [LIFTS,                       70],
    [{ ...HELD, isPaused: true }, 60],
  ] as const) {
    const { sent, check } = fakeCodex()
    await check(LIFTS, 60)
    await check(file, percent)
    await check(LIFTS, 61)
    expect(sent).toEqual([codexUnder(60), codexUnder(61)])
  }
})

test("the notice that lifts a pause at Codex's limit as its week ends goes again an hour after it is found entered", async () => {
  const { sent, check } = fakeCodex()
  await check(LIFTS, 70, RESET)
  // A reading of the new week alone doesn't have it go again
  const found = RESET + 180000
  for (const [percent, at] of [[0, found], [1, found + HOUR - 1]] as const) await check(LIFTS, percent, at, NEXT_RESET)
  expect(sent).toEqual([codexUnder(0)])
  await check(LIFTS, 10, found + HOUR, NEXT_RESET)
  expect(sent.slice(1)).toEqual([codexUnder(10)])
})

test("the notice that lifts a pause at Codex's limit goes again once a limit follows one taken out", async () => {
  const { sent, check } = fakeCodex()
  await check({ ...LIFTS, codexLimit: undefined }, 40)
  // The first notice gives no usage, by which the session tells whether this limit lets one go on
  await check(LIFTS, 40)
  await check(LIFTS, 41)
  expect(sent).toEqual([CODEX_OFF, codexUnder(40)])
})

test("a notice of Codex's limit whose sending failed goes again a minute later", async () => {
  const { io, sent, check } = fakeCodex()
  const { submit } = io
  io.submit = async () => {
    throw new Error('it is closed')
  }
  await check({}, 70)
  io.submit = submit
  for (const at of [0, 59000]) await check({}, 71, now + at)
  expect(sent).toEqual([])
  await check({}, 72, now + 61000)
  expect(sent).toEqual([codexPause(72)])
})

test("a new Codex reviewer with a dropped one's name is told of at the limit", async () => {
  // Also when it was dropped in a pause of the review, or with no reading
  for (const [isPaused, percent] of [[false, 70], [true, 70], [false, null]] as const) {
    const { sent, check } = fakeCodex()
    await check({}, 70)
    await check({ settingsReviewers: [A], isPaused }, percent)
    await check({}, 71)
    expect(sent).toEqual([codexPause(70), codexPause(71)])
  }
})

test("a notice of Codex's limit names every Codex reviewer it means", async () => {
  const { sent, check } = fakeCodex()
  const both = (g: Entry, h: Entry) => ({ ...AUTO, settingsReviewers: [A, g, h] })
  await check(both(G, H), 70)
  await check(both(atLimit(G), atLimit(H)), 60)
  expect(sent).toEqual([codexPause(70, 66, 'rw-g, rw-h'), codexUnder(60, 66, 'rw-g, rw-h')])
  // One that runs beside one paused, and one paused at the limit beside one the user paused
  await check(both(byUser(G), H), 71)
  await check(both(byUser(G), atLimit(H)), 61)
  expect(sent.slice(2)).toEqual([codexPause(71, 66, 'rw-h'), codexUnder(61, 66, 'rw-h')])
})

test("a notice of one review's Codex limit keeps none of another's", async () => {
  const { sent, check } = fakeCodex()
  for (const name of ['one', 'other']) await check({ path: `/repo/.claude/reviews/${name}.review` }, 70)
  expect(sent).toEqual([codexPause(70), codexPause(70)])
})

test("a notice of an ended review's Codex limit keeps none of the next one's of the same file", async () => {
  const { sent, check } = fakeCodex()
  await check({}, 70)
  await forgetEnded(ENGINE, path)
  await check({}, 70)
  expect(sent).toEqual([codexPause(70), codexPause(70)])
})

test("a notice of Codex's limit goes no second time as the settings file gives its reviewers in another order", async () => {
  const { sent, check } = fakeCodex()
  await check(BOTH, 70)
  await check({ settingsReviewers: [H, A, G] }, 70)
  expect(sent).toEqual([codexPause(70, 66, 'rw-g, rw-h')])
})

test('a share of 0 pauses the Codex reviewers at a reading of 0% too', async () => {
  const { sent, check } = fakeCodex()
  await check({ codexLimit: 0 }, 0)
  expect(sent).toEqual([codexPause(0, 0)])
})

test('a share of 0 tells nothing at the last reading of a week that has ended, nor with no reading', async () => {
  for (const file of [{}, LIFTS]) {
    const { sent, check } = fakeCodex()
    await check({ ...file, codexLimit: 0 }, null)
    for (const at of [0, 1000, 2000]) await check({ ...file, codexLimit: 0 }, 5, NEXT_WEEK + at)
    expect(sent).toEqual([])
  }
})
