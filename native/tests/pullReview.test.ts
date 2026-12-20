import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { ReviewBase, ReviewFile, RepoInfo, Worktree } from "../../src/shared/types";
import type { GhRunner } from "../plugins/github/client";
import { baseCommitLabel, compareCommit, parseBranchPull, reviewTitle, sectionTitle, statusText, type ActiveReview } from "../plugins/pull-review/model";
import { PullReviewService, type ReviewCheckout } from "../plugins/pull-review/service";
import { ViewedStore } from "../plugins/pull-review/store";
import { bootWorkspace, settle, type Route } from "./support/fakeSidecar";
import { MemoryReviewFiles } from "./support/memoryReviewFiles";

const info: RepoInfo = { path: "/work/repo", name: "repo", currentBranch: "feature" };
const worktree: Worktree = {
  id: "/work/repo",
  name: "repo",
  path: "/work/repo",
  branch: "feature",
  isMain: true,
  isDetached: false,
  locked: false,
  dirty: false,
  portSlot: 0,
};

const MERGE_BASE = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const HEAD_ONE = "aaaaaaa1111111111111111111111111111111aa";
const HEAD_TWO = "bbbbbbb2222222222222222222222222222222bb";

const pullFiles: ReviewFile[] = [
  { path: "src/a.ts", changeType: "modified", blob: "blob-a" },
  { path: "docs/new.md", changeType: "added", blob: "blob-new" },
];

describe("what gh says about a branch", () => {
  test("a pull request gives its number and the branch it merges into", () => {
    expect(parseBranchPull('{"number":12,"baseRefName":"main"}')).toEqual({ number: 12, baseBranch: "main" });
  });

  test("anything that is not a pull request's answer gives none", () => {
    expect(parseBranchPull('{"number":12}')).toBeNull();
    expect(parseBranchPull('{"number":12,"baseRefName":""}')).toBeNull();
    expect(parseBranchPull("no pull requests found")).toBeNull();
    expect(parseBranchPull("[]")).toBeNull();
  });
});

describe("saying what a review compares with", () => {
  const review: ActiveReview = {
    worktreeId: "/work/repo",
    worktreePath: "/work/repo",
    key: "pull:12",
    number: 12,
    baseBranch: "main",
    baseRef: "origin/main",
    baseCommit: MERGE_BASE,
    lastReviewed: null,
    newCommits: null,
    compare: "base",
    files: pullFiles,
    viewed: {},
  };

  test("what a review has come in since it was last finished is told after the files, and what it is compared with changes", () => {
    const finished: ActiveReview = { ...review, lastReviewed: HEAD_ONE, newCommits: 2 };
    expect(statusText(finished)).toBe("Pull request #12 against main @ 1a2b3c4, 2 files, 2 new commits since your last review");
    expect(statusText({ ...finished, newCommits: 1 })).toContain("1 new commit since your last review");
    expect(statusText({ ...finished, newCommits: 0 })).toBe("Pull request #12 against main @ 1a2b3c4, 2 files");
    const since: ActiveReview = { ...finished, compare: "since" };
    expect(statusText(since)).toBe("Pull request #12 since your last review (last review @ aaaaaaa), 2 files");
    expect(baseCommitLabel(since)).toBe("last review @ aaaaaaa");
    expect(compareCommit(since)).toBe(HEAD_ONE);
    expect(compareCommit(finished)).toBe(MERGE_BASE);
    expect(compareCommit({ ...review, compare: "since" })).toBe(MERGE_BASE);
    expect(sectionTitle(since)).toBe("Pull request #12, since last review");
    expect(sectionTitle(finished)).toBe("Pull request #12");
  });

  test("a pull request is named by its number, and a base picked by hand by the branch", () => {
    expect(reviewTitle(review)).toBe("Pull request #12");
    expect(reviewTitle({ number: null, baseBranch: "develop" })).toBe("Changes from develop");
  });

  test("the status line names the base branch, the commit and how many files differ", () => {
    expect(baseCommitLabel(review)).toBe("main @ 1a2b3c4");
    expect(statusText(review)).toBe("Pull request #12 against main @ 1a2b3c4, 2 files");
    expect(statusText({ ...review, files: [pullFiles[0]] })).toBe("Pull request #12 against main @ 1a2b3c4, 1 file");
  });
});

