import { expect, test } from 'claude-code/testing'
import { forgetEnded, roundsOf, writeRounds } from './register'

// The rounds file of a review that ends, over files and a store of the test's own
type Engine = Parameters<typeof roundsOf>[0]

function fake() {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  const store = new Set<string>()
  let clock = 0
  // A gate the next `mv` waits at, while the test holds it
  let gate: Promise<void> | undefined
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (clock += 1) })
  const missing = (path: string) => Promise.reject(new Error(`${path} is gone`))
  const $ = {
    fs: {
      read: async (path: string) => files.get(path)?.text ?? missing(path),
      write: async (path: string, text: string) => void put(path, text),
      stat: async (path: string) => {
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
        if (command === 'mv') await gate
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
  return { $, files, put, store, hold }
}

// A review under way, with its state file and its rounds file
async function underWay(name: string) {
  const { $, files, put, store, hold } = fake()
  const review = `/repo/.claude/reviews/${name}.review`
  const state = review.replace(/\.review$/, '.state.json')
  const rounds = review.replace(/\.review$/, '.rounds.json')
  put(state, '{}')
  put(rounds, JSON.stringify({ reviewers: {}, highest: {} }))
  const all = await roundsOf($, review)
  all.highest = { A: 1 }
  await writeRounds($)
  return { $, files, put, store, hold, review, state, rounds }
}

test('a step after the end deletes the files makes no rounds file anew', async () => {
  const { $, files, review, state, rounds } = await underWay('end')
  expect(JSON.parse(files.get(rounds)?.text ?? '{}').highest).toEqual({ A: 1 })
  files.delete(state)
  files.delete(rounds)
  // The end's own turn goes on: its steps read the rounds and write them
  ;(await roundsOf($, review)).highest = { A: 2 }
  await writeRounds($)
  expect(files.has(rounds)).toBe(false)
})

test('a later review of an ended review\'s file starts with no rounds of the ended one', async () => {
  const { $, files, review, state, rounds } = await underWay('again')
  files.delete(state)
  files.delete(rounds)
  ;(await roundsOf($, review)).highest = { A: 2 }
  // The poll finds the state file gone, and a later add writes it anew
  await forgetEnded($, review)
  files.set(state, { text: '{}', mtimeMs: 100 })
  expect(await roundsOf($, review)).toEqual({ reviewers: {}, highest: {} })
})

test('the end deletes a rounds file that a write under way made anew', async () => {
  const { $, files, put, review, state, rounds } = await underWay('late')
  files.delete(state)
  files.delete(rounds)
  // A write that checked the state file before the end deleted it moves its file in after
  put(rounds, JSON.stringify({ reviewers: { 'rw-a': { pending: [], freedAt: 0, rounds: 8 } }, highest: {} }))
  await forgetEnded($, review)
  expect(files.has(rounds)).toBe(false)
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

test('a hook that reads an ended review\'s rounds while the poll forgets it holds them nowhere', async () => {
  const { $, files, review, state, rounds } = await underWay('race')
  files.delete(state)
  files.delete(rounds)
  await forgetEnded($, review)
  // A hook that found the review still known reads its rounds and adds to them
  ;(await roundsOf($, review)).highest = { A: 3 }
  files.set(state, { text: '{}', mtimeMs: 100 })
  expect(await roundsOf($, review)).toEqual({ reviewers: {}, highest: {} })
})

// Let every step that waits on nothing else run
async function settle(): Promise<void> {
  for (let i = 0; i < 100; i += 1) await Promise.resolve()
}

test('the end deletes the rounds file after a write whose move was under way', async () => {
  const { $, files, hold, review, state, rounds } = await underWay('held')
  // A write passes its check of the state file, and its move waits
  const release = hold()
  ;(await roundsOf($, review)).highest = { A: 4 }
  const writing = writeRounds($)
  await settle()
  files.delete(state)
  files.delete(rounds)
  // The end's delete waits for that write, rather than going first and leaving its file
  const forgetting = forgetEnded($, review)
  await settle()
  release()
  await Promise.all([writing, forgetting])
  expect(files.has(rounds)).toBe(false)
})

test('a new review with no rounds file yet holds its rounds and writes the file', async () => {
  const { $, files, put } = fake()
  const review = '/repo/.claude/reviews/new.review'
  const rounds = review.replace(/\.review$/, '.rounds.json')
  put(review.replace(/\.review$/, '.state.json'), '{}')
  ;(await roundsOf($, review)).highest = { A: 1 }
  await writeRounds($)
  expect(JSON.parse(files.get(rounds)?.text ?? '{}').highest).toEqual({ A: 1 })
})
