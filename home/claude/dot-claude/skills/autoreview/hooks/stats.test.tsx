import { expect, test } from 'claude-code/testing'
import { statsOf, writeStats } from './register'

// The stats file of a review, over files of the test's own,
// each test with a review of its own name, as the stats held here outlive a test
type Engine = Parameters<typeof statsOf>[0]

function fake() {
  const files = new Map<string, { text: string; mtimeMs: number }>()
  let clock = 0
  const put = (path: string, text: string) => files.set(path, { text, mtimeMs: (clock += 1) })
  // Paths whose look fails as on an I/O error, which says nothing of whether they are there
  const failing = new Set<string>()
  const missing = (path: string) => Promise.reject(new Error(`stat ${path} failed: ENOENT`))
  const $ = {
    fs: {
      read: async (path: string) => files.get(path)?.text ?? missing(path),
      write: async (path: string, text: string) => void put(path, text),
      stat: async (path: string) => {
        if (failing.has(path)) return Promise.reject(new Error(`stat ${path} failed: EIO`))
        const file = files.get(path)
        return file === undefined ? missing(path) : { size: file.text.length, mtimeMs: file.mtimeMs }
      },
    },
    process: {
      run: async ([command, from = '', to = '']: string[]) => {
        const file = files.get(from)
        if (command !== 'mv' || file === undefined) return { exitCode: 1 }
        files.delete(from)
        put(to, file.text)
        return { exitCode: 0 }
      },
    },
    clock: { now: async () => clock },
    ui: { log: () => undefined },
  } as unknown as Engine
  return { $, files, put, failing }
}

// The paths of the review of a name: its review file, its settings file and its stats file
function pathsOf(name: string) {
  const review = `/repo/.claude/reviews/${name}.review`
  return {
    review,
    settings: review.replace(/\.review$/, '.settings.json'),
    stats: review.replace(/\.review$/, '.stats.json'),
  }
}

test('a failed look at the stats file keeps the stats read before, with their changes not yet written', async () => {
  const { $, put, failing } = fake()
  const { review, settings, stats } = pathsOf('look')
  put(settings, '{}')
  put(stats, JSON.stringify({ reviewers: {} }))
  const all = await statsOf($, review)
  all.roundAt = 5
  // The look fails while the file still reads, so a read would drop the change
  failing.add(stats)
  const again = await statsOf($, review)
  expect(again).toBe(all)
  expect(again.roundAt).toBe(5)
})

test('a write after the settings file is gone makes no stats file for a review that had none', async () => {
  const { $, files, put } = fake()
  const { review, settings, stats } = pathsOf('none')
  put(settings, '{}')
  ;(await statsOf($, review)).roundAt = 1
  // The review ends before its first write, which so finds no stats file, as when it read them
  files.delete(settings)
  await writeStats($)
  expect(files.has(stats)).toBe(false)
})
