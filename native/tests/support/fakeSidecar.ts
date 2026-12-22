// A stand-in for the sidecar client and the services built on it, so the plugins that talk to
// the sidecar run under `bun test` with routes answered from a table.

import { Context } from "@neoworks/extension-system";
import type { Worktree } from "../../../src/shared/types";
import type { SidecarExit, SidecarStatus } from "../../sidecar-client";
import { SidecarService, type SidecarLink } from "../../plugins/sidecar/service";
import { WorkspaceService } from "../../plugins/workspace/service";
import { WorkspaceStore, type WorkspaceFiles } from "../../plugins/workspace/store";
import type { OpenedRepository, RepositoryHost } from "../../plugins/workspace/repositoryHost";
import { WorktreeFilesService } from "../../plugins/worktree-files/service";
import { FakeWorktreeFiles } from "./fakeWorktreeFiles";

export type Route = (...args: unknown[]) => unknown;

/** A sidecar link that answers each route from `routes` and records every call. */
export class FakeLink implements SidecarLink {
  routes: Record<string, Route>;
  calls: { channel: string; args: unknown[] }[] = [];
  hostStatus: SidecarStatus = { state: "running" };
  /** Resolves `info()` once released, to hold the sidecar in its starting state. */
  private infoGate: Promise<void> = Promise.resolve();
  private listeners = new Map<string, Set<(payload: unknown) => void>>();
  private exitListeners = new Set<(exit: SidecarExit) => void>();

  constructor(routes: Record<string, Route> = {}) {
    this.routes = routes;
  }

  /** Holds `info()` until the returned function is called. */
  holdStart(): () => void {
    let release!: () => void;
    this.infoGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    return release;
  }

  async call<Result = unknown>(channel: string, ...args: unknown[]): Promise<Result> {
    this.calls.push({ channel, args });
    const route = this.routes[channel];
    if (!route) {
      throw new Error(`no route ${channel}`);
    }
    return (await route(...args)) as Result;
  }

  /** The channels called, in order. */
  channelsCalled(): string[] {
    return this.calls.map((call) => call.channel);
  }

  on(channel: string, handler: (payload: unknown) => void): () => void {
    const handlers = this.listeners.get(channel) ?? new Set();
    handlers.add(handler);
    this.listeners.set(channel, handlers);
    return () => handlers.delete(handler);
  }

  /** How many listeners an event has. */
  listenerCount(channel: string): number {
    return this.listeners.get(channel)?.size ?? 0;
  }

  /** Delivers an event as the sidecar would push it. */
  emit(channel: string, payload: unknown): void {
    for (const handler of [...(this.listeners.get(channel) ?? [])]) {
      handler(payload);
    }
  }

  onExit(handler: (exit: SidecarExit) => void): () => void {
    this.exitListeners.add(handler);
    return () => this.exitListeners.delete(handler);
  }

  /** Ends the sidecar, as the host reports it. */
  exit(message: string): void {
    for (const handler of [...this.exitListeners]) {
      handler({ code: null, message });
    }
  }

  async info() {
    await this.infoGate;
    return { pid: 1, platform: "test", channels: [] };
  }

  async status(): Promise<SidecarStatus> {
    return this.hostStatus;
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

export function createFakeProfile(): FakeProfile {
  const profile: FakeProfile = {
    folders: [],
    async setProjectFolder(folder) {
      profile.folders.push(folder);
    },
  };
  return profile;
}

export interface Harness {
  root: Context;
  link: FakeLink;
  sidecar: SidecarService;
  profile: FakeProfile;
}

/** A root context with the sidecar service over a fake link and a stand-in profile service. */
export async function bootSidecar(routes: Record<string, Route> = {}): Promise<Harness> {
  const root = new Context();
  const link = new FakeLink(routes);
  const profile = createFakeProfile();
  let sidecar!: SidecarService;
  await root.plugin({
    name: "sidecar",
    apply(ctx: Context) {
      sidecar = new SidecarService(ctx, link);
    },
  });
  await root.plugin({
    name: "profile",
    apply(ctx: Context) {
      ctx.provide("profile", profile);
    },
  });
  await settle();
  return { root, link, sidecar, profile };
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

export type WorkspaceHarness = Harness & { workspace: WorkspaceService; files: FakeWorktreeFiles; data: FakeDataFiles };

/**
 * The harness plus the services the views read the shown worktree and its files from. `texts`
 * are the files the data directory starts with.
 */
export async function bootWorkspace(routes: Record<string, Route> = {}, texts: Record<string, string> = {}): Promise<WorkspaceHarness> {
  const harness = await bootSidecar(routes);
  const files = new FakeWorktreeFiles();
  await harness.root.plugin({
    name: "worktree-files",
    apply(ctx: Context) {
      new WorktreeFilesService(ctx, files);
    },
  });
  const data = new FakeDataFiles(texts);
  // The sidecar opens the repository and lists the worktrees too, so one route answers for both.
  const git: RepositoryHost = {
    open: async (path) => (await routes["repo:open"](path)) as OpenedRepository,
    worktrees: async () => (await routes["worktrees:list"]()) as Worktree[],
  };
  let workspace!: WorkspaceService;
  await harness.root.plugin({
    name: "workspace",
    inject: ["sidecar", "worktreeFiles", "profile"],
    apply(ctx: Context) {
      workspace = new WorkspaceService(ctx, new WorkspaceStore(data), git);
    },
  });
  return { ...harness, workspace, files, data };
}
