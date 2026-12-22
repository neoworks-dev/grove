// LazyVim's keys for the editor's tabs, which it calls buffers and tab pages, in vim's normal mode.
// Kept apart from the plugin so a test can read them without the host.

/**
 * Only the leader reaches the keymap from vim's normal mode, so LazyVim's `H`, `L`, `]b` and `[b`
 * are not here: they would have to be keys of the editor's own vim layer, where `H` and `L` are
 * the screen-row motions.
 */
export const TAB_VIM_KEYS = [
  { id: "go.previousTab.leader", keys: "leader tab [", command: "go.previousTab", description: "Previous tab" },
  { id: "go.nextTab.leader", keys: "leader tab ]", command: "go.nextTab", description: "Next tab" },
  { id: "file.closeTab.buffer", keys: "leader b d", command: "file.closeTab", description: "Delete buffer" },
  { id: "file.closeTab.leader", keys: "leader tab d", command: "file.closeTab", description: "Close tab" },
];
