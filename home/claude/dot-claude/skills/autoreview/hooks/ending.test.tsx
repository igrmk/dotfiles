import { expect, test } from 'claude-code/testing'
import { forgetEnded, statsOf, writeStats } from './register'

// The stats file of a review that ends, over files and a store of the test's own
type Engine = Parameters<typeof statsOf>[0]

function fake() {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const store = new Set<string>()
  let clock = 0
  // A gate the next `mv` waits at, while the test holds it, and whether an `mv` reached it,
  // and one that the reads of a review file wait at, and how many reached it
  let gate: Promise<void> | undefined
  let readGate: Promise<void> | undefined
  const reached = { isAtGate: false, reads: 0 }
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (clock += 1) })
  // Paths whose look fails as on an I/O error, which says nothing of whether they are there
  const failing = new Set<string>()
  const missing = (path: string) => Promise.reject(new Error(`stat ${path} failed: ENOENT`))
  const $ = {
    fs: {
      read: async (path: string) => {
        if (path.endsWith('.review') && readGate !== undefined) {
          reached.reads += 1
          await readGate
        }
        return files.get(path)?.text ?? missing(path)
      },
      write: async (path: string, text: string) => void put(path, text),
      stat: async (path: string) => {
        if (failing.has(path)) return Promise.reject(new Error(`stat ${path} failed: EIO`))
        const file = files.get(path)
        return file === undefined ? missing(path) : { size: file.text.length, mtimeMs: file.mtimeMs }
      },
    },
    process: {
      run: async ([command, from = '', to = '']: string[]) => {
        // `rm -f <file>`, which leaves no file whether or not there was one
        if (command === 'rm') {
          files.delete(to)
          return { exitCode: 0 }
        }
        if (command === 'mv' && gate !== undefined) {
          reached.isAtGate = true
          await gate
        }
        const file = files.get(from)
        if (command !== 'mv' || file === undefined) return { exitCode: 1 }
        files.delete(from)
        put(to, file.text)
        return { exitCode: 0 }
      },
    },
    store: { delete: async (key: string) => ({ isDeleted: store.delete(key), version: 0 }) },
    clock: { now: async () => clock },
    ui: { log: () => undefined },
  } as unknown as Engine
  const hold = () => {
    let release = () => {}
    gate = new Promise(resolve => (release = resolve))
    return () => {
      gate = undefined
      release()
    }
  }
  const holdReads = () => {
    let release = () => {}
    readGate = new Promise(resolve => (release = resolve))
    return () => {
      readGate = undefined
      release()
    }
  }
  return { $, files, put, store, hold, holdReads, failing, reached }
}

// A review under way, with its settings file and its stats file
async function underWay(name: string) {
  const { $, files, put, store, hold, failing, reached } = fake()
  const review = `/repo/.claude/reviews/${name}.review`
  const settings = review.replace(/\.review$/, '.settings.json')
  const stats = review.replace(/\.review$/, '.stats.json')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {} }))
  const all = await statsOf($, review)
  all.roundAt = 1
  await writeStats($)
  return { $, files, put, store, hold, failing, reached, review, settings, stats }
}

test('a failed look at the settings file is no end, so the stats are still written', async () => {
  const { $, files, failing, review, settings, stats } = await underWay('failed')
  failing.add(settings)
  ;(await statsOf($, review)).roundAt = 2
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(2)
})

test('a step after the end deletes the files makes no stats file anew', async () => {
  const { $, files, review, settings, stats } = await underWay('end')
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(1)
  files.delete(settings)
  files.delete(stats)
  // The end's own turn goes on: its steps read the stats and write them
  ;(await statsOf($, review)).roundAt = 2
  await writeStats($)
  expect(files.has(stats)).toBe(false)
})

test('a later review of an ended review\'s file starts with no stats of the ended one', async () => {
  const { $, files, review, settings, stats } = await underWay('again')
  files.delete(settings)
  files.delete(stats)
  ;(await statsOf($, review)).roundAt = 2
  // The poll finds the settings file gone, and a later add writes it anew
  await forgetEnded($, review)
  files.set(settings, { text: '{}', mtimeMs: 100 })
  expect(await statsOf($, review)).toEqual({ reviewers: {} })
})

