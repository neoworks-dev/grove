import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { RepoInfo, Worktree } from "../../src/shared/types";
import type { BranchesHost } from "../plugins/checkout/branchesHost";
import { branchChoices, findBranch, type Branch, type Branches } from "../plugins/checkout/model";
import { CheckoutError, CheckoutService } from "../plugins/checkout/service";
import type { GhRunner } from "../plugins/github/client";
import { bootWorkspace, settle, type Route } from "./support/fakeSidecar";

const info: RepoInfo = { path: "/work/repo", name: "repo", currentBranch: "main" };

function worktree(branch: string, dirty = false): Worktree {
  const path = "/work/repo";
  return { id: path, name: "repo", path, branch, isMain: true, isDetached: false, locked: false, dirty, portSlot: 0 };
}

function branch(name: string, options: Partial<Branch> = {}): Branch {
  return { name, subject: `Commit of ${name}`, current: false, worktreePath: null, ...options };
}

const refs: Branches = {
  local: [branch("main", { current: true, worktreePath: "/work/repo" }), branch("local-only"), branch("busy", { worktreePath: "/work/other" })],
  remote: [branch("origin/main"), branch("origin/feature/login"), branch("upstream/shared"), branch("origin/shared")],
};

describe("the branches on offer", () => {
  test("local branches come first, and a remote branch with a local counterpart is not listed twice", () => {
    const names = branchChoices(refs, "/work/repo").map((choice) => choice.name);
    expect(names).toEqual(["main", "local-only", "busy", "origin/feature/login", "upstream/shared", "origin/shared"]);
  });

  test("a branch another worktree has is marked, and the current one is too", () => {
    const choices = branchChoices(refs, "/work/repo");
    expect(choices.find((choice) => choice.name === "busy")?.elsewhere).toBe("/work/other");
    expect(choices.find((choice) => choice.name === "main")?.elsewhere).toBeNull();
    expect(choices.find((choice) => choice.name === "main")?.current).toBe(true);
  });

  test("a name means a local branch, else the remote branch of that full name, else the only remote with it", () => {
    expect(findBranch(refs, "local-only", "/work/repo")).toMatchObject({ name: "local-only", remote: false });
    expect(findBranch(refs, "origin/feature/login", "/work/repo")).toMatchObject({ name: "origin/feature/login", remote: true });
    expect(findBranch(refs, "feature/login", "/work/repo")).toMatchObject({ name: "origin/feature/login", remote: true });
  });

  test("a name that no branch has, or that several remotes have, means nothing", () => {
    expect(findBranch(refs, "nope", "/work/repo")).toBeNull();
    expect(findBranch(refs, "shared", "/work/repo")).toBeNull();
    expect(findBranch(refs, "origin/shared", "/work/repo")).toMatchObject({ remote: true });
  });
});

interface CheckoutOptions {
  dirty?: boolean;
  plainFolder?: boolean;
  routes?: Record<string, Route>;
  /** What git says when it refuses to switch. */
  refusal?: string;
  gh?: GhRunner;
  picked?: string;
}

