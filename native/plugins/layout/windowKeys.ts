// The window keys, as LazyVim has them. Kept apart from the plugin so a test can read them without
// the host.

/**
 * Ctrl+H/J/K/L move to the pane on that side from anywhere, as LazyVim's do between windows.
 * `space w` is LazyVim's `Ctrl-W` prefix, and holds the rest: splitting, closing, cycling.
 */
export const WINDOW_VIM_KEYS = [
  { id: "window.focus.left", keys: "ctrl+h", command: "window.focus.left", description: "Go to the left window" },
  { id: "window.focus.down", keys: "ctrl+j", command: "window.focus.down", description: "Go to the lower window" },
  { id: "window.focus.up", keys: "ctrl+k", command: "window.focus.up", description: "Go to the upper window" },
  { id: "window.focus.right", keys: "ctrl+l", command: "window.focus.right", description: "Go to the right window" },
  { id: "window.focus.left.leader", keys: "leader w h", command: "window.focus.left", description: "Go to the left window" },
  { id: "window.focus.down.leader", keys: "leader w j", command: "window.focus.down", description: "Go to the lower window" },
  { id: "window.focus.up.leader", keys: "leader w k", command: "window.focus.up", description: "Go to the upper window" },
  { id: "window.focus.right.leader", keys: "leader w l", command: "window.focus.right", description: "Go to the right window" },
  { id: "window.splitDown.dash", keys: "leader -", command: "window.splitDown", description: "Split window below" },
  { id: "window.splitRight.bar", keys: "leader |", command: "window.splitRight", description: "Split window right" },
  { id: "window.splitDown.s", keys: "leader w s", command: "window.splitDown", description: "Split window below" },
  { id: "window.splitRight.v", keys: "leader w v", command: "window.splitRight", description: "Split window right" },
  { id: "window.close.d", keys: "leader w d", command: "window.close", description: "Delete window" },
  { id: "window.close.c", keys: "leader w c", command: "window.close", description: "Close window" },
  { id: "window.close.q", keys: "leader w q", command: "window.close", description: "Quit window" },
  { id: "window.focusNext.w", keys: "leader w w", command: "window.focusNext", description: "Other window" },
];
