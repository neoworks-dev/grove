// What reviewing a branch against its base asks of git: the commit the branch left the base at,
// and the files that differ from it. A pull request is reviewed the way GitHub shows it, against
// the merge base rather than the tip of the base branch, which would fold in everything that
// landed there after the branch was made.

import type { ReviewBase, ReviewFile } from '../shared/types'
import { gitFor, parseNameStatusZ } from './git'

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
    const entry: ReviewFile = { path: file.path, changeType: file.changeType }
    if (file.oldPath !== undefined) entry.oldPath = file.oldPath
    return entry
  })
  for (const path of untracked.split('\0')) {
    if (path.length > 0) files.push({ path, changeType: 'untracked' })
  }
  return files
}
