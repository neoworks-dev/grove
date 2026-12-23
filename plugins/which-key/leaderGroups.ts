// The names which-key gives the leader's prefixes, as LazyVim's which-key spec does, so that
// `space c` reads `+code` however many plugins bind keys under it.

/** A key prefix and the name of the group of keys under it. */
export interface LeaderGroup {
  keys: string;
  name: string;
}

export const LEADER_GROUPS: LeaderGroup[] = [
  { keys: "leader tab", name: "tabs" },
  { keys: "leader a", name: "agent" },
  { keys: "leader b", name: "buffer" },
  { keys: "leader c", name: "code" },
  { keys: "leader f", name: "file/find" },
  { keys: "leader g", name: "git" },
  { keys: "leader g h", name: "hunks" },
  { keys: "leader p", name: "processes" },
  { keys: "leader q", name: "quit/session" },
  { keys: "leader s", name: "search" },
  { keys: "leader t", name: "terminal" },
  { keys: "leader u", name: "ui" },
  { keys: "leader w", name: "windows" },
];