interface Boot {
  /** What gh answers `pr view` with; null for no pull request. */
  pull?: string | null;
  files?: ReviewFile[];
  picked?: string;
  /** Where the viewed marks are kept; a second boot over the same files is a restart. */
  memory?: MemoryReviewFiles;
}

/** The review service over a worktree on `feature`, with git answering from a table and `gh` from `pull`. */
async function bootReview(options: Boot = {}) {
  const calls: { channel: string; args: unknown[] }[] = [];
  const state = {
    files: options.files ?? pullFiles,
    /** What the worktree is at now. */
    head: HEAD_ONE,
    /** What the files are when compared with a commit other than the merge base. */
    filesSince: new Map<string, ReviewFile[]>(),
    /** How many commits the branch has on top of any commit asked about. */
    newCommits: 0,
    /** The commits git no longer has. */
    gone: new Set<string>(),
  };
  const memory = options.memory ?? new MemoryReviewFiles();
  const harness = await bootWorkspace({
    "repo:open": () => ({ info, worktrees: [worktree] }),
    "state:getRepo": () => ({}),
    "state:update": () => undefined,
    "fs:watch": () => undefined,
    "review:mergeBase": (...args: unknown[]): ReviewBase => {
      calls.push({ channel: "review:mergeBase", args });
      return { commit: MERGE_BASE, ref: `origin/${String(args[1])}` };
    },
    "review:files": (...args: unknown[]) => {
      calls.push({ channel: "review:files", args });
      const since = state.filesSince.get(String(args[1]));
      if (since !== undefined) {
        return since;
      }
      return state.files;
    },
    "review:head": () => state.head,
    "review:commitsSince": (...args: unknown[]) => {
      calls.push({ channel: "review:commitsSince", args });
      if (state.gone.has(String(args[1]))) {
        return { known: false, commits: 0 };
      }
      return { known: true, commits: state.newCommits };
    },
    "review:keepCommit": (...args: unknown[]) => {
      calls.push({ channel: "review:keepCommit", args });
    },
  } satisfies Record<string, Route>);
  await harness.workspace.open("/work/repo");
  const ghCalls: { args: string[]; cwd?: string }[] = [];
  let pull: string | null = '{"number":12,"baseRefName":"main"}';
  if (options.pull !== undefined) {
    pull = options.pull;
  }
  const runGh: GhRunner = async (request) => {
    ghCalls.push(request);
    if (pull === null) {
      return { stdout: "", error: { kind: "failed", message: "no pull requests found for branch feature", code: 1 } };
    }
    return { stdout: pull, error: null };
  };
  const palette = {
    async pick(items: { id: string }[]) {
      return items.find((item) => item.id === options.picked);
    },
  };
  await harness.root.plugin({
    name: "palette",
    apply: (ctx: Context) => {
      ctx.provide("palette", palette);
    },
  });
  let checkoutChanged = () => {};
  const checkout: ReviewCheckout = {
    async branches() {
      return [{ name: "develop", remote: false, current: false, subject: "A commit", elsewhere: null }];
    },
    onChanged(listener) {
      checkoutChanged = listener;
      return () => {};
    },
  };
  let filesChanged = () => {};
  let service!: PullReviewService;
  await harness.root.plugin({
    name: "pull-review-test",
    inject: ["sidecar", "workspace", "palette"],
    apply: (ctx: Context) => {
      service = new PullReviewService(ctx, {
        runGh,
        checkout,
        worktrees: { createDetached: async () => worktree, removeClean: async () => {}, isClean: async () => true },
        store: new ViewedStore(memory),
        showChanges: () => {},
        onFilesChanged: (handler) => {
          filesChanged = handler;
          return () => {};
        },
      });
    },
  });
  await settle(20);
  return {
    ...harness,
    service,
    calls,
    ghCalls,
    state,
    memory,
    setPull: (answer: string | null) => {
      pull = answer;
    },
    checkoutChanged: () => checkoutChanged(),
    filesChanged: () => filesChanged(),
  };
}

