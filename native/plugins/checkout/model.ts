// What the checkout plugin works out from git's branch lists, as plain functions: which branches to
// offer, which one a name means, and the sentences for what stops a checkout.

import type { BranchRef, RefList } from "../../../src/shared/types";

/** A branch the picker offers. */
export interface BranchChoice {
  /** Git's name for it: `feature`, or `origin/feature` for a remote one. */
  name: string;
  /** Whether it is a remote-tracking branch, which is checked out as a local branch of its own. */
  remote: boolean;
  /** Whether it is the branch the worktree is on now. */
  current: boolean;
  /** The latest commit's subject. */
  subject: string;
  /** Where else it is checked out, which git refuses to do twice; null when nowhere else. */
  elsewhere: string | null;
}

/** The branches to offer: local ones first, then remote ones whose local counterpart does not exist yet. */
export function branchChoices(refs: RefList, worktreePath: string): BranchChoice[] {
  const choices: BranchChoice[] = [];
  for (const branch of refs.local) {
    choices.push(choiceOf(branch, false, worktreePath));
  }
  const localNames = new Set(refs.local.map((branch) => branch.name));
  for (const branch of refs.remote) {
    if (localNames.has(localName(branch.name))) {
      continue;
    }
    choices.push(choiceOf(branch, true, worktreePath));
  }
  return choices;
}

/** A branch of git's list as a choice. */
function choiceOf(branch: BranchRef, remote: boolean, worktreePath: string): BranchChoice {
  let elsewhere: string | null = null;
  if (branch.worktreePath !== null && branch.worktreePath !== worktreePath) {
    elsewhere = branch.worktreePath;
  }
  return { name: branch.name, remote, current: branch.current, subject: branch.subject, elsewhere };
}

/** The name of the local branch that checking out a remote-tracking one makes: `feature` for `origin/feature`. */
export function localName(remoteBranchName: string): string {
  return remoteBranchName.slice(remoteBranchName.indexOf("/") + 1);
}

/**
 * The branch a name means: a local branch by that name, else a remote-tracking branch by that
 * full name (`origin/feature`), else the one remote-tracking branch whose local name it is. Null
 * when there is none, or when several remotes have it and the name does not say which.
 */
export function findBranch(refs: RefList, name: string, worktreePath: string): BranchChoice | null {
  const choices = branchChoices(refs, worktreePath);
  const local = choices.find((choice) => !choice.remote && choice.name === name);
  if (local !== undefined) {
    return local;
  }
  const exact = choices.find((choice) => choice.remote && choice.name === name);
  if (exact !== undefined) {
    return exact;
  }
  const byLocalName = refs.remote.filter((branch) => localName(branch.name) === name);
  if (byLocalName.length !== 1) {
    return null;
  }
  return choiceOf(byLocalName[0], true, worktreePath);
}

/** The sentence for a checkout that is refused because the worktree has changes that are not committed. */
export function uncommittedMessage(worktreeName: string, target: string): string {
  return `Cannot check out ${target}: the worktree "${worktreeName}" has uncommitted changes. Commit, stash or discard them first; nothing was changed.`;
}

/** The sentence for a branch that git would refuse because another worktree has it. */
export function checkedOutElsewhereMessage(branchName: string, path: string): string {
  return `Cannot check out ${branchName}: it is already checked out in ${path}. Switch to that worktree instead.`;
}

/** The sentence for a name that is no branch, or is more than one. */
export function unknownBranchMessage(name: string): string {
  return `There is no branch called "${name}", or several remotes have it. Use the full name, such as origin/${name}, and fetch first if it is new.`;
}
