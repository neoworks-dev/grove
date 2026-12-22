import { describe, expect, test } from "bun:test";
import type { Context } from "@neoworks/extension-system";
import type { DiffFile, FileNode, RepoInfo, Worktree } from "../../src/shared/types";
import { activeIconSet } from "../plugins/explorer/fileIcons";
import { ExplorerService } from "../plugins/explorer/service";
import { bootWorkspace, settle, type WorkspaceHarness } from "./support/fakeSidecar";
import type { FakeWorktreeFiles } from "./support/fakeWorktreeFiles";

const root: Worktree = {
  id: "/work/repo",
  name: "repo",
  path: "/work/repo",
  branch: "main",
  isMain: true,
  isDetached: false,
  locked: false,
  dirty: false,
  portSlot: 0,
};
const info: RepoInfo = { path: "/work/repo", name: "repo", currentBranch: "main" };

/** The repository's files, named relative to its root, and what git says changed in them. */
class RepositoryFiles {
  changed: DiffFile[] = [{ path: "src/index.ts", changeType: "modified", staged: false }];

  constructor(readonly disk: FakeWorktreeFiles) {
    for (const path of ["src/", "src/index.ts", "src/lib/", "src/lib/util.ts", "README.md"]) {
      this.add(path);
    }
  }

  add(relPath: string): void {
    this.disk.paths.add(`${root.path}/${relPath}`);
  }

  has(relPath: string): boolean {
    return this.disk.paths.has(`${root.path}/${relPath}`);
  }

  /** The directories listed so far, with "" for the root. */
  listed(): string[] {
    return this.disk.listings.map((path) => path.slice(root.path.length + 1));
  }
}

interface Explorer {
  harness: WorkspaceHarness;
  service: ExplorerService;
  files: RepositoryFiles;
  opened: string[];
}

/** The explorer over files in memory, with the workspace on the root worktree. */
async function bootExplorer(): Promise<Explorer> {
  const harness = await bootWorkspace({ "repo:open": () => ({ info, worktrees: [root] }) });
  const files = new RepositoryFiles(harness.files);
  await harness.workspace.open("/work/repo");
  const opened: string[] = [];
  let service!: ExplorerService;
  await harness.root.plugin({
    name: "explorer",
    inject: ["worktreeFiles", "workspace"],
    apply(ctx: Context) {
      service = new ExplorerService(ctx, {
        openInEditor: (path) => void opened.push(path),
        changedFiles: async () => files.changed,
      });
    },
  });
  return { harness, service, files, opened };
}

describe("ExplorerService listing", () => {
  test("shows the root sorted with folders first, and its git changes", async () => {
    const { service } = await bootExplorer();
    await service.show("/work/repo");
    expect(service.roots().map((node) => node.name)).toEqual(["src", "README.md"]);
    expect(service.status()).toBe("ready");
    expect(service.changeOf("src/index.ts")).toBe("modified");
    expect(service.changeOf("README.md")).toBeUndefined();
  });

  test("a folder opened inside the repository is the top of the tree, with paths still counted from the worktree", async () => {
    const { harness, service, files } = await bootExplorer();
    await harness.workspace.open("/work/repo/src");
    await service.show("/work/repo");
    expect(service.roots().map((node) => node.relPath)).toEqual(["src/lib", "src/index.ts"]);
    expect(files.listed()).toEqual(["src"]);
    expect(service.changeOf("src/index.ts")).toBe("modified");
  });

  test("lists a folder only when it is first opened", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    expect(service.childrenOf(service.roots()[0])).toBeUndefined();
    await service.ensureLoaded("src");
    await service.ensureLoaded("src");
    expect(files.listed()).toEqual(["", "src"]);
    expect(service.childrenOf(service.roots()[0])?.map((node) => node.name)).toEqual(["lib", "index.ts"]);
  });

  test("files another plugin marks are marked with the folders above them, until it stops", async () => {
    const { service } = await bootExplorer();
    await service.show("/work/repo");
    const stop = service.addMarks({ paths: () => ["/work/repo/src/lib/a.ts", "/elsewhere/b.ts"] });
    const marks = service.marks();
    expect([...marks.files]).toEqual(["src/lib/a.ts"]);
    expect([...marks.folders]).toEqual(["src", "src/lib"]);
    stop();
    expect(service.marks().files.size).toBe(0);
  });

  test("the folders above a change show it", async () => {
    const { service } = await bootExplorer();
    await service.show("/work/repo");
    expect([...service.directoryChanges()]).toEqual([["src", "modified"]]);
  });

  test("the icon set follows the setting", async () => {
    const { service } = await bootExplorer();
    expect(service.iconSet().id).toBe("material");
    service.setIconSet("monochrome");
    expect(service.iconSet().id).toBe("monochrome");
    // The editor's tabs draw from the same set.
    expect(activeIconSet().id).toBe("monochrome");
    service.setIconSet("not-a-set");
    expect(service.iconSet().id).toBe("material");
  });

  test("another worktree starts from nothing", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.disk.paths = new Set(["/work/other/other.txt"]);
    files.changed = [];
    await service.show("/work/other");
    expect(service.roots().map((node) => node.name)).toEqual(["other.txt"]);
    expect(service.changeOf("src/index.ts")).toBeUndefined();
  });

  test("the same worktree shown again reads again", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.add("added.ts");
    await service.show("/work/repo");
    expect(service.roots().map((node) => node.name)).toContain("added.ts");
  });

  test("goes on listing files and changes without the sidecar", async () => {
    const { service, harness, files } = await bootExplorer();
    harness.link.exit("gone");
    files.changed = [{ path: "README.md", changeType: "modified", staged: true }];
    await service.show("/work/repo");
    expect(service.status()).toBe("ready");
    expect(service.changeOf("README.md")).toBe("modified");
  });

  test("a root that cannot be listed is a failure with the host's message", async () => {
    const { service, files } = await bootExplorer();
    files.disk.list = async () => {
      throw new Error("permission denied");
    };
    await service.show("/work/repo");
    expect(service.status()).toBe("failed");
    expect(service.error()).toBe("permission denied");
  });

  test("an open folder that is gone is forgotten without a notice", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    await service.ensureLoaded("src");
    const source = service.nodeAt("src") as FileNode;
    await files.disk.remove("/work/repo/src");
    await service.refresh();
    expect(service.childrenOf(source)).toBeUndefined();
    expect(service.notice()).toBeNull();
  });
});