describe("a worktree whose branch has an open pull request", () => {
  test("is reviewed against where its branch left the base, and the files that differ from there are listed", async () => {
    const { service, calls, ghCalls } = await bootReview();
    expect(ghCalls).toEqual([{ args: ["pr", "view", "--json", "number,baseRefName"], cwd: "/work/repo" }]);
    expect(calls[0]).toEqual({ channel: "review:mergeBase", args: ["/work/repo", "main", true] });
    expect(calls[1]).toEqual({ channel: "review:files", args: ["/work/repo", MERGE_BASE] });
    const review = service.active();
    expect(review).toMatchObject({ key: "pull:12", number: 12, baseBranch: "main", baseRef: "origin/main", baseCommit: MERGE_BASE });
    expect(review?.files.map((file) => file.path)).toEqual(["src/a.ts", "docs/new.md"]);
  });

  test("tells the gutter and the diffs which commit to compare a file of the worktree with, and no other file", async () => {
    const { service } = await bootReview();
    expect(service.baseCommitFor("/work/repo/src/a.ts")).toBe(MERGE_BASE);
    expect(service.baseCommitFor("/work/repo")).toBe(MERGE_BASE);
    expect(service.baseCommitFor("/work/repo-other/src/a.ts")).toBeNull();
    expect(service.baseCommitFor("/elsewhere/a.ts")).toBeNull();
  });

  test("says which base is in use in the status bar, and hands Git changes the files with the commit to diff against", async () => {
    const { service } = await bootReview();
    expect(service.status()).toBe("Pull request #12 against main @ 1a2b3c4, 2 files");
    expect(service.reviewedChanges()).toMatchObject({ title: "Pull request #12", baseLabel: "main @ 1a2b3c4", baseCommit: MERGE_BASE });
  });

  test("looks again when a branch was checked out, and drops the review when the new branch has no pull request", async () => {
    const harness = await bootReview();
    expect(harness.service.active()).not.toBeNull();
    let heard = 0;
    harness.service.onBaseChanged(() => (heard += 1));
    harness.setPull(null);
    harness.checkoutChanged();
    await settle(20);
    expect(harness.service.active()).toBeNull();
    expect(heard).toBe(1);
  });

  test("reads the files again after changes on disk, and tells nobody the base moved", async () => {
    const harness = await bootReview();
    let heard = 0;
    harness.service.onBaseChanged(() => (heard += 1));
    harness.state.files = [...pullFiles, { path: "src/b.ts", changeType: "added", blob: "blob-b" }];
    harness.filesChanged();
    await settle(600);
    expect(harness.service.active()?.files).toHaveLength(3);
    expect(heard).toBe(0);
  });
});

describe("a worktree without a pull request", () => {
  test("has no review, so files are compared with HEAD as before", async () => {
    const { service, calls } = await bootReview({ pull: null });
    expect(service.active()).toBeNull();
    expect(service.baseCommitFor("/work/repo/src/a.ts")).toBeNull();
    expect(service.status()).toBe("");
    expect(calls).toEqual([]);
  });

  test("a base picked from the branches gives a review against it, without fetching", async () => {
    const { service, calls, ghCalls } = await bootReview({ pull: null, picked: "develop" });
    await service.chooseBase();
    expect(calls[0]).toEqual({ channel: "review:mergeBase", args: ["/work/repo", "develop", false] });
    expect(service.active()).toMatchObject({ key: "branch:develop", number: null, baseBranch: "develop" });
    expect(service.status()).toBe("Comparing with develop @ 1a2b3c4, 2 files");
    const askedBefore = ghCalls.length;
    await service.detect();
    expect(ghCalls).toHaveLength(askedBefore);
    expect(service.active()?.key).toBe("branch:develop");
  });

  test("stopping goes back to HEAD", async () => {
    const { service } = await bootReview({ pull: null, picked: "develop" });
    await service.chooseBase();
    let heard = 0;
    service.onBaseChanged(() => (heard += 1));
    await service.stop();
    expect(service.active()).toBeNull();
    expect(heard).toBe(1);
  });

  test("a base that shares no history with the branch is refused with a sentence, and nothing is reviewed", async () => {
    const harness = await bootReview({ pull: null, picked: "develop" });
    harness.link.routes["review:mergeBase"] = () => {
      throw new Error("Could not find where this branch left develop.");
    };
    await harness.service.chooseBase();
    expect(harness.service.active()).toBeNull();
    expect(harness.service.notice()).toBe("Could not find where this branch left develop.");
  });
});

