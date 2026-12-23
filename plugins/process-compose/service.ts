// The `processCompose` service: what the process panes show of each worktree's project and what
// they ask of it. process-compose itself runs the processes; this only reads its API.
//
// A project is watched while a pane shows it: its states arrive over a websocket, and only the
// figures the server does not push (CPU, memory and uptime) are read every few seconds. Output is
// followed for the process a pane has open. Nothing here ever stops a server by itself; a project
// runs on when its panes close and when Grove quits, and is found again by its socket.
//
// State is plain fields with a change signal, never `$state`.

import { Service, type Context } from "@neoworks/extension-system";
import type { Worktree } from "../../shared/types";
import { createChangeSignal, type ChangeSignal } from "../../kernel/reactive";
import type { SplitDirection } from "../layout/layoutTree";
import { logStreamPath, ProcessComposeClient, STATES_PATH, type Address, type ApiProcessInfo } from "./client";
import { candidateNames, composeChoices, composeProcesses, isProjectFile, type ComposeChoice, type ComposeProcess } from "./compose";
import type { ProcessComposeHost, Server } from "./host";
import { dependenciesFromGraph, idleRow, linesAfter, rowOf, selectedRow,type ApiProcessState, type Dependency, type ProcessRow } from "./model";

declare module "@neoworks/extension-system" {
  interface Context {
    processCompose: ProcessComposeService;
  }
}

/** The pane type of the process pane, the key of its entry in the `main` slot. */
export const PROCESS_PANE_TYPE = "processCompose";

/** The name the layout keeps the picked compose file of each worktree under. */
const FILES_EXTRA = "processCompose.files";

/** How often CPU, memory and uptime are read, which the server does not push. */
export const FIGURES_INTERVAL = 2000;

/** The most lines of a process's output that are kept. */
export const LOG_LIMIT = 5000;

/** Where a worktree's project stands. */
export type ProjectStatus = "loading" | "not-installed" | "no-file" | "invalid" | "down" | "starting" | "running" | "stopping";

/** Everything a pane draws of a project. */
export interface ProjectView {
  directory: string | null;
  status: ProjectStatus;
  /** Why the project is invalid, or why it is down when that was not asked for. */
  message: string;
  /** The last action's failure, empty otherwise. */
  notice: string;
  rows: ProcessRow[];
  choices: ComposeChoice[];
  /** The name of the compose file that is or would be loaded. */
  file: string;
  /** Whether the running server was started outside Grove's socket for this worktree. */
  external: boolean;
  /** Whether the compose files changed since the server read them. */
  changed: boolean;
}

/** One line of output, numbered so a list keeps its rows apart. */
export interface LogLine {
  id: number;
  text: string;
}

/** What a process is and how it is configured, for the detail side. */
export interface ProcessDetails {
  command: string;
  directory: string;
  description: string;
  environment: string[];
  dependencies: Dependency[];
}

/** What the service needs to know about the open folder. */
export interface ProcessWorkspace {
  selectedWorktree(): Worktree | null;
}

/** What the service needs from the layout. */
export interface ProcessLayout {
  readonly focusedLeafId: string;
  leafIds(): string[];
  paneTypeOf(leafId: string): string | undefined;
  paneState(leafId: string): Record<string, unknown>;
  setPaneState(leafId: string, patch: Record<string, unknown>): void;
  extra(name: string): unknown;
  setExtra(name: string, value: unknown): void;
  splitFocused(direction: SplitDirection, paneTypeId?: string): void;
  focus(leafId: string): void;
}

/** What the service needs of the watcher of the worktree on screen. */
export interface ProcessFiles {
  onChange(handler: (change: { worktreeId: string; relPath: string }) => void): () => void;
}

export interface ProcessComposeDeps {
  host: ProcessComposeHost;
  workspace: ProcessWorkspace;
  layout: ProcessLayout;
  files: ProcessFiles;
  /** Runs `tick` every so often until the returned call is made. */
  every(milliseconds: number, tick: () => void): () => void;
}

