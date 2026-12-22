// The review-threads plugin: the review threads of the pull request the shown worktree's branch
// belongs to, drawn as cards under their lines in the editor, where they can be replied to and
// resolved once the card's confirmation is accepted. The threads are read again when another
// worktree is shown, when a file is opened and the last reading is old, and by a command.

import type { Context } from "@neoworks/extension-system";
import { GithubClient } from "../github/client";
import { runOnHost } from "../github/host";
import { ReviewThreadsService } from "./service";
import ThreadLayer from "./ThreadLayer.svelte";

export const reviewThreads = {
  name: "review-threads",
  inject: ["slots", "commands", "editor", "workspace"],
  apply(ctx: Context) {
    const service = new ReviewThreadsService(ctx, ctx.editor, ctx.workspace, new GithubClient(runOnHost));
    ctx.slots.register("editor.overlay", { id: "review.threads", component: ThreadLayer, props: { threads: service } });
    ctx.commands.register({
      id: "github.refreshThreads",
      title: "GitHub: Refresh the review threads of this pull request",
      group: "GitHub",
      keywords: "review threads comments pull request conversation resolve",
      run: () => service.refresh(),
    });
  },
};
