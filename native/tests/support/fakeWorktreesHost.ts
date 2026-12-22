// A stand-in for the native host's worktree commands, over a list the test owns, so the services
// that make and remove worktrees run under `bun test`.

import type { Worktree } from "../../../src/shared/types";
import type { NewWorktree, WorktreeComparison, WorktreesHost } from "../../plugins/worktrees/worktreesHost";

export class FakeWorktreesHost implements WorktreesHost {
  created: NewWorktree[] = [];
  removed: { repository: string; path: string; force: boolean }[] = [];
  copied: { from: string; to: string }[] = [];
  /** The base each worktree was last compared with, by path. */
  bases: Record<string, string> = {};
  /** What comparing answers, by the worktree's path; level and unchanged for the others. */
  comparisons: Record<string, WorktreeComparison> = {};
  /** What git says when it refuses to make a worktree. */
  createFails: string | null = null;
  /** What goes wrong with copying the env files. */
  copyFails: string | null = null;

  /** `list` holds the repository's worktrees, and follows what is made and removed. */
  constructor(public list: Worktree[]) {}

  async create(worktree: NewWorktree): Promise<Worktree> {
    this.created.push(worktree);
    if (this.createFails !== null) {
      throw new Error(this.createFails);
    }
    const path = `${worktree.repository}/${worktree.directory}/${worktree.name}`;
    const made: Worktree = {
      id: path,
      name: worktree.name,
      path,
      branch: "abcd1234",
      isMain: false,
      isDetached: true,
      locked: false,
      dirty: false,
      portSlot: 0,
    };
    if (worktree.branch !== undefined) {
      made.branch = worktree.branch;
      made.isDetached = false;
    }
    this.list = [...this.list, made];
    return made;
  }

  async remove(repository: string, path: string, force: boolean): Promise<void> {
    this.removed.push({ repository, path, force });
    this.list = this.list.filter((worktree) => worktree.path !== path);
  }

  async compare(worktreePath: string, base: string): Promise<WorktreeComparison> {
    this.bases[worktreePath] = base;
    const comparison = this.comparisons[worktreePath];
    if (comparison === undefined) {
      return { position: { ahead: 0, behind: 0 }, added: 0, removed: 0 };
    }
    return comparison;
  }

  async copyEnvFiles(from: string, to: string): Promise<string[]> {
    if (this.copyFails !== null) {
      throw new Error(this.copyFails);
    }
    this.copied.push({ from, to });
    return [];
  }
}
