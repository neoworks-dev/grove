// The diff plugin: the `diff` service, and the commands and keys that move between changes and
// stage, unstage, revert or preview the hunk under the cursor. Hunks are the ones of a file
// against HEAD or the index. A diff is a tab of an ordinary editor pane, inline or side by side as
// the `mode` setting says, with a strip of buttons over it.

import type { Context } from "@neoworks/extension-system";
import { defineSettings, setting } from "../../kernel/settings";
import DiffNotice from "./DiffNotice.svelte";
import InlineDiffBar from "./InlineDiffBar.svelte";
import { gpuiDiffHost } from "./diffHost";
import type { DiffMode } from "./model";
import { DiffService } from "./service";

export const diffSettings = defineSettings({
  mode: setting.enum({
    label: "Diff layout",
    description: "How a diff tab starts: the removed lines between the new ones, or the old text beside the new.",
    default: "inline",
    live: true,
    options: [
      { value: "inline", label: "Inline" },
      { value: "split", label: "Side by side" },
    ],
  }),
});

export const diff = {
  name: "diff",
  Config: diffSettings,
  inject: ["slots", "commands", "keymap", "editor", "layout", "sidecar", "settings"],
  apply(ctx: Context, config: { mode: DiffMode }) {
    const service = new DiffService(ctx, ctx.editor, ctx.layout, gpuiDiffHost(), {
      onFilesChanged: (handler) => ctx.sidecar.on("event:fs-change", handler),
    });
    service.configure(config.mode);
    ctx.settings.onLive((change) => service.configure((change.config as unknown as { mode: DiffMode }).mode));
    // Drawn in the strip over a diff in an editor; a plugin adds what belongs to the file's changes.
    ctx.slots.declare("diff.inline.actions", "list");
    ctx.slots.register("editor.breadcrumbs", { id: "diff.inline", order: 10, component: InlineDiffBar, props: { diff: service, editor: ctx.editor } });
    ctx.slots.register("statusbar", { id: "diff.notice", order: 20, component: DiffNotice, props: { diff: service } });
    registerCommands(ctx, service);
  },
};

/** Registers the diff and hunk commands and their keys. */
function registerCommands(ctx: Context, service: DiffService): void {
  const hasFile = () => {
    const active = ctx.editor.active();
    return active !== null && active.path !== "";
  };
  const inDiffOrFile = () => service.hasFocusedDiffTab() || hasFile();
  ctx.commands.register({
    id: "diff.openFile",
    title: "Diff: show this file's changes",
    group: "Git",
    keywords: "changes compare head inline",
    when: hasFile,
    run: async () => {
      const active = ctx.editor.active();
      if (active !== null) {
        await service.showInEditor(active.path, "head");
      }
    },
  });
  ctx.commands.register({
    id: "diff.toggleInline",
    title: "Diff: show or hide this file's changes",
    group: "Git",
    keywords: "changes compare head inline toggle",
    when: hasFile,
    run: () => service.toggleInEditor(),
  });
  ctx.commands.register({
    id: "diff.toggleMode",
    title: "Diff: switch between inline and side by side",
    group: "Git",
    keywords: "split side by side inline",
    when: () => service.hasFocusedDiffTab(),
    run: () => service.toggleMode(),
  });
  ctx.commands.register({ id: "diff.nextChange", title: "Git: go to next change", group: "Git", when: inDiffOrFile, run: () => service.stepChange(1) });
  ctx.commands.register({
    id: "diff.previousChange",
    title: "Git: go to previous change",
    group: "Git",
    when: inDiffOrFile,
    run: () => service.stepChange(-1),
  });
  ctx.commands.register({ id: "git.stageHunk", title: "Git: stage hunk at cursor", group: "Git", when: inDiffOrFile, run: () => service.stageHunk() });
  ctx.commands.register({
    id: "git.unstageHunk",
    title: "Git: unstage hunk at cursor",
    group: "Git",
    when: () => service.hasFocusedStagedDiff(),
    run: () => service.unstageHunk(),
  });
  ctx.commands.register({ id: "git.revertHunk", title: "Git: revert hunk at cursor", group: "Git", when: inDiffOrFile, run: () => service.revertHunk() });
  ctx.commands.register({ id: "git.previewHunk", title: "Git: preview hunk at cursor", group: "Git", when: hasFile, run: () => service.previewHunk() });
  ctx.keymap.bind([
    { id: "diff.nextChange", keys: "alt+down", command: "diff.nextChange", description: "Next change" },
    { id: "diff.nextChange.f7", keys: "f7", command: "diff.nextChange", description: "Next change" },
    { id: "diff.previousChange", keys: "alt+up", command: "diff.previousChange", description: "Previous change" },
    { id: "diff.previousChange.f7", keys: "shift+f7", command: "diff.previousChange", description: "Previous change" },
    // LazyVim's gitsigns keys for hunks, under `space g h`.
    { id: "git.stageHunk.leader", keys: "leader g h s", command: "git.stageHunk", description: "Stage hunk" },
    { id: "git.revertHunk.leader", keys: "leader g h r", command: "git.revertHunk", description: "Reset hunk" },
    { id: "git.unstageHunk.leader", keys: "leader g h u", command: "git.unstageHunk", description: "Undo stage hunk" },
    { id: "git.previewHunk.leader", keys: "leader g h p", command: "git.previewHunk", description: "Preview hunk" },
  ]);
}
