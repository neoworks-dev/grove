// The pull review plugin: the `pullReview` service, which says what the shown worktree is being
// reviewed against, and its commands. A worktree whose branch has an open pull request, or that
// was given a base branch by hand, is compared with the commit its branch left the base at
// instead of with HEAD. Git changes, the gutter and the diffs read that base from the service.

import type { Context } from "@neoworks/extension-system";
import { runOnHost } from "../github/host";
import { hostReviewFiles } from "./hostFiles";
import { gpuiReviewHost } from "./reviewHost";
import ReviewStatus from "./ReviewStatus.svelte";
import { PullReviewService } from "./service";
import { ViewedStore } from "./store";

export const pullReview = {
  name: "pull-review",
  inject: ["commands", "keymap", "slots", "workspace", "worktreeFiles", "palette", "checkout", "gitGutter", "gitChanges", "worktrees", "sidebar", "editor"],
  apply(ctx: Context) {
    const service = new PullReviewService(ctx, {
      git: gpuiReviewHost(),
      runGh: runOnHost,
      checkout: ctx.checkout,
      worktrees: ctx.worktrees,
      store: new ViewedStore(hostReviewFiles),
      showChanges: () => ctx.sidebar.open("git"),
      onFilesChanged: (handler) => ctx.worktreeFiles.onChange(handler),
    });
    ctx.effect(
      () =>
        ctx.gitGutter.registerBase({
          baseFor: (path) => service.baseCommitFor(path),
          onBaseChanged: (listener) => service.onBaseChanged(listener),
        }),
      "pullReview.gutter",
    );
    ctx.effect(
      () =>
        ctx.gitChanges.registerReview({
          active: () => service.reviewedChanges(),
          setViewed: (path, viewed) => service.setViewed(path, viewed),
        }),
      "pullReview.changes",
    );
    ctx.slots.register("statusbar", { id: "pullReview.status", order: 3, component: ReviewStatus, props: { review: service } });
    registerCommands(ctx, service);
    registerViewedCommands(ctx, service);
    registerFinishCommands(ctx, service);
  },
};

/** Registers the commands that mark the file being read as viewed and go to the next one not viewed yet, with their keys. */
function registerViewedCommands(ctx: Context, service: PullReviewService): void {
  /** The path of the file in the focused editor, or an empty string. */
  const activePath = (): string => {
    const active = ctx.editor.active();
    if (active === null) {
      return "";
    }
    return active.path;
  };
  ctx.commands.register({
    id: "pullReview.toggleViewed",
    title: "Review: mark this file as viewed, or not",
    group: "Git",
    keywords: "pull request reviewed read checkbox",
    when: () => service.active() !== null,
    run: () => {
      if (!service.toggleViewedAt(activePath())) {
        service.tell("This file is not one the review lists.");
      }
    },
  });
  ctx.commands.register({
    id: "pullReview.nextUnviewed",
    title: "Review: go to the next file not viewed yet",
    group: "Git",
    keywords: "pull request reviewed read next queue",
    when: () => service.active() !== null,
    run: async () => {
      const next = service.nextUnviewed(service.relativePath(activePath()));
      if (next === null) {
        service.tell("Every file of the review is viewed.");
        return;
      }
      await ctx.gitChanges.openReviewFile(next.path);
    },
  });
  ctx.keymap.bind([
    { id: "pullReview.toggleViewed", keys: "ctrl+alt+v", command: "pullReview.toggleViewed", description: "Mark file as viewed" },
    { id: "pullReview.nextUnviewed", keys: "ctrl+alt+j", command: "pullReview.nextUnviewed", description: "Next file not viewed" },
  ]);
}

/** Registers the commands that finish a review and switch it between the whole of it and what came in after it was last finished. */
function registerFinishCommands(ctx: Context, service: PullReviewService): void {
  /** Runs a step of the review, telling the person in the status bar when it is refused. */
  const attempt = async (step: () => Promise<void>): Promise<void> => {
    try {
      await step();
    } catch (error) {
      if (error instanceof Error) {
        service.tell(error.message);
        return;
      }
      service.tell(String(error));
    }
  };
  ctx.commands.register({
    id: "pullReview.finish",
    title: "Review: finish this review",
    group: "Git",
    keywords: "pull request done viewed all mark remember head",
    when: () => service.active() !== null,
    run: () => attempt(() => service.finishReview()),
  });
  ctx.commands.register({
    id: "pullReview.showSince",
    title: "Review: show only what changed since my last review",
    group: "Git",
    keywords: "pull request new commits push force since reviewed",
    when: () => service.canCompareSince(),
    run: () => attempt(() => service.setCompare("since")),
  });
  ctx.commands.register({
    id: "pullReview.showWhole",
    title: "Review: show the whole review again",
    group: "Git",
    keywords: "pull request base merge base all files since reviewed",
    when: () => service.isComparingSince(),
    run: () => attempt(() => service.setCompare("base")),
  });
}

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
