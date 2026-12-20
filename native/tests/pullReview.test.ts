import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { ReviewBase, ReviewFile, RepoInfo, Worktree } from "../../src/shared/types";
import type { GhRunner } from "../plugins/github/client";
import { baseCommitLabel, parseBranchPull, reviewTitle, statusText, type ActiveReview } from "../plugins/pull-review/model";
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
    files: pullFiles,
    viewed: {},
  };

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
  const state = { files: options.files ?? pullFiles };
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
      return state.files;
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
        worktrees: { createDetached: async () => worktree, removeClean: async () => {} },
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
