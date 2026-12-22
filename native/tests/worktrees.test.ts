import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { RepoInfo, Worktree } from "../../src/shared/types";
import { DEFAULT_WORKTREES_CONFIG, parseWorktreesConfig } from "../plugins/worktrees/config";
import { WorktreesService } from "../plugins/worktrees/service";
import { bootWorkspace, FakeDataFiles, settle } from "./support/fakeSidecar";
import { createFakeSetup } from "./support/fakeSetup";
import { FakeWorktreesHost } from "./support/fakeWorktreesHost";

function worktree(name: string, branch: string, dirty = false): Worktree {
  const path = `/work/${name}`;
  return { id: path, name, path, branch, isMain: name === "repo", isDetached: false, locked: false, dirty, portSlot: 0 };
}

const info: RepoInfo = { path: "/work/repo", name: "repo", currentBranch: "main" };

/** Boots the worktrees service over a repository with these worktrees and this `grove.config.yaml`. */
async function bootWorktrees(list: Worktree[], config?: string) {
  const git = new FakeWorktreesHost(list);
  const harness = await bootWorkspace({
    "repo:open": () => ({ info, worktrees: git.list }),
    "worktrees:list": () => git.list,
  });
  await harness.workspace.open("/work/repo");
  const files = new FakeDataFiles();
  if (config !== undefined) {
    files.texts["/work/repo/grove.config.yaml"] = config;
  }
  const fakeSetup = createFakeSetup();
  let service!: WorktreesService;
  await harness.root.plugin({
    name: "worktrees",
    inject: ["worktreeFiles", "workspace"],
    apply: (ctx: Context) => void (service = new WorktreesService(ctx, git, files, fakeSetup.setup)),
  });
  return { ...harness, service, git, runs: fakeSetup.runs };
}