describe("marking files as viewed", () => {
  test("a file marked as viewed is not left to read, and the others still are", async () => {
    const { service } = await bootReview();
    expect(service.remaining()).toBe(2);
    service.setViewed("src/a.ts", true);
    expect(service.remaining()).toBe(1);
    expect(service.reviewedChanges()).toMatchObject({ summary: "1 of 2 left" });
    expect([...(service.reviewedChanges()?.viewed ?? [])]).toEqual(["src/a.ts"]);
    service.setViewed("src/a.ts", false);
    expect(service.remaining()).toBe(2);
  });

  test("a mark on a path the review does not list is ignored, and every file viewed reads as all viewed", async () => {
    const { service } = await bootReview();
    service.setViewed("not/listed.ts", true);
    expect(service.remaining()).toBe(2);
    service.setViewed("src/a.ts", true);
    service.setViewed("docs/new.md", true);
    expect(service.remaining()).toBe(0);
    expect(service.reviewedChanges()?.summary).toBe("all 2 viewed");
  });

  test("the mark goes away when the file's content changes, and the file is back in the queue", async () => {
    const harness = await bootReview();
    harness.service.setViewed("src/a.ts", true);
    harness.service.setViewed("docs/new.md", true);
    harness.state.files = [
      { path: "src/a.ts", changeType: "modified", blob: "blob-a-after-a-push" },
      { path: "docs/new.md", changeType: "added", blob: "blob-new" },
    ];
    harness.filesChanged();
    await settle(600);
    expect(harness.service.remaining()).toBe(1);
    expect([...(harness.service.reviewedChanges()?.viewed ?? [])]).toEqual(["docs/new.md"]);
    harness.state.files = pullFiles;
    harness.filesChanged();
    await settle(600);
    expect(harness.service.remaining()).toBe(1);
  });

  test("marks are kept across a restart, for that worktree and pull request", async () => {
    const first = await bootReview();
    first.service.setViewed("src/a.ts", true);
    await settle(20);
    const second = await bootReview({ memory: first.memory });
    expect(second.service.remaining()).toBe(1);
    expect([...(second.service.reviewedChanges()?.viewed ?? [])]).toEqual(["src/a.ts"]);
  });

  test("a restart finds a file that changed meanwhile unmarked, and keeps that for the next one", async () => {
    const first = await bootReview();
    first.service.setViewed("src/a.ts", true);
    await settle(20);
    const changed: ReviewFile[] = [
      { path: "src/a.ts", changeType: "modified", blob: "blob-a-new" },
      { path: "docs/new.md", changeType: "added", blob: "blob-new" },
    ];
    const second = await bootReview({ memory: first.memory, files: changed });
    expect(second.service.remaining()).toBe(2);
    await settle(20);
    const third = await bootReview({ memory: first.memory, files: pullFiles });
    expect(third.service.remaining()).toBe(2);
  });

  test("another pull request, or another base, has marks of its own", async () => {
    const first = await bootReview();
    first.service.setViewed("src/a.ts", true);
    await settle(20);
    const other = await bootReview({ memory: first.memory, pull: '{"number":13,"baseRefName":"main"}' });
    expect(other.service.remaining()).toBe(2);
    expect(other.service.viewedPathsOfPull(13)?.size).toBe(0);
    expect(other.service.viewedPathsOfPull(12)).toBeNull();
  });

  test("toggling a file by its absolute path marks it, and unmarks it again, but only for files of the review", async () => {
    const { service } = await bootReview();
    expect(service.toggleViewedAt("/work/repo/src/a.ts")).toBe(true);
    expect(service.remaining()).toBe(1);
    expect(service.toggleViewedAt("/work/repo/src/a.ts")).toBe(true);
    expect(service.remaining()).toBe(2);
    expect(service.toggleViewedAt("/work/repo/README.md")).toBe(false);
    expect(service.toggleViewedAt("/elsewhere/src/a.ts")).toBe(false);
  });

  test("the next file to read follows the current one in path order, skips what is viewed, and comes round to the first", async () => {
    const { service } = await bootReview();
    expect(service.nextUnviewed(null)?.path).toBe("docs/new.md");
    expect(service.nextUnviewed("docs/new.md")?.path).toBe("src/a.ts");
    expect(service.nextUnviewed("src/a.ts")?.path).toBe("docs/new.md");
    service.setViewed("src/a.ts", true);
    expect(service.nextUnviewed("docs/new.md")?.path).toBe("docs/new.md");
    service.setViewed("docs/new.md", true);
    expect(service.nextUnviewed("docs/new.md")).toBeNull();
  });

  test("a failed write is logged and the mark still shows", async () => {
    const { service, memory } = await bootReview();
    memory.failNextWrite = "disk full";
    service.setViewed("src/a.ts", true);
    await settle(20);
    expect(service.remaining()).toBe(1);
  });
});

