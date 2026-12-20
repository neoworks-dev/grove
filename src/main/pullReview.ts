// What reviewing a branch against its base asks of git: the commit the branch left the base at,
// and the files that differ from it. A pull request is reviewed the way GitHub shows it, against
// the merge base rather than the tip of the base branch, which would fold in everything that
// landed there after the branch was made.

import { execFile } from 'child_process'
import { promisify } from 'util'
import type { ReviewBase, ReviewFile } from '../shared/types'
import { gitFor, parseNameStatusZ } from './git'

const execFileAsync = promisify(execFile)

/** The remotes a base branch is looked for on, `origin` first. */
async function remoteNames(worktreePath: string): Promise<string[]> {
  const remotes = await gitFor(worktreePath).getRemotes()
  const names = remotes.map((remote) => remote.name)
  const origin = names.indexOf('origin')
  if (origin <= 0) return names
  return ['origin', ...names.filter((name) => name !== 'origin')]
}

/** The refs that can name a base branch, remote ones first since a local copy may be behind. */
function candidateRefs(baseBranch: string, remotes: string[]): string[] {
  const candidates = remotes.map((remote) => `${remote}/${baseBranch}`)
  candidates.push(baseBranch)
  return candidates
}

/** Brings a base branch up to date from the first remote that has it; a failure is not worth stopping for. */
async function fetchBase(worktreePath: string, baseBranch: string, remotes: string[]): Promise<void> {
  for (const remote of remotes) {
    try {
      await gitFor(worktreePath).raw(['fetch', '--quiet', remote, baseBranch])
      return
    } catch {
      // This remote does not have the branch, or cannot be reached; the refs already here are used.
    }
  }
}

/**
 * Where HEAD left the base branch: the merge base with the remote copy of the branch, or else the
 * local one. `fetch` first brings the remote copy up to date, which a pull request wants and a
 * branch chosen by hand does not. Throws when no ref of that name shares history with HEAD.
 */
export async function mergeBaseOf(
  worktreePath: string,
  baseBranch: string,
  fetch: boolean
): Promise<ReviewBase> {
  const remotes = await remoteNames(worktreePath)
  if (fetch) await fetchBase(worktreePath, baseBranch, remotes)
  for (const ref of candidateRefs(baseBranch, remotes)) {
    try {
      const commit = (await gitFor(worktreePath).raw(['merge-base', 'HEAD', ref])).trim()
      if (commit.length > 0) return { commit, ref }
    } catch {
      // No such ref, or no shared history; the next candidate may have it.
    }
  }
  throw new Error(`Could not find where this branch left ${baseBranch}.`)
}

/**
 * The files that differ between a commit and the working tree, renames detected, with the files
 * git does not track yet after them. Staged and unstaged changes are not told apart: a review
 * reads the files as they are.
 */
export async function filesSince(worktreePath: string, commit: string): Promise<ReviewFile[]> {
  const git = gitFor(worktreePath)
  const tracked = await git.raw(['diff', '-M', '--name-status', '-z', commit, '--'])
  const untracked = await git.raw(['ls-files', '--others', '--exclude-standard', '-z'])
  const files: ReviewFile[] = parseNameStatusZ(tracked, false).map((file) => {
    const entry: ReviewFile = { path: file.path, changeType: file.changeType, blob: '' }
    if (file.oldPath !== undefined) entry.oldPath = file.oldPath
    return entry
  })
  for (const path of untracked.split('\0')) {
    if (path.length > 0) files.push({ path, changeType: 'untracked', blob: '' })
  }
  await nameContents(worktreePath, files)
  return files
}

/** What a file's blob says when the file is gone from the working tree. */
export const DELETED_BLOB = 'deleted'

/** What a file's blob says when git could not read it, such as a folder where a submodule is. */
export const UNREADABLE_BLOB = 'unreadable'

/** How many paths one `git hash-object` is asked about, which keeps its command line short. */
const HASH_CHUNK = 100

