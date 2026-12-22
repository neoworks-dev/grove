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
}

/** What holds without a file. */
export const DEFAULT_WORKTREES_CONFIG: WorktreesConfig = {
  directory: "../.worktrees",
  baseBranch: "main",
  copyEnvFiles: true,
};

/** The file a repository's configuration is in. */
export function configPath(repoPath: string): string {
  return `${repoPath}/grove.config.yaml`;
}

/** Reads the configuration from the file's text. Throws when the text is not YAML. */
export function parseWorktreesConfig(text: string): WorktreesConfig {
  const config = { ...DEFAULT_WORKTREES_CONFIG };
  // A file with nothing but comments has no document at all, which `load` would refuse.
  const root = fieldsOf(loadAll(text)[0]);
  const workbench = fieldsOf(root.workbench);
  const setup = fieldsOf(root.setup);
  if (typeof workbench.worktrees_dir === "string") {
    config.directory = workbench.worktrees_dir;
  }
  if (typeof workbench.default_base_branch === "string") {
    config.baseBranch = workbench.default_base_branch;
  }
  if (typeof setup.copy_env === "boolean") {
    config.copyEnvFiles = setup.copy_env;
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