/** The reviewed files of a pull request after a push: only `src/a.ts` changed since the review was finished. */
const filesSinceReview: ReviewFile[] = [{ path: "src/a.ts", changeType: "modified", blob: "blob-a-pushed" }];

/** The files after the push, as the whole review sees them. */
const filesAfterPush: ReviewFile[] = [
  { path: "src/a.ts", changeType: "modified", blob: "blob-a-pushed" },
  { path: "docs/new.md", changeType: "added", blob: "blob-new" },
];

/** A pull request that was finished at HEAD_ONE, whose branch has since moved on by two commits, as a restarted app finds it. */
async function bootAfterPush(options: Boot = {}) {
  const first = await bootReview();
  await first.service.finishReview();
  await settle(20);
  const second = await bootReview({ memory: first.memory, files: filesAfterPush, ...options });
  second.state.head = HEAD_TWO;
  second.state.newCommits = 2;
  second.state.filesSince.set(HEAD_ONE, filesSinceReview);
  await second.service.detect();
  return { first, second, service: second.service, state: second.state, calls: second.calls, memory: first.memory };
}

describe("finishing a review", () => {
  test("marks every file as viewed, remembers the commit the branch is at, and keeps it under a ref of Grove's own", async () => {
    const { service, state, calls, memory } = await bootReview();
    await service.finishReview();
    expect(service.remaining()).toBe(0);
    expect(service.reviewedChanges()?.summary).toBe("all 2 viewed");
    expect(calls.find((call) => call.channel === "review:keepCommit")?.args).toEqual(["/work/repo", "pull:12", state.head]);
    expect(memory.files.get("/data/review/viewed.json")).toContain(`"/work/repo#pull:12": "${HEAD_ONE}"`);
    expect(service.active()).toMatchObject({ lastReviewed: HEAD_ONE, newCommits: 0 });
  });

  test("marking the last file as viewed finishes it too, and marking some of them does not", async () => {
    const { service, calls } = await bootReview();
    service.setViewed("src/a.ts", true);
    await settle(20);
    expect(calls.some((call) => call.channel === "review:keepCommit")).toBe(false);
    expect(service.active()?.lastReviewed).toBeNull();
    service.setViewed("docs/new.md", true);
    await settle(20);
    expect(calls.some((call) => call.channel === "review:keepCommit")).toBe(true);
    expect(service.active()?.lastReviewed).toBe(HEAD_ONE);
  });

  test("a worktree with no review has nothing to finish", async () => {
    const { service } = await bootReview({ pull: null });
    await expect(service.finishReview()).rejects.toThrow("no review to finish");
  });
});

