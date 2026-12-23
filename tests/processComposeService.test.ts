import { describe, expect, test } from "bun:test";
import { Context as RootContext, type Context } from "@neoworks/extension-system";
import type { Worktree } from "../shared/types";
import type { ProcessComposeHost, Server } from "../plugins/process-compose/host";
import type { ApiProcessState } from "../plugins/process-compose/model";
import { ProcessComposeService } from "../plugins/process-compose/service";
import { settle } from "./support/fakeWorkspace";

const FOLDER = "/work/demo";
const SERVER: Server = { address: { socket: "/run/demo.sock" }, owned: true };
const FILE = "processes:\n  web:\n    command: serve\n  off:\n    command: idle\n    disabled: true\n";

/** A running process's state. */
function running(name: string): ApiProcessState {
  return {
    name,
    namespace: "default",
    status: "Running",
    is_ready: "-",
    has_ready_probe: false,
    restarts: 0,
    exit_code: 0,
    pid: 1,
    mem: 1024,
    cpu: 1,
    is_running: true,
    age: 5e9,
  };
}

interface Fake {
  host: ProcessComposeHost;
  server: Server | null;
  installed: boolean;
  invalid: string | null;
  files: Map<string, string>;
  processes: ApiProcessState[];
  logs: string[];
  /** Every request, as `METHOD path`. */
  requests: string[];
  started: string[][];
  /** The open streams by path. */
  streams: Map<string, (messages: string[], closed: boolean) => void>;
}

/** A host that answers from fields a test sets. */
function fakeHost(): Fake {
  const fake: Fake = {
    server: null,
    installed: true,
    invalid: null,
    files: new Map([["process-compose.yaml", FILE]]),
    processes: [running("web")],
    logs: ["one", "two"],
    requests: [],
    started: [],
    streams: new Map(),
    host: {
      find: async () => ({ installed: fake.installed, server: fake.server }),
      validate: async () => fake.invalid,
      async start(_directory, composeFiles) {
        fake.started.push(composeFiles);
        fake.server = SERVER;
        return SERVER;
      },
      async request(_address, method, path) {
        fake.requests.push(`${method} ${path}`);
        const answers: Record<string, unknown> = {
          "/processes": { data: fake.processes },
          "/graph": {},
          "/project/state": { fileNames: [`${FOLDER}/process-compose.yaml`] },
          "/process/info/web": { command: "serve", replicas: 1 },
        };
        if (path.startsWith("/process/logs/")) {
          return { status: 200, body: JSON.stringify({ logs: fake.logs }) };
        }
        if (path.startsWith("/process/stop/")) {
          return { status: 400, body: JSON.stringify({ error: "process web is not running" }) };
        }
        return { status: 200, body: JSON.stringify(answers[path] || {}) };
      },
      async subscribe(_address, path, onMessages) {
        fake.streams.set(path, onMessages);
        return () => void fake.streams.delete(path);
      },
      listFiles: async () => [...fake.files.keys()],
      readFile: async (path) => fake.files.get(path.slice(FOLDER.length + 1)) || "",
    },
  };
  return fake;
}

/** A service over a fake host, with the ticks of its timer in hand. */
function setUp(fake: Fake) {
  const root: Context = new RootContext();
  const ticks = new Set<() => void>();
  let changed: ((change: { worktreeId: string; relPath: string }) => void) | null = null;
  const extras = new Map<string, unknown>();
  const service = new ProcessComposeService(root, {
    host: fake.host,
    workspace: { selectedWorktree: () => ({ id: FOLDER, path: FOLDER }) as Worktree },
    layout: {
      focusedLeafId: "one",
      leafIds: () => ["one"],
      paneTypeOf: () => "processCompose",
      paneState: () => ({}),
      setPaneState: () => {},
      extra: (name) => extras.get(name),
      setExtra: (name, value) => void extras.set(name, value),
      splitFocused: () => {},
      focus: () => {},
    },
    files: {
      onChange(handler) {
        changed = handler;
        return () => {};
      },
    },
    every(_milliseconds, tick) {
      ticks.add(tick);
      return () => void ticks.delete(tick);
    },
  });
  return { service, ticks, fileChanged: (relPath: string) => changed?.({ worktreeId: FOLDER, relPath }) };
}

describe("the keyboard of a process pane", () => {
  test("starts a leader sequence unless a box is typed in", () => {
    const { service } = setUp(fakeHost());
    expect(service.acceptsLeaderKey()).toBe(true);
    service.setTyping("one", true);
    expect(service.acceptsLeaderKey()).toBe(false);
    service.setTyping("one", false);
    expect(service.acceptsLeaderKey()).toBe(true);
  });
});

