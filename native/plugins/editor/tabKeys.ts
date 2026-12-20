// LazyVim's keys for the editor's tabs, which it calls buffers and tab pages, in vim's normal mode.
// Kept apart from the plugin so a test can read them without the host.

/**
 * `H` and `L` take the place of vim's screen-row motions, as they do in LazyVim. LazyVim's `]b`
 * and `[b` are not here: a `]` or `[` that waits for more keys would take the editor's own `]c`.
 */
export const TAB_VIM_KEYS = [
  { id: "go.previousTab.vim", keys: "H", command: "go.previousTab", description: "Previous buffer" },
  { id: "go.nextTab.vim", keys: "L", command: "go.nextTab", description: "Next buffer" },
  { id: "go.previousTab.leader", keys: "leader tab [", command: "go.previousTab", description: "Previous tab" },
  { id: "go.nextTab.leader", keys: "leader tab ]", command: "go.nextTab", description: "Next tab" },
  { id: "file.closeTab.buffer", keys: "leader b d", command: "file.closeTab", description: "Delete buffer" },
  { id: "file.closeTab.leader", keys: "leader tab d", command: "file.closeTab", description: "Close tab" },
];
