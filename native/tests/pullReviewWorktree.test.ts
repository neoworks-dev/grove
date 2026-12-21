import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { RepoInfo, ReviewFile, Worktree } from "../../src/shared/types";
import type { GhRunner } from "../plugins/github/client";
import { PullReviewService, reviewWorktreeName } from "../plugins/pull-review/service";
import { ViewedStore } from "../plugins/pull-review/store";
import { WorktreesService } from "../plugins/worktrees/service";
import { bootWorkspace, settle } from "./support/fakeSidecar";
import { MemoryReviewFiles } from "./support/memoryReviewFiles";

const info: RepoInfo = { path: "/work/repo", name: "repo", currentBranch: "main" };
const MERGE_BASE = "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c6d7e8f9a0b";
const files: ReviewFile[] = [{ path: "src/a.ts", changeType: "modified", blob: "blob-a" }];

function main(): Worktree {
  return { id: "/work/repo", name: "repo", path: "/work/repo", branch: "main", isMain: true, isDetached: false, locked: false, dirty: false, portSlot: 0 };
}

interface Boot {
  /** What `gh pr checkout` says; null for success. */
  checkoutFails?: string;
  /** Whether the review's worktree has uncommitted changes when it is closed. */
  dirtyAfterCheckout?: boolean;
  /** Whether the pull request's branch is checked out in another worktree, so only a detached checkout works. */
  branchElsewhere?: boolean;
}

/** The review service over a repository whose sidecar creates and removes worktrees from a table, and a gh that checks a branch out into the worktree it is run in. */
async function bootWorktreeReview(options: Boot = {}) {
  let list: Worktree[] = [main()];
  /** Whether a checkout that is not forced fails, as one does after a force-push. */
  let diverged = false;
  const calls: { channel: string; args: unknown[] }[] = [];
  const record = (channel: string, args: unknown[]) => calls.push({ channel, args });
  const harness = await bootWorkspace({
    "repo:open": () => ({ info, worktrees: list }),
    "state:getRepo": () => ({}),
    "state:update": () => undefined,
    "fs:watch": () => undefined,
    "worktrees:list": () => list,
    "worktrees:create": (...args: unknown[]) => {
      record("worktrees:create", args);
      const { name } = args[0] as { name: string };
      const created: Worktree = {
        id: `/work/repo/.worktrees/${name}`,
        name,
        path: `/work/repo/.worktrees/${name}`,
        branch: "HEAD",
        isMain: false,
        isDetached: true,
        locked: false,
        dirty: false,
        portSlot: 1,
      };
      list = [...list, created];
      return created;
    },
    "worktrees:remove": (...args: unknown[]) => {
      record("worktrees:remove", args);
      list = list.filter((worktree) => worktree.id !== args[0]);
      return list;
    },
    "review:mergeBase": (...args: unknown[]) => {
      record("review:mergeBase", args);
      return { commit: MERGE_BASE, ref: "origin/main" };
    },
    "review:files": () => files,
    "review:head": () => "aaaaaaa1111111111111111111111111111111aa",
    "review:commitsSince": () => ({ known: true, commits: 2 }),
    "review:keepCommit": () => undefined,
  });
  await harness.workspace.open("/work/repo");
  const ghCalls: { args: string[]; cwd?: string }[] = [];
  const runGh: GhRunner = async (request) => {
    ghCalls.push(request);
    if (request.args[1] === "checkout") {
      if (options.checkoutFails !== undefined) {
        return { stdout: "", error: { kind: "failed", message: options.checkoutFails, code: 1 } };
      }
      if (options.branchElsewhere === true && !request.args.includes("--detach")) {
        const message = "fatal: 'feature/format' is already used by worktree at '/work/repo'\nfailed to run git: exit status 128";
        return { stdout: "", error: { kind: "failed", message, code: 1 } };
      }
      if (diverged && !request.args.includes("--force")) {
        return { stdout: "", error: { kind: "failed", message: "fatal: Not possible to fast-forward, aborting.", code: 1 } };
      }
      const detached = request.args.includes("--detach");
      list = list.map((worktree) => {
        if (worktree.path !== request.cwd) {
          return worktree;
        }
        if (detached) {
          return { ...worktree, branch: "HEAD", isDetached: true, dirty: options.dirtyAfterCheckout === true };
        }
        return { ...worktree, branch: "feature/format", isDetached: false, dirty: options.dirtyAfterCheckout === true };
      });
      return { stdout: "", error: null };
    }
    const inWorktree = list.find((worktree) => worktree.path === request.cwd);
    if (request.args[1] === "view" && request.args[2] !== "12" && inWorktree !== undefined && inWorktree.isDetached) {
      return { stdout: "", error: { kind: "failed", message: "could not determine current branch: not on any branch", code: 1 } };
    }
    if (request.cwd !== undefined && request.cwd.includes("/.worktrees/pr-12")) {
      return { stdout: '{"number":12,"baseRefName":"main"}', error: null };
    }
    return { stdout: "", error: { kind: "failed", message: "no pull requests found", code: 1 } };
  };
  await harness.root.plugin({
    name: "palette",
    apply: (ctx: Context) => {
      ctx.provide("palette", { pick: async () => undefined });
    },
  });
  const shown: string[] = [];
  const store = new ViewedStore(new MemoryReviewFiles());
  let service!: PullReviewService;
  let worktrees!: WorktreesService;
  await harness.root.plugin({
    name: "pull-review-test",
    inject: ["sidecar", "workspace", "palette"],
    apply: (ctx: Context) => {
      worktrees = new WorktreesService(ctx);
      service = new PullReviewService(ctx, {
        runGh,
        checkout: { branches: async () => [], onChanged: () => () => {} },
        worktrees,
        store,
        showChanges: () => shown.push("git changes"),
        onFilesChanged: () => () => {},
      });
    },
  });
  await settle(20);
  const setDirty = (name: string, dirty: boolean) => {
    list = list.map((worktree) => {
      if (worktree.name !== name) {
        return worktree;
      }
      return { ...worktree, dirty };
    });
  };
  const setDiverged = (value: boolean) => {
    diverged = value;
  };
  return { ...harness, service, calls, ghCalls, shown, list: () => list, setDirty, setDiverged };
}

