// The buffer picker plugin: `space b b` in vim's normal mode, or the "Go to open file" command, lists
// the files that are open, in any pane, fuzzy matched as you type. Enter shows one in the focused pane.

import type { Context } from "@neoworks/extension-system";
import type { PickerItem, PickerLoad, PickerSource } from "../picker/service";
import { bufferItem } from "./items";

export const bufferPicker = {
  name: "buffer-picker",
  inject: ["commands", "keymap", "picker", "ripgrep", "editor"],
  apply(ctx: Context) {
    ctx.commands.register({
      id: "picker.buffers",
      title: "Go to open file",
      group: "Go",
      keywords: "buffers tabs switch picker",
      run: () => ctx.picker.open(bufferSource(ctx)),
    });
    ctx.keymap.bind([
      { id: "picker.buffers.bb", keys: "leader b b", command: "picker.buffers", group: "Go", description: "Buffers" },
      { id: "picker.buffers.fb", keys: "leader f b", command: "picker.buffers", description: "Buffers" },
      { id: "picker.buffers.comma", keys: "leader ,", command: "picker.buffers", description: "Switch buffer" },
    ]);
  },
};

/** Where the picker gets the open files, and what choosing one does. */
function bufferSource(ctx: Context): PickerSource {
  return {
    placeholder: "Go to open file",
    mode: "filter",
    load: async () => loadBuffers(ctx),
    choose: (item: PickerItem) => ctx.editor.open(item.target.path),
  };
}

/** Lists the open documents that have a file. */
function loadBuffers(ctx: Context): PickerLoad {
  const root = ctx.ripgrep.root();
  const items = ctx.editor
    .buffers()
    .filter((buffer) => buffer.path !== "")
    .map((buffer) => bufferItem(root, buffer));
  if (items.length === 0) {
    return { items, message: "No file is open" };
  }
  return { items, message: `${items.length} open` };
}
