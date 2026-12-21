// What asking the agent adds to the command palette and the keymap. Kept apart from `index.ts`,
// which imports the component, so it runs under `bun test`.

import type { Context } from "@neoworks/extension-system";
import { KeyPriority } from "../../kernel/keymap";
import type { AgentAskService } from "./service";

/** Registers the command and its key. */
export function registerAskCommands(ctx: Context, service: AgentAskService): void {
  ctx.commands.register({
    id: "agents.askAboutSelection",
    title: "Agent: ask about the selected lines",
    group: "Agent",
    keywords: "agent ask selection question chat send",
    when: () => service.canAsk(),
    run: () => service.begin(),
  });
  ctx.keymap.bind([
    { id: "agents.askAboutSelection.leader", keys: "leader a a", command: "agents.askAboutSelection", description: "Ask the agent", when: () => service.canAsk() },
  ]);
  // The input types into its own field, so the bindings stand down while it is open.
  ctx.keymap.subscribe(KeyPriority.overlay, () => service.isAsking());
}
