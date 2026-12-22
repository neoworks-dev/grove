import { describe, expect, test } from "bun:test";
import type { RepoInfo, Worktree } from "../shared/types";
import { electronStatePath, workspacePath } from "../plugins/workspace/store";
import { bootWorkspace, settle, type RepositoryAnswers } from "./support/fakeWorkspace";

function worktree(name: string, path: string, branch: string): Worktree {
  return { id: path, name, path, branch, isMain: false, isDetached: false, locked: false, dirty: false, portSlot: 0 };
}

const main = worktree("repo", "/work/repo", "main");
const feature = worktree("repo-feature", "/work/repo-feature", "feature-x");
const info: RepoInfo = { path: "/work/repo", name: "repo", currentBranch: "main" };

/** The data directory after the repository was left on a worktree and folder. */
function left(selectedWorktreeId: string, openedFolder = ""): Record<string, string> {
  const repos = { "/work/repo": { selectedWorktreeId, openedFolder } };
  return { [workspacePath("/data")]: JSON.stringify({ version: 1, lastRepo: "/work/repo", repos }) };
}

/** What the host answers for a repository with two worktrees. */
function answers(): RepositoryAnswers {
  return {
    open: (path) => {
      if (path !== "/work/repo" && !path.startsWith("/work/repo/")) {
        throw new Error(`${path} is not a git repository`);
      }
      return { info, worktrees: [main, feature] };
    },
    worktrees: () => [main, feature],
  };
}

describe("WorkspaceService.open", () => {
  test("holds the repository, its worktrees and the branch of the one at the repository's path", async () => {
    const { workspace } = await bootWorkspace(answers());
    expect(workspace.state()).toBe("none");
    expect(await workspace.open("/work/repo")).toBe(true);
    expect(workspace.state()).toBe("open");
    expect(workspace.repo()).toEqual(info);
    expect(workspace.worktrees().map((entry) => entry.name)).toEqual(["repo", "repo-feature"]);
    expect(workspace.selectedWorktree()?.id).toBe("/work/repo");
    expect(workspace.branch()).toBe("main");
  });

  test("starts on the worktree the repository was left on", async () => {
    const { workspace } = await bootWorkspace(answers(), left("/work/repo-feature"));
    await workspace.open("/work/repo");
    expect(workspace.selectedWorktree()?.id).toBe("/work/repo-feature");
    expect(workspace.branch()).toBe("feature-x");
  });

  test("follows the shown worktree's files and makes the repository's profile the project layer", async () => {
    const { workspace, files, profile } = await bootWorkspace(answers());
    await workspace.open("/work/repo");
    expect(files.watched).toEqual(["/work/repo"]);
    expect(profile.folders).toEqual(["/work/repo"]);
  });

  test("a path that is not a repository sets the error and leaves the open one alone", async () => {
    const { workspace } = await bootWorkspace(answers());
    await workspace.open("/work/repo");
    expect(await workspace.open("/tmp/nothing")).toBe(false);
    expect(workspace.error()).toBe("/tmp/nothing is not a git repository");
    expect(workspace.state()).toBe("open");
    expect(workspace.repo()).toEqual(info);
  });
});

describe("WorkspaceService folders", () => {
  test("a folder inside the repository opens the repository, with the file views starting at the folder", async () => {
    const { workspace } = await bootWorkspace(answers());
    await workspace.open("/work/repo/native");
    expect(workspace.repo()).toEqual(info);
    expect(workspace.subfolderPath()).toBe("native");
    expect(workspace.folder()).toBe("/work/repo/native");
    expect(workspace.folderName()).toBe("native");
  });

  test("the folder is the same one in another worktree", async () => {
    const { workspace } = await bootWorkspace(answers());
    await workspace.open("/work/repo/native");
    await workspace.selectWorktree("/work/repo-feature");
    expect(workspace.folder()).toBe("/work/repo-feature/native");
  });

  test("opening another folder of the open repository is heard by the selection listeners", async () => {
    const { workspace } = await bootWorkspace(answers());
    const heard: string[] = [];
    workspace.onSelectionChange(() => heard.push(String(workspace.folder())));
    await workspace.open("/work/repo");
    await workspace.open("/work/repo/native");
    expect(heard).toEqual(["/work/repo", "/work/repo/native"]);
  });

  test("the next start opens the folder the repository was left on", async () => {
    const { workspace } = await bootWorkspace(answers(), left("/work/repo", "native"));
    await workspace.restore("");
    expect(workspace.folder()).toBe("/work/repo/native");
  });

  test("opening the repository's root by hand leaves the folder it was left on", async () => {
    const { workspace } = await bootWorkspace(answers(), left("/work/repo", "native"));
    await workspace.open("/work/repo");
    expect(workspace.folder()).toBe("/work/repo");
  });
});

