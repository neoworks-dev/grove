// What a repository's `grove.config.yaml` says about its worktrees. The file is optional, and so is
// everything in it: what is missing, or is not of the right type, has a default.

import { loadAll } from "js-yaml";

export interface WorktreesConfig {
  /** Where worktrees go, counted from the repository's root. */
  directory: string;
  /** The branch new worktrees start from and are compared with. */
  baseBranch: string;
  /** Whether a new worktree gets the env files git does not track. */
  copyEnvFiles: boolean;
  setup: SetupCommands;
  ports: PortsConfig;
}

/** Lines of shell that prepare a new worktree. The repository's author wrote them, so the user is asked before any runs. */
export interface SetupCommands {
  /** Run for the repository's first new worktree only. */
  once: string[];
  /** Run for every new worktree, after those. */
  perWorktree: string[];
}

/** The ports each worktree has to itself: `count` of them, the first worktree's beginning at `start`. */
export interface PortsConfig {
  start: number;
  count: number;
}

/** What holds without a file. */
export const DEFAULT_WORKTREES_CONFIG: WorktreesConfig = {
  directory: "../.worktrees",
  baseBranch: "main",
  copyEnvFiles: true,
  setup: { once: [], perWorktree: [] },
  ports: { start: 3100, count: 10 },
};

/** The highest port there is. */
const HIGHEST_PORT = 65535;

/** The file a repository's configuration is in. */
export function configPath(repoPath: string): string {
  return `${repoPath}/grove.config.yaml`;
}

/** Reads the configuration from the file's text. Throws when the text is not YAML. */
export function parseWorktreesConfig(text: string): WorktreesConfig {
  // A file with nothing but comments has no document at all, which `load` would refuse.
  const root = fieldsOf(loadAll(text)[0]);
  const workbench = fieldsOf(root.workbench);
  const setup = fieldsOf(root.setup);
  const ports = fieldsOf(root.ports);
  const config: WorktreesConfig = {
    ...DEFAULT_WORKTREES_CONFIG,
    setup: { once: textsOf(setup.once), perWorktree: textsOf(setup.per_worktree) },
    ports: { ...DEFAULT_WORKTREES_CONFIG.ports },
  };
  if (typeof workbench.worktrees_dir === "string") {
    config.directory = workbench.worktrees_dir;
  }
  if (typeof workbench.default_base_branch === "string") {
    config.baseBranch = workbench.default_base_branch;
  }
  if (typeof setup.copy_env === "boolean") {
    config.copyEnvFiles = setup.copy_env;
  }
  if (isPortNumber(ports.start)) {
    config.ports.start = ports.start;
  }
  if (isPortNumber(ports.count_per_worktree)) {
    config.ports.count = ports.count_per_worktree;
  }
  return config;
}

/** A value's named fields; none for a value that is not a mapping. */
function fieldsOf(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  return value as Record<string, unknown>;
}

/** The texts in a list, leaving out what is not a text or is blank. */
function textsOf(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
}

/** Whether a value can be a port, or a number of ports. */
function isPortNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= HIGHEST_PORT;
}
