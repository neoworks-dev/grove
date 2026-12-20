// The pull review plugin: the `pullReview` service, which says what the shown worktree is being
// reviewed against, and its commands. A worktree whose branch has an open pull request, or that
// was given a base branch by hand, is compared with the commit its branch left the base at
// instead of with HEAD. Git changes, the gutter and the diffs read that base from the service.

import type { Context } from "@neoworks/extension-system";
import { runOnHost } from "../github/host";
import ReviewStatus from "./ReviewStatus.svelte";
import { PullReviewService } from "./service";

export const pullReview = {
  name: "pull-review",
  inject: ["commands", "slots", "workspace", "sidecar", "palette", "checkout", "gitGutter", "gitChanges", "worktrees", "sidebar"],
  apply(ctx: Context) {
    const service = new PullReviewService(ctx, {
      runGh: runOnHost,
      checkout: ctx.checkout,
      worktrees: ctx.worktrees,
      showChanges: () => ctx.sidebar.open("git"),
      onFilesChanged: (handler) => ctx.sidecar.on("event:fs-change", handler),
    });
    ctx.effect(
      () =>
        ctx.gitGutter.registerBase({
          baseFor: (path) => service.baseCommitFor(path),
          onBaseChanged: (listener) => service.onBaseChanged(listener),
        }),
      "pullReview.gutter",
    );
    ctx.effect(() => ctx.gitChanges.registerReview({ active: () => service.reviewedChanges() }), "pullReview.changes");
    ctx.slots.register("statusbar", { id: "pullReview.status", order: 3, component: ReviewStatus, props: { review: service } });
    registerCommands(ctx, service);
  },
};

/** Registers the commands that choose or end what is reviewed against. */
function registerCommands(ctx: Context, service: PullReviewService): void {
  ctx.commands.register({
    id: "pullReview.chooseBase",
    title: "Review: compare with a branch",
    group: "Git",
    keywords: "pull request base merge base diff changes branch",
    run: () => service.chooseBase(),
  });
  ctx.commands.register({
    id: "pullReview.stop",
    title: "Review: stop comparing with a base",
    group: "Git",
    keywords: "pull request base diff head",
    when: () => service.active() !== null,
    run: () => service.stop(),
  });
  ctx.commands.register({
    id: "pullReview.close",
    title: "Review: close this review and remove its worktree",
    group: "Git",
    keywords: "pull request worktree finish done remove",
    when: () => service.canClose(),
    run: () => service.closeReviewFromCommand(),
  });
  ctx.commands.register({
    id: "pullReview.detect",
    title: "Review: look for this branch's pull request",
    group: "Git",
    keywords: "pull request base refresh",
    run: () => service.detect(),
  });
}