/** What is known of a worktree's project. */
interface Project {
  status: ProjectStatus;
  message: string;
  notice: string;
  choices: ComposeChoice[];
  file: string;
  /** The texts of the loaded files, to tell a change from a touch. */
  sources: string;
  changed: boolean;
  server: Server | null;
  states: Map<string, ApiProcessState>;
  dependencies: Map<string, Dependency[]>;
  info: Map<string, ApiProcessInfo>;
  /** The processes of the files, shown while nothing runs. */
  preview: ComposeProcess[];
  viewers: number;
  /** Closes the state stream, while one is open. */
  closeStates: (() => void) | null;
  stopFigures: (() => void) | null;
  /** Counts the loads, so one that was overtaken is dropped. */
  generation: number;
}

/** The output of one process that is being followed. */
interface Log {
  lines: LogLine[];
  nextId: number;
  followers: number;
  close: (() => void) | null;
  /** The history read before the stream opened, until the stream's first lines are laid over it. */
  history: string[] | null;
  generation: number;
}

/** A project nothing has been read of. */
function emptyProject(): Project {
  return {
    status: "loading",
    message: "",
    notice: "",
    choices: [],
    file: "",
    sources: "",
    changed: false,
    server: null,
    states: new Map(),
    dependencies: new Map(),
    info: new Map(),
    preview: [],
    viewers: 0,
    closeStates: null,
    stopFigures: null,
    generation: 0,
  };
}

/** The sentence for a thrown value. */
function describe(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

/** The code the host put on an error, or empty. */
function codeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string") {
    return code;
  }
  return "";
}

