// What asking the agent adds to the command palette and the keymap. Kept apart from `index.ts`,
// which imports the component, so it runs under `bun test`.

import type { Context } from "@neoworks/extension-system";
import { KeyPriority } from "../../kernel/keymap";
import type { AgentAskService } from "./service";

/** Registers the commands and their keys. */
export function registerAskCommands(ctx: Context, service: AgentAskService): void {
  ctx.commands.register({
    id: "agents.askAboutSelection",
    title: "Agent: ask about the selected lines",
    group: "Agent",
    keywords: "agent ask selection question chat send",
    when: () => service.canAsk(),
    run: () => service.begin(),
  });
  ctx.commands.register({
    id: "agents.askAboutSelection.focus",
    title: "Agent: back to the question being asked",
    group: "Agent",
    keywords: "agent ask question input focus",
    when: () => service.isLeftInFocused(),
    run: () => service.focusInput(),
  });
  ctx.keymap.bind([
    { id: "agents.askAboutSelection.leader", keys: "leader a a", command: "agents.askAboutSelection", description: "Ask the agent", when: () => service.canAsk() },
    { id: "agents.askAboutSelection.focus", keys: "tab", command: "agents.askAboutSelection.focus", description: "Back to the question", when: () => service.isLeftInFocused() },
  ]);
  // The editor leaves Tab to the binding above while the pane has an input the focus left.
  ctx.effect(() => service.passTabToInput(), "agentAsk.passTab");
  // The input types into its own field, so the bindings stand down while it has the keyboard.
  // Once the focus leaves it they work again, so the editor is not left without keys.
  ctx.keymap.subscribe(KeyPriority.overlay, () => service.isTyping());
}
