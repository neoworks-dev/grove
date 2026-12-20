import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { ReviewBase, ReviewFile, RepoInfo, Worktree } from "../../src/shared/types";
import type { GhRunner } from "../plugins/github/client";
import { baseCommitLabel, parseBranchPull, reviewTitle, statusText, type ActiveReview } from "../plugins/pull-review/model";
import { PullReviewService, type ReviewCheckout } from "../plugins/pull-review/service";
import { bootWorkspace, settle, type Route } from "./support/fakeSidecar";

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
  { path: "src/a.ts", changeType: "modified" },
  { path: "docs/new.md", changeType: "added" },
];

describe("what gh says about a branch", () => {
  test("an open pull request gives its number and the branch it merges into", () => {
    expect(parseBranchPull('{"number":12,"baseRefName":"main","state":"OPEN"}')).toEqual({ number: 12, baseBranch: "main" });
  });

  test("a closed or merged pull request, or anything that is not its answer, gives none", () => {
    expect(parseBranchPull('{"number":12,"baseRefName":"main","state":"MERGED"}')).toBeNull();
    expect(parseBranchPull('{"number":12,"state":"OPEN"}')).toBeNull();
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
}

/** The review service over a worktree on `feature`, with git answering from a table and `gh` from `pull`. */
async function bootReview(options: Boot = {}) {
  const calls: { channel: string; args: unknown[] }[] = [];
  const state = { files: options.files ?? pullFiles };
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
  let pull: string | null = '{"number":12,"baseRefName":"main","state":"OPEN"}';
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
    expect(ghCalls).toEqual([{ args: ["pr", "view", "--json", "number,baseRefName,state"], cwd: "/work/repo" }]);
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
    harness.state.files = [...pullFiles, { path: "src/b.ts", changeType: "added" }];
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
    expect(service.status()).toBe("Changes from develop against develop @ 1a2b3c4, 2 files");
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
