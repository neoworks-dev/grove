import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import { DockerClient, type Answer, type DockerEvent, type DockerHost, type Status } from "../plugins/docker/client";
import type { ComposeFile } from "../plugins/docker/model";
import { DOCKER_PANE_TYPE, DockerService } from "../plugins/docker/service";
import { LayoutService } from "../plugins/layout/service";

/** A host over a few containers, images, volumes and networks, which records what it is asked. */
class FakeHost implements DockerHost {
  requests: string[] = [];
  followed: { stream: string; path: string; multiplexed: boolean }[] = [];
  unfollowed: string[] = [];
  watching: boolean[] = [];
  composed: ComposeFile[] = [];
  failure: Status["error"] = null;
  states: Record<string, string> = { web: "running", old: "exited" };
  private handler: ((event: DockerEvent) => void) | null = null;

  async status(): Promise<Status> {
    return { socket: "/run/d.sock", cli: "docker", error: this.failure };
  }

  async request(method: "GET" | "POST" | "DELETE", path: string): Promise<Answer> {
    this.requests.push(`${method} ${path}`);
    return { status: 200, body: JSON.stringify(this.answer(path)), error: null };
  }

  private answer(path: string): unknown {
    if (path.startsWith("/containers/json")) {
      return Object.entries(this.states).map(([name, state]) => ({
        Id: name, Names: [`/${name}`], Image: "redis:7", ImageID: "sha256:1", Created: 1, State: state, Status: state,
        Mounts: [{ Type: "volume", Name: "data" }],
      }));
    }
    if (path === "/images/json") {
      return [{ Id: "sha256:1", RepoTags: ["redis:7"], Size: 1, Created: 1 }];
    }
    if (path === "/volumes") {
      return { Volumes: [{ Name: "data", Driver: "local", Mountpoint: "/x" }, { Name: "spare", Driver: "local", Mountpoint: "/y" }] };
    }
    if (path === "/networks") {
      return [{ Id: "n1", Name: "bridge", Driver: "bridge", Scope: "local" }];
    }
    if (path === "/containers/web/json") {
      return { Id: "web", State: { Running: this.states.web === "running" }, Config: { Env: ["KEY=secret"], Tty: false } };
    }
    return {};
  }

  async watch(watch: boolean): Promise<void> {
    this.watching.push(watch);
  }

  async follow(stream: string, path: string, multiplexed: boolean): Promise<void> {
    this.followed.push({ stream, path, multiplexed });
  }

  async unfollow(stream: string): Promise<void> {
    this.unfollowed.push(stream);
  }

  async composeFiles(): Promise<ComposeFile[]> {
    return this.composed;
  }

  onEvent(handler: (event: DockerEvent) => void): () => void {
    this.handler = handler;
    return () => {
      this.handler = null;
    };
  }

  emit(event: DockerEvent): void {
    this.handler?.(event);
  }

  /** What was asked to change something. */
  changes(): string[] {
    return this.requests.filter((request) => !request.startsWith("GET"));
  }
}

/** The service over the fake, with one Docker pane. */
async function setUp() {
  const root = new RootContext();
  const host = new FakeHost();
  const commands: string[][] = [];
  const scheduled: (() => void)[] = [];
  let layout!: LayoutService;
  let service!: DockerService;
  await root.plugin({
    name: "docker-test",
    apply: (ctx: Context) => {
      layout = new LayoutService(ctx, DOCKER_PANE_TYPE, null);
      service = new DockerService(ctx, {
        client: new DockerClient(host),
        layout,
        folder: () => "/work",
        onFolderChange: () => () => {},
        runInTerminal: (command) => commands.push(command),
        openUrl: () => {},
        copy: () => {},
        schedule: (run) => {
          scheduled.push(run);
          return () => {};
        },
      });
    },
  });
  const leaf = layout.focusedLeafId;
  const detach = service.attach(leaf);
  await service.refresh();
  return { service, host, layout, leaf, detach, commands, scheduled };
}

/** The entry of the list with a key. */
function entry(service: DockerService, leaf: string, key: string) {
  const found = service.entries(leaf).find((candidate) => candidate.key === key);
  if (found === undefined) {
    throw new Error(`no entry ${key}`);
  }
  return found;
}

