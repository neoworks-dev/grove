// The worktrees plugin: the rail view that lists the open repository's worktrees and switches
// the workspace between them.

import type { Context } from "@neoworks/extension-system";
import gitFork from "@phosphor-icons/core/regular/git-fork.svg";
import { hostLayoutFiles } from "../layout/hostFiles";
import { WorktreesService } from "./service";
import { WorktreeSetup } from "./setup";
import { SetupStore } from "./setupStore";
import { gpuiSetupHost, gpuiWorktreesHost } from "./worktreesHost";
import WorktreesView from "./WorktreesView.svelte";

export const worktrees = {
  name: "worktrees",
  inject: ["sidebar", "worktreeFiles", "workspace", "commands", "keymap"],
  apply(ctx: Context) {
    const setup = new WorktreeSetup(gpuiSetupHost(), new SetupStore(hostLayoutFiles));
    const service = new WorktreesService(ctx, gpuiWorktreesHost(), hostLayoutFiles, setup);
    ctx.sidebar.registerView({
      id: "worktrees",
      title: "Worktrees",
      icon: gitFork,
      order: 3,
      component: WorktreesView,
      props: { worktrees: service, workspace: ctx.workspace },
    });
    ctx.commands.register({
      id: "worktrees.show",
      title: "Show worktrees",
      group: "View",
      run: () => ctx.sidebar.open("worktrees"),
    });
    ctx.keymap.bind({ id: "worktrees.show", keys: "ctrl+shift+w", command: "worktrees.show", description: "Show worktrees" });
  },
};
