// The workspace over a repository the test makes up, so the plugins that follow the open repository
// run under `bun test`. The services it is built on have their stand-ins here too.

import { Context } from "@neoworks/extension-system";
import type { Worktree } from "../../shared/types";
import { WorkspaceService } from "../../plugins/workspace/service";
import { WorkspaceStore, type WorkspaceFiles } from "../../plugins/workspace/store";
import type { OpenedRepository, RepositoryHost } from "../../plugins/workspace/repositoryHost";
import { WorktreeFilesService } from "../../plugins/worktree-files/service";
import { FakeWorktreeFiles } from "./fakeWorktreeFiles";

/** What the host answers about repositories. Throwing is the host refusing. */
export interface RepositoryAnswers {
  open(path: string): OpenedRepository;
  /** The worktrees when they are read again; left out by tests that never do. */
  worktrees?(): Worktree[];
}

/** A stand-in for the host's repository commands that counts what it was asked. */
export class FakeRepositoryHost implements RepositoryHost {
  /** The paths opened, in order. */
  opened: string[] = [];
  /** How often the worktrees were read again. */
  listings = 0;

  constructor(private answers: RepositoryAnswers) {}

  async open(path: string): Promise<OpenedRepository> {
    this.opened.push(path);
    return this.answers.open(path);
  }

  async worktrees(): Promise<Worktree[]> {
    this.listings += 1;
    if (this.answers.worktrees === undefined) {
      throw new Error("the test has no answer for the worktrees");
    }
    return this.answers.worktrees();
  }
}

/** Lets promise callbacks and zero-delay timers run. */
export function settle(milliseconds = 0): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

/** What a stand-in `profile` service records. */
export interface FakeProfile {
  folders: (string | null)[];
  setProjectFolder(folder: string | null): Promise<void>;
}

/** A `profile` service that only notes the folders it is given. */
export function createFakeProfile(): FakeProfile {
  const profile: FakeProfile = {
    folders: [],
    async setProjectFolder(folder) {
      profile.folders.push(folder);
    },
  };
  return profile;
}

/** Grove's data directory in memory, `/data`, with its files by path. */
export class FakeDataFiles implements WorkspaceFiles {
  constructor(public texts: Record<string, string> = {}) {}

  async dataDirectory(): Promise<string> {
    return "/data";
  }

  async readIfExists(path: string): Promise<string | null> {
    if (path in this.texts) {
      return this.texts[path];
    }
    return null;
  }

  async writeText(path: string, text: string): Promise<void> {
    this.texts[path] = text;
  }
}

export interface WorkspaceHarness {
  root: Context;
  profile: FakeProfile;
  repository: FakeRepositoryHost;
  workspace: WorkspaceService;
  files: FakeWorktreeFiles;
  data: FakeDataFiles;
}

/**
 * A root context with the workspace service, and the services the views read the shown worktree and
 * its files from. `texts` are the files the data directory starts with.
 */
export async function bootWorkspace(answers: RepositoryAnswers, texts: Record<string, string> = {}): Promise<WorkspaceHarness> {
  const root = new Context();
  const profile = createFakeProfile();
  await root.plugin({
    name: "profile",
    apply(ctx: Context) {
      ctx.provide("profile", profile);
    },
  });
  const files = new FakeWorktreeFiles();
  await root.plugin({
    name: "worktree-files",
    apply(ctx: Context) {
      new WorktreeFilesService(ctx, files);
    },
  });
  const data = new FakeDataFiles(texts);
  const repository = new FakeRepositoryHost(answers);
  let workspace!: WorkspaceService;
  await root.plugin({
    name: "workspace",
    inject: ["worktreeFiles", "profile"],
    apply(ctx: Context) {
      workspace = new WorkspaceService(ctx, new WorkspaceStore(data), repository);
    },
  });
  return { root, profile, repository, workspace, files, data };
}