test('the end deletes a stats file that a write under way made anew', async () => {
  const { $, files, put, review, settings, stats } = await underWay('late')
  files.delete(settings)
  files.delete(stats)
  // A write that checked the settings file before the end deleted it moves its file in after
  put(stats, JSON.stringify({ reviewers: { 'rw-a': { tasks: [], rounds: 8 } } }))
  await forgetEnded($, review)
  expect(files.has(stats)).toBe(false)
})

test('the end deletes the store\'s keys of the ended review and keeps another review\'s', async () => {
  const { $, store, review } = await underWay('keys')
  const other = '/repo/.claude/reviews/other.review'
  const names = ['LimitTold', 'TookFrom', 'Pending', 'KeptPaused', 'ResumeTold', 'BlockTold']
  const keysOf = (path: string) => [
    ...['five_hour', 'seven_day'].flatMap(kind => names.map(name => `${kind}${name}:${path}`)),
    `behindTold:${path}`,
    `lacksTold:${path}`,
  ]
  for (const key of [...keysOf(review), ...keysOf(other), `review:session`]) store.add(key)
  await forgetEnded($, review)
  expect([...store].sort()).toEqual([...keysOf(other), 'review:session'].sort())
})

test('a hook that reads an ended review\'s stats while the poll forgets it holds them nowhere', async () => {
  const { $, files, review, settings, stats } = await underWay('race')
  files.delete(settings)
  files.delete(stats)
  await forgetEnded($, review)
  // A hook that found the review still known reads its stats and adds to them
  ;(await statsOf($, review)).roundAt = 3
  files.set(settings, { text: '{}', mtimeMs: 100 })
  expect(await statsOf($, review)).toEqual({ reviewers: {} })
})

// Let every step that waits on nothing else run
async function settle(): Promise<void> {
  for (let i = 0; i < 100; i += 1) await Promise.resolve()
}

test('the end deletes the stats file after a write whose move was under way', async () => {
  const { $, files, hold, reached, review, settings, stats } = await underWay('held')
  // A write passes its check of the settings file, and its move waits
  const release = hold()
  ;(await statsOf($, review)).roundAt = 4
  const writing = writeStats($)
  await settle()
  expect(reached.isAtGate).toBe(true)
  files.delete(settings)
  files.delete(stats)
  // The end's delete waits for that write, rather than going first and leaving its file
  const forgetting = forgetEnded($, review)
  await settle()
  release()
  await Promise.all([writing, forgetting])
  expect(files.has(stats)).toBe(false)
})

test('a new review with no stats file yet holds its stats and writes the file', async () => {
  const { $, files, put } = fake()
  const review = '/repo/.claude/reviews/new.review'
  const stats = review.replace(/\.review$/, '.stats.json')
  put(review.replace(/\.review$/, '.settings.json'), '{}')
  ;(await statsOf($, review)).roundAt = 1
  await writeStats($)
  expect(JSON.parse(files.get(stats)?.text ?? '{}').roundAt).toBe(1)
})

test('a call made while a new stats file reads the review file gets the same stats', async () => {
  const { $, files, put, holdReads, reached } = fake()
  const review = '/repo/.claude/reviews/race.review'
  put(review.replace(/\.review$/, '.settings.json'), '{}')
  put(review, '### A1. One\n- Round: 3\n')
  const settle = async () => {
    for (let i = 0; i < 100; i++) await Promise.resolve()
  }
  const release = holdReads()
  const first = statsOf($, review)
  await settle()
  const second = statsOf($, review)
  await settle()
  expect(reached.reads).toBe(2)
  release()
  const [one, other] = await Promise.all([first, second])
  expect(one).toBe(other)
  one.roundAt = 9
  await writeStats($)
  expect(JSON.parse(files.get(review.replace(/\.review$/, '.stats.json'))?.text ?? '{}')).toMatchObject({
    reports: 4,
    roundAt: 9,
  })
})

test('a later review of a file whose findings carry rounds counts on past them', async () => {
  const { $, files, put, review, settings, stats } = await underWay('rounds')
  // A round in a fence, as a quoted layout, or in the text of a comment for an MR counts as none
  const comment = '### A3. a.ts:5\n- Status: posted\n- Round: 3\n\n- Round: 98\n'
  // An ID may lack its letter
  put(review, `### A1. One\n- Round: 0\n\n### 2. Two\n- Round: 7\n\n\`\`\`\n- Round: 99\n\`\`\`\n\n${comment}`)
  files.delete(settings)
  files.delete(stats)
  await forgetEnded($, review)
  put(settings, '{}')
  expect((await statsOf($, review)).reports).toBe(8)
})