describe("WorktreesService", () => {
  test("reads each branch's position against the base and each worktree's line counts", async () => {
    const { service, git } = await bootWorktrees([worktree("repo", "main"), worktree("feature", "feature")]);
    git.comparisons["/work/repo"] = { position: null, added: 0, removed: 0 };
    git.comparisons["/work/feature"] = { position: { ahead: 2, behind: 1 }, added: 4, removed: 1 };
    await service.refresh();
    expect(service.positionOf("/work/feature")).toEqual({ ahead: 2, behind: 1 });
    expect(service.positionOf("/work/repo")).toBeUndefined();
    expect(service.statsOf("/work/feature")?.added).toBe(4);
  });

  test("works without the sidecar", async () => {
    const { service, workspace, link } = await bootWorktrees([worktree("repo", "main")]);
    link.exit("gone");
    expect(await service.commitCreate("wt-two")).toBe(true);
    expect(service.statsOf("/work/repo")).toBeDefined();
    expect(workspace.worktrees()).toHaveLength(2);
  });

  test("switching the workspace to a worktree changes the branch the views show", async () => {
    const { workspace } = await bootWorktrees([worktree("repo", "main"), worktree("feature", "feature")]);
    expect(workspace.branch()).toBe("main");
    await workspace.selectWorktree("/work/feature");
    expect(workspace.branch()).toBe("feature");
  });

  test("creating a worktree makes a branch of the same name off the default base, with the env files, and shows it", async () => {
    const { service, workspace, git } = await bootWorktrees([worktree("repo", "main")]);
    service.beginCreate();
    expect(service.pending()?.kind).toBe("create");
    expect(await service.commitCreate("wt-two")).toBe(true);
    expect(git.created).toEqual([{ repository: "/work/repo", directory: "../.worktrees", name: "wt-two", base: "main", branch: "wt-two" }]);
    expect(workspace.selectedWorktree()?.name).toBe("wt-two");
    expect(workspace.branch()).toBe("wt-two");
    expect(git.copied).toEqual([{ from: "/work/repo", to: String(workspace.selectedWorktree()?.path) }]);
  });

  test("the repository's configuration says where worktrees go, what they start from and whether they get the env files", async () => {
    const config = "workbench:\n  worktrees_dir: .trees\n  default_base_branch: develop\nsetup:\n  copy_env: false\n";
    const { service, git } = await bootWorktrees([worktree("repo", "main")], config);
    await service.commitCreate("wt-two");
    expect(git.created[0]).toMatchObject({ directory: ".trees", base: "develop" });
    expect(git.copied).toEqual([]);
    expect(git.bases["/work/repo"]).toBe("develop");
  });

  test("a worktree whose env files could not be copied is there, and the notice says what went wrong", async () => {
    const { service, workspace, git } = await bootWorktrees([worktree("repo", "main")]);
    git.copyFails = "could not copy .env: disk full";
    expect(await service.commitCreate("wt-two")).toBe(true);
    expect(workspace.selectedWorktree()?.name).toBe("wt-two");
    expect(service.notice()).toContain("could not copy .env: disk full");
  });

  test("the setup commands wait for the user in a new worktree, and are left out of one for a pull request", async () => {
    const { service, workspace, runs } = await bootWorktrees([worktree("repo", "main")], "setup:\n  per_worktree: [install]\n");
    await service.createDetached("pr-1");
    await settle();
    expect(service.setup.statesOf(workspace.worktrees())).toEqual([]);
    await service.commitCreate("wt-two");
    await settle();
    const [waiting] = service.setup.statesOf(workspace.worktrees());
    expect(waiting).toMatchObject({ step: "asking", commands: ["install"], worktree: { name: "wt-two" } });
    expect(runs).toEqual([]);
    await service.setup.allow(waiting.worktree);
    expect(runs).toHaveLength(1);
  });

  test("a failed create is a notice and leaves the list alone", async () => {
    const { service, workspace, git } = await bootWorktrees([worktree("repo", "main")]);
    git.createFails = "a branch named wt-two already exists";
    service.beginCreate();
    expect(await service.commitCreate("wt-two")).toBe(false);
    expect(service.notice()).toBe("a branch named wt-two already exists");
    expect(workspace.worktrees()).toHaveLength(1);
  });

  test("removing waits for confirmation, then drops the worktree and its selection", async () => {
    const feature = worktree("feature", "feature", true);
    const { service, workspace, git } = await bootWorktrees([worktree("repo", "main"), feature]);
    await workspace.selectWorktree("/work/feature");
    service.beginRemove(feature);
    expect(git.removed).toEqual([]);
    expect(await service.confirmRemove()).toBe(true);
    expect(git.removed).toEqual([{ repository: "/work/repo", path: "/work/feature", force: true }]);
    expect(workspace.worktrees().map((entry) => entry.name)).toEqual(["repo"]);
    expect(workspace.selectedWorktree()?.name).toBe("repo");
  });

  test("cancelling a removal removes nothing", async () => {
    const feature = worktree("feature", "feature");
    const { service, git } = await bootWorktrees([worktree("repo", "main"), feature]);
    service.beginRemove(feature);
    service.cancelPending();
    expect(await service.confirmRemove()).toBe(false);
    expect(git.removed).toEqual([]);
  });

  test("a file system event schedules one refresh of the worktrees", async () => {
    const { link, files } = await bootWorktrees([worktree("repo", "main")]);
    link.calls.length = 0;
    for (let count = 0; count < 3; count += 1) {
      files.report("/work/repo", "x", "change");
    }
    await settle(700);
    expect(link.channelsCalled().filter((channel) => channel === "worktrees:list")).toHaveLength(1);
  });
});

describe("the worktrees part of grove.config.yaml", () => {
  test("has a default for what is missing or of the wrong type", () => {
    expect(parseWorktreesConfig("")).toEqual(DEFAULT_WORKTREES_CONFIG);
    expect(parseWorktreesConfig("# nothing yet\n")).toEqual(DEFAULT_WORKTREES_CONFIG);
    expect(parseWorktreesConfig("- a list")).toEqual(DEFAULT_WORKTREES_CONFIG);
    const config = parseWorktreesConfig("workbench:\n  worktrees_dir: 3\n  default_base_branch: trunk\nsetup: none\n");
    expect(config).toEqual({ ...DEFAULT_WORKTREES_CONFIG, baseBranch: "trunk" });
  });

  test("a file that is not YAML leaves the defaults", async () => {
    const { service, git } = await bootWorktrees([worktree("repo", "main")], "workbench: [");
    expect(await service.commitCreate("wt-two")).toBe(true);
    expect(git.created[0]).toMatchObject({ directory: "../.worktrees", base: "main" });
  });
});