describe("events and streams", () => {
  test("events are only followed while a pane is shown", async () => {
    const { host, detach } = await setUp();
    expect(host.watching).toEqual([true]);
    detach();
    expect(host.watching).toEqual([true, false]);
  });

  test("an event reads the lists again, gathered with the ones that follow", async () => {
    const { host, scheduled, service, leaf } = await setUp();
    host.states.fresh = "running";
    host.emit({ type: "event", kind: "container", action: "start", id: "fresh", name: "fresh" });
    host.emit({ type: "event", kind: "container", action: "start", id: "fresh", name: "fresh" });
    expect(scheduled).toHaveLength(1);
    scheduled[0]();
    await service.refresh();
    expect(service.entries(leaf).map((candidate) => candidate.key)).toContain("container:fresh");
  });

  test("the log and stats of a container are followed only while it is open", async () => {
    const { service, host, leaf } = await setUp();
    await service.open(leaf, entry(service, leaf, "container:web"), "logs");
    expect(host.followed.map((stream) => stream.path.split("?")[0])).toEqual(["/containers/web/stats", "/containers/web/logs"]);
    expect(host.followed[1].multiplexed).toBe(true);
    host.emit({ type: "lines", stream: host.followed[1].stream, lines: [["out", "ready"]] });
    expect(service.logLines(leaf).lines.map((line) => line.text)).toEqual(["ready"]);
    service.back(leaf);
    expect(host.unfollowed.sort()).toEqual(host.followed.map((stream) => stream.stream).sort());
  });

  test("a removed container's page closes and says so", async () => {
    const { service, host, leaf } = await setUp();
    await service.open(leaf, entry(service, leaf, "container:web"));
    delete host.states.web;
    await service.refresh();
    expect(service.view(leaf).detail).toBeNull();
    expect(service.view(leaf).notice).toBe("web was removed.");
  });

  test("a daemon that goes away shows why, and coming back reads again", async () => {
    const { service, host, leaf } = await setUp();
    host.emit({ type: "connection", connected: false, error: { kind: "stopped", message: "gone" } });
    expect(service.view(leaf).failure?.kind).toBe("stopped");
    host.emit({ type: "connection", connected: true, error: null });
    await service.refresh();
    expect(service.view(leaf).failure).toBeNull();
  });
});

describe("doing things", () => {
  test("removing a running container asks first, names it, and forces only once confirmed", async () => {
    const { service, host, leaf } = await setUp();
    service.askRemove(leaf, entry(service, leaf, "container:web"));
    expect(service.view(leaf).confirmation?.message).toContain("web");
    expect(host.changes()).toEqual([]);
    await service.confirm(leaf);
    expect(host.changes()).toEqual(["DELETE /containers/web?force=true"]);
  });

  test("cancelling removes nothing", async () => {
    const { service, host, leaf } = await setUp();
    service.askRemove(leaf, entry(service, leaf, "container:old"));
    service.handleKey(leaf, "Escape");
    service.handleKey(leaf, "y");
    expect(host.changes()).toEqual([]);
  });

  test("a volume in use says who holds it and cannot be removed", async () => {
    const { service, host, leaf } = await setUp();
    service.setTab(leaf, "volumes");
    service.askRemove(leaf, entry(service, leaf, "volume:data"));
    expect(service.view(leaf).confirmation).toEqual({ message: "data is in use by web, old. Remove those containers first.", action: null });
    await service.confirm(leaf);
    expect(host.changes()).toEqual([]);
  });

  test("Docker's own networks cannot be removed", async () => {
    const { service, leaf } = await setUp();
    service.setTab(leaf, "networks");
    service.askRemove(leaf, entry(service, leaf, "network:n1"));
    expect(service.view(leaf).confirmation?.action).toBeNull();
  });

  test("the keyboard moves over containers and starts or stops the selected one", async () => {
    const { service, host, leaf } = await setUp();
    service.handleKey(leaf, "j");
    service.handleKey(leaf, "s");
    await service.refresh();
    expect(host.changes()).toEqual(["POST /containers/old/start"]);
  });

  test("keys typed into a box are not the pane's", async () => {
    const { service, leaf } = await setUp();
    service.setTyping(leaf, true);
    expect(service.handleKey(leaf, "2")).toBe(false);
    expect(service.view(leaf).tab).toBe("containers");
  });

  test("a shell opens in a terminal for a running container only", async () => {
    const { service, leaf, commands } = await setUp();
    service.shell(leaf, "old");
    expect(commands).toHaveLength(0);
    expect(service.view(leaf).notice).toContain("old is not running");
    service.shell(leaf, "web");
    expect(commands[0]).toContain("exec");
  });

  test("taking a project down waits for a confirmation, bringing it up does not", async () => {
    const { service, host, leaf, commands } = await setUp();
    host.composed = [{ path: "/work/compose.yaml", directory: "/work", name: "work" }];
    await service.refresh();
    service.handleKey(leaf, "j");
    service.handleKey(leaf, "u");
    expect(commands).toHaveLength(1);
    service.handleKey(leaf, "d");
    expect(commands).toHaveLength(1);
    expect(service.view(leaf).confirmation?.message).toContain("work");
    await service.confirm(leaf);
    expect(commands[1]).toContain("down");
  });
});