/** The checkout service over a repository whose worktree is on `main`, with a git that records each switch. */
async function bootCheckout(options: CheckoutOptions = {}) {
  let list = [worktree("main", options.dirty === true)];
  const checkouts: unknown[][] = [];
  const opened: RepoInfo = { ...info, plainFolder: options.plainFolder === true };
  const harness = await bootWorkspace({
    "repo:open": () => ({ info: opened, worktrees: list }),
    "worktrees:list": () => list,
    ...options.routes,
  });
  const git: BranchesHost = {
    branches: async () => refs,
    switchTo: async (worktreePath, name, remote) => {
      if (options.refusal !== undefined) {
        throw new Error(options.refusal);
      }
      checkouts.push([worktreePath, name, remote]);
      list = [worktree(name.replace(/^origin\//, ""), false)];
    },
  };
  await harness.workspace.open("/work/repo");
  const ghCalls: { args: string[]; cwd?: string }[] = [];
  const succeedAndMove: GhRunner = async () => {
    list = [worktree("pr-branch", false)];
    return { stdout: "", error: null };
  };
  const gh = options.gh ?? succeedAndMove;
  const palette = {
    items: [] as { id: string; detail: string }[],
    async pick(items: { id: string; detail: string }[]) {
      palette.items = items;
      return items.find((item) => item.id === options.picked);
    },
  };
  let service!: CheckoutService;
  await harness.root.plugin({
    name: "palette",
    apply: (ctx: Context) => {
      ctx.provide("palette", palette);
    },
  });
  await harness.root.plugin({
    name: "checkout",
    inject: ["workspace", "palette"],
    apply: (ctx: Context) => {
      service = new CheckoutService(ctx, {
        git,
        runGh: async (request) => {
          ghCalls.push(request);
          return gh(request);
        },
      });
    },
  });
  return { ...harness, service, checkouts, ghCalls, palette };
}

describe("checking a branch out", () => {
  test("switches the shown worktree and the branch the status bar reads follows", async () => {
    const { service, workspace, checkouts } = await bootCheckout();
    expect(workspace.branch()).toBe("main");
    const now = await service.checkoutBranch("local-only");
    expect(checkouts).toEqual([["/work/repo", "local-only", false]]);
    expect(now).toBe("local-only");
    expect(workspace.branch()).toBe("local-only");
  });

  test("works without the sidecar", async () => {
    const { service, workspace, link } = await bootCheckout();
    link.exit("gone");
    expect(await service.checkoutBranch("local-only")).toBe("local-only");
    expect(workspace.branch()).toBe("local-only");
  });

  test("a remote branch is checked out as a local one that tracks it", async () => {
    const { service, workspace, checkouts } = await bootCheckout();
    await service.checkoutBranch("origin/feature/login");
    expect(checkouts).toEqual([["/work/repo", "origin/feature/login", true]]);
    expect(workspace.branch()).toBe("feature/login");
  });

  test("uncommitted changes refuse it with a sentence that says so, and git is never asked", async () => {
    const { service, workspace, checkouts } = await bootCheckout({ dirty: true });
    await expect(service.checkoutBranch("local-only")).rejects.toThrow("uncommitted changes");
    await expect(service.checkoutBranch("local-only")).rejects.toBeInstanceOf(CheckoutError);
    expect(checkouts).toEqual([]);
    expect(workspace.branch()).toBe("main");
  });

  test("the changes are looked for afresh, not read from the worktree list the app drew earlier", async () => {
    let dirty = false;
    const { service, checkouts } = await bootCheckout({
      routes: { "worktrees:list": () => [worktree("main", dirty)] },
    });
    dirty = true;
    await expect(service.checkoutBranch("local-only")).rejects.toThrow("uncommitted changes");
    expect(checkouts).toEqual([]);
  });

  test("a branch another worktree has is refused with where it is, before git is asked", async () => {
    const { service, checkouts } = await bootCheckout();
    await expect(service.checkoutBranch("busy")).rejects.toThrow("already checked out in /work/other");
    expect(checkouts).toEqual([]);
  });

  test("a name that is no branch is refused with what to do about it", async () => {
    const { service } = await bootCheckout();
    await expect(service.checkoutBranch("nope")).rejects.toThrow('no branch called "nope"');
  });

  test("what git says when it refuses reaches the caller, not a swallowed failure", async () => {
    const { service } = await bootCheckout({
      refusal: "error: Your local changes to the following files would be overwritten by checkout: a.txt",
    });
    await expect(service.checkoutBranch("local-only")).rejects.toThrow("would be overwritten by checkout");
  });

  test("a folder outside git has no branches to check out", async () => {
    const { service } = await bootCheckout({ plainFolder: true });
    await expect(service.checkoutBranch("main")).rejects.toThrow("not in a git repository");
  });
});

describe("checking a pull request out", () => {
  test("runs gh pr checkout in the shown worktree and shows the branch it left the worktree on", async () => {
    const { service, workspace, ghCalls } = await bootCheckout();
    const now = await service.checkoutPullRequest(7);
    expect(ghCalls).toEqual([{ args: ["pr", "checkout", "7"], cwd: "/work/repo" }]);
    expect(now).toBe("pr-branch");
    expect(workspace.branch()).toBe("pr-branch");
  });

  test("uncommitted changes refuse it before gh runs", async () => {
    const { service, ghCalls } = await bootCheckout({ dirty: true });
    await expect(service.checkoutPullRequest(7)).rejects.toThrow("uncommitted changes");
    expect(ghCalls).toEqual([]);
  });

  test("what gh says when it fails is the reason", async () => {
    const { service, workspace } = await bootCheckout({
      gh: async () => ({ stdout: "", error: { kind: "failed", message: "no pull requests found for 7", code: 1 } }),
    });
    await expect(service.checkoutPullRequest(7)).rejects.toThrow("no pull requests found for 7");
    expect(workspace.branch()).toBe("main");
  });
});

describe("the palette command", () => {
  test("lists the branches, and the one chosen is checked out", async () => {
    const { service, workspace, palette } = await bootCheckout({ picked: "local-only" });
    await service.pickBranch();
    expect(palette.items.map((item) => item.id)).toEqual(["main", "local-only", "busy", "origin/feature/login", "upstream/shared", "origin/shared"]);
    expect(palette.items.find((item) => item.id === "main")?.detail).toBe("current");
    expect(workspace.branch()).toBe("local-only");
    expect(service.notice()).toBe("");
  });

  test("dismissing the palette checks nothing out", async () => {
    const { service, checkouts } = await bootCheckout({ picked: "nothing" });
    await service.pickBranch();
    expect(checkouts).toEqual([]);
    expect(service.notice()).toBe("");
  });

  test("a refusal is kept as a notice for the status bar until it is dismissed", async () => {
    const { service, checkouts } = await bootCheckout({ dirty: true, picked: "local-only" });
    await service.pickBranch();
    await settle();
    expect(checkouts).toEqual([]);
    expect(service.notice()).toContain("uncommitted changes");
    service.clearNotice();
    expect(service.notice()).toBe("");
  });
});
