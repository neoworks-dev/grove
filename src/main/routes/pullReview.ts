// What the pull review plugin of the native app asks git for: where a branch left its base, and
// the files that differ from a commit.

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
  }
}
