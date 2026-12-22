// What the review comments add to the command palette, the keymap and the editor's context menu.
// Kept apart from `index.ts`, which imports the components, so it runs under `bun test`.

import type { Context } from "@neoworks/extension-system";
import { KeyPriority } from "../../kernel/keymap";
import type { ReviewCommentsService } from "./service";

/** Registers the commands, their keys and the context menu entry. */
export function registerReviewCommands(ctx: Context, service: ReviewCommentsService): void {
  ctx.commands.register({
    id: "review.addComment",
    title: "Review: comment on this line",
    group: "Git",
    keywords: "review comment note feedback agent diff",
    when: () => service.canComment(),
    run: () => service.beginAtSelection(),
  });
  ctx.commands.register({
    id: "review.send",
    title: "Review: send the comments to the agent",
    group: "Git",
    keywords: "review comments agent feedback",
    when: () => service.countForFocused() > 0,
    run: async () => {
      const worktreePath = service.focusedWorktree();
      if (worktreePath !== null) {
        await service.send(worktreePath);
      }
    },
  });
  ctx.commands.register({
    id: "review.focusDraft",
    title: "Review: back to the comment being written",
    group: "Git",
    keywords: "review comment input focus",
    when: () => service.isLeftInFocused(),
    run: () => service.focusInput(),
  });
  // The editor leaves Tab to the binding below while the pane has an input the focus left.
  ctx.effect(() => service.passTabToInput(), "review.passTab");
  ctx.keymap.bind([
    { id: "review.focusDraft", keys: "tab", command: "review.focusDraft", description: "Back to the comment", when: () => service.isLeftInFocused() },
    { id: "review.addComment", keys: "ctrl+alt+c", command: "review.addComment", group: "Git", description: "Comment on this line" },
    // Under `space a`, the agent's keys, beside `space a a`, which asks the agent at once.
    { id: "review.addComment.leader", keys: "leader a c", command: "review.addComment", description: "Comment for review" },
    { id: "review.send", keys: "leader a S", command: "review.send", description: "Send comments to the agent" },
  ]);
  // The input types into its own field, so the bindings stand down while it has the keyboard.
  // Once the focus leaves it they work again, so the editor is not left without keys.
  ctx.keymap.subscribe(KeyPriority.overlay, () => service.isTyping());
  ctx.menus.registerItems([
    {
      id: "editor.context.review.addComment",
      menuId: "editor.context",
      label: "Comment on This Line",
      group: "3-git",
      order: 5,
      commandId: "review.addComment",
      when: () => service.canComment(),
    },
  ]);
}
