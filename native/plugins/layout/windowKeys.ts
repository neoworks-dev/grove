// LazyVim's window keys for vim's normal mode. Kept apart from the plugin so a test can read them
// without the host.

/**
 * `space w` is LazyVim's `Ctrl-W` prefix; only the keys that have a command here are bound, since
 * there is no command yet to move to the pane on one side.
 */
export const WINDOW_VIM_KEYS = [
  { id: "window.splitDown.dash", keys: "leader -", command: "window.splitDown", description: "Split window below" },
  { id: "window.splitRight.bar", keys: "leader |", command: "window.splitRight", description: "Split window right" },
  { id: "window.splitDown.s", keys: "leader w s", command: "window.splitDown", description: "Split window below" },
  { id: "window.splitRight.v", keys: "leader w v", command: "window.splitRight", description: "Split window right" },
  { id: "window.close.d", keys: "leader w d", command: "window.close", description: "Delete window" },
  { id: "window.close.c", keys: "leader w c", command: "window.close", description: "Close window" },
  { id: "window.close.q", keys: "leader w q", command: "window.close", description: "Quit window" },
  { id: "window.focusNext.w", keys: "leader w w", command: "window.focusNext", description: "Other window" },
];
