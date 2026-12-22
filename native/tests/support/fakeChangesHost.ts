// A stand-in for git on a worktree, so the Git changes service runs under `bun test`. It answers
// the files a test gives it and records what it was asked to do.

import type { DiffFile } from "../../../src/shared/types";
import type { ChangesHost } from "../../plugins/git-changes/changesHost";

export class FakeChangesHost implements ChangesHost {
  /** The stages, unstages and commits, in order. */
  calls: { command: "stage" | "unstage" | "commit"; worktreePath: string; argument: string[] | string }[] = [];
  /** While set, staging, unstaging and committing fail with it. */
  failWith: string | null = null;

  constructor(public files: DiffFile[]) {}

  async changedFiles(): Promise<DiffFile[]> {
    return this.files;
  }

  async stage(worktreePath: string, paths: string[]): Promise<void> {
    this.record("stage", worktreePath, paths);
  }

  async unstage(worktreePath: string, paths: string[]): Promise<void> {
    this.record("unstage", worktreePath, paths);
  }

  async commit(worktreePath: string, message: string): Promise<string> {
    this.record("commit", worktreePath, message);
    return "[main abc] message";
  }

  /** Notes a call, or throws what `failWith` says. */
  private record(command: "stage" | "unstage" | "commit", worktreePath: string, argument: string[] | string): void {
    if (this.failWith !== null) {
      throw new Error(this.failWith);
    }
    this.calls.push({ command, worktreePath, argument });
  }
}
