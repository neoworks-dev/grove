// The sidecar's half of a review, against real repositories in a temporary directory: where a
// branch left its base, and which files differ from there.

import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { commitsSince, DELETED_BLOB, filesSince, headOf, keepCommit, mergeBaseOf } from "../../src/main/pullReview";

const roots: string[] = [];

afterAll(() => {
  for (const root of roots) {
    rmSync(root, { recursive: true, force: true });
  }
});

/** Runs git in a directory and answers what it printed. */
function git(directory: string, ...args: string[]): string {
  return execFileSync("git", ["-C", directory, "-c", "user.name=Ada", "-c", "user.email=ada@example.com", ...args], { encoding: "utf8" }).trim();
}

/** Writes a file, making its folders, and commits everything. */
function commitFile(directory: string, path: string, text: string, message: string): string {
  mkdirSync(join(directory, path, ".."), { recursive: true });
  writeFileSync(join(directory, path), text);
  git(directory, "add", "-A");
  git(directory, "commit", "-q", "-m", message);
  return git(directory, "rev-parse", "HEAD");
}

/**
 * A clone of a bare `origin` whose `main` has moved on after `feature` was made from it, with
 * `feature` checked out. Answers the clone and the commit `feature` left `main` at.
 */
function repositoryWithFeature(): { clone: string; forkPoint: string } {
  const root = mkdtempSync(join(tmpdir(), "grove-review-"));
  roots.push(root);
  const origin = join(root, "origin.git");
  const clone = join(root, "clone");
  git(root, "init", "-q", "--bare", "-b", "main", origin);
  git(root, "clone", "-q", origin, clone);
  git(clone, "checkout", "-q", "-b", "main");
  commitFile(clone, "keep.txt", "keep\n", "Start");
  const forkPoint = commitFile(clone, "src/a.ts", "one\n", "Add a");
  git(clone, "push", "-q", "-u", "origin", "main");
  git(clone, "checkout", "-q", "-b", "feature");
  commitFile(clone, "src/a.ts", "one\ntwo\n", "Change a");
  commitFile(clone, "docs/new.md", "new\n", "Add docs");
  git(clone, "checkout", "-q", "main");
  commitFile(clone, "later.txt", "later\n", "Land something else");
  git(clone, "push", "-q", "origin", "main");
  git(clone, "checkout", "-q", "feature");
  return { clone, forkPoint };
}

describe("where a branch left its base", () => {
  test("is the merge base, not the tip the base has reached since", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    const base = await mergeBaseOf(clone, "main", false);
    expect(base.commit).toBe(forkPoint);
    expect(base.ref).toBe("origin/main");
  });

  test("fetches the remote's copy first when asked, so a base that moved on the remote is found", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    const other = join(clone, "..", "other");
    git(clone, "clone", "-q", join(clone, "..", "origin.git"), other);
    git(other, "checkout", "-q", "main");
    commitFile(other, "elsewhere.txt", "x\n", "Land from another clone");
    git(other, "push", "-q", "origin", "main");
    const stale = await mergeBaseOf(clone, "main", false);
    const fresh = await mergeBaseOf(clone, "main", true);
    expect(stale.commit).toBe(forkPoint);
    expect(fresh.commit).toBe(forkPoint);
    expect(git(clone, "rev-parse", "origin/main")).toBe(git(other, "rev-parse", "HEAD"));
  });

  test("falls back to the local branch when no remote has it", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    git(clone, "branch", "side", forkPoint);
    const base = await mergeBaseOf(clone, "side", false);
    expect(base).toEqual({ commit: forkPoint, ref: "side" });
  });

  test("a branch that does not exist is refused with a sentence", async () => {
    const { clone } = repositoryWithFeature();
    await expect(mergeBaseOf(clone, "nowhere", false)).rejects.toThrow("Could not find where this branch left nowhere.");
  });
});

