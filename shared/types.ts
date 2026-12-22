// Types more than one plugin passes around: the repository, its worktrees, their files and what
// changed in them. The Rust host answers in these shapes too.

export interface RepoInfo {
  path: string;
  name: string;
  currentBranch: string;
  /** A folder in no git repository: its one worktree is the folder itself, with no branch. */
  plainFolder?: boolean;
}

export interface Worktree {
  /** Stays the same for as long as the worktree is at its path. */
  id: string;
  /** The last segment of the path. */
  name: string;
  path: string;
  /** The branch's name, or the short commit of a detached HEAD. */
  branch: string;
  isMain: boolean;
  isDetached: boolean;
  locked: boolean;
  dirty: boolean;
  /** Which block of ports the worktree has. */
  portSlot: number;
}

export interface FileNode {
  name: string;
  path: string;
  /** The path from the worktree's root. */
  relPath: string;
  isDir: boolean;
}

export type DiffChangeType = "added" | "modified" | "deleted" | "renamed" | "untracked";

export interface DiffFile {
  path: string;
  /** Where a renamed file was. */
  oldPath?: string;
  changeType: DiffChangeType;
  staged: boolean;
}

/** The commit a branch is reviewed against: where it left the base branch, and the ref that was used to find it. */
export interface ReviewBase {
  commit: string;
  /** The ref the merge base was taken against, such as `origin/main`. */
  ref: string;
}

/** One file that differs between a commit and the working tree, for a review. */
export interface ReviewFile {
  path: string;
  /** Where a renamed file was. */
  oldPath?: string;
  changeType: DiffChangeType;
  /**
   * Names the file's content in the working tree, so a mark that was made on one content can tell
   * when the file has become another: git's hash of it, or `deleted` for a file that is gone.
   */
  blob: string;
}

/** How far a branch has come since a commit a review was finished at. */
export interface CommitsSince {
  /** False when the commit is gone from the repository, such as after a force-push and a garbage collection. */
  known: boolean;
  /** How many commits the branch has that the commit does not. */
  commits: number;
}
