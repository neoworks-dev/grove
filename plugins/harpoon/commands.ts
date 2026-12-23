// Harpoon's commands and vim keys, as data and one function, so they run under `bun test`. The
// keys are those of LazyVim's harpoon extra.

import type { Context } from "@neoworks/extension-system";
import type { HarpoonService } from "./service";

/** The slots that have a command and a key of their own. */
const NUMBERED_SLOTS = [1, 2, 3, 4, 5, 6, 7, 8, 9];

/** Registers the palette's commands and the leader keys for the marks. */
export function registerHarpoonCommands(ctx: Context, service: HarpoonService): void {
  const hasFile = () => service.worktreePath() !== null && service.currentPath() !== null;
  const hasMarks = () => service.marks().length > 0;
  const group = "Harpoon";
  ctx.commands.register({ id: "harpoon.add", title: "Harpoon: mark this file", group, keywords: "pin bookmark", when: hasFile, run: () => service.add() });
  ctx.commands.register({ id: "harpoon.remove", title: "Harpoon: unmark this file", group, keywords: "unpin remove", when: () => service.currentSlot() !== -1, run: () => service.removeCurrent() });
  ctx.commands.register({ id: "harpoon.clear", title: "Harpoon: clear all marks", group, when: hasMarks, run: () => service.clear() });
  ctx.commands.register({ id: "harpoon.menu", title: "Harpoon: quick menu", group, keywords: "marks list", run: () => service.openMenu() });
  ctx.commands.register({ id: "harpoon.next", title: "Harpoon: next marked file", group, when: hasMarks, run: () => service.step(1) });
  ctx.commands.register({ id: "harpoon.previous", title: "Harpoon: previous marked file", group, when: hasMarks, run: () => service.step(-1) });
  for (const number of NUMBERED_SLOTS) {
    ctx.commands.register({
      id: `harpoon.goto${number}`,
      title: `Harpoon: go to marked file ${number}`,
      group,
      when: () => service.marks().length >= number,
      run: () => service.goTo(number - 1),
    });
  }
  ctx.keymap.bind([
    { id: "harpoon.add.leader", keys: "leader H", command: "harpoon.add", description: "Harpoon file" },
    { id: "harpoon.menu.leader", keys: "leader h", command: "harpoon.menu", description: "Harpoon menu" },
    ...NUMBERED_SLOTS.map((number) => ({
      id: `harpoon.goto${number}.leader`,
      keys: `leader ${number}`,
      command: `harpoon.goto${number}`,
      description: `Harpoon file ${number}`,
    })),
  ]);
}