describe("reviewing a pull request in a worktree of its own", () => {
  test("creates a worktree with no branch, checks the pull request out inside it, and shows it with the pull request's changes", async () => {
    const { service, workspace, calls, ghCalls, shown } = await bootWorktreeReview();
    const name = await service.reviewPullRequest(12);
    expect(name).toBe("pr-12");
    expect(calls[0]).toEqual({ channel: "worktrees:create", args: [{ name: "pr-12", baseBranch: "HEAD" }] });
    expect(ghCalls.find((call) => call.args[1] === "checkout")).toEqual({ args: ["pr", "checkout", "12"], cwd: "/work/repo/.worktrees/pr-12" });
    expect(workspace.selectedWorktree()?.name).toBe("pr-12");
    expect(workspace.branch()).toBe("feature/format");
    expect(service.active()).toMatchObject({ number: 12, worktreePath: "/work/repo/.worktrees/pr-12", baseCommit: MERGE_BASE });
    expect(shown).toEqual(["git changes"]);
  });

  test("leaves the main worktree and its branch as they were", async () => {
    const { service, workspace, ghCalls } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    const mainWorktree = workspace.worktrees().find((worktree) => worktree.isMain);
    expect(mainWorktree).toMatchObject({ branch: "main", dirty: false });
    expect(ghCalls.every((call) => call.args[1] !== "checkout" || call.cwd !== "/work/repo")).toBe(true);
  });

  test("a pull request whose branch is checked out in another worktree is reviewed at its commit without the branch", async () => {
    const { service, workspace, ghCalls } = await bootWorktreeReview({ branchElsewhere: true });
    expect(await service.reviewPullRequest(12)).toBe("pr-12");
    const checkouts = ghCalls.filter((call) => call.args[1] === "checkout").map((call) => call.args);
    expect(checkouts).toEqual([
      ["pr", "checkout", "12"],
      ["pr", "checkout", "12", "--detach"],
    ]);
    expect(workspace.selectedWorktree()?.name).toBe("pr-12");
    expect(service.active()?.number).toBe(12);
  });

  test("a pull request that is refused is told with gh's words, and the worktree it made is removed again", async () => {
    const { service, workspace, calls, shown, list } = await bootWorktreeReview({ checkoutFails: "could not find pull request 12" });
    await expect(service.reviewPullRequest(12)).rejects.toThrow("Could not check out pull request #12: could not find pull request 12");
    expect(calls.map((call) => call.channel)).toContain("worktrees:remove");
    expect(list().map((worktree) => worktree.name)).toEqual(["repo"]);
    expect(workspace.selectedWorktree()?.isMain).toBe(true);
    expect(shown).toEqual([]);
  });

  test("a pull request that already has its worktree shows that one again instead of making a second", async () => {
    const { service, workspace, calls, ghCalls } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    await workspace.selectWorktree("/work/repo");
    await service.reviewPullRequest(12);
    expect(calls.filter((call) => call.channel === "worktrees:create")).toHaveLength(1);
    expect(ghCalls.filter((call) => call.args[1] === "checkout")).toHaveLength(1);
    expect(workspace.selectedWorktree()?.name).toBe("pr-12");
    expect(service.active()?.number).toBe(12);
  });

  test("git refusing to make the worktree is told as git said it", async () => {
    const { service, link } = await bootWorktreeReview();
    link.routes["worktrees:create"] = () => {
      throw new Error("fatal: '/work/repo/.worktrees/pr-12' already exists");
    };
    await expect(service.reviewPullRequest(12)).rejects.toThrow("already exists");
  });
});

