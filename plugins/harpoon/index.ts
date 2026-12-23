// The harpoon plugin: the `harpoon` service, its commands and leader keys, the quick menu in the
// `overlay` slot and the open file's mark in the status bar. Marks follow files the explorer
// renames.

import { files } from "@neoworks/svelte-gpui";
import type { Context } from "@neoworks/extension-system";
import { KeyPriority } from "../../kernel/keymap";
import { hostLayoutFiles } from "../layout/hostFiles";
import { registerHarpoonCommands } from "./commands";
import HarpoonMenu from "./HarpoonMenu.svelte";
import HarpoonStatus from "./HarpoonStatus.svelte";
import { HarpoonService } from "./service";
import { HarpoonStore } from "./store";

export const harpoon = {
  name: "harpoon",
  inject: ["slots", "commands", "keymap", "editor", "layout", "workspace", "worktreeFiles"],
  apply(ctx: Context) {
    const service = new HarpoonService(ctx, {
      store: new HarpoonStore(hostLayoutFiles),
      editor: ctx.editor,
      panes: ctx.layout,
      worktreePath: () => {
        const worktree = ctx.workspace.selectedWorktree();
        if (worktree === null) {
          return null;
        }
        return worktree.path;
      },
      exists: (path) => files.exists(path),
    });
    registerHarpoonCommands(ctx, service);
    ctx.slots.register("overlay", { id: "harpoon.menu", order: 102, component: HarpoonMenu, props: { harpoon: service } });
    ctx.slots.register("statusbar", { id: "harpoon.mark", order: 18, component: HarpoonStatus, props: { align: "right", harpoon: service } });
    ctx.worktreeFiles.onRename((from, to) => void service.followMove(from, to));
    ctx.worktreeFiles.onChange(() => {
      if (service.isMenuOpen()) {
        void service.findMissing();
      }
    });
    // The menu takes its keys where it has the focus; no binding may act on them behind it.
    ctx.keymap.subscribe(KeyPriority.overlay, (event) => {
      if (!service.isMenuOpen()) {
        return false;
      }
      return !(event.ctrlKey || event.altKey || event.metaKey);
    });
  },
};