describe("WorkspaceService.restore", () => {
  test("opens the repository the host names before the last one", async () => {
    const elsewhere = JSON.stringify({ lastRepo: "/elsewhere", repos: {} });
    const { workspace, repository } = await bootWorkspace(answers(), { [workspacePath("/data")]: elsewhere });
    expect(await workspace.restore("/work/repo")).toBe(true);
    expect(repository.opened).toEqual(["/work/repo"]);
  });

  test("a later run opens the repository, worktree and folder an earlier one was left on", async () => {
    const earlier = await bootWorkspace(answers());
    await earlier.workspace.open("/work/repo/native");
    await earlier.workspace.selectWorktree("/work/repo-feature");
    const { workspace } = await bootWorkspace(answers(), earlier.data.texts);
    expect(await workspace.restore("")).toBe(true);
    expect(workspace.repo()?.name).toBe("repo");
    expect(workspace.folder()).toBe("/work/repo-feature/native");
  });

  test("the first run without a file of its own takes over what the Electron app remembered", async () => {
    const repos = { "/work/repo": { selectedWorktreeId: "/work/repo-feature", openedFolder: "native", portSlots: {} }, "/work/old": {} };
    const kept = JSON.stringify({ lastRepoPath: "/work/repo", repos, extensions: [] });
    const { workspace, data } = await bootWorkspace(answers(), { [electronStatePath("/data")]: kept });
    expect(await workspace.restore("")).toBe(true);
    expect(workspace.folder()).toBe("/work/repo-feature/native");
    expect(JSON.parse(data.texts[workspacePath("/data")])).toEqual({
      version: 1,
      lastRepo: "/work/repo",
      repos: {
        "/work/repo": { selectedWorktreeId: "/work/repo-feature", openedFolder: "native" },
        "/work/old": { selectedWorktreeId: null, openedFolder: "" },
      },
    });
    expect(data.texts[electronStatePath("/data")]).toBe(kept);
  });

  test("a file that is not ours is as good as none", async () => {
    const { workspace } = await bootWorkspace(answers(), { [workspacePath("/data")]: "{ broken" });
    expect(await workspace.restore("")).toBe(false);
    expect(await workspace.open("/work/repo")).toBe(true);
  });

  test("opens nothing when there is no last repository", async () => {
    const { workspace } = await bootWorkspace(answers());
    expect(await workspace.restore("")).toBe(false);
    expect(workspace.repo()).toBeNull();
    expect(workspace.branch()).toBeNull();
  });
});

describe("WorkspaceService worktrees", () => {
  test("selecting a worktree changes the branch and is remembered", async () => {
    const { workspace, data, files } = await bootWorkspace(answers());
    await workspace.open("/work/repo");
    await workspace.selectWorktree("/work/repo-feature");
    expect(workspace.branch()).toBe("feature-x");
    const kept = JSON.parse(data.texts[workspacePath("/data")]);
    expect(kept.repos["/work/repo"]).toEqual({ selectedWorktreeId: "/work/repo-feature", openedFolder: "" });
    expect(files.watched.at(-1)).toBe("/work/repo-feature");
  });

  test("selecting a worktree that is not listed does nothing", async () => {
    const { workspace } = await bootWorkspace(answers());
    await workspace.open("/work/repo");
    await workspace.selectWorktree("/elsewhere");
    expect(workspace.selectedWorktree()?.id).toBe("/work/repo");
  });

  test("reading the worktrees again shows the ones made since", async () => {
    let list = [main];
    const { workspace } = await bootWorkspace({ ...answers(), worktrees: () => list });
    await workspace.open("/work/repo");
    await workspace.refreshWorktrees();
    list = [main, feature];
    await workspace.refreshWorktrees();
    expect(workspace.worktrees().map((entry) => entry.name)).toEqual(["repo", "repo-feature"]);
  });

  test("a folder outside git stays its own one worktree when read again", async () => {
    const { workspace } = await bootWorkspace({
      open: () => ({ info: { ...info, plainFolder: true }, worktrees: [main] }),
      worktrees: () => {
        throw new Error("not a git repository");
      },
    });
    await workspace.open("/work/repo");
    await workspace.refreshWorktrees();
    expect(workspace.worktrees()).toEqual([main]);
  });

  test("a new list of worktrees replaces the old one and moves the selection off one that is gone", async () => {
    const { workspace } = await bootWorkspace(answers(), left("/work/repo-feature"));
    await workspace.open("/work/repo");
    workspace.replaceWorktrees([main]);
    await settle();
    expect(workspace.worktrees().map((entry) => entry.name)).toEqual(["repo"]);
    expect(workspace.selectedWorktree()?.id).toBe("/work/repo");
  });
});

describe("WorkspaceService selection listeners", () => {
  test("hear of the worktree a repository opens on, of each other one selected, and of one that replaces a gone one", async () => {
    const { workspace } = await bootWorkspace(answers(), left("/work/repo-feature"));
    const heard: (string | null)[] = [];
    workspace.onSelectionChange((worktree) => heard.push(worktree === null ? null : worktree.path));
    await workspace.open("/work/repo");
    await workspace.selectWorktree("/work/repo");
    await workspace.selectWorktree("/work/repo");
    workspace.replaceWorktrees([main]);
    await settle();
    expect(heard).toEqual(["/work/repo-feature", "/work/repo"]);
  });

  test("stop hearing once they leave", async () => {
    const { workspace } = await bootWorkspace(answers());
    const heard: string[] = [];
    const leave = workspace.onSelectionChange((worktree) => heard.push(String(worktree?.path)));
    await workspace.open("/work/repo");
    leave();
    await workspace.selectWorktree("/work/repo-feature");
    expect(heard).toEqual(["/work/repo"]);
  });
});