describe("a project that is not running", () => {
  test("lists what the file has, the disabled one marked", async () => {
    const { service } = setUp(fakeHost());
    service.watch(FOLDER);
    await settle();
    const view = service.view(FOLDER);
    expect(view.status).toBe("down");
    expect(view.rows.map((row) => [row.name, row.status])).toEqual([
      ["web", "Not started"],
      ["off", "Disabled"],
    ]);
  });

  test("says what keeps it from starting", async () => {
    const missing = fakeHost();
    missing.installed = false;
    const none = fakeHost();
    none.files.clear();
    const broken = fakeHost();
    broken.invalid = "yaml: line 3";
    const statuses: string[] = [];
    for (const fake of [missing, none, broken]) {
      const { service } = setUp(fake);
      service.watch(FOLDER);
      await settle();
      statuses.push(service.view(FOLDER).status);
    }
    expect(statuses).toEqual(["not-installed", "no-file", "invalid"]);
  });

  test("is read again when its file changes", async () => {
    const fake = fakeHost();
    const { service, fileChanged } = setUp(fake);
    service.watch(FOLDER);
    await settle();
    fake.files.set("process-compose.yaml", "processes:\n  api:\n    command: api\n");
    fileChanged("process-compose.yaml");
    await settle();
    expect(service.view(FOLDER).rows.map((row) => row.name)).toEqual(["api"]);
  });
});

describe("a running project", () => {
  test("is followed only while a pane shows it, and is never stopped by closing", async () => {
    const fake = fakeHost();
    const { service, ticks } = setUp(fake);
    const release = service.watch(FOLDER);
    await settle();
    await service.startProject(FOLDER);
    expect(fake.started).toEqual([[`${FOLDER}/process-compose.yaml`]]);
    expect(service.view(FOLDER).status).toBe("running");
    expect([...fake.streams.keys()]).toEqual(["/process/states/ws"]);
    expect(ticks.size).toBe(1);
    release();
    expect(fake.streams.size).toBe(0);
    expect(ticks.size).toBe(0);
    expect(fake.requests).not.toContain("POST /project/stop");
  });

  test("restarts the row the pane shows before one was picked", async () => {
    const fake = fakeHost();
    fake.server = SERVER;
    const { service } = setUp(fake);
    service.watch(FOLDER);
    await settle();
    await service.actOnSelected("restart");
    expect(fake.requests).toContain("POST /process/restart/web");
  });

  test("takes states from the stream and says when the server is gone", async () => {
    const fake = fakeHost();
    fake.server = SERVER;
    const { service } = setUp(fake);
    service.watch(FOLDER);
    await settle();
    const push = fake.streams.get("/process/states/ws")!;
    push([JSON.stringify({ state: { ...running("web"), status: "Completed", exit_code: 2, is_running: false } })], false);
    expect(service.view(FOLDER).rows[0].status).toBe("Failed");
    fake.server = null;
    push([], true);
    await settle();
    expect(service.view(FOLDER).status).toBe("down");
    expect(service.view(FOLDER).notice).toBe("The process-compose server is gone.");
  });

  test("shows a server Grove did not start as such, and a changed file as changed", async () => {
    const fake = fakeHost();
    fake.server = { ...SERVER, owned: false };
    const { service, fileChanged } = setUp(fake);
    service.watch(FOLDER);
    await settle();
    fake.files.set("process-compose.yaml", `${FILE}# edited\n`);
    fileChanged("process-compose.yaml");
    await settle();
    expect(service.view(FOLDER)).toMatchObject({ external: true, changed: true });
    await service.reload(FOLDER);
    expect(fake.requests).toContain("POST /project/configuration");
    expect(service.view(FOLDER).changed).toBe(false);
  });

  test("shows why an action was refused", async () => {
    const fake = fakeHost();
    fake.server = SERVER;
    const { service } = setUp(fake);
    service.watch(FOLDER);
    await settle();
    await service.stopProcess(FOLDER, "web");
    expect(service.view(FOLDER).notice).toBe("process web is not running");
  });

  test("reads output once and lays the stream over it", async () => {
    const fake = fakeHost();
    fake.server = SERVER;
    const { service } = setUp(fake);
    service.watch(FOLDER);
    await settle();
    const release = service.followLogs(FOLDER, "web");
    await settle();
    const path = "/process/logs/ws?name=web&offset=200&follow=true";
    fake.streams.get(path)!(["one", "two", "three"].map((message) => JSON.stringify({ message })), false);
    expect(service.logLines(FOLDER, "web").map((line) => line.text)).toEqual(["one", "two", "three"]);
    release();
    expect(fake.streams.has(path)).toBe(false);
  });
});
