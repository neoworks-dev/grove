// What the pull review plugin of the native app asks git for: where a branch left its base, the
// files that differ from a commit, and how far a branch has come since a review was finished.

import type { Context } from '@neoworks/extension-system'
import { route } from '../kernel/route'
import * as pullReview from '../pullReview'

export const pullReviewRoutes = {
  name: 'main/routes/pullReview',
  inject: ['workbench'],

  apply(ctx: Context): void {
    route(ctx, 'review:mergeBase', (_e, worktreeId: string, baseBranch: string, fetch: boolean) => {
      const worktree = ctx.workbench.findWorktree(worktreeId)
      return pullReview.mergeBaseOf(worktree.path, baseBranch, fetch)
    })

    route(ctx, 'review:files', (_e, worktreeId: string, commit: string) => {
      const worktree = ctx.workbench.findWorktree(worktreeId)
      return pullReview.filesSince(worktree.path, commit)
    })

    route(ctx, 'review:head', (_e, worktreeId: string) => {
      const worktree = ctx.workbench.findWorktree(worktreeId)
      return pullReview.headOf(worktree.path)
    })

    route(
      ctx,
      'review:commitsSince',
      (_e, worktreeId: string, commit: string, tip: string | null, pullNumber: number | null) => {
        const worktree = ctx.workbench.findWorktree(worktreeId)
        return pullReview.commitsSince(worktree.path, commit, tip, pullNumber)
      }
    )

    route(ctx, 'review:keepCommit', (_e, worktreeId: string, name: string, commit: string) => {
      const worktree = ctx.workbench.findWorktree(worktreeId)
      return pullReview.keepCommit(worktree.path, name, commit)
    })
  }
}
