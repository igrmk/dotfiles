import { expect, test } from 'claude-code/testing'
import { checkLimits, forgetEnded } from './register'
import type { LimitFile, LimitIo } from './register'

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
const pause = (name: string, percent: number, limit: number) =>
  `The plan's ${name} usage is at ${percent}%, ` +
  `at the review's ${name} limit of ${limit}%: pause the review, per the autoreview skill.`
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

test('a notice that enters after the review ended stores none of its keys', async () => {
  const { io, store, check } = fake()
  let enter: (() => void) | undefined
  io.submit = () => new Promise(resolve => (enter = () => resolve(true)))
  const checked = check({ weekLimit: 80 }, [week(81)])
  await until(() => enter !== undefined)
  const engine = {
    store: { delete: async () => ({ isDeleted: true, version: 0 }) },
    process: { run: async () => ({ exitCode: 0 }) },
  } as unknown as Parameters<typeof forgetEnded>[0]
  await forgetEnded(engine, path)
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