describe("what changed since the last review", () => {
  test("after a push the review says how many commits came in, and offers the comparison", async () => {
    const { service } = await bootAfterPush();
    expect(service.active()).toMatchObject({ lastReviewed: HEAD_ONE, newCommits: 2, compare: "base" });
    expect(service.status()).toContain("2 new commits since your last review");
    expect(service.canCompareSince()).toBe(true);
    expect(service.isComparingSince()).toBe(false);
  });

  test("showing only what is new lists the files that changed since that commit, and diffs and the gutter compare with it", async () => {
    const { service, calls } = await bootAfterPush();
    let heard = 0;
    service.onBaseChanged(() => (heard += 1));
    await service.setCompare("since");
    expect(calls.filter((call) => call.channel === "review:files").at(-1)?.args).toEqual(["/work/repo", HEAD_ONE]);
    expect(service.active()?.files.map((file) => file.path)).toEqual(["src/a.ts"]);
    expect(service.baseCommitFor("/work/repo/src/a.ts")).toBe(HEAD_ONE);
    expect(service.reviewedChanges()).toMatchObject({ title: "Pull request #12, since last review", baseLabel: "last review @ aaaaaaa", baseCommit: HEAD_ONE });
    expect(heard).toBe(1);
    expect(service.isComparingSince()).toBe(true);
  });

  test("only the files that changed since lose their viewed mark, so unchanged ones stay viewed", async () => {
    const { service } = await bootAfterPush();
    expect(service.reviewedChanges()?.summary).toBe("1 of 2 left");
    expect([...(service.reviewedChanges()?.viewed ?? [])]).toEqual(["docs/new.md"]);
    await service.setCompare("since");
    expect(service.remaining()).toBe(1);
    service.setViewed("src/a.ts", true);
    await settle(20);
    expect(service.active()?.compare).toBe("base");
    expect(service.remaining()).toBe(0);
  });

  test("going back to the whole review lists every file again and keeps what is still viewed", async () => {
    const { service, state } = await bootAfterPush();
    await service.setCompare("since");
    await service.setCompare("base");
    expect(service.active()?.files.map((file) => file.path)).toEqual(["src/a.ts", "docs/new.md"]);
    expect(state.head).toBe(HEAD_TWO);
    expect([...(service.reviewedChanges()?.viewed ?? [])]).toEqual(["docs/new.md"]);
    expect(service.baseCommitFor("/work/repo/src/a.ts")).toBe(MERGE_BASE);
  });

  test("a review that stays in the since view keeps it when the worktree is looked at again", async () => {
    const { service } = await bootAfterPush();
    await service.setCompare("since");
    await service.detect();
    expect(service.isComparingSince()).toBe(true);
    expect(service.active()?.files.map((file) => file.path)).toEqual(["src/a.ts"]);
  });

  test("finishing it again from the since view records the new head and goes back to the whole review", async () => {
    const { service, state } = await bootAfterPush();
    await service.setCompare("since");
    await service.finishReview();
    expect(service.active()).toMatchObject({ compare: "base", lastReviewed: HEAD_TWO, newCommits: 0 });
    expect(state.head).toBe(HEAD_TWO);
    expect(service.remaining()).toBe(0);
  });

  test("a commit that git no longer has cannot be compared with, and is said so", async () => {
    const first = await bootReview();
    await first.service.finishReview();
    await settle(20);
    const second = await bootReview({ memory: first.memory });
    second.state.gone.add(HEAD_ONE);
    await second.service.detect();
    expect(second.service.active()).toMatchObject({ lastReviewed: HEAD_ONE, newCommits: null });
    expect(second.service.canCompareSince()).toBe(false);
    await expect(second.service.setCompare("since")).rejects.toThrow("not finished this review yet");
  });

  test("a review that was never finished has nothing to compare with", async () => {
    const { service } = await bootReview();
    expect(service.canCompareSince()).toBe(false);
    await expect(service.setCompare("since")).rejects.toThrow("nothing to compare with");
  });

  test("the pull request page can ask how many commits came in, counted up to the head GitHub has", async () => {
    const { service, calls, state } = await bootAfterPush();
    state.newCommits = 3;
    expect(await service.newOnPull(12, "cccccc3")).toEqual({ commits: 3, reviewed: HEAD_ONE });
    expect(calls.filter((call) => call.channel === "review:commitsSince").at(-1)?.args).toEqual(["/work/repo", HEAD_ONE, "cccccc3", 12]);
    expect(await service.newOnPull(13, "cccccc3")).toBeNull();
    state.gone.add(HEAD_ONE);
    expect(await service.newOnPull(12, "cccccc3")).toBeNull();
  });
});