/** The last part of a path. */
function nameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export class ProcessComposeService extends Service {
  private projects = new Map<string, Project>();
  private logs = new Map<string, Log>();
  private changes: ChangeSignal = createChangeSignal();
  private client: ProcessComposeClient;
  /** The pane whose filter box was asked to take the keyboard. */
  private filterRequest: string | null = null;
  /** The panes with a text box that has the keyboard. */
  private typingPanes = new Set<string>();

  constructor(
    ctx: Context,
    private deps: ProcessComposeDeps,
  ) {
    super(ctx, "processCompose");
    this.client = new ProcessComposeClient((address, method, path) => deps.host.request(address, method, path));
    ctx.effect(() => deps.files.onChange((change) => void this.fileChanged(change)), "processCompose.files");
    // Unloading lets go of the streams; the processes go on.
    ctx.effect(() => () => this.releaseAll(), "processCompose.streams");
  }

  /** The folder of the worktree on screen, or null while none is open. Reactive. */
  directory(): string | null {
    const worktree = this.deps.workspace.selectedWorktree();
    if (worktree === null) {
      return null;
    }
    return worktree.path;
  }

  // ── What a pane draws ───────────────────────────────────────────

  /** The project of a directory as a pane draws it. Reactive. */
  view(directory: string | null): ProjectView {
    this.changes.track();
    let project = emptyProject();
    if (directory !== null) {
      project = this.project(directory);
    }
    return {
      directory,
      status: project.status,
      message: project.message,
      notice: project.notice,
      rows: this.rowsOf(project),
      choices: project.choices,
      file: project.file,
      external: project.server !== null && !project.server.owned,
      changed: project.changed,
    };
  }

  /** The rows of a project: what the server says, or what the files would have. */
  private rowsOf(project: Project): ProcessRow[] {
    if (project.server !== null) {
      return [...project.states.values()].map((state) => rowOf(state, this.dependenciesOf(project, state.name), project.states));
    }
    return project.preview.map((process) => idleRow(process.name, process.namespace, process.disabled));
  }

  /** What a process depends on. */
  private dependenciesOf(project: Project, name: string): Dependency[] {
    const found = project.dependencies.get(name);
    if (found === undefined) {
      return [];
    }
    return found;
  }

  /** How a process is configured: from the server while one runs, else from the files. Reactive. */
  details(directory: string, name: string): ProcessDetails | null {
    this.changes.track();
    const project = this.project(directory);
    const info = project.info.get(name);
    if (project.server !== null) {
      if (info === undefined) {
        return null;
      }
      let command = "";
      if (info.command !== undefined && info.command !== "") {
        command = info.command;
      } else if (info.entrypoint !== undefined) {
        command = info.entrypoint.join(" ");
      }
      return {
        command,
        directory: info.workingDir || directory,
        description: info.description || "",
        environment: info.environment || [],
        dependencies: this.dependenciesOf(project, name),
      };
    }
    const process = project.preview.find((candidate) => candidate.name === name);
    if (process === undefined) {
      return null;
    }
    return {
      command: process.command,
      directory: process.directory || directory,
      description: process.description,
      environment: process.environment,
      dependencies: process.dependencies,
    };
  }

  /** The output of a followed process. Reactive. */
  logLines(directory: string, name: string): LogLine[] {
    this.changes.track();
    const log = this.logs.get(this.logKey(directory, name));
    if (log === undefined) {
      return [];
    }
    return log.lines;
  }

  /** The process a pane has selected. Reactive. */
  selected(leafId: string): string {
    const name = this.deps.layout.paneState(leafId).processName;
    if (typeof name === "string") {
      return name;
    }
    return "";
  }

  /** Remembers the process a pane has selected. */
  select(leafId: string, name: string): void {
    this.deps.layout.setPaneState(leafId, { processName: name });
  }

  // ── Watching ────────────────────────────────────────────────────

  /** Keeps a project up to date for one pane until the returned call is made. */
  watch(directory: string): () => void {
    const project = this.project(directory);
    project.viewers += 1;
    if (project.viewers === 1) {
      void this.refresh(directory);
    }
    return () => {
      project.viewers -= 1;
      if (project.viewers === 0) {
        this.detach(project);
      }
    };
  }

  /** Looks again at what a directory has: the program, a running server and the compose files. */
  async refresh(directory: string): Promise<void> {
    const project = this.project(directory);
    project.generation += 1;
    const generation = project.generation;
    try {
      const found = await this.deps.host.find(directory);
      await this.readFiles(directory, project);
      if (generation !== project.generation) {
        return;
      }
      if (found.server !== null) {
        await this.attach(directory, project, found.server);
        return;
      }
      this.detach(project);
      project.server = null;
      project.changed = false;
      if (!found.installed) {
        this.settle(project, "not-installed", "");
        return;
      }
      await this.check(directory, project, generation);
    } catch (error) {
      project.notice = describe(error);
      this.settle(project, "down", "");
    }
  }

  /** Says whether the files of a project that is not running can be started. */
  private async check(directory: string, project: Project, generation: number): Promise<void> {
    if (project.choices.length === 0) {
      project.preview = [];
      this.settle(project, "no-file", "");
      return;
    }
    const error = await this.deps.host.validate(directory, this.composeFiles(directory, project));
    if (generation !== project.generation) {
      return;
    }
    if (error !== null) {
      this.settle(project, "invalid", error);
      return;
    }
    this.settle(project, "down", "");
  }

  /** Sets where a project stands and redraws. */
  private settle(project: Project, status: ProjectStatus, message: string): void {
    project.status = status;
    project.message = message;
    this.changes.notify();
  }

  /** Finds the compose files of a directory and reads the picked one for the preview. */
  private async readFiles(directory: string, project: Project): Promise<void> {
    const names = await this.deps.host.listFiles(directory);
    const texts = new Map<string, string>();
    for (const name of candidateNames(names)) {
      texts.set(name, await this.deps.host.readFile(`${directory}/${name}`));
    }
    project.choices = composeChoices(names, texts);
    project.file = this.pickedFile(directory, project.choices);
    const loaded: string[] = [];
    for (const path of this.composeFiles(directory, project)) {
      loaded.push(await this.deps.host.readFile(path));
    }
    project.sources = loaded.join("\n");
    try {
      project.preview = composeProcesses(loaded);
    } catch {
      // The dry run says what is wrong with it.
      project.preview = [];
    }
  }

  /** The file picked for a directory, or the first one. */
  private pickedFile(directory: string, choices: ComposeChoice[]): string {
    const picked = this.pickedFiles()[directory];
    if (choices.some((choice) => choice.name === picked)) {
      return picked;
    }
    if (choices.length === 0) {
      return "";
    }
    return choices[0].name;
  }

  /** The picked file of each directory, as the layout keeps them. */
  private pickedFiles(): Record<string, string> {
    const picked = this.deps.layout.extra(FILES_EXTRA);
    if (typeof picked === "object" && picked !== null) {
      return picked as Record<string, string>;
    }
    return {};
  }

  /** The paths of the files that make up the picked project. */
  private composeFiles(directory: string, project: Project): string[] {
    const choice = project.choices.find((candidate) => candidate.name === project.file);
    if (choice === undefined) {
      return [];
    }
    const paths = [`${directory}/${choice.name}`];
    if (choice.override !== null) {
      paths.push(`${directory}/${choice.override}`);
    }
    return paths;
  }

  /** Picks which compose file of a directory is started. */
  async pickFile(directory: string, name: string): Promise<void> {
    this.deps.layout.setExtra(FILES_EXTRA, { ...this.pickedFiles(), [directory]: name });
    this.project(directory).notice = "";
    await this.refresh(directory);
  }

  // ── A running server ────────────────────────────────────────────

  /** Reads a running server and follows its states. */
  private async attach(directory: string, project: Project, server: Server): Promise<void> {
    project.server = server;
    await this.readServer(project, server);
    if (project.viewers === 0 || project.server !== server) {
      return;
    }
    const names = await this.client.fileNames(server.address);
    if (names.length > 0) {
      project.file = nameOf(names[0]);
    }
    this.detach(project);
    this.settle(project, "running", "");
    const close = await this.deps.host.subscribe(server.address, STATES_PATH, (messages, closed) => {
      this.statesArrived(directory, project, messages, closed);
    });
    if (project.viewers === 0 || project.closeStates !== null) {
      close();
      return;
    }
    project.closeStates = close;
    project.stopFigures = this.deps.every(FIGURES_INTERVAL, () => void this.readFigures(project));
  }

  /** Reads every process, what each depends on and how each is configured. */
  private async readServer(project: Project, server: Server): Promise<void> {
    const states = await this.client.processes(server.address);
    project.states = new Map(states.map((state) => [state.name, state]));
    project.dependencies = dependenciesFromGraph(await this.client.graph(server.address));
    const info = await Promise.all(states.map((state) => this.client.info(server.address, state.name)));
    project.info = new Map(states.map((state, index) => [state.name, info[index]]));
    this.changes.notify();
  }

  /** Lets go of a project's streams and timers. */
  private detach(project: Project): void {
    if (project.closeStates !== null) {
      project.closeStates();
      project.closeStates = null;
    }
    if (project.stopFigures !== null) {
      project.stopFigures();
      project.stopFigures = null;
    }
  }

  /** Takes in the states the stream sent, and notices that the server went. */
  private statesArrived(directory: string, project: Project, messages: string[], closed: boolean): void {
    let unknown = false;
    for (const message of messages) {
      const { state } = JSON.parse(message) as { state: ApiProcessState };
      unknown = unknown || !project.states.has(state.name);
      project.states.set(state.name, state);
    }
    this.changes.notify();
    if (closed) {
      void this.serverGone(directory, project);
      return;
    }
    if (unknown) {
      void this.reread(project);
    }
  }

  /** Reads the processes again after their set changed, as after scaling or a reload. */
  private async reread(project: Project): Promise<void> {
    const server = project.server;
    if (server === null) {
      return;
    }
    try {
      await this.readServer(project, server);
    } catch (error) {
      project.notice = describe(error);
      this.changes.notify();
    }
  }

  /** Reads what the server does not push. A server that no longer answers is gone. */
  private async readFigures(project: Project): Promise<void> {
    const server = project.server;
    if (server === null || ![...project.states.values()].some((state) => state.is_running)) {
      return;
    }
    try {
      const states = await this.client.processes(server.address);
      if (project.server !== server) {
        return;
      }
      project.states = new Map(states.map((state) => [state.name, state]));
      this.changes.notify();
    } catch {
      // The state stream closes when the server goes, which is what reports it.
    }
  }

  /** After the state stream closed: says the server is gone, unless it answers again. */
  private async serverGone(directory: string, project: Project): Promise<void> {
    const stopping = project.status === "stopping";
    this.detach(project);
    this.closeLogs(directory);
    project.server = null;
    project.states = new Map();
    await this.refresh(directory);
    if (!stopping && project.server === null) {
      project.notice = "The process-compose server is gone.";
      this.changes.notify();
    }
  }

  // ── The project ─────────────────────────────────────────────────

  /** Starts the picked project, detached, or takes up the one that already runs. */
  async startProject(directory: string): Promise<void> {
    const project = this.project(directory);
    if (project.status === "starting" || project.status === "running") {
      return;
    }
    project.notice = "";
    project.generation += 1;
    this.settle(project, "starting", "");
    try {
      await this.readFiles(directory, project);
      const server = await this.deps.host.start(directory, this.composeFiles(directory, project));
      await this.attach(directory, project, server);
    } catch (error) {
      if (codeOf(error) === "InvalidProject") {
        this.settle(project, "invalid", describe(error));
        return;
      }
      project.notice = describe(error);
      this.settle(project, "down", "");
      if (codeOf(error) === "Missing") {
        this.settle(project, "not-installed", "");
      }
    }
  }

  /** Stops every process and ends the server, which only the person asks for. */
  async stopProject(directory: string): Promise<void> {
    const project = this.project(directory);
    const server = project.server;
    if (server === null) {
      return;
    }
    project.notice = "";
    this.settle(project, "stopping", "");
    try {
      await this.client.stopProject(server.address);
    } catch (error) {
      project.notice = describe(error);
      this.settle(project, "running", "");
      return;
    }
    // Without a pane there is no state stream to say the server went.
    if (project.closeStates === null) {
      await this.serverGone(directory, project);
    }
  }

  /** Has the server read its compose files again, which restarts the processes that changed. */
  async reload(directory: string): Promise<void> {
    const project = this.project(directory);
    if (project.server === null) {
      await this.refresh(directory);
      return;
    }
    await this.act(project, (address) => this.client.reload(address));
    this.reopenLogs(directory);
    await this.readFiles(directory, project);
    project.changed = false;
    this.changes.notify();
  }

  /** A compose file changed: a stopped project is read again, a running one says so. */
  private async fileChanged(change: { worktreeId: string; relPath: string }): Promise<void> {
    const project = this.projects.get(change.worktreeId);
    if (project === undefined || project.viewers === 0 || !isProjectFile(change.relPath)) {
      return;
    }
    if (project.server === null) {
      await this.refresh(change.worktreeId);
      return;
    }
    const before = project.sources;
    await this.readFiles(change.worktreeId, project);
    project.changed = project.changed || project.sources !== before;
    this.changes.notify();
  }

  // ── One process ─────────────────────────────────────────────────

  /** Starts a process, including one the file disables. */
  async startProcess(directory: string, name: string): Promise<void> {
    await this.act(this.project(directory), (address) => this.client.startProcess(address, name));
  }

  async stopProcess(directory: string, name: string): Promise<void> {
    await this.act(this.project(directory), (address) => this.client.stopProcess(address, name));
  }

  async restartProcess(directory: string, name: string): Promise<void> {
    await this.act(this.project(directory), (address) => this.client.restartProcess(address, name));
  }

  /** Runs `count` copies of a process. */
  async scaleProcess(directory: string, name: string, count: number): Promise<void> {
    if (count < 1) {
      return;
    }
    await this.act(this.project(directory), (address) => this.client.scaleProcess(address, name, count));
  }

  /** How many copies of a process run: the rows that share its configuration's name. Reactive. */
  replicas(directory: string, name: string): number {
    this.changes.track();
    const info = this.project(directory).info.get(name);
    if (info === undefined || info.replicas === undefined) {
      return 1;
    }
    return info.replicas;
  }

  /** Sends an action to the running server and shows why it failed. */
  private async act(project: Project, action: (address: Address) => Promise<void>): Promise<void> {
    const server = project.server;
    if (server === null) {
      return;
    }
    project.notice = "";
    try {
      await action(server.address);
      await this.readServer(project, server);
    } catch (error) {
      project.notice = describe(error);
    }
    this.changes.notify();
  }

  // ── Output ──────────────────────────────────────────────────────

  /** The key of a process's followed output. */
  private logKey(directory: string, name: string): string {
    return `${directory}\n${name}`;
  }

  /** Follows a process's output until the returned call is made. Nothing is followed while nothing runs. */
  followLogs(directory: string, name: string): () => void {
    const key = this.logKey(directory, name);
    let log = this.logs.get(key);
    if (log === undefined) {
      log = { lines: [], nextId: 0, followers: 0, close: null, history: null, generation: 0 };
      this.logs.set(key, log);
    }
    log.followers += 1;
    if (log.followers === 1) {
      void this.openLog(directory, name, log);
    }
    const followed = log;
    return () => {
      followed.followers -= 1;
      if (followed.followers === 0) {
        this.closeLog(followed);
        this.logs.delete(key);
      }
    };
  }

  /** Reads what a process has written and then follows what it writes. */
  private async openLog(directory: string, name: string, log: Log): Promise<void> {
    const project = this.project(directory);
    const server = project.server;
    if (server === null) {
      return;
    }
    log.generation += 1;
    const generation = log.generation;
    try {
      const history = await this.client.logs(server.address, name, LOG_LIMIT);
      if (generation !== log.generation) {
        return;
      }
      log.lines = [];
      this.append(log, history);
      log.history = history;
      const close = await this.deps.host.subscribe(server.address, logStreamPath(name), (messages) => {
        if (generation === log.generation) {
          this.outputArrived(log, messages);
        }
      });
      if (generation !== log.generation) {
        close();
        return;
      }
      log.close = close;
    } catch (error) {
      project.notice = describe(error);
      this.changes.notify();
    }
  }

  /** Adds streamed lines, leaving out those the history already had. */
  private outputArrived(log: Log, messages: string[]): void {
    let lines = messages.map((message) => (JSON.parse(message) as { message: string }).message);
    if (log.history !== null) {
      lines = linesAfter(log.history, lines);
      log.history = null;
    }
    this.append(log, lines);
  }

  /** Adds lines to a log, dropping the oldest past the limit. */
  private append(log: Log, lines: readonly string[]): void {
    const added = lines.map((text) => {
      log.nextId += 1;
      return { id: log.nextId, text };
    });
    // A new array, which is what tells a list that its rows changed.
    log.lines = log.lines.concat(added).slice(-LOG_LIMIT);
    this.changes.notify();
  }

  /** Stops a log's stream. */
  private closeLog(log: Log): void {
    log.generation += 1;
    if (log.close !== null) {
      log.close();
      log.close = null;
    }
    log.history = null;
  }

  /** Stops the output streams of a directory, keeping what was read. */
  private closeLogs(directory: string): void {
    for (const [key, log] of this.logs) {
      if (key.startsWith(`${directory}\n`)) {
        this.closeLog(log);
      }
    }
  }

  /** Opens the streams of followed output again, as a reload replaces the buffers of changed processes. */
  private reopenLogs(directory: string): void {
    for (const [key, log] of this.logs) {
      const [logDirectory, name] = key.split("\n");
      if (logDirectory !== directory) {
        continue;
      }
      this.closeLog(log);
      void this.openLog(directory, name, log);
    }
  }

  /** Empties a process's output, here and in the server. */
  async clearLogs(directory: string, name: string): Promise<void> {
    const log = this.logs.get(this.logKey(directory, name));
    if (log !== undefined) {
      log.lines = [];
      log.history = null;
      this.changes.notify();
    }
    await this.act(this.project(directory), (address) => this.client.truncateLogs(address, name));
  }

  // ── Panes and commands ──────────────────────────────────────────

  /** A process pane: the focused one, the first one, or a new split. */
  private paneFor(): string | null {
    const layout = this.deps.layout;
    const ids = layout.leafIds().filter((leafId) => layout.paneTypeOf(leafId) === PROCESS_PANE_TYPE);
    if (ids.includes(layout.focusedLeafId)) {
      return layout.focusedLeafId;
    }
    if (ids.length > 0) {
      return ids[0];
    }
    layout.splitFocused("row", PROCESS_PANE_TYPE);
    if (layout.paneTypeOf(layout.focusedLeafId) !== PROCESS_PANE_TYPE) {
      return null;
    }
    return layout.focusedLeafId;
  }

  /** Shows a process pane, opening one when there is none. */
  open(): string | null {
    const leafId = this.paneFor();
    if (leafId !== null) {
      this.deps.layout.focus(leafId);
    }
    return leafId;
  }

  /** Opens a process pane and starts the worktree's project in it. */
  async openAndStart(): Promise<void> {
    const directory = this.directory();
    if (this.open() !== null && directory !== null) {
      await this.startProject(directory);
    }
  }

  /** Stops the worktree's project, if one runs. */
  async stopShown(): Promise<void> {
    const directory = this.directory();
    if (directory === null) {
      return;
    }
    if (this.project(directory).server === null) {
      await this.refresh(directory);
    }
    await this.stopProject(directory);
  }

  /** Runs an action on the process selected in a process pane. */
  async actOnSelected(action: "start" | "stop" | "restart"): Promise<void> {
    const directory = this.directory();
    const leafId = this.paneFor();
    if (directory === null || leafId === null) {
      return;
    }
    // The pane lights a row before one was picked, so that is the one meant.
    const row = selectedRow(this.rowsOf(this.project(directory)), this.selected(leafId));
    if (row === null) {
      return;
    }
    const actions = { start: this.startProcess, stop: this.stopProcess, restart: this.restartProcess };
    await actions[action].call(this, directory, row.name);
  }

  /** Makes the filter box of a process pane take the keyboard. */
  focusFilter(): void {
    const leafId = this.open();
    if (leafId === null) {
      return;
    }
    this.filterRequest = leafId;
    this.changes.notify();
  }

  /** Whether a pane's filter box was asked to take the keyboard. Reactive. */
  filterRequested(leafId: string): boolean {
    this.changes.track();
    return this.filterRequest === leafId;
  }

  /** The filter box has taken the keyboard. */
  filterServed(): void {
    this.filterRequest = null;
    this.changes.notify();
  }

  /** Says whether a text box of a pane has the keyboard. */
  setTyping(leafId: string, typing: boolean): void {
    if (typing) {
      this.typingPanes.add(leafId);
      return;
    }
    this.typingPanes.delete(leafId);
  }

  /** Whether a text box of a pane has the keyboard. */
  isTyping(leafId: string): boolean {
    return this.typingPanes.has(leafId);
  }

  /** Whether space should start a leader sequence: a process pane has the focus and no box is typed in. */
  acceptsLeaderKey(): boolean {
    const leafId = this.deps.layout.focusedLeafId;
    return this.deps.layout.paneTypeOf(leafId) === PROCESS_PANE_TYPE && !this.isTyping(leafId);
  }

  /** The record of a directory's project. */
  private project(directory: string): Project {
    let project = this.projects.get(directory);
    if (project === undefined) {
      project = emptyProject();
      this.projects.set(directory, project);
    }
    return project;
  }

  /** Closes every stream and timer. */
  private releaseAll(): void {
    for (const project of this.projects.values()) {
      this.detach(project);
    }
    for (const log of this.logs.values()) {
      this.closeLog(log);
    }
  }
}