describe("closing the review", () => {
  test("removes the worktree, keeps the branch, and shows the main worktree again", async () => {
    const { service, workspace, calls, list } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    expect(service.canClose()).toBe(true);
    await service.closeReview();
    expect(calls.find((call) => call.channel === "worktrees:remove")?.args).toEqual(["/work/repo/.worktrees/pr-12", false]);
    expect(list().map((worktree) => worktree.name)).toEqual(["repo"]);
    expect(workspace.selectedWorktree()?.isMain).toBe(true);
    expect(service.active()).toBeNull();
    expect(service.canClose()).toBe(false);
  });

  test("a worktree with changes that are not committed is refused with a sentence and left where it is", async () => {
    const { service, workspace, list } = await bootWorktreeReview({ dirtyAfterCheckout: true });
    await service.reviewPullRequest(12);
    await expect(service.closeReview()).rejects.toThrow("pr-12 has changes that are not committed");
    expect(list().map((worktree) => worktree.name)).toEqual(["repo", "pr-12"]);
    expect(workspace.selectedWorktree()?.name).toBe("pr-12");
  });

  test("a worktree that was not opened for a review has nothing to close", async () => {
    const { service } = await bootWorktreeReview();
    expect(service.canClose()).toBe(false);
    await expect(service.closeReview()).rejects.toThrow("not a worktree opened for reviewing");
  });

  test("the worktree of a pull request is named for its number", () => {
    expect(reviewWorktreeName(7)).toBe("pr-7");
  });
});

describe("reviewing what came in since the last review", () => {
  const checkouts = (ghCalls: { args: string[] }[]) => ghCalls.filter((call) => call.args[1] === "checkout");

  test("a pull request whose review was never finished has nothing to compare with, and no worktree is made for it", async () => {
    const { service, calls } = await bootWorktreeReview();
    await expect(service.reviewSinceLastReview(12)).rejects.toThrow("have not finished reviewing #12");
    expect(calls.some((call) => call.channel === "worktrees:create")).toBe(false);
  });

  test("brings the review's worktree up to the pull request's latest commit, and shows only what is new", async () => {
    const { service, workspace, ghCalls } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    await service.finishReview();
    await workspace.selectWorktree("/work/repo");
    await service.reviewSinceLastReview(12);
    expect(checkouts(ghCalls)).toHaveLength(2);
    expect(checkouts(ghCalls)[1]).toEqual({ args: ["pr", "checkout", "12"], cwd: "/work/repo/.worktrees/pr-12" });
    expect(workspace.selectedWorktree()?.name).toBe("pr-12");
    expect(service.active()).toMatchObject({ compare: "since", lastReviewed: "aaaaaaa1111111111111111111111111111111aa", newCommits: 2 });
  });

  test("after a force-push, when the branch cannot be moved forward, the review worktree is reset to the pull request", async () => {
    const { service, workspace, ghCalls, setDiverged } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    await service.finishReview();
    await workspace.selectWorktree("/work/repo");
    setDiverged(true);
    await service.reviewSinceLastReview(12);
    const asked = checkouts(ghCalls).map((call) => call.args.join(" "));
    expect(asked).toEqual(["pr checkout 12", "pr checkout 12", "pr checkout 12 --force"]);
    expect(service.active()?.compare).toBe("since");
  });

  test("a review worktree with uncommitted changes is not touched, and the refusal says so", async () => {
    const { service, workspace, ghCalls, setDirty } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    await service.finishReview();
    await workspace.selectWorktree("/work/repo");
    setDirty("pr-12", true);
    await expect(service.reviewSinceLastReview(12)).rejects.toThrow("pr-12 has changes that are not committed");
    expect(checkouts(ghCalls)).toHaveLength(1);
  });

  test("a worktree that was closed is made again, and still knows where the review was finished", async () => {
    const { service, workspace, calls } = await bootWorktreeReview();
    await service.reviewPullRequest(12);
    await service.finishReview();
    await service.closeReview();
    expect(workspace.selectedWorktree()?.isMain).toBe(true);
    await service.reviewSinceLastReview(12);
    expect(calls.filter((call) => call.channel === "worktrees:create")).toHaveLength(2);
    expect(service.active()).toMatchObject({ compare: "since", number: 12 });
  });
});
