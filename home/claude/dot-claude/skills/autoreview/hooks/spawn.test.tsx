import { expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

// A reviewer's launch, which starts it in its worktree of the snapshot's repository,
// against a git and a file system of the test's own
const COMMIT = 'a'.repeat(40)
// The snapshot's repository, a submodule of /super in some tests
const MAIN = '/super/repo'
const WORKTREE = `${MAIN}/.claude/worktrees/work-rw-a`
const PROMPT = `Snapshot ${COMMIT}: run /code-review max --max-findings all the range a..b A\n${MAIN}: ${COMMIT}\nThe review file is ${MAIN}/.claude/reviews/work.review.`

type Launch = {
  // How git answers in the reviewer's worktree:
  // as its worktree, another repository's, a folder it cannot read,
  // a folder below a worktree's top, or with a failed run
  inWorktree?: 'sound' | 'other' | 'unreadable' | 'nested' | 'failing'
  isThere?: boolean
  // Whether the snapshot's folder is gone
  isGone?: boolean
  // The paths whose look fails otherwise than as missing, as on an I/O error
  failingLooks?: string[]
  // Whether git runs in the snapshot's folder, or fails there,
  // at its first run or at a read of its config
  inMain?: 'sound' | 'failing' | 'failing core.bare' | 'failing core.worktree'
  // Whether git lists the worktree there, elsewhere, or fails to list the worktrees,
  // as a run that is refused or one that exits nonzero
  listing?: 'there' | 'elsewhere' | 'failing' | 'exiting'
  // The snapshot's repository: a plain one, a bare one,
  // a submodule, whose git folder names its work tree, the snapshot taken in its main worktree
  // or in a linked one, or one with a separate git folder
  repository?: 'plain' | 'bare' | 'submodule' | 'linked submodule' | 'separate'
  parentAgentId?: string
  prompt?: string
}

// Launch rw-a against the git given, and return the spawn's refusal or its folder
async function launch(
  $: Engine,
  on: On,
  {
    inWorktree = 'sound', inMain = 'sound', isThere = true, isGone = false, listing = 'there', repository = 'plain',
    parentAgentId, prompt = PROMPT, failingLooks = [],
  }: Launch = {},
): Promise<string | undefined> {
  const ran = (stdout: string, exitCode = 0) => ({
    value: { exitCode, stdout, stderr: '', isStdoutTruncated: false, isStderrTruncated: false },
  })
  const isSubmodule = repository === 'submodule' || repository === 'linked submodule'
  const common = isSubmodule ? '/super/.git/modules/repo' : repository === 'separate' ? '/gits/repo.git' : `${MAIN}/.git`
  on('fs.stat', ($, e) =>
    failingLooks.includes(e.path)
      ? { deny: `stat ${e.path} failed: EIO` }
      : (e.path === WORKTREE && isThere) || ((e.path === MAIN || e.path === '/linked') && !isGone)
        ? { value: { kind: 'dir' as const, size: 0, mtimeMs: 1, isLink: false } }
        : { deny: `stat ${e.path} failed: ENOENT` },
  )
  on('process.run', ($, e) => {
    const argv = e.argv.join(' ')
    // No command starts in a folder that is gone
    if (isGone && e.init?.cwd === MAIN) return { deny: 'spawn git ENOENT' }
    if (argv.endsWith('--git-common-dir --git-dir --show-toplevel')) {
      if (inMain === 'failing') return { deny: 'process.run timed out after 20000 ms' }
      // A linked worktree has a git folder and a top of its own
      if (repository === 'linked submodule') return ran(`${common}\n${common}/worktrees/linked\n/linked`)
      return ran(`${common}\n${common}\n${MAIN}`)
    }
    if (argv.endsWith('core.bare')) {
      if (inMain === 'failing core.bare') return { deny: 'process.run timed out after 20000 ms' }
      return ran(repository === 'bare' ? 'true' : 'false')
    }
    if (argv.endsWith('config core.worktree')) {
      if (inMain === 'failing core.worktree') return { deny: 'process.run timed out after 20000 ms' }
      return isSubmodule ? ran('../../../repo') : ran('', 1)
    }
    if (argv.endsWith('--git-common-dir --show-prefix')) {
      if (inWorktree === 'failing') return { deny: 'process.run timed out after 20000 ms' }
      if (inWorktree === 'unreadable') return ran('', 128)
      return ran(inWorktree === 'other' ? '/other/.git\n\n' : `${common}\n${inWorktree === 'nested' ? 'sub/' : ''}\n`)
    }
    if (argv.endsWith('worktree list --porcelain')) {
      if (listing === 'failing') return { deny: 'process.run timed out after 20000 ms' }
      if (listing === 'exiting') return ran('', 128)
      return ran(`worktree ${MAIN}\nHEAD ${COMMIT}\n\nworktree ${listing === 'there' ? WORKTREE : '/elsewhere'}\n`)
    }
    return ran('', 1)
  })
  let cwd: string | undefined
  on('agent.spawn', ($, e) => {
    cwd = e.cwd
    return { deny: 'the test stops here' }
  })
  const spawned = await $.agent.spawn({
    tool_use_id: 'toolu_1',
    prompt,
    description: 'rw-a',
    subagentType: 'autoreview:reviewer',
    provider: { plugin: 'engine', tier: 'core' },
    parentModel: 'claude-opus-5-5',
    background: true,
    fork: false,
    ...(parentAgentId !== undefined && { parentAgentId }),
  })
  return spawned.deny === 'the test stops here' ? cwd : spawned.deny
}

test('a reviewer starts in its worktree of the snapshot\'s repository', async ($, on) => {
  expect(await launch($, on)).toBe(WORKTREE)
})

test('a reviewer of a submodule starts in its worktree of the work tree its git folder names', async ($, on) => {
  expect(await launch($, on, { repository: 'submodule' })).toBe(WORKTREE)
})

test("a reviewer of a submodule's linked worktree starts in its worktree of the main one", async ($, on) => {
  const prompt = PROMPT.replace(`\n${MAIN}: `, '\n/linked: ')
  expect(await launch($, on, { repository: 'linked submodule', prompt })).toBe(WORKTREE)
})

test('a reviewer of a separate git folder starts in its worktree of the main worktree', async ($, on) => {
  expect(await launch($, on, { repository: 'separate' })).toBe(WORKTREE)
})

test('a reviewer of a bare repository is refused, as it has no main worktree', async ($, on) => {
  expect(await launch($, on, { repository: 'bare' })).toContain('belongs to a bare repository')
})

test('a reviewer whose worktree is missing is refused with the command that makes it', async ($, on) => {
  expect(await launch($, on, { isThere: false })).toContain(
    `worktree ${WORKTREE} is missing: make it with git -C '${MAIN}' worktree add`,
  )
})

test('a reviewer whose worktree is another repository is refused with its removal', async ($, on) => {
  expect(await launch($, on, { inWorktree: 'other' })).toContain(
    'is another repository, not a worktree of this one: remove it',
  )
})

test('a reviewer whose worktree git cannot read is refused with its removal', async ($, on) => {
  expect(await launch($, on, { inWorktree: 'unreadable' })).toContain(
    'is a folder that git cannot read as a worktree: remove it',
  )
})

test('a reviewer whose worktree is a folder of another worktree is refused with its removal', async ($, on) => {
  expect(await launch($, on, { inWorktree: 'nested' })).toContain('is a folder of another worktree, not a worktree')
})

test('a reviewer whose worktree git lists elsewhere is refused with its repair', async ($, on) => {
  expect(await launch($, on, { listing: 'elsewhere' })).toContain(`is not where git lists it, as after a move by hand`)
})

test('a reviewer whose first task lacks its lines is refused, naming them', async ($, on) => {
  expect(await launch($, on, { prompt: `Snapshot ${COMMIT}: run /code-review max the range a..b A` })).toContain(
    'first task lacks the snapshot line, "<path>: <commit>", and the review file line',
  )
})

test('a git run that failed refuses the reviewer with the failure, not the worktree\'s removal', async ($, on) => {
  const deny = await launch($, on, { inWorktree: 'failing' })
  expect(deny).toContain('git could not tell whether')
  expect(deny).toContain('timed out')
  expect(deny).not.toContain('remove it')
})

test("a failed git run in the snapshot's folder refuses the reviewer with the failure", async ($, on) => {
  const deny = await launch($, on, { inMain: 'failing' })
  expect(deny).toContain('git could not tell which repository')
  expect(deny).toContain('timed out')
})

test("a snapshot's folder that is gone refuses the reviewer as gone", async ($, on) => {
  const deny = await launch($, on, { isGone: true })
  expect(deny).toContain('is gone')
})

test("a failed look at the snapshot's folder leaves it to git, which tells its repository", async ($, on) => {
  expect(await launch($, on, { failingLooks: [MAIN] })).toBe(WORKTREE)
})

test("a failed look at a reviewer's worktree leaves it to git, which tells it is the worktree", async ($, on) => {
  expect(await launch($, on, { failingLooks: [WORKTREE] })).toBe(WORKTREE)
})

test("a failed read of the snapshot repository's bareness refuses the reviewer with the failure", async ($, on) => {
  const deny = await launch($, on, { inMain: 'failing core.bare' })
  expect(deny).toContain('git could not tell which repository')
})

test("a failed read of the snapshot repository's work tree refuses the reviewer with the failure", async ($, on) => {
  const deny = await launch($, on, { inMain: 'failing core.worktree', repository: 'separate' })
  expect(deny).toContain('git could not tell which repository')
})

test('a list of the worktrees that exits nonzero refuses the reviewer with the failure', async ($, on) => {
  const deny = await launch($, on, { listing: 'exiting' })
  expect(deny).toContain('git could not tell')
  expect(deny).toContain('exit code 128')
})

test('a failed list of the worktrees refuses the reviewer with the failure, not a repair', async ($, on) => {
  const deny = await launch($, on, { listing: 'failing' })
  expect(deny).toContain('git could not tell where it lists')
  expect(deny).toContain('timed out')
  expect(deny).not.toContain('worktree repair')
})

test('a subagent\'s spawn with a reviewer\'s name is no launch, so it starts where it would', async ($, on) => {
  expect(await launch($, on, { isThere: false, parentAgentId: 'reviewer-1' })).toBeUndefined()
})