describe("the files that differ from a commit", () => {
  test("are what the branch changed, and not what the base got after it", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    const files = await filesSince(clone, forkPoint);
    expect(files.map((file) => `${file.changeType} ${file.path}`)).toEqual(["added docs/new.md", "modified src/a.ts"]);
  });

  test("each name their content, so a mark made on one content can tell when the file became another", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    const before = await filesSince(clone, forkPoint);
    expect(before.find((file) => file.path === "src/a.ts")?.blob).toBe(git(clone, "hash-object", "src/a.ts"));
    const unchanged = await filesSince(clone, forkPoint);
    expect(unchanged).toEqual(before);
    writeFileSync(join(clone, "src/a.ts"), "one\ntwo\nthree\n");
    const after = await filesSince(clone, forkPoint);
    expect(after.find((file) => file.path === "src/a.ts")?.blob).not.toBe(before.find((file) => file.path === "src/a.ts")?.blob);
    expect(after.find((file) => file.path === "docs/new.md")?.blob).toBe(before.find((file) => file.path === "docs/new.md")?.blob);
  });

  test("a file that is gone says so instead of a hash, and a file git cannot read does not stop the others", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    git(clone, "rm", "-q", "keep.txt");
    mkdirSync(join(clone, "vendor/lib"), { recursive: true });
    const files = await filesSince(clone, forkPoint);
    expect(files.find((file) => file.path === "keep.txt")).toMatchObject({ changeType: "deleted", blob: DELETED_BLOB });
    expect(files.find((file) => file.path === "docs/new.md")?.blob).toBe(git(clone, "hash-object", "docs/new.md"));
  });

  test("include edits in the working tree and files git does not know yet", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    writeFileSync(join(clone, "keep.txt"), "changed\n");
    writeFileSync(join(clone, "scratch.txt"), "x\n");
    const files = await filesSince(clone, forkPoint);
    expect(files.map((file) => `${file.changeType} ${file.path}`)).toEqual([
      "added docs/new.md",
      "modified keep.txt",
      "modified src/a.ts",
      "untracked scratch.txt",
    ]);
  });

  test("a renamed file says where it was", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    git(clone, "mv", "src/a.ts", "src/b.ts");
    git(clone, "commit", "-q", "-m", "Rename");
    const files = await filesSince(clone, forkPoint);
    expect(files.find((file) => file.path === "src/b.ts")).toMatchObject({ path: "src/b.ts", oldPath: "src/a.ts", changeType: "renamed" });
  });
});

describe("what came in since a review was finished", () => {
  test("is the commits the branch has on top of the one that was reviewed", async () => {
    const { clone } = repositoryWithFeature();
    const reviewed = await headOf(clone);
    expect(await commitsSince(clone, reviewed, null, null)).toEqual({ known: true, commits: 0 });
    commitFile(clone, "src/c.ts", "c\n", "Add c");
    commitFile(clone, "src/d.ts", "d\n", "Add d");
    expect(await commitsSince(clone, reviewed, null, null)).toEqual({ known: true, commits: 2 });
  });

  test("after a force-push counts what the new branch has that the reviewed commit did not", async () => {
    const { clone, forkPoint } = repositoryWithFeature();
    const reviewed = await headOf(clone);
    git(clone, "reset", "-q", "--hard", forkPoint);
    commitFile(clone, "src/a.ts", "rewritten\n", "Rewrite a");
    expect(await commitsSince(clone, reviewed, null, null)).toEqual({ known: true, commits: 1 });
  });

  test("a commit that is not in the repository is said to be unknown, not counted", async () => {
    const { clone } = repositoryWithFeature();
    expect(await commitsSince(clone, "0123456789abcdef0123456789abcdef01234567", null, null)).toEqual({ known: false, commits: 0 });
  });

  test("a pull request's head that has not been fetched yet is fetched, and then counted", async () => {
    const { clone } = repositoryWithFeature();
    const reviewed = await headOf(clone);
    const origin = join(clone, "..", "origin.git");
    const other = join(clone, "..", "other");
    git(clone, "push", "-q", "origin", "feature");
    git(clone, "clone", "-q", origin, other);
    git(other, "checkout", "-q", "-b", "pushed", "origin/feature");
    commitFile(other, "src/e.ts", "e\n", "Add e");
    commitFile(other, "src/f.ts", "f\n", "Add f");
    const tip = git(other, "rev-parse", "HEAD");
    git(other, "push", "-q", "origin", "HEAD:refs/pull/5/head");
    expect(await commitsSince(clone, reviewed, tip, null)).toEqual({ known: false, commits: 0 });
    expect(await commitsSince(clone, reviewed, tip, 5)).toEqual({ known: true, commits: 2 });
  });

  test("kept under a ref of its own, a commit survives its branch being deleted", async () => {
    const { clone } = repositoryWithFeature();
    const reviewed = await headOf(clone);
    await keepCommit(clone, "pull:12", reviewed);
    expect(git(clone, "rev-parse", "refs/grove/reviewed/pull-12")).toBe(reviewed);
    git(clone, "checkout", "-q", "main");
    git(clone, "branch", "-q", "-D", "feature");
    git(clone, "reflog", "expire", "--expire=now", "--all");
    git(clone, "gc", "-q", "--prune=now");
    expect(await commitsSince(clone, reviewed, null, null)).toMatchObject({ known: true });
  });
});