describe("ExplorerService live updates", () => {
  test("a file made outside the app appears after the watcher reports it", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.add("made-outside.ts");
    files.disk.report("/work/repo", "made-outside.ts", "add");
    await settle(250);
    expect(service.roots().map((node) => node.name)).toContain("made-outside.ts");
  });

  test("a burst of events is read once", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.disk.listings.length = 0;
    for (const name of ["a.ts", "b.ts", "c.ts"]) {
      files.add(name);
      files.disk.report("/work/repo", name, "add");
    }
    await settle(250);
    expect(files.listed()).toEqual([""]);
  });

  test("an edit to a file refreshes git markers without listing again", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.disk.listings.length = 0;
    files.changed = [{ path: "README.md", changeType: "modified", staged: false }];
    files.disk.report("/work/repo", "README.md", "change");
    await settle(250);
    expect(files.listed()).toEqual([]);
    expect(service.changeOf("README.md")).toBe("modified");
    expect(service.changeOf("src/index.ts")).toBeUndefined();
  });

  test("events for another worktree are ignored", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.add("elsewhere.ts");
    files.disk.report("/work/other", "elsewhere.ts", "add");
    await settle(250);
    expect(service.roots().map((node) => node.name)).not.toContain("elsewhere.ts");
  });
});

describe("ExplorerService edits", () => {
  test("creates a file in a folder and answers its path", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    service.beginCreate("create-file", "src");
    expect(service.pending()?.kind).toBe("create-file");
    expect(await service.commitPending("new.ts")).toBe("src/new.ts");
    expect(files.has("src/new.ts")).toBe(true);
    expect(service.pending()).toBeNull();
  });

  test("creates a folder at the root", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    service.beginCreate("create-directory", "");
    expect(await service.commitPending("docs")).toBe("docs");
    expect(files.has("docs/")).toBe(true);
    expect(service.roots().map((node) => node.name)).toContain("docs");
  });

  test("an empty name creates nothing", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    service.beginCreate("create-file", "");
    expect(await service.commitPending("   ")).toBeNull();
    expect(files.disk.paths.size).toBe(5);
  });

  test("renames in place", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    service.beginRename(service.nodeAt("README.md") as FileNode);
    expect(service.pending()?.initialName).toBe("README.md");
    expect(await service.commitPending("READ-ME.md")).toBe("READ-ME.md");
    expect(files.has("README.md")).toBe(false);
    expect(files.has("READ-ME.md")).toBe(true);
  });

  test("deletes only after it is confirmed", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    service.beginDelete(service.nodeAt("README.md") as FileNode);
    expect(files.has("README.md")).toBe(true);
    service.cancelPending();
    expect(files.has("README.md")).toBe(true);
    service.beginDelete(service.nodeAt("README.md") as FileNode);
    await service.commitPending("");
    expect(files.has("README.md")).toBe(false);
    expect(service.roots().map((node) => node.name)).toEqual(["src"]);
  });

  test("a failed edit is kept as a notice, and the tree stays", async () => {
    const { service } = await bootExplorer();
    await service.show("/work/repo");
    service.beginCreate("create-file", "");
    expect(await service.commitPending("README.md")).toBeNull();
    expect(service.notice()).toBe("README.md already exists");
    expect(service.status()).toBe("ready");
    service.clearNotice();
    expect(service.notice()).toBeNull();
  });

  test("a rename to a taken name keeps the field open with that name, for another try", async () => {
    const { service, files } = await bootExplorer();
    await service.show("/work/repo");
    files.add("NOTES.md");
    service.beginRename(service.nodeAt("README.md") as FileNode);
    expect(await service.commitPending("NOTES.md")).toBeNull();
    expect(service.notice()).toBe("NOTES.md already exists");
    expect(service.pending()).toMatchObject({ kind: "rename", target: "README.md", initialName: "NOTES.md" });
    expect(await service.commitPending("GUIDE.md")).toBe("GUIDE.md");
    expect(service.notice()).toBeNull();
    expect(service.pending()).toBeNull();
    expect(files.has("NOTES.md")).toBe(true);
  });
});

describe("ExplorerService.openFile", () => {
  test("hands the file's absolute path to the editor", async () => {
    const { service, opened } = await bootExplorer();
    await service.show("/work/repo");
    service.openFile(service.nodeAt("README.md") as FileNode);
    expect(opened).toEqual(["/work/repo/README.md"]);
  });
});
