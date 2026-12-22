// The agent-ask plugin: `space a a` on the selected lines of a file opens an input under them, and
// what is typed there goes to the agent at once with the lines quoted. A diff tab keeps the same
// keys for review comments, which wait to be sent together.

import type { Context } from "@neoworks/extension-system";
import AskLayer from "./AskLayer.svelte";
import { registerAskCommands } from "./commands";
import { AgentAskService } from "./service";

export const agentAsk = {
  name: "agent-ask",
  inject: ["slots", "commands", "keymap", "editor", "diff", "layout", "workspace", "agents"],
  apply(ctx: Context) {
    const service = new AgentAskService(
      ctx,
      ctx.editor,
      ctx.layout,
      { paths: () => ctx.workspace.worktrees().map((worktree: { path: string }) => worktree.path) },
      {
        sessionFor: (worktreePath, absolutePaths) => ctx.agents.reviewSessionFor(worktreePath, absolutePaths),
        send: (sessionId, text, shown) => ctx.agents.sendReview(sessionId, text, shown),
      },
      { tell: (text) => ctx.diff.tell(text) },
    );
    ctx.slots.register("editor.overlay", { id: "agent.ask", component: AskLayer, props: { ask: service } });
    registerAskCommands(ctx, service);
  },
};