/** Gives each file the blob that names its content in the working tree. */
async function nameContents(worktreePath: string, files: ReviewFile[]): Promise<void> {
  const present = files.filter((file) => file.changeType !== 'deleted')
  for (const file of files) {
    if (file.changeType === 'deleted') file.blob = DELETED_BLOB
  }
  for (let start = 0; start < present.length; start += HASH_CHUNK) {
    const chunk = present.slice(start, start + HASH_CHUNK)
    const hashes = await hashFiles(worktreePath, chunk.map((file) => file.path))
    chunk.forEach((file, index) => {
      file.blob = hashes[index]
    })
  }
}

/** Git's hash of each file's content, in order; a file git cannot read gets `unreadable`. */
async function hashFiles(worktreePath: string, paths: string[]): Promise<string[]> {
  try {
    const output = await runGit(worktreePath, ['hash-object', '--', ...paths])
    const hashes = output.split('\n').filter((line) => line.length > 0)
    if (hashes.length === paths.length) return hashes
  } catch {
    // One of the files cannot be read; they are tried one by one below.
  }
  const hashes: string[] = []
  for (const path of paths) {
    try {
      hashes.push((await runGit(worktreePath, ['hash-object', '--', path])).trim())
    } catch {
      hashes.push(UNREADABLE_BLOB)
    }
  }
  return hashes
}

/** The commit a worktree has checked out. */
export async function headOf(worktreePath: string): Promise<string> {
  return (await runGit(worktreePath, ['rev-parse', 'HEAD'])).trim()
}

/** How many commits a tip has that a commit the person last reviewed does not, and whether git still has that commit. */
export interface CommitsSince {
  /** False when the commit is gone from the repository, such as after a force-push and a garbage collection. */
  known: boolean
  commits: number
}

/**
 * How many commits `tip` (HEAD when null) has that `commit` does not, which is what came in since
 * a review was finished, also when a force-push replaced the commits it saw. When `tip` is not in
 * the repository yet and `pullNumber` names a pull request, its head is fetched first.
 */
export async function commitsSince(
  worktreePath: string,
  commit: string,
  tip: string | null,
  pullNumber: number | null
): Promise<CommitsSince> {
  let tipRevision = 'HEAD'
  if (tip !== null) tipRevision = tip
  if (tip !== null && pullNumber !== null && !(await hasCommit(worktreePath, tip))) {
    await fetchPullHead(worktreePath, pullNumber)
  }
  if (!(await hasCommit(worktreePath, commit)) || !(await hasCommit(worktreePath, tipRevision))) {
    return { known: false, commits: 0 }
  }
  const counted = await runGit(worktreePath, ['rev-list', '--count', `${commit}..${tipRevision}`])
  return { known: true, commits: Number(counted.trim()) }
}

/** Whether the repository has a commit. */
async function hasCommit(worktreePath: string, commit: string): Promise<boolean> {
  try {
    await runGit(worktreePath, ['cat-file', '-e', `${commit}^{commit}`])
    return true
  } catch {
    return false
  }
}

/** Fetches the head of a pull request from the first remote that has it; a failure leaves the repository as it was. */
async function fetchPullHead(worktreePath: string, pullNumber: number): Promise<void> {
  for (const remote of await remoteNames(worktreePath)) {
    try {
      await runGit(worktreePath, ['fetch', '--quiet', remote, `pull/${pullNumber}/head`])
      return
    } catch {
      // This remote has no such pull request, or cannot be reached.
    }
  }
}

/**
 * Keeps a commit reachable under a ref of Grove's own, so that what a review was finished at
 * survives a force-push and the garbage collection after it. `name` is made safe for a ref.
 */
export async function keepCommit(worktreePath: string, name: string, commit: string): Promise<void> {
  const safe = name.replace(/[^A-Za-z0-9._-]/g, '-')
  await runGit(worktreePath, ['update-ref', `refs/grove/reviewed/${safe}`, commit])
}

/** Runs git in a directory and answers what it printed; rejects when it fails. */
async function runGit(directory: string, args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-C', directory, ...args], { maxBuffer: 16 * 1024 * 1024 })
  return stdout
}
